import { describe, expect, it } from "vitest";
import { MAX_VISITOR_FAQ_ENTRIES, resolveTurnFaq } from "./visitor-faq";
import { searchFAQ } from "./search";
import type { FaqEntry } from "./types";

const base: FaqEntry[] = [
  {
    id: "base-pets",
    category: "Pet Policy",
    question: "Are pets allowed in the RV?",
    answer: "Base answer about pets.",
    keywords: ["pet", "dog"],
    updatedAt: new Date(0),
  },
];

const visitorEntry = {
  id: "mine-pets",
  category: "Pet Policy" as const,
  question: "Are pets allowed in the RV?",
  answer: "My own answer about pets.",
  keywords: ["pet"],
};

describe("resolveTurnFaq", () => {
  it("uses the shared base when the visitor sent no copy", () => {
    expect(resolveTurnFaq(undefined, base)).toBe(base);
    expect(resolveTurnFaq(null, base)).toBe(base);
  });

  it("uses the visitor's own copy when it is valid", () => {
    const entries = resolveTurnFaq([visitorEntry], base);
    expect(entries?.map((e) => e.answer)).toEqual(["My own answer about pets."]);
  });

  it("rejects anything malformed or too large instead of answering from the base", () => {
    expect(resolveTurnFaq("not a list", base)).toBeNull();
    expect(resolveTurnFaq([{ ...visitorEntry, category: "Not a category" }], base)).toBeNull();
    expect(resolveTurnFaq([{ ...visitorEntry, answer: "x".repeat(1001) }], base)).toBeNull();
    const tooMany = Array.from({ length: MAX_VISITOR_FAQ_ENTRIES + 1 }, (_, i) => ({ ...visitorEntry, id: `e${i}` }));
    expect(resolveTurnFaq(tooMany, base)).toBeNull();
  });

  it("accepts an empty list: the visitor deleted every entry", () => {
    expect(resolveTurnFaq([], base)).toEqual([]);
  });
});

describe("searchFAQ over a given list", () => {
  it("searches only the entries it is given", () => {
    const entries = resolveTurnFaq([visitorEntry], base) ?? [];
    expect(searchFAQ("do you allow pets?", 1, entries)[0]?.id).toBe("mine-pets");
    expect(searchFAQ("do you allow pets?", 1, base)[0]?.id).toBe("base-pets");
  });
});
