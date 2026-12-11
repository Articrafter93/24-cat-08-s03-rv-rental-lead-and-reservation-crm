import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

// Request-contract tests for PATCH /api/pipeline/[id]/stage and /owner. The signed-in account and
// the data layer are mocked, so only the request handling is under test.
vi.mock("@/lib/auth/current-account", () => ({
  getCurrentAccount: vi.fn(async () => ({ id: "owner-sarah" })),
}));
vi.mock("@/lib/data", () => ({
  updatePipelineStage: vi.fn(async () => ({ id: "entry-1" })),
  assignPipelineOwner: vi.fn(async () => ({ id: "entry-1" })),
}));

const stage = await import("@/app/api/pipeline/[id]/stage/route");
const owner = await import("@/app/api/pipeline/[id]/owner/route");

function patch(path: string, body: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

const params = { params: Promise.resolve({ id: "entry-1" }) };

describe("pipeline PATCH routes", () => {
  it("answer 400, not 500, to a body that is not valid JSON", async () => {
    expect((await stage.PATCH(patch("/api/pipeline/entry-1/stage", "{not json"), params)).status).toBe(400);
    expect((await owner.PATCH(patch("/api/pipeline/entry-1/owner", "{not json"), params)).status).toBe(400);
  });

  it("answer 404, not 500, when the entry, stage or owner does not exist", async () => {
    const { PipelineRecordNotFoundError } = await import("@/lib/data/errors");
    const data = await import("@/lib/data");
    // Each rejection is queued right before its call, so a failure here cannot leak into the next test.
    vi.mocked(data.updatePipelineStage).mockRejectedValueOnce(new PipelineRecordNotFoundError("stage"));
    const moved = await stage.PATCH(patch("/api/pipeline/entry-1/stage", JSON.stringify({ stageId: "stage-old" })), params);
    expect(moved.status).toBe(404);
    vi.mocked(data.assignPipelineOwner).mockRejectedValueOnce(new PipelineRecordNotFoundError("owner"));
    const assigned = await owner.PATCH(patch("/api/pipeline/entry-1/owner", JSON.stringify({ ownerId: "owner-x" })), params);
    expect(assigned.status).toBe(404);
  });

  it("still accept a well-formed body", async () => {
    const moved = await stage.PATCH(patch("/api/pipeline/entry-1/stage", JSON.stringify({ stageId: "stage-2" })), params);
    expect(moved.status).toBe(200);
    const assigned = await owner.PATCH(patch("/api/pipeline/entry-1/owner", JSON.stringify({ ownerId: "owner-mike" })), params);
    expect(assigned.status).toBe(200);
  });
});
