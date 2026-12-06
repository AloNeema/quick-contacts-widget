import { describe, expect, it } from "vitest";
import { bestOffer, byDeal, dealLine, isDeclined, offerFromRow, shortMoney, submissionFromRow, summarizeDeal } from "./dealStatus";

const row = (o: Record<string, unknown>) => ({ McaApp__Opportunity__c: "006A", ...o });

describe("deal status", () => {
  it("reads Salesforce rows the way the War Room does", () => {
    const o = offerFromRow(row({ Id: "a1", McaApp__Funder__r: { Name: "Kapitus" }, McaApp__Status__c: "Approved", McaApp__Amount__c: 50000, McaApp__Payback_Amt__c: 67500, McaApp__PMT_Schedule__c: "Daily", McaApp__Term_Months__c: 9, McaApp__Rate__c: 1.35 }));
    expect(o).toEqual({ id: "a1", funder: "Kapitus", status: "Approved", amount: 50000, payback: 67500, payment: undefined, schedule: "Daily", termMonths: 9, rate: 1.35 });
    const s = submissionFromRow(row({ Id: "s1", McaApp__Funder__r: null, McaApp__Status__c: " ", McaApp__DecliedReason__c: "Too many positions" }));
    expect(s).toMatchObject({ id: "s1", funder: undefined, status: undefined, declineReason: "Too many positions" });
    expect(isDeclined(s)).toBe(true);
    expect(isDeclined({ status: "Declined" })).toBe(true);
    expect(isDeclined({ status: "Submitted" })).toBe(false);
  });

  it("picks the largest live offer, smaller payback on a tie", () => {
    const offers = [
      { id: "1", amount: 40000, payback: 52000 },
      { id: "2", amount: 60000, status: "Expired" },
      { id: "3", amount: 50000, payback: 70000 },
      { id: "4", amount: 50000, payback: 66000, funder: "OnDeck" },
      { id: "5" },
    ];
    expect(bestOffer(offers)?.id).toBe("4");
    expect(bestOffer([{ id: "x", status: "Declined", amount: 1 }])).toBeUndefined();
  });

  it("summarises offers and lenders for the row", () => {
    expect(summarizeDeal([], [])).toBeUndefined();
    const summary = summarizeDeal([{ id: "1", amount: 50000, funder: "OnDeck" }, { id: "2", amount: 30000 }], [{ id: "a", status: "Approved" }, { id: "b", status: "Declined" }, { id: "c", status: "Submitted" }]);
    expect(summary).toEqual({ offers: 2, best: { amount: 50000, funder: "OnDeck" }, submissions: 3, declined: 1 });
    expect(dealLine({ stage: "Approved", substage: "Offer Pitched", summary })).toBe("Best $50k of 2 offers · Approved · Offer Pitched · 1 declined");
    expect(dealLine({ stage: "Submitted", summary: { offers: 0, submissions: 4, declined: 0 } })).toBe("Submitted · with 4 lenders");
    expect(dealLine({ stage: "Qualification", amount: 25000 })).toBe("Qualification · $25k");
    expect(dealLine({ stage: "Approved", substage: "Approved" })).toBe("Approved");
  });

  it("formats money compactly", () => {
    expect([shortMoney(7500), shortMoney(50000), shortMoney(1250000), shortMoney(950)]).toEqual(["$7.5k", "$50k", "$1.25M", "$950"]);
  });

  it("groups rows by deal and skips rows without one", () => {
    const g = byDeal([row({ Id: "1" }), row({ Id: "2", McaApp__Opportunity__c: "006B" }), { Id: "3" }], (r) => r.Id);
    expect([...g.entries()]).toEqual([["006A", ["1"]], ["006B", ["2"]]]);
  });
});
