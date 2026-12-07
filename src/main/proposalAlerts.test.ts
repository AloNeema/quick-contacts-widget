import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Contact, ProposalAlertsState, Settings } from "@shared/types";
import { createContact } from "@shared/merge";

const DEAL = "0065g00000XyZaBAAV";
const OTHER_DEAL = "0065g00000QqQqQAAV";
const ME = "0055g00000MeMeMAAV";
const dana: Contact = { ...createContact({ name: "Dana Whitfield", phone: "+12025550100" }, 0), id: "c1", sf: { kind: "contact", id: "0035g00000AbCdEAAZ", accountId: "0015g00000AcCtAAAV", syncedAt: "x", topDeal: { id: DEAL, name: "BrightPath", stage: "Approved" } } };
const state = { settings: { salesforce: { consumerKey: "k", loginUrl: "https://login.salesforce.com", showDeals: true } } as Settings, contacts: [dana] };
let dir = "";
let userId = ME;
let signedIn = true;
let posts: Array<Record<string, unknown>> = [];
let refuseOpportunityFeed: Error | null = null;
const queries: string[] = [];
const notifications: Array<{ title: string; body: string; shown: boolean; click?: () => void }> = [];

vi.mock("electron", () => ({
  app: { getPath: () => dir },
  powerMonitor: { on: vi.fn() },
  Notification: class {
    static isSupported = () => true;
    rec: { title: string; body: string; shown: boolean; click?: () => void };
    constructor(o: { title: string; body: string }) {
      this.rec = { ...o, shown: false };
      notifications.push(this.rec);
    }
    on(event: string, cb: () => void) {
      if (event === "click") this.rec.click = cb;
    }
    show() {
      this.rec.shown = true;
    }
  },
}));
vi.mock("./store", () => ({ getState: () => state }));
let opportunities: Array<{ Id: string; Name: string; AccountId: string }> = [];
/** A fake of Salesforce's query engine for these feeds: time/Id keyset filters, ordering and LIMIT. */
function runFeedQuery(q: string, rows: Array<Record<string, unknown>>) {
  const ms = (v: string) => Date.parse(v);
  const keyset = /\(CreatedDate > (\S+) OR \(CreatedDate = \S+ AND Id > '([^']+)'\)\)/.exec(q);
  const plain = /AND CreatedDate > (\S+) ORDER/.exec(q);
  const parents = /ParentId IN \(([^)]*)\)/.exec(q)?.[1].split(",").map((x) => x.trim().replace(/'/g, ""));
  const limit = Number(/LIMIT (\d+)/.exec(q)?.[1] ?? 2000);
  return rows
    .filter((r) => ms(String(r.CreatedDate)) <= Date.now()) // not posted yet
    .filter((r) => !parents || parents.includes(String(r.ParentId)))
    .filter((r) => {
      const t = ms(String(r.CreatedDate));
      if (keyset) return t > ms(keyset[1]) || (t === ms(keyset[1]) && String(r.Id) > keyset[2]);
      return plain ? t > ms(plain[1]) : true;
    })
    .sort((a, b) => ms(String(a.CreatedDate)) - ms(String(b.CreatedDate)) || (String(a.Id) < String(b.Id) ? -1 : 1))
    .slice(0, limit);
}
vi.mock("./salesforce", () => ({
  isSalesforceSignedIn: () => signedIn,
  salesforceInstanceUrl: () => "https://qcf.my.salesforce.com",
  salesforceUserId: async () => userId,
  soql: vi.fn(async (q: string) => {
    queries.push(q);
    if (q.includes("FROM OpportunityFeed")) {
      if (refuseOpportunityFeed) throw refuseOpportunityFeed;
      return runFeedQuery(q, posts);
    }
    if (q.includes("FROM Opportunity ")) return opportunities;
    if (q.includes("FROM FeedItem")) return runFeedQuery(q, posts).map(({ Parent: _parent, ...p }) => p);
    throw new Error(`unexpected query ${q}`);
  }),
}));

const refusal = (message: string) => Object.assign(new Error(message), { status: 400, errorCode: "INVALID_TYPE" });

const NOW = Date.parse("2026-12-07T17:00:00Z"); // a Monday
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString().replace("Z", "+0000");
const opened = (id: string, minAgo: number, o: { deal?: string; client?: string; type?: string } = {}) => ({
  Id: id,
  ParentId: o.deal ?? DEAL,
  Parent: { Name: "BrightPath - MCA", AccountId: "0015g00000AcCtAAAV" },
  Body: `👀 Proposal link opened (interaction unconfirmed) — BrightPath LLC (${o.client ?? "Dana Whitfield"})\nTime: x PT\nDevice: mobile • Safari\nView type: ${o.type ?? "proposal"}`,
  IsRichText: false,
  CreatedDate: at(minAgo),
});

let mod: typeof import("./proposalAlerts");
let states: ProposalAlertsState[] = [];
const revealed: string[] = [];

async function fresh() {
  vi.resetModules();
  dir = mkdtempSync(path.join(os.tmpdir(), "qcf-proposals-"));
  mod = await import("./proposalAlerts");
  states = [];
  await mod.initProposalAlerts({ onChange: (s) => states.push(s), onReveal: (id) => revealed.push(id) });
}

describe("proposal alerts", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "setTimeout"] });
    vi.setSystemTime(NOW);
    userId = ME;
    signedIn = true;
    posts = [];
    refuseOpportunityFeed = null;
    opportunities = [{ Id: DEAL, Name: "BrightPath - MCA", AccountId: "0015g00000AcCtAAAV" }];
    queries.length = 0;
    notifications.length = 0;
    state.settings.salesforce = { consumerKey: "k", loginUrl: "https://login.salesforce.com", showDeals: true };
    await fresh();
  });

  it("pops up a fresh view on your deal, once, and ignores other posts", async () => {
    posts = [opened("0D5A", 2), { ...opened("0D5B", 1), Body: "Called Dana, she'll review tonight" }];
    let s = await mod.checkProposalViews();
    expect(queries[0]).toContain(`Parent.OwnerId = '${ME}'`);
    expect(queries[0]).toContain("CreatedDate > 2026-12-07T16:45:00Z"); // first check looks back 15 minutes
    expect(s.alerts).toHaveLength(1);
    expect(s.alerts[0]).toMatchObject({ id: DEAL, client: "Dana Whitfield", views: 1, contactId: "c1", dealUrl: `https://qcf.my.salesforce.com/${DEAL}` });
    expect(notifications).toEqual([expect.objectContaining({ title: "Dana just opened the proposal", shown: true })]);
    notifications[0].click?.();
    expect(revealed).toEqual([DEAL]);

    // The next minute: the same posts come back in the overlap, plus a second open.
    vi.setSystemTime(NOW + 60_000);
    posts = [opened("0D5A", 2), opened("0D5C", -0.5)];
    s = await mod.checkProposalViews();
    expect(queries[1]).toContain("CreatedDate > 2026-12-07T16:56:00Z"); // newest post read, minus 3 minutes
    expect(s.alerts[0].views).toBe(2);
    expect(notifications).toHaveLength(1); // one pop-up per deal per hour
  });

  it("lists old views quietly and groups several fresh deals into one pop-up", async () => {
    posts = [opened("0D51", 40), opened("0D52", 3, { deal: OTHER_DEAL, client: "Rob Kessler" }), opened("0D53", 1)];
    const s = await mod.checkProposalViews();
    expect(s.alerts.map((a) => a.id)).toEqual([DEAL, OTHER_DEAL]);
    expect(notifications).toEqual([expect.objectContaining({ title: "2 clients just opened their offers", body: expect.stringContaining("Dana, Rob") })]);
  });

  it("respects do not disturb and work hours, but still keeps the alert", async () => {
    state.settings.salesforce.proposalMuted = true;
    posts = [opened("0D5A", 1)];
    expect((await mod.checkProposalViews()).alerts).toHaveLength(1);
    expect(notifications).toHaveLength(0);
    // Do not disturb off again: the next open pops up, the muted one didn't use up the hour.
    state.settings.salesforce.proposalMuted = false;
    vi.setSystemTime(NOW + 10 * 60_000);
    posts.push(opened("0D5B", -9));
    await mod.checkProposalViews();
    expect(notifications).toHaveLength(1);

    await fresh();
    notifications.length = 0;
    state.settings.salesforce.proposalMuted = false;
    state.settings.salesforce.proposalWorkHoursOnly = true;
    vi.setSystemTime(new Date(2026, 11, 6, 11).getTime()); // Sunday, local time
    posts = [{ ...opened("0D5A", 0), CreatedDate: new Date(2026, 11, 6, 10, 59).toISOString() }];
    expect((await mod.checkProposalViews()).alerts).toHaveLength(1);
    expect(notifications).toHaveLength(0);
  });

  it("falls back to FeedItem when the org refuses OpportunityFeed, but not on a network error", async () => {
    refuseOpportunityFeed = refusal("sObject type 'OpportunityFeed' is not supported.");
    posts = [opened("0D5A", 1)];
    const s = await mod.checkProposalViews();
    expect(queries.map((q) => q.split(" FROM ")[1].split(" ")[0])).toEqual(["OpportunityFeed", "Opportunity", "FeedItem"]);
    expect(queries[2]).toContain(`ParentId IN ('${DEAL}')`);
    expect(s.alerts[0]).toMatchObject({ id: DEAL, opportunityName: "BrightPath - MCA", contactId: "c1" });

    await fresh();
    queries.length = 0;
    refuseOpportunityFeed = new TypeError("fetch failed");
    const failed = await mod.checkProposalViews();
    expect(queries).toHaveLength(1);
    expect(failed.error).toBe("fetch failed");

    // A passing outage or limit isn't a refusal: no fallback, and the next minute tries again.
    queries.length = 0;
    refuseOpportunityFeed = Object.assign(new Error("Service Unavailable"), { status: 503 });
    await mod.checkProposalViews();
    refuseOpportunityFeed = null;
    await mod.checkProposalViews();
    expect(queries.map((q) => q.split(" FROM ")[1].split(" ")[0])).toEqual(["OpportunityFeed", "OpportunityFeed"]);
  });

  it("pages through a burst of posts instead of stalling on it", async () => {
    // 250 other posts in one second (say, a Flow on a mass update), then the client opens the proposal.
    const burst = Array.from({ length: 250 }, (_, i) => ({ ...opened(`0D5x${String(i).padStart(4, "0")}`, 5), Body: "Stage changed" }));
    posts = [...burst, opened("0D5zView", 1)];
    let s = await mod.checkProposalViews();
    expect(s.alerts).toHaveLength(1);
    expect(notifications).toHaveLength(1);
    expect(queries.filter((q) => q.includes("FROM OpportunityFeed"))).toHaveLength(2);
    // Later checks keep moving forward past the burst.
    vi.setSystemTime(NOW + 61 * 60_000);
    posts.push(opened("0D5zLater", -60));
    s = await mod.checkProposalViews();
    expect(s.alerts[0].views).toBe(2);
    expect(notifications).toHaveLength(2);
  });

  it("carries a long backlog over to the next check without skipping anything", async () => {
    const backlog = Array.from({ length: 2100 }, (_, i) => ({ ...opened(`0D5b${String(i).padStart(5, "0")}`, 14), Body: "note" }));
    posts = [...backlog, opened("0D5zView", 1)];
    let s = await mod.checkProposalViews();
    expect(s.alerts).toHaveLength(0); // stopped after 2,000 posts
    expect(s.error).toBeUndefined();
    vi.setSystemTime(NOW + 60_000);
    const before = queries.length;
    s = await mod.checkProposalViews();
    expect(queries[before]).toContain("Id > '0D5b01999'"); // carries on right after the 2,000th post, no overlap
    expect(queries).toHaveLength(before + 1);
    expect(s.alerts).toHaveLength(1);
    expect(notifications).toHaveLength(1);
  });

  it("FeedItem: a group of deals that didn't finish holds the others back", async () => {
    refuseOpportunityFeed = refusal("not supported");
    const many = Array.from({ length: 201 }, (_, i) => ({ Id: `0065g0000${String(i).padStart(6, "0")}AAV`, Name: `Deal ${i}`, AccountId: "0015g00000AcCtAAAV" }));
    opportunities = [{ Id: DEAL, Name: "BrightPath - MCA", AccountId: "0015g00000AcCtAAAV" }, ...many.slice(0, 199), { Id: OTHER_DEAL, Name: "Northside - LOC", AccountId: "0015g00000ZzZzZAAV" }];
    // The first 200 deals have 2,100 posts; the client on the second group's deal opens a proposal.
    posts = [
      ...Array.from({ length: 2100 }, (_, i) => ({ ...opened(`0D5b${String(i).padStart(5, "0")}`, 14), Body: "note" })),
      opened("0D5zView", 13, { deal: DEAL }),
      opened("0D5zRob", 1, { deal: OTHER_DEAL, client: "Rob Kessler" }),
    ];
    let s = await mod.checkProposalViews();
    expect(s.alerts.map((a) => a.id)).toEqual([]); // Rob's open is past where the first group stopped
    vi.setSystemTime(NOW + 60_000);
    s = await mod.checkProposalViews();
    expect(s.alerts.map((a) => a.id).sort()).toEqual([DEAL, OTHER_DEAL].sort());
    expect(queries.filter((q) => q.includes("FROM Opportunity ")).length).toBe(1); // deal list reused
  });

  it("FeedItem: a deal that becomes yours is read from before its first post", async () => {
    refuseOpportunityFeed = refusal("not supported");
    await mod.checkProposalViews(); // reads (and caches) the deal list: BrightPath only
    // 20 s later a deal is assigned to you; 10 s after that its client opens the proposal.
    opportunities = [...opportunities, { Id: OTHER_DEAL, Name: "Northside - LOC", AccountId: "0015g00000ZzZzZAAV" }];
    posts = [opened("0D5zRob", -0.5, { deal: OTHER_DEAL, client: "Rob Kessler" }), { ...opened("0D5note", -4), Body: "note" }];
    for (let m = 1; m <= 7; m++) {
      vi.setSystemTime(NOW + m * 60_000);
      await mod.checkProposalViews();
    }
    expect(mod.getProposalAlertsState().alerts.map((a) => a.id)).toContain(OTHER_DEAL);
  });

  it("counts an open once even when thousands of posts share its second", async () => {
    posts = [...Array.from({ length: 3500 }, (_, i) => ({ ...opened(`0D5n${String(i).padStart(5, "0")}`, 2), Body: "note" })), opened("0D5aView", 2)]; // the open sorts first, so it is the oldest id remembered
    for (let m = 0; m < 12; m++) {
      vi.setSystemTime(NOW + m * 60_000);
      await mod.checkProposalViews();
    }
    expect(mod.getProposalAlertsState().alerts[0].views).toBe(1);
  });

  it("stops re-reading a burst once nothing more can land behind it", async () => {
    posts = Array.from({ length: 2500 }, (_, i) => ({ ...opened(`0D5n${String(i).padStart(5, "0")}`, 1), Body: "note" }));
    const perCheck: number[] = [];
    for (let m = 0; m < 15; m++) {
      vi.setSystemTime(NOW + m * 60_000);
      const before = queries.length;
      await mod.checkProposalViews();
      perCheck.push(queries.length - before);
    }
    expect(perCheck.slice(-5)).toEqual([1, 1, 1, 1, 1]);
    // …and a new open after the quiet spell is still found.
    vi.setSystemTime(NOW + 15 * 60_000);
    posts.push(opened("0D5zView", -14.5));
    expect((await mod.checkProposalViews()).alerts).toHaveLength(1);
  });

  it("shows a save failure, retries it, and leaves no temp files behind", async () => {
    const real = dir;
    dir = path.join(real, "not-yet");
    posts = [opened("0D5A", 1)];
    const s = await mod.checkProposalViews();
    expect(notifications).toHaveLength(1);
    expect(s.error).toMatch(/Couldn't save alert history/);
    expect((await mod.dismissProposalAlerts([])).alerts).toEqual([]); // closing still works
    mkdirSync(dir);
    await vi.advanceTimersByTimeAsync(16_000); // the retry
    await vi.waitFor(() => expect(mod.getProposalAlertsState().error).toBeUndefined());
    expect(readdirSync(dir)).toEqual(["proposal-alerts.json"]);
  });

  it("closing an alert hides it until the client opens it again; a new user starts fresh", async () => {
    posts = [opened("0D5A", 5)];
    await mod.checkProposalViews();
    expect((await mod.dismissProposalAlerts([])).alerts).toEqual([]);
    vi.setSystemTime(NOW + 60_000);
    expect((await mod.checkProposalViews()).alerts).toEqual([]); // the same post again
    posts = [opened("0D5A", 5), opened("0D5D", -0.5)];
    expect((await mod.checkProposalViews()).alerts).toHaveLength(1);

    userId = "0055g00000OtHeRAAV";
    mod.salesforceChangedForProposals();
    posts = [];
    const s = await mod.checkProposalViews();
    expect(s.alerts).toEqual([]);
    expect(queries.at(-1)).toContain("Parent.OwnerId = '0055g00000OtHeRAAV'");
  });

  it("still pops up when the state file can't be written, and hides alerts while signed out", async () => {
    posts = [opened("0D5A", 1)];
    dir = path.join(dir, "missing", "folder");
    const s = await mod.checkProposalViews();
    expect(notifications).toHaveLength(1);
    expect(s.alerts).toHaveLength(1);
    signedIn = false;
    expect(mod.getProposalAlertsState().alerts).toEqual([]);
  });

  it("does nothing when turned off or signed out", async () => {
    state.settings.salesforce.proposalAlerts = false;
    posts = [opened("0D5A", 1)];
    expect((await mod.checkProposalViews()).enabled).toBe(false);
    state.settings.salesforce.proposalAlerts = undefined;
    signedIn = false;
    expect((await mod.checkProposalViews()).signedIn).toBe(false);
    expect(queries).toHaveLength(0);
  });
});
