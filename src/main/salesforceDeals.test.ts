import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Contact, Settings } from "@shared/types";
import { createContact } from "@shared/merge";

// Salesforce sync against a fake org: lender offers/submissions, paging, and what happens when a read fails.
const dir = mkdtempSync(path.join(tmpdir(), "qcf-sf-"));
writeFileSync(path.join(dir, "salesforce-tokens.bin"), JSON.stringify({ accessToken: "tok", instanceUrl: "https://acme.my.salesforce.com" }));
vi.mock("electron", () => ({ app: { getPath: () => dir }, safeStorage: { isEncryptionAvailable: () => false }, shell: {} }));

const state = { settings: { salesforce: { consumerKey: "k", loginUrl: "https://login.salesforce.com", showDeals: true } } as Settings, contacts: [] as Contact[] };
vi.mock("./store", () => ({ getState: () => state, setContacts: vi.fn(async (c: Contact[]) => (state.contacts = c)) }));

const OPP = "0065g00000XyZaBAAV";
const org = {
  describeFails: false,
  substageField: true,
  hideSubstageColumn: false,
  offersFail: false,
  substage: "Offer Pitched" as string | null,
  queries: [] as string[],
};
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const page = (records: unknown[], next?: string) => ok({ records, done: !next, ...(next ? { nextRecordsUrl: next } : {}) });

vi.stubGlobal("fetch", vi.fn(async (url: string) => {
  const u = new URL(url);
  if (u.pathname.endsWith("/sobjects/Opportunity/describe")) {
    if (org.describeFails) return new Response("[]", { status: 503 });
    return ok({ fields: [{ name: "StageName" }, ...(org.substageField ? [{ name: "Approval_Substage__c" }] : [])] });
  }
  if (u.pathname.endsWith("/sobjects")) return ok({ sobjects: [{ name: "McaApp__Offer__c", queryable: true }, { name: "McaApp__Submission__c", queryable: true }] });
  if (u.pathname.endsWith("/query/next-offers")) {
    // second page of offers: a usable offer from lender B
    return page([{ Id: "o3", McaApp__Opportunity__c: OPP, McaApp__Submission__c: "sB", McaApp__Funder__c: "fB", McaApp__Funder__r: { Name: "OnDeck" }, McaApp__Status__c: "Approved", McaApp__Approval_Date__c: "2026-12-01", McaApp__Amount__c: 45000 }]);
  }
  const q = u.searchParams.get("q") ?? "";
  org.queries.push(q);
  if (q.includes("FROM Contact")) return page([{ Id: "0035g00000AbCdEAAZ", Email: "dana@brightpath.com", AccountId: "0015g00000AbCdEAAZ", Account: { Name: "BrightPath" } }]);
  if (q.includes("FROM Lead")) return page([]);
  if (q.includes("FROM Opportunity")) {
    if (q.includes("Approval_Substage__c") && org.hideSubstageColumn) return new Response(JSON.stringify([{ message: "No such column 'Approval_Substage__c' on entity 'Opportunity'.", errorCode: "INVALID_FIELD" }]), { status: 400 });
    return page([{ Id: OPP, Name: "BrightPath - MCA", StageName: "Approved", Amount: 60000, CloseDate: "2026-12-20", ...(q.includes("Approval_Substage__c") ? { Approval_Substage__c: org.substage } : {}) }]);
  }
  if (q.includes("FROM McaApp__Offer__c")) {
    if (org.offersFail) return new Response(JSON.stringify([{ message: "REQUEST_LIMIT_EXCEEDED" }]), { status: 403 });
    return page(
      [
        { Id: "o1", McaApp__Opportunity__c: OPP, McaApp__Submission__c: "sA", McaApp__Funder__c: "fA", McaApp__Funder__r: { Name: "Kapitus" }, McaApp__Status__c: "Removed", McaApp__Approval_Date__c: "2026-12-01", McaApp__Amount__c: 80000 },
        { Id: "o2", McaApp__Opportunity__c: OPP, McaApp__Submission__c: "sA", McaApp__Funder__c: "fA", McaApp__Funder__r: { Name: "Kapitus" }, McaApp__Status__c: "Approved", McaApp__Approval_Date__c: "2026-12-01", McaApp__Amount__c: 40000 },
      ],
      "/services/data/v60.0/query/next-offers",
    );
  }
  if (q.includes("FROM McaApp__Submission__c")) {
    return page([
      { Id: "sA", McaApp__Opportunity__c: OPP, McaApp__Funder__c: "fA", McaApp__Funder__r: { Name: "Kapitus" }, McaApp__Status__c: "Approved" },
      { Id: "sB", McaApp__Opportunity__c: OPP, McaApp__Funder__c: "fB", McaApp__Funder__r: { Name: "OnDeck" }, McaApp__Status__c: "Contracts" },
      { Id: "sC", McaApp__Opportunity__c: OPP, McaApp__Funder__c: "fC", McaApp__Funder__r: { Name: "Fora" }, McaApp__Status__c: "Declined" },
    ]);
  }
  return new Response("[]", { status: 404 });
}));

const sf = await import("./salesforce");
const top = () => state.contacts[0].sf?.topDeal;

describe("Salesforce deal status sync", () => {
  beforeEach(() => {
    Object.assign(org, { describeFails: false, substageField: true, hideSubstageColumn: false, offersFail: false, substage: "Offer Pitched", queries: [] });
  });

  it("counts only usable offers, follows every page, and stores the offer step", async () => {
    state.contacts = [{ ...createContact({ name: "Dana Whitfield", email: "dana@brightpath.com" }, 0), id: "c1" }];
    const r = await sf.sfSync();
    expect(r.status.lastError).toBeUndefined();
    expect(top()).toMatchObject({ id: OPP, stage: "Approved", substage: "Offer Pitched", summary: { offers: 2, best: { amount: 45000, funder: "OnDeck" }, submissions: 3, declined: 1 } });
    expect(org.queries.some((q) => /LIMIT 2000/.test(q))).toBe(false);
  });

  it("keeps the saved lender summary when the offers read fails", async () => {
    org.offersFail = true;
    org.substage = "Accepted";
    await sf.sfSync();
    expect(top()).toMatchObject({ substage: "Accepted", summary: { offers: 2, best: { amount: 45000 } } });
  });

  it("falls back without the offer-step column when it disappears, keeping the saved step", async () => {
    org.hideSubstageColumn = true;
    const r = await sf.sfSync();
    expect(r.status.lastError).toBeUndefined();
    expect(top()).toMatchObject({ substage: "Accepted", summary: { offers: 2 } });
  });

  it("keeps both the step and the lender summary when the org check itself fails", async () => {
    org.hideSubstageColumn = true; // drops the cached field check, so the org is checked again…
    org.describeFails = true; // …and that check fails
    org.substage = "Funded?";
    const r = await sf.sfSync();
    expect(r.status.lastError).toBeUndefined();
    expect(top()).toMatchObject({ substage: "Accepted", summary: { offers: 2 } });
    expect(org.queries.some((q) => q.includes("McaApp__"))).toBe(false);
  });

  it("drawer: reports a lender read failure and doesn't cache it", async () => {
    org.offersFail = true;
    const first = await sf.sfDeals("c1");
    expect(first.error).toBeUndefined();
    expect(first.lenderError).toMatch(/Couldn't load lender offers/);
    expect(first.deals[0]).toMatchObject({ id: OPP, offers: undefined });
    expect(top()?.summary?.offers).toBe(2); // the row keeps what it had
    org.offersFail = false;
    const second = await sf.sfDeals("c1");
    expect(second.lenderError).toBeUndefined();
    expect(second.deals[0].offers?.map((o) => o.id)).toEqual(["o1", "o2", "o3"]);
  });
});
