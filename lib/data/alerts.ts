// The internal alert a new lead raises for the team, if any. Both data modes (lib/data/local.ts and
// lib/data/prisma.ts) call this, so they never disagree on which leads alert someone.
//
// Two leads need a person right away: a hot booking, and a support request with high urgency. The
// rule-based classifier gives high urgency to support only for a breakdown with an urgent word
// ("our RV broke down, it's urgent", lib/ai/classify.ts); the optional model may set it on its
// own judgment. The message keeps the
// "Name (email)" shape the dashboard already masks for visitor-entered leads (lib/data/index.ts).

export type InternalAlertType = "hot-lead" | "urgent-support";

export interface InternalAlertDraft {
  type: InternalAlertType;
  message: string;
}

export function internalAlertFor(
  classification: { leadType: string; urgency: string } | null | undefined,
  name: string,
  email: string,
): InternalAlertDraft | null {
  if (classification?.leadType === "hot") {
    return { type: "hot-lead", message: `Hot lead: ${name} (${email}) — urgent booking intent` };
  }
  if (classification?.leadType === "support" && classification.urgency === "high") {
    return { type: "urgent-support", message: `Urgent support: ${name} (${email}) — urgent support request` };
  }
  return null;
}
