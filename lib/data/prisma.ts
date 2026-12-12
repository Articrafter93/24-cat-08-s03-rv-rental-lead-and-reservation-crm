import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma/client";
import { classifyLead } from "@/lib/ai/classify";
import { sendConfirmationEmail, sendInternalAlert, sendFollowUpEmail } from "@/lib/email/resend";
import {
  COMPLETED_FOLLOW_UP_STATUSES,
  completedFollowUpStatus,
  leadEmailsEnabled,
} from "@/lib/email/lead-email-policy";
import { SEEDED_EXTERNAL_ID_PREFIX } from "@/lib/privacy/public-channel";
import { FOLLOW_UP_CLAIM_TIMEOUT_MS } from "./follow-up-claim";
import { PipelineRecordNotFoundError } from "./errors";
import { internalAlertFor } from "./alerts";
import { VISITOR_LEAD_PURGE_BATCH } from "./retention";
import type {
  IngestLeadInput,
  IngestLeadResult,
  DashboardKPIs,
  PipelineBoardData,
  LeadDetail,
  AlertWithContact,
  FollowUpOverview,
  StalledEntry,
  FollowUpProcessResult,
} from "./types";

// DATA_SOURCE_MODE=supabase implementation. It exposes the same functions as the in-memory store
// (./local.ts), and ./index.ts picks one, so route handlers and pages call one surface whichever
// mode is active.

export async function ingestLead(input: IngestLeadInput): Promise<IngestLeadResult> {
  const { externalId, source, name, email, phone, message, transcript, reservationDraft } = input;

  const lead = await prisma.lead.upsert({
    where: { externalId },
    update: { normalizedAt: new Date() },
    create: {
      externalId,
      source,
      rawPayload: { name, email, phone, message, transcript, reservationDraft } as Prisma.InputJsonValue,
      normalizedAt: new Date(),
    },
  });

  const contact = await prisma.contact.upsert({
    where: { leadId: lead.id },
    update: { name, phone: phone ?? undefined },
    create: { leadId: lead.id, name, email, phone: phone ?? undefined },
  });

  let classification = await prisma.aiClassification.findUnique({ where: { leadId: lead.id } });
  if (!classification) {
    const result = await classifyLead({ message, source, name });
    classification = await prisma.aiClassification.create({
      data: {
        leadId: lead.id,
        leadType: result.leadType,
        urgency: result.urgency,
        intent: result.intent,
        bookingReadiness: result.bookingReadiness,
        rawResponse: JSON.stringify(result),
      },
    });
  }

  const existingEntry = await prisma.pipelineEntry.findFirst({ where: { contactId: contact.id } });
  if (!existingEntry) {
    const firstStage = await prisma.pipelineStage.findFirst({ where: { order: 1 } });
    if (firstStage) {
      await prisma.pipelineEntry.create({
        data: { contactId: contact.id, stageId: firstStage.id, dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
      });
    }

    const sequence = await prisma.followUpSequence.findUnique({
      where: { leadType: classification?.leadType ?? "warm" },
    });
    if (sequence) {
      await prisma.followUpEvent.create({
        data: { contactId: contact.id, sequenceId: sequence.id, step: 0, scheduledAt: new Date(), status: "pending" },
      });
    }

    if (leadEmailsEnabled()) await sendConfirmationEmail(email, name).catch(() => null);

    const alert = internalAlertFor(classification, name, email);
    if (alert) {
      await prisma.internalAlert.create({
        data: { contactId: contact.id, type: alert.type, message: alert.message },
      });
      // The operator email is written for a hot lead ("[HOT LEAD] …"), so only a hot lead sends it.
      if (alert.type === "hot-lead") {
        await sendInternalAlert(process.env.DEMO_USER_EMAIL ?? "demo@example.com", name, "hot", contact.id).catch(
          () => null
        );
      }
    }

    await prisma.auditLog.create({ data: { entityType: "Lead", entityId: lead.id, action: "created" } });
  }

  return { lead, contact, classification };
}

// Prisma reports a missing entry as P2025 and a stage or owner that does not exist as P2003 (the foreign
// key). Both become PipelineRecordNotFoundError; any other error is passed on as it is.
function notFoundFrom(error: unknown, foreignRecord: "stage" | "owner"): unknown {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "P2025") return new PipelineRecordNotFoundError("entry");
  if (code === "P2003") return new PipelineRecordNotFoundError(foreignRecord);
  return error;
}

export async function updatePipelineStage(entryId: string, stageId: string, actorId: string) {
  const entry = await prisma.pipelineEntry
    .update({ where: { id: entryId }, data: { stageId }, include: { stage: true } })
    .catch((error: unknown) => {
      throw notFoundFrom(error, "stage");
    });
  await prisma.auditLog.create({
    data: { entityType: "PipelineEntry", entityId: entryId, action: "stage_changed", actorId },
  });
  return entry;
}

export async function assignPipelineOwner(entryId: string, ownerId: string, actorId: string) {
  const entry = await prisma.pipelineEntry.update({ where: { id: entryId }, data: { ownerId } }).catch((error: unknown) => {
    throw notFoundFrom(error, "owner");
  });
  await prisma.auditLog.create({
    data: { entityType: "PipelineEntry", entityId: entryId, action: "owner_assigned", actorId },
  });
  return entry;
}

export async function markAlertSeen(alertId: string) {
  await prisma.internalAlert.update({ where: { id: alertId }, data: { seenAt: new Date() } });
}

export async function getDashboardKPIs(): Promise<DashboardKPIs> {
  const [totalLeads, hotLeads, stalledLeads, sentFollowUps, totalFollowUps] = await Promise.all([
    prisma.lead.count(),
    prisma.aiClassification.count({ where: { leadType: "hot" } }),
    prisma.pipelineEntry.count({ where: { stalledAt: { not: null } } }),
    prisma.followUpEvent.count({ where: { status: { in: [...COMPLETED_FOLLOW_UP_STATUSES] } } }),
    prisma.followUpEvent.count(),
  ]);
  const completionRate = totalFollowUps > 0 ? Math.round((sentFollowUps / totalFollowUps) * 100) : 0;
  return { totalLeads, hotLeads, stalledLeads, completionRate };
}

export async function getFirstLeadId(): Promise<string | null> {
  const contact = await prisma.contact.findFirst({ orderBy: { createdAt: "asc" } });
  return contact?.id ?? null;
}

export async function getPipelineBoardData(): Promise<PipelineBoardData> {
  const [stages, entries] = await Promise.all([
    prisma.pipelineStage.findMany({ orderBy: { order: "asc" } }),
    prisma.pipelineEntry.findMany({
      include: { contact: { include: { lead: { include: { classification: true } } } }, stage: true },
    }),
  ]);
  return { stages, entries };
}

export async function getLeadDetail(contactId: string): Promise<LeadDetail | null> {
  return prisma.contact.findUnique({
    where: { id: contactId },
    include: {
      lead: { include: { classification: true } },
      entries: { include: { stage: true, owner: true } },
      followUps: { include: { sequence: true }, orderBy: { scheduledAt: "asc" } },
      alerts: { orderBy: { createdAt: "desc" } },
    },
  });
}

export async function getAlertsFeed(): Promise<AlertWithContact[]> {
  return prisma.internalAlert.findMany({
    include: { contact: { include: { lead: { select: { source: true, externalId: true } } } } },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

export async function getFollowUpOverview(): Promise<FollowUpOverview> {
  const [sequences, activeEvents] = await Promise.all([
    prisma.followUpSequence.findMany(),
    prisma.followUpEvent.findMany({
      where: { status: "pending" },
      include: { contact: { include: { lead: { select: { source: true, externalId: true } } } }, sequence: true },
      orderBy: { scheduledAt: "asc" },
      take: 50,
    }),
  ]);
  return { sequences, activeEvents };
}

export async function getStalledEntries(): Promise<StalledEntry[]> {
  return prisma.pipelineEntry.findMany({
    where: { stalledAt: { not: null } },
    include: { contact: { include: { lead: { include: { classification: true } } } }, stage: true },
    orderBy: { stalledAt: "asc" },
  });
}

export async function processFollowUpEvents(): Promise<FollowUpProcessResult> {
  const now = new Date();
  const staleClaimBefore = new Date(now.getTime() - FOLLOW_UP_CLAIM_TIMEOUT_MS);
  // Due steps, plus steps whose claim was abandoned (a run that died between claiming and finishing).
  const claimable: Prisma.FollowUpEventWhereInput[] = [
    { status: "pending" },
    { status: "sending", sentAt: { lt: staleClaimBefore } },
  ];
  const dueEvents = await prisma.followUpEvent.findMany({
    where: { OR: [{ status: "pending", scheduledAt: { lte: now } }, claimable[1]] },
    include: { contact: true, sequence: true },
    take: 50,
  });

  const results = await Promise.allSettled(
    dueEvents.map(async (event) => {
      const steps = event.sequence.steps as Array<{ step: number; subject: string; template: string }>;
      const stepConfig = steps.find((s) => s.step === event.step);
      if (!stepConfig) return false;

      // Claim the event before sending. If two cron runs overlap, only the one that moves it to
      // "sending" sends the email. While "sending", sentAt holds the claim time, so an abandoned
      // claim can be taken again after FOLLOW_UP_CLAIM_TIMEOUT_MS.
      const claim = await prisma.followUpEvent.updateMany({
        where: { id: event.id, OR: claimable },
        data: { status: "sending", sentAt: new Date() },
      });
      if (claim.count === 0) return false;

      // With lead emails off (lib/email/lead-email-policy.ts) the step is recorded as "simulated".
      if (leadEmailsEnabled()) {
        try {
          const sent = await sendFollowUpEmail(
            event.contact.email,
            event.contact.name,
            stepConfig.subject,
            `Hi ${event.contact.name},\n\nThis is a follow-up from RV Corp regarding your rental inquiry.\n\nBest,\nThe RV Corp Team`,
            // Resend drops a repeated send with the same key, so a retried step is not emailed twice.
            `follow-up-${event.id}`
          );
          // Resend reports failures in the result instead of throwing.
          if (sent?.error) throw new Error(`Follow-up email failed: ${sent.error.name}`);
        } catch (error) {
          // Release the claim so the next run retries this step. If the release itself fails, the
          // claim times out instead, and the original error is the one reported.
          try {
            await prisma.followUpEvent.update({ where: { id: event.id }, data: { status: "pending", sentAt: null } });
          } catch (releaseError) {
            console.error("[follow-up] could not release a claim", releaseError instanceof Error ? releaseError.name : "unknown");
          }
          throw error;
        }
      }

      const completedStatus = completedFollowUpStatus();
      await prisma.followUpEvent.update({ where: { id: event.id }, data: { status: completedStatus, sentAt: new Date() } });

      const nextStep = steps.find((s) => s.step === event.step + 1);
      if (nextStep) {
        const delay = (nextStep as unknown as { delayMinutes?: number }).delayMinutes ?? 0;
        await prisma.followUpEvent.create({
          data: {
            contactId: event.contactId,
            sequenceId: event.sequenceId,
            step: event.step + 1,
            scheduledAt: new Date(Date.now() + delay * 60 * 1000),
            status: "pending",
          },
        });
      }

      await prisma.auditLog.create({ data: { entityType: "FollowUpEvent", entityId: event.id, action: completedStatus } });
      return true;
    })
  );

  const stalled = await prisma.pipelineEntry.updateMany({
    where: { stalledAt: null, dueAt: { lt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) } },
    data: { stalledAt: new Date() },
  });

  return {
    // Steps this run actually sent: skipped or already-claimed events do not count.
    processed: results.filter((r) => r.status === "fulfilled" && r.value === true).length,
    errors: results.filter((r) => r.status === "rejected").length,
    stalledMarked: stalled.count,
  };
}

// Deletes the leads that visitors typed (not the seeded "demo-" ones) created before the cutoff,
// with everything that hangs off them. Every foreign key in this schema is ON DELETE RESTRICT, so the
// children go first, all in one transaction. At most VISITOR_LEAD_PURGE_BATCH leads per call; the
// daily run calls again while a call comes back full.
export async function purgeVisitorLeads(createdBefore: Date): Promise<number> {
  const leads = await prisma.lead.findMany({
    where: { createdAt: { lt: createdBefore }, NOT: { externalId: { startsWith: SEEDED_EXTERNAL_ID_PREFIX } } },
    select: { id: true },
    take: VISITOR_LEAD_PURGE_BATCH,
  });
  const leadIds = leads.map((lead) => lead.id);
  if (leadIds.length === 0) return 0;

  const contacts = await prisma.contact.findMany({ where: { leadId: { in: leadIds } }, select: { id: true } });
  const contactIds = contacts.map((contact) => contact.id);
  const [entries, events] = await Promise.all([
    prisma.pipelineEntry.findMany({ where: { contactId: { in: contactIds } }, select: { id: true } }),
    prisma.followUpEvent.findMany({ where: { contactId: { in: contactIds } }, select: { id: true } }),
  ]);
  // Audit rows point at their entity by id only, with no foreign key.
  const auditedIds = [...leadIds, ...contactIds, ...entries.map((e) => e.id), ...events.map((e) => e.id)];

  await prisma.$transaction([
    prisma.followUpEvent.deleteMany({ where: { contactId: { in: contactIds } } }),
    prisma.internalAlert.deleteMany({ where: { contactId: { in: contactIds } } }),
    prisma.pipelineEntry.deleteMany({ where: { contactId: { in: contactIds } } }),
    prisma.auditLog.deleteMany({ where: { entityId: { in: auditedIds } } }),
    prisma.contact.deleteMany({ where: { id: { in: contactIds } } }),
    prisma.aiClassification.deleteMany({ where: { leadId: { in: leadIds } } }),
    prisma.lead.deleteMany({ where: { id: { in: leadIds } } }),
  ]);
  return leadIds.length;
}

export async function listOwners() {
  return prisma.owner.findMany();
}
