/**
 * "Proposal opened" alerts. The QCF Offer Tool posts a Chatter note on the deal (Opportunity) every
 * time a client opens a proposal link (supabase/functions/log-proposal-view → salesforce-push-status):
 *
 *   👀 Proposal link opened (interaction unconfirmed) — {business} ({client})
 *   Time: … PT
 *   Network location (approximate): …
 *   IP: …
 *   Device: …
 *   [Referrer: …]
 *   View type: proposal | line_of_credit | funding_menu | document_request
 *
 * Only the header line and the "View type" / "Device" lines are read, so a reworded middle line does
 * not stop alerts. Posts before 2026-09-15 said "Proposal viewed" and are accepted too.
 */
import type { Contact } from "./types";

export type ViewType = "proposal" | "line_of_credit" | "funding_menu" | "document_request";

export interface ProposalView {
  business: string;
  client: string;
  viewType: ViewType;
  device?: string;
}

/** 👀 (optionally with the emoji variation selector), then the header wording, then a dash. */
const HEADER = /^\u{1F440}\uFE0F?[\s\u00A0]*(?:Proposal link opened(?:\s*\(interaction unconfirmed\))?|Proposal viewed)\s*[\u2014\u2013-]\s*(.*)$/u;
const VIEW_TYPE = /^View type:\s*(\w+)\s*$/m;
const DEVICE = /^Device:\s*(.+?)\s*$/m;

/** Rich-text Chatter bodies arrive as HTML; plain ones as text. */
export function plainText(body: string, isRichText?: boolean): string {
  if (!isRichText) return body.replace(/\r\n?/g, "\n");
  return body
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, "\u00A0")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\r\n?/g, "\n");
}

/** "Biz Co (Dana (Owner))" -> ["Biz Co", "Dana (Owner)"]: the last balanced parenthesised group is the client. */
function splitClient(rest: string): { business: string; client: string } {
  const text = rest.trim();
  if (!text.endsWith(")")) return { business: text, client: "" };
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === ")") depth++;
    else if (text[i] === "(") {
      depth--;
      if (depth === 0) return { business: text.slice(0, i).trim(), client: text.slice(i + 1, -1).trim() };
    }
  }
  return { business: text, client: "" };
}

/** The view a post describes, or null when the post is anything else the Offer Tool (or a person) wrote. */
export function parseProposalView(body: string, isRichText?: boolean): ProposalView | null {
  const text = plainText(body, isRichText).trimStart();
  const firstLine = text.split("\n", 1)[0];
  const m = HEADER.exec(firstLine);
  if (!m) return null;
  const { business, client } = splitClient(m[1]);
  const type = VIEW_TYPE.exec(text)?.[1];
  const viewType: ViewType = type === "line_of_credit" || type === "funding_menu" || type === "document_request" ? type : "proposal";
  const device = DEVICE.exec(text)?.[1].replace(/\s+/g, " ").trim();
  return { business, client, viewType, device: device && device !== "unknown" ? device : undefined };
}

/** Document-request pages aren't offers; everything else is worth a call. */
export const alertsFor = (v: ProposalView) => v.viewType !== "document_request";

export function viewLabel(t: ViewType): string {
  return t === "line_of_credit" ? "the line of credit offer" : t === "funding_menu" ? "the funding menu" : t === "document_request" ? "the document request" : "the proposal";
}

/** Lower-case, single-spaced: how names are compared. */
export const normalName = (s: string | undefined) => (s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Who to call: someone named like the client (on the deal, then at the company, then the one contact
 * anywhere with exactly that name), else a widget contact on that deal. Only when the post names
 * nobody, anyone at that company. Contacts with a phone win each tier.
 */
export function matchContact(contacts: Contact[], deal: { opportunityId: string; accountId?: string; client?: string }): Contact | undefined {
  const onDeal = contacts.filter((c) => c.sf?.topDeal?.id === deal.opportunityId);
  const atAccount = deal.accountId ? contacts.filter((c) => !onDeal.includes(c) && c.sf?.kind === "contact" && c.sf.accountId === deal.accountId) : [];
  const name = normalName(deal.client);
  const full = (c: Contact) => normalName(c.name);
  const first = (s: string) => s.split(" ")[0];
  const hasPhone = (c: Contact) => Boolean(c.phone || c.mobilePhone);
  const pick = (list: Contact[]) => list.find(hasPhone) ?? list[0];
  const sameNameAnywhere = name ? contacts.filter((c) => full(c) === name) : [];
  const tiers = name
    ? [
        onDeal.filter((c) => full(c) === name),
        atAccount.filter((c) => full(c) === name),
        sameNameAnywhere.length === 1 ? sameNameAnywhere : [],
        onDeal.filter((c) => first(full(c)) === first(name)),
        atAccount.filter((c) => first(full(c)) === first(name)),
        onDeal,
      ]
    : [onDeal, atAccount];
  for (const tier of tiers) if (tier.length) return pick(tier);
  return undefined;
}

export interface ProposalAlertRecord {
  /** The deal (Opportunity) id: one alert per deal, however many times it's opened. */
  id: string;
  opportunityName: string;
  accountId?: string;
  business: string;
  client: string;
  viewType: ViewType;
  device?: string;
  firstViewedAt: string;
  lastViewedAt: string;
  views: number;
  /** When the last pop-up for this deal was shown. */
  notifiedAt?: string;
  /** Closed with X; a later view brings the alert back. */
  dismissedAt?: string;
}

export const POP_WITHIN_MS = 10 * 60_000; // only views this recent pop up (no floods after sleep or restart)
export const RENOTIFY_AFTER_MS = 60 * 60_000; // one pop-up per deal per hour
export const KEEP_ALERT_MS = 24 * 3_600_000;
/** An alert you haven't closed waits this long, so a Friday-evening open is still there on Monday (and Tuesday). */
export const KEEP_UNSEEN_ALERT_MS = 4 * 24 * 3_600_000;

/**
 * The pop-up rule every alert follows (proposal views, email opens): the event at `at` is recent, the
 * same alert hasn't popped up within the hour, and pop-ups are allowed right now.
 */
export function shouldPop(at: string, notifiedAt: string | undefined, now: number, canPop = true): boolean {
  const recent = now - Date.parse(at) <= POP_WITHIN_MS;
  const quietFor = notifiedAt ? now - Date.parse(notifiedAt) : Infinity;
  return canPop && recent && quietFor >= RENOTIFY_AFTER_MS;
}

/** What every alert list keeps per item: dismissing and pruning only look at these. */
interface AlertTimes {
  id: string;
  lastViewedAt: string;
  notifiedAt?: string;
  dismissedAt?: string;
}

/**
 * Fold one view into the alert list. Returns whether it should pop up now. `canPop` is false while
 * pop-ups are off (do not disturb, after hours): the view is listed and the hourly pop-up isn't used up.
 */
export function recordView(
  alerts: ProposalAlertRecord[],
  view: { opportunityId: string; opportunityName: string; accountId?: string; createdAt: string } & ProposalView,
  now: number,
  canPop = true,
): { alerts: ProposalAlertRecord[]; pop: boolean } {
  let existing = alerts.find((a) => a.id === view.opportunityId);
  if (existing?.dismissedAt) {
    // A view from before you closed the alert stays closed; a new one starts a fresh alert.
    if (view.createdAt <= existing.dismissedAt) return { alerts, pop: false };
    existing = { ...existing, dismissedAt: undefined, views: 0, firstViewedAt: view.createdAt, lastViewedAt: view.createdAt };
  }
  const pop = alertsFor(view) && shouldPop(view.createdAt, existing?.notifiedAt, now, canPop);
  const base: ProposalAlertRecord = existing ?? {
    id: view.opportunityId,
    opportunityName: view.opportunityName,
    accountId: view.accountId,
    business: view.business,
    client: view.client,
    viewType: view.viewType,
    device: view.device,
    firstViewedAt: view.createdAt,
    lastViewedAt: view.createdAt,
    views: 0,
  };
  const newer = !existing || view.createdAt >= existing.lastViewedAt;
  const next: ProposalAlertRecord = {
    ...base,
    ...(newer ? { business: view.business || base.business, client: view.client || base.client, viewType: view.viewType, device: view.device ?? base.device, lastViewedAt: view.createdAt } : {}),
    opportunityName: view.opportunityName || base.opportunityName,
    accountId: view.accountId ?? base.accountId,
    firstViewedAt: view.createdAt < base.firstViewedAt ? view.createdAt : base.firstViewedAt,
    views: base.views + 1,
    notifiedAt: pop ? new Date(now).toISOString() : base.notifiedAt,
  };
  return { alerts: [next, ...alerts.filter((a) => a.id !== next.id)].sort((a, b) => b.lastViewedAt.localeCompare(a.lastViewedAt)), pop };
}

/** Close alerts with X (all of them when ids is empty). */
export function dismissAlerts<T extends AlertTimes>(alerts: T[], ids: string[], now: number): T[] {
  const at = new Date(now).toISOString();
  return alerts.map((a) => (!a.dismissedAt && (!ids.length || ids.includes(a.id)) ? { ...a, dismissedAt: at < a.lastViewedAt ? a.lastViewedAt : at } : a));
}

/**
 * Drop old alerts: one you closed goes a day after its last view; one you haven't closed waits
 * KEEP_UNSEEN_ALERT_MS, so nothing that came in after hours or over a weekend is lost before you see it.
 */
export function pruneAlerts<T extends AlertTimes>(alerts: T[], now: number): T[] {
  return alerts.filter((a) =>
    a.dismissedAt
      ? now - Date.parse(a.lastViewedAt) <= KEEP_ALERT_MS && now - Date.parse(a.notifiedAt ?? a.lastViewedAt) <= KEEP_ALERT_MS * 2
      : now - Date.parse(a.lastViewedAt) <= KEEP_UNSEEN_ALERT_MS,
  );
}

/** Salesforce SOQL datetime literal: UTC, unquoted, no milliseconds. */
export const soqlDateTime = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** Mon–Fri, 8am–6pm on this computer's clock. */
export function inWorkHours(d: Date): boolean {
  const day = d.getDay();
  const h = d.getHours();
  return day >= 1 && day <= 5 && h >= 8 && h < 18;
}

/** Do not disturb and "only during work hours" (Settings › Salesforce, also the tray): shared by every pop-up. */
export function popupsAllowed(prefs: { proposalMuted?: boolean; proposalWorkHoursOnly?: boolean }, now: Date): boolean {
  if (prefs.proposalMuted) return false;
  return !prefs.proposalWorkHoursOnly || inWorkHours(now);
}

/** Who opened it, as the post names them: the client's first name, else the business. Never a guess from your contacts. */
export function alertWho(a: Pick<ProposalAlertRecord, "client" | "business">): string {
  return a.client.trim().split(/\s+/)[0] || a.business.trim() || "Your client";
}
