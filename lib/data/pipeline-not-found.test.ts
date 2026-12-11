import { describe, expect, it, vi } from "vitest";
import { PipelineRecordNotFoundError } from "./errors";

// Both data modes turn a stage change or an owner change that names a record that does not exist into
// PipelineRecordNotFoundError (the API answers 404). Prisma is mocked: the test checks how its error
// codes are mapped, not the database itself.
const { prisma } = vi.hoisted(() => ({
  prisma: {
    pipelineEntry: { update: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
  },
}));
vi.mock("@/lib/prisma/client", () => ({ prisma }));
vi.mock("@/lib/email/resend", () => ({
  sendConfirmationEmail: vi.fn(),
  sendInternalAlert: vi.fn(),
  sendFollowUpEmail: vi.fn(),
}));

const local = await import("./local");
const { localStore } = await import("./local-store");
const remote = await import("./prisma");

describe("pipeline changes that name a record that does not exist", () => {
  it("in memory, rejects an unknown stage or owner and leaves the entry as it was", async () => {
    const entry = localStore.pipelineEntries[0];
    const { stageId, ownerId } = entry;
    await expect(local.updatePipelineStage(entry.id, "stage-unknown", "owner-sarah")).rejects.toThrow(PipelineRecordNotFoundError);
    await expect(local.assignPipelineOwner(entry.id, "owner-unknown", "owner-sarah")).rejects.toThrow(PipelineRecordNotFoundError);
    await expect(local.updatePipelineStage("entry-unknown", "stage-new", "owner-sarah")).rejects.toThrow(PipelineRecordNotFoundError);
    expect(entry.stageId).toBe(stageId);
    expect(entry.ownerId).toBe(ownerId);
  });

  it("with Prisma, maps a missing entry (P2025) and a broken foreign key (P2003)", async () => {
    prisma.pipelineEntry.update.mockRejectedValueOnce(Object.assign(new Error("not found"), { code: "P2025" }));
    await expect(remote.updatePipelineStage("e1", "stage-new", "owner-sarah")).rejects.toMatchObject({ record: "entry" });

    prisma.pipelineEntry.update.mockRejectedValueOnce(Object.assign(new Error("foreign key"), { code: "P2003" }));
    await expect(remote.updatePipelineStage("e1", "stage-unknown", "owner-sarah")).rejects.toMatchObject({ record: "stage" });

    prisma.pipelineEntry.update.mockRejectedValueOnce(Object.assign(new Error("foreign key"), { code: "P2003" }));
    await expect(remote.assignPipelineOwner("e1", "owner-unknown", "owner-sarah")).rejects.toMatchObject({ record: "owner" });

    // Any other error is passed on unchanged, and nothing is written to the audit log.
    const other = new Error("connection lost");
    prisma.pipelineEntry.update.mockRejectedValueOnce(other);
    await expect(remote.updatePipelineStage("e1", "stage-new", "owner-sarah")).rejects.toBe(other);
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});
