import { useEffect, useState } from "react";
import { callCopiesNumber, textCopiesNumber } from "@shared/dialer";
import { Briefcase, CalendarClock, Copy, ExternalLink, Loader2, Mail, MessageSquare, Pencil, Phone, StickyNote, Video } from "lucide-react";
import { QuickEdit } from "./QuickEdit";
import type { Contact, ContactContext, SalesforceDeals } from "@shared/types";
import { fmtMoney } from "./ContactRow";
import { relativeTime } from "@shared/merge";
import { salesforceRecordUrl } from "@shared/salesforceLinks";
import { formatPhoneForDisplay, preferredPhone } from "@shared/phone";
import { CopyField } from "./CopyField";
import { useContactsStore } from "@renderer/store/useContacts";
import { cn } from "@renderer/lib/utils";
import { bestOffer, isDeclined, usableOffers, type DealOffer, type DealSubmission } from "@shared/dealStatus";

function fmtWhen(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const tomorrow = new Date(today.getTime() + 86_400_000).toDateString() === d.toDateString();
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (sameDay) return `Today ${time}`;
  if (tomorrow) return `Tomorrow ${time}`;
  return `${d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} ${time}`;
}

/** Inline drawer under a row: note, last email and next meeting (Outlook), plus a link into the record. */
export function ContactDetails({ contact }: { contact: Contact }) {
  const copyCall = useContactsStore((s) => callCopiesNumber(s.settings.dialer.id));
  const copyText = useContactsStore((s) => textCopiesNumber(s.settings.dialer.id));
  const call = preferredPhone(contact, "call");
  const text = preferredPhone(contact, "sms");
  const showToast = useContactsStore((s) => s.showToast);
  const signedIn = useContactsStore((s) => s.m365.signedIn);
  const [ctx, setCtx] = useState<ContactContext | null>(null);
  const sfSignedIn = useContactsStore((s) => s.sf.signedIn);
  const [deals, setDeals] = useState<SalesforceDeals | null>(null);
  const sfId = contact.sf?.id;
  const sfInstance = useContactsStore((s) => s.sf.instanceUrl);
  const recordUrl = salesforceRecordUrl(sfInstance, sfId) ?? deals?.recordUrl;
  useEffect(() => {
    let alive = true;
    setDeals(null);
    if (sfId && sfSignedIn) window.contacts.sfDeals(contact.id).then((d) => alive && setDeals(d)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [contact.id, sfId, sfSignedIn]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    window.contacts
      .getContext(contact.id)
      .then((c) => alive && setCtx(c))
      .catch((err) => alive && setCtx({ contactId: contact.id, fetchedAt: "", available: false, error: err instanceof Error ? err.message : String(err) }))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [contact.id]);

  const open = (url?: string) => url && void window.contacts.openLink(url).then((r) => !r.ok && showToast(r.error, "error"));

  return (
    <div className="no-drag mt-2 space-y-1.5 animate-fade-up pl-[52px] pr-1 text-xs" onClick={(e) => e.stopPropagation()}>
      {/* Labeled actions: the same as the hover icons, reachable by click, touch and keyboard. */}
      <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
        {call && text ? (
          <>
            <button type="button" className="fu-btn fu-btn-primary" title={formatPhoneForDisplay(call.phone)} onClick={() => void window.contacts.dial({ action: "call", phone: call.phone, contactId: contact.id }).then((r) => { if (!r.ok) showToast(r.error, "error"); else if (r.message) showToast(r.message); })}>
              <Phone className="h-3 w-3" /> {copyCall ? "Copy for call" : "Call"} {call.label}
            </button>
            <button type="button" className="fu-btn" title={formatPhoneForDisplay(text.phone)} onClick={() => void window.contacts.dial({ action: "sms", phone: text.phone, contactId: contact.id }).then((r) => { if (!r.ok) showToast(r.error, "error"); else if (r.message) showToast(r.message); })}>
              {copyText ? <Copy className="h-3 w-3" /> : <MessageSquare className="h-3 w-3" />} {copyText ? "Copy for text" : "Text"} {text.label}
            </button>
          </>
        ) : null}
        {contact.email ? (
          <button type="button" className={call ? "fu-btn" : "fu-btn fu-btn-primary"} onClick={() => void window.contacts.email(contact.email!, contact.id).then((r) => !r.ok && showToast(r.error, "error"))}>
            <Mail className="h-3 w-3" /> Email
          </button>
        ) : null}
        <button type="button" className="fu-btn" aria-expanded={editing} onClick={() => setEditing((e) => !e)} title="Add a cell number, change the email or note">
          <Pencil className="h-3 w-3" /> Edit
        </button>
      </div>

      {editing ? <QuickEdit contact={contact} onDone={() => setEditing(false)} /> : null}

      {contact.phone ? <div className="flex gap-2 text-muted-foreground"><span>Office</span><CopyField value={contact.phone} label={formatPhoneForDisplay(contact.phone)} /></div> : null}
      {contact.mobilePhone ? <div className="flex gap-2 text-muted-foreground"><span>Cell</span><CopyField value={contact.mobilePhone} label={formatPhoneForDisplay(contact.mobilePhone)} /></div> : null}
      {contact.email ? <CopyField value={contact.email} label={contact.email} /> : null}

      {contact.notes ? (
        <p className="flex items-start gap-1.5 text-foreground/80">
          <StickyNote className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
          <span className="whitespace-pre-wrap">{contact.notes}</span>
        </p>
      ) : null}

      {contact.sf ? (
        <div className="detail-card rounded-xl px-2.5 py-2">
          <div className="flex items-center gap-2">
            <Briefcase className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <button type="button" onClick={() => open(deals?.accountUrl ?? recordUrl)} className="min-w-0 flex-1 truncate text-left font-medium text-foreground/90 hover:underline underline-offset-2">
              {contact.sf.accountName ?? (contact.sf.kind === "lead" ? "Lead" : "Salesforce record")}
            </button>
            <button type="button" onClick={() => open(recordUrl)} className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground" disabled={!recordUrl} aria-label="Open Salesforce contact or lead">
              Salesforce <ExternalLink className="h-3 w-3" />
            </button>
          </div>
          {deals === null && sfSignedIn ? (
            <p className="mt-1 flex items-center gap-1.5 pl-5 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Loading deals…</p>
          ) : deals?.deals.length ? (
            <>
            <ul className="mt-1.5 space-y-1 pl-5">
              {deals.deals.map((d) => (
                <li key={d.id}>
                  <button type="button" onClick={() => open(d.url)} className="flex w-full items-center gap-2 text-left hover:underline underline-offset-2">
                    <span className="min-w-0 flex-1 truncate text-foreground/85">{d.name}</span>
                    {d.amount ? <span className="shrink-0 tabular-nums text-muted-foreground">{fmtMoney(d.amount)}</span> : null}
                  </button>
                  <span className="deal-pill mt-0.5 inline-block max-w-full truncate rounded-full px-1.5 py-px text-[11px] font-medium">{d.stage === "Approved" && d.substage?.trim() ? `${d.stage} · ${d.substage}` : d.stage}</span>
                  <LenderActivity offers={d.offers ?? []} submissions={d.submissions ?? []} />
                </li>
              ))}
            </ul>
            {deals.lenderError ? <p className="mt-1 pl-5 text-[11.5px] text-muted-foreground">{deals.lenderError}</p> : null}
            </>
          ) : deals && !deals.error ? (
            <p className="mt-1 pl-5 text-muted-foreground">{contact.sf.kind === "lead" ? `Lead · ${contact.sf.topDeal?.stage ?? "open"}` : "No open opportunities."}</p>
          ) : deals?.error ? (
            <p className="mt-1 pl-5 text-muted-foreground">{deals.error}</p>
          ) : !sfSignedIn ? (
            <p className="mt-1 pl-5 text-muted-foreground">Sign in to Salesforce to load deals.</p>
          ) : null}
        </div>
      ) : null}

      {!signedIn ? (
        <p className="text-muted-foreground">
          <button type="button" className="underline-offset-2 hover:underline" onClick={() => void window.contacts.openSettings("m365")}>Sign in to Microsoft 365</button> to see your last email and next meeting here.
        </p>
      ) : loading && !ctx ? (
        <p className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Checking Outlook…</p>
      ) : ctx ? (
        <>
          {ctx.lastEmail ? (
            <button type="button" onClick={() => open(ctx.lastEmail?.webLink)} className="detail-card group/card flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-foreground/10">
              <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate font-medium text-foreground/90">{ctx.lastEmail.subject}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{ctx.lastEmail.direction === "in" ? "from them" : "from you"} · {relativeTime(ctx.lastEmail.receivedAt)}</span>
                </span>
                {ctx.lastEmail.preview ? <span className="line-clamp-1 text-muted-foreground">{ctx.lastEmail.preview}</span> : null}
              </span>
              <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover/card:opacity-70" />
            </button>
          ) : null}
          {ctx.nextMeeting ? (
            <div className="detail-card flex items-start gap-2 rounded-xl px-2.5 py-2">
              <CalendarClock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <button type="button" onClick={() => open(ctx.nextMeeting?.webLink)} className="min-w-0 flex-1 text-left hover:underline underline-offset-2">
                <span className="block truncate font-medium text-foreground/90">{ctx.nextMeeting.subject}</span>
                <span className="block text-muted-foreground">{fmtWhen(ctx.nextMeeting.start)}{ctx.nextMeeting.location ? ` · ${ctx.nextMeeting.location}` : ""}</span>
              </button>
              {ctx.nextMeeting.joinUrl ? (
                <button type="button" onClick={() => open(ctx.nextMeeting?.joinUrl)} className="action-btn !h-7 !w-7" aria-label="Join meeting"><Video className="h-3.5 w-3.5" /></button>
              ) : null}
            </div>
          ) : null}
          {ctx.available && !ctx.lastEmail && !ctx.nextMeeting && !ctx.error ? <p className="text-muted-foreground">No recent email or upcoming meeting with {contact.name.split(" ")[0]}.</p> : null}
          {ctx.error ? <p className="text-muted-foreground">{ctx.error}</p> : null}
        </>
      ) : null}
    </div>
  );
}

/**
 * Usable offers (by the Offer Tool War Room's rule: approved submission, same lender, approval date,
 * not Rejected/Removed/Revision), best first; other offer rows below, dimmed, with their status shown;
 * then where the file stands with each lender.
 */
function LenderActivity({ offers, submissions }: { offers: DealOffer[]; submissions: DealSubmission[] }) {
  if (!offers.length && !submissions.length) return null;
  const usable = usableOffers(offers, submissions);
  const best = bestOffer(usable);
  const sorted = [...usable].sort((a, b) => (a === best ? -1 : b === best ? 1 : (b.amount ?? 0) - (a.amount ?? 0)));
  const other = offers.filter((o) => !usable.includes(o));
  const terms = (o: DealOffer) =>
    [o.payback ? `${fmtMoney(o.payback)} back` : null, o.termMonths ? `${o.termMonths} mo` : null, o.payment ? `${fmtMoney(o.payment)}${o.schedule ? ` ${o.schedule.toLowerCase()}` : ""}` : null, o.rate ? `${o.rate} factor` : null]
      .filter(Boolean)
      .join(" · ");
  const lenderLine = (s: DealSubmission) => `${s.funder ?? "Lender"} ${isDeclined(s) ? "declined" : (s.status ?? "submitted").toLowerCase()}`;
  return (
    <div className="mt-1 space-y-1 border-l border-foreground/10 pl-2 text-[11.5px]">
      {sorted.map((o) => (
        <p key={o.id} className="flex items-baseline gap-1.5">
          <span className={cn("shrink-0 tabular-nums font-medium", o === best ? "text-foreground" : "text-foreground/75")}>{o.amount ? fmtMoney(o.amount) : "Offer"}</span>
          <span className="min-w-0 flex-1 text-muted-foreground">
            {o.funder ?? "Lender"}
            {terms(o) ? ` · ${terms(o)}` : ""}
          </span>
          {o === best ? <span className="ml-auto shrink-0 text-[10.5px] font-medium text-primary">best</span> : null}
        </p>
      ))}
      {other.length ? (
        <p className="text-muted-foreground/70" title="Not usable terms: the offer was rejected, removed or sent for revision, has no approval date, or its lender submission isn't approved.">
          Not usable: {other.map((o) => `${o.funder ?? "Lender"}${o.amount ? ` ${fmtMoney(o.amount)}` : ""} (${o.status ?? "no approval"})`).join(", ")}
        </p>
      ) : null}
      {submissions.length ? (
        <p className="text-muted-foreground" title={submissions.map((s) => `${s.funder ?? "Lender"}: ${s.status ?? "—"}${s.declineReason ? ` (${s.declineReason})` : ""}`).join("\n")}>
          With {submissions.length} lender{submissions.length === 1 ? "" : "s"}: {submissions.map(lenderLine).join(", ")}
        </p>
      ) : null}
    </div>
  );
}
