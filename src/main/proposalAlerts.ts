/**
 * Proposal-opened alerts. Every minute, read the Chatter posts on your Salesforce deals and look for
 * the QCF Offer Tool's "Proposal link opened" post (it writes one each time a client opens a
 * proposal link that belongs to a deal). A fresh one pops up a notification with the client's name;
 * the widget shows the alert with Call and Open deal buttons until you close it.
 *
 * Uses the existing Salesforce sign-in and only reads. Nothing is sent anywhere else.
 */
import { app, Notification, powerMonitor } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { singleFlight } from "@shared/autoSync";
import {
  alertWho,
  dismissAlerts,
  inWorkHours,
  matchContact,
  parseProposalView,
  pruneAlerts,
  recordView,
  soqlDateTime,
  viewLabel,
  type ProposalAlertRecord,
} from "@shared/proposalViews";
import { salesforceRecordUrl } from "@shared/salesforceLinks";
import type { ProposalAlertsState } from "@shared/types";
import { getState } from "./store";
import { isSalesforceSignedIn, salesforceInstanceUrl, salesforceUserId, soql } from "./salesforce";

const POLL_MS = 60_000;
/** Re-read a little behind the newest post we've seen: posts can land with a slightly older timestamp. */
const OVERLAP_MS = 3 * 60_000;
/** The first check after install or a new sign-in looks this far back. */
const FIRST_LOOKBACK_MS = 15 * 60_000;
const PAGE = 200;
/** Pages read per check; a bigger backlog carries on from where it stopped at the next check. */
const MAX_PAGES = 10;
/** Once the newest post is this old, no late post can still land behind it: stop re-reading the overlap. */
const QUIET_AFTER_MS = OVERLAP_MS + 5 * 60_000;
/** Safety cap on remembered post ids (normally only the last few minutes' worth are kept). */
const SEEN_CAP = 50_000;
/**
 * FeedItem fallback: how long the list of your deals is reused. Kept shorter than the overlap minus one
 * check, so a deal that becomes yours is read from before its first post.
 */
const DEALS_TTL_MS = OVERLAP_MS - POLL_MS;
/** After a failed save, try again this soon. */
const SAVE_RETRY_MS = 15_000;
const POST_TYPES = "('TextPost', 'LinkPost')";

interface Saved {
  /** The Salesforce user (and org) the alerts below belong to. */
  userId?: string;
  instanceUrl?: string;
  /** CreatedDate of the newest post read, from Salesforce's clock (ISO). */
  cursor?: string;
  /** Set when the last check stopped at its page limit: the next one carries on exactly from this post. */
  resume?: Key;
  /** The newest post read (time and Id): once things are quiet, checks carry on from just after it. */
  newest?: Key;
  /** Post id -> its CreatedDate, for every post the overlap could still return. */
  seen: Record<string, string>;
  alerts: ProposalAlertRecord[];
}

interface Key {
  date: string;
  id: string;
}

interface FeedRow {
  Id: string;
  ParentId: string;
  Body?: string | null;
  IsRichText?: boolean;
  CreatedDate: string;
  Parent?: { Name?: string; AccountId?: string } | null;
}

let data: Saved = { seen: {}, alerts: [] };
let loaded = false;
let lastError: string | undefined;
let saveError: string | undefined;
let saveRetry: NodeJS.Timeout | null = null;
let lastCheckAt: string | undefined;
let timer: NodeJS.Timeout | null = null;
let asleep = false;
/** Which query this org accepts; found on the first check after sign-in. */
let mode: "opportunityFeed" | "feedItem" | undefined;
let dealList: { at: number; userId: string; deals: { Id: string; Name?: string; AccountId?: string }[] } | null = null;
let onChange: ((s: ProposalAlertsState) => void) | null = null;
let onReveal: ((id: string) => void) | null = null;
/** Keep shown notifications referenced so their click handlers survive garbage collection. */
const shown = new Set<Notification>();

const file = () => path.join(app.getPath("userData"), "proposal-alerts.json");
const enabled = () => getState().settings.salesforce.proposalAlerts !== false;

async function load(): Promise<void> {
  if (loaded) return;
  try {
    const parsed = JSON.parse(await fs.readFile(file(), "utf8")) as Omit<Partial<Saved>, "seen"> & { seen?: unknown };
    const isKey = (k: unknown): k is Key => Boolean(k && typeof (k as Key).date === "string" && typeof (k as Key).id === "string");
    // Older files kept a plain list of ids; date them at the cursor so they're kept for one more window.
    const seen: Record<string, string> = {};
    if (Array.isArray(parsed.seen)) for (const id of parsed.seen) if (typeof id === "string") seen[id] = parsed.cursor ?? new Date().toISOString();
    if (parsed.seen && typeof parsed.seen === "object" && !Array.isArray(parsed.seen)) for (const [id, at] of Object.entries(parsed.seen)) if (typeof at === "string") seen[id] = at;
    data = {
      userId: parsed.userId,
      instanceUrl: parsed.instanceUrl,
      cursor: parsed.cursor,
      resume: isKey(parsed.resume) ? parsed.resume : undefined,
      newest: isKey(parsed.newest) ? parsed.newest : undefined,
      seen,
      alerts: Array.isArray(parsed.alerts) ? parsed.alerts.filter((a) => a && typeof a.id === "string" && typeof a.lastViewedAt === "string") : [],
    };
  } catch {
    /* first run */
  }
  loaded = true;
}

let saving: Promise<void> = Promise.resolve();
let saveSeq = 0;
/**
 * Writes one at a time through a temp file, so a close and a check can't garble the file. A failed
 * write is retried shortly (with whatever is newest by then) and shown in Settings until it works.
 */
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
        console.warn("proposal alerts: couldn't save", err);
        saveRetry ??= setTimeout(() => {
          saveRetry = null;
          void save().then(emit);
        }, SAVE_RETRY_MS);
      },
    );
  saving = run;
  return run;
}

export function getProposalAlertsState(): ProposalAlertsState {
  const { contacts } = getState();
  const instance = data.instanceUrl ?? salesforceInstanceUrl();
  const signedIn = isSalesforceSignedIn();
  return {
    // Signed out: nothing to call or open, and the next person to sign in may not be you.
    alerts: (signedIn ? data.alerts : [])
      .filter((a) => !a.dismissedAt)
      .map((a) => ({
        ...a,
        contactId: matchContact(contacts, { opportunityId: a.id, accountId: a.accountId, client: a.client })?.id,
        dealUrl: salesforceRecordUrl(instance, a.id),
      })),
    enabled: enabled(),
    signedIn,
    lastCheckAt,
    error: lastError ?? (saveError ? `Couldn't save alert history: ${saveError}` : undefined),
  };
}

function emit(): ProposalAlertsState {
  const s = getProposalAlertsState();
  onChange?.(s);
  return s;
}

const isId = (v: string) => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(v);
const after = (k: Key) => {
  const at = soqlDateTime(Date.parse(k.date));
  return `(CreatedDate > ${at} OR (CreatedDate = ${at} AND Id > '${k.id}'))`;
};
const keyOf = (r: FeedRow): Key => ({ date: r.CreatedDate, id: r.Id });
const before = (a: Key, b: Key) => Date.parse(a.date) - Date.parse(b.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Every post matching `where`, oldest first, a page at a time. Posts are ordered by time then Id, so a
 * burst of posts in the same second can't stall paging. Stops after MAX_PAGES and says where.
 */
async function pageThrough(query: (where: string) => string, start: string): Promise<{ rows: FeedRow[]; stoppedAt?: Key }> {
  const rows: FeedRow[] = [];
  let where = start;
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await soql<FeedRow>(query(where));
    rows.push(...batch);
    if (batch.length < PAGE) return { rows };
    where = after(keyOf(batch[batch.length - 1]));
  }
  return { rows, stoppedAt: keyOf(rows[rows.length - 1]) };
}

/** A query Salesforce refused outright (object or field unavailable), not a passing outage or limit. */
function refused(err: unknown): boolean {
  const e = err as { status?: number; errorCode?: string } | null;
  return e?.status === 400 && e.errorCode !== "QUERY_TIMEOUT";
}

/** Your deals' Chatter posts from `start` (a SOQL condition), oldest first. */
async function readPosts(userId: string, start: string): Promise<{ rows: FeedRow[]; stoppedAt?: Key }> {
  const order = `ORDER BY CreatedDate ASC, Id ASC LIMIT ${PAGE}`;
  if (mode !== "feedItem") {
    try {
      const r = await pageThrough(
        (where) => `SELECT Id, ParentId, Parent.Name, Parent.AccountId, Body, IsRichText, CreatedDate FROM OpportunityFeed WHERE Parent.OwnerId = '${userId}' AND Type IN ${POST_TYPES} AND ${where} ${order}`,
        start,
      );
      mode = "opportunityFeed";
      return r;
    } catch (err) {
      // Only a query Salesforce refuses moves us to the fallback; outages and limits are retried next minute.
      if (mode === "opportunityFeed" || !refused(err)) throw err;
      console.warn("OpportunityFeed query refused, reading FeedItem instead", err);
    }
  }
  // Some orgs only allow FeedItem with an explicit list of records: your open (or recently closed) deals.
  if (!dealList || dealList.userId !== userId || Date.now() - dealList.at > DEALS_TTL_MS) {
    const deals = await soql<{ Id: string; Name?: string; AccountId?: string }>(
      `SELECT Id, Name, AccountId FROM Opportunity WHERE OwnerId = '${userId}' AND (IsClosed = false OR LastModifiedDate = LAST_N_DAYS:30) ORDER BY LastModifiedDate DESC LIMIT 1000`,
    );
    dealList = { at: Date.now(), userId, deals: deals.filter((d) => isId(d.Id)) };
  }
  mode = "feedItem";
  const deals = dealList.deals;
  const byId = new Map(deals.map((d) => [d.Id, d]));
  const rows: FeedRow[] = [];
  let stoppedAt: Key | undefined;
  for (let i = 0; i < deals.length; i += 200) {
    const ids = deals.slice(i, i + 200).map((d) => `'${d.Id}'`).join(",");
    const r = await pageThrough((where) => `SELECT Id, ParentId, Body, IsRichText, CreatedDate FROM FeedItem WHERE ParentId IN (${ids}) AND Type IN ${POST_TYPES} AND ${where} ${order}`, start);
    rows.push(...r.rows.map((row) => ({ ...row, Parent: { Name: byId.get(row.ParentId)?.Name, AccountId: byId.get(row.ParentId)?.AccountId } })));
    // A group of deals that didn't finish holds every group back to where it stopped, so nothing is skipped.
    if (r.stoppedAt && (!stoppedAt || before(r.stoppedAt, stoppedAt) < 0)) stoppedAt = r.stoppedAt;
  }
  rows.sort((a, b) => before(keyOf(a), keyOf(b)));
  return { rows: stoppedAt ? rows.filter((row) => before(keyOf(row), stoppedAt!) <= 0) : rows, stoppedAt };
}

function popupsAllowed(now: Date): boolean {
  const sf = getState().settings.salesforce;
  if (sf.proposalMuted) return false;
  return !sf.proposalWorkHoursOnly || inWorkHours(now);
}

function notifyViews(records: ProposalAlertRecord[]): void {
  if (!records.length || !Notification.isSupported()) return;
  const who = alertWho;
  const [first] = records;
  const n =
    records.length === 1
      ? new Notification({ title: `${who(first)} just opened ${viewLabel(first.viewType)}`, body: [first.business || first.opportunityName, "Click to call or open the deal."].filter(Boolean).join("\n") })
      : new Notification({ title: `${records.length} clients just opened their offers`, body: `${records.map((a) => who(a)).join(", ")}\nClick to see them.` });
  shown.add(n);
  const forget = () => shown.delete(n);
  n.on("click", () => {
    forget();
    onReveal?.(first.id);
  });
  n.on("close", forget);
  n.on("failed", forget);
  n.show();
  setTimeout(forget, 10 * 60_000);
}

async function performCheck(): Promise<ProposalAlertsState> {
  await load();
  if (!enabled() || !isSalesforceSignedIn() || asleep) return emit();
  const now = Date.now();
  try {
    const userId = await salesforceUserId();
    const instanceUrl = salesforceInstanceUrl();
    if (!isId(userId)) throw new Error("Couldn't read your Salesforce user.");
    if (data.userId !== userId || (instanceUrl && data.instanceUrl && data.instanceUrl !== instanceUrl)) {
      // A different person or org signed in: their alerts start fresh.
      data = { userId, instanceUrl, seen: {}, alerts: [] };
    }
    data.instanceUrl = instanceUrl ?? data.instanceUrl;
    // Carry on exactly where a long backlog stopped. Otherwise re-read a little behind the newest post,
    // until it's old enough that nothing can still land behind it; then carry on from just after it.
    const quiet = data.newest && data.cursor && now - Date.parse(data.cursor) > QUIET_AFTER_MS;
    const start = data.resume
      ? after(data.resume)
      : quiet
        ? after(data.newest!)
        : `CreatedDate > ${soqlDateTime(data.cursor ? Date.parse(data.cursor) - OVERLAP_MS : now - FIRST_LOOKBACK_MS)}`;
    const { rows, stoppedAt } = await readPosts(userId, start);
    // Pop-ups that can't be shown now (do not disturb, after hours) don't use up the deal's hourly pop-up.
    const canPop = popupsAllowed(new Date(now)) && Notification.isSupported();
    const popped: ProposalAlertRecord[] = [];
    for (const row of rows) {
      const createdAt = new Date(row.CreatedDate).toISOString();
      if (!data.cursor || createdAt > data.cursor) data.cursor = createdAt;
      if (!data.newest || before(keyOf(row), data.newest) > 0) data.newest = keyOf(row);
      if (data.seen[row.Id]) continue;
      data.seen[row.Id] = createdAt;
      const view = parseProposalView(row.Body ?? "", row.IsRichText);
      if (!view) continue;
      const r = recordView(data.alerts, { ...view, opportunityId: row.ParentId, opportunityName: row.Parent?.Name ?? "", accountId: row.Parent?.AccountId ?? undefined, createdAt }, now, canPop);
      data.alerts = r.alerts;
      if (r.pop) popped.push(r.alerts.find((a) => a.id === row.ParentId)!);
    }
    data.resume = stoppedAt;
    // No posts at all yet: start the next check from now rather than re-reading the first window forever.
    data.cursor ??= new Date(now - OVERLAP_MS).toISOString();
    // Remember exactly the posts the next overlap re-read can return, so none is counted twice.
    const floor = Date.parse(soqlDateTime(Date.parse(data.cursor) - OVERLAP_MS));
    let kept = Object.entries(data.seen).filter(([, at]) => Date.parse(at) >= floor);
    if (kept.length > SEEN_CAP) {
      console.warn(`proposal alerts: ${kept.length} posts in the overlap window, keeping the newest ${SEEN_CAP}`);
      kept = kept.sort((a, b) => a[1].localeCompare(b[1])).slice(-SEEN_CAP);
    }
    data.seen = Object.fromEntries(kept);
    data.alerts = pruneAlerts(data.alerts, now);
    lastError = undefined;
    lastCheckAt = new Date(now).toISOString();
    // One pop-up per deal, newest first, in a single notification when several land together. Shown
    // before saving, so a file that can't be written this minute never swallows a pop-up.
    if (canPop) notifyViews([...new Map(popped.map((a) => [a.id, a])).values()].reverse());
    await save(); // never throws: a failed save is retried and shown in Settings
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    console.warn("proposal alerts check failed", err);
  }
  return emit();
}

export const checkProposalViews = singleFlight(performCheck);

/** Close alerts with X; no ids closes all of them. */
export async function dismissProposalAlerts(ids: string[]): Promise<ProposalAlertsState> {
  await load();
  data.alerts = dismissAlerts(data.alerts, ids, Date.now());
  await save(); // closed in memory either way; a failed save is retried
  return emit();
}

export async function initProposalAlerts(opts: { onChange: (s: ProposalAlertsState) => void; onReveal: (id: string) => void }): Promise<void> {
  onChange = opts.onChange;
  onReveal = opts.onReveal;
  await load();
  emit();
  if (timer) clearInterval(timer);
  timer = setInterval(() => void checkProposalViews(), POLL_MS);
  setTimeout(() => void checkProposalViews(), 15_000);
  // No checks while the computer sleeps or is locked; catch up (quietly, for old views) when you're back.
  const pause = () => {
    asleep = true;
  };
  const wake = () => {
    asleep = false;
    setTimeout(() => void checkProposalViews(), 5_000);
  };
  powerMonitor.on("suspend", pause);
  powerMonitor.on("lock-screen", pause);
  powerMonitor.on("resume", wake);
  powerMonitor.on("unlock-screen", wake);
}

/** Salesforce sign-in changed: find the user again and check now (or show the signed-out state). */
export function salesforceChangedForProposals(): void {
  mode = undefined;
  dealList = null;
  if (loaded) void checkProposalViews();
}

/** Settings or contacts changed: redraw the alerts (who to call can change). */
export function proposalSettingsChanged(): void {
  if (loaded) emit();
}
