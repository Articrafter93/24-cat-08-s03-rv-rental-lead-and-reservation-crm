// The services that handle what a visitor sends through the public chat, for the notice on /voice.
// Worked out from the configuration, so the notice can never name a service that is switched off or
// leave out one that is on. The /voice page is static, so this runs at build time: changing one of
// these variables in Vercel takes a new deployment, which rebuilds the notice with it.

type Env = Record<string, string | undefined>;

function isSet(value: string | undefined): boolean {
  return Boolean(value?.trim());
}

export function activeProcessors(env: Env, databaseMode: "local" | "supabase"): string[] {
  const processors: string[] = [];
  if (isSet(env.VERCEL)) processors.push("Vercel (hosting)");
  if (databaseMode === "supabase") processors.push("Supabase (database)");
  if (isSet(env.GEMINI_API_KEY)) processors.push("Google Gemini (language model)");
  if (isSet(env.ANTHROPIC_API_KEY)) processors.push("Anthropic Claude (language model)");
  // With a Resend key the operator gets an internal alert that names the lead, even when no email
  // goes to the visitor. With Upstash, the visitor's IP address is the rate-limit key.
  if (isSet(env.RESEND_API_KEY)) processors.push("Resend (email)");
  if (isSet(env.UPSTASH_REDIS_REST_URL) && isSet(env.UPSTASH_REDIS_REST_TOKEN)) processors.push("Upstash (rate limiting)");
  if (isSet(env.NEXT_PUBLIC_SENTRY_DSN)) processors.push("Better Stack (error reports)");
  return processors;
}
