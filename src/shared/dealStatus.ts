/**
 * Deal status under a contact's name: the deal's stage, the Offer Tool's offer step
 * (Opportunity.Approval_Substage__c: "Offer Pitched" / "Accepted"), the lender offers that came back
 * and where the file stands with each lender. Offers and submissions are the MCA app's records in
 * Salesforce (McaApp__Offer__c / McaApp__Submission__c), read the same way as the Offer Tool's War Room
 * (supabase/functions/_shared/war-room/activity.ts): an offer only counts as usable terms when its
 * submission is Approved or Contracts, it matches that submission's lender, it has an approval date,
 * and it is not Rejected, Removed or Revision. An offer row alone never establishes approval.
 */

export interface DealOffer {
  id: string;
  submissionId?: string;
  funderId?: string;
  funder?: string;
  status?: string;
  /** McaApp__Approval_Date__c */
  approvedOn?: string;
  amount?: number;
  payback?: number;
  payment?: number;
  /** "Daily", "Weekly"… as Salesforce stores it. */
  schedule?: string;
  termMonths?: number;
  /** Factor rate. */
  rate?: number;
}

export interface DealSubmission {
  id: string;
  funderId?: string;
  funder?: string;
  status?: string;
  submitted?: string;
  statusDate?: string;
  declineReason?: string;
}

/** What the contact row shows; stored on the contact so the list draws without a request. */
export interface DealSummary {
  /** Usable offers only (see the file comment). */
  offers: number;
  best?: { amount: number; funder?: string };
  submissions: number;
  declined: number;
}

/** Submission statuses that record a lender approval (War Room: isApprovedSubmission). */
const APPROVED_SUBMISSION = new Set(["Approved", "Contracts"]);
/** Offer statuses that are never usable terms (War Room: usableOffers). */
const DEAD_OFFER = new Set(["Rejected", "Removed", "Revision"]);
const DECLINED = /declin|reject|denied|withdr|cancel/i;

/** McaApp__Status__c is the authority; a leftover decline reason counts only when there is no status. */
export function isDeclined(s: Pick<DealSubmission, "status" | "declineReason">): boolean {
  const status = s.status?.trim();
  return status ? DECLINED.test(status) : Boolean(s.declineReason?.trim());
}

/** Offers that are real terms a merchant can be quoted, by the War Room's rule. */
export function usableOffers(offers: DealOffer[], submissions: DealSubmission[]): DealOffer[] {
  const approved = new Map(submissions.filter((s) => APPROVED_SUBMISSION.has(s.status ?? "")).map((s) => [s.id, s]));
  return offers.filter((o) => {
    const sub = o.submissionId ? approved.get(o.submissionId) : undefined;
    // Same lender on both sides, as the War Room requires (it refuses a submission with no lender).
    return Boolean(sub && sub.funderId && o.funderId && sub.funderId === o.funderId && o.approvedOn && !DEAD_OFFER.has(o.status ?? ""));
  });
}

/** The largest of the given offers; on a tie, the one with the smaller payback. Pass usable offers. */
export function bestOffer(offers: DealOffer[]): DealOffer | undefined {
  return offers
    .filter((o) => typeof o.amount === "number" && o.amount > 0)
    .sort((a, b) => b.amount! - a.amount! || (a.payback ?? Infinity) - (b.payback ?? Infinity))[0];
}

export function summarizeDeal(offers: DealOffer[], submissions: DealSubmission[]): DealSummary | undefined {
  if (!offers.length && !submissions.length) return undefined;
  const usable = usableOffers(offers, submissions);
  const best = bestOffer(usable);
  return {
    offers: usable.length,
    best: best ? { amount: best.amount!, funder: best.funder } : undefined,
    submissions: submissions.length,
    declined: submissions.filter(isDeclined).length,
  };
}

/** $50,000 -> "$50k", $1,250,000 -> "$1.25M", $7,500 -> "$7.5k", $999,999 -> "$1M". */
export function shortMoney(n: number): string {
  if (n < 0) return `-${shortMoney(-n)}`;
  const k = +(n / 1_000).toFixed(1);
  if (k >= 1_000) return `$${+(n / 1_000_000).toFixed(2)}M`;
  const whole = Math.round(n);
  if (whole >= 1_000) return `$${k}k`;
  return `$${whole}`;
}

/**
 * The one line under a name, most specific first so a narrow panel cuts the least useful end:
 * the Offer Tool's step (or the stage), then the best usable offer, then the lenders.
 * "Offer Pitched · best $50k of 2 · 4 lenders, 1 declined"
 *
 * The Offer Tool keeps the step current only while the deal is Approved; on any other stage a
 * leftover step would hide where the deal really is, so the stage shows instead.
 */
export function dealLine(deal: { stage: string; substage?: string; amount?: number; summary?: DealSummary }): string {
  const step = deal.substage?.trim();
  const parts = [deal.stage === "Approved" && step ? step : deal.stage];
  const s = deal.summary;
  if (s?.offers) parts.push(s.best ? `best ${shortMoney(s.best.amount)} of ${s.offers}` : `${s.offers} offer${s.offers === 1 ? "" : "s"}`);
  else if (deal.amount && deal.amount > 0) parts.push(shortMoney(deal.amount));
  if (s?.submissions) parts.push(`${s.submissions} lender${s.submissions === 1 ? "" : "s"}${s.declined ? `, ${s.declined} declined` : ""}`);
  return parts.join(" · ");
}

// --- Salesforce rows -> the shapes above (the widget reads them; it never writes these objects) ---

type Row = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const funderName = (r: Row) => text((r.McaApp__Funder__r as Row | null | undefined)?.Name);

export const OFFER_FIELDS =
  "Id, McaApp__Opportunity__c, McaApp__Submission__c, McaApp__Funder__c, McaApp__Funder__r.Name, McaApp__Status__c, McaApp__Approval_Date__c, McaApp__Amount__c, McaApp__Payback_Amt__c, McaApp__Payment_Amt__c, McaApp__PMT_Schedule__c, McaApp__Term_Months__c, McaApp__Rate__c";
export const SUBMISSION_FIELDS =
  "Id, McaApp__Opportunity__c, McaApp__Funder__c, McaApp__Funder__r.Name, McaApp__Status__c, McaApp__Date_Submitted__c, McaApp__Status_Date__c, McaApp__DecliedReason__c";

export function offerFromRow(r: Row): DealOffer {
  return {
    id: String(r.Id),
    submissionId: text(r.McaApp__Submission__c),
    funderId: text(r.McaApp__Funder__c),
    funder: funderName(r),
    status: text(r.McaApp__Status__c),
    approvedOn: text(r.McaApp__Approval_Date__c),
    amount: num(r.McaApp__Amount__c),
    payback: num(r.McaApp__Payback_Amt__c),
    payment: num(r.McaApp__Payment_Amt__c),
    schedule: text(r.McaApp__PMT_Schedule__c),
    termMonths: num(r.McaApp__Term_Months__c),
    rate: num(r.McaApp__Rate__c),
  };
}

export function submissionFromRow(r: Row): DealSubmission {
  return {
    id: String(r.Id),
    funderId: text(r.McaApp__Funder__c),
    funder: funderName(r),
    status: text(r.McaApp__Status__c),
    submitted: text(r.McaApp__Date_Submitted__c),
    statusDate: text(r.McaApp__Status_Date__c),
    declineReason: text(r.McaApp__DecliedReason__c),
  };
}

/** Group rows by their deal id. */
export function byDeal<T>(rows: Row[], map: (r: Row) => T): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const id = text(r.McaApp__Opportunity__c);
    if (!id) continue;
    const list = out.get(id) ?? [];
    list.push(map(r));
    out.set(id, list);
  }
  return out;
}
