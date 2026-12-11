import { describe, it, expect } from "vitest";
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
  detectTeamRequest,
  detectWholePersonRequest,
} from "./nlu";

describe("detectWholePersonRequest — the whole message asks for a person", () => {
  it("accepts the offered words, with or without courtesy", () => {
    expect(detectWholePersonRequest("talk to a person")).toBe("talk to a person");
    expect(detectWholePersonRequest("Talk to a person.")).toBe("talk to a person");
    expect(detectWholePersonRequest("I’d like to talk to a human, please")).toBe("talk to a human");
    expect(detectWholePersonRequest("can I talk to a person")).toBe("talk to a person");
  });

  it("rejects a message that carries anything else, digits included", () => {
    for (const reply of [
      "4, talk to a person",
      "talk to a person 4",
      "3/10 talk to a person",
      "2 talk to a person please",
      "4, but I need to talk to someone first",
      "talk to a person: jamie@example.com",
    ]) {
      expect(detectWholePersonRequest(reply), reply).toBeNull();
    }
  });
});

describe("detectIdentityQuestion — a question about who is answering", () => {
  it("recognizes the usual phrasings, dotted A.I. included", () => {
    for (const question of [
      "Are you a bot?",
      "are you human",
      "Are you an A.I.?",
      "Is this an A.I.?",
      "Is this a real human?",
      "Am I talking to a real person?",
      "am i chatting with a bot right now",
      "Is this a person or a bot?",
      "Who am I talking to?",
      "who are you",
      "r u a robot",
      "Is that automated?",
      "Is it a bot?",
      "Is it a real person?",
      "Is this a bot I’m talking to?",
    ]) {
      expect(detectIdentityQuestion(question), question).toBe(true);
    }
  });

  it("still recognizes a word that describes the agent, or a short tail, after it", () => {
    for (const question of [
      "Are you an AI assistant?",
      "Are you an AI chatbot?",
      "Is this a bot I'm talking to?",
      "Is this an automated system?",
      "Are you a robot or something?",
      "Is this an A.I. or a person?",
      "Are you a bot or an actual person?",
      "are you a bot lol",
      "Are you a virtual agent?",
    ]) {
      expect(detectIdentityQuestion(question), question).toBe(true);
    }
  });

  it("strips the whole question, its 'or a real person' included, so that part never reads as a request", () => {
    for (const question of [
      "Are you a bot or a real person?",
      "Am I talking to a bot or a real person?",
      "Is this automated or a real person?",
      "Are you a bot, or a real person?",
      "Are you a bot? Or a real person?",
      "Is this a bot, or a real person?",
    ]) {
      expect(detectEscalation(stripIdentityQuestion(question)), question).toBeNull();
    }
    expect(detectEscalation(stripIdentityQuestion("Are you a bot or a real person? I need a refund"))).toBe("refund");
  });

  it("reads only team requests from the rest, never the question's own request for a person", () => {
    expect(detectTeamRequest(" , a bot or a real person?")).toBeNull();
    expect(detectTeamRequest("... or a real person? I need a refund")).toBe("refund");
    expect(detectEscalation("talk to a person")).toBe("talk to a person");
  });

  it("leaves FAQ questions that only share a word with it", () => {
    for (const question of [
      "Is this human error covered by insurance?",
      "Is that automated check-in?",
      "Is it a person per night or per RV?",
      "Is it a person, a couple, or a family rate?",
      "Is this a person, a couple, or a family rate?",
      "Is that automated, or do I have to call?",
      "Is this automated system available 24/7?",
      "Is that a real deposit or a hold?",
      "Who are your partners?",
      "I want to talk to a real person",
      "do you allow pets",
    ]) {
      expect(detectIdentityQuestion(question), question).toBe(false);
    }
  });

  it("strips the question so the rest of the message can still be read", () => {
    const rest = stripIdentityQuestion("Are you a real person? I need a refund");
    expect(rest).not.toMatch(/real person/i);
    expect(detectEscalation(rest)).toBe("refund");
    expect(detectEscalation(stripIdentityQuestion("Am I talking to a real person?"))).toBeNull();
  });
});

describe("extractName — strips self-introductions before validating length", () => {
  it("recovers the name from a full self-introduction sentence", () => {
    // Regression: "My name is Jordan Blake" is 5 words; naive length caps rejected it
    // before the prefix was stripped. The fix strips the prefix first.
    expect(extractName("My name is Jordan Blake")).toBe("Jordan Blake");
    expect(extractName("I'm Sarah")).toBe("Sarah");
    expect(extractName("this is Alex Rivera.")).toBe("Alex Rivera");
  });

  it("rejects sentences that are clearly not a name", () => {
    expect(extractName("I would like to book a really large motorhome please")).toBeNull();
    expect(extractName("someone@example.com")).toBeNull();
  });

  it("does not read a description after \"it's\", \"I'm\" or \"this is\" as a name", () => {
    for (const reply of ["it's stuck", "It's broken.", "I'm lost", "i am not sure", "this is broken", "it’s stuck"]) {
      expect(isDescriptionNotName(reply)).toBe(true);
      expect(extractName(reply)).toBeNull();
    }
  });

  it("still reads a capitalized name after those words, and any name after \"my name is\"", () => {
    expect(extractName("it's Dana")).toBe("Dana");
    expect(extractName("it’s Dana Cole")).toBe("Dana Cole");
    expect(extractName("I’m Sarah")).toBe("Sarah");
    expect(extractName("my name is dana cole")).toBe("dana cole");
    expect(isDescriptionNotName("Dana Cole")).toBe(false);
    expect(isDescriptionNotName("stuck")).toBe(false);
  });
});

describe("detectEscalation — a breakdown goes to the team", () => {
  it("hands over the phrases that name a breakdown, with either apostrophe", () => {
    expect(detectEscalation("Our RV broke down on the highway")).toBe("broke down");
    expect(detectEscalation("The motorhome has broken down near Moab")).toBe("broken down");
    expect(detectEscalation("The fridge stopped working last night")).toBe("stopped working");
    expect(detectEscalation("The AC is not working")).toBe("not working");
    expect(detectEscalation("The engine won't start")).toBe("won't start");
    expect(detectEscalation("The engine won’t start")).toBe("won't start");
    expect(detectEscalation("We got a flat tire")).toBe("flat tire");
  });

  it("leaves questions about features alone", () => {
    expect(detectEscalation("Is the AC working in the Class C?")).toBeNull();
    expect(detectEscalation("Does the generator work off-grid?")).toBeNull();
    expect(detectEscalation("How do I start the generator?")).toBeNull();
  });

  it("also hands over a question that names a breakdown", () => {
    // A choice: the phrase wins over the question form. "What if it won't start in the cold?" goes to
    // the team, and so does "What happens if we get a flat tire?", which the damage FAQ used to answer.
    expect(detectEscalation("What if it won't start in the cold?")).toBe("won't start");
    expect(detectEscalation("What happens if we get a flat tire?")).toBe("flat tire");
  });

  it("declared limit: the phrases also fire when they describe something else", () => {
    // Accepted: the visitor is handed to a person, who reads the whole message; nothing false is said.
    expect(detectEscalation("We're not working next week, can we rent a Class C?")).toBe("not working");
    expect(detectEscalation("I stopped working last year and want to rent an RV")).toBe("stopped working");
    expect(detectEscalation("We won't start our trip before noon, is late pickup ok?")).toBe("won't start");
  });
});

describe("isDescriptionNotName — a request for the team is not a name", () => {
  it("treats a breakdown or another request for the team as a non-name", () => {
    expect(isDescriptionNotName("my RV won't start")).toBe(true);
    expect(isDescriptionNotName("we have a flat tire")).toBe(true);
    expect(isDescriptionNotName("I want a refund")).toBe(true);
    expect(isDescriptionNotName("Jordan Blake")).toBe(false);
  });
});

describe("extractEmail — only a well-formed address counts", () => {
  it("extracts a valid email embedded in a sentence", () => {
    expect(extractEmail("you can reach me at jordan.blake@example.com thanks")).toBe("jordan.blake@example.com");
  });
  it("returns null for an incomplete address", () => {
    expect(extractEmail("jordan at gmail")).toBeNull();
  });
});

describe("extractGroupSize — digits and number words, bounded", () => {
  it("parses a digit", () => expect(extractGroupSize("we are 6 people")).toBe(6));
  it("parses a number word", () => expect(extractGroupSize("four of us")).toBe(4));
  it("rejects out-of-range values", () => expect(extractGroupSize("999 travelers")).toBeNull());
});

describe("extractRvType — known types and no-preference", () => {
  it("normalizes a known RV class", () => expect(extractRvType("a class c please")).toBe("Class C"));
  it("maps hesitation to No preference", () => expect(extractRvType("not sure honestly")).toBe("No preference"));
});

describe("extractDates — loose, but rejects bare yes/no", () => {
  it("accepts a date-ish phrase", () => expect(extractDates("August 10 to August 17")).toBe("August 10 to August 17"));
  it("rejects a bare confirmation", () => expect(extractDates("yes")).toBeNull());
});

describe("intent detectors", () => {
  it("detects an explicit human-escalation request", () => {
    expect(detectEscalation("I need to talk to a human about a refund")).not.toBeNull();
    expect(detectEscalation("what are your rates")).toBeNull();
  });
  it("detects booking intent", () => {
    expect(detectBookingIntent("I want to rent an rv")).toBe(true);
    expect(detectBookingIntent("do you allow pets")).toBe(false);
  });
});

describe("bookingReadinessFromReservation", () => {
  it("is ready-now only when all slots are present", () => {
    expect(bookingReadinessFromReservation(true)).toBe("ready-now");
    expect(bookingReadinessFromReservation(false)).toBe("considering");
  });
});
