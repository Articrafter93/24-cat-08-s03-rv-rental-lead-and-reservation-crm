import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internalAlertFor } from "./alerts";

// Integration cases run through the lib/data facade on the real in-memory store. Email sending is
// mocked so no test ever reaches Resend, and the classifier runs its rule-based path.
const email = vi.hoisted(() => ({
  sendConfirmationEmail: vi.fn(async () => null),
  sendInternalAlert: vi.fn(async () => null),
  sendFollowUpEmail: vi.fn(async () => null),
}));
vi.mock("@/lib/email/resend", () => email);

beforeEach(() => {
  vi.stubEnv("DATA_SOURCE_MODE", "");
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  email.sendInternalAlert.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("internalAlertFor — which new leads alert the team", () => {
  it("alerts on a hot lead and on an urgent support request, with the 'Name (email)' message", () => {
    expect(internalAlertFor({ leadType: "hot", urgency: "high" }, "Avery Quinn", "avery@example.com")).toEqual({
      type: "hot-lead",
      message: "Hot lead: Avery Quinn (avery@example.com) — urgent booking intent",
    });
    expect(internalAlertFor({ leadType: "support", urgency: "high" }, "Riley Park", "riley@example.com")).toEqual({
      type: "urgent-support",
      message: "Urgent support: Riley Park (riley@example.com) — urgent support request",
    });
  });

  it("stays quiet for everything else", () => {
    for (const leadType of ["warm", "nurture", "incomplete", "support"]) {
      expect(internalAlertFor({ leadType, urgency: "medium" }, "N", "n@example.com"), leadType).toBeNull();
    }
    expect(internalAlertFor(null, "N", "n@example.com")).toBeNull();
  });
});

describe("ingestLead — alerts in the in-memory store", () => {
  const lead = (externalId: string, message: string) => ({
    externalId,
    source: "web",
    name: "Alert Test",
    email: "alert.test@example.com",
    message,
  });

  it("raises an urgent-support alert for an urgent breakdown, without the hot-lead email", async () => {
    const data = await import("@/lib/data");
    const { contact } = await data.ingestLead(lead("alerts-urgent-breakdown", "Our RV broke down on the highway, it's urgent"));
    const alerts = (await data.getAlertsFeed()).filter((a) => a.contactId === contact.id);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].type).toBe("urgent-support");
    expect(email.sendInternalAlert).not.toHaveBeenCalled();
    // A visitor typed this lead, so the alerts view masks the email inside the message too.
    expect(alerts[0].message).toContain("Urgent support:");
    expect(alerts[0].message).not.toContain("alert.test@example.com");
  });

  it("raises no alert for support that is urgent but not a breakdown", async () => {
    const data = await import("@/lib/data");
    for (const [id, message] of [
      ["alerts-help-weekend", "Can you help me book an RV for this weekend?"],
      ["alerts-refund-asap", "I want a refund asap"],
    ]) {
      const { contact } = await data.ingestLead(lead(id, message));
      const alerts = (await data.getAlertsFeed()).filter((a) => a.contactId === contact.id);
      expect(alerts, message).toHaveLength(0);
    }
  });

  it("raises no alert for a breakdown without an urgent word, or for 'just looking for now'", async () => {
    const data = await import("@/lib/data");
    for (const [id, message] of [
      ["alerts-plain-breakdown", "Our RV broke down near Zion"],
      ["alerts-for-now", "Just looking around for now"],
    ]) {
      const { contact } = await data.ingestLead(lead(id, message));
      const alerts = (await data.getAlertsFeed()).filter((a) => a.contactId === contact.id);
      expect(alerts, message).toHaveLength(0);
    }
  });

  it("still raises a hot-lead alert, with its email, for an urgent booking", async () => {
    const data = await import("@/lib/data");
    const { contact } = await data.ingestLead(lead("alerts-hot-booking", "I need to rent an RV right now"));
    const alerts = (await data.getAlertsFeed()).filter((a) => a.contactId === contact.id);
    expect(alerts.map((a) => a.type)).toEqual(["hot-lead"]);
    expect(email.sendInternalAlert).toHaveBeenCalledTimes(1);
  });
});
