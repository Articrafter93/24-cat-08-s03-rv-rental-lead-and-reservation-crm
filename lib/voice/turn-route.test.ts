import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Rate limiting counts in memory here: Upstash is switched off, whatever the shell has.
beforeEach(() => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
});
afterEach(() => vi.unstubAllEnvs());

// Request-contract tests for POST /api/voice/turn. The data layer, telemetry and the
// optional LLM layer are mocked so the test never touches a database or a network API.
vi.mock("@/lib/data", () => ({
  ingestLead: vi.fn(async () => ({ contact: { id: "contact_test" } })),
}));
vi.mock("@/lib/voice/telemetry", () => ({ logVoiceTurn: vi.fn() }));
vi.mock("@/lib/voice/llm", () => ({
  matchFaqSemantically: vi.fn(async () => null),
  extractDestination: vi.fn(async () => null),
  naturalizeFaqAnswer: vi.fn(async () => null),
}));

const { POST } = await import("@/app/api/voice/turn/route");

function turnRequest(body: unknown) {
  return new NextRequest("http://localhost/api/voice/turn", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/voice/turn request contract", () => {
  it("starts a fresh session when the client sends no state", async () => {
    const response = await POST(turnRequest({ sessionId: "s1", mode: "chat", utterance: "hello" }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { state: { phase: string }; agentReply: string };
    expect(typeof body.agentReply).toBe("string");
    expect(body.state.phase).toBeTypeOf("string");
  });

  it("falls back to a fresh session when the state is malformed instead of rejecting", async () => {
    type TurnBody = { state: { phase: string; contactName?: string; turns: unknown[] } };
    const fresh = (await (await POST(turnRequest({ sessionId: "s1", mode: "chat", utterance: "hello" }))).json()) as TurnBody;

    // phase 42 makes the state invalid. If the route used it anyway, contactName would survive.
    const response = await POST(
      turnRequest({ sessionId: "s1", mode: "chat", utterance: "hello", state: { phase: 42, contactName: "Mallory" } }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as TurnBody;
    expect(body.state.contactName).toBeUndefined();
    expect(body.state.phase).toBe(fresh.state.phase);
    expect(body.state.turns).toHaveLength(fresh.state.turns.length);
  });

  it("rejects a request without an utterance with the flattened 400 payload", async () => {
    const response = await POST(turnRequest({ sessionId: "s1", mode: "chat" }));
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: { formErrors: string[]; fieldErrors: Record<string, string[]> };
    };
    expect(body.error.formErrors).toEqual([]);
    expect(Object.keys(body.error.fieldErrors)).toEqual(["utterance"]);
  });
});

describe("POST /api/voice/turn with a visitor's own FAQ copy", () => {
  const myPets = {
    id: "mine-pets",
    category: "Pet Policy",
    question: "Are pets allowed in the RV?",
    answer: "Only goldfish, in a sealed bowl.",
    keywords: ["pet", "pets"],
  };

  it("answers from the copy the visitor sent, and the next visitor still gets the shared answer", async () => {
    const mine = await POST(turnRequest({ sessionId: "s-faq-1", mode: "chat", utterance: "do you allow pets?", faq: [myPets] }));
    expect(((await mine.json()) as { agentReply: string }).agentReply).toContain("Only goldfish");

    const other = await POST(turnRequest({ sessionId: "s-faq-2", mode: "chat", utterance: "do you allow pets?" }));
    const otherReply = ((await other.json()) as { agentReply: string }).agentReply;
    expect(otherReply).not.toContain("Only goldfish");
    expect(otherReply).toContain("pet fee");
  });

  it("rejects a malformed copy with a 400 instead of quietly answering from the shared base", async () => {
    const response = await POST(
      turnRequest({ sessionId: "s-faq-3", mode: "chat", utterance: "do you allow pets?", faq: [{ ...myPets, category: "Nope" }] })
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid FAQ list" });
  });
});

describe("POST /api/voice/turn says it is an AI from the server", () => {
  it("opens a session that starts without state with the AI disclosure", async () => {
    const { AI_DISCLOSURE } = await import("@/lib/voice/session");
    const response = await POST(turnRequest({ sessionId: "s-ai-1", mode: "chat", utterance: "do you allow pets?" }));
    const body = (await response.json()) as { agentReply: string; state: { turns: { role: string; text: string }[] } };
    expect(body.agentReply.startsWith(AI_DISCLOSURE)).toBe(true);
    expect(body.state.turns.at(-1)?.text).toBe(body.agentReply);
  });

  it("does not repeat it once the conversation is under way", async () => {
    const { AI_DISCLOSURE } = await import("@/lib/voice/session");
    const greeted = [{ role: "agent", text: "Hi, I'm the assistant.", timestamp: new Date().toISOString() }];
    const ongoing = { phase: "discovery", turns: greeted, failedRecognitionCount: 0, reservation: {}, awaiting: null, done: false };
    const response = await POST(turnRequest({ sessionId: "s-ai-2", mode: "chat", utterance: "do you allow pets?", state: ongoing }));
    expect(((await response.json()) as { agentReply: string }).agentReply).not.toContain(AI_DISCLOSURE);
  });

  it("still discloses when the client sends a valid state that holds no agent turn", async () => {
    const { AI_DISCLOSURE } = await import("@/lib/voice/session");
    const ungreeted = { phase: "discovery", turns: [], failedRecognitionCount: 0, reservation: {}, awaiting: null, done: false };
    const response = await POST(turnRequest({ sessionId: "s-ai-3", mode: "chat", utterance: "do you allow pets?", state: ungreeted }));
    expect(((await response.json()) as { agentReply: string }).agentReply.startsWith(AI_DISCLOSURE)).toBe(true);
  });

  it("discloses when a malformed state restarts the conversation", async () => {
    const { AI_DISCLOSURE } = await import("@/lib/voice/session");
    const response = await POST(turnRequest({ sessionId: "s-ai-4", mode: "chat", utterance: "do you allow pets?", state: { phase: 42 } }));
    expect(((await response.json()) as { agentReply: string }).agentReply.startsWith(AI_DISCLOSURE)).toBe(true);
  });

  it("answers 'are you a bot?' on a fresh session with the disclosure once, not twice", async () => {
    const { AI_DISCLOSURE } = await import("@/lib/voice/session");
    const response = await POST(turnRequest({ sessionId: "s-ai-5", mode: "chat", utterance: "Are you a bot?" }));
    const reply = ((await response.json()) as { agentReply: string }).agentReply;
    expect(reply.startsWith(AI_DISCLOSURE)).toBe(true);
    expect(reply.split(AI_DISCLOSURE)).toHaveLength(2);
  });

  it("never lets the model's FAQ match or rewording replace the answer to 'are you a bot?'", async () => {
    const { AI_DISCLOSURE } = await import("@/lib/voice/session");
    const llm = await import("@/lib/voice/llm");
    const matcher = vi.mocked(llm.matchFaqSemantically);
    const rewording = vi.mocked(llm.naturalizeFaqAnswer);
    matcher.mockClear();
    rewording.mockClear();
    matcher.mockResolvedValue("faq-anything");
    rewording.mockResolvedValue("A reworded FAQ answer.");
    try {
      const greeted = [{ role: "agent", text: "Hi, I'm the assistant.", timestamp: new Date().toISOString() }];
      const ongoing = { phase: "discovery", turns: greeted, failedRecognitionCount: 0, reservation: {}, awaiting: null, done: false };
      const response = await POST(turnRequest({ sessionId: "s-ai-6", mode: "chat", utterance: "Is this a real human?", state: ongoing }));
      const reply = ((await response.json()) as { agentReply: string }).agentReply;
      expect(reply.startsWith(AI_DISCLOSURE)).toBe(true);
      expect(reply).not.toContain("A reworded FAQ answer.");
      expect(matcher).not.toHaveBeenCalled();
      expect(rewording).not.toHaveBeenCalled();
    } finally {
      matcher.mockReset();
      matcher.mockResolvedValue(null);
      rewording.mockReset();
      rewording.mockResolvedValue(null);
    }
  });
});

describe("POST /api/voice/turn closes with what the deployment really does", () => {
  const lastSlotState = {
    phase: "qualification",
    turns: [],
    failedRecognitionCount: 0,
    reservation: { dates: "March 3 to 10", groupSize: 4 },
    contactName: "Jamie Rivera",
    contactEmail: "jamie@example.com",
    awaiting: "rvType",
    done: false,
  };

  it("promises no email when lead emails are off, as on the public site", async () => {
    vi.stubEnv("LEAD_EMAILS_ENABLED", "");
    const response = await POST(turnRequest({ sessionId: "s-close-1", mode: "chat", utterance: "Class C", state: lastSlotState }));
    const reply = ((await response.json()) as { agentReply: string }).agentReply;
    expect(reply).toContain("We won't email you about this request");
    expect(reply).not.toMatch(/follow up|reach out/i);
  });

  it("promises the email follow-up only when lead emails are on", async () => {
    vi.stubEnv("LEAD_EMAILS_ENABLED", "true");
    const response = await POST(turnRequest({ sessionId: "s-close-2", mode: "chat", utterance: "Class C", state: lastSlotState }));
    expect(((await response.json()) as { agentReply: string }).agentReply).toContain("follow up at jamie@example.com");
  });
});

describe("POST /api/voice/turn keeps contact details away from the language model", () => {
  const bookingState = (awaiting: "name" | "email" | "dates") => ({
    phase: "qualification",
    turns: [],
    failedRecognitionCount: 0,
    reservation: { dates: "March 3 to 10", groupSize: 4, rvType: "Class C" },
    awaiting,
    done: false,
  });

  it("does not send the turn that answers the name or the email question", async () => {
    const llm = await import("@/lib/voice/llm");
    const extractDestination = vi.mocked(llm.extractDestination);

    extractDestination.mockClear();
    await POST(turnRequest({ sessionId: "s-pii-1", mode: "chat", utterance: "Jamie Rivera", state: bookingState("name") }));
    await POST(turnRequest({ sessionId: "s-pii-2", mode: "chat", utterance: "jamie@example.com", state: bookingState("email") }));
    expect(extractDestination).not.toHaveBeenCalled();
  });

  it("still enriches a booking turn that carries no contact details", async () => {
    const llm = await import("@/lib/voice/llm");
    const extractDestination = vi.mocked(llm.extractDestination);

    extractDestination.mockClear();
    await POST(turnRequest({ sessionId: "s-pii-3", mode: "chat", utterance: "March 3 to 10, to Yosemite", state: bookingState("dates") }));
    expect(extractDestination).toHaveBeenCalledTimes(1);
  });
});
