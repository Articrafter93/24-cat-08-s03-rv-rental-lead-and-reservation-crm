import { afterEach, describe, expect, it, vi } from "vitest";
import { getDataMode } from "./mode";

afterEach(() => vi.unstubAllEnvs());

describe("getDataMode", () => {
  it("defaults to the in-memory store", () => {
    vi.stubEnv("DATA_SOURCE_MODE", "");
    vi.stubEnv("VERCEL_ENV", "");
    expect(getDataMode()).toBe("local");
  });

  it("uses the database in production when it is configured", () => {
    vi.stubEnv("DATA_SOURCE_MODE", "supabase");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(getDataMode()).toBe("supabase");
  });

  it("keeps Vercel previews off the demo database even when it is configured", () => {
    vi.stubEnv("DATA_SOURCE_MODE", "supabase");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(getDataMode()).toBe("local");
  });
});
