/**
 * Lenders tab: every file you have out with a lender, read from Salesforce every few minutes (three
 * queries, however many deals you have). Ages are worked out when the panel is drawn, and again at
 * midnight, so a file turns amber on the right day even if the widget stays open overnight.
 *
 * Reads only. "Nudge" opens a follow-up email in your mail app for you to review and send; the widget
 * never sends email itself.
 */
import { app, powerMonitor, shell } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { singleFlight } from "@shared/autoSync";
import type { DealOffer } from "@shared/dealStatus";
import { buildMailtoUri } from "@shared/dialer";
import { buildFiles, daysWaiting, isStale, localDay, matchRep, nudgeDraft, type BoardOpportunity, type BoardSubmission, type DayMode } from "@shared/lenderBoard";
import { matchContact } from "@shared/proposalViews";
import { salesforceRecordUrl } from "@shared/salesforceLinks";
import type { LenderBoardFile, LendersState } from "@shared/types";
import { getState } from "./store";
import { isSalesforceSignedIn, readLenderBoard, salesforceInstanceUrl, salesforceStatusReady, salesforceUserId } from "./salesforce";

const REFRESH_MS = 5 * 60_000;
/** After Salesforce says the API limit is used up, wait this long before asking again. */
const LIMIT_BACKOFF_MS = 30 * 60_000;
/** Opening the tab refreshes only when the list is older than this. */
const STALE_LIST_MS = 60_000;

interface Saved {
  userId?: string;
  instanceUrl?: string;
  opps: BoardOpportunity[];
  subs: BoardSubmission[];
  offers: DealOffer[];
  offersAvailable: boolean;
  availability: LendersState["availability"];
  reason?: string;
  lastFetchAt?: string;
  /** Lender (funder id) -> the contact you chose as its rep. */
  reps: Record<string, string>;
  /** Submission id -> the day you last opened a follow-up email for it. */
  drafts: Record<string, string>;
  /** Approved and items files as they were when you last opened the tab (submission id -> status). */
  seen: Record<string, string>;
  /** False until the first board read: what's already there then isn't "new". */
  seenReady: boolean;
}

const empty = (): Saved => ({ opps: [], subs: [], offers: [], offersAvailable: true, availability: "unknown", reps: {}, drafts: {}, seen: {}, seenReady: false });
/** What counts as news on the board: an approval, or the lender asking you for items. */
const newsworthy = (kind: string) => kind === "approved" || kind === "broker";
let data: Saved = empty();
let loaded = false;
let fetching = false;
let lastError: string | undefined;
let backoffUntil = 0;
/**
 * The saved board is shown only once it's known to belong to whoever is signed in now, so the next
 * person to sign in on this PC never sees the last person's files, even for a moment.
 */
let ownerConfirmed = false;
/** Bumped on every sign-in or sign-out: a read started before it is thrown away. */
let generation = 0;
let timer: NodeJS.Timeout | null = null;
let midnight: NodeJS.Timeout | null = null;
let onChange: ((s: LendersState) => void) | null = null;

const file = () => path.join(app.getPath("userData"), "lenders.json");
const settings = () => getState().settings.salesforce;
const enabled = () => settings().lenderBoard !== false;
const staleDays = () => settings().lenderStaleDays ?? 2;
const dayMode = (): DayMode => settings().lenderDayMode ?? "business";
const today = () => localDay(new Date().toISOString())!;

async function load(): Promise<void> {
  if (loaded) return;
  try {
    const parsed = JSON.parse(await fs.readFile(file(), "utf8")) as Partial<Saved>;
    const obj = <T>(v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, T>) : {});
    data = {
      ...empty(),
      userId: parsed.userId,
      instanceUrl: parsed.instanceUrl,
      opps: Array.isArray(parsed.opps) ? parsed.opps : [],
      subs: Array.isArray(parsed.subs) ? parsed.subs : [],
      offers: Array.isArray(parsed.offers) ? parsed.offers : [],
      offersAvailable: parsed.offersAvailable !== false,
      availability: parsed.availability === "ok" || parsed.availability === "unavailable" ? parsed.availability : "unknown",
      reason: parsed.reason,
      lastFetchAt: parsed.lastFetchAt,
      reps: obj<string>(parsed.reps),
      drafts: obj<string>(parsed.drafts),
      seen: obj<string>(parsed.seen),
      seenReady: parsed.seenReady === true,
    };
  } catch {
    /* first run */
  }
  loaded = true;
}

let saving: Promise<void> = Promise.resolve();
/** One write at a time, through a temp file. */
function save(): Promise<void> {
  const run = saving
    .catch(() => undefined)
    .then(async () => {
      const tmp = `${file()}.${process.pid}.tmp`;
      try {
        await fs.writeFile(tmp, JSON.stringify(data));
        await fs.rename(tmp, file());
      } finally {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
      }
    })
    .catch((err: unknown) => console.warn("lenders: couldn't save", err));
  saving = run;
  return run;
}

export function getLendersState(): LendersState {
  const signedIn = isSalesforceSignedIn();
  const on = enabled();
  const day = today();
  const mode = dayMode();
  const n = staleDays();
  const { contacts } = getState();
  const instance = data.instanceUrl ?? salesforceInstanceUrl();
  // Until the saved board is known to be this person's, report it as not loaded at all.
  const shown = signedIn && on && ownerConfirmed;
  const files: LenderBoardFile[] =
    shown && data.availability === "ok"
      ? buildFiles(data.opps, data.subs, data.offers, day).map((f) => {
          const { rep, candidates } = matchRep(f, contacts, data.reps);
          const draftOpenedOn = data.drafts[f.submissionId];
          const opp = data.opps.find((o) => o.id === f.opportunityId);
          const client = newsworthy(f.kind) ? matchContact(contacts, { opportunityId: f.opportunityId, accountId: opp?.accountId }) : undefined;
          // Waiting on you for items ages too (no Nudge: it's yours to send).
          const yoursTooLong = f.kind === "broker" && Boolean(f.since) && daysWaiting(f.since!, day, mode) > n;
          return {
            ...f,
            days: f.since ? daysWaiting(f.since, day, mode) : undefined,
            stale: isStale(f, day, n, mode, draftOpenedOn) || yoursTooLong,
            clientContactId: client?.id,
            isNew: data.seenReady && newsworthy(f.kind) && data.seen[f.submissionId] !== (f.status ?? ""),
            url: salesforceRecordUrl(instance, f.submissionId),
            rep: rep?.email ? { contactId: rep.id, name: rep.name, email: rep.email, picked: Boolean(f.funderId && data.reps[f.funderId] === rep.id) } : undefined,
            choices: candidates.filter((c) => c.email).map((c) => ({ contactId: c.id, name: c.name, company: c.company, email: c.email! })),
            draftOpenedOn,
          };
        })
      : [];
  return {
    files,
    staleCount: files.filter((f) => f.stale).length,
    newCount: files.filter((f) => f.isNew).length,
    enabled: on,
    signedIn,
    availability: shown ? data.availability : "unknown",
    reason: shown ? data.reason : undefined,
    offersAvailable: shown ? data.offersAvailable : true,
    fetching,
    lastFetchAt: shown ? data.lastFetchAt : undefined,
    error: lastError,
    staleDays: n,
    dayMode: mode,
  };
}

function emit(): LendersState {
  const s = getLendersState();
  onChange?.(s);
  return s;
}

/** Whose board this is. A different person (or org) than the saved board's starts from nothing. */
async function confirmOwner(): Promise<string> {
  const userId = await salesforceUserId();
  const instanceUrl = salesforceInstanceUrl();
  if (data.userId !== userId || (instanceUrl && data.instanceUrl && data.instanceUrl !== instanceUrl)) {
    data = { ...empty(), userId, instanceUrl };
    lastError = undefined;
  }
  data.instanceUrl = instanceUrl ?? data.instanceUrl;
  ownerConfirmed = true;
  return userId;
}

async function performRefresh(): Promise<LendersState> {
  await load();
  if (!enabled() || !isSalesforceSignedIn()) return emit();
  const started = generation;
  let userId: string;
  try {
    userId = await confirmOwner();
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    return emit();
  }
  if (Date.now() < backoffUntil) return emit();
  fetching = true;
  emit();
  try {
    const r = await readLenderBoard(userId);
    // Someone signed in or out while this was reading: don't keep it (the wrapper reads again).
    if (started !== generation) return getLendersState();
    if (r.kind === "ok") {
      Object.assign(data, { opps: r.opps, subs: r.subs, offers: r.offers, offersAvailable: r.offersAvailable, availability: "ok" as const, reason: undefined, lastFetchAt: new Date().toISOString() });
      // Forget follow-ups for files that are gone.
      const open = new Set(r.subs.map((x) => x.id));
      for (const id of Object.keys(data.drafts)) if (!open.has(id)) delete data.drafts[id];
      for (const id of Object.keys(data.seen)) if (!open.has(id)) delete data.seen[id];
      // The first board after connecting is the starting point: nothing on it is "new".
      if (!data.seenReady) {
        markSeen();
        data.seenReady = true;
      }
      lastError = undefined;
    } else if (r.kind === "unavailable") {
      Object.assign(data, { opps: [], subs: [], offers: [], availability: "unavailable" as const, reason: r.reason, lastFetchAt: new Date().toISOString() });
      lastError = undefined;
    } else {
      // Keep the last good list on screen; say the refresh failed.
      lastError = r.rateLimited ? "Salesforce's API limit is used up for now; the list will refresh later." : r.message;
      if (r.rateLimited) backoffUntil = Date.now() + LIMIT_BACKOFF_MS;
    }
    await save();
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
  } finally {
    fetching = false;
  }
  return emit();
}

/** One refresh at a time. A sign-in or sign-out at any point during one reads again for whoever is there now. */
export const refreshLenders: () => Promise<LendersState> = singleFlight(async () => {
  const started = generation;
  const s = await performRefresh();
  if (started !== generation) setTimeout(() => void refreshLenders(), 0);
  return s;
});

/** Remember the approved and items files as they are now: they're no longer "new". */
function markSeen(): void {
  if (data.availability !== "ok") return;
  for (const f of buildFiles(data.opps, data.subs, data.offers, today())) if (newsworthy(f.kind)) data.seen[f.submissionId] = f.status ?? "";
}

/**
 * The tab was opened: what's new on it now has been seen (the rows keep their "New" mark until the tab
 * is opened again). Refreshes if the list is more than a minute old.
 */
export async function lendersOpened(): Promise<LendersState> {
  await load();
  const age = data.lastFetchAt ? Date.now() - Date.parse(data.lastFetchAt) : Infinity;
  const shown = !ownerConfirmed || age > STALE_LIST_MS ? await refreshLenders() : getLendersState();
  if (ownerConfirmed && data.seenReady && shown.newCount) {
    markSeen();
    await save();
    emit(); // the tab badge clears; the open tab keeps its "New" marks from `shown`
  }
  return shown;
}

/**
 * Open a follow-up email to the lender about one file. The file and contact are looked up here, never
 * taken from the panel, so only a real file on your board and a real contact can be emailed. With no
 * contact, the draft opens with no recipient for you to fill in.
 */
export async function nudgeLender(submissionId: string, contactId: string | null, remember: boolean): Promise<{ ok: true; state: LendersState } | { ok: false; error: string }> {
  await load();
  const f = getLendersState().files.find((x) => x.submissionId === submissionId);
  if (!f) return { ok: false, error: "That file is no longer on your board." };
  if (f.kind !== "lender") return { ok: false, error: "The lender isn't the one holding this file." };
  const contact = contactId ? getState().contacts.find((c) => c.id === contactId) : undefined;
  if (contactId && !contact?.email?.trim()) return { ok: false, error: "That contact has no email address." };
  const started = generation;
  let uri: string;
  try {
    uri = buildMailtoUri(contact?.email ?? "", nudgeDraft(f, contact));
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Couldn't build the email." };
  }
  try {
    await shell.openExternal(uri);
  } catch (err) {
    return { ok: false, error: `Couldn't open your mail app: ${err instanceof Error ? err.message : String(err)}` };
  }
  // Signed out (or someone else signed in) while the mail app opened: don't write into their board.
  if (started === generation && ownerConfirmed) {
    data.drafts[submissionId] = today();
    if (remember && contact && f.funderId) data.reps[f.funderId] = contact.id;
    await save();
  }
  return { ok: true, state: emit() };
}

/** Choose (or clear) the rep for a lender without opening an email. */
export async function setLenderRep(funderId: string, contactId: string | null): Promise<LendersState> {
  await load();
  if (!ownerConfirmed) return getLendersState();
  if (contactId) data.reps[funderId] = contactId;
  else delete data.reps[funderId];
  await save();
  return emit();
}

function scheduleMidnight(): void {
  if (midnight) clearTimeout(midnight);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
  midnight = setTimeout(() => {
    emit(); // a new day: files age a day
    scheduleMidnight();
  }, next.getTime() - now.getTime());
}

export async function initLenders(cb: (s: LendersState) => void): Promise<void> {
  onChange = cb;
  await load();
  // The signed-in user comes from the saved sign-in, without a request: show the saved board at once if
  // it's theirs. Wait for the sign-in status first, which loads alongside.
  await salesforceStatusReady().catch(() => undefined);
  if (isSalesforceSignedIn()) await confirmOwner().catch(() => undefined);
  emit();
  if (timer) clearInterval(timer);
  timer = setInterval(() => void refreshLenders(), REFRESH_MS);
  setTimeout(() => void refreshLenders(), 25_000); // after the To-do tab's first read
  scheduleMidnight();
  powerMonitor.on("resume", () => {
    scheduleMidnight();
    setTimeout(() => void refreshLenders(), 10_000);
  });
}

/** Salesforce sign-in changed: refresh now, or show the signed-out state. */
export function salesforceChangedForLenders(): void {
  generation++;
  ownerConfirmed = false;
  backoffUntil = 0;
  if (!loaded) return;
  if (!isSalesforceSignedIn()) {
    // Signed out: nothing of this person's board stays on this PC for the next one.
    data = empty();
    lastError = undefined;
    void save();
    emit();
    return;
  }
  emit(); // hide the saved board until its owner is confirmed
  void refreshLenders();
}

/** Contacts or settings changed: rematch reps and redraw (no Salesforce request). */
export function contactsChangedForLenders(): void {
  if (loaded) emit();
}
