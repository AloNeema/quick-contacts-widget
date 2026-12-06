import { useState } from "react";
import { ChevronDown, Loader2, PhoneCall, X } from "lucide-react";
import { CALL_OUTCOMES, QUICK_OUTCOMES, localDay, type CallOutcome, type FollowUpChoice } from "@shared/callLog";
import { cn } from "@renderer/lib/utils";
import { useContactsStore } from "@renderer/store/useContacts";

const FOLLOW_UPS: { key: Exclude<FollowUpChoice, { date: string }>; label: string }[] = [
  { key: "none", label: "None" },
  { key: "tomorrow", label: "Tomorrow" },
  { key: "3days", label: "3 days" },
  { key: "nextweek", label: "Next week" },
];

/** After a call from the widget: how did it go? Saves the outcome (and a follow-up) to Salesforce. */
export function CallLogCard() {
  const call = useContactsStore((s) => s.pendingCall);
  const showToast = useContactsStore((s) => s.showToast);
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [more, setMore] = useState(false);
  const [notes, setNotes] = useState("");
  const [follow, setFollow] = useState<FollowUpChoice>("none");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [forCall, setForCall] = useState<string | null>(null);

  // A new call starts a clean card.
  if (call && call.id !== forCall) {
    setForCall(call.id);
    setOutcome(null);
    setMore(false);
    setNotes("");
    setFollow("none");
    setError("");
  }
  if (!call) return null;

  const first = call.name.split(" ")[0];
  const dismiss = () => void window.contacts.dismissCall(call.id).then((p) => useContactsStore.setState({ pendingCall: p }));
  const save = async () => {
    if (!outcome || saving) return;
    setSaving(true);
    setError("");
    try {
      const r = await window.contacts.logCall(call.id, { outcome, notes, followUp: follow });
      if (r.ok) {
        useContactsStore.setState({ pendingCall: null });
        showToast(r.message);
      } else setError(r.error);
    } finally {
      setSaving(false);
    }
  };
  const chip = (active: boolean) =>
    cn(
      "no-drag rounded-full border px-2.5 py-1 text-[11.5px] transition-colors",
      active ? "border-primary bg-primary text-primary-foreground" : "border-foreground/15 text-foreground/85 hover:border-primary/60 hover:bg-primary/10",
    );
  const extra = CALL_OUTCOMES.filter((o) => !QUICK_OUTCOMES.includes(o.value));
  const pickedExtra = extra.find((o) => o.value === outcome);

  return (
    <section aria-label={`Log the call with ${call.name}`} className="no-drag glass-inset relative z-20 mx-3 mb-3 space-y-2 rounded-2xl px-3 py-2.5 animate-fade-up">
      <div className="flex items-center gap-2">
        <PhoneCall className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        <p className="min-w-0 flex-1 truncate text-[12.5px] font-medium">How did the call with {first} go?</p>
        <button type="button" onClick={dismiss} aria-label="Skip logging this call" title="Skip" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {!call.linked ? (
        <p className="text-[11.5px] leading-snug text-muted-foreground">
          {call.name} isn&apos;t linked to Salesforce, so there&apos;s nowhere to save this call. Salesforce sync links people by email.
        </p>
      ) : (
        <>
          <div role="radiogroup" aria-label="Call outcome" className="flex flex-wrap gap-1.5">
            {QUICK_OUTCOMES.map((v) => {
              const o = CALL_OUTCOMES.find((x) => x.value === v)!;
              return (
                <button key={v} type="button" role="radio" aria-checked={outcome === v} className={chip(outcome === v)} onClick={() => setOutcome(v)}>
                  {o.short}
                </button>
              );
            })}
            <button type="button" aria-expanded={more} className={chip(Boolean(pickedExtra))} onClick={() => setMore((m) => !m)}>
              {pickedExtra ? pickedExtra.short : "More"} <ChevronDown className={cn("inline h-3 w-3 transition-transform", more && "rotate-180")} aria-hidden />
            </button>
          </div>
          {more ? (
            <div role="radiogroup" aria-label="More outcomes" className="flex flex-wrap gap-1.5">
              {extra.map((o) => (
                <button key={o.value} type="button" role="radio" aria-checked={outcome === o.value} className={chip(outcome === o.value)} onClick={() => { setOutcome(o.value); setMore(false); }}>
                  {o.label}
                </button>
              ))}
            </div>
          ) : null}

          <input
            value={notes}
            maxLength={4000}
            onChange={(e) => setNotes(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void save()}
            placeholder="Note (optional)"
            aria-label="Call note"
            className="glass-inset h-8 w-full rounded-lg bg-transparent px-2.5 text-[12px] text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          />

          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Follow up">
            <span className="text-[11px] text-muted-foreground">Follow up</span>
            {FOLLOW_UPS.map((f) => (
              <button key={f.key} type="button" role="radio" aria-checked={follow === f.key} className={chip(follow === f.key)} onClick={() => setFollow(f.key)}>
                {f.label}
              </button>
            ))}
            <input
              type="date"
              min={localDay(new Date())}
              value={typeof follow === "object" ? follow.date : ""}
              onChange={(e) => setFollow(e.target.value ? { date: e.target.value } : "none")}
              aria-label="Follow-up date"
              className={cn(chip(typeof follow === "object"), "h-[26px] w-[118px] bg-transparent")}
            />
          </div>

          {error ? <p role="alert" className="alert-error rounded-lg px-2.5 py-1.5 text-[11.5px]">{error}</p> : null}

          <div className="flex items-center gap-1.5">
            <button type="button" className="fu-btn fu-btn-primary" disabled={!outcome || saving} onClick={() => void save()}>
              {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : null} Save to Salesforce
            </button>
            <button type="button" className="fu-btn" onClick={dismiss}>
              Skip
            </button>
          </div>
        </>
      )}
    </section>
  );
}
