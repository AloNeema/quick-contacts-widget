/**
 * Email open tracking. The Outlook add-in appends a tracking image to emails sent with "Track" on; the
 * tracking service records each time it loads. Every minute (while you're at your computer), read new
 * opens from the service with your personal tracking key: a client's fresh open pops up like a proposal
 * alert (same do-not-disturb and work-hours rules, one pop-up per email per hour) and waits in a card in
 * the widget. The Clients tab lists recent tracked emails on request.
 *
 * The key is stored encrypted with safeStorage, is only ever sent to the service it was connected with,
 * and never goes to the renderer or the logs. With Microsoft 365 signed in, Sent Items are checked every
 * 10 minutes so the service learns the subject and recipients of tracked emails it only half knows.
 */
import { app, Notification, safeStorage, shell } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { singleFlight } from "@shared/autoSync";
import {
  backoffDelay,
  foldFeed,
  isOutlookWebLink,
  isTrackingKey,
  openDetails,
  packBatches,
  reconcileGroups,
  rememberIds,
  subjectLabel,
  TRACKING_KEY_RE,
  type EmailOpenRecord,
  type TrackEvent,
  type TrackedEmail,
} from "@shared/emailTracking";
import { dismissAlerts, popupsAllowed, pruneAlerts } from "@shared/proposalViews";
import type { EmailTrackingState, TrackedEmailsResult } from "@shared/types";
import { showAlertNotification, watchAway } from "./alertKit";
import { fetchSentForTracking, isM365SignedIn } from "./m365";
import { getState } from "./store";

const FEED_PAGE = 200;
/** Pages read per check; a bigger backlog carries on at the next check. */
const MAX_PAGES = 5;
/** The first check after connecting skips to the newest open, in big pages, without popping anything. */
const CATCH_UP_PAGE = 500;
const CATCH_UP_MAX_PAGES = 40;
const FIRST_CHECK_MS = 20_000;
const RECONCILE_EVERY_MS = 10 * 60_000;
const FIRST_RECONCILE_MS = 45_000;
const RECONCILE_DAYS = 2;
const RECONCILE_TOP = 50;
/** Sent Items messages already reported to the service; only the last two days' are ever read again. */
const RECONCILED_CAP = 1000;
const LIST_DAYS = 30;
/** The opens list reuses a fetch this recent (with no new opens since) instead of calling again. */
const LIST_REUSE_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;
const SAVE_RETRY_MS = 15_000;

interface StoredKey {
  key: string;
  /** The service the key was checked against: it is never sent anywhere else. */
  apiBase: string;
}

interface Saved {
  /** The last feed seq read. */
  cursor?: number;
  /** The first check has caught up with the feed: from now on fresh opens pop up. */
  primed?: boolean;
  email?: string | null;
  trackingReady?: boolean;
  /** The service refused the key (401): no more checks until you connect again. */
  invalid?: boolean;
  alerts: EmailOpenRecord[];
  /** Sent Items message ids already reported (oldest first). */
  reconciled: string[];
}

/** A refused or failed request. status 0: the service couldn't be reached. Never carries the key. */
class TrackError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

let data: Saved = { alerts: [], reconciled: [] };
let stored: StoredKey | null = null;
let loaded = false;
let started = false;
let away = false;
let failures = 0;
let lastError: string | undefined;
let saveError: string | undefined;
let saveRetry: NodeJS.Timeout | null = null;
let lastCheckAt: string | undefined;
let changeSeq = 0;
/** Goes up when the key changes, so a request made with the old key can't write into the new state. */
let generation = 0;
let pollTimer: NodeJS.Timeout | null = null;
let reconcileTimer: NodeJS.Timeout | null = null;
let listCache: { at: number; seq: number; emails: TrackedEmail[] } | null = null;
let onChange: ((s: EmailTrackingState) => void) | null = null;
let onReveal: ((id: string) => void) | null = null;

const file = () => path.join(app.getPath("userData"), "email-tracking.json");
const keyFile = () => path.join(app.getPath("userData"), "mail-tracking-key.bin");
const cfg = () => getState().settings.emailTracking;
const base = () => cfg().apiBase.replace(/\/+$/, "");
/** The saved key, only when it was connected with the service in settings now. */
const keyForBase = () => (stored && stored.apiBase === base() ? stored.key : null);
const canRun = () => cfg().enabled && Boolean(keyForBase()) && !data.invalid && !away;
const statusOf = (err: unknown) => (err instanceof TrackError ? err.status : -1);
/** For the log: a status code or our own message, never a request or its headers. */
const describe = (err: unknown) => (err instanceof TrackError ? `${err.status || "network"}: ${err.message}` : err instanceof Error ? err.message : String(err));

// ---- Key and saved state ---------------------------------------------------

async function readKey(): Promise<StoredKey | null> {
  try {
    const buf = await fs.readFile(keyFile());
    const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString("utf8");
    const parsed = z.object({ key: z.string().regex(TRACKING_KEY_RE), apiBase: z.string() }).safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Encrypted the same way as the Microsoft 365 and Salesforce sign-ins. null removes it. */
async function writeKey(k: StoredKey | null): Promise<void> {
  if (!k) return fs.rm(keyFile(), { force: true });
  const text = JSON.stringify(k);
  const bytes = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text, "utf8");
  const tmp = `${keyFile()}.${process.pid}.tmp`;
  try {
    await fs.writeFile(tmp, bytes, { mode: 0o600 });
    await fs.rename(tmp, keyFile());
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

const recipientSchema = z.object({
  address: z.string().min(1).max(320),
  name: z.string().max(300).nullish().transform((v) => v?.trim() || undefined),
  kind: z.enum(["to", "cc", "bcc"]).catch("to"),
});
/** Bad entries are dropped one by one: one odd recipient never hides the email. */
const recipientsSchema = z
  .array(z.unknown())
  .catch([])
  .transform((list) => list.slice(0, 500).flatMap((r) => {
    const p = recipientSchema.safeParse(r);
    return p.success ? [p.data] : [];
  }));
/** Optional text, cut to a sane length rather than refused. */
const text = (max: number) =>
  z
    .string()
    .nullish()
    .catch(null)
    .transform((v) => (v == null ? null : v.slice(0, max)));
const iso = z
  .string()
  .max(64)
  .refine((v) => !Number.isNaN(Date.parse(v)))
  .transform((v) => new Date(v).toISOString());
const isoOrNull = iso.nullish().catch(null).transform((v) => v ?? null);

const recordSchema = z.object({
  id: z.string().min(1).max(200),
  subject: text(2000),
  recipients: recipientsSchema,
  place: z.string().max(300).optional().catch(undefined),
  device: z.string().max(300).optional().catch(undefined),
  webLink: z.string().max(4000).optional().catch(undefined),
  firstViewedAt: iso,
  lastViewedAt: iso,
  views: z.number().int().nonnegative().catch(1),
  notifiedAt: iso.optional().catch(undefined),
  dismissedAt: iso.optional().catch(undefined),
});

async function load(): Promise<void> {
  if (loaded) return;
  stored = await readKey();
  try {
    const raw = JSON.parse(await fs.readFile(file(), "utf8")) as Record<string, unknown>;
    const alerts = Array.isArray(raw.alerts) ? raw.alerts.flatMap((a) => {
      const p = recordSchema.safeParse(a);
      return p.success ? [p.data as EmailOpenRecord] : [];
    }) : [];
    data = {
      cursor: typeof raw.cursor === "number" && Number.isInteger(raw.cursor) && raw.cursor >= 0 ? raw.cursor : undefined,
      primed: raw.primed === true,
      email: typeof raw.email === "string" ? raw.email : null,
      trackingReady: raw.trackingReady === true,
      invalid: raw.invalid === true,
      alerts,
      reconciled: Array.isArray(raw.reconciled) ? raw.reconciled.filter((id): id is string => typeof id === "string").slice(-RECONCILED_CAP) : [],
    };
  } catch {
    /* first run */
  }
  loaded = true;
}

let saving: Promise<void> = Promise.resolve();
let saveSeq = 0;
/** One write at a time through a temp file; a failed write is retried shortly and shown in Settings. */
function save(): Promise<void> {
  const run = saving
    .catch(() => undefined)
    .then(async () => {
      const tmp = `${file()}.${process.pid}.${++saveSeq}.tmp`;
      try {
        await fs.writeFile(tmp, JSON.stringify(data));
        await fs.rename(tmp, file());
      } finally {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
      }
    })
    .then(
      () => {
        saveError = undefined;
      },
      (err: unknown) => {
        saveError = err instanceof Error ? err.message : String(err);
        console.warn("email tracking: couldn't save", saveError);
        saveRetry ??= setTimeout(() => {
          saveRetry = null;
          void save().then(emit);
        }, SAVE_RETRY_MS);
      },
    );
  saving = run;
  return run;
}

// ---- The tracking service ---------------------------------------------------

function failure(status: number): string {
  if (status === 401) return "The tracking key was refused. It may have been revoked, or your account turned off.";
  if (status === 429) return "The tracking service asked the widget to slow down. It will try again shortly.";
  if (status === 503) return "Email tracking isn't set up on the tracking service yet.";
  if (status === 0) return "Couldn't reach the tracking service.";
  return `The tracking service had a problem (${status}).`;
}

async function call(key: string, apiBase: string, route: string, body?: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${apiBase}${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      // A redirect could carry the key somewhere else.
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new TrackError(failure(0), 0);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new TrackError(failure(res.status), res.status);
  }
  try {
    return await res.json();
  } catch {
    throw new TrackError("The tracking service sent a reply the widget couldn't read.", 502);
  }
}

const eventSchema = z.object({
  seq: z.number().int().nonnegative(),
  emailId: z.string().min(1).max(200),
  viewer: z.string().max(40),
  reason: text(500),
  networkOrg: text(300),
  city: text(200),
  region: text(200),
  country: text(200),
  device: text(300),
  at: iso,
  subject: text(2000),
  recipients: recipientsSchema,
  webLink: text(4000),
  sentAt: isoOrNull,
  emailCreatedAt: z.string().max(64).catch(""),
});
const pageSchema = z.object({ events: z.array(z.unknown()).max(5000), cursor: z.number().int().nonnegative() });

/** One feed page: the valid events after `after`, oldest first, the cursor, and how many came back. */
function parseFeed(raw: unknown, after: number): { events: TrackEvent[]; cursor: number; count: number } {
  const page = pageSchema.safeParse(raw);
  if (!page.success) throw new TrackError("The tracking service sent a reply the widget couldn't read.", 502);
  const events = page.data.events
    .flatMap((e) => {
      const p = eventSchema.safeParse(e);
      return p.success && p.data.seq > after ? [p.data as TrackEvent] : [];
    })
    .sort((a, b) => a.seq - b.seq);
  return { events, cursor: page.data.cursor, count: page.data.events.length };
}

const meSchema = z.object({ email: z.string().max(320).nullish().catch(null), trackingReady: z.boolean().catch(false) });

const messageSchema = z.object({
  id: z.string().min(1).max(200),
  subject: text(2000),
  recipients: recipientsSchema,
  status: z.enum(["pending", "sent"]).catch("sent"),
  sentAt: isoOrNull,
  createdAt: z.string().max(64).catch(""),
  webLink: text(4000),
  opens: z.number().int().nonnegative().catch(0),
  maybe: z.number().int().nonnegative().catch(0),
  lastOpenAt: isoOrNull,
});

function parseMessages(raw: unknown): TrackedEmail[] {
  const list = z.object({ messages: z.array(z.unknown()).max(10_000) }).safeParse(raw);
  if (!list.success) throw new TrackError("The tracking service sent a reply the widget couldn't read.", 502);
  const latest = (m: TrackedEmail) => m.lastOpenAt ?? m.sentAt ?? m.createdAt;
  return list.data.messages
    .flatMap((m) => {
      const p = messageSchema.safeParse(m);
      return p.success ? [p.data as TrackedEmail] : [];
    })
    .sort((a, b) => latest(b).localeCompare(latest(a)));
}

// ---- State for the widget and Settings ---------------------------------------

function connection(): EmailTrackingState["connection"] {
  if (!keyForBase()) return "none";
  return data.invalid ? "invalid" : "connected";
}

export function getEmailTrackingState(): EmailTrackingState {
  const conn = connection();
  return {
    enabled: cfg().enabled,
    connection: conn,
    email: conn === "none" ? undefined : data.email,
    trackingReady: conn === "none" ? undefined : data.trackingReady,
    // The link stays here: the widget only learns whether there is one it may open.
    alerts:
      cfg().enabled && conn === "connected"
        ? data.alerts.filter((a) => !a.dismissedAt).map(({ webLink, ...a }) => ({ ...a, canOpen: isOutlookWebLink(webLink) }))
        : [],
    lastCheckAt,
    error: conn === "connected" ? (lastError ?? (saveError ? `Couldn't save open history: ${saveError}` : undefined)) : undefined,
    changeSeq,
  };
}

function emit(): EmailTrackingState {
  const s = getEmailTrackingState();
  onChange?.(s);
  return s;
}

// ---- Checking for opens -----------------------------------------------------

/** The next check: a minute normally, longer after failures; none while off, disconnected, refused or away. */
function schedule(delay = backoffDelay(failures)): void {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (!started || !canRun()) return;
  pollTimer = setTimeout(() => void checkEmailOpens(), delay);
}

function notifyOpens(records: EmailOpenRecord[]): void {
  if (!records.length || !Notification.isSupported()) return;
  const [first] = records;
  if (records.length === 1) {
    const link = isOutlookWebLink(first.webLink) ? first.webLink : undefined;
    showAlertNotification({
      title: `Opened: ${subjectLabel(first.subject)}`,
      body: [openDetails(first), link ? "Click to open it in Outlook." : ""].filter(Boolean).join("\n"),
      // Only an Outlook on the web link opens; otherwise clicking does nothing.
      onClick: link ? () => void shell.openExternal(link).catch(() => undefined) : undefined,
    });
    return;
  }
  showAlertNotification({
    title: `${records.length} tracked emails were just opened`,
    body: `${records.map((r) => subjectLabel(r.subject)).join(", ")}\nClick to see them.`,
    onClick: () => onReveal?.(first.id),
  });
}

async function performCheck(): Promise<EmailTrackingState> {
  await load();
  const key = keyForBase();
  if (!key || !canRun()) {
    schedule();
    return emit();
  }
  const apiBase = base();
  const now = Date.now();
  // Catching up (first check after connecting): move the cursor to the newest open without reading the
  // opens, so nothing old pops up or fills the card.
  const catchingUp = !data.primed;
  const canPop = popupsAllowed(getState().settings.salesforce, new Date(now)) && Notification.isSupported();
  const limit = catchingUp ? CATCH_UP_PAGE : FEED_PAGE;
  const popped = new Set<string>();
  const gen = generation;
  let changed = false;
  let error: unknown;
  try {
    for (let page = 0; page < (catchingUp ? CATCH_UP_MAX_PAGES : MAX_PAGES); page++) {
      const after = data.cursor ?? 0;
      const raw = await call(key, apiBase, `/feed?after=${after}&limit=${limit}`);
      if (gen !== generation) { schedule(); return emit(); } // connected or disconnected meanwhile: this read is stale; keep polling for the new key
      const feed = parseFeed(raw, after);
      if (!catchingUp) {
        const r = foldFeed(data.alerts, feed.events, now, canPop);
        data.alerts = r.records;
        for (const p of r.popped) popped.add(p.id);
        changed ||= r.changed;
      }
      const next = Math.max(after, feed.cursor, ...feed.events.map((e) => e.seq));
      data.cursor = next;
      if (feed.count < limit || next === after) {
        if (catchingUp) data.primed = true;
        break;
      }
    }
  } catch (err) {
    if (gen !== generation) { schedule(); return emit(); }
    error = err;
  }
  data.alerts = pruneAlerts(data.alerts, now);
  // Pop up whatever a partial read found before saving, so a failure later in the check never swallows one.
  if (canPop) notifyOpens(data.alerts.filter((a) => popped.has(a.id)));
  if (changed) changeSeq++;
  if (error === undefined) {
    failures = 0;
    lastError = undefined;
    lastCheckAt = new Date(now).toISOString();
  } else if (statusOf(error) === 401) {
    data.invalid = true;
    failures = 0;
    lastError = undefined;
    console.warn("email tracking: the tracking key was refused; checks stop until you connect again");
  } else {
    failures++;
    lastError = error instanceof TrackError ? error.message : "The last check didn't finish.";
    console.warn(`email tracking: check failed (${describe(error)}); next try in ${Math.round(backoffDelay(failures) / 60_000)} min`);
  }
  await save(); // never throws: a failed save is retried and shown in Settings
  schedule();
  return emit();
}

export const checkEmailOpens = singleFlight(performCheck);

// ---- Sent Items reconcile ---------------------------------------------------

/**
 * Tell the service about tracked emails in Sent Items (subject, recipients, ids), once per message.
 * Only with Microsoft 365 signed in. Failures are quiet: the next run tries again.
 */
async function performReconcile(): Promise<void> {
  await load();
  const key = keyForBase();
  if (!key || !canRun() || !isM365SignedIn()) return;
  const apiBase = base();
  const gen = generation;
  let sent = 0;
  try {
    const messages = await fetchSentForTracking(RECONCILE_DAYS, RECONCILE_TOP);
    for (const batch of packBatches(reconcileGroups(messages, new Set(data.reconciled)))) {
      if (gen !== generation) return;
      try {
        await call(key, apiBase, "/reconcile", { items: batch.items });
      } catch (err) {
        const status = statusOf(err);
        // Refused as a bad request: sending it again won't help. Anything else (too large included) is retried next time.
        if (status < 400 || status >= 500 || status === 401 || status === 408 || status === 413 || status === 429) throw err;
      }
      if (gen !== generation) return;
      data.reconciled = rememberIds(data.reconciled, batch.messageIds, RECONCILED_CAP);
      sent += batch.messageIds.length;
    }
  } catch (err) {
    console.warn(`email tracking: Sent Items check skipped (${describe(err)})`);
  }
  if (sent) await save();
}

export const reconcileSentItems = singleFlight(performReconcile);

// ---- Actions from the widget and Settings -----------------------------------

/** Check the key with the service and keep it (encrypted). A new key starts fresh, without pop-ups for old opens. */
export async function connectEmailTracking(rawKey: string): Promise<{ ok: true; state: EmailTrackingState } | { ok: false; error: string }> {
  const key = rawKey.trim();
  if (!isTrackingKey(key)) return { ok: false, error: "That doesn't look like a tracking key. Copy it again from the Offer Tool: it starts with qcftk_." };
  await load();
  const apiBase = base();
  let me: z.infer<typeof meSchema>;
  try {
    const parsed = meSchema.safeParse(await call(key, apiBase, "/me"));
    if (!parsed.success) throw new TrackError("The tracking service sent a reply the widget couldn't read.", 502);
    me = parsed.data;
  } catch (err) {
    if (statusOf(err) === 401) return { ok: false, error: "That key wasn't accepted. It may have been revoked: create a new one in the Offer Tool and paste it here." };
    console.warn(`email tracking: couldn't check the key (${describe(err)})`);
    return { ok: false, error: err instanceof TrackError ? err.message : "Couldn't check the key. Try again." };
  }
  try {
    await writeKey({ key, apiBase });
  } catch (err) {
    console.warn("email tracking: couldn't save the key", err instanceof Error ? err.message : err);
    return { ok: false, error: "Couldn't save the key on this computer." };
  }
  stored = { key, apiBase };
  generation++;
  data = { email: me.email ?? null, trackingReady: me.trackingReady, alerts: [], reconciled: [] };
  failures = 0;
  lastError = undefined;
  lastCheckAt = undefined;
  listCache = null;
  changeSeq++;
  await save();
  schedule(1_000);
  if (started) setTimeout(() => void reconcileSentItems(), FIRST_RECONCILE_MS);
  return { ok: true, state: emit() };
}

/** Forget the key and everything read with it. */
export async function disconnectEmailTracking(): Promise<EmailTrackingState> {
  await load();
  stored = null;
  generation++;
  await writeKey(null).catch((err: unknown) => console.warn("email tracking: couldn't remove the key", err instanceof Error ? err.message : err));
  data = { alerts: [], reconciled: [] };
  failures = 0;
  lastError = undefined;
  lastCheckAt = undefined;
  listCache = null;
  changeSeq++;
  await save();
  schedule();
  return emit();
}

/** Close alerts with X; no ids closes all of them. */
export async function dismissEmailOpens(ids: string[]): Promise<EmailTrackingState> {
  await load();
  data.alerts = dismissAlerts(data.alerts, ids, Date.now());
  await save();
  return emit();
}

async function performList(): Promise<TrackedEmailsResult> {
  await load();
  const key = keyForBase();
  if (!key || !cfg().enabled) return { ok: false, error: "Email tracking isn't connected." };
  if (data.invalid) return { ok: false, error: failure(401) };
  const rows = (c: NonNullable<typeof listCache>): TrackedEmailsResult => ({
    ok: true,
    fetchedAt: new Date(c.at).toISOString(),
    emails: c.emails.map(({ webLink, ...m }) => ({ ...m, canOpen: isOutlookWebLink(webLink) })),
  });
  if (listCache && listCache.seq === changeSeq && Date.now() - listCache.at < LIST_REUSE_MS) return rows(listCache);
  const gen = generation;
  try {
    const seq = changeSeq;
    const emails = parseMessages(await call(key, base(), `/messages?days=${LIST_DAYS}`));
    if (gen !== generation) return { ok: false, error: "Email tracking was reconnected. Try again." };
    listCache = { at: Date.now(), seq, emails };
    return rows(listCache);
  } catch (err) {
    if (gen !== generation) return { ok: false, error: "Email tracking was reconnected. Try again." };
    if (statusOf(err) === 401) {
      data.invalid = true;
      await save();
      schedule();
      emit();
    } else console.warn(`email tracking: couldn't list tracked emails (${describe(err)})`);
    return { ok: false, error: err instanceof TrackError ? err.message : "Couldn't load tracked emails." };
  }
}

/** Recent tracked emails for the Clients tab, newest activity first. */
export const listTrackedEmails = singleFlight(performList);

/** Open a tracked email in Outlook on the web. Only https Outlook links are opened; the widget never sends a URL. */
export async function openTrackedEmail(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await load();
  const link = data.alerts.find((a) => a.id === id)?.webLink ?? listCache?.emails.find((m) => m.id === id)?.webLink;
  if (!isOutlookWebLink(link)) return { ok: false, error: "There's no Outlook link for this email." };
  try {
    await shell.openExternal(link);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Couldn't open Outlook." };
  }
}

export async function initEmailTracking(opts: { onChange: (s: EmailTrackingState) => void; onReveal: (id: string) => void }): Promise<void> {
  onChange = opts.onChange;
  onReveal = opts.onReveal;
  await load();
  started = true;
  emit();
  schedule(FIRST_CHECK_MS);
  if (reconcileTimer) clearInterval(reconcileTimer);
  reconcileTimer = setInterval(() => void reconcileSentItems(), RECONCILE_EVERY_MS);
  setTimeout(() => void reconcileSentItems(), FIRST_RECONCILE_MS);
  // Pause while the computer sleeps or is locked; catch up (quietly, for old opens) when you're back.
  watchAway(
    () => {
      away = true;
      schedule();
    },
    () => {
      away = false;
      schedule(5_000);
    },
  );
}

/** Settings changed (on/off, service address): check soon, or stop. */
export function emailTrackingSettingsChanged(): void {
  if (!started) return;
  listCache = null;
  schedule(canRun() ? 2_000 : undefined);
  emit();
}
