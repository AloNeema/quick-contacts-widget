/**
 * Log a call to Salesforce the way the QCF Offer Tool's Today tab does, so both tools count calls
 * alike: a completed Task (TaskSubtype "Call") with subject "Call outcome: <label> — <business>" and
 * a description starting with the "[QCF_CALL_OUTCOME]" marker, plus an optional follow-up task.
 */
import type { Contact } from "./types";

/** The Offer Tool's outcome list (supabase/migrations/…today_call_outcomes.sql), same values and labels. */
export const CALL_OUTCOMES = [
  { value: "connected", label: "Connected", short: "Spoke" },
  { value: "no_answer", label: "No answer", short: "No answer" },
  { value: "voicemail", label: "Left voicemail", short: "Voicemail" },
  { value: "wrong_number", label: "Wrong number", short: "Wrong number" },
  { value: "callback", label: "Call back requested", short: "Call back" },
  { value: "sending_documents", label: "Sending documents", short: "Sending docs" },
  { value: "revised_offer", label: "Needs a revised offer", short: "Revised offer" },
  { value: "ready_to_proceed", label: "Ready to proceed", short: "Ready to proceed" },
  { value: "not_ready", label: "Not ready yet", short: "Not ready" },
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number]["value"];
/** Shown as one-click buttons; the rest sit under "More". */
export const QUICK_OUTCOMES: CallOutcome[] = ["connected", "no_answer", "voicemail", "wrong_number"];

export type FollowUpChoice = "none" | "tomorrow" | "3days" | "nextweek" | { date: string };

export const NOTES_LIMIT = 4000;
const SF_ID = (prefix: string) => new RegExp(`^${prefix}[a-zA-Z0-9]{12}([a-zA-Z0-9]{3})?$`);

/** A local calendar day as YYYY-MM-DD (Salesforce ActivityDate is a date, not a time). */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Follow-up due date: tomorrow, in 3 days, next Monday, or a picked date (never in the past). */
export function followUpDate(choice: FollowUpChoice, now: Date): string | null {
  if (choice === "none") return null;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (choice === "tomorrow") d.setDate(d.getDate() + 1);
  else if (choice === "3days") d.setDate(d.getDate() + 3);
  else if (choice === "nextweek") d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7));
  else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(choice.date)) return null;
    return choice.date < localDay(now) ? null : choice.date;
  }
  return localDay(d);
}

/** Where a call is filed: who (Contact or Lead) and, for a Contact, their open deal. */
export function callTarget(contact: Contact): { whoId: string; whatId?: string } | null {
  const sf = contact.sf;
  if (!sf) return null;
  if (sf.kind === "lead") return SF_ID("00Q").test(sf.id) ? { whoId: sf.id } : null; // a Lead task can't name a deal
  if (!SF_ID("003").test(sf.id)) return null;
  const deal = sf.topDeal?.id;
  return deal && SF_ID("006").test(deal) ? { whoId: sf.id, whatId: deal } : { whoId: sf.id };
}

export interface CallLogInput {
  outcome: CallOutcome;
  notes: string;
  followUp: FollowUpChoice;
}

/** The Task records to create, or an error a person can act on. */
export function buildCallTasks(contact: Contact, input: CallLogInput, now: Date): { call: Record<string, string>; followUp?: Record<string, string> } | { error: string } {
  const target = callTarget(contact);
  if (!target) return { error: `${contact.name} isn't linked to Salesforce yet, so there's nowhere to save this call. Run Salesforce sync first.` };
  const outcome = CALL_OUTCOMES.find((o) => o.value === input.outcome);
  if (!outcome) return { error: "Pick how the call went." };
  const notes = input.notes.trim();
  if (notes.length > NOTES_LIMIT) return { error: `Notes are limited to ${NOTES_LIMIT.toLocaleString()} characters.` };
  const business = (contact.sf?.accountName || contact.company || contact.name).trim().slice(0, 120) || "Client";
  const today = localDay(now);
  const who = { WhoId: target.whoId, ...(target.whatId ? { WhatId: target.whatId } : {}) };
  const call = {
    ...who,
    Subject: `Call outcome: ${outcome.label} — ${business}`,
    Description: `[QCF_CALL_OUTCOME]\nOutcome: ${outcome.label}\nNotes: ${notes || "No additional notes."}\nLogged from QCF Contacts`,
    ActivityDate: today,
    Status: "Completed",
    Priority: "Normal",
    TaskSubtype: "Call",
  };
  const due = followUpDate(input.followUp, now);
  if (input.followUp !== "none" && !due) return { error: "Pick a follow-up date from today on." };
  if (!due) return { call };
  const followUp = {
    ...who,
    Subject: `Follow up: ${contact.name.trim()} — ${business}`.slice(0, 255),
    Description: `Follow-up from a call on ${today} (${outcome.label}).${notes ? `\n${notes}` : ""}`,
    ActivityDate: due,
    // Status and type left to the org's defaults (open task), which every org has.
    Priority: "Normal",
  };
  return { call, followUp };
}
