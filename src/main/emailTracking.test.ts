import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { DEFAULT_EMAIL_TRACKING } from "@shared/defaults";
import type { SentMessage } from "@shared/emailTracking";
import type { EmailTrackingState, Settings } from "@shared/types";

const KEY = `qcftk_Ab3_-${"x".repeat(38)}`;
const BASE = DEFAULT_EMAIL_TRACKING.apiBase;
const NOW = Date.parse("2026-12-07T17:00:00Z"); // a Monday
const OUTLOOK = "https://outlook.office.com/mail/inbox/id/AAMk1";

const state = { settings: {} as Settings, contacts: [] };
let dir = "";
let m365SignedIn = false;
let sentItems: SentMessage[] = [];
const notifications: Array<{ title: string; body: string; click?: () => void }> = [];
const opened: string[] = [];
const power: Record<string, () => void> = {};

vi.mock("electron", () => ({
  app: { getPath: () => dir },
  powerMonitor: { on: (event: string, cb: () => void) => (power[event] = cb) },
  // A stand-in for the OS keychain: reversible, and never the key in plain text.
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${[...Buffer.from(s).toString("base64")].reverse().join("")}`),
    decryptString: (b: Buffer) => Buffer.from([...b.toString().slice(4)].reverse().join(""), "base64").toString(),
  },
  shell: { openExternal: async (url: string) => void opened.push(url) },
  Notification: class {
    static isSupported = () => true;
    rec: { title: string; body: string; click?: () => void };
    constructor(o: { title: string; body: string }) {
      this.rec = { ...o };
      notifications.push(this.rec);
    }
    on(event: string, cb: () => void) {
      if (event === "click") this.rec.click = cb;
    }
    show() {}
  },
}));
vi.mock("./store", () => ({ getState: () => state }));
vi.mock("./m365", () => ({ isM365SignedIn: () => m365SignedIn, fetchSentForTracking: async () => sentItems }));

// ---- A fake tracking service ----------------------------------------------------------------------
type Fail = number | "network";
let feed: Array<Record<string, unknown>> = [];
let messages: Array<Record<string, unknown>> = [];
let failNext: Fail[] = [];
const reconciled: unknown[][] = [];
const calls: Array<{ url: string; method: string; auth?: string; at: number }> = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
  calls.push({ url: input, method: init.method ?? "GET", auth: (init.headers as Record<string, string>).Authorization, at: Date.now() });
  const fail = failNext.shift();
  if (fail === "network") throw new TypeError("fetch failed");
  if (fail) return json({ error: "nope" }, fail);
  const url = new URL(input);
  const route = url.pathname.slice(new URL(BASE).pathname.length);
  if (route === "/me") return json({ ok: true, email: "agent@qcf.com", trackingReady: true });
  if (route === "/feed") {
    const after = Number(url.searchParams.get("after"));
    const events = feed.filter((e) => Number(e.seq) > after).slice(0, Number(url.searchParams.get("limit")));
    return json({ events, cursor: events.length ? events[events.length - 1].seq : after });
  }
  if (route === "/messages") return json({ messages });
  if (route === "/reconcile") {
    const { items } = JSON.parse(String(init.body)) as { items: unknown[] };
    reconciled.push(items);
    return json({ updated: items.length });
  }
  return json({ error: "not found" }, 404);
});
const feedCalls = () => calls.filter((c) => c.url.includes("/feed"));

let lastSeq = 0;
const open = (o: Record<string, unknown> = {}) => {
  const e = {
    seq: ++lastSeq,
    emailId: "em-A",
    viewer: "client",
    reason: null,
    networkOrg: "Comcast",
    city: "Austin",
    region: "TX",
    country: "US",
    device: "iPhone",
    at: new Date(Date.now() - 60_000).toISOString(),
    subject: "Your funding offer",
    recipients: [
      { address: "dana@brightpath.com", name: "Dana Whitfield", kind: "to" },
      { address: "ops@brightpath.com", kind: "cc" },
    ],
    webLink: OUTLOOK,
    sentAt: null,
    emailCreatedAt: new Date(NOW - 3_600_000).toISOString(),
    ...o,
  };
  feed.push(e);
  return e;
};

let mod: typeof import("./emailTracking");
let states: EmailTrackingState[] = [];
const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

/** Start the module as the app does (a restart keeps the profile folder). */
async function start(restart = false) {
  vi.resetModules();
  if (!restart) dir = mkdtempSync(path.join(os.tmpdir(), "qcf-tracking-"));
  mod = await import("./emailTracking");
  states = [];
  await mod.initEmailTracking({ onChange: (s) => states.push(s), onReveal: () => undefined });
}
/** Let real file writes finish (fake timers don't cover them): up to 10 real seconds on a busy machine. */
async function until(cond: () => boolean) {
  const start = performance.now();
  while (!cond() && performance.now() - start < 10_000) await new Promise((r) => setImmediate(r));
  expect(cond()).toBe(true);
}
async function connectAndCatchUp() {
  const r = await mod.connectEmailTracking(KEY);
  expect(r.ok).toBe(true);
  await mod.checkEmailOpens(); // the first check only catches up
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", fetchMock);
  state.settings = { salesforce: { consumerKey: "", loginUrl: "https://login.salesforce.com", showDeals: true }, emailTracking: { ...DEFAULT_EMAIL_TRACKING, enabled: true } } as Settings;
  m365SignedIn = false;
  sentItems = [];
  feed = [];
  messages = [];
  failNext = [];
  reconciled.length = 0;
  calls.length = 0;
  notifications.length = 0;
  opened.length = 0;
  lastSeq = 0;
  warn.mockClear();
  await start();
});
afterEach(() => {
  // The key never reaches the logs.
  expect(JSON.stringify(warn.mock.calls)).not.toContain(KEY);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("connecting a tracking key", () => {
  it("refuses a malformed key before any request and a revoked one without saving it", async () => {
    expect(await mod.connectEmailTracking("qcftk_tooshort")).toMatchObject({ ok: false });
    expect(await mod.connectEmailTracking(`${KEY}=`)).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();

    failNext = [401];
    const r = await mod.connectEmailTracking(KEY);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("wasn't accepted") });
    expect(existsSync(path.join(dir, "mail-tracking-key.bin"))).toBe(false);
    expect(mod.getEmailTrackingState().connection).toBe("none");
  });

  it("keeps the key encrypted, sends it only as a bearer token, and never hands it to the widget", async () => {
    const r = await mod.connectEmailTracking(` ${KEY} `);
    if (!r.ok) throw new Error(r.error);
    expect(r.state).toMatchObject({ connection: "connected", email: "agent@qcf.com", trackingReady: true });
    expect(calls).toEqual([expect.objectContaining({ url: `${BASE}/me`, method: "GET", auth: `Bearer ${KEY}` })]);
    expect(readFileSync(path.join(dir, "mail-tracking-key.bin"), "utf8")).not.toContain(KEY);
    await mod.checkEmailOpens();
    expect(readFileSync(path.join(dir, "email-tracking.json"), "utf8")).not.toContain(KEY);
    expect(JSON.stringify([r.state, ...states, mod.getEmailTrackingState()])).not.toContain(KEY);

    // After a restart the saved key is read back.
    await start(true);
    expect(mod.getEmailTrackingState()).toMatchObject({ connection: "connected", email: "agent@qcf.com" });

    // Disconnect forgets it.
    expect((await mod.disconnectEmailTracking()).connection).toBe("none");
    expect(existsSync(path.join(dir, "mail-tracking-key.bin"))).toBe(false);
  });

  it("only sends the key to the service it was checked against", async () => {
    await connectAndCatchUp();
    calls.length = 0;
    state.settings.emailTracking = { enabled: true, apiBase: "https://evil.example/functions/v1/mail-track-api" };
    mod.emailTrackingSettingsChanged();
    expect(mod.getEmailTrackingState().connection).toBe("none");
    await mod.checkEmailOpens();
    expect(await mod.listTrackedEmails()).toMatchObject({ ok: false });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(calls).toEqual([]);
  });
});

describe("checking for opens", () => {
  it("catches up on the first check without popping, then pops fresh client opens once per email", async () => {
    for (let i = 0; i < 650; i++) open({ emailId: `old-${i % 40}` });
    await connectAndCatchUp();
    expect(feedCalls().map((c) => new URL(c.url).search)).toEqual(["?after=0&limit=500", "?after=500&limit=500"]);
    expect(notifications).toEqual([]);
    expect(mod.getEmailTrackingState().alerts).toEqual([]);

    open();
    let s = await mod.checkEmailOpens();
    expect(new URL(feedCalls().at(-1)!.url).search).toBe("?after=650&limit=200");
    expect(notifications).toEqual([
      expect.objectContaining({ title: "Opened: Your funding offer", body: "Dana Whitfield +1 · Austin, TX · iPhone\nClick to open it in Outlook." }),
    ]);
    expect(s.alerts).toEqual([expect.objectContaining({ id: "em-A", views: 1, place: "Austin, TX", canOpen: true })]);
    expect(s.alerts[0]).not.toHaveProperty("webLink");
    notifications[0].click?.();
    expect(opened).toEqual([OUTLOOK]);

    // The same email again, your own open, a scanner and a prefetch: no new pop-up.
    const seq = s.changeSeq;
    vi.setSystemTime(NOW + 60_000);
    open();
    open({ viewer: "self", emailId: "em-B" });
    open({ viewer: "scanner", emailId: "em-B" });
    open({ viewer: "prefetch", emailId: "em-C" });
    s = await mod.checkEmailOpens();
    expect(notifications).toHaveLength(1);
    expect(s.alerts.map((a) => [a.id, a.views])).toEqual([["em-A", 2]]);
    expect(s.changeSeq).toBeGreaterThan(seq); // the opens list re-reads

    // Gmail's proxy: "via Gmail", no location; a link that isn't Outlook's never opens.
    open({ viewer: "proxied", emailId: "em-D", networkOrg: "Google LLC", subject: null, webLink: "https://evil.example/phish" });
    s = await mod.checkEmailOpens();
    expect(notifications[1]).toMatchObject({ title: "Opened: (no subject)", body: "Dana Whitfield +1 · via Gmail · iPhone" });
    notifications[1].click?.();
    expect(opened).toEqual([OUTLOOK]);
    expect(s.alerts.find((a) => a.id === "em-D")?.canOpen).toBe(false);
    expect(await mod.openTrackedEmail("em-D")).toMatchObject({ ok: false });
    expect(await mod.openTrackedEmail("em-A")).toEqual({ ok: true });
    expect(opened).toEqual([OUTLOOK, OUTLOOK]);

    // Older than ten minutes (say, after sleep): waits in the card without popping.
    open({ emailId: "em-E", at: new Date(Date.now() - 11 * 60_000).toISOString() });
    s = await mod.checkEmailOpens();
    expect(notifications).toHaveLength(2);
    expect(s.alerts.some((a) => a.id === "em-E")).toBe(true);
  });

  it("follows do not disturb and work hours without using up the hourly pop-up", async () => {
    await connectAndCatchUp();
    state.settings.salesforce.proposalMuted = true;
    open();
    expect((await mod.checkEmailOpens()).alerts).toHaveLength(1);
    expect(notifications).toEqual([]);

    state.settings.salesforce.proposalMuted = false;
    state.settings.salesforce.proposalWorkHoursOnly = true;
    vi.setSystemTime(new Date(2026, 11, 6, 11).getTime()); // Sunday, local time
    open();
    await mod.checkEmailOpens();
    expect(notifications).toEqual([]);

    state.settings.salesforce.proposalWorkHoursOnly = false;
    open();
    await mod.checkEmailOpens();
    expect(notifications).toHaveLength(1);
  });

  it("remembers where it got to, so a restart doesn't alert again", async () => {
    await connectAndCatchUp();
    open();
    await mod.checkEmailOpens();
    expect(notifications).toHaveLength(1);

    await start(true);
    calls.length = 0;
    await mod.checkEmailOpens();
    expect(feedCalls().map((c) => new URL(c.url).search)).toEqual([`?after=${lastSeq}&limit=200`]);
    expect(notifications).toHaveLength(1);
    expect(mod.getEmailTrackingState().alerts).toHaveLength(1);
  });

  it("backs off on 429, 5xx and network errors up to 15 minutes, and stops for good on 401", async () => {
    await connectAndCatchUp();
    const nextCheckAfter = async (ms: number) => {
      const n = feedCalls().length;
      const e = states.length;
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(feedCalls()).toHaveLength(n);
      await vi.advanceTimersByTimeAsync(1);
      await until(() => states.length > e);
      expect(feedCalls()).toHaveLength(n + 1);
    };
    failNext = [429, 503, "network", 500, 502];
    await nextCheckAfter(60_000); // 429
    expect(mod.getEmailTrackingState().error).toMatch(/slow down/);
    await nextCheckAfter(120_000); // 503
    await nextCheckAfter(240_000); // network
    expect(mod.getEmailTrackingState().error).toMatch(/Couldn't reach/);
    await nextCheckAfter(480_000); // 500
    await nextCheckAfter(900_000); // 502
    await nextCheckAfter(900_000); // capped at 15 minutes; this one works
    expect(mod.getEmailTrackingState().error).toBeUndefined();
    await nextCheckAfter(60_000); // back to every minute

    failNext = [401];
    await nextCheckAfter(60_000);
    const s = mod.getEmailTrackingState();
    expect(s.connection).toBe("invalid");
    expect(s.alerts).toEqual([]);
    const n = calls.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(calls).toHaveLength(n);
    expect(await mod.listTrackedEmails()).toMatchObject({ ok: false });
    expect(calls).toHaveLength(n);

    // Connecting again (a new key) starts over.
    await connectAndCatchUp();
    expect(mod.getEmailTrackingState().connection).toBe("connected");
  });

  it("keeps polling after you reconnect while a check is still waiting on the service", async () => {
    await connectAndCatchUp();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const real = fetchMock.getMockImplementation()!;
    let holding = true;
    fetchMock.mockImplementation(async (input: string, init: RequestInit = {}) => {
      if (holding && input.includes("/feed")) {
        holding = false;
        calls.push({ url: input, method: init.method ?? "GET", at: Date.now() });
        await held;
        return json({ events: [], cursor: lastSeq });
      }
      return real(input, init);
    });
    onTestFinished(() => void fetchMock.mockImplementation(real));
    const inFlight = mod.checkEmailOpens(); // waits on /feed
    await until(() => !holding);
    expect((await mod.connectEmailTracking(KEY)).ok).toBe(true); // reconnect meanwhile
    await vi.advanceTimersByTimeAsync(1_500); // the reconnect's quick check finds the old one still running
    const before = feedCalls().length;
    release();
    await inFlight;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(feedCalls().length).toBeGreaterThan(before); // still polling for the new key
    await mod.disconnectEmailTracking();
  });

  it("pauses while the computer sleeps or is locked", async () => {
    await connectAndCatchUp();
    power["lock-screen"]();
    let n = feedCalls().length;
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(feedCalls()).toHaveLength(n);
    const e = states.length;
    power["unlock-screen"]();
    await vi.advanceTimersByTimeAsync(5_000);
    await until(() => states.length > e);
    expect(feedCalls()).toHaveLength(n + 1);

    power.suspend();
    n = feedCalls().length;
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(feedCalls()).toHaveLength(n);
    expect(typeof power.resume).toBe("function");
  });

  it("doesn't check while turned off", async () => {
    await connectAndCatchUp();
    state.settings.emailTracking = { ...state.settings.emailTracking, enabled: false };
    mod.emailTrackingSettingsChanged();
    calls.length = 0;
    await mod.checkEmailOpens();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(calls).toEqual([]);
    expect(mod.getEmailTrackingState()).toMatchObject({ enabled: false, connection: "connected", alerts: [] });
  });
});

describe("the opens list", () => {
  it("lists tracked emails newest activity first, without their links, and re-reads after new opens", async () => {
    await connectAndCatchUp();
    messages = [
      { id: "m1", subject: "Old", recipients: [], status: "sent", sentAt: "2026-12-01T10:00:00Z", createdAt: "2026-12-01T10:00:00Z", webLink: OUTLOOK, opens: 0, maybe: 0, lastOpenAt: null },
      { id: "m2", subject: "Offer", recipients: [{ address: "dana@brightpath.com", kind: "to" }], status: "sent", sentAt: "2026-12-05T10:00:00Z", createdAt: "2026-12-05T10:00:00Z", webLink: "http://outlook.office.com/x", opens: 2, maybe: 1, lastOpenAt: "2026-12-07T16:50:00Z" },
      { id: 42, subject: "broken row" },
    ];
    const r = await mod.listTrackedEmails();
    if (!r.ok) throw new Error(r.error);
    expect(r.emails.map((m) => [m.id, m.opens, m.maybe, m.canOpen])).toEqual([
      ["m2", 2, 1, false],
      ["m1", 0, 0, true],
    ]);
    expect(r.emails[0]).not.toHaveProperty("webLink");
    await mod.listTrackedEmails();
    expect(calls.filter((c) => c.url.includes("/messages"))).toHaveLength(1); // reused right away

    open({ viewer: "prefetch" });
    await mod.checkEmailOpens();
    await mod.listTrackedEmails();
    expect(calls.filter((c) => c.url.includes("/messages"))).toHaveLength(2);
    expect(await mod.openTrackedEmail("m1")).toEqual({ ok: true });
    expect(await mod.openTrackedEmail("m2")).toMatchObject({ ok: false });
    expect(opened).toEqual([OUTLOOK]);
  });
});

describe("Sent Items reconcile", () => {
  const token = (i: number) => `1${String(i).padStart(4, "0")}${"T".repeat(40)}`;
  const sent = (i: number, tokens: string[]): SentMessage => ({
    id: `graph-${i}`,
    subject: `Offer ${i}`,
    toRecipients: [{ emailAddress: { name: "Dana Whitfield", address: "dana@brightpath.com" } }],
    bccRecipients: [{ emailAddress: { address: "me@qcf.com" } }],
    sentDateTime: "2026-12-07T16:00:00Z",
    internetMessageId: `<${i}@qcf.com>`,
    conversationId: `conv-${i}`,
    webLink: OUTLOOK,
    body: { contentType: "html", content: `<p>Hello</p>${tokens.map((t) => `<img src="${BASE.replace("mail-track-api", "mail-track")}/o/${t}.png">`).join("")}` },
  });

  it("reports tracked Sent Items once, in requests of at most 50 items and under 16 KB, only with Microsoft 365 signed in", async () => {
    await connectAndCatchUp();
    sentItems = [...Array.from({ length: 49 }, (_, i) => sent(i, [token(i)])), sent(49, [token(49), token(50)]), sent(50, [])];
    await mod.reconcileSentItems();
    expect(reconciled).toEqual([]); // signed out of Microsoft 365

    m365SignedIn = true;
    await mod.reconcileSentItems();
    expect(reconciled.flat()).toHaveLength(50); // one item per message: its own (last) image only
    expect(reconciled.every((b) => b.length <= 50 && new TextEncoder().encode(JSON.stringify({ items: b })).length < 16 * 1024)).toBe(true);
    const last = reconciled.flat().find((i) => (i as { subject?: string }).subject === "Offer 49");
    expect(last).toEqual(expect.objectContaining({ token: token(50), recipients: [{ address: "dana@brightpath.com", name: "Dana Whitfield", kind: "to" }, { address: "me@qcf.com", kind: "bcc" }], internetMessageId: "<49@qcf.com>", conversationId: "conv-49", sentAt: "2026-12-07T16:00:00Z" }));
    const batches = reconciled.length;
    expect(calls.filter((c) => c.url.endsWith("/reconcile")).every((c) => c.method === "POST" && c.auth === `Bearer ${KEY}`)).toBe(true);

    await mod.reconcileSentItems();
    expect(reconciled).toHaveLength(batches); // nothing sent twice

    // A failure is quiet and retried next time; a refused batch isn't sent again.
    sentItems = [sent(60, [token(60)]), sent(61, [token(61)])];
    const before = mod.getEmailTrackingState();
    failNext = [500];
    await mod.reconcileSentItems();
    expect(mod.getEmailTrackingState().error).toBe(before.error);
    failNext = [400];
    await mod.reconcileSentItems();
    await mod.reconcileSentItems();
    expect(reconciled).toHaveLength(batches);
    expect(calls.filter((c) => c.url.endsWith("/reconcile"))).toHaveLength(batches + 2);
  });
});
