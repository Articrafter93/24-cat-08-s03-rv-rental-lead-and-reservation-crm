import { describe, it, expect, vi } from "vitest";
import { processTurn, buildFinalizeInput } from "./agent";
import { AI_DISCLOSURE, initVoiceState } from "./session";
import type { VoiceSessionState } from "./types";

/** Drive a sequence of user utterances through the FSM, returning the final state. */
function run(utterances: string[]): VoiceSessionState {
  let state = initVoiceState();
  for (const u of utterances) {
    state = processTurn(state, u).state;
  }
  return state;
}

describe("processTurn — booking qualification flow", () => {
  it("captures all five slots in order and completes the reservation", () => {
    const state = run([
      "I want to book an RV for a family trip",
      "Jordan Blake",
      "jordan.blake@example.com",
      "August 10 to August 17",
      "6 people",
      "Class C",
    ]);

    expect(state.done).toBe(true);
    expect(state.contactName).toBe("Jordan Blake");
    expect(state.contactEmail).toBe("jordan.blake@example.com");
    expect(state.reservation.dates).toBe("August 10 to August 17");
    expect(state.reservation.groupSize).toBe(6);
    expect(state.reservation.rvType).toBe("Class C");
    // All slots filled → booking readiness is ready-now.
    expect(state.reservation.intentLevel).toBe("ready-now");
    expect(state.escalationReason).toBeUndefined();
  });

  it("re-prompts (does not advance) when the email is malformed", () => {
    let state = initVoiceState();
    state = processTurn(state, "I want to rent an RV").state; // → asks name
    state = processTurn(state, "Jordan Blake").state; // → asks email
    const result = processTurn(state, "jordan at gmail"); // invalid email

    expect(result.state.contactEmail).toBeUndefined(); // slot not filled
    expect(result.state.awaiting).toBe("email"); // still waiting on email
    expect(result.agentReply.toLowerCase()).toContain("email");
  });
});

describe("processTurn — escalation flow", () => {
  it("on a human/refund request, collects ONLY contact info (not booking slots) and closes without a loop", () => {
    let state = initVoiceState();
    state = processTurn(state, "I need to talk to a human about a refund").state;
    expect(state.escalationReason).not.toBeUndefined();
    expect(state.awaiting).toBe("name");

    state = processTurn(state, "Alex Rivera").state; // name → should ask email, NOT dates
    expect(state.awaiting).toBe("email");

    const final = processTurn(state, "alex.rivera@example.com");
    expect(final.state.done).toBe(true);
    // Escalation must never walk the caller through dates/group/RV type.
    expect(final.state.reservation.dates).toBeUndefined();
    expect(final.state.reservation.groupSize).toBeUndefined();
  });

  it("with the hand-off open, never stores a request for a person as the name, even after the second ask", () => {
    const state = processTurn(initVoiceState(), "I need a refund").state;
    expect(state.awaiting).toBe("name");
    for (const ask of [
      "I want to talk to a person",
      "talk to a human, please",
      "I want to speak to a person",
      "talk to someone",
      "I want to talk to a real person",
      "Talk to a person now",
      "speak to a human",
      "I want to talk to a representative",
      "can I speak with someone",
    ]) {
      const turn = processTurn(state, ask);
      expect(turn.state.contactName, ask).toBeUndefined();
      expect(turn.state.awaiting, ask).toBe("name");
      expect(turn.agentReply, ask).toContain("could I get your name first?");
      // Emails are off unless the deployment opts in, so the reply asked again promises no contact.
      expect(turn.agentReply, ask).not.toMatch(/reach out|follow up/i);
    }
    // After "Sorry, I didn't catch a name", whatever comes next is taken as given, except this.
    const reprompted = processTurn(state, "it's stuck").state;
    expect(reprompted.contactName).toBeUndefined();
    const after = processTurn(reprompted, "I want to talk to a person");
    expect(after.state.contactName).toBeUndefined();
    expect(after.agentReply).toContain("could I get your name first?");
  });

  it("mid-booking, a reply to the name that only mentions someone is neither stored nor a hand-off", () => {
    const state = processTurn(initVoiceState(), "I want to rent an RV").state;
    expect(state.awaiting).toBe("name");
    for (const reply of ["I'd rather speak to someone", "Jamie, but I'd rather talk to a person"]) {
      const turn = processTurn(state, reply);
      expect(turn.state.contactName, reply).toBeUndefined();
      expect(turn.state.escalationReason, reply).toBeUndefined();
      expect(turn.state.awaiting, reply).toBe("name");
      // No hand-off is open, so the reply asked again promises none and says how to start one.
      expect(turn.agentReply, reply).toContain("didn't catch a name");
      expect(turn.agentReply, reply).toContain('just say "talk to a person"');
      expect(turn.agentReply, reply).not.toContain("our team");
      // Saying it, as the whole message, hands over.
      expect(processTurn(turn.state, "talk to a person").state.escalationReason, reply).toBe("talk to a person");
      // It does not use up the one second ask a description gets: "it's stuck" is still asked about.
      const described = processTurn(turn.state, "it's stuck");
      expect(described.state.contactName, reply).toBeUndefined();
      expect(described.agentReply, reply).toContain("could you say that again?");
    }
    // Names that only mention a person are names.
    for (const name of ["Real Person", "Representative Smith"]) {
      expect(processTurn(state, name).state.contactName).toBe(name);
    }
  });

  it("never stores an email as the name, in a hand-off or a booking, and the flow goes on once a name comes", () => {
    for (const opening of ["I need a refund", "I want to rent an RV"]) {
      let state = processTurn(initVoiceState(), opening).state;
      expect(state.awaiting, opening).toBe("name");
      const turn = processTurn(state, "taylor.sample@example.com");
      expect(turn.state.contactName, opening).toBeUndefined();
      expect(turn.state.contactEmail, opening).toBeUndefined();
      expect(turn.agentReply, opening).toContain("Could I get your name first?");
      state = processTurn(turn.state, "Taylor Sample").state;
      expect(state.contactName, opening).toBe("Taylor Sample");
      expect(state.awaiting, opening).toBe("email");
    }
  });

  it("escalates to a human after repeated recognition failures instead of looping forever", () => {
    let state = initVoiceState();
    state = processTurn(state, "zxcvbnm asdfgh").state; // unrecognized #1
    expect(state.escalationReason).toBeUndefined();
    state = processTurn(state, "qwerty uiop nonsense").state; // unrecognized #2 → escalate
    expect(state.phase).toBe("escalation");
    expect(state.escalationReason).toBe("repeated recognition failure");
  });

  it("hands a breakdown to the team on the first message, and files the lead as support", async () => {
    let turn = processTurn(initVoiceState(), "Our RV broke down on the highway");
    expect(turn.state.escalationReason).toBe("broke down");
    expect(turn.state.awaiting).toBe("name");
    expect(turn.agentReply).toContain("I'll pass this to our team");

    turn = processTurn(turn.state, "Dana Cole");
    turn = processTurn(turn.state, "dana.cole@example.com");
    expect(turn.state.done).toBe(true);

    const { classifyLead } = await import("@/lib/ai/classify");
    const input = buildFinalizeInput(turn.state, "chat", "test-breakdown");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    try {
      expect((await classifyLead({ message: input.message, source: "chat" })).leadType).toBe("support");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("asks for the name again when the reply describes the problem instead", () => {
    let turn = processTurn(initVoiceState(), "I need to talk to a human about a refund");
    turn = processTurn(turn.state, "it's stuck");
    expect(turn.state.contactName).toBeUndefined();
    expect(turn.state.awaiting).toBe("name");
    expect(turn.agentReply).toContain("didn't catch a name");

    turn = processTurn(turn.state, "Dana Cole");
    turn = processTurn(turn.state, "dana.cole@example.com");
    expect(turn.state.contactName).toBe("Dana Cole");
    expect(turn.agentReply).toContain("Thank you, Dana Cole.");
  });

  it("asks for the name again when the reply is a request for the team", () => {
    let turn = processTurn(initVoiceState(), "I need to talk to a human about a refund");
    turn = processTurn(turn.state, "my RV won't start");
    expect(turn.state.contactName).toBeUndefined();
    expect(turn.agentReply).toContain("didn't catch a name");
  });

  it("asks again only once, and then takes the reply as given, without \"I'm\"", () => {
    let turn = processTurn(initVoiceState(), "I need to talk to a human about a refund");
    turn = processTurn(turn.state, "i'm sarah");
    expect(turn.state.awaiting).toBe("name");
    turn = processTurn(turn.state, "i'm sarah");
    expect(turn.state.contactName).toBe("sarah");
    expect(turn.state.awaiting).toBe("email");
  });

  it("answers a request for help it cannot place with the options, not the rental requirements", () => {
    const { agentReply } = processTurn(initVoiceState(), "I need help, the generator stopped");
    expect(agentReply).toContain("I didn't quite catch that");
    expect(agentReply).not.toContain("driver's license");
  });

  it("still answers \"What do I need to bring?\" with the rental requirements", () => {
    const { agentReply } = processTurn(initVoiceState(), "What do I need to bring?");
    expect(agentReply).toContain("driver's license");
  });
});

describe("processTurn — terminal state", () => {
  it("stays closed and does not re-open once the conversation is done", () => {
    const state = run([
      "book an RV",
      "Jordan Blake",
      "jordan.blake@example.com",
      "next weekend",
      "2",
      "Class B",
    ]);
    expect(state.done).toBe(true);

    const after = processTurn(state, "actually one more thing");
    expect(after.state.done).toBe(true);
    expect(after.agentReply).toMatch(/team has your details/i);
  });
});

describe("buildFinalizeInput — CRM payload shape", () => {
  it("emits the reservationDraft key the CRM reads (regression guard)", () => {
    const state = run([
      "I want to book an RV",
      "Jordan Blake",
      "jordan.blake@example.com",
      "August 10 to August 17",
      "4",
      "Class C",
    ]);
    const input = buildFinalizeInput(state, "voice", "voice-session-test");

    // The lead-detail "Reservation Request" card reads `reservationDraft`, not `reservation`.
    expect(input).toHaveProperty("reservationDraft");
    expect(input.reservationDraft).toMatchObject({ dates: "August 10 to August 17", groupSize: 4, rvType: "Class C" });
    expect(input.source).toBe("voice");
    expect(input.message).toContain("booking inquiry");
  });

  it("labels an escalation payload distinctly from a booking payload", () => {
    let state = initVoiceState();
    state = processTurn(state, "I want to talk to a real person about my reservation").state;
    state = processTurn(state, "Alex Rivera").state;
    state = processTurn(state, "alex.rivera@example.com").state;

    const input = buildFinalizeInput(state, "chat", "voice-session-test2");
    expect(input.message.toLowerCase()).toContain("escalation");
  });
});

describe("processTurn — closing lines follow what the deployment really does", () => {
  const booking = [
    "I want to book an RV for a family trip",
    "Jordan Blake",
    "jordan.blake@example.com",
    "August 10 to August 17",
    "6 people",
  ];

  function finish(utterances: string[], last: string, followUpByEmail?: boolean) {
    let state = initVoiceState();
    for (const u of utterances) state = processTurn(state, u, undefined, { followUpByEmail }).state;
    return processTurn(state, last, undefined, { followUpByEmail });
  }

  it("promises no email follow-up by default", () => {
    const { agentReply, state } = finish(booking, "Class C");
    expect(state.done).toBe(true);
    expect(agentReply).toContain("We won't email you about this request");
    expect(agentReply).not.toMatch(/follow up|reach out/i);
  });

  it("promises the email follow-up only when emails go out", () => {
    const { agentReply } = finish(booking, "Class C", true);
    expect(agentReply).toContain("follow up at jordan.blake@example.com");
  });

  it("closes an escalation without promising contact when emails are off", () => {
    const off = finish(["I need to talk to a human about a refund", "Alex Rivera"], "alex.rivera@example.com", false);
    expect(off.agentReply).toContain("We won't email you about this request");
    expect(off.agentReply).not.toMatch(/reach out|follow up/i);
    const on = finish(["I need to talk to a human about a refund", "Alex Rivera"], "alex.rivera@example.com", true);
    expect(on.agentReply).toContain("someone will reach out");
  });

  it("never claims to connect the caller to a person: the request goes to the team", () => {
    const { agentReply } = processTurn(initVoiceState(), "I need to talk to a human about a refund");
    expect(agentReply).not.toMatch(/connect you/i);
    expect(agentReply).toContain("pass this to our team");
  });

  it("says it is an AI when asked, in every phrasing, without escalating", () => {
    for (const question of ["Are you a bot?", "Am I talking to a real person?", "are you human", "Is this an AI?", "r u a robot"]) {
      const { agentReply, state } = processTurn(initVoiceState(), question);
      expect(agentReply).toContain(AI_DISCLOSURE);
      expect(state.escalationReason).toBeUndefined();
    }
  });

  it("answers the identity question mid-booking without taking it as the caller's name", () => {
    let state = initVoiceState();
    state = processTurn(state, "I want to rent an RV").state; // → asks name
    const { agentReply, state: after } = processTurn(state, "wait, are you a bot?");
    expect(agentReply).toContain(AI_DISCLOSURE);
    expect(agentReply).toContain("Could I get your name?");
    expect(after.contactName).toBeUndefined();
    expect(after.awaiting).toBe("name");
  });

  it("still escalates a request for a human, and says it is a virtual assistant", () => {
    const { agentReply, state } = processTurn(initVoiceState(), "I want to talk to a real person");
    expect(state.escalationReason).toBeDefined();
    expect(agentReply).toContain("I'm a virtual assistant, so I'll pass this to our team");
  });

  it("answers the identity question after the close too, and stays closed", () => {
    const closed = finish(booking, "Class C").state;
    const { agentReply, state } = processTurn(closed, "Wait, was that a bot? Are you an A.I.?");
    expect(agentReply).toContain(AI_DISCLOSURE);
    expect(agentReply).toContain("We won't email you about this request");
    expect(state.done).toBe(true);
  });

  it("answers the identity question and still acts on a request in the same message", () => {
    const { agentReply, state } = processTurn(initVoiceState(), "Are you a real person? I need a refund");
    expect(agentReply.startsWith(AI_DISCLOSURE)).toBe(true);
    expect(agentReply).toContain("pass this to our team");
    expect(agentReply).toContain("Could I get your name?");
    expect(state.escalationReason).toBe("refund");
    expect(state.awaiting).toBe("name");
  });

  it("answers 'are you a bot or a real person?' without opening a hand-off nobody asked for", () => {
    for (const question of ["Are you a bot or a real person?", "Is this automated or a real person?"]) {
      const { agentReply, state } = processTurn(initVoiceState(), question);
      expect(agentReply, question).toContain(AI_DISCLOSURE);
      expect(state.escalationReason, question).toBeUndefined();
      expect(state.awaiting, question).toBeNull();
    }
  });

  it("keeps the detail it was waiting on when it comes with the identity question", () => {
    let state = initVoiceState();
    state = processTurn(state, "I want to rent an RV").state; // → asks name
    state = processTurn(state, "Jamie Rivera").state; // → asks email
    const { agentReply, state: after } = processTurn(state, "Are you a bot? It's jamie@example.com");
    expect(agentReply.startsWith(AI_DISCLOSURE)).toBe(true);
    expect(after.contactEmail).toBe("jamie@example.com");
    expect(after.awaiting).toBe("dates");
  });

  it("never stores the identity question itself as trip details, and asks again", () => {
    const toDates = ["I want to rent an RV", "Jamie Rivera", "jamie@example.com"];
    for (const question of ["Hi, are you a bot?", "Are you a bot??", "um are you a real person", "Are you a bot? June 3 to June 10"]) {
      let state = initVoiceState();
      for (const u of toDates) state = processTurn(state, u).state;
      const { agentReply, state: after } = processTurn(state, question);
      expect(after.reservation.dates, question).toBeUndefined();
      expect(after.awaiting, question).toBe("dates");
      expect(agentReply, question).toBe(
        `${AI_DISCLOSURE} If you'd rather talk to a person, just say "talk to a person". What dates are you thinking of traveling?`,
      );
    }
  });

  it("offers a person in words that work, and saying them hands the conversation over", () => {
    const first = processTurn(initVoiceState(), "Are you a bot? I want to talk to a real person");
    expect(first.agentReply).toContain('just say "talk to a person"');
    expect(first.state.escalationReason).toBeUndefined();
    const second = processTurn(first.state, "talk to a person");
    expect(second.state.escalationReason).toBe("talk to a person");
    expect(second.state.awaiting).toBe("name");
  });

  it("hands over mid-booking too, instead of storing the request as a booking detail", () => {
    let state = initVoiceState();
    for (const u of ["I want to rent an RV", "Jamie Rivera", "jamie@example.com"]) state = processTurn(state, u).state;
    state = processTurn(state, "Is it a bot?").state; // still waiting on the dates
    const { state: after } = processTurn(state, "talk to a person");
    expect(after.reservation.dates).toBeUndefined();
    expect(after.escalationReason).toBe("talk to a person");
    expect(after.done).toBe(true); // name and email are known: the hand-off closes as a lead
    expect(after.awaiting).toBeNull();
  });

  it("keeps a booking detail that only mentions someone, instead of handing over", () => {
    const toName = ["I want to rent an RV"];
    const toEmail = [...toName, "Jamie Rivera"];
    const toDates = [...toEmail, "jamie@example.com"];
    const toGroup = [...toDates, "June 3 to June 10"];
    const toRv = [...toGroup, "4"];
    const cases: Array<[string[], string, (s: ReturnType<typeof initVoiceState>) => unknown, unknown]> = [
      [toName, "Representative Smith", (s) => s.contactName, "Representative Smith"],
      [toEmail, "jamie@example.com, but I'd rather talk to a person", (s) => s.contactEmail, "jamie@example.com"],
      [toDates, "June 3 to 10, I need to talk to someone at work first", (s) => s.reservation.dates !== undefined, true],
      [toGroup, "4, but I need to talk to someone first", (s) => s.reservation.groupSize, 4],
      [toGroup, "4, talk to a person", (s) => s.reservation.groupSize, 4],
      [toRv, "Class C, the one the representative recommended", (s) => s.reservation.rvType, "Class C"],
    ];
    for (const [prefix, reply, read, expected] of cases) {
      let state = initVoiceState();
      for (const u of prefix) state = processTurn(state, u).state;
      const after = processTurn(state, reply).state;
      expect(read(after), reply).toBe(expected);
      expect(after.escalationReason, reply).toBeUndefined();
    }
  });

  it("hands over mid-booking when the whole message asks for a person, politely or not", () => {
    for (const ask of ["I'd like to talk to a human, please", "Talk to a person.", "can I talk to a person"]) {
      let state = initVoiceState();
      for (const u of ["I want to rent an RV", "Jamie Rivera", "jamie@example.com"]) state = processTurn(state, u).state;
      const after = processTurn(state, ask).state;
      expect(after.escalationReason, ask).toBeDefined();
      expect(after.reservation.dates, ask).toBeUndefined();
    }
  });

  it("asks for the email plainly when a hand-off starts while the email is missing", () => {
    let state = initVoiceState();
    for (const u of ["I want to rent an RV", "Jamie Rivera"]) state = processTurn(state, u).state;
    const { agentReply, state: after } = processTurn(state, "talk to a person");
    expect(after.escalationReason).toBe("talk to a person");
    expect(agentReply).toContain("What's a good email for you?");
    expect(agentReply).not.toContain("Thanks!");
    const identity = processTurn(state, "Are you a bot?").agentReply;
    expect(identity).toContain("What's a good email for you?");
    expect(identity).not.toContain("Thanks!");
  });

  it("declared limit: an identity question closed by a comma is not recognized and is read like any other reply", () => {
    // "Is this a bot, or what?" is left out on purpose ("Is this / that / it ..." closes only on ?, ! or .),
    // so it is handled like any unrecognized text: while the agent waits on dates, it is taken as the dates.
    let state = initVoiceState();
    for (const u of ["I want to rent an RV", "Jamie Rivera", "jamie@example.com"]) state = processTurn(state, u).state;
    const after = processTurn(state, "Is this a bot, or what?").state;
    expect(after.reservation.dates).toBe("Is this a bot, or what?");
  });

  it("never counts the question's own words as a request, however it is punctuated", () => {
    for (const question of [
      "Who am I talking to, a bot or a real person?",
      "Are you a bot... or a real person?",
      "Are you a bot?! Or a real person?",
      "Is it a real person?",
    ]) {
      const { state } = processTurn(initVoiceState(), question);
      expect(state.escalationReason, question).toBeUndefined();
    }
    const { state } = processTurn(initVoiceState(), "Who am I talking to, a bot or a real person? I need a refund");
    expect(state.escalationReason).toBe("refund");
  });

  it("never reads a name from the rest of an identity question", () => {
    let state = initVoiceState();
    state = processTurn(state, "I want to rent an RV").state; // → asks name
    const { state: after } = processTurn(state, "Are you a bot? Just curious");
    expect(after.contactName).toBeUndefined();
    expect(after.awaiting).toBe("name");
  });

  it("answers a turn after the close without a follow-up promise when emails are off", () => {
    const closed = finish(booking, "Class C").state;
    const after = processTurn(closed, "thanks!");
    expect(after.agentReply).toContain("We won't email you about this request");
    expect(after.agentReply).not.toMatch(/follow up/i);
  });
});
