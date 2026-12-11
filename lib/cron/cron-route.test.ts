import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The daily run (GET /api/cron/follow-up): the visitor-lead purge must run, to the end, even when the
// follow-up step fails. The data layer and error reporting are mocked.
const data = vi.hoisted(() => ({
  purgeVisitorLeads: vi.fn<(cutoff: Date) => Promise<number>>(),
  processFollowUpEvents: vi.fn<() => Promise<{ processed: number; errors: number; stalledMarked: number }>>(),
}));
vi.mock("@/lib/data", () => data);
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

const { GET } = await import("@/app/api/cron/follow-up/route");

const SECRET = "cron-test-secret-0123456789abcdef";
function cronRequest(authorization?: string) {
  return new NextRequest("http://localhost/api/cron/follow-up", {
    headers: authorization ? { authorization } : {},
  });
}

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  data.purgeVisitorLeads.mockReset();
  data.processFollowUpEvents.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/cron/follow-up", () => {
  it("refuses a call without the cron secret and touches nothing", async () => {
    expect((await GET(cronRequest())).status).toBe(401);
    expect(data.purgeVisitorLeads).not.toHaveBeenCalled();
  });

  it("purges in batches until a call comes back short, then runs the follow-ups", async () => {
    data.purgeVisitorLeads.mockResolvedValueOnce(100).mockResolvedValueOnce(100).mockResolvedValueOnce(3);
    data.processFollowUpEvents.mockResolvedValue({ processed: 2, errors: 0, stalledMarked: 0 });

    const response = await GET(cronRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; purgedVisitorLeads: number };
    expect(body.ok).toBe(true);
    expect(body.purgedVisitorLeads).toBe(203);
    expect(data.purgeVisitorLeads).toHaveBeenCalledTimes(3);
    expect(data.processFollowUpEvents).toHaveBeenCalledTimes(1);
  });

  it("stops after 20 purge calls in one run, so a backlog cannot outlast the function", async () => {
    data.purgeVisitorLeads.mockResolvedValue(100);
    data.processFollowUpEvents.mockResolvedValue({ processed: 0, errors: 0, stalledMarked: 0 });

    const response = await GET(cronRequest(`Bearer ${SECRET}`));
    expect(data.purgeVisitorLeads).toHaveBeenCalledTimes(20);
    expect(((await response.json()) as { purgedVisitorLeads: number }).purgedVisitorLeads).toBe(2000);
  });

  it("still purges when the follow-up step fails, and reports the run as failed", async () => {
    data.purgeVisitorLeads.mockResolvedValue(2);
    data.processFollowUpEvents.mockRejectedValue(new Error("follow-up failed"));

    const response = await GET(cronRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(500);
    const body = (await response.json()) as { ok: boolean; purgedVisitorLeads: number; purgeFailed: boolean };
    expect(body).toMatchObject({ ok: false, purgedVisitorLeads: 2, purgeFailed: false });
  });

  it("runs the follow-ups even when the purge fails", async () => {
    data.purgeVisitorLeads.mockRejectedValue(new Error("purge failed"));
    data.processFollowUpEvents.mockResolvedValue({ processed: 0, errors: 0, stalledMarked: 0 });

    const response = await GET(cronRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(500);
    expect(data.processFollowUpEvents).toHaveBeenCalledTimes(1);
  });
});
