import { describe, expect, it } from "vitest";
import {
  backoffDelay,
  extractTrackingTokens,
  foldFeed,
  isOutlookWebLink,
  isTrackingKey,
  openDetails,
  openPlace,
  openRecipientContact,
  packBatches,
  recipientsLabel,
  reconcileGroups,
  rememberIds,
  viewerKind,
  type EmailOpenRecord,
  type SentMessage,
  type TrackEvent,
} from "./emailTracking";
import { dismissAlerts, POP_WITHIN_MS, RENOTIFY_AFTER_MS } from "./proposalViews";

const NOW = Date.parse("2026-12-07T17:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
let seq = 0;
const open = (o: Partial<TrackEvent> = {}): TrackEvent => ({
  seq: ++seq,
  emailId: "em-1",
  viewer: "client",
  reason: null,
  networkOrg: "Comcast",
  city: "Austin",
  region: "TX",
  country: "US",
  device: "iPhone",
  at: ago(1),
  subject: "Your funding offer",
  recipients: [{ address: "dana@brightpath.com", name: "Dana Whitfield", kind: "to" }],
  webLink: "https://outlook.office.com/mail/item/1",
  sentAt: ago(30),
  emailCreatedAt: ago(31),
  ...o,
});
const TOKEN = `1${"A".repeat(43)}x`;
const TOKEN2 = `1${"b".repeat(43)}-`;

describe("email open feed", () => {
  it("pops client and proxied opens, lists prefetch and unknown as maybe, ignores the rest", () => {
    expect(["client", "proxied"].map(viewerKind)).toEqual(["pop", "pop"]);
    expect(["prefetch", "unknown"].map(viewerKind)).toEqual(["maybe", "maybe"]);
    expect(["self", "internal", "scanner", "quoted", "brand-new-kind", ""].map(viewerKind)).toEqual(Array(6).fill("ignore"));

    const ignored = foldFeed([], ["self", "internal", "scanner", "quoted"].map((viewer) => open({ viewer })), NOW);
    expect(ignored).toEqual({ records: [], popped: [], changed: false });

    const maybe = foldFeed([], [open({ viewer: "prefetch" }), open({ viewer: "unknown", emailId: "em-2" })], NOW);
    expect(maybe.records).toEqual([]); // listed (the opens list re-reads), but no alert
    expect(maybe.changed).toBe(true);

    const r = foldFeed([], [open(), open({ viewer: "proxied", emailId: "em-2", networkOrg: "Google LLC", city: "Mountain View" })], NOW);
    expect(r.popped.map((a) => a.id).sort()).toEqual(["em-1", "em-2"]);
    expect(r.records.find((a) => a.id === "em-2")?.place).toBe("via Gmail");
    expect(r.records.find((a) => a.id === "em-1")).toMatchObject({ place: "Austin, TX", device: "iPhone", views: 1, notifiedAt: new Date(NOW).toISOString() });
  });

  it("only pops fresh opens, and once per email per hour", () => {
    const stale = foldFeed([], [open({ at: new Date(NOW - POP_WITHIN_MS - 1000).toISOString() })], NOW);
    expect(stale.popped).toEqual([]);
    expect(stale.records).toHaveLength(1); // kept quietly in the card

    const first = foldFeed([], [open({ at: ago(2) }), open({ at: ago(1) })], NOW);
    expect(first.popped).toHaveLength(1);
    expect(first.records[0].views).toBe(2);
    // Another open of the same email 30 minutes later: listed, not popped.
    const later = NOW + 30 * 60_000;
    const again = foldFeed(first.records, [open({ at: new Date(later - 30_000).toISOString() })], later);
    expect(again.popped).toEqual([]);
    expect(again.records[0].views).toBe(3);
    // After the hour, it pops again.
    const hour = NOW + RENOTIFY_AFTER_MS + 60_000;
    expect(foldFeed(again.records, [open({ at: new Date(hour - 30_000).toISOString() })], hour).popped).toHaveLength(1);
    // A different email pops on its own.
    expect(foldFeed(first.records, [open({ emailId: "em-2" })], NOW).popped.map((a) => a.id)).toEqual(["em-2"]);
  });

  it("doesn't use up the hour while pop-ups are off, and keeps closed alerts closed until a newer open", () => {
    const muted = foldFeed([], [open()], NOW, false);
    expect(muted.popped).toEqual([]);
    expect(muted.records[0].notifiedAt).toBeUndefined();
    expect(foldFeed(muted.records, [open({ at: ago(0.5) })], NOW).popped).toHaveLength(1);

    const closed = dismissAlerts(foldFeed([], [open({ at: ago(5) })], NOW).records, ["em-1"], NOW);
    expect(foldFeed(closed, [open({ at: ago(6) })], NOW).records[0].dismissedAt).toBeDefined();
    const back = foldFeed(closed, [open({ at: new Date(NOW + 1000).toISOString() })], NOW + 2000);
    expect(back.records[0]).toMatchObject({ dismissedAt: undefined, views: 1 });
  });

  it("describes where and to whom", () => {
    expect(openPlace(open())).toBe("Austin, TX");
    expect(openPlace(open({ region: null }))).toBe("Austin");
    expect(openPlace(open({ city: null, region: null }))).toBe("US");
    expect(openPlace(open({ viewer: "proxied", networkOrg: "Google LLC" }))).toBe("via Gmail");
    expect(openPlace(open({ viewer: "proxied", networkOrg: "Yahoo Inc." }))).toBe("via Yahoo");
    expect(openPlace(open({ viewer: "proxied", networkOrg: null }))).toBe("via Gmail");
    const people = [
      { address: "cc@x.com", kind: "cc" as const },
      { address: "dana@brightpath.com", name: "Dana Whitfield", kind: "to" as const },
      { address: "bcc@x.com", kind: "bcc" as const },
    ];
    expect(recipientsLabel(people)).toBe("Dana Whitfield +2");
    expect(recipientsLabel([{ address: "rob@kessler.io", kind: "to" }])).toBe("rob@kessler.io");
    expect(recipientsLabel([])).toBe("");
    expect(openDetails({ recipients: people, place: "via Gmail" })).toBe("Dana Whitfield +2 · via Gmail");
  });
});

describe("tracking safety checks", () => {
  it("accepts only qcftk_ keys of the right length and alphabet", () => {
    const body = "A1b2C3d4E5f6G7h8I9j0K-L_mnopqrstuvwxyzABCDE".slice(0, 43);
    expect(body).toHaveLength(43);
    expect(isTrackingKey(`qcftk_${body}`)).toBe(true);
    expect(isTrackingKey(`qcftk_${body}A`)).toBe(false);
    expect(isTrackingKey(`qcftk_${body.slice(1)}`)).toBe(false);
    expect(isTrackingKey(`qcftk_${body.slice(1)}=`)).toBe(false);
    expect(isTrackingKey(`QCFTK_${body}`)).toBe(false);
    expect(isTrackingKey(` qcftk_${body}`)).toBe(false);
  });

  it("opens only https Outlook on the web links", () => {
    for (const ok of ["https://outlook.office.com/mail/id/1", "https://outlook.office365.com/owa/?ItemID=1", "https://outlook.live.com/mail/0/inbox/id/1"]) expect(isOutlookWebLink(ok)).toBe(true);
    for (const bad of [
      "http://outlook.office.com/mail/id/1",
      "https://outlook.office.com.evil.example/mail",
      "https://evil.example/outlook.office.com",
      "https://mail.outlook.office.com/x",
      "https://user:pw@outlook.office.com/x",
      "https://outlook.office.com:8443/x",
      "javascript:alert(1)",
      "file:///C:/Windows/system32/calc.exe",
      "not a url",
      "",
      null,
      undefined,
    ])
      expect(isOutlookWebLink(bad)).toBe(false);
  });

  it("backs off, doubling, up to 15 minutes", () => {
    expect([0, 1, 2, 3, 4, 10].map(backoffDelay)).toEqual([60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
  });
});

describe("Sent Items reconcile", () => {
  const html = (...tokens: string[]) => `<p>Hi</p>${tokens.map((t) => `<img src="https://csyxlckznzmelqrzfmna.supabase.co/functions/v1/mail-track/o/${t}.png" width="1">`).join("")}`;
  const sent = (id: string, body: string, o: Partial<SentMessage> = {}): SentMessage => ({
    id,
    subject: "Offer",
    toRecipients: [{ emailAddress: { name: "Dana Whitfield", address: "dana@brightpath.com" } }],
    ccRecipients: [{ emailAddress: { name: "rob@kessler.io", address: "rob@kessler.io" } }],
    bccRecipients: [{ emailAddress: { address: "" } }],
    sentDateTime: "2026-12-07T16:00:00Z",
    internetMessageId: `<${id}@mail>`,
    conversationId: "conv",
    webLink: "https://outlook.office.com/mail/x",
    body: { contentType: "html", content: body },
    ...o,
  });

  it("finds tracking tokens in a body", () => {
    expect(extractTrackingTokens(html(TOKEN, TOKEN2, TOKEN))).toEqual([TOKEN, TOKEN2]);
    expect(extractTrackingTokens(html(`2${TOKEN.slice(1)}`, TOKEN.slice(0, 44)))).toEqual([]); // wrong prefix, too short
    expect(extractTrackingTokens('<img src="/mail-track/o/' + TOKEN + '.gif">')).toEqual([]);
    expect(extractTrackingTokens(null)).toEqual([]);
  });

  it("reports each tracked message once, with its recipients", () => {
    const groups = reconcileGroups([sent("m1", html(TOKEN)), sent("m2", "<p>untracked</p>"), sent("m3", html(TOKEN2))], new Set(["m3"]));
    expect(groups).toEqual([
      {
        messageId: "m1",
        items: [
          {
            token: TOKEN,
            subject: "Offer",
            recipients: [
              { address: "dana@brightpath.com", name: "Dana Whitfield", kind: "to" },
              { address: "rob@kessler.io", kind: "cc" },
            ],
            internetMessageId: "<m1@mail>",
            conversationId: "conv",
            webLink: "https://outlook.office.com/mail/x",
            sentAt: "2026-12-07T16:00:00Z",
          },
        ],
      },
    ]);
  });

  it("sends at most 50 items a request, keeping a message's items together", () => {
    const group = (id: string, n: number) => ({ messageId: id, items: Array.from({ length: n }, (_, i) => ({ token: `${id}-${i}` })) });
    const batches = packBatches([group("a", 30), group("b", 30), group("c", 20), group("d", 120)]);
    expect(batches.map((b) => [b.messageIds, b.items.length])).toEqual([
      [["a"], 30],
      [["b", "c"], 50],
      [[], 50],
      [[], 50],
      [["d"], 20],
    ]);
    expect(batches.every((b) => b.items.length <= 50)).toBe(true);
    expect(packBatches([])).toEqual([]);
    expect(rememberIds(["a", "b"], ["b", "c", "c"], 2)).toEqual(["b", "c"]);
  });

  it("reports only a message's own (last) image, oldest message first, so a reply never claims the email it quotes", () => {
    const original = sent("orig", html(TOKEN), { sentDateTime: "2026-12-06T10:00:00Z" });
    const reply = sent("reply", html(TOKEN, TOKEN2), { subject: "RE: Offer", sentDateTime: "2026-12-07T10:00:00Z" });
    const quotingOnly = sent("fwd", html(TOKEN), { subject: "FW: Offer", sentDateTime: "2026-12-07T11:00:00Z" });
    const groups = reconcileGroups([quotingOnly, reply, original], new Set());
    expect(groups.map((g) => [g.messageId, g.items.map((i) => i.token)])).toEqual([
      ["orig", [TOKEN]],
      ["reply", [TOKEN2]],
      ["fwd", [TOKEN]], // untracked forward: the service ignores it, the original was already reported
    ]);
  });

  it("keeps each request under the service's 16 KB limit", () => {
    const big = (id: string) => ({ messageId: id, items: [{ token: id, subject: "x".repeat(300), recipients: Array.from({ length: 50 }, (_, i) => ({ address: `person${i}@client-company.example`, name: `Person Number ${i}`, kind: "to" as const })) }] });
    const batches = packBatches(Array.from({ length: 12 }, (_, i) => big(`m${i}`)));
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(new TextEncoder().encode(JSON.stringify({ items: b.items })).length).toBeLessThan(16 * 1024);
    expect(batches.flatMap((b) => b.messageIds)).toHaveLength(12);
    // One message too big on its own still goes, with the fields that identify it.
    const [only] = packBatches([big("huge")], 50, 1_000);
    expect(only.items).toEqual([{ token: "huge" }]);
    expect(only.messageIds).toEqual(["huge"]);
  });
});

it("keeps alert records generic enough for the shared dismiss helper", () => {
  const records: EmailOpenRecord[] = foldFeed([], [open()], NOW).records;
  expect(dismissAlerts(records, [], NOW)[0].dismissedAt).toBe(new Date(NOW).toISOString());
});

describe("who to call about an email open", () => {
  const c = (id: string, email: string, phone?: string) => ({ id, email, phone });
  it("picks a To recipient you have, preferring one with a phone; never guesses", () => {
    const contacts = [c("ops", "ops@brightpath.com"), c("dana", "Dana@BrightPath.com", "+15125550100"), c("rob", "rob@kessler.io", "+15125550101")];
    const to = (address: string, kind: "to" | "cc" | "bcc" = "to") => ({ address, kind });
    expect(openRecipientContact([to("dana@brightpath.com"), to("rob@kessler.io", "cc")], contacts)?.id).toBe("dana");
    expect(openRecipientContact([to("rob@kessler.io", "cc"), to("ops@brightpath.com")], contacts)?.id).toBe("rob"); // the To match has no phone
    expect(openRecipientContact([to("ops@brightpath.com")], contacts)?.id).toBe("ops");
    expect(openRecipientContact([to("stranger@else.com")], contacts)).toBeUndefined();
  });
});
