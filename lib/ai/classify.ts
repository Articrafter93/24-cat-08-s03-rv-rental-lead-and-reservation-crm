import { z } from "zod";
import { buildClassificationPayload } from "./sanitize";

const LeadClassificationSchema = z.object({
  leadType: z.enum(["hot", "warm", "incomplete", "nurture", "support"]),
  urgency: z.enum(["high", "medium", "low"]),
  intent: z.enum(["booking", "support", "browsing", "referral"]),
  bookingReadiness: z.enum(["ready-now", "considering", "exploring", "not-ready"]),
});

export type LeadClassification = z.infer<typeof LeadClassificationSchema>;

// Keywords match from the start of a word, never inside one: "hi" must not fire on "which", or
// "rent" on "different". A keyword of four letters or more also matches any longer word that
// starts with it, which keeps its inflections ("price" → "prices", "cancel" → "cancellation",
// "rent" → "rentals") at the cost of a rare unrelated word ("trip" → "triple"). A shorter one
// ("hi", "hey") matches only as a whole word, because as a prefix it would catch common unrelated
// words ("high").
function keywordMatcher(keywords: string[]): RegExp {
  const alternatives = keywords.map((keyword) => {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return keyword.length >= 4 ? escaped : `${escaped}\\b`;
  });
  return new RegExp(`\\b(?:${alternatives.join("|")})`);
}

// "right now", not a bare "now": "just looking for now" is the opposite of urgent. The price is that
// "book now" alone reads as warm, not hot.
const HOT = keywordMatcher(["urgent", "asap", "today", "immediately", "right now", "emergency", "right away", "this week"]);
const WARM = keywordMatcher(["interested", "looking", "consider", "budget", "price", "cost", "quote", "available", "dates"]);
// "help" counts as support even in "can you help me book an RV?". Telling that apart from "my RV
// broke down, can you help me book a tow?" takes more than keywords, and the two mistakes do not
// cost the same: a booking filed as support gets the support follow-up, while a breakdown filed as
// a booking would get the sales follow-up (or a hot-lead alert, with an urgent word). The breakdown
// phrases match the ones the voice agent hands to the team (lib/voice/nlu.ts).
const BREAKDOWN_PHRASES = ["broke down", "broken down", "stopped working", "not working", "won't start", "flat tire"];
const SUPPORT = keywordMatcher([
  "issue", "problem", "broken", "help", "complaint", "refund", "cancel",
  ...BREAKDOWN_PHRASES,
]);
// Only a breakdown with an urgent word is urgent support (and alerts the team, lib/data/alerts.ts):
// "can you help me book for this weekend" or "refund asap" are support, but nobody is stranded.
const BREAKDOWN = keywordMatcher(BREAKDOWN_PHRASES);
const INCOMPLETE = keywordMatcher(["hello", "hi", "hey", "test", "info"]);
const BOOKING = keywordMatcher(["book", "reserve", "rent", "reservation", "trip", "vacation", "travel"]);
// An amount: "$2,000", "2k", "500 usd". The closing \b keeps "2 kids" from reading as "2k".
const BUDGET = /\$[\d,]+|\d+\s*(k|usd|dollars|budget)\b/;

// ---------------------------------------------------------------------------
// Rule-based classifier — used when ANTHROPIC_API_KEY is not set, and whenever
// the model's answer is unusable. Covers the demo scenario without a paid API key.
// ---------------------------------------------------------------------------
function ruleBasedClassify(message: string): LeadClassification {
  // A typographic apostrophe reads as a plain one, so "won’t start" matches like "won't start".
  const text = message.toLowerCase().replace(/’/g, "'");

  const isHot = HOT.test(text);
  const isWarm = WARM.test(text);
  const isSupport = SUPPORT.test(text);
  const isIncomplete = INCOMPLETE.test(text) && text.length < 60;

  // Budget signals → booking intent
  const hasBudget = BUDGET.test(text);
  const hasBookingIntent = BOOKING.test(text);

  let leadType: LeadClassification["leadType"] = "nurture";
  let urgency: LeadClassification["urgency"] = "low";
  let intent: LeadClassification["intent"] = "browsing";
  let bookingReadiness: LeadClassification["bookingReadiness"] = "exploring";

  if (isSupport) {
    leadType = "support";
    intent = "support";
    // A breakdown with an urgent word ("broke down, urgent") is high urgency, and it raises the
    // urgent-support alert for the team (lib/data/alerts.ts).
    urgency = isHot && BREAKDOWN.test(text) ? "high" : "medium";
    bookingReadiness = "not-ready";
  } else if (isIncomplete) {
    leadType = "incomplete";
    urgency = "low";
    intent = "browsing";
    bookingReadiness = "not-ready";
  } else if (isHot) {
    leadType = "hot";
    urgency = "high";
    intent = hasBookingIntent ? "booking" : "browsing";
    bookingReadiness = "ready-now";
  } else if (isWarm || hasBudget || hasBookingIntent) {
    leadType = "warm";
    urgency = "medium";
    intent = hasBookingIntent ? "booking" : "browsing";
    bookingReadiness = hasBudget ? "considering" : "exploring";
  }

  return { leadType, urgency, intent, bookingReadiness };
}

type ClassifyInput = { message: string; source: string; name?: string };

const MODEL_TIMEOUT_MS = 5_000;

// The model's answer is a candidate, not a fact: it is used only when it parses and every field
// holds one of the allowed values. Anything else returns null and the rules decide.
async function classifyWithModel(data: ClassifyInput): Promise<LeadClassification | null> {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  // A slow model must not hold the lead: the request gives up after 5 s, with no retry, and the
  // rules decide. (The SDK's defaults are 10 minutes and 2 retries.)
  const client = new Anthropic({ timeout: MODEL_TIMEOUT_MS, maxRetries: 0 });

  const response = await client.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 256,
    messages: [{ role: "user", content: buildClassificationPayload(data) }],
  });

  const content = response.content[0];
  if (!content || content.type !== "text") return null;

  const jsonMatch = content.text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return null;

  let candidate: unknown;
  try {
    candidate = JSON.parse(jsonMatch[0]);
  } catch {
    return null;
  }

  const parsed = LeadClassificationSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

// ---------------------------------------------------------------------------
// Main export — uses Claude Haiku when an API key is present, the rules otherwise.
// A failed or invalid model answer never fails the lead: it falls back to the rules.
// ---------------------------------------------------------------------------
export async function classifyLead(data: ClassifyInput): Promise<LeadClassification> {
  if (!process.env.ANTHROPIC_API_KEY) {
    return ruleBasedClassify(data.message);
  }

  try {
    const fromModel = await classifyWithModel(data);
    if (fromModel) return fromModel;
    console.error("[classify] the model returned no valid classification; using the rules");
  } catch (error) {
    // Only the error name is logged: the message of a failed request can repeat what was sent.
    console.error("[classify] model classification failed; using the rules", error instanceof Error ? error.name : "unknown");
  }
  return ruleBasedClassify(data.message);
}
