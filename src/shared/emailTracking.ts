/**
 * Email open tracking: pure logic shared by the main-process poller and the widget.
 *
 * The Outlook add-in appends a 1x1 image to emails sent with "Track" on; when a client's mail app loads
 * it, the tracking service records an open. The widget reads those opens with the user's personal
 * tracking key (created in the QCF Offer Tool), pops up the client opens and lists recent tracked emails.
 */
import { shouldPop } from "./proposalViews";

export const DEFAULT_TRACKING_API_BASE = "https://csyxlckznzmelqrzfmna.supabase.co/functions/v1/mail-track-api";

/** A personal tracking key: "qcftk_" and 43 base64url characters. */
export const TRACKING_KEY_RE = /^qcftk_[A-Za-z0-9_-]{43}$/;
export const isTrackingKey = (v: string) => TRACKING_KEY_RE.test(v);

/** The feed is read every minute; failures back off, doubling, up to 15 minutes. */
export const TRACK_POLL_MS = 60_000;
export const TRACK_MAX_BACKOFF_MS = 15 * 60_000;

/** Delay before the next feed check after `failures` failed checks in a row (0 = the normal minute). */
export function backoffDelay(failures: number): number {
  return failures <= 0 ? TRACK_POLL_MS : Math.min(TRACK_POLL_MS * 2 ** failures, TRACK_MAX_BACKOFF_MS);
}

export type TrackViewer = "client" | "proxied" | "prefetch" | "self" | "internal" | "scanner" | "quoted" | "unknown";

export interface TrackRecipient {
  address: string;
  name?: string;
  kind: "to" | "cc" | "bcc";
}

/** One open from GET /feed. */
export interface TrackEvent {
  seq: number;
  emailId: string;
  /** Who loaded the image. Kept as a string: a kind the widget doesn't know yet is ignored. */
  viewer: string;
  reason: string | null;
  networkOrg: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  device: string | null;
  at: string;
  subject: string | null;
  recipients: TrackRecipient[];
  webLink: string | null;
  sentAt: string | null;
  emailCreatedAt: string;
}

/** One tracked email from GET /messages. opens = client + proxied; maybe = prefetch + unknown. */
export interface TrackedEmail {
  id: string;
  subject: string | null;
  recipients: TrackRecipient[];
  status: "pending" | "sent";
  sentAt: string | null;
  createdAt: string;
  webLink: string | null;
  opens: number;
  maybe: number;
  lastOpenAt: string | null;
}

/**
 * What an open is worth: a person (client, or Gmail/Yahoo's image proxy fetching it for them) pops up;
 * a mail app prefetching images or an unclear source is only a "maybe" in the list; your own opens,
 * coworkers, security scanners, quoted copies and anything unrecognised are ignored.
 */
export function viewerKind(viewer: string): "pop" | "maybe" | "ignore" {
  if (viewer === "client" || viewer === "proxied") return "pop";
  if (viewer === "prefetch" || viewer === "unknown") return "maybe";
  return "ignore";
}

/** Where it was opened: "City, Region", or "via Gmail" / "via Yahoo" when their proxy fetched it (no real location). */
export function openPlace(e: Pick<TrackEvent, "viewer" | "networkOrg" | "city" | "region" | "country">): string | undefined {
  if (e.viewer === "proxied") return /yahoo/i.test(e.networkOrg ?? "") ? "via Yahoo" : "via Gmail";
  const parts = [e.city, e.region].map((s) => s?.trim()).filter(Boolean);
  return parts.length ? parts.join(", ") : e.country?.trim() || undefined;
}

/** To first, then Cc, then Bcc. */
function ordered(list: TrackRecipient[]): TrackRecipient[] {
  const rank = { to: 0, cc: 1, bcc: 2 } as const;
  return [...list].sort((a, b) => (rank[a.kind] ?? 0) - (rank[b.kind] ?? 0));
}

/** "Dana Whitfield +2": the first recipient's name (or address), plus how many others. */
export function recipientsLabel(list: TrackRecipient[]): string {
  const [first, ...rest] = ordered(list);
  if (!first) return "";
  const who = first.name?.trim() || first.address;
  return rest.length ? `${who} +${rest.length}` : who;
}

export const subjectLabel = (subject: string | null | undefined) => subject?.trim() || "(no subject)";

/** "Dana Whitfield +2 · Austin, TX · iPhone": who it went to, then where and on what it was opened. */
export function openDetails(r: { recipients: TrackRecipient[]; place?: string; device?: string }): string {
  return [recipientsLabel(r.recipients), r.place, r.device].filter(Boolean).join(" · ");
}

const OUTLOOK_HOSTS = new Set(["outlook.office.com", "outlook.office365.com", "outlook.live.com"]);

/** Only https links to Outlook on the web are ever opened from a tracked email. */
export function isOutlookWebLink(url: string | null | undefined): url is string {
  if (!url) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === "https:" && OUTLOOK_HOSTS.has(u.hostname) && !u.username && !u.password && !u.port;
}

/** One alert per tracked email (like proposal alerts are one per deal), newest first. */
export interface EmailOpenRecord {
  /** The tracked email's id. */
  id: string;
  subject: string | null;
  recipients: TrackRecipient[];
  /** Where the latest open was: "City, Region" or "via Gmail". */
  place?: string;
  device?: string;
  webLink?: string;
  firstViewedAt: string;
  lastViewedAt: string;
  views: number;
  /** When the last pop-up for this email was shown. */
  notifiedAt?: string;
  /** Closed with X; a later open brings the alert back. */
  dismissedAt?: string;
}

const RECIPIENTS_KEPT = 50;

/**
 * Fold one client open into the alert list. Same rules as proposal alerts: only fresh opens pop up, at
 * most once per email per hour, and an open from before you closed the alert stays closed.
 */
export function recordOpen(records: EmailOpenRecord[], e: TrackEvent, now: number, canPop = true): { records: EmailOpenRecord[]; pop: boolean } {
  let existing = records.find((r) => r.id === e.emailId);
  if (existing?.dismissedAt) {
    if (e.at <= existing.dismissedAt) return { records, pop: false };
    existing = { ...existing, dismissedAt: undefined, views: 0, firstViewedAt: e.at, lastViewedAt: e.at };
  }
  const pop = shouldPop(e.at, existing?.notifiedAt, now, canPop);
  const latest = {
    subject: e.subject,
    recipients: e.recipients.slice(0, RECIPIENTS_KEPT),
    place: openPlace(e),
    device: e.device?.trim() || undefined,
    webLink: e.webLink ?? undefined,
  };
  const base: EmailOpenRecord = existing ?? { id: e.emailId, ...latest, firstViewedAt: e.at, lastViewedAt: e.at, views: 0 };
  const newer = !existing || e.at >= existing.lastViewedAt;
  const next: EmailOpenRecord = {
    ...base,
    ...(newer
      ? {
          ...latest,
          subject: latest.subject ?? base.subject,
          recipients: latest.recipients.length ? latest.recipients : base.recipients,
          webLink: latest.webLink ?? base.webLink,
          lastViewedAt: e.at,
        }
      : {}),
    firstViewedAt: e.at < base.firstViewedAt ? e.at : base.firstViewedAt,
    views: base.views + 1,
    notifiedAt: pop ? new Date(now).toISOString() : base.notifiedAt,
  };
  return { records: [next, ...records.filter((r) => r.id !== next.id)].sort((a, b) => b.lastViewedAt.localeCompare(a.lastViewedAt)), pop };
}

/**
 * Fold a page of the feed into the alerts. Returns the alerts to pop up (one per email, newest first)
 * and whether anything worth listing arrived (client opens and "maybe" opens; ignored viewers don't count).
 */
export function foldFeed(records: EmailOpenRecord[], events: TrackEvent[], now: number, canPop = true): { records: EmailOpenRecord[]; popped: EmailOpenRecord[]; changed: boolean } {
  let next = records;
  let changed = false;
  const popped = new Set<string>();
  for (const e of events) {
    const kind = viewerKind(e.viewer);
    if (kind === "ignore") continue;
    changed = true;
    if (kind === "maybe") continue;
    const r = recordOpen(next, e, now, canPop);
    next = r.records;
    if (r.pop) popped.add(e.emailId);
  }
  return { records: next, popped: next.filter((r) => popped.has(r.id)), changed };
}

// ---- Sent Items reconcile -------------------------------------------------

/** The tracking image the add-in appends: its token is "1" and 44 base64url characters. */
export const TRACKING_PIXEL_RE = /\/mail-track\/o\/(1[A-Za-z0-9_-]{44})\.png/;
export const RECONCILE_BATCH = 50;
/** The service refuses request bodies over 16 KB; stay well under it. */
export const RECONCILE_MAX_BYTES = 14_000;

/** Every distinct tracking token in an email body, in order. */
export function extractTrackingTokens(html: string | null | undefined): string[] {
  if (!html) return [];
  const all = new RegExp(TRACKING_PIXEL_RE.source, "g");
  return [...new Set([...html.matchAll(all)].map((m) => m[1]))];
}

type GraphParty = { emailAddress?: { name?: string | null; address?: string | null } | null };

/** A Sent Items message as Microsoft Graph returns it (only the fields read here). */
export interface SentMessage {
  id: string;
  subject?: string | null;
  toRecipients?: GraphParty[] | null;
  ccRecipients?: GraphParty[] | null;
  bccRecipients?: GraphParty[] | null;
  sentDateTime?: string | null;
  internetMessageId?: string | null;
  conversationId?: string | null;
  webLink?: string | null;
  body?: { contentType?: string | null; content?: string | null } | null;
}

export interface ReconcileItem {
  token: string;
  subject?: string;
  recipients?: TrackRecipient[];
  internetMessageId?: string;
  conversationId?: string;
  webLink?: string;
  sentAt?: string;
}

function parties(list: GraphParty[] | null | undefined, kind: TrackRecipient["kind"]): TrackRecipient[] {
  return (list ?? []).flatMap((p) => {
    const address = p.emailAddress?.address?.trim();
    if (!address) return [];
    const name = p.emailAddress?.name?.trim();
    return [name && name !== address ? { address, name, kind } : { address, kind }];
  });
}

/**
 * What to tell the tracking service about each tracked message not sent before. Outlook appends a
 * message's own image at the very end, after any quoted earlier email, so only the last token in the
 * body is this message's; earlier ones are quoted and belong to older emails. Oldest message first, so
 * an original is always reported before a reply that quotes it (the service keeps the first report).
 */
export function reconcileGroups(messages: SentMessage[], done: ReadonlySet<string>): { messageId: string; items: ReconcileItem[] }[] {
  const oldestFirst = [...messages].sort((a, b) => (a.sentDateTime ?? "").localeCompare(b.sentDateTime ?? ""));
  return oldestFirst.flatMap((m) => {
    if (!m.id || done.has(m.id)) return [];
    const tokens = extractTrackingTokens(m.body?.content).slice(-1);
    if (!tokens.length) return [];
    const recipients = [...parties(m.toRecipients, "to"), ...parties(m.ccRecipients, "cc"), ...parties(m.bccRecipients, "bcc")];
    const meta: Omit<ReconcileItem, "token"> = {
      ...(m.subject != null ? { subject: m.subject } : {}),
      ...(recipients.length ? { recipients } : {}),
      ...(m.internetMessageId ? { internetMessageId: m.internetMessageId } : {}),
      ...(m.conversationId ? { conversationId: m.conversationId } : {}),
      ...(m.webLink ? { webLink: m.webLink } : {}),
      ...(m.sentDateTime ? { sentAt: m.sentDateTime } : {}),
    };
    return [{ messageId: m.id, items: tokens.map((token) => ({ token, ...meta })) }];
  });
}

/**
 * Pack messages into requests of at most `max` items, keeping each message's items together. A message
 * counts as sent (messageIds) only with the request that carries its last item.
 */
export function packBatches(groups: { messageId: string; items: ReconcileItem[] }[], max = RECONCILE_BATCH, maxBytes = RECONCILE_MAX_BYTES): { messageIds: string[]; items: ReconcileItem[] }[] {
  const out: { messageIds: string[]; items: ReconcileItem[] }[] = [];
  let cur: { messageIds: string[]; items: ReconcileItem[] } = { messageIds: [], items: [] };
  let bytes = 0;
  const size = (items: ReconcileItem[]) => new TextEncoder().encode(JSON.stringify(items)).length;
  const flush = () => {
    if (cur.items.length) out.push(cur);
    cur = { messageIds: [], items: [] };
    bytes = 0;
  };
  // A message too big on its own still goes, with only the fields that identify it.
  const fit = (items: ReconcileItem[]) =>
    size(items) + 20 <= maxBytes ? items : items.map(({ token, sentAt, internetMessageId }) => ({ token, ...(sentAt ? { sentAt } : {}), ...(internetMessageId ? { internetMessageId } : {}) }));
  groups = groups.map((g) => ({ ...g, items: fit(g.items) }));
  for (const g of groups) {
    if (!g.items.length) continue;
    if (g.items.length > max) {
      flush();
      for (let i = 0; i < g.items.length; i += max) {
        const items = g.items.slice(i, i + max);
        out.push({ messageIds: i + max >= g.items.length ? [g.messageId] : [], items });
      }
      continue;
    }
    const add = size(g.items);
    if (cur.items.length + g.items.length > max || (cur.items.length && bytes + add + 20 > maxBytes)) flush();
    bytes += add;
    cur.items.push(...g.items);
    cur.messageIds.push(g.messageId);
  }
  flush();
  return out;
}

/** Remember message ids already sent, newest last, keeping at most `cap`. */
export function rememberIds(list: string[], ids: string[], cap: number): string[] {
  if (!ids.length) return list;
  const add = new Set(ids);
  return [...list.filter((id) => !add.has(id)), ...add].slice(-cap);
}

/**
 * The client to act on for an email open: the first To recipient you have as a contact, else any
 * recipient (cc, then bcc). One with a phone number wins among those. Never a guess by name.
 */
export function openRecipientContact<C extends { email?: string; phone?: string; mobilePhone?: string }>(recipients: TrackRecipient[], contacts: C[]): C | undefined {
  const byEmail = new Map<string, C>();
  for (const c of contacts) if (c.email) byEmail.set(c.email.trim().toLowerCase(), c);
  const order = { to: 0, cc: 1, bcc: 2 } as const;
  const matched = [...recipients]
    .sort((a, b) => order[a.kind] - order[b.kind])
    .map((r) => byEmail.get(r.address.trim().toLowerCase()))
    .filter((c): c is C => Boolean(c));
  return matched.find((c) => c.phone || c.mobilePhone) ?? matched[0];
}
