// Deterministic natural-language heuristics for the voice/chat agent. No external
// API dependency — the conversation must never dead-end because a model call failed.
// lib/voice/llm.ts layers an optional model-based enhancement on top of this.
//
// SECURITY GATE: agent replies are rendered as plain, React-escaped text. With a model key
// configured, lib/voice/llm.ts may reword an FAQ answer, so a reply can be model-generated
// text; plain-text rendering is what keeps it inert. If replies are ever rendered as
// anything richer than plain text (markdown, links), their link schemes MUST be sanitized
// against an allowlist (https:/tel:/mailto: only) before render — otherwise a
// prompt-injected reply like `[click](javascript:...)` becomes an executable link. See the
// render note in components/voice/VoiceAgentPanel.tsx.

// Asking for a person. These are also the words of a question about the agent ("Are you a real
// person?"), so they are kept apart from the requests below.
const PERSON_REQUEST_PHRASES = [
  "talk to a person", "talk to a human", "talk to someone", "speak to a person", "speak to someone",
  "human agent", "real person", "representative", "customer service",
];

// Requests that need the team whatever else the message says. A breakdown is the most likely support
// case in an RV rental, so it goes to the team too, but only through phrases of several words that
// name one ("is the AC working?" is a question, not a breakdown).
const TEAM_REQUEST_PHRASES = [
  "existing reservation", "my reservation", "already booked", "payment issue",
  "refund", "complaint", "problem with my", "issue with my", "cancel my booking",
  "broke down", "broken down", "stopped working", "not working", "won't start", "flat tire",
];

// Lowercase, with a typographic apostrophe read as a plain one ("won’t start").
function normalizeForPhrases(utterance: string): string {
  return utterance.toLowerCase().replace(/’/g, "'");
}

const ESCALATION_PHRASES = [...PERSON_REQUEST_PHRASES, ...TEAM_REQUEST_PHRASES];

/** The phrase the agent offers when it says it is an AI; saying it hands the conversation to the team. */
export const ASK_FOR_A_PERSON = "talk to a person";

const BOOKING_INTENT_PHRASES = [
  "book", "reserve", "reservation", "rent an rv", "rent a rv", "renting",
  "looking for a trip", "plan a trip", "want to rent", "need an rv", "availability",
];

const RV_TYPES = ["class a", "class b", "class c", "travel trailer", "camper van", "motorhome", "fifth wheel"];

export function detectEscalation(utterance: string): string | null {
  const text = normalizeForPhrases(utterance);
  const match = ESCALATION_PHRASES.find((p) => text.includes(p));
  return match ?? null;
}

// "talk to" or "speak with" anywhere: no name holds them, while a name or a title may hold the nouns
// ("Representative Smith"), so only the verb is read.
const TALK_TO = /\b(?:talk|speak)\s+(?:to|with)\b/;

/** A request to talk to someone in the reply to the name question ("I'd rather speak to a human"). */
export function detectPersonRequest(utterance: string): string | null {
  return TALK_TO.exec(normalizeForPhrases(utterance))?.[0] ?? null;
}

// The whole message is the request for a person, as the answer to "are you a bot?" offers it, with
// nothing else in it: "talk to a person", "I'd like to talk to a human, please". A reply to a booking
// question that only mentions someone ("4, but I need to talk to someone first") is not one.
const WHOLE_PERSON_REQUEST =
  /^(?:(?:i want to|i would like to|i'd like to|can i|could i|let me|please)\s+)?talk to a (?:person|human)(?:\s+please)?$/;

/** The request for a person when it is the whole message; the only escalation the agent acts on while
 * it waits on a booking detail. */
export function detectWholePersonRequest(utterance: string): string | null {
  const text = utterance
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^a-z0-9'\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const match = WHOLE_PERSON_REQUEST.exec(text);
  return match ? (text.includes("human") ? "talk to a human" : ASK_FOR_A_PERSON) : null;
}

/** A request for the team (a refund, an existing booking, a complaint), read from what is left of a
 * message after its question about the agent. Asking for a person does not count there: those are
 * the question's own words, however much of the question the pattern managed to strip. */
export function detectTeamRequest(utterance: string): string | null {
  const text = normalizeForPhrases(utterance);
  return TEAM_REQUEST_PHRASES.find((p) => text.includes(p)) ?? null;
}

// A question about who is answering: "are you a bot?", "am I talking to a real person?", "is this an
// A.I.?", "who am I talking to?". It is checked before the escalation phrases, because "real person"
// is also a way to ask for a human, and a question about the agent must be answered, not routed.
//
// The words about the agent have to close the question: the agent noun, optionally a word that still
// describes the agent ("an AI assistant", "an automated system"), optionally a short tail that still
// belongs to the question ("right now", "or something", "I'm talking to", "or a real person"), and
// then punctuation or the end of the message. So "Is this human error covered?" and "Is that
// automated check-in?" stay FAQ questions. The tail is consumed, not just looked at, so stripping the
// question also strips its "or a real person", which is never a request to escalate. "a.i" is
// matched with its final dot optional because a word boundary never follows a dot.
const AGENT_WORD = String.raw`(?:human being|human|person|live person|live agent|bot|robot|chatbot|ai|a\.i\.?|machine|computer|automated|virtual assistant|virtual agent)`;
const AGENT_NOUN = String.raw`(?:(?:real|actual)\s+)?${AGENT_WORD}`;
const AGENT_MODIFIER = String.raw`(?:\s+(?:assistant|agent|chatbot|bot|system|program))?`;
// "or a real person" may follow a comma, a semicolon or a question mark: "Are you a bot? Or a real person?"
const OR_ALTERNATIVE = String.raw`(?:\s*[,;?]\s*|\s+)or\s+(?:an?\s+)?${AGENT_NOUN}${AGENT_MODIFIER}`;
// At most two tails ("or a real person or what"), so the pattern stays linear on any input.
// "I'm" with a straight or a typographic apostrophe (iOS and macOS type the second).
const I_AM = String.raw`i['’]?m`;
const QUESTION_TAIL = String.raw`(?:\s+(?:right now|now|here|or not|or something|or what|lol|haha|(?:that\s+)?${I_AM}\s+(?:talking|speaking|chatting)\s+(?:to|with))|${OR_ALTERNATIVE}){0,2}`;
const CLAUSE_END = String.raw`${AGENT_MODIFIER}${QUESTION_TAIL}(?=\s*(?:[?!.,;:]|$))`;
// "Is this / that / it ..." closes only on ?, ! or . or the end: after a comma it is usually a rate
// or a product question ("Is this a person, a couple, or a family rate?").
const STRICT_CLAUSE_END = String.raw`${AGENT_MODIFIER}${QUESTION_TAIL}(?=\s*(?:[?!.]|$))`;
const IDENTITY_SOURCE = [
  String.raw`\b(?:are|r)\s+(?:you|u)\s+(?:an?\s+)?(?:${AGENT_NOUN}|real)${CLAUSE_END}`,
  String.raw`\b(?:am\s+i|${I_AM})\s+(?:talking|speaking|chatting)\s+(?:to|with)\s+(?:an?\s+)?${AGENT_NOUN}${CLAUSE_END}`,
  String.raw`\bis\s+(?:this|that|it)\s+(?:an?\s+)?${AGENT_NOUN}${STRICT_CLAUSE_END}`,
  String.raw`\bwho\s+(?:am\s+i|${I_AM})\s+(?:talking|speaking|chatting)\s+(?:to|with)${CLAUSE_END}`,
  String.raw`\bwho\s+are\s+(?:you|u)${CLAUSE_END}`,
].join("|");
const IDENTITY_QUESTION = new RegExp(IDENTITY_SOURCE, "i");
const IDENTITY_QUESTION_ALL = new RegExp(IDENTITY_SOURCE, "gi");

export function detectIdentityQuestion(utterance: string): boolean {
  return IDENTITY_QUESTION.test(utterance);
}

/** The utterance without its question about the agent, so the rest of the message ("Are you a real
 * person? I need a refund") can still be read for a request (with detectTeamRequest, which never
 * counts the question's own words, such as "real person"). */
export function stripIdentityQuestion(utterance: string): string {
  return utterance.replace(IDENTITY_QUESTION_ALL, " ");
}

export function detectBookingIntent(utterance: string): boolean {
  const text = utterance.toLowerCase();
  return BOOKING_INTENT_PHRASES.some((p) => text.includes(p));
}

export function extractEmail(utterance: string): string | null {
  const match = utterance.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  return match ? match[0] : null;
}

export function extractGroupSize(utterance: string): number | null {
  const digitMatch = utterance.match(/\b(\d{1,2})\b/);
  if (digitMatch) {
    const n = parseInt(digitMatch[1], 10);
    if (n > 0 && n < 30) return n;
  }
  const words: Record<string, number> = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  };
  const text = utterance.toLowerCase();
  for (const [word, n] of Object.entries(words)) {
    if (new RegExp(`\\b${word}\\b`).test(text)) return n;
  }
  return null;
}

export function extractRvType(utterance: string): string | null {
  const text = utterance.toLowerCase();
  const match = RV_TYPES.find((t) => text.includes(t));
  if (match) return match.replace(/\b\w/g, (c) => c.toUpperCase());
  if (/\bnot sure\b|\bdon'?t know\b|\bany\b|\bwhatever\b/.test(text)) return "No preference";
  return null;
}

export function extractDates(utterance: string): string | null {
  const text = utterance.trim();
  if (text.length < 2) return null;
  // Loose acceptance: this is a demo-scope extractor, not a date parser. Anything that
  // isn't a bare "yes/no" or a name-shaped token is treated as a dates description —
  // real production would parse structured dates via an LLM or a date-range picker UI.
  if (/^(yes|no|ok|okay|sure)\.?$/i.test(text)) return null;
  return text;
}

const SELF_INTRODUCTION = /^(it['’]?s|it is|i['’]?m|i am|my name is|this is)\s+/i;

/** A reply to the name question that is not a name: a description after "it's", "I'm" or "this is"
 * ("it's stuck", "I'm lost", "this is broken"), or a request for the team ("my RV won't start", "we have
 * a flat tire"). "it's", "I'm" and "this is" can introduce a name too ("it's Dana"), so after them only
 * a capitalized word is read as a name; "my name is" introduces a name whatever the case. Each time the
 * name is asked, the agent asks again at most once for such a reply (see fillSlot in agent.ts), so a name typed in
 * lowercase ("it's dana") costs one extra question. */
export function isDescriptionNotName(utterance: string): boolean {
  if (detectTeamRequest(utterance) !== null) return true;
  const text = utterance.trim();
  const intro = SELF_INTRODUCTION.exec(text);
  if (!intro || /^my name is$/i.test(intro[1])) return false;
  return !/^\p{Lu}/u.test(text.slice(intro[0].length));
}

/** Heuristic: does this look like a person's name rather than a sentence?
 * Strips a leading self-introduction ("my name is", "I'm", …) FIRST, then validates
 * length on the remainder — otherwise "My name is Jordan Blake" (5 words) is rejected
 * by the word cap before the prefix is ever removed. */
export function extractName(utterance: string, options: { acceptDescription?: boolean } = {}): string | null {
  if (!options.acceptDescription && isDescriptionNotName(utterance)) return null;
  const stripped = utterance
    .trim()
    .replace(SELF_INTRODUCTION, "")
    .replace(/[.!]+$/, "")
    .trim();
  if (!stripped || stripped.length > 60) return null;
  if (stripped.split(/\s+/).length > 4) return null;
  if (extractEmail(stripped)) return null;
  return stripped;
}

export function bookingReadinessFromReservation(hasAllSlots: boolean): "ready-now" | "considering" {
  return hasAllSlots ? "ready-now" : "considering";
}
