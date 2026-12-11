import type { VoiceSessionState } from "./types";

// Client-safe voice session helpers. Kept separate from agent.ts so the browser
// bundle never pulls in server-only modules (the FAQ store, lead ingestion, etc.).
// The conversation processing (processTurn / searchFAQ) runs server-side in the
// /api/voice/turn route; the client only needs these pure helpers.

export function initVoiceState(): VoiceSessionState {
  return { phase: "greeting", turns: [], failedRecognitionCount: 0, reservation: {}, done: false, awaiting: null };
}

// The AI disclosure, said up front in every conversation. The web panel shows it in the greeting;
// the server also puts it at the start of the first reply of any session that starts without the
// greeting (app/api/voice/turn/route.ts), so it never depends on the client showing it.
export const AI_DISCLOSURE = "I'm the RV Corp AI assistant — a virtual agent, not a live person.";

export function greetingMessage(): string {
  // Explicit AI disclosure up front (industry standard for voice agents and an AI-transparency
  // expectation). The handoff it offers is the one that exists: the request goes to the team's CRM.
  return `Hi, thanks for calling RV Corp! ${AI_DISCLOSURE} I can answer questions about our rentals or help you request a reservation, and I can pass your request to our team anytime. How can I help you today?`;
}
