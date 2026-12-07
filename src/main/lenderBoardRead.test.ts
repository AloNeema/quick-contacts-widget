import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Settings } from "@shared/types";

// readLenderBoard against a fake org: the three queries, paging, and what a refusal or limit looks like.
const dir = mkdtempSync(path.join(tmpdir(), "qcf-lb-"));
writeFileSync(path.join(dir, "salesforce-tokens.bin"), JSON.stringify({ accessToken: "tok", instanceUrl: "https://acme.my.salesforce.com" }));
vi.mock("electron", () => ({ app: { getPath: () => dir }, safeStorage: { isEncryptionAvailable: () => false }, shell: {} }));
const state = { settings: { salesforce: { consumerKey: "k", loginUrl: "https://login.salesforce.com", showDeals: true } } as Settings, contacts: [] };
vi.mock("./store", () => ({ getState: () => state, setContacts: vi.fn() }));

const ME = "0055g00000MeMeMAAV";
const S1 = "a0S5g00000Sub01AAA", S2 = "a0S5g00000Sub02AAA", S3 = "a0S5g00000Sub03AAA";
const org = { submissionsObject: true, substageColumn: true, subsError: null as null | { status: number; body: unknown }, offersError: null as null | { status: number; body: unknown }, describeLimited: false, queries: [] as string[] };
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const page = (records: unknown[], next?: string) => ok({ records, done: !next, ...(next ? { nextRecordsUrl: next } : {}) });
const sub = (id: string, status: string) => ({ Id: id, McaApp__Opportunity__c: "006A", McaApp__Funder__c: `001${id}`, McaApp__Funder__r: { Name: `Lender ${id}` }, McaApp__Status__c: status, McaApp__Date_Submitted__c: "2026-12-01T15:00:00.000+0000", CreatedDate: "2026-12-01T15:00:00.000+0000" });

vi.stubGlobal("fetch", vi.fn(async (url: string) => {
  const u = new URL(url);
  if (u.pathname.endsWith("/sobjects/Opportunity/describe") && org.describeLimited) return new Response(JSON.stringify([{ message: "TotalRequests Limit exceeded.", errorCode: "REQUEST_LIMIT_EXCEEDED" }]), { status: 403 });
  if (u.pathname.endsWith("/sobjects/Opportunity/describe")) return ok({ fields: [{ name: "StageName" }, ...(org.substageColumn ? [{ name: "Approval_Substage__c" }] : [])] });
  if (u.pathname.endsWith("/sobjects")) return ok({ sobjects: [{ name: "McaApp__Offer__c", queryable: true }, { name: "McaApp__Submission__c", queryable: org.submissionsObject }] });
  if (u.pathname.endsWith("/query/next-subs")) return page([sub(S3, "Approved")]);
  const q = u.searchParams.get("q") ?? "";
  org.queries.push(q);
  if (q.startsWith("SELECT Id, Name, StageName")) return page([{ Id: "006A", Name: "BrightPath - MCA", StageName: "Submitted", Account: { Name: "BrightPath LLC" }, ...(q.includes("Approval_Substage__c") ? { Approval_Substage__c: null } : {}) }]);
  if (q.includes("FROM McaApp__Submission__c")) {
    if (org.subsError) return new Response(JSON.stringify(org.subsError.body), { status: org.subsError.status });
    return page([sub(S1, "UW"), sub(S2, "Items Missing")], "/services/data/v60.0/query/next-subs");
  }
  if (q.includes("FROM McaApp__Offer__c") && org.offersError) return new Response(JSON.stringify(org.offersError.body), { status: org.offersError.status });
  if (q.includes("FROM McaApp__Offer__c")) return page([{ Id: "o1", McaApp__Opportunity__c: "006A", McaApp__Submission__c: S3, McaApp__Funder__c: `001${S3}`, McaApp__Status__c: "Approved", McaApp__Approval_Date__c: "2026-12-02", McaApp__Amount__c: 50000 }]);
  return new Response("[]", { status: 404 });
}));

let sf: typeof import("./salesforce");

describe("lender board read", () => {
  beforeEach(async () => {
    Object.assign(org, { submissionsObject: true, substageColumn: true, subsError: null, offersError: null, describeLimited: false, queries: [] });
    vi.resetModules();
    sf = await import("./salesforce");
  });

  it("reads your open deals, their open submissions (every page) and offers on approved ones only", async () => {
    const r = await sf.readLenderBoard(ME);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.opps).toEqual([{ id: "006A", name: "BrightPath - MCA", stage: "Submitted", substage: undefined, accountName: "BrightPath LLC" }]);
    expect(r.subs.map((x) => [x.id, x.status, x.opportunityId])).toEqual([[S1, "UW", "006A"], [S2, "Items Missing", "006A"], [S3, "Approved", "006A"]]);
    expect(r.offers.map((o) => o.id)).toEqual(["o1"]);
    const [opps, subs, offers] = org.queries;
    expect(opps).toContain(`OwnerId = '${ME}' AND IsClosed = false`);
    expect(subs).toContain(`McaApp__Opportunity__c IN (SELECT Id FROM Opportunity WHERE OwnerId = '${ME}' AND IsClosed = false)`);
    expect(subs).toContain("NOT IN ('Declined', 'Funded', 'Closed')");
    expect(subs).not.toMatch(/LIMIT/);
    expect(subs).toContain("LastModifiedDate = LAST_N_DAYS:100"); // years of leftover open files aren't re-read
    expect(opps).toContain("AccountId"); // to find the client on approved files
    expect(offers).toContain(`McaApp__Submission__c IN ('${S3}')`);
  });

  it("says the board isn't available, never 'nothing waiting', when submissions can't be read", async () => {
    org.submissionsObject = false;
    expect(await sf.readLenderBoard(ME)).toMatchObject({ kind: "unavailable" });
    vi.resetModules();
    sf = await import("./salesforce");
    org.submissionsObject = true;
    org.subsError = { status: 400, body: [{ message: "No such column 'McaApp__Status_Date__c' on entity 'McaApp__Submission__c'.", errorCode: "INVALID_FIELD" }] };
    expect(await sf.readLenderBoard(ME)).toMatchObject({ kind: "unavailable", reason: expect.stringContaining("No such column") });
  });

  it("still lists the files when only an offer field is hidden", async () => {
    org.offersError = { status: 400, body: [{ message: "No such column 'McaApp__Rate__c' on entity 'McaApp__Offer__c'.", errorCode: "INVALID_FIELD" }] };
    const r = await sf.readLenderBoard(ME);
    expect(r).toMatchObject({ kind: "ok", offersAvailable: false, offers: [] });
    if (r.kind === "ok") expect(r.subs).toHaveLength(3);
  });

  it("recognises the API limit even when it's the org check that hits it", async () => {
    org.describeLimited = true;
    expect(await sf.readLenderBoard(ME)).toMatchObject({ kind: "error", rateLimited: true });
  });

  it("reports an API limit so the tab can back off, and refuses a bad user id", async () => {
    org.subsError = { status: 403, body: [{ message: "TotalRequests Limit exceeded.", errorCode: "REQUEST_LIMIT_EXCEEDED" }] };
    expect(await sf.readLenderBoard(ME)).toMatchObject({ kind: "error", rateLimited: true });
    org.subsError = { status: 503, body: [{ message: "Service Unavailable" }] };
    expect(await sf.readLenderBoard(ME)).toMatchObject({ kind: "error", rateLimited: false });
    expect(await sf.readLenderBoard("005' OR Id != '")).toMatchObject({ kind: "error" });
  });
});
