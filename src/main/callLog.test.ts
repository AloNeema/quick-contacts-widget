import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Contact, Settings } from "@shared/types";
import { createContact } from "@shared/merge";

const dana: Contact = { ...createContact({ name: "Dana Whitfield", email: "dana@brightpath.com" }, 0), id: "c1", sf: { kind: "contact", id: "0035g00000AbCdEAAZ", accountName: "BrightPath", syncedAt: "x", topDeal: { id: "0065g00000XyZaBAAV", name: "BrightPath", stage: "Approved" } } };
const rob: Contact = { ...createContact({ name: "Rob Kessler", email: "rob@kestrel.com" }, 1), id: "c2" };
const state = { settings: { salesforce: { consumerKey: "k", loginUrl: "https://login.salesforce.com", showDeals: true } } as Settings, contacts: [dana, rob] };
let signedIn = true;
const posts: Record<string, string>[] = [];
let postBehaviour: Array<"ok" | "timeout" | "reject"> = [];
let found: string[] = [];

vi.mock("./store", () => ({ getState: () => state }));
vi.mock("./salesforce", () => ({
  isSalesforceSignedIn: () => signedIn,
  sfRequest: vi.fn(async (_path: string, init: RequestInit) => {
    const fields = JSON.parse(String(init.body));
    posts.push(fields);
    const how = postBehaviour.shift() ?? "ok";
    if (how === "timeout") throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    if (how === "reject") throw new Error("Required fields are missing: [Status]");
    return { id: `00T00000000000${posts.length}AAA`, success: true };
  }),
  soql: vi.fn(async () => found.map((Id) => ({ Id }))),
}));

const { getPendingCall, logPendingCall, notePlacedCall, dismissPendingCall, initCallLog } = await import("./callLog");
const changes: unknown[] = [];
initCallLog((p) => changes.push(p));

describe("call log", () => {
  beforeEach(() => {
    posts.length = 0;
    postBehaviour = [];
    found = [];
    signedIn = true;
    state.settings.salesforce.logCalls = undefined;
    const p = getPendingCall();
    if (p) dismissPendingCall(p.id);
  });

  it("asks about a call only when logging is on and Salesforce is connected", () => {
    notePlacedCall("c1");
    expect(getPendingCall()).toMatchObject({ contactId: "c1", name: "Dana Whitfield", linked: true });
    dismissPendingCall(getPendingCall()!.id);
    state.settings.salesforce.logCalls = false;
    notePlacedCall("c1");
    expect(getPendingCall()).toBeNull();
    state.settings.salesforce.logCalls = undefined;
    signedIn = false;
    notePlacedCall("c1");
    expect(getPendingCall()).toBeNull();
    signedIn = true;
    notePlacedCall(undefined);
    notePlacedCall("missing");
    expect(getPendingCall()).toBeNull();
    notePlacedCall("c2");
    expect(getPendingCall()?.linked).toBe(false);
  });

  it("saves the call and a follow-up, then clears the card", async () => {
    notePlacedCall("c1");
    const r = await logPendingCall(getPendingCall()!.id, { outcome: "connected", notes: "sending statements", followUp: "tomorrow" });
    expect(r.ok).toBe(true);
    expect(posts.map((p) => p.Subject)).toEqual(["Call outcome: Connected — BrightPath", "Follow up: Dana Whitfield — BrightPath"]);
    expect(getPendingCall()).toBeNull();
    expect(changes.at(-1)).toBeNull();
  });

  it("never posts the call twice after a timeout that may have landed", async () => {
    notePlacedCall("c1");
    const id = getPendingCall()!.id;
    postBehaviour = ["timeout"];
    const first = await logPendingCall(id, { outcome: "voicemail", notes: "", followUp: "none" });
    expect(first).toMatchObject({ ok: false });
    expect(!first.ok && first.error).toMatch(/nothing will be saved twice/);
    found = ["00T000000000099AAA"]; // it did land
    const second = await logPendingCall(id, { outcome: "voicemail", notes: "", followUp: "none" });
    expect(second.ok).toBe(true);
    expect(posts).toHaveLength(1);
  });

  it("keeps a saved call when only the follow-up fails, and retries just the follow-up", async () => {
    notePlacedCall("c1");
    const id = getPendingCall()!.id;
    postBehaviour = ["ok", "reject"];
    const first = await logPendingCall(id, { outcome: "callback", notes: "", followUp: "3days" });
    expect(!first.ok && first.error).toMatch(/^The call was saved, but the follow-up wasn't: Required fields/);
    const second = await logPendingCall(id, { outcome: "callback", notes: "", followUp: "3days" });
    expect(second.ok).toBe(true);
    expect(posts.map((p) => p.Subject.split(":")[0])).toEqual(["Call outcome", "Follow up", "Follow up"]);
  });

  it("refuses an unlinked contact and stale ids without calling Salesforce", async () => {
    notePlacedCall("c2");
    const r = await logPendingCall(getPendingCall()!.id, { outcome: "connected", notes: "", followUp: "none" });
    expect(!r.ok && r.error).toMatch(/isn't linked to Salesforce/);
    expect(await logPendingCall("old", { outcome: "connected", notes: "", followUp: "none" })).toMatchObject({ ok: false });
    expect(posts).toHaveLength(0);
  });
});
