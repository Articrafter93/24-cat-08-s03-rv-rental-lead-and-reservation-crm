import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { classifyLead } from "./classify";

// The optional model path is exercised with a stand-in for the SDK (last block below). Every
// other test runs the rule-based path, the one the demo actually uses.
const anthropic = vi.hoisted(() => ({ create: vi.fn(), options: undefined as unknown }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: anthropic.create };
    constructor(options: unknown) {
      anthropic.options = options;
    }
  },
}));

// Force the deterministic rule-based path (the one the demo actually runs) by
// ensuring no live model key is present. These asserts capture what the classifier
// COMPUTES from the message — not a mocked return value.
beforeAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
});

describe("classifyLead — rule-based triage", () => {
  it("routes a refund/support message to `support`, even when it also mentions a booking", async () => {
    // Business rule: support triage takes precedence over booking intent.
    const c = await classifyLead({ message: "I need a refund on my existing booking", source: "voice" });
    expect(c.leadType).toBe("support");
    expect(c.intent).toBe("support");
  });

  it("classifies a plain booking request as a warm booking lead", async () => {
    const c = await classifyLead({ message: "I want to book an RV for a trip", source: "voice" });
    expect(c.leadType).toBe("warm");
    expect(c.intent).toBe("booking");
  });

  it("flags an urgent booking as a hot, ready-now lead", async () => {
    const c = await classifyLead({ message: "I need to rent an RV today, it is urgent", source: "voice" });
    expect(c.leadType).toBe("hot");
    expect(c.urgency).toBe("high");
    expect(c.bookingReadiness).toBe("ready-now");
  });

  it("reads 'right now' as urgent, and 'for now' as the opposite", async () => {
    const urgent = await classifyLead({ message: "I need to rent an RV right now", source: "chat" });
    expect(urgent.leadType).toBe("hot");
    const later = await classifyLead({ message: "Just looking around for now", source: "chat" });
    expect(later.leadType).not.toBe("hot");
    expect(later.urgency).not.toBe("high");
  });

  it("marks an urgent breakdown as high-urgency support, and a plain one as medium", async () => {
    const urgent = await classifyLead({ message: "Our RV broke down on the highway, it's urgent", source: "voice" });
    expect(urgent.leadType).toBe("support");
    expect(urgent.urgency).toBe("high");
    const plain = await classifyLead({ message: "Our RV broke down near Zion", source: "voice" });
    expect(plain.leadType).toBe("support");
    expect(plain.urgency).toBe("medium");
  });

  it("treats a bare greeting as an incomplete lead", async () => {
    const c = await classifyLead({ message: "hi", source: "chat" });
    expect(c.leadType).toBe("incomplete");
  });

  it("falls back to `nurture` for a low-signal browsing message", async () => {
    const c = await classifyLead({ message: "just checking out fleet options for later", source: "web" });
    expect(c.leadType).toBe("nurture");
  });

  it("never matches a keyword inside another word", async () => {
    // "know" holds "now": a price question is not an urgent booking.
    const know = await classifyLead({ message: "I'd like to know your prices for a weekend", source: "web" });
    expect(know.leadType).toBe("warm");
    expect(know.urgency).not.toBe("high");

    // "which" and "this" hold "hi": a short question is not a bare greeting.
    const which = await classifyLead({ message: "Which one is this?", source: "chat" });
    expect(which.leadType).not.toBe("incomplete");

    // "different" holds "rent", and "2 kids" is not "2k".
    const different = await classifyLead({ message: "A different color would be nice, we have 2 kids", source: "web" });
    expect(different.intent).not.toBe("booking");
    expect(different.bookingReadiness).not.toBe("considering");
  });

  it("still matches the inflected forms of longer keywords", async () => {
    const rentals = await classifyLead({ message: "Looking at RV rentals for July", source: "web" });
    expect(rentals.leadType).toBe("warm");
    expect(rentals.intent).toBe("booking");

    const problems = await classifyLead({ message: "We had problems with the generator", source: "voice" });
    expect(problems.leadType).toBe("support");
  });

  it("keeps a request for help in support, even next to a booking word", async () => {
    // A breakdown must never be filed as a booking, so "help" wins over the booking intent.
    const breakdown = await classifyLead({ message: "I need help, the RV broke down on the highway", source: "voice" });
    expect(breakdown.leadType).toBe("support");

    const tow = await classifyLead({ message: "My RV broke down, can you help me book a tow?", source: "chat" });
    expect(tow.leadType).toBe("support");

    const existing = await classifyLead({ message: "I need help with my reservation", source: "chat" });
    expect(existing.leadType).toBe("support");
  });

  it("files a breakdown as support, with either apostrophe, from any channel", async () => {
    for (const message of [
      "Our RV broke down near Zion",
      "The fridge stopped working",
      "The engine won't start",
      "The engine won’t start",
      "We got a flat tire",
    ]) {
      expect((await classifyLead({ message, source: "web" })).leadType).toBe("support");
    }
  });
});

describe("classifyLead — optional model path", () => {
  const modelAnswer = (text: string) => ({ content: [{ type: "text", text }] });

  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "test-key-not-real";
    anthropic.create.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    vi.restoreAllMocks();
  });

  it("uses the model's answer when every field holds an allowed value", async () => {
    anthropic.create.mockResolvedValue(
      modelAnswer('{"leadType":"warm","urgency":"low","intent":"referral","bookingReadiness":"considering"}')
    );
    // The rules would call "hi" incomplete; the valid model answer wins.
    const c = await classifyLead({ message: "hi", source: "chat" });
    expect(c).toEqual({ leadType: "warm", urgency: "low", intent: "referral", bookingReadiness: "considering" });
    // A slow model must not hold the lead: a short timeout and no retries.
    expect(anthropic.options).toEqual({ timeout: 5_000, maxRetries: 0 });
  });

  it("falls back to the rules when the model answers a value outside the allowed set", async () => {
    anthropic.create.mockResolvedValue(
      modelAnswer('{"leadType":"vip","urgency":"low","intent":"booking","bookingReadiness":"ready-now"}')
    );
    const c = await classifyLead({ message: "I need a refund on my existing booking", source: "voice" });
    expect(c.leadType).toBe("support");
  });

  it("falls back to the rules when the request fails, and logs only the error name", async () => {
    anthropic.create.mockRejectedValue(new Error("upstream echoed jane.doe@example.com"));
    const c = await classifyLead({ message: "I want to book an RV for a trip", source: "voice" });
    expect(c.intent).toBe("booking");

    const logged = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(logged).toContain("Error");
    expect(logged).not.toContain("jane.doe@example.com");
  });
});
