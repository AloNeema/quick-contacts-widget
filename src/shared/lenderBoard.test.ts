import { describe, expect, it } from "vitest";
import { bankHolidays, buildFiles, classify, dateOnly, daysWaiting, isStale, lenderKey, localDay, matchRep, nudgeDraft, statusLabel, waitSince, type BoardSubmission } from "./lenderBoard";
import { createContact } from "./merge";
import type { Contact } from "./types";

describe("lender board: statuses", () => {
  it("sorts each status the way the War Room reads it", () => {
    expect(["UW", "", "Pending Review", "Items Missing", "Requested Update", "Approved", "Contracts", "Declined", "Funded", "Closed", "Withdrawn"].map((status) => classify({ status })))
      .toEqual(["lender", "lender", "lender", "broker", "broker", "approved", "approved", null, null, null, null]);
    expect(classify({ status: undefined, declineReason: "Too many positions" })).toBeNull();
    expect([statusLabel("UW"), statusLabel(" "), statusLabel("Items Missing"), statusLabel("Pending Review")]).toEqual(["In underwriting", "Status not set", "Lender needs items", "Pending Review"]);
  });
});

describe("lender board: days", () => {
  it("reads Salesforce dates on the right calendar day", () => {
    // An evening submission in New York is already the next day in UTC; it stays on its own local day.
    const evening = new Date(2026, 11, 4, 21, 30).toISOString();
    expect(localDay(evening)).toBe("2026-12-04");
    expect(dateOnly("2026-12-04")).toBe("2026-12-04");
    expect(dateOnly("12/04/2026")).toBeUndefined();
    expect(waitSince({ submitted: evening, statusDate: "2026-12-07" })).toEqual({ day: "2026-12-07", from: "status" });
    expect(waitSince({ submitted: evening, statusDate: "2026-12-01" })).toEqual({ day: "2026-12-04", from: "submitted" });
    expect(waitSince({}, new Date(2026, 11, 2, 9).toISOString())).toEqual({ day: "2026-12-02", from: "created" });
    expect(waitSince({})).toBeUndefined();
  });

  it("counts business days, skipping weekends and bank holidays", () => {
    expect(daysWaiting("2026-12-04", "2026-12-07", "business")).toBe(1); // Fri -> Mon
    expect(daysWaiting("2026-12-04", "2026-12-07", "calendar")).toBe(3);
    expect(daysWaiting("2026-11-25", "2026-11-27", "business")).toBe(1); // Thanksgiving skipped
    expect(daysWaiting("2026-12-24", "2026-12-28", "business")).toBe(1); // Christmas Fri, weekend
    expect(daysWaiting("2026-03-06", "2026-03-09", "calendar")).toBe(3); // across the DST change
    expect(daysWaiting("2026-12-07", "2026-12-07", "business")).toBe(0);
    expect(daysWaiting("2026-12-08", "2026-12-07", "business")).toBe(0);
  });

  it("knows the bank holidays, moving a Sunday one to Monday", () => {
    expect([...bankHolidays(2026)].sort()).toEqual(["2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19", "2026-07-04", "2026-09-07", "2026-10-12", "2026-11-11", "2026-11-26", "2026-12-25"]);
    expect(bankHolidays(2028).has("2028-01-17")).toBe(true); // MLK Day 2028
    // July 4 2027 is a Sunday: observed Monday the 5th. July 4 2026 is a Saturday: the Fed doesn't move it.
    expect([bankHolidays(2027).has("2027-07-05"), bankHolidays(2027).has("2027-07-04"), bankHolidays(2026).has("2026-07-03")]).toEqual([true, false, false]);
  });

  it("turns a file amber only when the lender has had it too long", () => {
    const f = { kind: "lender" as const, since: "2026-12-01", accepted: false };
    expect(isStale(f, "2026-12-03", 2, "business")).toBe(false); // 2 days: not yet
    expect(isStale(f, "2026-12-04", 2, "business")).toBe(true);
    expect(isStale({ ...f, kind: "broker" }, "2026-12-10", 2, "business")).toBe(false); // waiting on you
    expect(isStale({ ...f, accepted: true }, "2026-12-10", 2, "business")).toBe(false); // client took another offer
    expect(isStale(f, "2026-12-04", 2, "business", "2026-12-03")).toBe(false); // you followed up yesterday
  });
});

/** Noon on a local calendar day, as Salesforce would send it: the same day in any time zone. */
const noon = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).toISOString();

describe("lender board: files", () => {
  const opps = [
    { id: "006A", name: "BrightPath - MCA", stage: "Submitted", accountName: "BrightPath LLC" },
    { id: "006B", name: "Kestrel Trucking", stage: "Approved", substage: "Accepted" },
    { id: "006C", name: "Done Deal", stage: "Funded" },
  ];
  const sub = (id: string, opportunityId: string, status: string, extra: Partial<BoardSubmission> = {}): BoardSubmission => ({ id, opportunityId, status, funderId: `001${id}`, funder: `Lender ${id}`, ...extra });

  it("lists recent open files, approved first and newest first, with the best usable offer on approved ones", () => {
    const subs = [
      sub("s1", "006A", "UW", { submitted: noon(2026, 12, 3) }),
      sub("s2", "006A", "Approved", { submitted: noon(2026, 11, 30), statusDate: "2026-12-02" }),
      sub("s3", "006A", "Declined", { submitted: noon(2026, 11, 1) }),
      sub("s4", "006B", "UW", { submitted: noon(2026, 12, 1) }),
      sub("s5", "006C", "UW", { submitted: noon(2026, 11, 1) }), // deal funded
      sub("s6", "006Z", "UW"), // not one of your open deals
      sub("s7", "006A", "Contracts", { submitted: noon(2026, 12, 5) }),
    ];
    const offers = [
      { id: "o1", submissionId: "s2", funderId: "001s2", amount: 50000, approvedOn: "2026-12-02", status: "Approved" },
      { id: "o2", submissionId: "s2", funderId: "001s2", amount: 90000, approvedOn: "2026-12-02", status: "Removed" },
      { id: "o3", submissionId: "s1", funderId: "001s1", amount: 99000, approvedOn: "2026-12-02" }, // on a UW file: no amount shown
    ];
    const files = buildFiles(opps, subs, offers, "2026-12-07");
    expect(files.map((f) => f.submissionId)).toEqual(["s7", "s2", "s4", "s1"]); // approvals newest first; with the lender, longest wait first
    expect(files.find((f) => f.submissionId === "s2")).toMatchObject({ kind: "approved", offer: { amount: 50000 }, merchant: "BrightPath LLC", since: "2026-12-02", sinceFrom: "status" });
    expect(files.find((f) => f.submissionId === "s1")).toMatchObject({ kind: "lender", offer: undefined });
    expect(files.find((f) => f.submissionId === "s7")).toMatchObject({ approvedNoTerms: true });
    expect(files.find((f) => f.submissionId === "s4")).toMatchObject({ accepted: true, merchant: "Kestrel Trucking" });
  });
});

describe("lender board: only recent files", () => {
  const opps = [{ id: "006A", name: "BrightPath", stage: "Submitted" }];
  const sub = (id: string, status: string, extra: Partial<BoardSubmission> = {}): BoardSubmission => ({ id, opportunityId: "006A", status, funder: `Lender ${id}`, ...extra });

  it("keeps approvals 30 days and open files 90 days; drops older files and files with no date", () => {
    const subs = [
      sub("fresh", "UW", { submitted: noon(2026, 12, 1) }),
      sub("edge", "UW", { submitted: noon(2026, 11, 7) }), // 30 days
      sub("chase", "UW", { submitted: noon(2026, 10, 1) }), // 67 days with the lender: the one to chase
      sub("items", "Items Missing", { statusDate: "2026-09-08" }), // exactly 90 days
      sub("dead", "UW", { submitted: noon(2026, 9, 7) }), // 91 days
      sub("old", "UW", { submitted: noon(2020, 1, 10) }), // the 2,000-day files
      sub("expired", "Approved", { submitted: noon(2026, 10, 1), statusDate: "2026-11-06" }), // approved 31 days ago
      sub("approved", "Approved", { submitted: noon(2026, 10, 1), statusDate: "2026-11-20" }), // old submission, recent approval
      sub("undated", "UW"),
    ];
    expect(buildFiles(opps, subs, [], "2026-12-07").map((f) => f.submissionId)).toEqual(["approved", "items", "chase", "edge", "fresh"]);
  });

  it("puts the most recent approval at the top", () => {
    const subs = [
      sub("a1", "Approved", { statusDate: "2026-11-15" }),
      sub("u1", "UW", { submitted: noon(2026, 12, 6) }),
      sub("a2", "Contracts", { statusDate: "2026-12-04" }),
      sub("b1", "Items Missing", { statusDate: "2026-12-01" }),
    ];
    expect(buildFiles(opps, subs, [], "2026-12-07").map((f) => f.submissionId)).toEqual(["a2", "a1", "b1", "u1"]);
  });
});

describe("lender board: reps and the email", () => {
  const mk = (id: string, name: string, o: Partial<Contact> = {}): Contact => ({ ...createContact({ name, email: `${id}@lender.com` }, 0), id, group: "Lenders", ...o });
  const linked = (accountId: string) => ({ sf: { kind: "contact" as const, id: "003x", accountId, syncedAt: "x" } });
  const file = { funderId: "0015g00000EvErEAAA", lender: "Everest Business Funding, LLC (Renewal)" };

  it("uses the rep linked to the lender's Salesforce account, or the one you picked", () => {
    const ann = mk("ann", "Ann Lee", linked("0015g00000EvErE")); // 15-character id still matches
    const bob = mk("bob", "Bob Ray", { company: "Everest Business Funding" });
    expect(matchRep(file, [ann, bob], {})).toEqual({ rep: ann, candidates: [] });
    expect(matchRep(file, [ann, bob], { [file.funderId]: "bob" })).toEqual({ rep: bob, candidates: [] });
    // Picked contact deleted or without email: back to matching.
    expect(matchRep(file, [ann, { ...bob, email: "" }], { [file.funderId]: "bob" }).rep).toBe(ann);
  });

  it("never picks by name alone, and ignores people outside the Lenders group", () => {
    const bob = mk("bob", "Bob Ray", { company: "Everest Business Funding Inc." });
    const cat = mk("cat", "Cat Diaz", { company: "Everest Business Funding", group: "Clients" });
    const two = [mk("ann", "Ann Lee", linked(file.funderId)), mk("dee", "Dee Fox", linked(file.funderId))];
    expect(matchRep(file, [bob, cat], {})).toEqual({ rep: undefined, candidates: [bob] });
    expect(matchRep(file, two, {}).rep).toBeUndefined(); // two linked reps: you choose
    expect(matchRep(file, two, {}).candidates).toHaveLength(2);
    expect(lenderKey("Everest Business Funding, LLC (Renewal)")).toBe("everest business funding");
  });

  it("drafts a short status check", () => {
    const d = nudgeDraft({ merchant: "A&B Pizza #2", submittedOn: "2026-12-03" }, { name: "Ann Lee" });
    expect(d.subject).toBe("Status check: A&B Pizza #2 (submitted Dec 3)");
    expect(d.body).toBe("Hi Ann,\n\nChecking in on A&B Pizza #2 (submitted Dec 3). Any update on where the file stands, or anything you need from us?\n\nThanks,");
    expect(nudgeDraft({ merchant: "Kestrel" }).body.startsWith("Hi,\n")).toBe(true);
  });
});
