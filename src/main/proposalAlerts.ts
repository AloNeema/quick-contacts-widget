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
const KEEP_SEEN = 1000;
const POST_TYPES = "('TextPost', 'LinkPost')";

interface Saved {
  /** The Salesforce user (and org) the alerts below belong to. */
  userId?: string;
  instanceUrl?: string;
  /** CreatedDate of the newest post read, from Salesforce's clock. */
  cursor?: string;
  /** Feed post ids already read. */
  seen: string[];
  alerts: ProposalAlertRecord[];
}

interface FeedRow {
  Id: string;
  ParentId: string;
  Body?: string | null;
  IsRichText?: boolean;
  CreatedDate: string;
  Parent?: { Name?: string; AccountId?: string } | null;
}

let data: Saved = { seen: [], alerts: [] };
let loaded = false;
let lastError: string | undefined;
let lastCheckAt: string | undefined;
let timer: NodeJS.Timeout | null = null;
let asleep = false;
/** Which query this org accepts; found on the first check after sign-in. */
let mode: "opportunityFeed" | "feedItem" | undefined;
let onChange: ((s: ProposalAlertsState) => void) | null = null;
let onReveal: ((id: string) => void) | null = null;
/** Keep shown notifications referenced so their click handlers survive garbage collection. */
const shown = new Set<Notification>();

const file = () => path.join(app.getPath("userData"), "proposal-alerts.json");
const enabled = () => getState().settings.salesforce.proposalAlerts !== false;

async function load(): Promise<void> {
  if (loaded) return;
  try {
    const parsed = JSON.parse(await fs.readFile(file(), "utf8")) as Partial<Saved>;
    data = {
      userId: parsed.userId,
      instanceUrl: parsed.instanceUrl,
      cursor: parsed.cursor,
      seen: Array.isArray(parsed.seen) ? parsed.seen.filter((s) => typeof s === "string") : [],
      alerts: Array.isArray(parsed.alerts) ? parsed.alerts.filter((a) => a && typeof a.id === "string" && typeof a.lastViewedAt === "string") : [],
    };
  } catch {
    /* first run */
  }
  loaded = true;
}

async function save(): Promise<void> {
  const tmp = `${file()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data));
  await fs.rename(tmp, file());
}

export function getProposalAlertsState(): ProposalAlertsState {
  const { contacts } = getState();
  const instance = data.instanceUrl ?? salesforceInstanceUrl();
  return {
    alerts: data.alerts
      .filter((a) => !a.dismissedAt)
      .map((a) => ({
        ...a,
        contactId: matchContact(contacts, { opportunityId: a.id, accountId: a.accountId, client: a.client })?.id,
        dealUrl: salesforceRecordUrl(instance, a.id),
      })),
    enabled: enabled(),
    signedIn: isSalesforceSignedIn(),
    lastCheckAt,
    error: lastError,
  };
}

function emit(): ProposalAlertsState {
  const s = getProposalAlertsState();
  onChange?.(s);
  return s;
}

const isId = (v: string) => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(v);

/** Your deals' Chatter posts since `since`, oldest first. */
async function readPosts(userId: string, since: number): Promise<FeedRow[]> {
  const after = soqlDateTime(since);
  if (mode !== "feedItem") {
    try {
      const rows = await soql<FeedRow>(
        `SELECT Id, ParentId, Parent.Name, Parent.AccountId, Body, IsRichText, CreatedDate FROM OpportunityFeed WHERE Parent.OwnerId = '${userId}' AND Type IN ${POST_TYPES} AND CreatedDate > ${after} ORDER BY CreatedDate ASC LIMIT ${PAGE}`,
      );
      mode = "opportunityFeed";
      return rows;
    } catch (err) {
      // A network failure says nothing about the query; only fall back when Salesforce refused it.
      if (mode === "opportunityFeed" || !(err instanceof Error) || err instanceof TypeError || err.name === "TimeoutError" || err.name === "AbortError") throw err;
      console.warn("OpportunityFeed query refused, reading FeedItem instead", err);
    }
  }
  // Some orgs only allow FeedItem with an explicit list of records: your open (or recently closed) deals.
  const deals = await soql<{ Id: string; Name?: string; AccountId?: string }>(
    `SELECT Id, Name, AccountId FROM Opportunity WHERE OwnerId = '${userId}' AND (IsClosed = false OR LastModifiedDate = LAST_N_DAYS:30) ORDER BY LastModifiedDate DESC LIMIT 1000`,
  );
  mode = "feedItem";
  const byId = new Map(deals.map((d) => [d.Id, d]));
  const rows: FeedRow[] = [];
  for (let i = 0; i < deals.length; i += 200) {
    const ids = deals.slice(i, i + 200).map((d) => `'${d.Id}'`).join(",");
    const page = await soql<FeedRow>(
      `SELECT Id, ParentId, Body, IsRichText, CreatedDate FROM FeedItem WHERE ParentId IN (${ids}) AND Type IN ${POST_TYPES} AND CreatedDate > ${after} ORDER BY CreatedDate ASC LIMIT ${PAGE}`,
    );
    rows.push(...page.map((r) => ({ ...r, Parent: { Name: byId.get(r.ParentId)?.Name, AccountId: byId.get(r.ParentId)?.AccountId } })));
  }
  return rows.sort((a, b) => a.CreatedDate.localeCompare(b.CreatedDate));
}

function popupsAllowed(now: Date): boolean {
  const sf = getState().settings.salesforce;
  if (sf.proposalMuted) return false;
  return !sf.proposalWorkHoursOnly || inWorkHours(now);
}

function notifyViews(records: ProposalAlertRecord[]): void {
  if (!records.length || !Notification.isSupported()) return;
  const { contacts } = getState();
  const who = (a: ProposalAlertRecord) => alertWho(a, matchContact(contacts, { opportunityId: a.id, accountId: a.accountId, client: a.client }));
  const [first] = records;
  const n =
    records.length === 1
      ? new Notification({ title: `${who(first)} just opened ${viewLabel(first.viewType)}`, body: [first.business || first.opportunityName, "Click to call or open the deal."].filter(Boolean).join("\n") })
      : new Notification({ title: `${records.length} clients just opened their offers`, body: `${records.map(who).join(", ")}\nClick to see them.` });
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
      data = { userId, instanceUrl, seen: [], alerts: [] };
    }
    data.instanceUrl = instanceUrl ?? data.instanceUrl;
    const since = data.cursor ? Date.parse(data.cursor) - OVERLAP_MS : now - FIRST_LOOKBACK_MS;
    const rows = await readPosts(userId, since);
    const seen = new Set(data.seen);
    const popped: ProposalAlertRecord[] = [];
    for (const row of rows) {
      if (!data.cursor || row.CreatedDate > data.cursor) data.cursor = row.CreatedDate;
      if (seen.has(row.Id)) continue;
      seen.add(row.Id);
      data.seen.push(row.Id);
      const view = parseProposalView(row.Body ?? "", row.IsRichText);
      if (!view) continue;
      const createdAt = new Date(row.CreatedDate).toISOString();
      const r = recordView(data.alerts, { ...view, opportunityId: row.ParentId, opportunityName: row.Parent?.Name ?? "", accountId: row.Parent?.AccountId ?? undefined, createdAt }, now);
      data.alerts = r.alerts;
      if (r.pop) popped.push(r.alerts.find((a) => a.id === row.ParentId)!);
    }
    // No posts at all yet: start the next check from now rather than re-reading the first window forever.
    data.cursor ??= new Date(now - OVERLAP_MS).toISOString();
    data.seen = data.seen.slice(-KEEP_SEEN);
    data.alerts = pruneAlerts(data.alerts, now);
    lastError = undefined;
    lastCheckAt = new Date(now).toISOString();
    await save();
    // One pop-up per deal, newest first, in a single notification when several land together.
    const unique = [...new Map(popped.map((a) => [a.id, a])).values()].reverse();
    if (popupsAllowed(new Date(now))) notifyViews(unique);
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
  await save();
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
  if (loaded) void checkProposalViews();
}

/** Settings or contacts changed: redraw the alerts (who to call can change). */
export function proposalSettingsChanged(): void {
  if (loaded) emit();
}
