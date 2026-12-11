import { describe, expect, it } from "vitest";
import { activeProcessors } from "./processors";

describe("activeProcessors", () => {
  it("names nothing on a laptop with no services configured", () => {
    expect(activeProcessors({}, "local")).toEqual([]);
  });

  it("names the host and the database of the deployed demo, and no language model without a key", () => {
    expect(activeProcessors({ VERCEL: "1" }, "supabase")).toEqual(["Vercel (hosting)", "Supabase (database)"]);
  });

  it("adds each optional service only when it is configured", () => {
    const env = {
      VERCEL: "1",
      GEMINI_API_KEY: "key",
      ANTHROPIC_API_KEY: "key",
      RESEND_API_KEY: "key",
      UPSTASH_REDIS_REST_URL: "https://upstash.example.com",
      UPSTASH_REDIS_REST_TOKEN: "token",
      NEXT_PUBLIC_SENTRY_DSN: "https://token@ingest.example.com/1",
    };
    expect(activeProcessors(env, "supabase")).toEqual([
      "Vercel (hosting)",
      "Supabase (database)",
      "Google Gemini (language model)",
      "Anthropic Claude (language model)",
      "Resend (email)",
      "Upstash (rate limiting)",
      "Better Stack (error reports)",
    ]);
  });

  it("names Upstash only when both of its variables are set", () => {
    expect(activeProcessors({ UPSTASH_REDIS_REST_URL: "https://upstash.example.com" }, "local")).toEqual([]);
  });

  it("treats an empty or blank variable as not configured", () => {
    expect(activeProcessors({ VERCEL: "1", GEMINI_API_KEY: "  ", NEXT_PUBLIC_SENTRY_DSN: "" }, "supabase")).toEqual([
      "Vercel (hosting)",
      "Supabase (database)",
    ]);
  });
});
