import { randomUUID } from "crypto";
import type { Contact, Prisma } from "@prisma/client";
import { localStore } from "./local-store";
import { PipelineRecordNotFoundError } from "./errors";
import { internalAlertFor } from "./alerts";
import { classifyLead } from "@/lib/ai/classify";
import { sendConfirmationEmail, sendInternalAlert, sendFollowUpEmail } from "@/lib/email/resend";
import {
  COMPLETED_FOLLOW_UP_STATUSES,
  completedFollowUpStatus,
  leadEmailsEnabled,
} from "@/lib/email/lead-email-policy";
import { SEEDED_EXTERNAL_ID_PREFIX } from "@/lib/privacy/public-channel";
import { FOLLOW_UP_CLAIM_TIMEOUT_MS } from "./follow-up-claim";
import type {
  IngestLeadInput,
  IngestLeadResult,
  DashboardKPIs,
  PipelineBoardData,
  LeadDetail,
  AlertWithContact,
  ContactWithLeadSource,
  FollowUpOverview,
  StalledEntry,
  FollowUpProcessResult,
} from "./types";

export async function ingestLead(input: IngestLeadInput): Promise<IngestLeadResult> {
  const { name, email, phone, message, source, transcript, reservationDraft } = input;
  const now = new Date();

  let lead = localStore.leads.find((l) => l.externalId === input.externalId);
  if (!lead) {
    lead = {
      id: randomUUID(),
      externalId: input.externalId,
      source,
      rawPayload: { name, email, phone, message, transcript, reservationDraft } as Prisma.JsonValue,
      normalizedAt: now,
      createdAt: now,
    };
    localStore.leads.push(lead);
  } else {
    lead.normalizedAt = now;
  }

  let contact = localStore.contacts.find((c) => c.leadId === lead!.id);
  if (!contact) {
    contact = { id: randomUUID(), email, phone: phone ?? null, name, leadId: lead.id, createdAt: now, updatedAt: now };
    localStore.contacts.push(contact);
  } else {
    contact.name = name;
    contact.phone = phone ?? contact.phone;
    contact.updatedAt = now;
  }

  let classification = localStore.classifications.find((c) => c.leadId === lead!.id);
  if (!classification) {
    const result = await classifyLead({ message, source, name });
    classification = {
      id: randomUUID(),
      leadId: lead.id,
      leadType: result.leadType,
      urgency: result.urgency,
      intent: result.intent,
      bookingReadiness: result.bookingReadiness,
      rawResponse: JSON.stringify(result),
      createdAt: now,
    };
    localStore.classifications.push(classification);
  }

  const existingEntry = localStore.pipelineEntries.find((e) => e.contactId === contact!.id);
  if (!existingEntry) {
    const firstStage = localStore.pipelineStages.find((s) => s.order === 1);
    if (firstStage) {
      localStore.pipelineEntries.push({
        id: randomUUID(),
        contactId: contact.id,
        stageId: firstStage.id,
        ownerId: null,
        enteredAt: now,
        stalledAt: null,
        dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
    }

    const sequence = localStore.sequences.find((s) => s.leadType === (classification?.leadType ?? "warm"));
    if (sequence) {
      localStore.followUpEvents.push({
        id: randomUUID(),
        contactId: contact.id,
        sequenceId: sequence.id,
        step: 0,
        scheduledAt: now,
        sentAt: null,
        status: "pending",
      });
    }

    if (leadEmailsEnabled()) await sendConfirmationEmail(email, name).catch(() => null);

    const alert = internalAlertFor(classification, name, email);
    if (alert) {
      localStore.alerts.push({
        id: randomUUID(),
        contactId: contact.id,
        type: alert.type,
        message: alert.message,
        seenAt: null,
        createdAt: now,
      });
      // The operator email is written for a hot lead ("[HOT LEAD] …"), so only a hot lead sends it.
      if (alert.type === "hot-lead") {
        await sendInternalAlert(process.env.DEMO_USER_EMAIL ?? "demo@example.com", name, "hot", contact.id).catch(
          () => null
        );
      }
    }

    localStore.auditLogs.push({
      id: randomUUID(),
      entityType: "Lead",
      entityId: lead.id,
      action: "created",
      actorId: null,
      createdAt: now,
    });
  }

  return { lead, contact, classification };
}

export async function updatePipelineStage(entryId: string, stageId: string, actorId: string) {
  const entry = localStore.pipelineEntries.find((e) => e.id === entryId);
  if (!entry) throw new PipelineRecordNotFoundError("entry");
  // An unknown stage would drop the lead off every column of the board.
  if (!localStore.pipelineStages.some((s) => s.id === stageId)) throw new PipelineRecordNotFoundError("stage");
  entry.stageId = stageId;
  localStore.auditLogs.push({
    id: randomUUID(),
    entityType: "PipelineEntry",
    entityId: entryId,
    action: "stage_changed",
    actorId,
    createdAt: new Date(),
  });
  return entry;
}

export async function assignPipelineOwner(entryId: string, ownerId: string, actorId: string) {
  const entry = localStore.pipelineEntries.find((e) => e.id === entryId);
  if (!entry) throw new PipelineRecordNotFoundError("entry");
  if (!localStore.owners.some((o) => o.id === ownerId)) throw new PipelineRecordNotFoundError("owner");
  entry.ownerId = ownerId;
  localStore.auditLogs.push({
    id: randomUUID(),
    entityType: "PipelineEntry",
    entityId: entryId,
    action: "owner_assigned",
    actorId,
    createdAt: new Date(),
  });
  return entry;
}

export async function markAlertSeen(alertId: string) {
  const alert = localStore.alerts.find((a) => a.id === alertId);
  if (!alert) throw new Error("Alert not found");
  alert.seenAt = new Date();
}

export async function getDashboardKPIs(): Promise<DashboardKPIs> {
  const totalLeads = localStore.leads.length;
  const hotLeads = localStore.classifications.filter((c) => c.leadType === "hot").length;
  const stalledLeads = localStore.pipelineEntries.filter((e) => e.stalledAt !== null).length;
  const completed: readonly string[] = COMPLETED_FOLLOW_UP_STATUSES;
  const sentFollowUps = localStore.followUpEvents.filter((e) => completed.includes(e.status)).length;
  const totalFollowUps = localStore.followUpEvents.length;
  const completionRate = totalFollowUps > 0 ? Math.round((sentFollowUps / totalFollowUps) * 100) : 0;
  return { totalLeads, hotLeads, stalledLeads, completionRate };
}

export async function getFirstLeadId(): Promise<string | null> {
  const sorted = [...localStore.contacts].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return sorted[0]?.id ?? null;
}

export async function getPipelineBoardData(): Promise<PipelineBoardData> {
  const stages = [...localStore.pipelineStages].sort((a, b) => a.order - b.order);
  const entries = localStore.pipelineEntries.map((entry) => {
    const contact = localStore.contacts.find((c) => c.id === entry.contactId)!;
    const lead = localStore.leads.find((l) => l.id === contact.leadId)!;
    const classification = localStore.classifications.find((c) => c.leadId === lead.id) ?? null;
    const stage = localStore.pipelineStages.find((s) => s.id === entry.stageId)!;
    return { ...entry, stage, contact: { ...contact, lead: { ...lead, classification } } };
  });
  return { stages, entries };
}

export async function getLeadDetail(contactId: string): Promise<LeadDetail | null> {
  const contact = localStore.contacts.find((c) => c.id === contactId);
  if (!contact) return null;
  const lead = localStore.leads.find((l) => l.id === contact.leadId)!;
  const classification = localStore.classifications.find((c) => c.leadId === lead.id) ?? null;
  const entries = localStore.pipelineEntries
    .filter((e) => e.contactId === contactId)
    .map((e) => ({
      ...e,
      stage: localStore.pipelineStages.find((s) => s.id === e.stageId)!,
      owner: localStore.owners.find((o) => o.id === e.ownerId) ?? null,
    }));
  const followUps = localStore.followUpEvents
    .filter((f) => f.contactId === contactId)
    .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime())
    .map((f) => ({ ...f, sequence: localStore.sequences.find((s) => s.id === f.sequenceId)! }));
  const alerts = localStore.alerts
    .filter((a) => a.contactId === contactId)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  return { ...contact, lead: { ...lead, classification }, entries, followUps, alerts };
}

// Same shape as the Prisma include { lead: { select: { source: true, externalId: true } } }.
function withLeadSource(contact: Contact): ContactWithLeadSource {
  const lead = localStore.leads.find((l) => l.id === contact.leadId);
  return { ...contact, lead: { source: lead?.source ?? "", externalId: lead?.externalId ?? "" } };
}

export async function getAlertsFeed(): Promise<AlertWithContact[]> {
  return [...localStore.alerts]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 50)
    .map((a) => ({ ...a, contact: withLeadSource(localStore.contacts.find((c) => c.id === a.contactId)!) }));
}

export async function getFollowUpOverview(): Promise<FollowUpOverview> {
  const sequences = localStore.sequences;
  const now = new Date();
  const activeEvents = localStore.followUpEvents
    .filter((e) => e.status === "pending")
    .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime())
    .slice(0, 50)
    .map((e) => ({
      ...e,
      contact: withLeadSource(localStore.contacts.find((c) => c.id === e.contactId)!),
      sequence: localStore.sequences.find((s) => s.id === e.sequenceId)!,
    }));
  void now;
  return { sequences, activeEvents };
}

export async function getStalledEntries(): Promise<StalledEntry[]> {
  return localStore.pipelineEntries
    .filter((e) => e.stalledAt !== null)
    .sort((a, b) => (a.stalledAt?.getTime() ?? 0) - (b.stalledAt?.getTime() ?? 0))
    .map((e) => {
      const contact = localStore.contacts.find((c) => c.id === e.contactId)!;
      const lead = localStore.leads.find((l) => l.id === contact.leadId)!;
      const classification = localStore.classifications.find((c) => c.leadId === lead.id) ?? null;
      return {
        ...e,
        stage: localStore.pipelineStages.find((s) => s.id === e.stageId)!,
        contact: { ...contact, lead: { ...lead, classification } },
      };
    });
}

export async function processFollowUpEvents(): Promise<FollowUpProcessResult> {
  const now = new Date();
  const staleClaimBefore = new Date(now.getTime() - FOLLOW_UP_CLAIM_TIMEOUT_MS);
  // Same rule as the Prisma implementation: while "sending", sentAt holds the claim time, and a
  // claim older than FOLLOW_UP_CLAIM_TIMEOUT_MS is abandoned and can be taken again.
  const isClaimable = (e: { status: string; sentAt: Date | null }) =>
    e.status === "pending" || (e.status === "sending" && e.sentAt !== null && e.sentAt < staleClaimBefore);
  const pending = localStore.followUpEvents
    .filter((e) => (e.status === "pending" && e.scheduledAt <= now) || (e.status === "sending" && isClaimable(e)))
    .slice(0, 50);

  let processed = 0;
  let errors = 0;

  for (const event of pending) {
    try {
      const sequence = localStore.sequences.find((s) => s.id === event.sequenceId);
      const contact = localStore.contacts.find((c) => c.id === event.contactId);
      if (!sequence || !contact) continue;

      const steps = sequence.steps as Array<{ step: number; subject: string; delayMinutes?: number }>;
      const stepConfig = steps.find((s) => s.step === event.step);
      if (!stepConfig) continue;

      // Check and claim synchronously, before the first await: a run that overlaps this one in the
      // same instance skips the event instead of sending the same step twice.
      if (!isClaimable(event)) continue;
      event.status = "sending";
      event.sentAt = new Date();

      // With lead emails off (lib/email/lead-email-policy.ts) the step is recorded as "simulated".
      if (leadEmailsEnabled()) {
        try {
          const sent = await sendFollowUpEmail(
            contact.email,
            contact.name,
            stepConfig.subject,
            `Hi ${contact.name},\n\nThis is a follow-up from RV Corp regarding your rental inquiry.\n\nBest,\nThe RV Corp Team`,
            // Resend drops a repeated send with the same key, so a retried step is not emailed twice.
            `follow-up-${event.id}`
          );
          // Resend reports failures in the result instead of throwing.
          if (sent?.error) throw new Error(`Follow-up email failed: ${sent.error.name}`);
        } catch (error) {
          // Release the claim so the next run retries this step.
          event.status = "pending";
          event.sentAt = null;
          throw error;
        }
      }

      const completedStatus = completedFollowUpStatus();
      event.status = completedStatus;
      event.sentAt = new Date();

      const nextStep = steps.find((s) => s.step === event.step + 1);
      if (nextStep) {
        const delay = (nextStep as unknown as { delayMinutes?: number }).delayMinutes ?? 0;
        localStore.followUpEvents.push({
          id: randomUUID(),
          contactId: event.contactId,
          sequenceId: event.sequenceId,
          step: event.step + 1,
          scheduledAt: new Date(Date.now() + delay * 60 * 1000),
          sentAt: null,
          status: "pending",
        });
      }

      localStore.auditLogs.push({
        id: randomUUID(),
        entityType: "FollowUpEvent",
        entityId: event.id,
        action: completedStatus,
        actorId: null,
        createdAt: new Date(),
      });

      processed += 1;
    } catch {
      errors += 1;
    }
  }

  const stalledCutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  let stalledMarked = 0;
  for (const entry of localStore.pipelineEntries) {
    if (!entry.stalledAt && entry.dueAt && entry.dueAt < stalledCutoff) {
      entry.stalledAt = new Date();
      stalledMarked += 1;
    }
  }

  return { processed, errors, stalledMarked };
}

// Same rule as the Prisma implementation: visitor-typed leads created before the cutoff go, with
// everything that hangs off them; the seeded "demo-" leads stay.
export async function purgeVisitorLeads(createdBefore: Date): Promise<number> {
  const leadIds = new Set(
    localStore.leads
      .filter((lead) => lead.createdAt < createdBefore && !lead.externalId.startsWith(SEEDED_EXTERNAL_ID_PREFIX))
      .map((lead) => lead.id)
  );
  if (leadIds.size === 0) return 0;

  const contactIds = new Set(localStore.contacts.filter((c) => leadIds.has(c.leadId)).map((c) => c.id));
  const auditedIds = new Set([
    ...leadIds,
    ...contactIds,
    ...localStore.pipelineEntries.filter((e) => contactIds.has(e.contactId)).map((e) => e.id),
    ...localStore.followUpEvents.filter((e) => contactIds.has(e.contactId)).map((e) => e.id),
  ]);

  localStore.followUpEvents = localStore.followUpEvents.filter((e) => !contactIds.has(e.contactId));
  localStore.alerts = localStore.alerts.filter((a) => !contactIds.has(a.contactId));
  localStore.pipelineEntries = localStore.pipelineEntries.filter((e) => !contactIds.has(e.contactId));
  localStore.auditLogs = localStore.auditLogs.filter((a) => !auditedIds.has(a.entityId));
  localStore.contacts = localStore.contacts.filter((c) => !contactIds.has(c.id));
  localStore.classifications = localStore.classifications.filter((c) => !leadIds.has(c.leadId));
  localStore.leads = localStore.leads.filter((lead) => !leadIds.has(lead.id));
  return leadIds.size;
}

export async function listOwners() {
  return localStore.owners;
}
