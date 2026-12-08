import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Settings } from "@shared/types";

// Tags (Chatter @mentions) against a fake org: busy threads, more than one page, and feeds that fail.
const ME = "0055g00000MeMeMAAV";
const BOSS = "0055g00000BoSsSAAV";
let dir = "";
vi.mock("electron", () => ({ app: { getPath: () => dir } }));
vi.mock("./store", () => ({ getState: () => ({ settings: { salesforce: { likeOnDone: false } } as Settings }) }));

const mention = (text: string) => ({ messageSegments: [{ type: "Mention", record: { id: ME } }, { type: "Text", text }] });
const plain = (text: string) => ({ messageSegments: [{ type: "Text", text }] });
const now = Date.now();
const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
const comment = (id: string, text: string, tagged: boolean, days = 1) => ({ id, body: tagged ? mention(text) : plain(text), createdDate: ago(days), user: { id: BOSS, displayName: "Boss" } });

const org = {
  feeds: {} as Record<string, unknown[][]>,
  fail: new Set<string>(),
  replies: {} as Record<string, unknown[]>,
  calls: [] as string[],
};
vi.mock("./salesforce", () => ({
  isSalesforceSignedIn: () => true,
  salesforceInstanceUrl: () => "https://acme.my.salesforce.com",
  soql: async () => [],
  sfRequest: async (p: string) => {
    org.calls.push(p);
    if (p === "/chatter/users/me") return { id: ME };
    const feed = /^\/chatter\/feeds\/(\w+)\/me\/feed-elements/.exec(p);
    if (feed) {
      if (org.fail.has(feed[1])) throw new Error("FUNCTIONALITY_NOT_ENABLED");
      const pages = org.feeds[feed[1]] ?? [[]];
      const n = Number(/page=(\d+)/.exec(p)?.[1] ?? 0);
      return { elements: pages[n] ?? [], nextPageUrl: n + 1 < pages.length ? `/services/data/v60.0/chatter/feeds/${feed[1]}/me/feed-elements?pageSize=50&page=${n + 1}` : null };
    }
    const replies = /^\/chatter\/feed-elements\/([^/]+)\/capabilities\/comments\/items/.exec(p);
    if (replies) return { items: org.replies[decodeURIComponent(replies[1])] ?? [], total: (org.replies[decodeURIComponent(replies[1])] ?? []).length };
    throw new Error(`unexpected ${p}`);
  },
}));

let mod: typeof import("./chatter");
beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "qcf-chatter-"));
  Object.assign(org, { feeds: {}, fail: new Set(), replies: {}, calls: [] });
  vi.resetModules();
  mod = await import("./chatter");
});

describe("tags (Chatter mentions)", () => {
  it("finds a tag in an older reply on a busy thread the feed only shows the newest replies of", async () => {
    const thread = {
      id: "0D5A",
      body: plain("Deal update"),
      createdDate: ago(2),
      actor: { id: BOSS, displayName: "Boss" },
      parent: { id: "006A", name: "BrightPath - MCA" },
      // The feed shows 3 of 8 replies; the tag is in reply 2.
      capabilities: { comments: { page: { total: 8, items: [comment("c6", "ok", false), comment("c7", "ok", false), comment("c8", "ok", false)] } } },
    };
    org.feeds.to = [[thread]];
    org.replies["0D5A"] = [comment("c1", "fyi", false), comment("c2", "can you call them?", true), ...Array.from({ length: 6 }, (_, i) => comment(`c${i + 3}`, "ok", false))];
    const s = await mod.refreshTodos();
    expect(s.items.map((i) => [i.id, i.text])).toEqual([["c2", "can you call them?"]]);
    expect(s.error).toBeUndefined();
  });

  it("reads past the first page of a feed, and a thread in both feeds counts once", async () => {
    const post = (id: string, days: number, tagged: boolean) => ({ id, body: tagged ? mention(`post ${id}`) : plain(`post ${id}`), createdDate: ago(days), actor: { id: BOSS, displayName: "Boss" }, parent: { id: "006A", name: "Deal" } });
    org.feeds.news = [Array.from({ length: 50 }, (_, i) => post(`n${i}`, 1, false)), [post("tagged-p2", 3, true)]];
    org.feeds.to = [[]];
    expect((await mod.refreshTodos()).items.map((i) => i.id)).toEqual(["tagged-p2"]); // only on page 2
    org.feeds.to = [[post("tagged-p2", 3, true)]];
    expect((await mod.refreshTodos()).items.map((i) => i.id)).toEqual(["tagged-p2"]); // in both feeds: once
  });

  it("says so when Chatter can't be read, instead of showing an empty list", async () => {
    org.fail = new Set(["to", "news"]);
    const s = await mod.refreshTodos();
    expect(s.error).toMatch(/Couldn't read your Chatter feeds/);
  });
});
