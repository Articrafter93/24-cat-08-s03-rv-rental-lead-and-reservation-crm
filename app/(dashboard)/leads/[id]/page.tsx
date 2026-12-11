import { notFound } from "next/navigation";
import { getLeadDetail, getPipelineBoardData, listOwners } from "@/lib/data";
import type { LeadDetail } from "@/lib/data/types";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { LeadTypeBadge } from "@/components/pipeline/LeadTypeBadge";
import { StageOwnerControls } from "@/components/pipeline/StageOwnerControls";

type FollowUpTimelineEvent = LeadDetail["followUps"][number];

export default async function LeadDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const contact = await getLeadDetail(id);
  if (!contact) notFound();

  const classification = contact.lead.classification;
  const currentEntry = contact.entries[0];
  // Stage + owner option lists for the interactive pipeline controls below.
  const [{ stages }, owners] = await Promise.all([getPipelineBoardData(), listOwners()]);
  const payload = contact.lead.rawPayload as {
    message?: string;
    transcript?: string;
    reservationDraft?: {
      dates?: string;
      groupSize?: number;
      rvType?: string;
      destination?: string;
      intentLevel?: string;
    } | null;
  };
  const reservation = payload.reservationDraft;
  const hasReservation =
    !!reservation && (reservation.dates || reservation.groupSize || reservation.rvType || reservation.destination);

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="font-serif text-3xl" style={{ color: "var(--color-neutral-950)" }}>
            {contact.name}
          </h1>
          <p className="mt-1 text-sm" style={{ color: "var(--color-neutral-400)" }}>
            {contact.email} {contact.phone ? `· ${contact.phone}` : ""}
          </p>
        </div>
        {classification && (
          <LeadTypeBadge type={classification.leadType as "hot" | "warm" | "nurture" | "incomplete" | "support" | "stalled"} />
        )}
      </div>

      {/* Lead classification */}
      {classification && (
        <div
          className="rounded-xl p-6"
          style={{ backgroundColor: "white", border: "1px solid var(--color-neutral-100)" }}
        >
          <h2 className="font-serif text-xl mb-4" style={{ color: "var(--color-neutral-950)" }}>
            Lead Classification
          </h2>
          <div className="grid grid-cols-2 gap-4">
            <Detail label="Lead Type" value={classification.leadType} />
            <Detail label="Urgency" value={classification.urgency} />
            <Detail label="Intent" value={classification.intent} />
            <Detail label="Booking Readiness" value={classification.bookingReadiness} />
          </div>
        </div>
      )}

      {/* Pipeline Status */}
      {currentEntry && (
        <div
          className="rounded-xl p-6"
          style={{ backgroundColor: "white", border: "1px solid var(--color-neutral-100)" }}
        >
          <h2 className="font-serif text-xl mb-4" style={{ color: "var(--color-neutral-950)" }}>
            Pipeline Status
          </h2>
          <div className="grid grid-cols-2 gap-4">
            <Detail label="Current Stage" value={currentEntry.stage.name} />
            <Detail label="Entered" value={formatDate(currentEntry.enteredAt)} />
            {currentEntry.stalledAt && (
              <Detail label="Stalled Since" value={formatDate(currentEntry.stalledAt)} />
            )}
            {currentEntry.dueAt && (
              <Detail label="Due Date" value={formatDate(currentEntry.dueAt)} />
            )}
            {currentEntry.owner && (
              <Detail label="Owner" value={`${currentEntry.owner.name} · ${currentEntry.owner.department}`} />
            )}
            {!currentEntry.owner && (
              <Detail label="Owner" value="Unassigned" />
            )}
            <Detail
              label="Next Action"
              value={
                currentEntry.stalledAt
                  ? "Manual intervention required"
                  : currentEntry.dueAt && new Date(currentEntry.dueAt) < new Date()
                  ? "Overdue — follow up immediately"
                  : "Await follow-up sequence"
              }
            />
          </div>
          <StageOwnerControls
            entryId={currentEntry.id}
            stages={stages.map((s) => ({ id: s.id, name: s.name }))}
            owners={owners.map((o) => ({ id: o.id, name: o.name, department: o.department }))}
            currentStageId={currentEntry.stageId}
            currentOwnerId={currentEntry.ownerId}
          />
        </div>
      )}

      {/* Follow-up Timeline */}
      {contact.followUps.length > 0 && (
        <div
          className="rounded-xl p-6"
          style={{ backgroundColor: "white", border: "1px solid var(--color-neutral-100)" }}
        >
          <h2 className="font-serif text-xl mb-4" style={{ color: "var(--color-neutral-950)" }}>
            Follow-up Timeline
          </h2>
          <div className="space-y-3">
            {contact.followUps.map((event: FollowUpTimelineEvent) => (
              <div key={event.id} className="flex items-center gap-3">
                <span
                  className="w-2 h-2 rounded-full flex-shrink-0"
                  style={{
                    // "sending" is a claimed step on its way out (lib/data/follow-up-claim.ts): neutral, like pending.
                    // "simulated" is a step that ran without emailing the lead (lib/email/lead-email-policy.ts).
                    backgroundColor: event.status === "sent" || event.status === "simulated"
                      ? "#16A34A"
                      : event.status === "pending" || event.status === "sending"
                      ? "var(--color-neutral-400)"
                      : "#DC2626",
                  }}
                />
                <div className="flex-1">
                  <span className="text-sm font-medium" style={{ color: "var(--color-neutral-950)" }}>
                    Step {event.step + 1} — {event.status}
                  </span>
                  <span className="text-xs ml-2" style={{ color: "var(--color-neutral-400)" }}>
                    {/* While "sending", sentAt holds the claim time, not a send time. */}
                    {event.status === "sending" && event.sentAt
                      ? `Sending since ${formatDateTime(event.sentAt)}`
                      : event.status === "simulated" && event.sentAt
                      ? `Simulated ${formatDateTime(event.sentAt)} (no email sent)`
                      : event.sentAt
                      ? `Sent ${formatDateTime(event.sentAt)}`
                      : `Scheduled ${formatDateTime(event.scheduledAt)}`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Reservation details — captured by the voice/chat agent */}
      {hasReservation && reservation && (
        <div
          className="rounded-xl p-6"
          style={{ backgroundColor: "white", border: "1px solid var(--color-neutral-100)" }}
        >
          <div className="flex items-center gap-2 mb-4">
            <span
              className="text-xs font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full"
              style={{ backgroundColor: "rgba(232,115,12,0.12)", color: "var(--color-brand-earth)" }}
            >
              Reservation Request
            </span>
          </div>
          <div className="grid grid-cols-2 gap-4">
            {reservation.dates && <Detail label="Travel Dates" value={reservation.dates} />}
            {reservation.groupSize != null && <Detail label="Group Size" value={String(reservation.groupSize)} />}
            {reservation.rvType && <Detail label="RV Type" value={reservation.rvType} />}
            {reservation.destination && <Detail label="Destination" value={reservation.destination} />}
            {reservation.intentLevel && <Detail label="Booking Intent" value={reservation.intentLevel} />}
          </div>
        </div>
      )}

      {/* Conversation transcript — voice/chat channels */}
      {payload.transcript && (
        <div
          className="rounded-xl p-6"
          style={{ backgroundColor: "white", border: "1px solid var(--color-neutral-100)" }}
        >
          <h2 className="font-serif text-xl mb-4" style={{ color: "var(--color-neutral-950)" }}>
            Conversation Transcript
          </h2>
          <pre
            className="text-xs whitespace-pre-wrap font-mono rounded-lg p-4"
            style={{ backgroundColor: "var(--color-neutral-50)", color: "var(--color-neutral-700)" }}
          >
            {payload.transcript}
          </pre>
        </div>
      )}

      {/* Source */}
      <div
        className="rounded-xl p-6"
        style={{ backgroundColor: "white", border: "1px solid var(--color-neutral-100)" }}
      >
        <h2 className="font-serif text-xl mb-4" style={{ color: "var(--color-neutral-950)" }}>
          {payload.transcript ? "Intake Summary" : "Original Message"}
        </h2>
        <p className="text-sm" style={{ color: "var(--color-neutral-700)" }}>
          Source: <span className="font-medium">{contact.lead.source}</span>
        </p>
        <p className="mt-2 text-sm" style={{ color: "var(--color-neutral-700)" }}>
          {payload.message ?? "No message"}
        </p>
      </div>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wider" style={{ color: "var(--color-neutral-400)" }}>
        {label}
      </p>
      <p className="mt-1 text-sm font-medium capitalize" style={{ color: "var(--color-neutral-950)" }}>
        {value.replace(/-/g, " ")}
      </p>
    </div>
  );
}
