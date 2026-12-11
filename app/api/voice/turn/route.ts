import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { processTurn, buildFinalizeInput } from "@/lib/voice/agent";
import { detectBookingIntent, detectEscalation, detectIdentityQuestion } from "@/lib/voice/nlu";
import { matchFaqSemantically, extractDestination, naturalizeFaqAnswer } from "@/lib/voice/llm";
import { searchFAQ } from "@/lib/faq/search";
import { faqStore } from "@/lib/faq/store";
import type { FaqEntry } from "@/lib/faq/types";
import { resolveTurnFaq } from "@/lib/faq/visitor-faq";
import { AI_DISCLOSURE, initVoiceState } from "@/lib/voice/session";
import { leadEmailsEnabled } from "@/lib/email/lead-email-policy";
import { ingestLead } from "@/lib/data";
import { logVoiceTurn } from "@/lib/voice/telemetry";
import { checkRateLimit, clientIdentifier, tooManyRequests } from "@/lib/security/rate-limit";
import type { VoiceSessionState } from "@/lib/voice/types";

// The client echoes back the conversation state it received last turn — it is
// untrusted input, so it gets validated and BOUNDED here, not trusted blindly.
const MAX_TURNS = 100; // real conversations are < 40 turns; keeps processTurn work bounded
const MAX_ACCEPTED_TURNS = 500; // hard ceiling before we reject + reset (anti-payload-abuse)
const MAX_TURN_TEXT = 2000;
const MAX_FIELD_TEXT = 200;

const TurnSchema = z.object({
  role: z.enum(["agent", "user"]),
  text: z.string().max(MAX_TURN_TEXT),
  timestamp: z.coerce.date(),
});

// Unknown keys are stripped by default — injected extra fields can't drive logic.
const VoiceStateSchema = z.object({
  phase: z.enum(["greeting", "discovery", "qualification", "escalation", "closing"]),
  turns: z
    .array(TurnSchema)
    .max(MAX_ACCEPTED_TURNS)
    .transform((arr) => arr.slice(-MAX_TURNS)),
  failedRecognitionCount: z.number().int().nonnegative().max(100),
  reservation: z.object({
    dates: z.string().max(MAX_FIELD_TEXT).optional(),
    groupSize: z.number().int().nonnegative().max(1000).optional(),
    rvType: z.string().max(MAX_FIELD_TEXT).optional(),
    destination: z.string().max(MAX_FIELD_TEXT).optional(),
    intentLevel: z.enum(["ready-now", "considering", "exploring"]).optional(),
  }),
  contactName: z.string().max(MAX_FIELD_TEXT).optional(),
  contactEmail: z.string().max(MAX_FIELD_TEXT).optional(),
  escalationReason: z.string().max(MAX_FIELD_TEXT).optional(),
  awaiting: z.enum(["name", "email", "dates", "groupSize", "rvType"]).nullable().optional(),
  done: z.boolean(),
  leadId: z.string().max(MAX_FIELD_TEXT).optional(),
});

const TurnRequestSchema = z.object({
  sessionId: z.string().min(1).max(100),
  mode: z.enum(["voice", "chat"]),
  utterance: z.string().min(1).max(1000),
  // Kept permissive on purpose: a malformed state must NOT 400 the whole request
  // (a demo conversation should never dead-end on a serialization hiccup). The
  // strict validation + bounding happens in reviveState, which falls back to a
  // fresh state instead of rejecting. A missing state is accepted the same way:
  // zod 4 makes a z.unknown() key required, so it is marked optional explicitly.
  state: z.unknown().optional(),
  // The visitor's own FAQ copy from their browser (lib/faq/visitor-faq.ts). Validated and bounded in
  // resolveTurnFaq; a malformed list is rejected with a 400 below. (A malformed state, by contrast,
  // only restarts that client's own conversation.)
  faq: z.unknown().optional(),
});

// `fresh` is true when the caller has not heard the agent yet: no state came from the client, it
// failed validation and was replaced by a new session, or it holds no agent turn (so no greeting).
// A malformed state is not rejected: it is the client's own copy of its conversation, and restarting
// it affects only that client (a documented limit, like the cap on turns above).
function reviveState(raw: unknown): { state: VoiceSessionState; fresh: boolean } {
  const parsed = VoiceStateSchema.safeParse(raw);
  if (!parsed.success) return { state: initVoiceState(), fresh: true };
  // Merge over init defaults so any field the schema left optional stays well-formed.
  const state = { ...initVoiceState(), ...parsed.data };
  return { state, fresh: !state.turns.some((turn) => turn.role === "agent") };
}

export async function POST(request: NextRequest) {
  const limit = await checkRateLimit("voice-turn", clientIdentifier(request));
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds);

  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const body = await request.json().catch(() => null);
  const parsed = TurnRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: z.flattenError(parsed.error) }, { status: 400 });
  }

  const { sessionId, mode, utterance, state, faq } = parsed.data;
  const { state: currentState, fresh: freshSession } = reviveState(state);
  const faqEntries = resolveTurnFaq(faq, faqStore);
  if (!faqEntries) {
    return NextResponse.json({ error: "Invalid FAQ list" }, { status: 400 });
  }
  // When the agent has just asked for the caller's name or email, this utterance is contact
  // details. It stays out of the optional language-model calls below: they only enrich the
  // conversation, and a name or an address adds nothing a model is needed for.
  const answersContactQuestion = currentState.awaiting === "name" || currentState.awaiting === "email";
  // The deterministic FSM is the source of truth and runs unchanged. The optional
  // LLM layer below only *enriches* the result at this async boundary — it never
  // drives the state machine, and no-ops entirely without GEMINI_API_KEY.
  const { state: nextState, agentReply: turnReply } = processTurn(currentState, utterance, faqEntries, {
    followUpByEmail: leadEmailsEnabled(),
  });

  let agentReply = turnReply;
  let faqPath: "deterministic" | "llm" | "unresolved" = "deterministic";
  let llmUsed = false;
  let toneRewritten = false;
  // Tracks the FAQ store entry that answered this turn (deterministic keyword match
  // OR the semantic-match override) so the tone rewording can attempt naturalization on
  // its `.answer` afterward — without duplicating the FAQ-answer detection logic.
  let answeredFaqEntry: FaqEntry | null = null;

  // (1) Passive destination enrichment during a booking — purely additive. Skipped on the turn that
  // answers the name or email question (see answersContactQuestion above).
  if (
    !answersContactQuestion &&
    !nextState.reservation.destination &&
    (nextState.awaiting !== null || nextState.phase === "qualification" || nextState.phase === "closing")
  ) {
    const dest = await extractDestination(utterance);
    if (dest) {
      nextState.reservation.destination = dest;
      llmUsed = true;
    }
  }

  // (2) LLM FAQ arbitration on any question-shaped turn (not booking/escalation/
  // mid-slot/done, and never "are you a bot?": the AI disclosure that processTurn gave
  // must not be replaced by an FAQ answer). We can't gate on "searchFAQ found nothing": the deterministic
  // keyword search over-matches on common words (e.g. "trip" pulls a pet question
  // toward the damage entry), so it rarely returns empty AND is often wrong. Instead
  // the LLM re-judges the topic against the full catalog and, when confident, OVERRIDES
  // the (possibly spurious) deterministic answer. No key → matchFaqSemantically returns
  // null → the deterministic result stands untouched.
  const isQuestionTurn =
    currentState.awaiting === null &&
    !nextState.done &&
    !detectBookingIntent(utterance) &&
    detectEscalation(utterance) === null &&
    !detectIdentityQuestion(utterance);
  if (isQuestionTurn) {
    const faqId = await matchFaqSemantically(utterance, faqEntries);
    if (faqId) {
      const entry = faqEntries.find((e) => e.id === faqId);
      if (entry) {
        agentReply = `${entry.answer} Is there anything else I can help with, or would you like to request a reservation?`;
        nextState.phase = "discovery";
        nextState.failedRecognitionCount = 0;
        faqPath = "llm";
        llmUsed = true;
        answeredFaqEntry = entry;
        // Keep the transcript coherent: replace whatever the FSM appended.
        const lastTurn = nextState.turns[nextState.turns.length - 1];
        if (lastTurn && lastTurn.role === "agent") lastTurn.text = agentReply;
      }
    } else {
      // No semantic override — check whether the deterministic engine (inside
      // processTurn) already answered via its own keyword search, so the tone rewording can
      // naturalize ITS answer too. Mirrors agent.ts's own searchFAQ(utterance, 1) call.
      const deterministicHit = searchFAQ(utterance, 1, faqEntries)[0];
      if (deterministicHit) {
        answeredFaqEntry = deterministicHit;
      } else {
        // No deterministic hit and the LLM was off/unsure — genuinely unresolved.
        faqPath = "unresolved";
      }
    }
  }

  // (3) Tone naturalization of whichever FAQ entry answered this turn. Never
  // touches booking/escalation replies (those never set `answeredFaqEntry`). The
  // fixed closing suffix is re-appended by CODE, not passed through the model.
  if (answeredFaqEntry) {
    const reworded = await naturalizeFaqAnswer(utterance, answeredFaqEntry.answer);
    if (reworded) {
      agentReply = `${reworded} Is there anything else I can help with, or would you like to request a reservation?`;
      toneRewritten = true;
      llmUsed = true;
      const lastTurn = nextState.turns[nextState.turns.length - 1];
      if (lastTurn && lastTurn.role === "agent") lastTurn.text = agentReply;
    }
  }

  // (4) A conversation that starts on this turn has not heard the greeting, so the AI disclosure
  // leads the reply. The web panel always sends the greeting in its state; any other client gets
  // the disclosure from the server itself.
  if (freshSession && !agentReply.startsWith(AI_DISCLOSURE)) {
    agentReply = `${AI_DISCLOSURE} ${agentReply}`;
    const lastTurn = nextState.turns[nextState.turns.length - 1];
    if (lastTurn && lastTurn.role === "agent") lastTurn.text = agentReply;
  }

  let ingestFailed = false;
  let leadId: string | undefined = nextState.leadId;
  if (nextState.done && !leadId) {
    const externalId = `voice-session-${sessionId}`;
    const input = buildFinalizeInput(nextState, mode, externalId);
    try {
      const { contact } = await ingestLead(input);
      // The CRM lead-detail route is keyed by contact id (same as the pipeline
      // links), so the "View in CRM" link must use contact.id, not lead.id.
      leadId = contact.id;
      nextState.leadId = contact.id;
    } catch (err) {
      // Never dead-end on a persistence failure: the conversation already
      // collected everything, so a 500 here would drop the lead silently at the
      // worst possible moment. Keep done=true + leadId=null, so an API client that
      // sends another turn retries ingestLead (the route re-enters this branch), and
      // give the caller an honest fallback instead of the optimistic "we've got your
      // details" reply that processTurn produced. The web panel closes its input once
      // the session is done, so for a visitor the fallback asks for a reload.
      // Only the error name is logged: a database error message can repeat the row it was
      // writing, and that row holds the caller's contact details.
      console.error("[voice/turn] ingestLead failed:", err instanceof Error ? err.name : "unknown");
      ingestFailed = true;
      agentReply =
        "I've got all your details, but I couldn't save them just now. " +
        "Please reload the page and try again.";
    }
  }

  // PII-free telemetry: outcome metadata + counts only, never the utterance text,
  // caller name, email, or reservation values.
  logVoiceTurn({
    requestId,
    durationMs: Date.now() - startedAt,
    mode,
    phase: nextState.phase,
    awaiting: nextState.awaiting ?? null,
    escalated: Boolean(nextState.escalationReason),
    done: nextState.done,
    hasLead: Boolean(leadId),
    ingestFailed,
    turnCount: nextState.turns.length,
    utteranceChars: utterance.length,
    faqPath,
    llmUsed,
    toneRewritten,
  });

  const res = NextResponse.json({ state: nextState, agentReply, leadId: leadId ?? null });
  res.headers.set("X-Voice-Request-Id", requestId);
  return res;
}
