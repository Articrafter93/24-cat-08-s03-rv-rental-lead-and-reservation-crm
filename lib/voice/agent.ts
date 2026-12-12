import { searchFAQ } from "@/lib/faq/search";
import type { FaqEntry } from "@/lib/faq/types";
import {
  detectEscalation,
  detectBookingIntent,
  extractEmail,
  extractGroupSize,
  extractRvType,
  extractDates,
  extractName,
  isDescriptionNotName,
  bookingReadinessFromReservation,
  detectIdentityQuestion,
  stripIdentityQuestion,
  detectWholePersonRequest,
  detectPersonRequest,
  detectTeamRequest,
  ASK_FOR_A_PERSON,
} from "./nlu";
import { AI_DISCLOSURE } from "./session";
import type { ProcessTurnResult, VoiceSessionState } from "./types";

const MAX_RECOGNITION_FAILURES = 2;

export interface TurnOptions {
  /** Whether this deployment emails the lead (lib/email/lead-email-policy.ts). The closing lines are
   * derived from it: the agent promises an email follow-up only when one will really be sent. */
  followUpByEmail?: boolean;
}

// How the answer to "are you a bot?" offers a person, in the exact words that hand the conversation over.
const PERSON_OFFER = `If you'd rather talk to a person, just say "${ASK_FOR_A_PERSON}".`;

// What the closing lines say instead of a follow-up promise when no email will be sent.
const NO_EMAIL_NOTE = "We won't email you about this request; the team sees it in their CRM.";

type Slot = "name" | "email" | "dates" | "groupSize" | "rvType";

const SLOT_PROMPTS: Record<Slot, string> = {
  name: "Could I get your name?",
  email: "Thanks! And what's a good email for you?",
  dates: "What dates are you thinking of traveling?",
  groupSize: "How many people will be traveling?",
  rvType: "Do you have an RV type in mind — a Class A, Class B, Class C, travel trailer, or no preference?",
};

function nextMissingSlot(state: VoiceSessionState): Slot | null {
  if (!state.contactName) return "name";
  if (!state.contactEmail) return "email";
  // Escalation only collects contact info so a human can call back — it must NOT
  // walk the caller through booking questions (dates/group/RV type).
  if (state.escalationReason) return null;
  if (!state.reservation.dates) return "dates";
  if (!state.reservation.groupSize) return "groupSize";
  if (!state.reservation.rvType) return "rvType";
  return null;
}

const NAME_REPROMPT = "Sorry, I didn't catch a name — could you say that again?";
// Asked instead when the reply to the name question asks to talk to someone, or holds "@" (the next
// question asks for the email). With the hand-off open, the request is already with the team; without
// one, the reply says how to start it. None promises contact, since with lead emails off nobody follows
// up, and none holds NAME_REPROMPT, so the reply after them is checked like a first one.
const PERSON_NAME_REPROMPT = "I'll pass this to our team — could I get your name first?";
const TALK_NAME_REPROMPT = `Sorry, I didn't catch a name. ${PERSON_OFFER} Otherwise, could I get your name?`;
const EMAIL_NAME_REPROMPT = "That looks like an email — I'll ask for it next. Could I get your name first?";

// The agent's reply just before the current user turn (the last turn in `state.turns`).
function previousAgentReply(state: VoiceSessionState): string | undefined {
  const previous = state.turns[state.turns.length - 2];
  return previous?.role === "agent" ? previous.text : undefined;
}

function fillSlot(state: VoiceSessionState, slot: Slot, utterance: string): { filled: boolean; reprompt?: string } {
  switch (slot) {
    case "name": {
      // A description that is not a name ("it's stuck", "my RV won't start") is asked for again, once:
      // stored, it would close with "Thank you, stuck.". The reply to that second ask is taken as given, without
      // "it's" or "I'm", so a lowercase name ("i'm sarah") costs one extra question. The count starts again
      // whenever the name is asked anew (the reply to "are you a bot?" asks it again). Any other reply
      // that is not name-shaped is stored as given, so a long name is never refused. A reply that asks to
      // talk to someone ("I want to speak to a human") or holds "@" is never a name, not even after the
      // second ask, and is asked about each time it comes: stored, it would close with "Thank you, I want
      // to speak to a human.". With the hand-off open, the reply asked again says the request is with the
      // team. Without one, it offers the phrase that starts the hand-off: a reply that only mentions
      // someone ("Jamie, but I'd rather talk to a person") does not hand over, as in every other slot, and
      // only that whole phrase does (see processTurn).
      if (detectPersonRequest(utterance)) {
        return { filled: false, reprompt: state.escalationReason ? PERSON_NAME_REPROMPT : TALK_NAME_REPROMPT };
      }
      if (utterance.includes("@")) return { filled: false, reprompt: EMAIL_NAME_REPROMPT };
      const askedAgain = previousAgentReply(state)?.includes(NAME_REPROMPT) ?? false;
      if (!askedAgain && isDescriptionNotName(utterance)) return { filled: false, reprompt: NAME_REPROMPT };
      const name = extractName(utterance, { acceptDescription: askedAgain }) ?? utterance.trim();
      if (!name) return { filled: false, reprompt: NAME_REPROMPT };
      state.contactName = name;
      return { filled: true };
    }
    case "email": {
      const email = extractEmail(utterance);
      if (!email) return { filled: false, reprompt: "That doesn't look like a complete email — could you repeat it?" };
      state.contactEmail = email;
      return { filled: true };
    }
    case "dates": {
      const dates = extractDates(utterance);
      if (!dates) return { filled: false, reprompt: "Roughly what dates work for your trip?" };
      state.reservation.dates = dates;
      return { filled: true };
    }
    case "groupSize": {
      const size = extractGroupSize(utterance);
      if (!size) return { filled: false, reprompt: "About how many people, roughly — just a number is fine." };
      state.reservation.groupSize = size;
      return { filled: true };
    }
    case "rvType": {
      const type = extractRvType(utterance) ?? "No preference";
      state.reservation.rvType = type;
      return { filled: true };
    }
  }
}

// The question for a slot when the turn is not the reply to the previous one (a hand-off, an answer to
// "are you a bot?"): the booking flow thanks the caller for the name before asking for the email, and
// that "Thanks!" only fits right after the name.
function plainSlotPrompt(slot: Slot): string {
  return slot === "email" ? "What's a good email for you?" : SLOT_PROMPTS[slot];
}

// What the agent says to any turn once the conversation has closed.
function closedReply(followUpByEmail: boolean): string {
  return followUpByEmail
    ? "Our team has your details and will follow up shortly. Thanks for reaching out to RV Corp!"
    : `Our team has your details. ${NO_EMAIL_NOTE} Thanks for reaching out to RV Corp!`;
}

// Hands the request to the team: only the contact details are collected (never booking questions),
// and the closing line promises an email only when one will really be sent. `leadIn` opens the reply,
// so a request that came with "are you a bot?" is answered with the AI disclosure first.
function startEscalation(next: VoiceSessionState, trigger: string, leadIn: string, followUpByEmail: boolean): string {
  next.phase = "escalation";
  next.escalationReason = trigger;
  const missing = nextMissingSlot(next);
  if (missing === "name" || missing === "email") {
    next.awaiting = missing;
    return `${leadIn} I'll pass this to our team. ${plainSlotPrompt(missing)}`;
  }
  // Mid-booking, a booking question may still be pending: the hand-off replaces it.
  next.awaiting = null;
  next.done = true;
  return followUpByEmail
    ? `${leadIn} I've flagged this for our team and they'll follow up with you shortly.`
    : `${leadIn} I've flagged this for our team. ${NO_EMAIL_NOTE}`;
}

function buildIntakeMessage(state: VoiceSessionState): string {
  // Discriminate on escalationReason, not phase: the closing transition overwrites
  // phase to "closing", so by finalize time an escalation would otherwise be
  // misclassified as a booking inquiry.
  if (state.escalationReason) {
    return `Voice/chat agent escalation. Reason: ${state.escalationReason}. Conversation summary: ${summarizeTurns(state)}`;
  }
  const r = state.reservation;
  return (
    `Voice/chat agent booking inquiry. Wants to book/rent an RV. ` +
    `Dates: ${r.dates ?? "TBD"}. Group size: ${r.groupSize ?? "TBD"}. RV type: ${r.rvType ?? "no preference"}. ` +
    `Conversation summary: ${summarizeTurns(state)}`
  );
}

function summarizeTurns(state: VoiceSessionState): string {
  const userTurns = state.turns.filter((t) => t.role === "user").map((t) => t.text);
  return userTurns.join(" | ") || "(no user input captured)";
}

export function buildTranscript(state: VoiceSessionState): string {
  return state.turns.map((t) => `[${t.role === "agent" ? "Agent" : "Caller"}] ${t.text}`).join("\n");
}

export interface FinalizeInput {
  externalId: string;
  source: "voice" | "chat";
  name: string;
  email: string;
  message: string;
  transcript: string;
  // Field name must match IngestLeadInput.reservationDraft — the CRM reads that key
  // to render the structured "Reservation Request" card on the lead detail.
  reservationDraft: Record<string, unknown>;
}

/** Pure state transition — no I/O. The caller (API route) performs the actual lead
 * submission once `state.done` is true, using `buildFinalizeInput`. */
export function processTurn(
  state: VoiceSessionState,
  utterance: string,
  // The FAQ this turn answers from: the visitor's own copy when they edited it, else the shared base.
  faqEntries?: readonly FaqEntry[],
  options: TurnOptions = {}
): ProcessTurnResult {
  // Off unless the caller says emails go out: a promise the deployment cannot keep is never made.
  const followUpByEmail = options.followUpByEmail === true;
  const turns = [...state.turns, { role: "user" as const, text: utterance, timestamp: new Date() }];
  const next: VoiceSessionState = { ...state, turns, reservation: { ...state.reservation } };
  let reply: string;

  // "Are you a bot?" / "Am I talking to a real person?" gets a plain answer wherever the conversation
  // is, after the close too: the AI disclosure, then what the agent was waiting on (or what it can do).
  // Until the request is with the team, the answer also says how to reach a person ("talk to a
  // person"), and saying it hands the conversation over on the next turn, even mid-booking.
  // The words of the question ("real person", "or a real person") are never taken as a name or as a
  // request: from the rest of the message only two things are used. A request for the team ("Are you
  // a real person? I need a refund") when the agent is not waiting on anything, and an email address
  // when the agent is waiting on one ("Are you a bot? It's jamie@example.com"). Anything else in it
  // (a FAQ question, a name, dates, a group size, an RV type) is left for the next turn: the agent
  // asks again for what it was waiting on, because a loose reading would store the question itself
  // ("Hi, are you a bot?") as trip dates.
  let slotUtterance = utterance;
  let leadIn = "";
  if (detectIdentityQuestion(utterance)) {
    const rest = stripIdentityQuestion(utterance);
    const disclosure = next.done || next.escalationReason ? AI_DISCLOSURE : `${AI_DISCLOSURE} ${PERSON_OFFER}`;
    if (!next.done && next.awaiting === "email" && extractEmail(rest) !== null) {
      // The email is filled below, as on any other turn, and the reply opens with the disclosure.
      slotUtterance = rest;
      leadIn = `${disclosure} `;
    } else {
      const request = !next.done && !next.awaiting ? detectTeamRequest(rest) : null;
      if (request) {
        reply = startEscalation(next, request, `${AI_DISCLOSURE} So`, followUpByEmail);
      } else {
        const followUp = next.done
          ? closedReply(followUpByEmail)
          : next.awaiting
            ? plainSlotPrompt(next.awaiting)
            : "I can answer questions about our rentals or pass your request to our team. How can I help?";
        reply = `${disclosure} ${followUp}`;
      }
      next.turns.push({ role: "agent", text: reply, timestamp: new Date() });
      return { state: next, agentReply: reply };
    }
  }

  if (next.done) {
    reply = closedReply(followUpByEmail);
    next.turns.push({ role: "agent", text: reply, timestamp: new Date() });
    return { state: next, agentReply: reply };
  }

  // Asking for a person while the agent waits on a booking detail ("talk to a person", as the answer
  // to "are you a bot?" offers) hands the conversation over instead of being stored as that detail.
  // Only when that request is the whole message: a reply that just mentions someone ("4, but I need
  // to talk to someone first") is the detail. Not on the turn that answers the identity question, and
  // not once the request is with the team.
  const askedForPerson =
    next.awaiting && !leadIn && !next.escalationReason ? detectWholePersonRequest(utterance) : null;
  if (askedForPerson) {
    reply = startEscalation(next, askedForPerson, "I'm a virtual assistant, so", followUpByEmail);
  } else if (next.awaiting) {
    const slot = next.awaiting;
    const result = fillSlot(next, slot, slotUtterance);
    if (!result.filled) {
      reply = result.reprompt!;
    } else {
      const missing = nextMissingSlot(next);
      if (missing) {
        next.awaiting = missing;
        reply = SLOT_PROMPTS[missing];
      } else {
        next.awaiting = null;
        next.done = true;
        next.phase = "closing";
        if (!next.escalationReason) {
          next.reservation.intentLevel = bookingReadinessFromReservation(true);
        }
        const summary = `${next.reservation.dates}, ${next.reservation.groupSize} travelers, ${next.reservation.rvType}`;
        if (next.escalationReason) {
          reply = followUpByEmail
            ? `Thank you, ${next.contactName}. I've passed your details to our team — someone will reach out shortly to help with your reservation.`
            : `Thank you, ${next.contactName}. I've passed your request to our team as a lead. ${NO_EMAIL_NOTE}`;
        } else {
          reply = followUpByEmail
            ? `Perfect, ${next.contactName}! I've got everything I need — ${summary}. Our team will confirm availability and follow up at ${next.contactEmail} shortly.`
            : `Perfect, ${next.contactName}! I've got everything I need — ${summary}. I've saved your request as a lead for our team. ${NO_EMAIL_NOTE}`;
        }
      }
    }
  } else {
    const escalationTrigger = detectEscalation(utterance);
    if (escalationTrigger) {
      reply = startEscalation(next, escalationTrigger, "I'm a virtual assistant, so", followUpByEmail);
    } else {
      const faqResults = searchFAQ(utterance, 1, faqEntries);
      const hasBookingIntent = detectBookingIntent(utterance);

      if (faqResults.length > 0 && !hasBookingIntent) {
        next.phase = "discovery";
        next.failedRecognitionCount = 0;
        reply = `${faqResults[0].answer} Is there anything else I can help with, or would you like to request a reservation?`;
      } else if (hasBookingIntent) {
        next.phase = "qualification";
        next.failedRecognitionCount = 0;
        const missing = nextMissingSlot(next)!;
        next.awaiting = missing;
        reply = `I'd love to help you book a trip! ${SLOT_PROMPTS[missing]}`;
      } else {
        next.failedRecognitionCount += 1;
        if (next.failedRecognitionCount >= MAX_RECOGNITION_FAILURES) {
          next.phase = "escalation";
          next.escalationReason = "repeated recognition failure";
          const missing = nextMissingSlot(next);
          if (missing === "name" || missing === "email") {
            next.awaiting = missing;
            reply = `I want to make sure you get the right help — let me pass this to our team. ${SLOT_PROMPTS[missing]}`;
          } else {
            next.done = true;
            reply = followUpByEmail
              ? "I want to make sure you get the right help — I've flagged this for our team to follow up."
              : `I want to make sure you get the right help — I've flagged this for our team. ${NO_EMAIL_NOTE}`;
          }
        } else {
          reply =
            "I'm sorry, I didn't quite catch that. I can answer questions about rentals — like insurance, pets, or mileage — or help you book a trip. What would you like to do?";
        }
      }
    }
  }

  reply = `${leadIn}${reply}`;
  next.turns.push({ role: "agent", text: reply, timestamp: new Date() });
  return { state: next, agentReply: reply };
}

export function buildFinalizeInput(state: VoiceSessionState, source: "voice" | "chat", externalId: string): FinalizeInput {
  return {
    externalId,
    source,
    name: state.contactName ?? "Unknown caller",
    email: state.contactEmail ?? "unknown@example.com",
    message: buildIntakeMessage(state),
    transcript: buildTranscript(state),
    reservationDraft: { ...state.reservation } as Record<string, unknown>,
  };
}
