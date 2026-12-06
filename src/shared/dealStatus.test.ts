import { describe, expect, it } from "vitest";
import { bestOffer, byDeal, dealLine, isDeclined, offerFromRow, shortMoney, submissionFromRow, summarizeDeal, usableOffers, type DealOffer, type DealSubmission } from "./dealStatus";

const row = (o: Record<string, unknown>) => ({ McaApp__Opportunity__c: "006A", ...o });
const sub = (id: string, status: string, funderId = `f-${id}`, extra: Partial<DealSubmission> = {}): DealSubmission => ({ id, status, funderId, funder: `Lender ${id}`, ...extra });
const offer = (id: string, submissionId: string, amount: number, extra: Partial<DealOffer> = {}): DealOffer => ({ id, submissionId, funderId: `f-${submissionId}`, funder: `Lender ${submissionId}`, amount, approvedOn: "2026-12-01", status: "Approved", ...extra });

describe("deal status", () => {
  it("reads Salesforce rows the way the War Room does", () => {
    const o = offerFromRow(row({ Id: "a1", McaApp__Submission__c: "s1", McaApp__Funder__c: "f1", McaApp__Funder__r: { Name: "Kapitus" }, McaApp__Status__c: "Approved", McaApp__Approval_Date__c: "2026-12-01", McaApp__Amount__c: 50000, McaApp__Payback_Amt__c: 67500, McaApp__PMT_Schedule__c: "Daily", McaApp__Term_Months__c: 9, McaApp__Rate__c: 1.35 }));
    expect(o).toEqual({ id: "a1", submissionId: "s1", funderId: "f1", funder: "Kapitus", status: "Approved", approvedOn: "2026-12-01", amount: 50000, payback: 67500, payment: undefined, schedule: "Daily", termMonths: 9, rate: 1.35 });
    const s = submissionFromRow(row({ Id: "s1", McaApp__Funder__c: "f1", McaApp__Funder__r: null, McaApp__Status__c: " ", McaApp__DecliedReason__c: "Too many positions" }));
    expect(s).toMatchObject({ id: "s1", funderId: "f1", funder: undefined, status: undefined, declineReason: "Too many positions" });
  });

  it("decides declines from the status, using the reason only when there is no status", () => {
    expect(isDeclined({ status: undefined, declineReason: "Too many positions" })).toBe(true);
    expect(isDeclined({ status: "Declined" })).toBe(true);
    expect(isDeclined({ status: "Approved", declineReason: "Too many positions" })).toBe(false);
    expect(isDeclined({ status: "Funded" })).toBe(false);
    expect(isDeclined({ status: "UW" })).toBe(false);
  });

  it("counts only usable offers: approved submission, same lender, approval date, not Rejected/Removed/Revision", () => {
    const subs = [sub("A", "Approved"), sub("B", "Contracts"), sub("C", "Declined"), sub("D", "UW")];
    const offers = [
      offer("1", "A", 80000, { status: "Removed" }),
      offer("2", "A", 60000, { status: "Revision" }),
      offer("3", "A", 40000),
      offer("4", "B", 55000),
      offer("5", "C", 90000), // declined submission
      offer("6", "D", 70000), // still in underwriting
      offer("7", "B", 99000, { approvedOn: undefined }), // no approval date
      offer("8", "B", 95000, { funderId: "someone-else" }), // different lender than the submission
      offer("9", "Z", 97000), // no such submission
    ];
    expect(usableOffers(offers, subs).map((o) => o.id)).toEqual(["3", "4"]);
    expect(summarizeDeal(offers, subs)).toEqual({ offers: 2, best: { amount: 55000, funder: "Lender B" }, submissions: 4, declined: 1 });
    expect(summarizeDeal([], [])).toBeUndefined();
    // No lender id on either side: the War Room can't match it, so neither do we.
    expect(usableOffers([offer("10", "A", 150000, { funderId: undefined })], subs)).toEqual([]);
    expect(usableOffers([offer("11", "E", 90000, { funderId: "f-anyone" })], [sub("E", "Approved", undefined as unknown as string)].map((x) => ({ ...x, funderId: undefined })))).toEqual([]);
  });

  it("picks the largest offer, smaller payback on a tie", () => {
    expect(bestOffer([{ id: "1", amount: 40000, payback: 52000 }, { id: "3", amount: 50000, payback: 70000 }, { id: "4", amount: 50000, payback: 66000 }, { id: "5" }])?.id).toBe("4");
    expect(bestOffer([])).toBeUndefined();
  });

  it("writes the row line most specific first", () => {
    const summary = { offers: 2, best: { amount: 50000, funder: "OnDeck" }, submissions: 4, declined: 1 };
    expect(dealLine({ stage: "Approved", substage: "Offer Pitched", summary })).toBe("Offer Pitched · best $50k of 2 · 4 lenders, 1 declined");
    expect(dealLine({ stage: "Underwriting", summary: { offers: 0, submissions: 3, declined: 0 } })).toBe("Underwriting · 3 lenders");
    expect(dealLine({ stage: "Qualification", amount: 25000 })).toBe("Qualification · $25k");
    expect(dealLine({ stage: "Approved", substage: " ", amount: 25000 })).toBe("Approved · $25k");
    expect(dealLine({ stage: "Approved", summary: { offers: 1, submissions: 1, declined: 0 } })).toBe("Approved · 1 offer · 1 lender");
    // A step left over from when the deal was Approved doesn't hide where it is now.
    expect(dealLine({ stage: "Contracts", substage: "Accepted", summary })).toBe("Contracts · best $50k of 2 · 4 lenders, 1 declined");
    expect(dealLine({ stage: "Approved", amount: -1500 })).toBe("Approved");
  });

  it("formats money compactly, choosing the unit after rounding", () => {
    expect([shortMoney(7500), shortMoney(50000), shortMoney(1250000), shortMoney(950)]).toEqual(["$7.5k", "$50k", "$1.25M", "$950"]);
    expect([shortMoney(999999), shortMoney(999.5), shortMoney(999949)]).toEqual(["$1M", "$1k", "$999.9k"]);
    expect([shortMoney(-1500), shortMoney(-1250000)]).toEqual(["-$1.5k", "-$1.25M"]);
  });

  it("groups rows by deal and skips rows without one", () => {
    const g = byDeal([row({ Id: "1" }), row({ Id: "2", McaApp__Opportunity__c: "006B" }), { Id: "3" }], (r) => r.Id);
    expect([...g.entries()]).toEqual([["006A", ["1"]], ["006B", ["2"]]]);
  });
});
