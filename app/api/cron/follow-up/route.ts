import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { processFollowUpEvents, purgeVisitorLeads } from "@/lib/data";
import { VISITOR_LEAD_PURGE_BATCH, visitorLeadCutoff } from "@/lib/data/retention";
import { isAuthorizedCronRequest } from "@/lib/cron/authorize";

export const runtime = "nodejs";
export const maxDuration = 60;

// Upper bound on purge calls per run, so a backlog can never hold the function past maxDuration.
// 20 calls of VISITOR_LEAD_PURGE_BATCH cover far more than a day of visitor leads.
const MAX_PURGE_CALLS = 20;

export async function GET(request: NextRequest) {
  // Only Vercel Cron, with the configured CRON_SECRET, may trigger the daily run.
  if (!isAuthorizedCronRequest(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // First, delete the leads visitors typed more than a day ago (lib/data/retention.ts). It runs on its
  // own, before the follow-ups, so a failure there can never leave visitor data in place.
  let purgedVisitorLeads = 0;
  let purgeFailed = false;
  try {
    const cutoff = visitorLeadCutoff();
    for (let call = 0; call < MAX_PURGE_CALLS; call++) {
      const purged = await purgeVisitorLeads(cutoff);
      purgedVisitorLeads += purged;
      if (purged < VISITOR_LEAD_PURGE_BATCH) break;
    }
  } catch (error) {
    purgeFailed = true;
    Sentry.captureException(error);
  }

  let followUps: Awaited<ReturnType<typeof processFollowUpEvents>> | null = null;
  try {
    followUps = await processFollowUpEvents();
  } catch (error) {
    Sentry.captureException(error);
  }

  const ok = !purgeFailed && followUps !== null;
  // A failed step answers 500, so the run shows up as failed in Vercel's cron log.
  return NextResponse.json(
    {
      ok,
      purgedVisitorLeads,
      purgeFailed,
      followUps,
      timestamp: new Date().toISOString(),
    },
    { status: ok ? 200 : 500 },
  );
}
