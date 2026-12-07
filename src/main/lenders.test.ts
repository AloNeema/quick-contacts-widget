import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Contact, LendersState, Settings } from "@shared/types";
import { createContact } from "@shared/merge";
import type { LenderBoardRead } from "./salesforce";

const ME = "0055g00000MeMeMAAV";
const FUNDER = "0015g00000EvErEAAA";
const S1 = "a0S5g00000Sub01AAA", S2 = "a0S5g00000Sub02AAA", S3 = "a0S5g00000Sub03AAA";
const ann: Contact = { ...createContact({ name: "Ann Lee", email: "ann@everest.com" }, 0), id: "c-ann", group: "Lenders", sf: { kind: "contact", id: "0035g00000AnNnNAAV", accountId: FUNDER, syncedAt: "x" } };
const bob: Contact = { ...createContact({ name: "Bob Ray", email: "bob@kapitus.com", company: "Kapitus" }, 1), id: "c-bob", group: "Lenders" };
const state = { settings: { salesforce: { consumerKey: "k", loginUrl: "https://login.salesforce.com", showDeals: true } } as Settings, contacts: [ann, bob] };
let dir = "";
let userId = ME;
let signedIn = true;
let reads: Array<LenderBoardRead | (() => Promise<LenderBoardRead>)> = [];
let readCalls = 0;
let statusReady: Promise<unknown> = Promise.resolve();
const opened: string[] = [];

vi.mock("electron", () => ({
  app: { getPath: () => dir },
  powerMonitor: { on: vi.fn() },
  shell: { openExternal: vi.fn(async (u: string) => void opened.push(u)) },
}));
vi.mock("./store", () => ({ getState: () => state }));
vi.mock("./salesforce", () => ({
  isSalesforceSignedIn: () => signedIn,
  salesforceStatusReady: () => statusReady,
  salesforceInstanceUrl: () => "https://qcf.my.salesforce.com",
  salesforceUserId: async () => userId,
  readLenderBoard: vi.fn(async () => {
    readCalls++;
    const next = reads.shift();
    return typeof next === "function" ? next() : (next ?? board());
  }),
}));

/** Your board: a UW file with Everest since Dec 1, one waiting on your items, one approved with an offer. */
function board(): LenderBoardRead {
  const sub = (id: string, status: string, submitted: string, funderId = FUNDER, funder = "Everest Business Funding") => ({ id, opportunityId: "006A", status, submitted, funderId, funder });
  const noon = (m: number, d: number) => new Date(2026, m - 1, d, 12).toISOString();
  return {
    kind: "ok",
    opps: [{ id: "006A", name: "BrightPath - MCA", stage: "Submitted", accountName: "BrightPath LLC" }],
    subs: [sub(S1, "UW", noon(12, 1)), sub(S2, "Items Missing", noon(11, 25), "0015g00000KaPiTAAV", "Kapitus"), sub(S3, "Approved", noon(12, 2), "0015g00000FoRaAAAV", "Fora")],
    offers: [{ id: "o1", submissionId: S3, funderId: "0015g00000FoRaAAAV", amount: 50000, approvedOn: "2026-12-03", status: "Approved" }],
    offersAvailable: true,
  };
}

let mod: typeof import("./lenders");
let states: LendersState[] = [];

describe("Lenders tab", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "setTimeout"] });
    vi.setSystemTime(new Date(2026, 11, 3, 10)); // Thursday Dec 3, 10am local
    Object.assign(state.settings.salesforce, { lenderBoard: undefined, lenderStaleDays: undefined, lenderDayMode: undefined });
    userId = ME;
    signedIn = true;
    reads = [];
    readCalls = 0;
    statusReady = Promise.resolve();
    opened.length = 0;
    vi.resetModules();
    dir = mkdtempSync(path.join(os.tmpdir(), "qcf-lenders-"));
    mod = await import("./lenders");
    states = [];
    await mod.initLenders((s) => states.push(s));
  });

  it("lists recent files approved first with ages, amber for files waiting too long on the lender or on you", async () => {
    let s = await mod.refreshLenders();
    expect(s.files.map((f) => [f.submissionId, f.kind, f.days])).toEqual([[S3, "approved", 1], [S2, "broker", 5], [S1, "lender", 2]]); // Thanksgiving skipped
    const stale = (st: LendersState) => st.files.filter((f) => f.stale).map((f) => f.submissionId);
    expect(stale(s)).toEqual([S2]); // the lender asked for items 5 business days ago; the UW file: 2 days, not yet
    expect(s.files.find((f) => f.submissionId === S1)).toMatchObject({ rep: { contactId: "c-ann", email: "ann@everest.com", picked: false }, url: `https://qcf.my.salesforce.com/${S1}` });
    expect(s.files.find((f) => f.submissionId === S3)?.offer?.amount).toBe(50000);
    vi.setSystemTime(new Date(2026, 11, 4, 10)); // Friday
    s = mod.getLendersState();
    expect(stale(s)).toEqual([S2, S1]);
    // Monday Dec 7, amber after 5 days: 4 business days (not yet), but 6 days if every day counts.
    vi.setSystemTime(new Date(2026, 11, 7, 10));
    state.settings.salesforce.lenderStaleDays = 5;
    expect(stale(mod.getLendersState())).toEqual([S2]);
    state.settings.salesforce.lenderDayMode = "calendar";
    expect(stale(mod.getLendersState())).toEqual([S2, S1]);
  });

  it("links approved and items files to the client on the deal, never lender files", async () => {
    const dana: Contact = { ...createContact({ name: "Dana Whitfield", email: "dana@brightpath.com", phone: "5125550100" }, 2), id: "c-dana", sf: { kind: "contact", id: "0035g00000DaNaAAAV", accountId: "0015g00000BrIgHAAV", syncedAt: "x", topDeal: { id: "006A", name: "BrightPath - MCA", stage: "Submitted" } } };
    state.contacts = [ann, bob, dana];
    try {
      const s = await mod.refreshLenders();
      const client = (id: string) => s.files.find((f) => f.submissionId === id)?.clientContactId;
      expect([client(S3), client(S2), client(S1)]).toEqual(["c-dana", "c-dana", undefined]);
    } finally {
      state.contacts = [ann, bob];
    }
  });

  it("marks new approvals and item requests until you open the tab; the first board is the starting point", async () => {
    let s = await mod.refreshLenders();
    expect(s.newCount).toBe(0); // what's there when you connect isn't news
    // The UW file is approved and a new items request arrives.
    const next = board();
    if (next.kind !== "ok") throw new Error("board");
    next.subs = next.subs.map((x) => (x.id === S1 ? { ...x, status: "Approved" } : x));
    next.subs.push({ id: "a0S5g00000Sub04AAA", opportunityId: "006A", status: "Requested Update", submitted: new Date(2026, 11, 3, 9).toISOString(), funderId: "0015g00000OnDeCAAV", funder: "OnDeck" });
    reads.push(next);
    s = await mod.refreshLenders();
    expect(s.files.filter((f) => f.isNew).map((f) => f.submissionId).sort()).toEqual([S1, "a0S5g00000Sub04AAA"].sort());
    expect(s.newCount).toBe(2);
    // Opening the tab: this view still says what's new, and the badge clears.
    reads.push(next);
    vi.setSystemTime(new Date(2026, 11, 3, 10, 5));
    const opened = await mod.lendersOpened();
    expect(opened.newCount).toBe(2);
    expect(mod.getLendersState().newCount).toBe(0);
    expect(states.at(-1)?.newCount).toBe(0);
  });

  it("opens a follow-up email to the rep, then counts that as fresh contact", async () => {
    vi.setSystemTime(new Date(2026, 11, 4, 10));
    await mod.refreshLenders();
    const r = await mod.nudgeLender(S1, "c-ann", false);
    expect(r.ok).toBe(true);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^mailto:ann@everest\.com\?subject=Status%20check%3A%20BrightPath%20LLC%20\(submitted%20Dec%201\)&body=Hi%20Ann%2C/);
    const s = mod.getLendersState();
    expect(s.files.find((f) => f.submissionId === S1)).toMatchObject({ draftOpenedOn: "2026-12-04", stale: false });
    // Not for a file the lender is waiting on you for, and not for a file that isn't yours.
    expect(await mod.nudgeLender(S2, "c-bob", false)).toMatchObject({ ok: false });
    expect(await mod.nudgeLender("a0S5g00000NotMineAA", "c-ann", false)).toMatchObject({ ok: false });
    expect(opened).toHaveLength(1);
  });

  it("remembers the rep you choose for a lender, or opens the email with no recipient", async () => {
    await mod.refreshLenders();
    // Kapitus has no linked rep; Bob only looks like a match by company name, so you choose.
    const s0 = mod.getLendersState();
    expect(s0.files.find((f) => f.submissionId === S2)).toMatchObject({ rep: undefined, choices: [{ contactId: "c-bob" }] });
    await mod.nudgeLender(S1, null, false);
    expect(opened[0]).toMatch(/^mailto:\?subject=/);
    await mod.setLenderRep(FUNDER, "c-bob");
    expect(mod.getLendersState().files.find((f) => f.submissionId === S1)?.rep).toMatchObject({ contactId: "c-bob", picked: true });
  });

  it("keeps the last list when a refresh fails, backs off after an API limit, and never shows 'unavailable' as empty", async () => {
    await mod.refreshLenders();
    reads = [{ kind: "error", message: "Service Unavailable", rateLimited: false }];
    let s = await mod.refreshLenders();
    expect(s.files).toHaveLength(3);
    expect(s.error).toBe("Service Unavailable");
    reads = [{ kind: "error", message: "TotalRequests Limit exceeded.", rateLimited: true }];
    s = await mod.refreshLenders();
    expect(s.error).toMatch(/API limit/);
    const calls = readCalls;
    await mod.refreshLenders();
    expect(readCalls).toBe(calls); // backing off
    vi.setSystemTime(Date.now() + 31 * 60_000);
    reads = [{ kind: "unavailable", reason: "No lender submissions here." }];
    s = await mod.refreshLenders();
    expect(s).toMatchObject({ availability: "unavailable", reason: "No lender submissions here.", files: [] });
  });

  it("never shows one person's files to the next person who signs in, even while loading", async () => {
    await mod.refreshLenders();
    expect(mod.getLendersState().files.length).toBe(3);
    // A signs out: the board is dropped from memory and from disk.
    signedIn = false;
    mod.salesforceChangedForLenders();
    await vi.waitFor(() => expect(readFileSync(path.join(dir, "lenders.json"), "utf8")).not.toContain("BrightPath"));
    // B signs in; B's read is slow.
    signedIn = true;
    userId = "0055g00000OtHeRAAV";
    let finish!: (r: LenderBoardRead) => void;
    reads = [() => new Promise((r) => (finish = r))];
    states = [];
    mod.salesforceChangedForLenders();
    await vi.waitFor(() => expect(readCalls).toBe(2));
    expect(states.every((st) => st.files.length === 0)).toBe(true);
    finish({ kind: "ok", opps: [], subs: [], offers: [], offersAvailable: true });
    await vi.waitFor(() => expect(mod.getLendersState().fetching).toBe(false));
  });

  it("hides the saved board after an expired session until the new person's board is read", async () => {
    await mod.refreshLenders();
    // The session expired (no sign-out), then someone else signs in; their read is slow.
    userId = "0055g00000OtHeRAAV";
    let finish!: (r: LenderBoardRead) => void;
    reads = [() => new Promise((r) => (finish = r))];
    states = [];
    mod.salesforceChangedForLenders();
    await vi.waitFor(() => expect(readCalls).toBe(2));
    expect(states.length).toBeGreaterThan(0);
    expect(states.every((st) => st.files.length === 0 && st.staleCount === 0)).toBe(true);
    finish({ kind: "ok", opps: [], subs: [], offers: [], offersAvailable: true });
    await vi.waitFor(() => expect(mod.getLendersState().fetching).toBe(false));
  });

  it("a hidden board reports nothing of the last person's, and opening the tab reads at once", async () => {
    await mod.refreshLenders();
    userId = "0055g00000OtHeRAAV";
    reads = [() => new Promise(() => undefined)]; // B's read never finishes in this test
    mod.salesforceChangedForLenders();
    const s = mod.getLendersState();
    expect(s).toMatchObject({ files: [], availability: "unknown", lastFetchAt: undefined, reason: undefined });
  });

  it("reads again when someone signs in while the last read is still saving", async () => {
    await mod.refreshLenders();
    const calls = readCalls;
    // Start a refresh and switch users right after its read, while it saves.
    const run = mod.refreshLenders();
    await vi.waitFor(() => expect(readCalls).toBe(calls + 1));
    userId = "0055g00000OtHeRAAV";
    mod.salesforceChangedForLenders();
    await run;
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(readCalls).toBe(calls + 2));
  });

  it("a follow-up that opens after you signed out isn't written into the next board", async () => {
    vi.setSystemTime(new Date(2026, 11, 4, 10));
    await mod.refreshLenders();
    const { shell } = await import("electron");
    let release!: () => void;
    vi.mocked(shell.openExternal).mockImplementationOnce(() => new Promise<void>((r) => (release = r)));
    const pending = mod.nudgeLender(S1, "c-ann", true);
    await vi.waitFor(() => expect(release).toBeDefined());
    signedIn = false;
    mod.salesforceChangedForLenders();
    release();
    await pending;
    await vi.waitFor(() => expect(readFileSync(path.join(dir, "lenders.json"), "utf8")).not.toMatch(/drafts":\{"a0S|c-ann/));
  });

  it("waits for the saved sign-in before deciding whose board it is at startup", async () => {
    await mod.refreshLenders(); // saves A's board
    // Restart: the sign-in status is still loading when the tab starts.
    vi.resetModules();
    signedIn = false;
    let ready!: () => void;
    statusReady = new Promise<void>((r) => (ready = () => ((signedIn = true), r())));
    mod = await import("./lenders");
    let done = false;
    const started = mod.initLenders(() => undefined).then(() => (done = true));
    // Let startup read its file and get as far as it can before the sign-in status arrives.
    for (let i = 0; i < 200 && !done; i++) await new Promise((r) => setImmediate(r));
    ready();
    await started;
    expect(mod.getLendersState().files).toHaveLength(3); // shown at once, no 25-second wait
  });

  it("throws away a read that was running when someone else signed in", async () => {
    let finish!: (r: LenderBoardRead) => void;
    reads = [() => new Promise((r) => (finish = r)), { kind: "ok", opps: [], subs: [], offers: [], offersAvailable: true }];
    const first = mod.refreshLenders(); // A's read, still running…
    await vi.waitFor(() => expect(readCalls).toBe(1));
    userId = "0055g00000OtHeRAAV"; // …when B signs in
    mod.salesforceChangedForLenders();
    finish(board()); // A's files arrive late
    await first;
    expect(mod.getLendersState().files).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(readCalls).toBe(2)); // and B's board is read
  });

  it("starts fresh for a different Salesforce user and shows nothing while signed out or turned off", async () => {
    await mod.refreshLenders();
    await mod.setLenderRep(FUNDER, "c-bob");
    userId = "0055g00000OtHeRAAV";
    const s = await mod.refreshLenders();
    expect(s.files.find((f) => f.submissionId === S1)?.rep?.contactId).toBe("c-ann"); // the other user's choice is gone
    signedIn = false;
    expect(mod.getLendersState().files).toEqual([]);
    signedIn = true;
    state.settings.salesforce.lenderBoard = false;
    expect(mod.getLendersState()).toMatchObject({ enabled: false, files: [] });
  });
});
