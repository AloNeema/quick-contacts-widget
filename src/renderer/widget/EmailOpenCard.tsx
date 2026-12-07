import { ExternalLink, MailOpen } from "lucide-react";
import { openDetails, subjectLabel } from "@shared/emailTracking";
import type { EmailOpenAlert } from "@shared/types";
import { cn } from "@renderer/lib/utils";
import { useContactsStore } from "@renderer/store/useContacts";
import { AlertCard } from "./AlertCard";

/** "A client just opened your email": the same card as proposal alerts, one per tracked email. */
export function EmailOpenCard() {
  const tracking = useContactsStore((s) => s.tracking);
  const showToast = useContactsStore((s) => s.showToast);
  const alerts = tracking.alerts;
  if (!tracking.enabled || tracking.connection !== "connected" || !alerts.length) return null;

  const dismiss = (ids: string[]) =>
    void window.contacts
      .dismissEmailOpens(ids)
      .then((next) => useContactsStore.setState({ tracking: next }))
      .catch((err: unknown) => showToast(err instanceof Error ? err.message : "Couldn't close the alert.", "error"));
  const open = (a: EmailOpenAlert) => void window.contacts.openTrackedEmail(a.id).then((r) => !r.ok && showToast(r.error, "error"));
  const details = (a: EmailOpenAlert) => [openDetails(a), a.views > 1 ? `opened ${a.views} times` : ""].filter(Boolean).join(" · ");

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
      actions={(a, small) =>
        a.canOpen ? (
          <button type="button" className={cn("fu-btn", small && "px-2")} onClick={() => open(a)} aria-label={`Open the email ${subjectLabel(a.subject)} in Outlook`}>
            <ExternalLink className="h-3 w-3" aria-hidden /> {small ? "Open" : "Open in Outlook"}
          </button>
        ) : null
      }
      onDismiss={dismiss}
    />
  );
}
