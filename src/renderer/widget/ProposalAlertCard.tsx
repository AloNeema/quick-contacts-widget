import { useState } from "react";
import { ChevronDown, ExternalLink, Eye, Phone, X } from "lucide-react";
import { relativeTime } from "@shared/merge";
import { preferredPhone } from "@shared/phone";
import { alertWho, viewLabel } from "@shared/proposalViews";
import type { Contact, ProposalAlert } from "@shared/types";
import { cn } from "@renderer/lib/utils";
import { useContactsStore } from "@renderer/store/useContacts";

/** "A client just opened their proposal": call them or open the deal while it's on their screen. */
/** The alert a pop-up click asked for, and when; it leads only until a newer alert arrives. */
export interface AlertFocus {
  id: string;
  at: string;
}

export function ProposalAlertCard({ focus, onFocusDone }: { focus?: AlertFocus; onFocusDone?: () => void }) {
  const proposals = useContactsStore((s) => s.proposals);
  const contacts = useContactsStore((s) => s.contacts);
  const showToast = useContactsStore((s) => s.showToast);
  const [more, setMore] = useState(false);
  if (!proposals.enabled || !proposals.alerts.length) return null;

  const alerts = proposals.alerts;
  const focused = focus && !alerts.some((a) => a.id !== focus.id && a.lastViewedAt > focus.at) ? alerts.find((a) => a.id === focus.id) : undefined;
  const top = focused ?? alerts[0];
  const others = alerts.filter((a) => a !== top);
  const contactOf = (a: ProposalAlert) => (a.contactId ? contacts.find((c) => c.id === a.contactId) : undefined);
  const set = (p: Awaited<ReturnType<typeof window.contacts.dismissProposalAlerts>>) => useContactsStore.setState({ proposals: p });
  const dismiss = (ids: string[]) => {
    if (focus && (!ids.length || ids.includes(focus.id))) onFocusDone?.();
    void window.contacts.dismissProposalAlerts(ids).then(set);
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
  const actions = (a: ProposalAlert, small?: boolean) => {
    const c = contactOf(a);
    const canCall = c && preferredPhone(c, "call");
    return (
      <>
        {canCall ? (
          <button type="button" className={cn("fu-btn fu-btn-primary", small && "px-2")} onClick={() => call(a, c)} aria-label={`Call ${c.name}`} title={`Call ${c.name}`}>
            <Phone className="h-3 w-3" aria-hidden /> Call {firstName(c)}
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
          ) : top.client.trim() && firstName(topContact).toLowerCase() !== alertWho(top).toLowerCase() ? (
            <p className="text-[11px] text-muted-foreground/80">{top.client.trim()} isn&apos;t in your contacts; {topContact.name} is on this deal.</p>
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
