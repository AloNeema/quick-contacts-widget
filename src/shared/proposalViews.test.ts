import { describe, expect, it } from "vitest";
import { alertWho, dismissAlerts, inWorkHours, matchContact, parseProposalView, plainText, pruneAlerts, recordView, soqlDateTime } from "./proposalViews";
import { createContact } from "./merge";
import type { Contact } from "./types";

// The Offer Tool's real template (supabase/functions/log-proposal-view/index.ts).
function template(o: { business?: string; client?: string; referrer?: string; type?: string; legacy?: boolean; nl?: string }) {
  const lines = [
    `👀 ${o.legacy ? "Proposal viewed" : "Proposal link opened (interaction unconfirmed)"} — ${o.business ?? ""} (${o.client ?? ""})`,
    `Time: 12/6/2026, 3:04:05\u202fPM PT`,
    `${o.legacy ? "Location" : "Network location (approximate)"}: Austin, TX, US`,
    `IP: 2001:db8::1`,
    `Device: mobile • Safari 17 • iOS 17.2`,
    ...(o.referrer !== undefined ? [`Referrer: ${o.referrer}`] : []),
    ...(o.type ? [`View type: ${o.type}`] : []),
  ];
  return lines.join(o.nl ?? "\n");
}

describe("proposal view posts", () => {
  it("reads the Offer Tool's post, old and new wording", () => {
    expect(parseProposalView(template({ business: "Dana's Bakery LLC", client: "Dana Whitfield", referrer: "https://mail.google.com/", type: "proposal" }))).toEqual({ business: "Dana's Bakery LLC", client: "Dana Whitfield", viewType: "proposal", device: "mobile • Safari 17 • iOS 17.2" });
    expect(parseProposalView(template({ business: "Acme (CA) Trucking Inc", client: "Dana Ortiz", type: "line_of_credit", nl: "\r\n" }))).toMatchObject({ business: "Acme (CA) Trucking Inc", client: "Dana Ortiz", viewType: "line_of_credit" });
    expect(parseProposalView(template({ business: "Old Deal Co", client: "Pat Lee", legacy: true }))).toMatchObject({ business: "Old Deal Co", client: "Pat Lee", viewType: "proposal" });
    expect(parseProposalView(template({ business: "Biz", client: "Dana (Owner)", type: "funding_menu" }))).toMatchObject({ business: "Biz", client: "Dana (Owner)", viewType: "funding_menu" });
    expect(parseProposalView(template({ business: "Northside Dental", client: "", type: "proposal" }))).toMatchObject({ business: "Northside Dental", client: "" });
  });

  it("tolerates emoji variants, odd spaces and a referrer with a line break", () => {
    expect(parseProposalView("👀\uFE0F Proposal link opened (interaction unconfirmed) — Biz (Dana)\nView type: proposal")).toMatchObject({ client: "Dana" });
    expect(parseProposalView("👀\u00A0Proposal link opened (interaction unconfirmed) — Biz (Dana)")).toMatchObject({ client: "Dana", viewType: "proposal" });
    expect(parseProposalView(template({ business: "Biz", client: "Dana", referrer: "https://x.com/a\nb", type: "line_of_credit" }))).toMatchObject({ viewType: "line_of_credit" });
  });

  it("reads rich-text bodies", () => {
    const html = "<p>👀 Proposal link opened (interaction unconfirmed) — Smith &amp; Sons (Jo Smith)</p><p>View type: proposal</p>";
    expect(plainText(html, true)).toBe("👀 Proposal link opened (interaction unconfirmed) — Smith & Sons (Jo Smith)\nView type: proposal");
    expect(parseProposalView(html, true)).toMatchObject({ business: "Smith & Sons", client: "Jo Smith" });
  });

  it("ignores everything else the Offer Tool or a person posts", () => {
    for (const body of [
      "📬 Email opened — Biz (Dana)",
      "🔗 Email link clicked — Biz (Dana)",
      "📤 Proposal sent to Dana",
      "✅ Offer accepted — Biz",
      "Status update for Biz",
      "Dana said she opened the proposal",
      "FYI 👀 Proposal link opened (interaction unconfirmed) — Biz (Dana)",
    ]) expect(parseProposalView(body)).toBeNull();
  });
});

const now = Date.parse("2026-12-06T20:00:00Z");
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const view = (min: number, extra: Partial<Parameters<typeof recordView>[1]> = {}) => ({ opportunityId: "006A", opportunityName: "Biz - MCA", accountId: "001A", business: "Biz", client: "Dana Whitfield", viewType: "proposal" as const, createdAt: ago(min), ...extra });

describe("alerts", () => {
  it("pops once per deal per hour, and never for old views", () => {
    let r = recordView([], view(1), now);
    expect(r.pop).toBe(true);
    const alerts = r.alerts;
    r = recordView(alerts, view(0), now); // opened again a minute later
    expect(r.pop).toBe(false);
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0].views).toBe(2);
    const at = (min: number) => new Date(now + min * 60_000).toISOString();
    expect(recordView(alerts, { ...view(0), createdAt: at(50) }, now + 50 * 60_000).pop).toBe(false); // within the hour
    expect(recordView(alerts, { ...view(0), createdAt: at(61) }, now + 61 * 60_000).pop).toBe(true);
    expect(recordView([], view(11), now).pop).toBe(false); // overnight backlog: listed, not popped
    expect(recordView([], view(11), now).alerts).toHaveLength(1);
    expect(recordView([], view(1, { viewType: "document_request" }), now).pop).toBe(false);
    // Pop-ups off (do not disturb, after hours): listed, and the hourly pop-up isn't used up.
    const quiet = recordView([], view(1), now, false);
    expect(quiet.pop).toBe(false);
    expect(quiet.alerts[0].notifiedAt).toBeUndefined();
    expect(recordView(quiet.alerts, view(0), now + 60_000).pop).toBe(true);
  });

  it("closing an alert keeps it closed until the client opens the offer again", () => {
    const first = recordView([], view(5), now).alerts;
    const closed = dismissAlerts(first, [], now);
    expect(closed[0].dismissedAt).toBe(new Date(now).toISOString());
    expect(recordView(closed, view(3), now)).toEqual({ alerts: closed, pop: false }); // an older view arriving late
    const back = recordView(closed, { ...view(0), createdAt: new Date(now + 2 * 60_000).toISOString() }, now + 2 * 60_000);
    expect(back.alerts[0]).toMatchObject({ dismissedAt: undefined, views: 1 });
    expect(back.pop).toBe(false); // it popped 7 minutes ago
    expect(dismissAlerts(first, ["006Z"], now)[0].dismissedAt).toBeUndefined();
    expect(pruneAlerts(closed, now + 25 * 3_600_000)).toEqual([]); // closed: gone after a day
    expect(pruneAlerts(first, now + 25 * 3_600_000)).toHaveLength(1); // not closed: still waiting
  });

  it("keeps an alert you haven't closed over a weekend, and drops it after four days", () => {
    const friday = Date.parse("2026-12-04T23:00:00Z");
    const alerts = recordView([], { ...view(0), createdAt: new Date(friday).toISOString() }, friday).alerts;
    const monday = Date.parse("2026-12-07T14:00:00Z");
    expect(pruneAlerts(alerts, monday)).toHaveLength(1);
    expect(pruneAlerts(alerts, friday + 4 * 24 * 3_600_000 + 60_000)).toEqual([]);
  });

  it("keeps the newest details and sorts newest deal first", () => {
    let r = recordView([], view(5, { opportunityId: "006B", client: "Rob" }), now);
    r = recordView(r.alerts, view(2), now);
    r = recordView(r.alerts, view(8, { device: "desktop" }), now); // an older view arriving late
    expect(r.alerts.map((a) => a.id)).toEqual(["006A", "006B"]);
    expect(r.alerts[0]).toMatchObject({ views: 2, lastViewedAt: ago(2), firstViewedAt: ago(8) });
  });

  it("finds the widget contact for the deal", () => {
    const mk = (id: string, name: string, sf: Contact["sf"], phone?: string): Contact => ({ ...createContact({ name, phone }, 0), id, sf });
    const sf = (topDeal?: string, accountId = "001A") => ({ kind: "contact" as const, id: "003x", accountId, syncedAt: "x", topDeal: topDeal ? { id: topDeal, name: "x", stage: "y" } : undefined });
    const contacts = [mk("1", "Sam Patel", sf(undefined), "+12025550100"), mk("2", "Dana Whitfield", sf("006Z")), mk("3", "Jo Kim", sf("006A"))];
    expect(matchContact(contacts, { opportunityId: "006A", accountId: "001A", client: "Dana Whitfield" })?.id).toBe("2");
    expect(matchContact(contacts, { opportunityId: "006A", accountId: "001A", client: "" })?.id).toBe("3");
    expect(matchContact(contacts, { opportunityId: "006Q", accountId: "001A" })?.id).toBe("1"); // someone at the company with a phone
    expect(matchContact(contacts, { opportunityId: "006Q", accountId: "001Q" })).toBeUndefined();
    expect(matchContact(contacts, { opportunityId: "006Q", accountId: "001A", client: "Rob Kessler" })).toBeUndefined(); // not a stranger at the company
    expect(matchContact(contacts, { opportunityId: "006A", accountId: "001A", client: "Robert K" })?.id).toBe("3"); // the deal's contact
    // The client added by hand (not linked to Salesforce) is found by exact name, if only one has it.
    const rob = mk("9", "Rob Kessler", undefined, "+13125550199");
    expect(matchContact([...contacts, rob], { opportunityId: "006A", accountId: "001A", client: "rob  kessler" })?.id).toBe("9");
    expect(matchContact([...contacts, rob, { ...rob, id: "10" }], { opportunityId: "006A", accountId: "001A", client: "Rob Kessler" })?.id).toBe("3");
  });

  it("small helpers", () => {
    expect(soqlDateTime(Date.parse("2026-12-06T20:00:00.123Z"))).toBe("2026-12-06T20:00:00Z");
    expect(inWorkHours(new Date(2026, 11, 7, 9))).toBe(true); // Monday 9am
    expect(inWorkHours(new Date(2026, 11, 6, 9))).toBe(false); // Sunday
    expect(inWorkHours(new Date(2026, 11, 7, 18))).toBe(false);
    expect(alertWho({ client: "Dana Whitfield", business: "Biz" })).toBe("Dana");
    expect(alertWho({ client: "", business: "Biz" })).toBe("Biz");
    expect(alertWho({ client: "", business: "" })).toBe("Your client");
    expect(alertWho({ client: "Rob Kessler", business: "Biz" })).toBe("Rob");
    expect(alertWho({ client: " ", business: "Biz" })).toBe("Biz");
  });
});
