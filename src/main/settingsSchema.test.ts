import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EMAIL_TRACKING, DEFAULT_SETTINGS } from "@shared/defaults";

const profile = vi.hoisted(() => ({ directory: "" }));
vi.mock("electron", () => ({ app: { getPath: () => profile.directory } }));

beforeEach(async () => {
  vi.resetModules();
  profile.directory = await fs.mkdtemp(path.join(os.tmpdir(), "qcf-settings-schema-"));
});
afterEach(async () => {
  await fs.rm(profile.directory, { recursive: true, force: true });
});

const seed = (settings: unknown) => fs.writeFile(path.join(profile.directory, "state.json"), JSON.stringify({ settings, contacts: [] }));

describe("email tracking settings", () => {
  it("loads a setup saved before email tracking existed with it off, without treating the file as damaged", async () => {
    const old: Partial<typeof DEFAULT_SETTINGS> = structuredClone(DEFAULT_SETTINGS);
    delete old.emailTracking;
    old.m365 = { ...DEFAULT_SETTINGS.m365, clientId: "keep-app-id" };
    await seed(old);
    const store = await import("./store");
    const { settings } = await store.loadState();
    expect(settings.emailTracking).toEqual({ enabled: false, apiBase: "https://csyxlckznzmelqrzfmna.supabase.co/functions/v1/mail-track-api" });
    expect(settings.m365.clientId).toBe("keep-app-id");
    expect((await fs.readdir(profile.directory)).filter((n) => n.includes(".corrupt-"))).toEqual([]);
    // The default isn't shared: changing one setup can't change the defaults.
    settings.emailTracking.enabled = true;
    expect(DEFAULT_EMAIL_TRACKING.enabled).toBe(false);
  });

  it("keeps the on/off choice when a saved service address is unusable, and refuses one that isn't https", async () => {
    await seed({ ...structuredClone(DEFAULT_SETTINGS), emailTracking: { enabled: true, apiBase: "http://csyxlckznzmelqrzfmna.supabase.co/functions/v1/mail-track-api" } });
    const store = await import("./store");
    expect((await store.loadState()).settings.emailTracking).toEqual({ ...DEFAULT_EMAIL_TRACKING, enabled: true });
    expect(store.settingsPatchSchema.safeParse({ emailTracking: { enabled: true, apiBase: "http://example.com/api" } }).success).toBe(false);
    expect(store.settingsPatchSchema.safeParse({ emailTracking: { enabled: true, apiBase: DEFAULT_EMAIL_TRACKING.apiBase } }).success).toBe(true);
    // Unknown keys (such as a key pasted into the wrong place) are dropped, never saved in settings.
    const parsed = store.settingsPatchSchema.parse({ emailTracking: { enabled: true, apiBase: DEFAULT_EMAIL_TRACKING.apiBase, key: "qcftk_secret" } });
    expect(JSON.stringify(parsed)).not.toContain("qcftk_secret");
  });
});
