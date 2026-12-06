/**
 * Deal status under a contact's name: the deal's stage, the Offer Tool's offer step
 * (Opportunity.Approval_Substage__c: "Offer Pitched" / "Accepted"), the lender offers that came back
 * and where the file stands with each lender. Offers and submissions are the MCA app's records in
 * Salesforce (McaApp__Offer__c / McaApp__Submission__c), the same ones the Offer Tool's War Room reads.
 */

export interface DealOffer {
  id: string;
  funder?: string;
  status?: string;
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
  funder?: string;
  status?: string;
  submitted?: string;
  statusDate?: string;
  declineReason?: string;
}

/** What the contact row shows; stored on the contact so the list draws without a request. */
export interface DealSummary {
  offers: number;
  best?: { amount: number; funder?: string };
  submissions: number;
  declined: number;
}

const DEAD = /declin|reject|denied|expire|withdr|dead|cancel|lost/i;

export function isDeclined(s: Pick<DealSubmission, "status" | "declineReason">): boolean {
  return Boolean(s.declineReason?.trim()) || DEAD.test(s.status ?? "");
}

/** The largest live offer; on a tie, the one with the smaller payback. */
export function bestOffer(offers: DealOffer[]): DealOffer | undefined {
  return offers
    .filter((o) => typeof o.amount === "number" && o.amount > 0 && !DEAD.test(o.status ?? ""))
    .sort((a, b) => b.amount! - a.amount! || (a.payback ?? Infinity) - (b.payback ?? Infinity))[0];
}

export function summarizeDeal(offers: DealOffer[], submissions: DealSubmission[]): DealSummary | undefined {
  if (!offers.length && !submissions.length) return undefined;
  const best = bestOffer(offers);
  return {
    offers: offers.length,
    best: best ? { amount: best.amount!, funder: best.funder } : undefined,
    submissions: submissions.length,
    declined: submissions.filter(isDeclined).length,
  };
}

/** $50,000 -> "$50k", $1,250,000 -> "$1.25M", $7,500 -> "$7.5k". */
export function shortMoney(n: number): string {
  if (n >= 1_000_000) return `$${+(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${+(n / 1_000).toFixed(1)}k`;
  return `$${Math.round(n)}`;
}

/**
 * The one line under a name. Offers lead when there are any ("Best $50k of 2 offers · Approved ·
 * Offer Pitched · 1 declined"), since a narrow panel cuts the end of the line, not the start.
 */
export function dealLine(deal: { stage: string; substage?: string; amount?: number; summary?: DealSummary }): string {
  const parts: string[] = [];
  const s = deal.summary;
  if (s?.offers) parts.push(s.best ? `Best ${shortMoney(s.best.amount)} of ${s.offers} offer${s.offers === 1 ? "" : "s"}` : `${s.offers} offer${s.offers === 1 ? "" : "s"}`);
  parts.push(deal.stage);
  if (deal.substage && deal.substage !== deal.stage) parts.push(deal.substage);
  if (!s?.offers && deal.amount) parts.push(shortMoney(deal.amount));
  if (s?.submissions && !s.offers) parts.push(`with ${s.submissions} lender${s.submissions === 1 ? "" : "s"}`);
  if (s?.declined) parts.push(`${s.declined} declined`);
  return parts.join(" · ");
}

// --- Salesforce rows -> the shapes above (the widget reads them; it never writes these objects) ---

type Row = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const funderName = (r: Row) => text((r.McaApp__Funder__r as Row | null | undefined)?.Name);

export const OFFER_FIELDS =
  "Id, McaApp__Opportunity__c, McaApp__Funder__r.Name, McaApp__Status__c, McaApp__Amount__c, McaApp__Payback_Amt__c, McaApp__Payment_Amt__c, McaApp__PMT_Schedule__c, McaApp__Term_Months__c, McaApp__Rate__c";
export const SUBMISSION_FIELDS =
  "Id, McaApp__Opportunity__c, McaApp__Funder__r.Name, McaApp__Status__c, McaApp__Date_Submitted__c, McaApp__Status_Date__c, McaApp__DecliedReason__c";

export function offerFromRow(r: Row): DealOffer {
  return {
    id: String(r.Id),
    funder: funderName(r),
    status: text(r.McaApp__Status__c),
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
