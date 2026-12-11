// Emails to a lead's own address (the confirmation and the follow-up steps) are off unless a
// deployment opts in with LEAD_EMAILS_ENABLED=true. The public site never opts in: anyone can type
// any address into /voice or /intake, so an email there would reach a third party who never asked
// for it. With emails off, follow-up steps still run on schedule and are recorded as "simulated"
// instead of "sent". Internal alerts to the operator are not affected.
export function leadEmailsEnabled(): boolean {
  return process.env.LEAD_EMAILS_ENABLED === "true";
}

// A follow-up step that ran: emailed ("sent") or recorded without an email ("simulated").
export const COMPLETED_FOLLOW_UP_STATUSES = ["sent", "simulated"] as const;

export function completedFollowUpStatus(): (typeof COMPLETED_FOLLOW_UP_STATUSES)[number] {
  return leadEmailsEnabled() ? "sent" : "simulated";
}
