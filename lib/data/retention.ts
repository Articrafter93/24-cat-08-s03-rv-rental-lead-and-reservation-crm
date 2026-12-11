// Leads typed by visitors (see lib/privacy/public-channel.ts) are deleted once they are older than
// this, by the daily cron. The seeded leads stay. The public site invites anyone to create a lead, so
// without a limit their contact details would pile up for good; a day is enough to walk through the
// whole flow (create a lead, see it in the pipeline, open its detail) and come back later.
export const VISITOR_LEAD_RETENTION_MS = 24 * 60 * 60 * 1000;

// The database purge deletes at most this many leads per call, in one transaction; the daily run
// calls it again while a call comes back full (app/api/cron/follow-up/route.ts).
export const VISITOR_LEAD_PURGE_BATCH = 100;

export function visitorLeadCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - VISITOR_LEAD_RETENTION_MS);
}
