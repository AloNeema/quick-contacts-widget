/**
 * After a call is placed from the widget, remember it so the panel can ask how it went, then save
 * the outcome (and an optional follow-up) to Salesforce as Tasks. Only the latest call is kept.
 *
 * A save that times out may still have landed in Salesforce, so before trying again we look for the
 * task we were creating and never post a second copy.
 */
import { buildCallTasks, type CallLogInput } from "@shared/callLog";
import type { PendingCall } from "@shared/types";
import { isSalesforceSignedIn, sfRequest, soql } from "./salesforce";
import { getState } from "./store";

let pending: PendingCall | null = null;
let onChange: ((p: PendingCall | null) => void) | null = null;
/** What already reached Salesforce for the pending call, so a retry never duplicates it. */
let saved: { callId?: string; followUpId?: string; uncertainSince?: string } = {};

export function initCallLog(cb: (p: PendingCall | null) => void): void {
  onChange = cb;
}

export function getPendingCall(): PendingCall | null {
  return pending;
}

function set(next: PendingCall | null): PendingCall | null {
  pending = next;
  saved = {};
  onChange?.(pending);
  return pending;
}

/** A call was started for this contact: ask about it, if call logging is on and Salesforce is connected. */
export function notePlacedCall(contactId: string | undefined): void {
  if (!contactId || getState().settings.salesforce.logCalls === false || !isSalesforceSignedIn()) return;
  const contact = getState().contacts.find((c) => c.id === contactId);
  if (!contact) return;
  set({ id: `${contactId}:${Date.now()}`, contactId, name: contact.name, linked: Boolean(contact.sf), startedAt: new Date().toISOString() });
}

export function dismissPendingCall(id: string): PendingCall | null {
  return pending?.id === id ? set(null) : pending;
}

/** Fetch failures and timeouts may have reached Salesforce; an error answer from Salesforce did not. */
function uncertain(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError"));
}

const q = (v: string) => `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** Create one Task, or find the one an earlier, unconfirmed attempt created. */
async function createOnce(fields: Record<string, string>): Promise<string> {
  if (saved.uncertainSince) {
    const found = await soql<{ Id: string }>(
      `SELECT Id FROM Task WHERE WhoId = ${q(fields.WhoId)} AND Subject = ${q(fields.Subject)} AND CreatedDate >= ${saved.uncertainSince} ORDER BY CreatedDate DESC LIMIT 1`,
    );
    if (found[0]?.Id) {
      saved.uncertainSince = undefined;
      return found[0].Id;
    }
  }
  const attemptAt = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  try {
    const r = await sfRequest<{ id: string; success: boolean }>("/sobjects/Task", { method: "POST", body: JSON.stringify(fields) });
    saved.uncertainSince = undefined;
    return r.id;
  } catch (err) {
    if (uncertain(err)) saved.uncertainSince ??= attemptAt;
    throw err;
  }
}

export async function logPendingCall(id: string, input: CallLogInput): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  if (!pending || pending.id !== id) return { ok: false, error: "That call was already logged or dismissed." };
  const contact = getState().contacts.find((c) => c.id === pending?.contactId);
  if (!contact) return { ok: false, error: "That contact was removed." };
  const tasks = buildCallTasks(contact, input, new Date());
  if ("error" in tasks) return { ok: false, error: tasks.error };
  try {
    saved.callId ??= await createOnce(tasks.call);
    if (tasks.followUp) saved.followUpId ??= await createOnce(tasks.followUp);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    const done = saved.callId ? "The call was saved, but the follow-up wasn't" : "Couldn't save the call";
    return { ok: false, error: uncertain(err) ? `${done}: Salesforce didn't answer. Try again; nothing will be saved twice.` : `${done}: ${why}` };
  }
  set(null);
  return { ok: true, message: tasks.followUp ? `Call logged, follow-up set for ${tasks.followUp.ActivityDate}` : "Call logged in Salesforce" };
}
