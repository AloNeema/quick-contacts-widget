/**
 * To-do tab: Chatter posts and replies that @mention you, fetched from Salesforce every few
 * minutes. "Done" is kept on this computer (Chatter has no done state); optionally the post is
 * liked so the person who tagged you sees it was handled. Replies post as Chatter comments.
 */
import { app } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { extractMentionTodos, mergeTodos, type ChatterTodo, type ConnectComment, type ConnectFeedElement } from "@shared/chatterTodo";
import type { TodoItem, TodosState } from "@shared/types";
import { getState } from "./store";
import { isSalesforceSignedIn, salesforceInstanceUrl, sfRequest, soql } from "./salesforce";

const REFRESH_MS = 5 * 60 * 1000;
const PAGE = 50;
/** How far back each feed is read (pages of 50), so a busy feed doesn't push your tags off the first page. */
const FEED_PAGES = 4;
const FEED_DAYS = 30;
/** Threads whose replies are read in full in one check (feeds include only the newest few replies). */
const MAX_THREADS = 40;

interface Saved {
  items: ChatterTodo[];
  /** id -> when you checked it off. */
  done: Record<string, string>;
  /** id -> when you closed it with X (ignored, not done). */
  dismissed: Record<string, string>;
  /** Contact details of the people who tagged you, by Salesforce user id. */
  people: Record<string, { email?: string; phone?: string }>;
  lastFetchAt?: string;
}

let data: Saved = { items: [], done: {}, dismissed: {}, people: {} };
let loaded = false;
let fetching = false;
let lastError: string | undefined;
let timer: NodeJS.Timeout | null = null;
let myId: string | undefined;
let onChange: ((s: TodosState) => void) | null = null;

const file = () => path.join(app.getPath("userData"), "todos.json");

async function load(): Promise<void> {
  if (loaded) return;
  try {
    const parsed = JSON.parse(await fs.readFile(file(), "utf8")) as Partial<Saved>;
    data = { items: parsed.items ?? [], done: parsed.done ?? {}, dismissed: parsed.dismissed ?? {}, people: parsed.people ?? {}, lastFetchAt: parsed.lastFetchAt };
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

export function getTodosState(): TodosState {
  const items: TodoItem[] = data.items
    .filter((t) => !data.dismissed[t.id])
    .map((t) => ({ ...t, doneAt: data.done[t.id], authorEmail: data.people[t.authorId]?.email, authorPhone: data.people[t.authorId]?.phone }));
  return {
    items,
    openCount: items.filter((i) => !i.doneAt).length,
    dismissedCount: data.items.length - items.length,
    signedIn: isSalesforceSignedIn(),
    fetching,
    lastFetchAt: data.lastFetchAt,
    error: lastError,
  };
}

function emit(): TodosState {
  const s = getTodosState();
  onChange?.(s);
  return s;
}

type CommentPage = { items?: ConnectComment[] | null; total?: number };

/** Connect returns next pages as a full path; sfRequest wants the part after /services/data/<version>. */
const pagePath = (url: string) => url.replace(/^.*?\/services\/data\/v[\d.]+/, "");

/**
 * One feed, newest first, back FEED_DAYS or FEED_PAGES pages. `null` when this org or API version
 * doesn't offer the feed (or reading it failed), so the caller can say so instead of showing nothing.
 */
async function readFeed(feed: string, since: string): Promise<ConnectFeedElement[] | null> {
  const out: ConnectFeedElement[] = [];
  let next: string | null = `/chatter/feeds/${feed}/me/feed-elements?pageSize=${PAGE}`;
  try {
    for (let i = 0; i < FEED_PAGES && next; i++) {
      const page: { elements?: ConnectFeedElement[]; nextPageUrl?: string | null } = await sfRequest(next);
      const elements = page.elements ?? [];
      out.push(...elements);
      const oldest = elements.at(-1)?.createdDate ?? "";
      next = page.nextPageUrl && oldest >= since ? pagePath(page.nextPageUrl) : null;
    }
    return out;
  } catch (err) {
    console.warn(`Chatter ${feed} feed unavailable`, err instanceof Error ? err.message : err);
    return out.length ? out : null;
  }
}

/**
 * Feeds carry only a thread's newest few replies, so a tag in an older reply on a busy deal thread was
 * never seen. Read the full reply list of threads that have more replies than the feed showed.
 */
async function withAllReplies(elements: ConnectFeedElement[]): Promise<ConnectFeedElement[]> {
  const truncated = elements.filter((el) => {
    const page = el.capabilities?.comments?.page;
    return (page?.total ?? 0) > (page?.items?.length ?? 0);
  });
  const full = new Map<string, CommentPage>();
  for (const el of truncated.slice(0, MAX_THREADS)) {
    try {
      const page = await sfRequest<CommentPage>(
        `/chatter/feed-elements/${encodeURIComponent(el.id)}/capabilities/comments/items?pageSize=100`,
      );
      full.set(el.id, { items: page.items ?? [], total: page.total });
    } catch (err) {
      console.warn("Chatter replies unavailable for a thread", err instanceof Error ? err.message : err);
    }
  }
  return elements.map((el) => (full.has(el.id) ? { ...el, capabilities: { ...el.capabilities, comments: { page: full.get(el.id) } } } : el));
}

export async function refreshTodos(): Promise<TodosState> {
  await load();
  if (fetching) return getTodosState();
  if (!isSalesforceSignedIn()) return emit();
  fetching = true;
  emit();
  try {
    myId ??= (await sfRequest<{ id: string }>("/chatter/users/me")).id;
    // "To me" holds threads that mention you; the news feed also carries @mentions. Use both.
    const since = new Date(Date.now() - FEED_DAYS * 86_400_000).toISOString();
    const [to, news] = [await readFeed("to", since), await readFeed("news", since)];
    if (!to && !news) throw new Error("Couldn't read your Chatter feeds. Check that Chatter is on for your Salesforce user.");
    const byId = new Map([...(to ?? []), ...(news ?? [])].map((el) => [el.id, el]));
    const elements = await withAllReplies([...byId.values()]);
    const latest = extractMentionTodos(elements, myId, salesforceInstanceUrl() ?? "");
    data.items = mergeTodos(data.items, latest, Date.now());
    const known = new Set(data.items.map((t) => t.id));
    for (const id of Object.keys(data.done)) if (!known.has(id)) delete data.done[id];
    for (const id of Object.keys(data.dismissed)) if (!known.has(id)) delete data.dismissed[id];
    const missing = [...new Set(data.items.map((t) => t.authorId))].filter((id) => /^005[A-Za-z0-9]{12,15}$/.test(id) && !data.people[id]);
    if (missing.length) {
      const list = missing.map((id) => `'${id}'`).join(",");
      for (const u of await soql<{ Id: string; Email?: string; MobilePhone?: string; Phone?: string }>(`SELECT Id, Email, MobilePhone, Phone FROM User WHERE Id IN (${list})`)) {
        data.people[u.Id] = { email: u.Email ?? undefined, phone: u.MobilePhone || u.Phone || undefined };
      }
    }
    data.lastFetchAt = new Date().toISOString();
    lastError = undefined;
    await save();
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
  } finally {
    fetching = false;
  }
  return emit();
}

export type TodoAction = "done" | "undone" | "dismiss" | "restore";

/**
 * Check items off (or back on), close them with X (ignored, not done) or bring closed ones back.
 * "restore" with no ids brings back everything you closed. Only "done" can like the post, and
 * liking is best effort: it never blocks checking off.
 */
export async function updateTodos(ids: string[], action: TodoAction): Promise<{ state: TodosState; warning?: string }> {
  await load();
  const now = new Date().toISOString();
  const targets = action === "restore" && ids.length === 0 ? data.items.filter((t) => data.dismissed[t.id]) : data.items.filter((t) => ids.includes(t.id));
  if (!targets.length) return { state: getTodosState(), warning: "That item is no longer in your list." };
  for (const t of targets) {
    if (action === "done") data.done[t.id] = now;
    else if (action === "undone") delete data.done[t.id];
    else if (action === "dismiss") data.dismissed[t.id] = now;
    else delete data.dismissed[t.id];
  }
  await save();
  let failed = 0;
  let reason = "";
  if (action === "done" && getState().settings.salesforce.likeOnDone) {
    for (const item of targets) {
      try {
        if (item.kind === "post") await sfRequest(`/chatter/feed-elements/${encodeURIComponent(item.feedElementId)}/capabilities/chatter-likes/items`, { method: "POST" });
        else await sfRequest(`/chatter/comments/${encodeURIComponent(item.id)}/likes`, { method: "POST" });
      } catch (err) {
        failed++;
        reason ||= err instanceof Error ? err.message : String(err);
      }
    }
  }
  const warning = !failed
    ? undefined
    : targets.length === 1
      ? `Checked off, but the like didn't go through: ${reason}`
      : `Checked off, but ${failed} of ${targets.length} likes didn't go through: ${reason}`;
  return { state: emit(), warning };
}

/** Check one item off (or back on). */
export function setTodoDone(id: string, done: boolean): Promise<{ state: TodosState; warning?: string }> {
  return updateTodos([id], done ? "done" : "undone");
}

/** Post a reply on the thread where you were mentioned. */
export async function replyToTodo(id: string, text: string): Promise<void> {
  await load();
  const item = data.items.find((t) => t.id === id);
  if (!item) throw new Error("That item is no longer in your list.");
  await sfRequest(`/chatter/feed-elements/${encodeURIComponent(item.feedElementId)}/capabilities/comments/items`, {
    method: "POST",
    body: JSON.stringify({ body: { messageSegments: [{ type: "Text", text }] } }),
  });
}

export async function initTodos(cb: (s: TodosState) => void): Promise<void> {
  onChange = cb;
  await load();
  emit();
  if (timer) clearInterval(timer);
  timer = setInterval(() => void refreshTodos(), REFRESH_MS);
  setTimeout(() => void refreshTodos(), 10_000);
}

/** Salesforce sign-in changed: refresh now (signed in) or show the sign-in prompt (signed out). */
export function salesforceChangedForTodos(): void {
  myId = undefined;
  if (loaded) void refreshTodos();
}
