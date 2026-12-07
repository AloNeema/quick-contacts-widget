import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Landmark, Loader2, Mail, Phone, RefreshCw, X } from "lucide-react";
import { relativeTime } from "@shared/merge";
import { shortMoney } from "@shared/dealStatus";
import { localDay, statusLabel, type FileKind } from "@shared/lenderBoard";
import type { Contact, LenderBoardFile } from "@shared/types";
import { preferredPhone } from "@shared/phone";
import { cn } from "@renderer/lib/utils";
import { useContactsStore } from "@renderer/store/useContacts";

type Filter = "all" | FileKind;
const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["lender", "With lender"],
  ["broker", "Needs your items"],
  ["approved", "Approved"],
];

const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const dayLabel = (day: string) => SHORT.format(new Date(`${day}T12:00:00`));

/** Lenders tab: approvals from the last 30 days (newest first), then open files from the last 90 days. */
export function LendersList({ compact }: { compact: boolean }) {
  const state = useContactsStore((s) => s.lenders);
  const contacts = useContactsStore((s) => s.contacts);
  const showToast = useContactsStore((s) => s.showToast);
  const [filter, setFilter] = useState<Filter>("all");
  /** The open picker: "email" opens a follow-up to whoever you pick; "rep" only changes who the lender's rep is. */
  const [picking, setPicking] = useState<{ id: string; mode: "email" | "rep" } | null>(null);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  /** Blocks a second click before React has re-rendered, so a double click never opens two drafts. */
  const inFlight = useRef(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** The picker as it is now (not as it was when a click started). */
  const pickingRef = useRef(picking);
  pickingRef.current = picking;
  /** After a picker closes: give focus back to its button (or the row's Nudge button if that one is gone). */
  const restoreFocus = useRef<string | null>(null);
  useEffect(() => {
    if (picking) pickerRef.current?.querySelector<HTMLButtonElement>("button[data-option]")?.focus();
  }, [picking]);
  useEffect(() => {
    const row = restoreFocus.current;
    if (picking || busy !== null || !row) return;
    restoreFocus.current = null;
    const target = triggerRef.current?.isConnected ? triggerRef.current : listRef.current?.querySelector<HTMLButtonElement>(`[data-nudge="${row}"]`);
    target?.focus();
  }, [picking, busy]);
  const closePicker = () => {
    restoreFocus.current = pickingRef.current?.id ?? null;
    setPicking(null);
  };

  /** Files that were new when you opened the tab: they keep a "New" mark while you're here. */
  const [newIds, setNewIds] = useState<Set<string>>(() => new Set());
  // Opening the tab refreshes a list that's more than a minute old, and counts what's new as seen.
  useEffect(() => {
    void window.contacts.lendersOpened().then((lenders) => {
      setNewIds(new Set(lenders.files.filter((f) => f.isNew).map((f) => f.submissionId)));
      useContactsStore.setState({ lenders: { ...lenders, newCount: 0, files: lenders.files.map((f) => ({ ...f, isNew: false })) } });
    });
  }, []);
  const clientOf = (f: LenderBoardFile) => (f.clientContactId ? contacts.find((c) => c.id === f.clientContactId) : undefined);
  const callClient = (c: Contact) => {
    const number = preferredPhone(c, "call");
    if (!number) return showToast(`No phone number for ${c.name}.`, "error");
    void window.contacts.dial({ action: "call", phone: number.phone, contactId: c.id }).then((r) => (!r.ok ? showToast(r.error, "error") : r.message ? showToast(r.message) : undefined));
  };
  const emailClient = (c: Contact) => {
    if (!c.email) return showToast(`No email address for ${c.name}.`, "error");
    void window.contacts.email(c.email, c.id).then((r) => void (!r.ok && showToast(r.error, "error")));
  };

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: state.files.length, lender: 0, broker: 0, approved: 0 };
    for (const f of state.files) c[f.kind]++;
    return c;
  }, [state.files]);
  const visible = filter === "all" ? state.files : state.files.filter((f) => f.kind === filter);
  const lenderContacts = useMemo(() => contacts.filter((c) => /lender|funder/i.test(c.group ?? "") && c.email?.trim()), [contacts]);
  const today = localDay(new Date().toISOString());

  const refresh = () => void window.contacts.refreshLenders().then((lenders) => useContactsStore.setState({ lenders }));
  const open = (url?: string) => url && void window.contacts.openLink(url).then((r) => !r.ok && showToast(r.error, "error"));
  const nudge = async (f: LenderBoardFile, contactId: string | null, keep: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(f.submissionId);
    try {
      const r = await window.contacts.nudgeLender(f.submissionId, contactId, keep);
      if (!r.ok) return showToast(r.error, "error");
      useContactsStore.setState({ lenders: r.state });
      if (pickingRef.current?.id === f.submissionId) closePicker();
      showToast("Follow-up email opened in your mail app. Review it and send.");
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };
  const setRep = async (f: LenderBoardFile, contactId: string | null, name?: string) => {
    if (!f.funderId || inFlight.current) return;
    inFlight.current = true;
    try {
      const lenders = await window.contacts.setLenderRep(f.funderId, contactId);
      useContactsStore.setState({ lenders });
      closePicker();
      const now = lenders.files.find((x) => x.submissionId === f.submissionId)?.rep;
      showToast(
        contactId
          ? `${name} is now your rep for ${f.lender}.`
          : now
            ? `Using ${now.name}, linked to ${f.lender} in Salesforce.`
            : `Forgot your rep for ${f.lender}. You'll choose who to email next time.`,
      );
    } finally {
      inFlight.current = false;
    }
  };

  if (!state.enabled || !state.signedIn || state.availability === "unavailable") {
    const message = !state.enabled
      ? "The Lenders tab is off. Turn it on in Settings › Salesforce."
      : !state.signedIn
        ? "Sign in to Salesforce in Settings to see the files you have out with lenders."
        : state.reason ?? "Lender submissions aren't available in your Salesforce.";
    return (
      <div className="no-drag flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <Landmark className="h-6 w-6 text-muted-foreground" aria-hidden />
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">{message}</p>
        {state.enabled && !state.signedIn ? (
          <button type="button" className="fu-btn" onClick={() => void window.contacts.openSettings("salesforce")}>
            Open Salesforce settings
          </button>
        ) : null}
      </div>
    );
  }

  const daysText = (f: LenderBoardFile) => (f.days === undefined ? "" : `${f.days}d`);
  const daysTitle = (f: LenderBoardFile) =>
    f.since
      ? `${f.days ?? 0} ${state.dayMode === "business" ? "business " : ""}day${f.days === 1 ? "" : "s"} since ${dayLabel(f.since)} (${f.sinceFrom === "status" ? "last status update" : f.sinceFrom === "created" ? "added to Salesforce" : "submitted"})`
      : "No submit or status date in Salesforce";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="no-drag flex flex-wrap gap-1.5 px-3 pb-1.5" role="group" aria-label="Show">
        {FILTERS.map(([f, label]) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={cn("chip inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors", filter === f ? "chip-active" : "text-muted-foreground hover:text-foreground")}
          >
            {label} <span className="tabular-nums opacity-80">{counts[f]}</span>
          </button>
        ))}
      </div>
      <div className="no-drag flex items-center gap-2 px-3.5 pb-1.5">
        <p className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground" aria-live="polite">
          {state.fetching
            ? "Checking Salesforce…"
            : state.lastFetchAt
              ? `Last 90 days (approvals 30) · checked ${relativeTime(state.lastFetchAt)}${state.staleCount ? ` · ${state.staleCount} waiting over ${state.staleDays} ${state.dayMode === "business" ? "business " : ""}days` : ""}`
              : state.error
                ? "Couldn't check Salesforce"
                : "Not checked yet"}
        </p>
        <button type="button" onClick={refresh} disabled={state.fetching} aria-label="Refresh lender files" title="Refresh" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:opacity-50">
          {state.fetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </div>
      {state.error ? (
        <p role="alert" className="alert-error no-drag mx-3 mb-2 rounded-lg px-2.5 py-1.5 text-[11.5px]">
          Couldn&apos;t refresh{state.lastFetchAt ? " (showing the last list)" : ""}: {state.error}
        </p>
      ) : null}

      {visible.length === 0 ? (
        <p className="no-drag px-6 pt-8 text-center text-[12.5px] text-muted-foreground">
          {state.lastFetchAt
            ? filter === "all"
              ? "No files out with lenders on your open deals."
              : "Nothing here."
            : state.error && !state.fetching
              ? "Couldn't load your lender files yet. Try Refresh above."
              : "Loading your lender files…"}
        </p>
      ) : (
        <ul ref={listRef} className="no-drag min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3" aria-label="Lender files">
          {visible.map((f) => (
            <li
              key={f.submissionId}
              className={cn("contact-row rounded-2xl px-2.5", compact ? "py-1.5" : "py-2", f.stale && "lender-stale")}
              aria-label={`${f.merchant}, ${f.lender}, ${statusLabel(f.status)}${f.stale ? ", waiting too long" : ""}`}
            >
              <div className="flex items-center gap-1.5">
                <p className={cn("min-w-0 truncate font-medium leading-tight", compact ? "text-[13px]" : "text-sm")} title={f.dealName}>
                  {f.merchant}
                </p>
                {newIds.has(f.submissionId) || f.isNew ? <span className="chip-active shrink-0 rounded-full px-1.5 text-[11px] font-medium leading-[18px]">New</span> : null}
                {f.stale ? <span className="stale-chip shrink-0 rounded-full px-1.5 text-[11px] font-medium leading-[18px]">{f.kind === "broker" ? "Send items" : "Follow up"}</span> : null}
                <span className={cn("ml-auto shrink-0 pl-2 text-[11px] tabular-nums", f.stale ? "stale-text font-semibold" : "text-muted-foreground")} title={daysTitle(f)}>
                  {daysText(f)}
                </span>
              </div>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                <span className="text-foreground/85">{f.lender}</span> · {statusLabel(f.status)}
                {f.kind === "approved" ? (f.offer ? ` · ${shortMoney(f.offer.amount)} offer` : state.offersAvailable ? " · terms not recorded" : "") : ""}
              </p>
              {f.accepted && f.kind === "lender" ? <p className="text-[11px] text-muted-foreground/80">The client accepted another offer on this deal.</p> : null}
              {f.draftOpenedOn ? (
                <p className="text-[11px] text-muted-foreground/80">Follow-up email opened {f.draftOpenedOn === today ? "today" : dayLabel(f.draftOpenedOn)}.</p>
              ) : null}

              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {f.kind === "lender" ? (
                  <button
                    type="button"
                    data-nudge={f.submissionId}
                    className={cn("fu-btn aria-disabled:opacity-50", f.stale && "fu-btn-primary")}
                    aria-disabled={busy !== null || undefined}
                    aria-expanded={!f.rep ? picking?.id === f.submissionId : undefined}
                    aria-label={f.rep ? `Email ${f.rep.name} about ${f.merchant}` : `Choose who to email at ${f.lender} about ${f.merchant}`}
                    onClick={(e) => {
                      if (busy !== null) return; // stays focusable while an email opens, but does nothing
                      if (f.rep) return void nudge(f, f.rep.contactId, false);
                      triggerRef.current = e.currentTarget;
                      setPicking((p) => (p?.id === f.submissionId ? null : { id: f.submissionId, mode: "email" }));
                    }}
                    title={f.rep ? `Email ${f.rep.name} (${f.rep.email})` : "Choose who to email at this lender"}
                  >
                    {busy === f.submissionId ? <Loader2 className="h-3 w-3 animate-spin" /> : <Mail className="h-3 w-3" aria-hidden />}
                    {f.rep ? `Nudge ${f.rep.name.trim().split(/\s+/)[0]}` : "Nudge…"}
                  </button>
                ) : null}
                {(() => {
                  const c = f.kind !== "lender" ? clientOf(f) : undefined;
                  if (!c) return null;
                  const first = c.name.trim().split(/\s+/)[0] || c.name;
                  return (
                    <>
                      <button type="button" className={cn("fu-btn", f.kind === "approved" && "fu-btn-primary")} onClick={() => callClient(c)} aria-label={`Call ${c.name} about ${f.merchant}`} title={`Call ${c.name}`}>
                        <Phone className="h-3 w-3" aria-hidden /> Call {first}
                      </button>
                      <button type="button" className="fu-btn" onClick={() => emailClient(c)} aria-label={`Email ${c.name} about ${f.merchant}`} title={c.email ? `Email ${c.email}` : `No email for ${c.name}`}>
                        <Mail className="h-3 w-3" aria-hidden /> Email
                      </button>
                    </>
                  );
                })()}
                {f.url ? (
                  <button type="button" className="fu-btn" onClick={() => open(f.url)} aria-label={`Open ${f.lender}'s submission for ${f.merchant} in Salesforce`}>
                    <ExternalLink className="h-3 w-3" aria-hidden /> Salesforce
                  </button>
                ) : null}
                {f.kind === "lender" && f.rep && f.funderId ? (
                  <button
                    type="button"
                    className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    aria-expanded={picking?.id === f.submissionId && picking.mode === "rep"}
                    aria-label={`Change the rep for ${f.lender}`}
                    onClick={(e) => {
                      triggerRef.current = e.currentTarget;
                      setPicking((p) => (p?.id === f.submissionId && p.mode === "rep" ? null : { id: f.submissionId, mode: "rep" }));
                    }}
                  >
                    Change rep
                  </button>
                ) : null}
              </div>

              {picking?.id === f.submissionId ? (
                <div
                  ref={pickerRef}
                  role="group"
                  aria-labelledby={`picker-${f.submissionId}`}
                  onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), closePicker())}
                  className="mt-2 space-y-1.5 rounded-xl border border-foreground/10 p-2"
                >
                  <div className="flex items-center">
                    <p id={`picker-${f.submissionId}`} className="flex-1 text-[11.5px] font-medium">
                      {picking.mode === "rep" ? `Rep at ${f.lender}` : `Email who at ${f.lender}?`}
                    </p>
                    <button type="button" aria-label="Cancel" onClick={closePicker} className="inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10">
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                  {[...f.choices.map((c) => ({ ...c, suggested: true })), ...lenderContacts.filter((c) => !f.choices.some((x) => x.contactId === c.id)).map((c) => ({ contactId: c.id, name: c.name, company: c.company, email: c.email!, suggested: false }))].map((c) => (
                    <button
                      key={c.contactId}
                      type="button"
                      data-option
                      aria-disabled={busy !== null || undefined}
                      className="menu-item text-left aria-disabled:opacity-50"
                      onClick={() => (picking.mode === "rep" ? void setRep(f, c.contactId, c.name) : void nudge(f, c.contactId, remember))}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {c.name}
                        <span className="text-muted-foreground"> · {c.company || c.email}</span>
                      </span>
                      {c.contactId === f.rep?.contactId ? (
                        <span className="shrink-0 text-[10.5px] text-muted-foreground">current</span>
                      ) : c.suggested ? (
                        <span className="shrink-0 text-[10.5px] text-muted-foreground">match</span>
                      ) : null}
                    </button>
                  ))}
                  {!f.choices.length && !lenderContacts.length ? (
                    <p className="text-[11px] text-muted-foreground">No contacts in a &ldquo;Lenders&rdquo; group yet. Put lender reps in that group to pick them here.</p>
                  ) : null}
                  {picking.mode === "email" ? (
                    <>
                      <button type="button" data-option aria-disabled={busy !== null || undefined} className="menu-item text-left text-muted-foreground aria-disabled:opacity-50" onClick={() => void nudge(f, null, false)}>
                        Open the email with no recipient
                      </button>
                      {f.funderId ? (
                        <label className="flex items-center gap-1.5 pt-0.5 text-[11px] text-muted-foreground">
                          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Use this rep for {f.lender} next time
                        </label>
                      ) : null}
                    </>
                  ) : f.rep?.picked ? (
                    <button type="button" data-option className="menu-item text-left text-muted-foreground" onClick={() => void setRep(f, null)}>
                      Forget my choice (use the rep linked in Salesforce)
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
