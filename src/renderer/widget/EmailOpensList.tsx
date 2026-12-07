import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, MailOpen, RefreshCw } from "lucide-react";
import { recipientsLabel, subjectLabel } from "@shared/emailTracking";
import { relativeTime } from "@shared/merge";
import type { TrackedEmailRow, TrackedEmailsResult } from "@shared/types";
import { cn } from "@renderer/lib/utils";
import { useContactsStore } from "@renderer/store/useContacts";

/** Clients tab › Email opens: recent tracked emails and how often they were opened, newest activity first. */
export function EmailOpensList({ compact }: { compact: boolean }) {
  // Goes up after a check that found new opens: the list re-reads (it also reads when first shown).
  const changeSeq = useContactsStore((s) => s.tracking.changeSeq);
  const showToast = useContactsStore((s) => s.showToast);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<TrackedEmailsResult | null>(null);
  const request = useRef(0);
  const load = useCallback(() => {
    const id = ++request.current;
    setLoading(true);
    void window.contacts
      .listTrackedEmails()
      .catch((): TrackedEmailsResult => ({ ok: false, error: "Couldn't load tracked emails." }))
      .then((r) => {
        if (id !== request.current) return; // a newer read is on its way
        setResult(r);
        setLoading(false);
      });
  }, []);
  useEffect(() => load(), [load, changeSeq]);

  const open = (e: TrackedEmailRow) => void window.contacts.openTrackedEmail(e.id).then((r) => !r.ok && showToast(r.error, "error"));
  const emails = result?.ok ? result.emails : [];

  const renderRow = (e: TrackedEmailRow) => {
    const who = recipientsLabel(e.recipients);
    const body = (
      <>
        <div className="flex items-center gap-1.5">
          <p className={cn("min-w-0 flex-1 truncate font-medium leading-tight", compact ? "text-[13px]" : "text-sm")}>{subjectLabel(e.subject)}</p>
          {e.lastOpenAt ? (
            <span className="shrink-0 pl-2 text-[11px] tabular-nums text-muted-foreground" title={`Last opened ${new Date(e.lastOpenAt).toLocaleString()}`}>
              {relativeTime(e.lastOpenAt).replace(" ago", "")}
            </span>
          ) : null}
        </div>
        {who ? <p className="mt-0.5 truncate text-xs text-muted-foreground">To {who}</p> : null}
        <div className="mt-1 flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
          {e.opens > 0 ? (
            <span className="shrink-0 rounded-full bg-primary/15 px-1.5 text-[11px] font-medium leading-[18px] text-primary">
              {e.opens === 1 ? "Opened once" : `Opened ${e.opens} times`}
            </span>
          ) : (
            <span className="shrink-0 text-[11px] text-muted-foreground">Not opened yet</span>
          )}
          {e.maybe > 0 ? (
            <span
              className="shrink-0 rounded-full bg-foreground/[0.07] px-1.5 text-[11px] leading-[18px] text-muted-foreground"
              title="Images loaded by a mail app or preview, which may not mean a person read it."
            >
              {e.maybe} maybe
            </span>
          ) : null}
          {e.status === "pending" ? <span className="shrink-0 text-[11px] text-muted-foreground">· not confirmed sent</span> : null}
        </div>
      </>
    );
    return (
      <li key={e.id} className={cn("contact-row rounded-2xl px-2.5", compact ? "py-1.5" : "py-2")}>
        {e.canOpen ? (
          <button type="button" onClick={() => open(e)} title="Open in Outlook" aria-label={`${subjectLabel(e.subject)}. Open in Outlook`} className="no-drag block w-full text-left focus-visible:outline-none">
            {body}
          </button>
        ) : (
          body
        )}
      </li>
    );
  };

  return (
    <div className="relative z-10 flex min-h-0 flex-1 flex-col">
      <div className="no-drag flex items-center gap-2 px-3.5 pb-1.5">
        <p className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground" aria-live="polite">
          {loading ? "Loading tracked emails…" : result?.ok ? `Tracked emails, last 30 days · checked ${relativeTime(result.fetchedAt)}` : ""}
        </p>
        <button
          type="button"
          aria-label="Refresh tracked emails"
          title="Refresh"
          disabled={loading}
          onClick={load}
          className="no-drag inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </div>
      {result && !result.ok ? (
        <div role="alert" className="mx-3 mb-2 flex items-start gap-2 rounded-lg alert-error px-2.5 py-1.5 text-[12px]">
          <span className="min-w-0 flex-1">{result.error}</span>
          <button type="button" className="shrink-0 font-medium underline underline-offset-2" onClick={load}>
            Try again
          </button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {result?.ok && !emails.length ? (
          <div className="no-drag flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-6 py-8 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
              <MailOpen className="h-6 w-6" />
            </div>
            <p className="text-sm font-medium">No tracked emails yet.</p>
            <p className="text-xs text-muted-foreground">Turn on Track in Outlook when you send.</p>
          </div>
        ) : (
          <ul className="space-y-1" aria-label="Tracked emails">
            {emails.map(renderRow)}
          </ul>
        )}
      </div>
    </div>
  );
}
