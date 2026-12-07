import { matchSalesforceLinks } from "@shared/salesforceLinks";
/**
 * Salesforce link: OAuth 2.0 authorization-code flow with PKCE against the
 * user's own Connected App (public client, fixed loopback callback), tokens
 * encrypted with safeStorage. Sync matches contacts by email to Salesforce
 * Contacts (then Leads) and snapshots the top open Opportunity on the Account;
 * the drawer fetches live deals on demand.
 */
import { app, safeStorage, shell } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import { SALESFORCE_REDIRECT_URI, SALESFORCE_SCOPES } from "@shared/defaults";
import { applySyncChanges } from "@shared/merge";
import { singleFlight } from "@shared/autoSync";
import { OFFER_FIELDS, SUBMISSION_FIELDS, byDeal, offerFromRow, submissionFromRow, summarizeDeal, type DealOffer, type DealSubmission } from "@shared/dealStatus";
import type { Contact, SalesforceDeal, SalesforceDeals, SalesforceStatus, SalesforceSyncSummary, SalesforceRecordLink } from "@shared/types";
import type { BoardOpportunity, BoardSubmission } from "@shared/lenderBoard";
import { getState, setContacts } from "./store";

const API = "v60.0";
const DEALS_TTL_MS = 5 * 60 * 1000;

interface Tokens { accessToken: string; refreshToken?: string; instanceUrl: string; username?: string; idUrl?: string }

let status: SalesforceStatus = { configured: false, signedIn: false };
let tokens: Tokens | null = null;
let notify: ((s: SalesforceStatus) => void) | null = null;
const dealsCache = new Map<string, SalesforceDeals>();
let userIdPromise: Promise<string> | null = null;

function tokenPath(): string {
  return path.join(app.getPath("userData"), "salesforce-tokens.bin");
}
async function loadTokens(): Promise<Tokens | null> {
  if (tokens) return tokens;
  try {
    const buf = await fs.readFile(tokenPath());
    tokens = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString("utf8")) as Tokens;
  } catch {
    tokens = null;
  }
  return tokens;
}
async function saveTokens(t: Tokens | null): Promise<void> {
  tokens = t;
  if (!t) {
    await fs.rm(tokenPath(), { force: true }).catch(() => undefined);
    return;
  }
  const json = JSON.stringify(t);
  await fs.writeFile(tokenPath(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : Buffer.from(json, "utf8"));
}
function set(patch: Partial<SalesforceStatus>): SalesforceStatus {
  status = { ...status, ...patch };
  notify?.(status);
  return status;
}

let statusReady: Promise<unknown> = Promise.resolve();
export function initSalesforce(onChange: (s: SalesforceStatus) => void): void {
  notify = onChange;
  statusReady = sfRefreshStatus();
}

/** Resolves once the saved sign-in has been read at startup. */
export function salesforceStatusReady(): Promise<unknown> {
  return statusReady;
}

export async function sfRefreshStatus(): Promise<SalesforceStatus> {
  const { consumerKey } = getState().settings.salesforce;
  const t = await loadTokens();
  return set({ configured: Boolean(consumerKey), signedIn: Boolean(t?.accessToken), instanceUrl: t?.instanceUrl, username: t?.username });
}

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** One-shot loopback listener for the OAuth redirect. */
function waitForCode(expectedState: string, timeoutMs = 5 * 60 * 1000): Promise<string> {
  const port = Number(new URL(SALESFORCE_REDIRECT_URI).port);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", SALESFORCE_REDIRECT_URI);
      if (url.pathname !== new URL(SALESFORCE_REDIRECT_URI).pathname) {
        res.writeHead(404).end();
        return;
      }
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      const error = url.searchParams.get("error_description") ?? url.searchParams.get("error");
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        `<html><body style="font-family:Segoe UI,sans-serif;padding:40px"><h2>${code && state === expectedState ? "Connected to Salesforce" : "Sign-in failed"}</h2><p>You can close this tab and return to QCF Contacts.</p></body></html>`,
      );
      clearTimeout(timer);
      server.close();
      if (code && state === expectedState) resolve(code);
      else reject(new Error(error ?? "Salesforce sign-in was cancelled"));
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("Timed out waiting for the browser sign-in"));
    }, timeoutMs);
    server.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not listen on ${SALESFORCE_REDIRECT_URI}: ${err.message}`));
    });
    server.listen(port, "127.0.0.1");
  });
}

async function tokenRequest(loginUrl: string, params: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${loginUrl.replace(/\/$/, "")}/services/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json()) as { access_token?: string; refresh_token?: string; instance_url?: string; id?: string; error_description?: string; error?: string };
  if (!res.ok || !body.access_token || !body.instance_url) {
    throw Object.assign(new Error(body.error_description ?? body.error ?? `Token request failed (${res.status})`), { oauthError: body.error });
  }
  return { accessToken: body.access_token, refreshToken: body.refresh_token, instanceUrl: body.instance_url, idUrl: body.id };
}

export async function sfSignIn(): Promise<SalesforceStatus> {
  const { consumerKey, loginUrl } = getState().settings.salesforce;
  if (!consumerKey) return set({ configured: false, signedIn: false, lastError: "Enter the Connected App consumer key first." });
  try {
    const verifier = b64url(randomBytes(48));
    const challenge = b64url(createHash("sha256").update(verifier).digest());
    const state = b64url(randomBytes(16));
    const authUrl = new URL(`${loginUrl.replace(/\/$/, "")}/services/oauth2/authorize`);
    authUrl.search = new URLSearchParams({
      response_type: "code",
      client_id: consumerKey,
      redirect_uri: SALESFORCE_REDIRECT_URI,
      scope: SALESFORCE_SCOPES,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      prompt: "login consent",
    }).toString();
    const codePromise = waitForCode(state);
    await shell.openExternal(authUrl.toString());
    const code = await codePromise;
    const t = await tokenRequest(loginUrl, { grant_type: "authorization_code", code, client_id: consumerKey, redirect_uri: SALESFORCE_REDIRECT_URI, code_verifier: verifier });
    // Username from the identity URL, best effort.
    try {
      if (t.idUrl) {
        const id = await fetch(t.idUrl, { headers: { Authorization: `Bearer ${t.accessToken}` } });
        if (id.ok) t.username = ((await id.json()) as { username?: string }).username;
      }
    } catch {
      /* optional */
    }
    await saveTokens(t);
    // A new sign-in may be another org or user: find the user again, check its fields again and drop deals read as the last one.
    userIdPromise = null;
    orgShapePromise = null;
    dealsCache.clear();
    return set({ configured: true, signedIn: true, instanceUrl: t.instanceUrl, username: t.username, lastError: undefined });
  } catch (err) {
    return set({ lastError: err instanceof Error ? err.message : String(err) });
  }
}

export async function sfSignOut(): Promise<SalesforceStatus> {
  const t = await loadTokens();
  if (t) {
    const { loginUrl } = getState().settings.salesforce;
    await fetch(`${loginUrl.replace(/\/$/, "")}/services/oauth2/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: t.refreshToken ?? t.accessToken }).toString(),
    }).catch(() => undefined);
  }
  await saveTokens(null);
  userIdPromise = null;
  orgShapePromise = null; // a different org may sign in next
  dealsCache.clear();
  return sfRefreshStatus();
}

let refreshing: Promise<Tokens | null> | null = null;
/** One refresh at a time: the proposal check, lenders board and sync often hit an expired token together. */
function refreshAccessToken(): Promise<Tokens | null> {
  refreshing ??= doRefresh().finally(() => (refreshing = null));
  return refreshing;
}

async function doRefresh(): Promise<Tokens | null> {
  const t = await loadTokens();
  const { consumerKey, loginUrl } = getState().settings.salesforce;
  if (!t?.refreshToken || !consumerKey) return null;
  try {
    const nt = await tokenRequest(loginUrl, { grant_type: "refresh_token", refresh_token: t.refreshToken, client_id: consumerKey });
    const merged = { ...t, ...nt, refreshToken: nt.refreshToken ?? t.refreshToken };
    await saveTokens(merged);
    if (status.lastError) set({ lastError: undefined });
    return merged;
  } catch (err) {
    console.warn("salesforce refresh failed", err instanceof Error ? err.message : err);
    if ((err as { oauthError?: string }).oauthError === "invalid_grant") {
      // The sign-in itself is gone (revoked, expired, password changed): forget it so it can't flip back to "signed in".
      await saveTokens(null);
      userIdPromise = null;
      set({ signedIn: false, lastError: "Salesforce session expired, please sign in again." });
    } else {
      // Network trouble or a Salesforce outage: still signed in; the next call tries again.
      set({ lastError: "Couldn't reach Salesforce just now. Trying again shortly." });
    }
    return null;
  }
}

/** Any REST call under /services/data/<version>, with one automatic token refresh on 401. */
export async function sfRequest<T>(pathAndQuery: string, init: RequestInit = {}, retried = false): Promise<T> {
  const t = await loadTokens();
  if (!t) throw new Error("Not signed in to Salesforce");
  const res = await fetch(`${t.instanceUrl}/services/data/${API}${pathAndQuery}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${t.accessToken}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
  if (res.status === 401 && !retried) {
    const nt = await refreshAccessToken();
    if (nt) return sfRequest<T>(pathAndQuery, init, true);
  }
  if (!res.ok) {
    type Err = { message?: string; errorCode?: string };
    const body = (await res.json().catch(() => [])) as Err[] | Err;
    const first = Array.isArray(body) ? body[0] : body;
    throw Object.assign(new Error(first?.message ?? `Salesforce ${res.status}`), { status: res.status, errorCode: first?.errorCode });
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Your Salesforce user Id: the end of the sign-in identity URL, else Chatter's "me". */
export function salesforceUserId(): Promise<string> {
  userIdPromise ??= (async () => {
    const fromIdentity = (await loadTokens())?.idUrl?.split("/").pop();
    if (fromIdentity && /^005[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/.test(fromIdentity)) return fromIdentity;
    return (await sfRequest<{ id: string }>("/chatter/users/me")).id;
  })().catch((err: unknown) => {
    userIdPromise = null;
    throw err;
  });
  return userIdPromise;
}

export function salesforceInstanceUrl(): string | undefined {
  return tokens?.instanceUrl;
}

/** SOQL query with one automatic token refresh on 401. */
export async function soql<T>(query: string, retried = false): Promise<T[]> {
  const t = await loadTokens();
  if (!t) throw new Error("Not signed in to Salesforce");
  const res = await fetch(`${t.instanceUrl}/services/data/${API}/query?q=${encodeURIComponent(query)}`, { signal: AbortSignal.timeout(30_000), headers: { Authorization: `Bearer ${t.accessToken}` } });
  if (res.status === 401 && !retried) {
    const nt = await refreshAccessToken();
    if (nt) return soql<T>(query, true);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => [])) as { message?: string; errorCode?: string }[];
    // Status and Salesforce's error code ride along so callers can tell a refused query from a passing outage.
    throw Object.assign(new Error(body[0]?.message ?? `Salesforce ${res.status}`), { status: res.status, errorCode: body[0]?.errorCode });
  }
  const data = (await res.json()) as { records: T[]; done: boolean };
  return data.records;
}

/** Every row of a query, following Salesforce's next-page links (soql() returns only the first page). */
async function soqlAll<T>(query: string): Promise<T[]> {
  const out: T[] = [];
  let path: string | undefined = `/services/data/${API}/query?q=${encodeURIComponent(query)}`;
  for (let page = 0; path; page++) {
    if (page >= 50) throw new Error("Salesforce returned more pages than expected");
    const t = await loadTokens();
    if (!t) throw new Error("Not signed in to Salesforce");
    const get = (token: string) => fetch(`${t.instanceUrl}${path}`, { signal: AbortSignal.timeout(30_000), headers: { Authorization: `Bearer ${token}` } });
    let res = await get(t.accessToken);
    if (res.status === 401) {
      const nt = await refreshAccessToken();
      if (nt) res = await get(nt.accessToken);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => [])) as { message?: string; errorCode?: string }[];
      throw Object.assign(new Error(body[0]?.message ?? `Salesforce ${res.status}`), { status: res.status, errorCode: body[0]?.errorCode });
    }
    const data = (await res.json()) as { records: T[]; done: boolean; nextRecordsUrl?: string };
    out.push(...data.records);
    if (!data.done && !data.nextRecordsUrl) throw new Error("Salesforce returned a partial result without a next page");
    path = data.done ? undefined : data.nextRecordsUrl;
  }
  return out;
}

const soqlStr = (v: string) => `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

interface SfContact { Id: string; Email?: string; AccountId?: string; Account?: { Name?: string } | null }
interface SfLead { Id: string; Email?: string; Company?: string; Status?: string; IsConverted?: boolean }
interface SfOpp { Id: string; Name: string; StageName: string; Amount?: number | null; CloseDate?: string | null; AccountId?: string; Approval_Substage__c?: string | null }

function recordUrl(id: string): string {
  return `${tokens?.instanceUrl ?? ""}/${id}`;
}

/**
 * What this org has beyond standard Salesforce, checked once per sign-in: the Offer Tool's offer step
 * on deals and the MCA app's lender offers and submissions. Anything missing is simply not shown,
 * so a different org never breaks the sync.
 */
interface OrgShape { known: boolean; substage: boolean; offers: boolean; submissions: boolean; /** The check failed because the API limit is used up. */ limited?: boolean }
let orgShapePromise: Promise<OrgShape> | null = null;
function orgShape(): Promise<OrgShape> {
  orgShapePromise ??= (async () => {
    const shape: OrgShape = { known: false, substage: false, offers: false, submissions: false };
    try {
      const opp = await sfRequest<{ fields: { name: string }[] }>("/sobjects/Opportunity/describe");
      shape.substage = opp.fields.some((f) => f.name === "Approval_Substage__c");
      const all = await sfRequest<{ sobjects: { name: string; queryable: boolean }[] }>("/sobjects");
      const can = (n: string) => all.sobjects.some((o) => o.name === n && o.queryable);
      shape.offers = can("McaApp__Offer__c");
      shape.submissions = can("McaApp__Submission__c");
      shape.known = true;
    } catch (err) {
      console.warn("Salesforce org check failed; showing standard deal fields only", err);
      orgShapePromise = null; // try again next time
      shape.limited = isLimit(err);
    }
    return shape;
  })();
  return orgShapePromise;
}

/**
 * Open deals on an account, most recently worked first (not nearest close date: old deals nobody closed
 * would crowd out the live one). `substageKnown` is false when the offer step could not be read this time
 * (org check failed, or the field vanished or lost field access since the check): callers then keep
 * the value they already had rather than erase it.
 */
async function openDeals(accountId: string): Promise<{ opps: SfOpp[]; substageKnown: boolean }> {
  const shape = await orgShape();
  const select = (extra: string) =>
    soql<SfOpp>(`SELECT Id, Name, StageName, Amount, CloseDate${extra} FROM Opportunity WHERE AccountId = ${soqlStr(accountId)} AND IsClosed = false ORDER BY LastModifiedDate DESC LIMIT 5`);
  if (shape.substage) {
    try {
      return { opps: await select(", Approval_Substage__c"), substageKnown: true };
    } catch (err) {
      if (!/Approval_Substage__c/.test(err instanceof Error ? err.message : String(err))) throw err;
      orgShapePromise = null; // the field went away or became hidden: check the org again next time
    }
    return { opps: await select(""), substageKnown: false };
  }
  return { opps: await select(""), substageKnown: shape.known };
}

/** Deals per lender query: small enough that one deal's long history can't crowd out another's. */
const LENDER_CHUNK = 25;

interface LenderActivityResult {
  /** False when the offers or submissions could not be read: the data is unknown, not empty. */
  ok: boolean;
  offers: Map<string, DealOffer[]>;
  submissions: Map<string, DealSubmission[]>;
}

/** Lender offers and submissions on these deals, grouped by deal, read in full (every page). */
/** Errors that a retry won't fix: the object or one of its fields doesn't exist or is hidden from you. */
const GONE = /No such column|is not supported|Didn't understand relationship|INVALID_FIELD|INVALID_TYPE/i;

async function lenderActivity(dealIds: string[]): Promise<LenderActivityResult> {
  const out: LenderActivityResult = { ok: true, offers: new Map(), submissions: new Map() };
  const ids = [...new Set(dealIds)].filter((id) => /^006[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(id));
  if (!ids.length) return out;
  const shape = await orgShape();
  if (!shape.known) return { ...out, ok: false };
  const read = async <T>(from: string, fields: string, order: string, map: (r: Record<string, unknown>) => T, into: Map<string, T[]>) => {
    try {
      for (let i = 0; i < ids.length; i += LENDER_CHUNK) {
        const list = ids.slice(i, i + LENDER_CHUNK).map(soqlStr).join(",");
        const rows = await soqlAll<Record<string, unknown>>(`SELECT ${fields} FROM ${from} WHERE McaApp__Opportunity__c IN (${list}) ORDER BY ${order}`);
        for (const [deal, items] of byDeal(rows, map)) into.set(deal, [...(into.get(deal) ?? []), ...items]);
      }
      return true;
    } catch (err) {
      console.warn(`${from} unavailable`, err);
      orgShapePromise = null; // check the org again next time: access may have changed
      into.clear();
      // Gone for good: read as none, so the row stops showing numbers that can't be refreshed.
      return GONE.test(err instanceof Error ? err.message : String(err));
    }
  };
  const offersOk = !shape.offers || (await read("McaApp__Offer__c", OFFER_FIELDS, "CreatedDate DESC", offerFromRow, out.offers));
  const submissionsOk = !shape.submissions || (await read("McaApp__Submission__c", SUBMISSION_FIELDS, "McaApp__Date_Submitted__c DESC NULLS LAST", submissionFromRow, out.submissions));
  // Usable offers need both lists, so a failure in either keeps what the row already had.
  return offersOk && submissionsOk ? out : { ok: false, offers: new Map(), submissions: new Map() };
}

type TopDeal = NonNullable<Contact["sf"]>["topDeal"];
/**
 * The row snapshot for an account's most recently worked open deal. What couldn't be read this time
 * (offer step, lender activity) keeps the previous value for the same deal instead of vanishing.
 */
const topDealOf = (deals: { opps: SfOpp[]; substageKnown: boolean }, activity: LenderActivityResult, previous: TopDeal): TopDeal => {
  const o = deals.opps[0];
  if (!o) return undefined;
  const same = previous?.id === o.Id ? previous : undefined;
  const substage = deals.substageKnown ? (o.Approval_Substage__c ?? undefined) : same?.substage;
  const summary = activity.ok ? summarizeDeal(activity.offers.get(o.Id) ?? [], activity.submissions.get(o.Id) ?? []) : same?.summary;
  return { id: o.Id, name: o.Name, stage: o.StageName, amount: o.Amount ?? undefined, closeDate: o.CloseDate ?? undefined, substage, summary };
};

/** Link every contact with an email to a Salesforce Contact (or Lead) and snapshot its top open deal. */
export const sfSync = singleFlight(performSalesforceSync);

async function performSalesforceSync(): Promise<{ summary: SalesforceSyncSummary; status: SalesforceStatus }> {
  const summary: SalesforceSyncSummary = { linked: 0, unmatched: 0 };
  if (!(await loadTokens())) return { summary, status: set({ lastError: "Not signed in to Salesforce" }) };
  const snapshot = getState().contacts;
  const contacts = snapshot.map((c) => ({ ...c }));
  const emails = [...new Set(contacts.map((c) => c.email).filter((e): e is string => Boolean(e)))];
  if (emails.length === 0) return { summary, status };
  const now = new Date().toISOString();
  try {
    const byEmail = new Map<string, SfContact>();
    const leadByEmail = new Map<string, SfLead>();
    for (let i = 0; i < emails.length; i += 100) {
      const chunk = emails.slice(i, i + 100).map(soqlStr).join(",");
      for (const r of await soql<SfContact>(`SELECT Id, Email, AccountId, Account.Name FROM Contact WHERE Email IN (${chunk})`)) {
        if (r.Email && !byEmail.has(r.Email.toLowerCase())) byEmail.set(r.Email.toLowerCase(), r);
      }
      for (const r of await soql<SfLead>(`SELECT Id, Email, Company, Status FROM Lead WHERE IsConverted = false AND Email IN (${chunk})`)) {
        if (r.Email && !leadByEmail.has(r.Email.toLowerCase())) leadByEmail.set(r.Email.toLowerCase(), r);
      }
    }
    const dealsByAccount = new Map<string, Awaited<ReturnType<typeof openDeals>>>();
    for (const c of contacts) {
      const accountId = c.email ? byEmail.get(c.email)?.AccountId : undefined;
      if (accountId && !dealsByAccount.has(accountId)) dealsByAccount.set(accountId, await openDeals(accountId));
    }
    const activity = await lenderActivity([...dealsByAccount.values()].map((d) => d.opps[0]?.Id).filter((id): id is string => Boolean(id)));
    for (const c of contacts) {
      if (!c.email) {
        summary.unmatched++;
        continue;
      }
      const sfc = byEmail.get(c.email);
      if (sfc) {
        const deals = (sfc.AccountId && dealsByAccount.get(sfc.AccountId)) || { opps: [], substageKnown: true };
        c.sf = { kind: "contact", id: sfc.Id, accountId: sfc.AccountId, accountName: sfc.Account?.Name ?? undefined, syncedAt: now, topDeal: topDealOf(deals, activity, c.sf?.topDeal) };
        if (!c.company && sfc.Account?.Name) c.company = sfc.Account.Name;
        summary.linked++;
        continue;
      }
      const lead = leadByEmail.get(c.email);
      if (lead) {
        c.sf = { kind: "lead", id: lead.Id, accountName: lead.Company, syncedAt: now, topDeal: lead.Status ? { id: lead.Id, name: "Lead", stage: lead.Status } : undefined };
        summary.linked++;
        continue;
      }
      summary.unmatched++;
    }
    // Merge into the latest list: edits made while the sync ran are kept.
    await setContacts(applySyncChanges(getState().contacts, snapshot, contacts, ["sf", "company"]));
    dealsCache.clear();
    return { summary, status: set({ lastSyncAt: now, lastError: undefined }) };
  } catch (err) {
    return { summary, status: set({ lastError: err instanceof Error ? err.message : String(err) }) };
  }
}

export function isSalesforceSignedIn(): boolean {
  return status.signedIn;
}

/** Match inbox clients to actual Contact/Lead records, including those not saved in the widget. */
export async function salesforceClientLinks(emails: string[]): Promise<Record<string, SalesforceRecordLink>> {
  if (!emails.length || !(await loadTokens())) return {};
  const unique = [...new Set(emails.map((email) => email.trim().toLowerCase()))];
  const contacts: Array<{ Id: string; Email?: string }> = [];
  const leads: Array<{ Id: string; Email?: string }> = [];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100).map(soqlStr).join(",");
    contacts.push(...await soql<{ Id: string; Email?: string }>(`SELECT Id, Email FROM Contact WHERE Email IN (${chunk})`));
    leads.push(...await soql<{ Id: string; Email?: string }>(`SELECT Id, Email FROM Lead WHERE IsConverted = false AND Email IN (${chunk})`));
  }
  return matchSalesforceLinks(tokens?.instanceUrl, contacts, leads);
}

/** Live open deals for one linked contact (cached 5 min); also refreshes the row snapshot. */
export async function sfDeals(contactId: string): Promise<SalesforceDeals> {
  const cached = dealsCache.get(contactId);
  if (cached && Date.now() - new Date(cached.fetchedAt).getTime() < DEALS_TTL_MS) return cached;
  const contact = getState().contacts.find((c) => c.id === contactId);
  const base: SalesforceDeals = { contactId, fetchedAt: new Date().toISOString(), linked: Boolean(contact?.sf), deals: [] };
  if (!contact?.sf) return base;
  if (!(await loadTokens())) return { ...base, error: "Not signed in to Salesforce" };
  const result: SalesforceDeals = { ...base, recordUrl: recordUrl(contact.sf.id), accountName: contact.sf.accountName, accountUrl: contact.sf.accountId ? recordUrl(contact.sf.accountId) : undefined };
  let cacheable = true;
  try {
    if (contact.sf.kind === "contact" && contact.sf.accountId) {
      const deals = await openDeals(contact.sf.accountId);
      const opps = deals.opps;
      const activity = await lenderActivity(opps.map((o) => o.Id));
      if (!activity.ok) result.lenderError = "Couldn't load lender offers just now. Open the row again to retry.";
      // The offer step couldn't be read this time: show the one the row has rather than nothing, and retry next open.
      if (!deals.substageKnown) cacheable = false;
      const savedStep = (id: string) => (contact.sf?.topDeal?.id === id ? contact.sf.topDeal.substage : undefined);
      result.deals = opps.map<SalesforceDeal>((o) => ({
        id: o.Id,
        name: o.Name,
        stage: o.StageName,
        amount: o.Amount ?? undefined,
        closeDate: o.CloseDate ?? undefined,
        url: recordUrl(o.Id),
        substage: deals.substageKnown ? (o.Approval_Substage__c ?? undefined) : savedStep(o.Id),
        offers: activity.offers.get(o.Id),
        submissions: activity.submissions.get(o.Id),
      }));
      const top = topDealOf(deals, activity, contact.sf.topDeal);
      if (JSON.stringify(top) !== JSON.stringify(contact.sf.topDeal)) {
        await setContacts(getState().contacts.map((c) => (c.id === contactId && c.sf ? { ...c, sf: { ...c.sf, topDeal: top } } : c)));
      }
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }
  // A failed read is not cached, so opening the row again retries it.
  if (cacheable && !result.error && !result.lenderError) dealsCache.set(contactId, result);
  return result;
}

/** Salesforce's API limit for the org is used up (403 REQUEST_LIMIT_EXCEEDED). */
function isLimit(err: unknown): boolean {
  const e = err as { message?: string; errorCode?: string } | null;
  return e?.errorCode === "REQUEST_LIMIT_EXCEEDED" || /REQUEST_LIMIT_EXCEEDED|TotalRequests Limit/i.test(e?.message ?? "");
}

// --- Lender board: every open lender submission on your deals, in three queries however many deals you have ---

export type LenderBoardRead =
  | { kind: "ok"; opps: BoardOpportunity[]; subs: BoardSubmission[]; offers: DealOffer[]; offersAvailable: boolean }
  | { kind: "unavailable"; reason: string }
  | { kind: "error"; message: string; rateLimited: boolean };

/** More open lender files than this is more than a person's board; say so rather than show part of it. */
const BOARD_MAX = 5000;
const OFFER_CHUNK = 100;
/**
 * Only submissions touched recently: the board lists at most 90 days (lenderBoard OPEN_DAYS), and a
 * file submitted or changed in that window was modified in it too. Keeps years of leftover open files
 * from being re-read every 5 minutes.
 */
const BOARD_READ_DAYS = 100;

export async function readLenderBoard(userId: string): Promise<LenderBoardRead> {
  if (!/^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/.test(userId)) return { kind: "error", message: "Couldn't read your Salesforce user.", rateLimited: false };
  const shape = await orgShape();
  if (!shape.known) return shape.limited ? { kind: "error", message: "Salesforce's API limit is used up.", rateLimited: true } : { kind: "error", message: "Couldn't check your Salesforce setup just now.", rateLimited: false };
  if (!shape.submissions) return { kind: "unavailable", reason: "Your Salesforce doesn't have lender submissions (the MCA app), or you can't see them." };
  const mine = `OwnerId = ${soqlStr(userId)} AND IsClosed = false`;
  try {
    const oppQuery = (extra: string) => soqlAll<SfOpp & { Account?: { Name?: string } | null }>(`SELECT Id, Name, StageName, AccountId, Account.Name${extra} FROM Opportunity WHERE ${mine}`);
    let oppRows;
    try {
      oppRows = await oppQuery(shape.substage ? ", Approval_Substage__c" : "");
    } catch (err) {
      if (!shape.substage || !/Approval_Substage__c/.test(err instanceof Error ? err.message : String(err))) throw err;
      orgShapePromise = null;
      oppRows = await oppQuery("");
    }
    const opps: BoardOpportunity[] = oppRows.map((o) => ({ id: o.Id, name: o.Name, stage: o.StageName, substage: o.Approval_Substage__c ?? undefined, accountId: (o as { AccountId?: string | null }).AccountId ?? undefined, accountName: o.Account?.Name ?? undefined }));
    // A semi-join on the deal lookup: only fields the War Room already reads, whatever the relationship is called.
    const subRows = await soqlAll<Record<string, unknown>>(
      `SELECT ${SUBMISSION_FIELDS}, CreatedDate FROM McaApp__Submission__c WHERE McaApp__Opportunity__c IN (SELECT Id FROM Opportunity WHERE ${mine}) AND (McaApp__Status__c = null OR McaApp__Status__c NOT IN ('Declined', 'Funded', 'Closed')) AND LastModifiedDate = LAST_N_DAYS:${BOARD_READ_DAYS} ORDER BY McaApp__Date_Submitted__c ASC NULLS LAST, Id ASC`,
    );
    if (subRows.length > BOARD_MAX) return { kind: "error", message: `You have more than ${BOARD_MAX.toLocaleString()} open lender files; the board can't show them all.`, rateLimited: false };
    const subs: BoardSubmission[] = subRows.map((r) => ({ ...submissionFromRow(r), opportunityId: String(r.McaApp__Opportunity__c ?? ""), createdAt: typeof r.CreatedDate === "string" ? r.CreatedDate : undefined }));
    // Offers only matter on approved files (an offer on any other file is never shown as terms).
    const approvedIds = subs.filter((x) => x.status === "Approved" || x.status === "Contracts").map((x) => x.id).filter((id) => /^[A-Za-z0-9]{15,18}$/.test(id));
    const offers: DealOffer[] = [];
    let offersAvailable = shape.offers;
    if (shape.offers) {
      try {
        for (let i = 0; i < approvedIds.length; i += OFFER_CHUNK) {
          const list = approvedIds.slice(i, i + OFFER_CHUNK).map(soqlStr).join(",");
          offers.push(...(await soqlAll<Record<string, unknown>>(`SELECT ${OFFER_FIELDS} FROM McaApp__Offer__c WHERE McaApp__Submission__c IN (${list}) ORDER BY CreatedDate DESC`)).map(offerFromRow));
        }
      } catch (err) {
        // Offers you can't see (a hidden field) only cost the amounts: the files are still listed.
        if (!GONE.test(err instanceof Error ? err.message : String(err))) throw err;
        console.warn("lender offers unavailable for the board", err);
        // Only a missing object needs the org checked again; a hidden field stays hidden.
        if (/INVALID_TYPE|is not supported/i.test(err instanceof Error ? err.message : String(err)) || (err as { errorCode?: string })?.errorCode === "INVALID_TYPE") orgShapePromise = null;
        offers.length = 0;
        offersAvailable = false;
      }
    }
    return { kind: "ok", opps, subs, offers, offersAvailable };
  } catch (err) {
    const e = err as { message?: string; status?: number; errorCode?: string };
    const message = e?.message ?? String(err);
    orgShapePromise = null; // check the org again next time: access may have changed
    // An object or field you can't see won't come back on a retry: say the board isn't available, never "nothing waiting".
    if (GONE.test(message)) return { kind: "unavailable", reason: `Salesforce refused the lender files query: ${message}` };
    return { kind: "error", message, rateLimited: isLimit(err) };
  }
}
