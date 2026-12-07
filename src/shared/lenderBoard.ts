/**
 * Lender board: your files with lenders from the last 30 days, most recent approvals first. Built from the MCA app's
 * Salesforce records the Offer Tool's War Room reads (McaApp__Submission__c / McaApp__Offer__c), with
 * the War Room's meaning of each status:
 *
 * - UW (or a blank / unrecognised status): the lender has the file. These age, turn amber after a
 *   few business days and get a Nudge button.
 * - Items Missing / Requested Update: the lender is waiting on you (War Room: "collect the missing
 *   items"). Listed, never amber, no Nudge.
 * - Approved / Contracts: approved; shows the best usable offer, never amber.
 * - Declined / Funded / Closed (or a decline-like status): done, not listed.
 */
import { bestOffer, isDeclined, usableOffers, type DealOffer, type DealSubmission } from "./dealStatus";
import type { Contact } from "./types";

export type FileKind = "lender" | "broker" | "approved";

const BROKER = new Set(["Items Missing", "Requested Update"]);
const APPROVED = new Set(["Approved", "Contracts"]);
const DONE = new Set(["Funded", "Closed"]);
/** Opportunity stages the Offer Tool treats as finished, in case an org leaves them open. */
const FINISHED_STAGES = new Set(["Funded", "Funding Lost", "Declined", "Closed Won", "Closed Lost"]);

/** Where the file stands, or null when it's finished and doesn't belong on the board. */
export function classify(s: Pick<DealSubmission, "status" | "declineReason">): FileKind | null {
  const status = s.status?.trim() ?? "";
  if (DONE.has(status) || isDeclined(s)) return null;
  if (APPROVED.has(status)) return "approved";
  if (BROKER.has(status)) return "broker";
  return "lender";
}

/** Plain words for each status; anything unrecognised is shown as Salesforce has it. */
export function statusLabel(status: string | undefined): string {
  const s = status?.trim();
  if (!s) return "Status not set";
  if (s === "UW") return "In underwriting";
  if (s === "Items Missing") return "Lender needs items";
  if (s === "Requested Update") return "Lender requested an update";
  if (s === "Contracts") return "Contracts out";
  return s;
}

// --- Dates. Days are counted on calendar dates, never by dividing milliseconds (DST shifts those). ---

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A Salesforce DateTime as this computer's calendar date (an evening submission stays on its own day). */
export function localDay(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A Salesforce Date ("2026-12-04") as-is; never through new Date(), which would move it to the day before in US time. */
export function dateOnly(s: string | undefined): string | undefined {
  const m = s ? DAY.exec(s.trim().slice(0, 10)) : null;
  return m ? m[0] : undefined;
}

const toUtc = (day: string) => {
  const [, y, m, d] = DAY.exec(day)!;
  return Date.UTC(+y, +m - 1, +d);
};
const fromUtc = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The date the lender has had the file since: the later of when it was submitted and its last status date. */
export function waitSince(s: Pick<DealSubmission, "submitted" | "statusDate">, createdAt?: string): { day: string; from: "submitted" | "status" | "created" } | undefined {
  const submitted = localDay(s.submitted);
  const status = dateOnly(s.statusDate);
  if (submitted && status) return status > submitted ? { day: status, from: "status" } : { day: submitted, from: "submitted" };
  if (submitted) return { day: submitted, from: "submitted" };
  if (status) return { day: status, from: "status" };
  const created = localDay(createdAt);
  return created ? { day: created, from: "created" } : undefined;
}

/** nth weekday (0 = Sunday) of a month, or the last one when n is -1. */
function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  if (n > 0) {
    const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
    return fromUtc(Date.UTC(year, month, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7));
  }
  const lastDate = new Date(Date.UTC(year, month + 1, 0));
  return fromUtc(Date.UTC(year, month, lastDate.getUTCDate() - ((lastDate.getUTCDay() - weekday + 7) % 7)));
}

const holidayCache = new Map<number, Set<string>>();
/**
 * Bank holidays (Federal Reserve schedule) when lenders and ACH are closed. A holiday on a Sunday is
 * observed on Monday; on a Saturday the Fed stays open on Friday, so nothing moves.
 */
export function bankHolidays(year: number): Set<string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const fixed = [
    [0, 1],
    [5, 19],
    [6, 4],
    [10, 11],
    [11, 25],
  ].map(([m, d]) => {
    const t = Date.UTC(year, m, d);
    return new Date(t).getUTCDay() === 0 ? fromUtc(t + 86_400_000) : fromUtc(t);
  });
  const days = new Set([
    ...fixed,
    nthWeekday(year, 0, 1, 3), // Martin Luther King Jr. Day
    nthWeekday(year, 1, 1, 3), // Presidents Day
    nthWeekday(year, 4, 1, -1), // Memorial Day
    nthWeekday(year, 8, 1, 1), // Labor Day
    nthWeekday(year, 9, 1, 2), // Columbus Day
    nthWeekday(year, 10, 4, 4), // Thanksgiving
  ]);
  holidayCache.set(year, days);
  return days;
}

export type DayMode = "business" | "calendar";

/** Days after `since` up to and including `today`: business days skip weekends and bank holidays. */
export function daysWaiting(since: string, today: string, mode: DayMode): number {
  const start = toUtc(since);
  const end = toUtc(today);
  if (end <= start) return 0;
  if (mode === "calendar") return Math.round((end - start) / 86_400_000);
  let n = 0;
  for (let t = start + 86_400_000; t <= end; t += 86_400_000) {
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6 && !bankHolidays(new Date(t).getUTCFullYear()).has(fromUtc(t))) n++;
  }
  return n;
}

// --- Rows ---

export interface BoardOpportunity {
  id: string;
  name: string;
  accountId?: string;
  stage?: string;
  substage?: string;
  accountName?: string;
}

export interface BoardSubmission extends DealSubmission {
  opportunityId: string;
  createdAt?: string;
}

export interface LenderFile {
  submissionId: string;
  opportunityId: string;
  merchant: string;
  dealName: string;
  funderId?: string;
  lender: string;
  status?: string;
  kind: FileKind;
  /** Calendar date the wait is counted from. */
  since?: string;
  /** Calendar date it was submitted, when Salesforce has it. */
  submittedOn?: string;
  sinceFrom?: "submitted" | "status" | "created";
  /** The merchant already accepted an offer on this deal: other lenders' files don't need chasing. */
  accepted: boolean;
  offer?: { amount: number; payback?: number; termMonths?: number; rate?: number; schedule?: string };
  /** Approved, but no usable offer is recorded yet. */
  approvedNoTerms?: boolean;
}

/** Approvals expire after 30 days: older approvals aren't listed. */
export const RECENT_DAYS = 30;
/**
 * Files still with the lender (or waiting on you) stay longer: one a lender has sat on for 30+ days is
 * exactly the one to chase. Past 90 days with no change it's dead, and years-old leftovers stay off the board.
 */
export const OPEN_DAYS = 90;

const KIND_ORDER: Record<FileKind, number> = { approved: 0, broker: 1, lender: 2 };

/**
 * Recent files on your open deals: approved first (newest first), then the ones waiting on you (newest
 * first), then the ones with the lender, longest wait first so the ones to chase are on top. A file's
 * date is its last one (submitted or last status change, e.g. the approval): approvals are listed for
 * RECENT_DAYS, other open files for OPEN_DAYS. Files with no date at all are left out, as are finished
 * files and finished deals.
 */
export function buildFiles(opps: BoardOpportunity[], subs: BoardSubmission[], offers: DealOffer[], today: string = localDay(new Date().toISOString())!): LenderFile[] {
  const byOpp = new Map(opps.map((o) => [o.id, o]));
  const files: LenderFile[] = [];
  for (const s of subs) {
    const opp = byOpp.get(s.opportunityId);
    if (!opp || FINISHED_STAGES.has(opp.stage?.trim() ?? "")) continue;
    const kind = classify(s);
    if (!kind) continue;
    const since = waitSince(s, s.createdAt);
    if (!since || daysWaiting(since.day, today, "calendar") > (kind === "approved" ? RECENT_DAYS : OPEN_DAYS)) continue;
    const best = kind === "approved" ? bestOffer(usableOffers(offers, [s])) : undefined;
    files.push({
      submissionId: s.id,
      opportunityId: opp.id,
      merchant: opp.accountName?.trim() || opp.name,
      dealName: opp.name,
      funderId: s.funderId,
      lender: s.funder ?? "Unknown lender",
      status: s.status,
      kind,
      since: since?.day,
      sinceFrom: since?.from,
      submittedOn: localDay(s.submitted),
      accepted: opp.stage === "Approved" && opp.substage?.trim() === "Accepted",
      offer: best?.amount ? { amount: best.amount, payback: best.payback, termMonths: best.termMonths, rate: best.rate, schedule: best.schedule } : undefined,
      approvedNoTerms: kind === "approved" && !best,
    });
  }
  const byDate = (a: LenderFile, b: LenderFile) => (a.kind === "lender" ? (a.since ?? "").localeCompare(b.since ?? "") : (b.since ?? "").localeCompare(a.since ?? ""));
  return files.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || byDate(a, b) || a.merchant.localeCompare(b.merchant) || a.lender.localeCompare(b.lender));
}

/** Waiting on the lender for more than `afterDays` days (and the merchant hasn't already picked another offer). */
export function isStale(f: Pick<LenderFile, "kind" | "since" | "accepted">, today: string, afterDays: number, mode: DayMode, nudgedOn?: string): boolean {
  if (f.kind !== "lender" || f.accepted || !f.since) return false;
  // A follow-up email you opened counts as fresh contact for the same number of days.
  const since = nudgedOn && nudgedOn > f.since ? nudgedOn : f.since;
  return daysWaiting(since, today, mode) > afterDays;
}

// --- Lender reps ---

const LEGAL = /\b(llc|l\.l\.c\.|inc|incorporated|corp|corporation|co|company|ltd|lp|llp|group|holdings)\b\.?/gi;
/** "Everest Business Funding, LLC (Renewal)" -> "everest business funding" */
export function lenderKey(name: string | undefined): string {
  return (name ?? "")
    .toLowerCase()
    .replace(/\((?:renewal|new|resubmit(?:ted)?)\)/g, "")
    .replace(LEGAL, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const isLenderContact = (c: Contact) => /lender|funder/i.test(c.group ?? "") && Boolean(c.email?.trim());
const sameId = (a?: string, b?: string) => Boolean(a && b && a.slice(0, 15) === b.slice(0, 15));

/**
 * Who to email about a file: the rep you picked for this lender before, else the one Lenders-group
 * contact linked to that lender's Salesforce account. Contacts whose company only looks like the
 * lender's name are offered as choices, never picked for you.
 */
export function matchRep(
  file: Pick<LenderFile, "funderId" | "lender">,
  contacts: Contact[],
  chosen: Record<string, string>,
): { rep?: Contact; candidates: Contact[] } {
  const picked = file.funderId ? contacts.find((c) => c.id === chosen[file.funderId!] && c.email?.trim()) : undefined;
  if (picked) return { rep: picked, candidates: [] };
  const linked = contacts.filter((c) => isLenderContact(c) && sameId(c.sf?.accountId, file.funderId));
  if (linked.length === 1) return { rep: linked[0], candidates: [] };
  const key = lenderKey(file.lender);
  const named = key ? contacts.filter((c) => isLenderContact(c) && !linked.includes(c) && [c.company, c.sf?.accountName].some((n) => lenderKey(n) === key)) : [];
  return { candidates: [...linked, ...named] };
}

/** "Dec 3" for a calendar date, the same in every time zone. */
const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const shortDay = (day: string) => SHORT.format(new Date(toUtc(day)));

/** The follow-up email: short, with what the rep needs to find the file. You review and send it. */
export function nudgeDraft(f: Pick<LenderFile, "merchant" | "submittedOn">, rep?: Pick<Contact, "name">): { subject: string; body: string } {
  const when = f.submittedOn ? ` (submitted ${shortDay(f.submittedOn)})` : "";
  const hello = rep?.name.trim().split(/\s+/)[0];
  return {
    subject: `Status check: ${f.merchant}${when}`,
    body: [`Hi${hello ? ` ${hello}` : ""},`, "", `Checking in on ${f.merchant}${when}. Any update on where the file stands, or anything you need from us?`, "", "Thanks,"].join("\n"),
  };
}
