import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Visitor data on the public site: no email ever goes to the address a visitor typed unless the
// deployment opts in, and the daily cron deletes visitor-typed leads older than a day. Runs on the
// real in-memory store; email sending is mocked so no test reaches Resend.
const { sendConfirmationEmail } = vi.hoisted(() => ({ sendConfirmationEmail: vi.fn(async () => null) }));
vi.mock("@/lib/email/resend", () => ({
  sendConfirmationEmail,
  sendInternalAlert: vi.fn(async () => null),
  sendFollowUpEmail: vi.fn(async () => null),
}));

const { localStore } = await import("@/lib/data/local-store");
const local = await import("@/lib/data/local");
const { visitorLeadCutoff, VISITOR_LEAD_RETENTION_MS } = await import("@/lib/data/retention");

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  vi.stubEnv("LEAD_EMAILS_ENABLED", "");
  sendConfirmationEmail.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

async function visitorLead(externalId: string, ageMs: number) {
  const { lead, contact } = await local.ingestLead({
    externalId,
    source: "form-web",
    name: "Visitor Purge Test",
    email: "visitor.purge@example.com",
    message: "We want an RV next weekend for 4 people, ready to book now.",
  });
  lead.createdAt = new Date(Date.now() - ageMs);
  return { lead, contact };
}

describe("lead emails", () => {
  it("does not email the address a visitor typed unless the deployment opts in", async () => {
    await visitorLead("purge-test-no-email", 0);
    expect(sendConfirmationEmail).not.toHaveBeenCalled();

    vi.stubEnv("LEAD_EMAILS_ENABLED", "true");
    await visitorLead("purge-test-opt-in", 0);
    expect(sendConfirmationEmail).toHaveBeenCalledTimes(1);
  });
});

describe("purgeVisitorLeads (in-memory implementation)", () => {
  it("deletes visitor leads older than the cutoff with everything attached, and keeps the rest", async () => {
    const seededLeads = localStore.leads.filter((lead) => lead.externalId.startsWith("demo-")).length;
    const old = await visitorLead("purge-test-old", VISITOR_LEAD_RETENTION_MS + 60_000);
    const fresh = await visitorLead("purge-test-fresh", 60_000);

    const purged = await local.purgeVisitorLeads(visitorLeadCutoff());

    expect(purged).toBeGreaterThanOrEqual(1);
    expect(localStore.leads.some((lead) => lead.id === old.lead.id)).toBe(false);
    expect(localStore.contacts.some((c) => c.id === old.contact.id)).toBe(false);
    expect(localStore.classifications.some((c) => c.leadId === old.lead.id)).toBe(false);
    expect(localStore.pipelineEntries.some((e) => e.contactId === old.contact.id)).toBe(false);
    expect(localStore.followUpEvents.some((e) => e.contactId === old.contact.id)).toBe(false);
    expect(localStore.alerts.some((a) => a.contactId === old.contact.id)).toBe(false);
    expect(localStore.auditLogs.some((a) => a.entityId === old.lead.id)).toBe(false);

    expect(localStore.leads.some((lead) => lead.id === fresh.lead.id)).toBe(true);
    expect(localStore.leads.filter((lead) => lead.externalId.startsWith("demo-")).length).toBe(seededLeads);
  });

  it("never deletes a seeded lead, however old", async () => {
    const seeded = localStore.leads.filter((lead) => lead.externalId.startsWith("demo-"));
    for (const lead of seeded) lead.createdAt = new Date(0);
    await local.purgeVisitorLeads(visitorLeadCutoff());
    expect(localStore.leads.filter((lead) => lead.externalId.startsWith("demo-")).length).toBe(seeded.length);
  });
});
