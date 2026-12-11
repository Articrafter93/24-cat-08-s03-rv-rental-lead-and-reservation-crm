import { randomBytes } from "node:crypto";
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";

// Per-build key for the demo session cookie signature. Listed under `env` below, so Next replaces
// process.env.DEMO_SESSION_SECRET with this literal at compile time, in the only module that reads
// it: lib/auth/session-key.ts, which is server-only. It is deliberately not a NEXT_PUBLIC_ variable.
// The first load of this file generates it; later loads in the same build process see it in
// process.env and keep it. A value set in the build environment is used instead, but an empty or
// short one is not accepted: empty means "generate one", short stops the build.
const providedSessionKey = process.env.DEMO_SESSION_SECRET;
if (providedSessionKey && providedSessionKey.length < 32) {
  throw new Error("DEMO_SESSION_SECRET must be at least 32 characters long, or unset so the build generates one");
}
process.env.DEMO_SESSION_SECRET = providedSessionKey || randomBytes(32).toString("hex");

const nextConfig: NextConfig = {
  // typedRoutes removed — causes strict type errors with dynamic href strings
  env: {
    DEMO_SESSION_SECRET: process.env.DEMO_SESSION_SECRET,
  },
  experimental: {
    // No upgrade reminders during `next dev` and `next build`, so `next dev` does not add them to
    // AGENTS.md. The agent-rules block it keeps there is committed as Next 16.5 writes it, so a
    // local run leaves the working tree clean.
    agentUpgrade: false,
  },
};

// Error tracking (Better Stack Errors, through the Sentry SDK). Build-time options only: no source
// map upload and no release management, so the build needs no Sentry account or token, and no
// telemetry is sent about the build itself.
export default withSentryConfig(nextConfig, {
  silent: true,
  telemetry: false,
  sourcemaps: { disable: true },
  release: { create: false, finalize: false },
});
