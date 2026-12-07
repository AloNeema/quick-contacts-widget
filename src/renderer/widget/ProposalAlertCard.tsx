import { useEffect, useState } from "react";
import { ChevronDown, ExternalLink, Eye, Phone, X } from "lucide-react";
import { relativeTime } from "@shared/merge";
import { preferredPhone } from "@shared/phone";
import { alertWho, normalName, viewLabel } from "@shared/proposalViews";
import type { Contact, ProposalAlert } from "@shared/types";
import { cn } from "@renderer/lib/utils";
import { useContactsStore } from "@renderer/store/useContacts";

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
  const [more, setMore] = useState(false);
  const alerts = proposals.alerts;
  const superseded = Boolean(focus && alerts.some((a) => a.id !== focus.id && (focus.known[a.id] === undefined || a.lastViewedAt > focus.known[a.id])));
  useEffect(() => {
    if (superseded) onFocusDone?.();
  }, [superseded, onFocusDone]);
  if (!proposals.enabled || !alerts.length) return null;

  const focused = focus && !superseded ? alerts.find((a) => a.id === focus.id) : undefined;
  const top = focused ?? alerts[0];
  const others = alerts.filter((a) => a !== top);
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
  const topContact = contactOf(top);

  return (
    <section aria-label="Proposal alerts" className="no-drag glass-inset relative z-20 mx-3 mb-3 space-y-2 rounded-2xl px-3 py-2.5 animate-fade-up">
      <div className="flex items-start gap-2">
        <Eye className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] font-medium leading-snug">
            {alertWho(top)} opened {viewLabel(top.viewType)} <span className="font-normal text-muted-foreground">· {relativeTime(top.lastViewedAt)}</span>
          </p>
          <p className="truncate text-[11.5px] text-muted-foreground">{details(top)}</p>
          {!topContact ? (
            <p className="text-[11px] text-muted-foreground/80">Not in your contacts yet, so there&apos;s no number to call.</p>
          ) : !isClient(top, topContact) ? (
            <p className="text-[11px] text-muted-foreground/80">
              {contacts.some((c) => normalName(c.name) === normalName(top.client))
                ? `${top.client.trim()} isn't linked to this deal. Call goes to ${topContact.name.trim()}, who is.`
                : `${top.client.trim()} isn't in your contacts. Call goes to ${topContact.name.trim()}, who is on this deal.`}
            </p>
          ) : null}
        </div>
        <button type="button" onClick={() => dismiss([top.id])} aria-label={`Close the alert for ${alertWho(top)}`} title="Close" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {actions(top)}
        {others.length ? (
          <button type="button" className="fu-btn" aria-expanded={more} onClick={() => setMore((m) => !m)}>
            {others.length} more <ChevronDown className={cn("h-3 w-3 transition-transform", more && "rotate-180")} aria-hidden />
          </button>
        ) : null}
      </div>

      {more && others.length ? (
        <ul className="space-y-1.5 border-t border-foreground/10 pt-2" aria-label="More proposal alerts">
          {others.map((a) => {
            return (
              <li key={a.id} className="flex items-center gap-1.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px]">
                    {alertWho(a)} <span className="text-muted-foreground">· {relativeTime(a.lastViewedAt).replace(" ago", "")}</span>
                  </p>
                  <p className="truncate text-[11px] text-muted-foreground">{details(a)}</p>
                </div>
                {actions(a, true)}
                <button type="button" onClick={() => dismiss([a.id])} aria-label={`Close the alert for ${alertWho(a)}`} className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
                  <X className="h-3 w-3" />
                </button>
              </li>
            );
          })}
          <li>
            <button type="button" className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => dismiss([])}>
              Close all {alerts.length}
            </button>
          </li>
        </ul>
      ) : null}
    </section>
  );
}
