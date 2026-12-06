import { mkdtempSync } from "node:fs";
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
vi.mock("./salesforce", () => ({
  isSalesforceSignedIn: () => signedIn,
  salesforceInstanceUrl: () => "https://qcf.my.salesforce.com",
  salesforceUserId: async () => userId,
  soql: vi.fn(async (q: string) => {
    queries.push(q);
    if (q.includes("FROM OpportunityFeed")) {
      if (refuseOpportunityFeed) throw refuseOpportunityFeed;
      return posts;
    }
    if (q.includes("FROM Opportunity ")) return [{ Id: DEAL, Name: "BrightPath - MCA", AccountId: "0015g00000AcCtAAAV" }];
    if (q.includes("FROM FeedItem")) return posts.map(({ Parent: _parent, ...p }) => p);
    throw new Error(`unexpected query ${q}`);
  }),
}));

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

    await fresh();
    state.settings.salesforce.proposalMuted = false;
    state.settings.salesforce.proposalWorkHoursOnly = true;
    vi.setSystemTime(new Date(2026, 11, 6, 11).getTime()); // Sunday, local time
    posts = [{ ...opened("0D5A", 0), CreatedDate: new Date(2026, 11, 6, 10, 59).toISOString() }];
    expect((await mod.checkProposalViews()).alerts).toHaveLength(1);
    expect(notifications).toHaveLength(0);
  });

  it("falls back to FeedItem when the org refuses OpportunityFeed, but not on a network error", async () => {
    refuseOpportunityFeed = new Error("sObject type 'OpportunityFeed' is not supported.");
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
