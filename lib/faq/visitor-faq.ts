import { z } from "zod";
import { FAQ_CATEGORIES, type FaqEntry } from "./types";

// A visitor's own copy of the knowledge base. The /knowledge editor keeps it in that browser's
// localStorage, and the voice panel sends it with each turn, so the agent answers that visitor from
// their edits and nobody else ever sees them. The shared base in lib/faq/store.ts is never written:
// on a public site, a shared editable FAQ would let one visitor put false prices or policies in the
// agent's mouth for the next one.
export const VISITOR_FAQ_STORAGE_KEY = "rvcorp_faq_v1";
export const MAX_VISITOR_FAQ_ENTRIES = 40;

const VisitorFaqEntrySchema = z.object({
  id: z.string().min(1).max(64),
  category: z.enum(FAQ_CATEGORIES),
  question: z.string().trim().min(1).max(200),
  answer: z.string().trim().min(1).max(1000),
  keywords: z.array(z.string().trim().min(1).max(40)).max(12),
});

export const VisitorFaqSchema = z.array(VisitorFaqEntrySchema).max(MAX_VISITOR_FAQ_ENTRIES);
export type VisitorFaqEntry = z.infer<typeof VisitorFaqEntrySchema>;

// Server side: the entries this turn is answered from. No list means "no edits in this browser", so
// the shared base answers. A list that fails validation returns null and the caller rejects the
// request: quietly answering from the base instead would hide a malformed or oversized payload. The
// browser validates its copy before sending it, so a real visitor never gets here with a bad list.
export function resolveTurnFaq(raw: unknown, base: readonly FaqEntry[]): readonly FaqEntry[] | null {
  if (raw === undefined || raw === null) return base;
  const parsed = VisitorFaqSchema.safeParse(raw);
  if (!parsed.success) return null;
  const now = new Date();
  return parsed.data.map((entry) => ({ ...entry, updatedAt: now }));
}

// Browser side. null means "no edits in this browser": the agent then uses the shared base.
export function readVisitorFaq(): VisitorFaqEntry[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(VISITOR_FAQ_STORAGE_KEY);
    if (!raw) return null;
    const parsed = VisitorFaqSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeVisitorFaq(entries: VisitorFaqEntry[]): void {
  window.localStorage.setItem(VISITOR_FAQ_STORAGE_KEY, JSON.stringify(entries));
}

export function clearVisitorFaq(): void {
  window.localStorage.removeItem(VISITOR_FAQ_STORAGE_KEY);
}
