export type DataMode = "local" | "supabase";

// Default is "local": the demo must run without a live Supabase project
// (a free-tier Supabase project pauses after about 7 days without activity).
//
// Vercel preview deployments always use the in-memory store, whatever DATA_SOURCE_MODE says: a
// preview gets this project's variables too, and on 2026-11-11 a test lead typed into a pull-request
// preview landed in the live demo pipeline. Only production writes to the demo database.
export function getDataMode(): DataMode {
  if (process.env.VERCEL_ENV === "preview") return "local";
  return process.env.DATA_SOURCE_MODE === "supabase" ? "supabase" : "local";
}
