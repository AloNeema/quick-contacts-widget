import { describe, expect, it } from "vitest";
import { buildCallTasks, callTarget, followUpDate, localDay } from "./callLog";
import { createContact } from "./merge";
import type { Contact } from "./types";

const NOW = new Date(2026, 11, 3, 15, 30); // Thu 3 Dec 2026, local time
const base = createContact({ name: "Dana Whitfield", email: "dana@brightpath.com", company: "BrightPath" }, 0);
const contact = (sf?: Contact["sf"]): Contact => ({ ...base, sf });
const linked = contact({ kind: "contact", id: "0035g00000AbCdEAAZ", accountName: "BrightPath Logistics LLC", syncedAt: "x", topDeal: { id: "0065g00000XyZaBAAV", name: "BrightPath - MCA", stage: "Approved" } });

describe("call logging", () => {
  it("files a Contact's call on their open deal and a Lead's on the Lead alone", () => {
    expect(callTarget(linked)).toEqual({ whoId: "0035g00000AbCdEAAZ", whatId: "0065g00000XyZaBAAV" });
    expect(callTarget(contact({ kind: "lead", id: "00Q5g00000AbCdEEAZ", syncedAt: "x", topDeal: { id: "0065g00000XyZaBAAV", name: "x", stage: "y" } }))).toEqual({ whoId: "00Q5g00000AbCdEEAZ" });
    expect(callTarget(contact({ kind: "contact", id: "0035g00000AbCdEAAZ", syncedAt: "x" }))).toEqual({ whoId: "0035g00000AbCdEAAZ" });
    expect(callTarget(contact())).toBeNull();
    expect(callTarget(contact({ kind: "contact", id: "not-an-id", syncedAt: "x" }))).toBeNull();
  });

  it("writes the same subject and description format as the Offer Tool's Today tab", () => {
    const r = buildCallTasks(linked, { outcome: "voicemail", notes: "  asked for a callback after 3  ", followUp: "none" }, NOW);
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.call).toEqual({
      WhoId: "0035g00000AbCdEAAZ",
      WhatId: "0065g00000XyZaBAAV",
      Subject: "Call outcome: Left voicemail — BrightPath Logistics LLC",
      Description: "[QCF_CALL_OUTCOME]\nOutcome: Left voicemail\nNotes: asked for a callback after 3\nLogged from QCF Contacts",
      ActivityDate: "2026-12-03",
      Status: "Completed",
      Priority: "Normal",
      TaskSubtype: "Call",
    });
    expect(r.followUp).toBeUndefined();
  });

  it("adds an open follow-up task on the chosen day", () => {
    const r = buildCallTasks(linked, { outcome: "connected", notes: "", followUp: "nextweek" }, NOW);
    if ("error" in r) throw new Error(r.error);
    expect(r.call.Description).toContain("Notes: No additional notes.");
    expect(r.followUp).toMatchObject({ Subject: "Follow up: Dana Whitfield — BrightPath Logistics LLC", ActivityDate: "2026-12-07", WhatId: "0065g00000XyZaBAAV" });
    expect(r.followUp).not.toHaveProperty("Status");
  });

  it("works out follow-up dates and refuses past ones", () => {
    expect(followUpDate("tomorrow", NOW)).toBe("2026-12-04");
    expect(followUpDate("3days", NOW)).toBe("2026-12-06");
    expect(followUpDate("nextweek", new Date(2026, 11, 7))).toBe("2026-12-14"); // a Monday goes to the next Monday
    expect(followUpDate({ date: "2026-12-03" }, NOW)).toBe("2026-12-03");
    expect(followUpDate({ date: "2026-12-02" }, NOW)).toBeNull();
    expect(followUpDate("none", NOW)).toBeNull();
    expect(localDay(new Date(2026, 0, 5))).toBe("2026-01-05");
    const r = buildCallTasks(linked, { outcome: "connected", notes: "", followUp: { date: "2020-01-01" } }, NOW);
    expect(r).toEqual({ error: "Pick a follow-up date from today on." });
  });

  it("explains why an unlinked contact can't be logged", () => {
    const r = buildCallTasks(contact(), { outcome: "connected", notes: "", followUp: "none" }, NOW);
    expect("error" in r && r.error).toMatch(/isn't linked to Salesforce/);
  });
});
