import { describe, expect, it, vi } from "vitest";

// purgeVisitorLeads (Prisma implementation) with Prisma mocked: checks which leads it selects and
// that it deletes children before parents in one transaction, since every foreign key is ON DELETE
// RESTRICT. It does not prove the database's own behavior, only what the code asks for.
const { prisma, deleted } = vi.hoisted(() => {
  const deleted: Array<{ table: string; where: unknown }> = [];
  const table = (name: string) => ({
    deleteMany: vi.fn((args: { where: unknown }) => {
      deleted.push({ table: name, where: args.where });
      return name;
    }),
  });
  const prisma = {
    lead: { ...table("lead"), findMany: vi.fn(async () => [{ id: "lead_v" }]) },
    contact: { ...table("contact"), findMany: vi.fn(async () => [{ id: "contact_v" }]) },
    pipelineEntry: { ...table("pipelineEntry"), findMany: vi.fn(async () => [{ id: "entry_v" }]) },
    followUpEvent: { ...table("followUpEvent"), findMany: vi.fn(async () => [{ id: "event_v" }]) },
    internalAlert: table("internalAlert"),
    auditLog: table("auditLog"),
    aiClassification: table("aiClassification"),
    $transaction: vi.fn(async (ops: string[]) => ops),
  };
  return { prisma, deleted };
});

vi.mock("@/lib/prisma/client", () => ({ prisma }));
vi.mock("@/lib/email/resend", () => ({
  sendConfirmationEmail: vi.fn(),
  sendInternalAlert: vi.fn(),
  sendFollowUpEmail: vi.fn(),
}));

const { purgeVisitorLeads } = await import("@/lib/data/prisma");

describe("purgeVisitorLeads (Prisma implementation)", () => {
  it("selects only visitor leads created before the cutoff", async () => {
    const cutoff = new Date("2026-12-07T06:00:00Z");
    await purgeVisitorLeads(cutoff);
    expect(prisma.lead.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { createdAt: { lt: cutoff }, NOT: { externalId: { startsWith: "demo-" } } },
      })
    );
  });

  it("deletes children before parents in a single transaction, audit rows included", async () => {
    deleted.length = 0;
    const purged = await purgeVisitorLeads(new Date());
    expect(purged).toBe(1);
    expect(prisma.$transaction).toHaveBeenLastCalledWith([
      "followUpEvent",
      "internalAlert",
      "pipelineEntry",
      "auditLog",
      "contact",
      "aiClassification",
      "lead",
    ]);
    const audit = deleted.find((d) => d.table === "auditLog");
    expect(audit?.where).toEqual({ entityId: { in: ["lead_v", "contact_v", "entry_v", "event_v"] } });
  });

  it("does nothing when no visitor lead is old enough", async () => {
    prisma.lead.findMany.mockResolvedValueOnce([]);
    prisma.$transaction.mockClear();
    expect(await purgeVisitorLeads(new Date())).toBe(0);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
