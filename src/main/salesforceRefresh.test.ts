import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SalesforceStatus, Settings } from "@shared/types";

// An expired access token: only a refused sign-in signs you out; a network blip doesn't.
let dir = "";
vi.mock("electron", () => ({ app: { getPath: () => dir }, safeStorage: { isEncryptionAvailable: () => false }, shell: {} }));
const state = { settings: { salesforce: { consumerKey: "k", loginUrl: "https://login.salesforce.com", showDeals: true } } as Settings, contacts: [] };
vi.mock("./store", () => ({ getState: () => state, setContacts: vi.fn() }));

let tokenReply: () => Promise<Response> = async () => new Response("{}", { status: 500 });
let tokenCalls = 0;
vi.stubGlobal("fetch", vi.fn(async (url: string) => {
  if (url.includes("/oauth2/token")) {
    tokenCalls++;
    return tokenReply();
  }
  return new Response(JSON.stringify([{ errorCode: "INVALID_SESSION_ID" }]), { status: 401 });
}));

let mod: typeof import("./salesforce");
let last: SalesforceStatus | undefined;
beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "qcf-sf-refresh-"));
  writeFileSync(path.join(dir, "salesforce-tokens.bin"), JSON.stringify({ accessToken: "old", refreshToken: "r1", instanceUrl: "https://acme.my.salesforce.com" }));
  tokenCalls = 0;
  vi.resetModules();
  mod = await import("./salesforce");
  mod.initSalesforce((s) => (last = s));
  await mod.salesforceStatusReady();
});

describe("Salesforce token refresh", () => {
  it("a network blip or outage keeps you signed in", async () => {
    tokenReply = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(mod.sfRequest("/limits")).rejects.toThrow();
    expect(last).toMatchObject({ signedIn: true, lastError: expect.stringMatching(/Couldn't reach Salesforce/) });
    tokenReply = async () => new Response(JSON.stringify({ error: "server_error" }), { status: 503 });
    await expect(mod.sfRequest("/limits")).rejects.toThrow();
    expect(last?.signedIn).toBe(true);
    expect((await mod.sfRefreshStatus()).signedIn).toBe(true);
  });

  it("a refused sign-in (invalid_grant) signs you out and stays signed out", async () => {
    tokenReply = async () => new Response(JSON.stringify({ error: "invalid_grant", error_description: "expired access/refresh token" }), { status: 400 });
    await expect(mod.sfRequest("/limits")).rejects.toThrow();
    expect(last).toMatchObject({ signedIn: false, lastError: expect.stringMatching(/sign in again/) });
    expect((await mod.sfRefreshStatus()).signedIn).toBe(false); // doesn't flip back
  });

  it("several calls hitting an expired token share one refresh", async () => {
    tokenReply = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ error: "server_error" }), { status: 503 });
    };
    await Promise.allSettled([mod.sfRequest("/a"), mod.sfRequest("/b"), mod.sfRequest("/c")]);
    expect(tokenCalls).toBe(1);
  });
});
