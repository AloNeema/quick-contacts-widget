import { useEffect } from "react";
import { ExternalLink, Eye, Phone } from "lucide-react";
import { preferredPhone } from "@shared/phone";
import { alertWho, normalName, viewLabel } from "@shared/proposalViews";
import type { Contact, ProposalAlert } from "@shared/types";
import { cn } from "@renderer/lib/utils";
import { useContactsStore } from "@renderer/store/useContacts";
import { AlertCard } from "./AlertCard";

/** "A client just opened their proposal": call them or open the deal while it's on their screen. */
/**
 * The alert a pop-up click asked for, with every alert the panel had at that moment. It leads the card
 * until any other alert is new or opened again since; then it's dropped for good.
 */
export interface AlertFocus {
  id: string;
  known: Record<string, string>;
}

/** Clear the focus: for these closed alerts (only if one of them is the focused one), or outright. */
export type FocusDone = (closed?: string[]) => void;

export function ProposalAlertCard({ focus, onFocusDone }: { focus?: AlertFocus; onFocusDone?: FocusDone }) {
  const proposals = useContactsStore((s) => s.proposals);
  const contacts = useContactsStore((s) => s.contacts);
  const showToast = useContactsStore((s) => s.showToast);
  const sf = useContactsStore((s) => s.sf);
  const alerts = proposals.alerts;
  const superseded = Boolean(focus && alerts.some((a) => a.id !== focus.id && (focus.known[a.id] === undefined || a.lastViewedAt > focus.known[a.id])));
  useEffect(() => {
    if (superseded) onFocusDone?.();
  }, [superseded, onFocusDone]);
  if (proposals.enabled && !proposals.signedIn && sf.configured) {
    return (
      <div role="alert" className="alert-error no-drag mx-3 mb-2 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[11.5px]">
        <span className="min-w-0 flex-1">Salesforce sign-in needed. Proposal alerts are paused.</span>
        <button
          type="button"
          className="shrink-0 rounded-full px-2 py-0.5 font-medium underline"
          onClick={() => void window.contacts.sfSignIn().catch(() => showToast("Couldn't start Salesforce sign-in.", "error"))}
        >
          Sign in
        </button>
      </div>
    );
  }
  if (!proposals.enabled || !alerts.length) return null;

  const focused = focus && !superseded ? alerts.find((a) => a.id === focus.id) : undefined;
  const top = focused ?? alerts[0];
  const contactOf = (a: ProposalAlert) => (a.contactId ? contacts.find((c) => c.id === a.contactId) : undefined);
  const set = (p: Awaited<ReturnType<typeof window.contacts.dismissProposalAlerts>>) => useContactsStore.setState({ proposals: p });
  const dismiss = (ids: string[]) => {
    onFocusDone?.(ids);
    void window.contacts
      .dismissProposalAlerts(ids)
      .then(set)
      .catch((err: unknown) => showToast(err instanceof Error ? err.message : "Couldn't close the alert.", "error"));
  };
  const call = (a: ProposalAlert, c: Contact) => {
    const number = preferredPhone(c, "call");
    if (!number) return;
    void window.contacts.dial({ action: "call", phone: number.phone, contactId: c.id }).then((r) => {
      if (!r.ok) return showToast(r.error, "error");
      if (r.message) showToast(r.message);
      dismiss([a.id]);
    });
  };
  const open = (url?: string) => url && void window.contacts.openLink(url).then((r) => !r.ok && showToast(r.error, "error"));

  const firstName = (c: Contact) => c.name.trim().split(/\s+/)[0];
  /** The contact is the person the post names (or the post names nobody). */
  const isClient = (a: ProposalAlert, c: Contact) => !a.client.trim() || normalName(c.name) === normalName(a.client);
  /** "Call Dana" for the client herself; the full name when the call goes to someone else. */
  const callLabel = (a: ProposalAlert, c: Contact) => (isClient(a, c) ? firstName(c) : c.name.trim());
  const actions = (a: ProposalAlert, small?: boolean) => {
    const c = contactOf(a);
    const canCall = c && preferredPhone(c, "call");
    return (
      <>
        {canCall ? (
          <button type="button" className={cn("fu-btn fu-btn-primary", small && "px-2")} onClick={() => call(a, c)} aria-label={`Call ${c.name}`} title={`Call ${c.name}`}>
            <Phone className="h-3 w-3" aria-hidden /> Call {callLabel(a, c)}
          </button>
        ) : null}
        {a.dealUrl ? (
          <button type="button" className={cn("fu-btn", small && "px-2")} onClick={() => open(a.dealUrl)} aria-label={`Open the deal ${a.opportunityName || a.business}`}>
            <ExternalLink className="h-3 w-3" aria-hidden /> {small ? "Deal" : "Open deal"}
          </button>
        ) : null}
      </>
    );
  };

  const details = (a: ProposalAlert) =>
    [a.business || a.opportunityName, a.views > 1 ? `opened ${a.views} times` : "", a.device?.split(" • ")[0] ?? ""].filter(Boolean).join(" · ");

  return (
    <AlertCard
      label="Proposal alerts"
      moreLabel="More proposal alerts"
      icon={Eye}
      items={alerts}
      top={top}
      at={(a) => a.lastViewedAt}
      headline={(a) => (
        <>
          {alertWho(a)} opened {viewLabel(a.viewType)}
        </>
      )}
      name={alertWho}
      details={details}
      note={(a) => {
        const c = contactOf(a);
        if (!c) return <p className="text-[11px] text-muted-foreground/80">Not in your contacts yet, so there&apos;s no number to call.</p>;
        if (isClient(a, c)) return null;
        return (
          <p className="text-[11px] text-muted-foreground/80">
            {contacts.some((x) => normalName(x.name) === normalName(a.client))
              ? `${a.client.trim()} isn't linked to this deal. Call goes to ${c.name.trim()}, who is.`
              : `${a.client.trim()} isn't in your contacts. Call goes to ${c.name.trim()}, who is on this deal.`}
          </p>
        );
      }}
      actions={actions}
      onDismiss={dismiss}
    />
  );
}
