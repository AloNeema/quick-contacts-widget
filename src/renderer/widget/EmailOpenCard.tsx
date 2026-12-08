import { Briefcase, ExternalLink, MailOpen, Phone } from "lucide-react";
import { openDetails, openRecipientContact, subjectLabel } from "@shared/emailTracking";
import { preferredPhone } from "@shared/phone";
import { salesforceRecordUrl } from "@shared/salesforceLinks";
import type { Contact, EmailOpenAlert } from "@shared/types";
import { cn } from "@renderer/lib/utils";
import { useContactsStore } from "@renderer/store/useContacts";
import { AlertCard } from "./AlertCard";

/** "A client just opened your email": the same card as proposal alerts, one per tracked email. */
export function EmailOpenCard() {
  const tracking = useContactsStore((s) => s.tracking);
  const showToast = useContactsStore((s) => s.showToast);
  const contacts = useContactsStore((s) => s.contacts);
  const sfInstance = useContactsStore((s) => s.sf.instanceUrl);
  const alerts = tracking.alerts;
  if (!tracking.enabled || tracking.connection !== "connected" || !alerts.length) return null;

  const dismiss = (ids: string[]) =>
    void window.contacts
      .dismissEmailOpens(ids)
      .then((next) => useContactsStore.setState({ tracking: next }))
      .catch((err: unknown) => showToast(err instanceof Error ? err.message : "Couldn't close the alert.", "error"));
  const open = (a: EmailOpenAlert) => void window.contacts.openTrackedEmail(a.id).then((r) => !r.ok && showToast(r.error, "error"));
  const details = (a: EmailOpenAlert) => [openDetails(a), a.views > 1 ? `opened ${a.views} times` : ""].filter(Boolean).join(" · ");
  /** The client the email went to, if they're in your contacts: Call them, open their deal. */
  const clientOf = (a: EmailOpenAlert) => openRecipientContact(a.recipients, contacts);
  const call = (a: EmailOpenAlert, c: Contact) => {
    const number = preferredPhone(c, "call");
    if (!number) return;
    void window.contacts.dial({ action: "call", phone: number.phone, contactId: c.id }).then((r) => {
      if (!r.ok) return showToast(r.error, "error");
      if (r.message) showToast(r.message);
      dismiss([a.id]);
    });
  };
  const openDeal = (c: Contact) => {
    const url = salesforceRecordUrl(sfInstance, c.sf?.topDeal?.id ?? c.sf?.id);
    if (url) void window.contacts.openLink(url).then((r) => !r.ok && showToast(r.error, "error"));
  };

  return (
    <AlertCard
      label="Email open alerts"
      moreLabel="More email open alerts"
      icon={MailOpen}
      items={alerts}
      top={alerts[0]}
      at={(a) => a.lastViewedAt}
      headline={(a) => <>Opened: {subjectLabel(a.subject)}</>}
      name={(a) => subjectLabel(a.subject)}
      details={details}
      actions={(a, small) => {
        const c = clientOf(a);
        const first = c ? c.name.trim().split(/\s+/)[0] || c.name : "";
        const dealUrl = c ? salesforceRecordUrl(sfInstance, c.sf?.topDeal?.id ?? c.sf?.id) : undefined;
        return (
          <>
            {c && preferredPhone(c, "call") ? (
              <button type="button" className={cn("fu-btn fu-btn-primary", small && "px-2")} onClick={() => call(a, c)} aria-label={`Call ${c.name} about ${subjectLabel(a.subject)}`}>
                <Phone className="h-3 w-3" aria-hidden /> Call {first}
              </button>
            ) : null}
            {c && dealUrl ? (
              <button type="button" className={cn("fu-btn", small && "px-2")} onClick={() => openDeal(c)} aria-label={`Open ${c.name}'s deal in Salesforce`}>
                <Briefcase className="h-3 w-3" aria-hidden /> {small ? "Deal" : c.sf?.topDeal ? "Open deal" : "Salesforce"}
              </button>
            ) : null}
            {a.canOpen ? (
              <button type="button" className={cn("fu-btn", small && "px-2")} onClick={() => open(a)} aria-label={`Open the email ${subjectLabel(a.subject)} in Outlook`}>
                <ExternalLink className="h-3 w-3" aria-hidden /> {small ? "Open" : "Open in Outlook"}
              </button>
            ) : null}
          </>
        );
      }}
      onDismiss={dismiss}
    />
  );
}
