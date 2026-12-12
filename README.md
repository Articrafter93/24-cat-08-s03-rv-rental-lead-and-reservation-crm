# RV Rental Lead & Reservation CRM — AI voice/chat agent for RV Corp

An end-to-end demo of **AI-driven customer communication for a premium RV rental business**: an
inbound voice/chat agent that answers FAQs, qualifies reservations, escalates to humans when needed,
and turns every completed booking request or hand-off into a lead in a CRM that classifies it and triggers
follow-up.

It covers the whole operational chain of an AI-assisted front desk: **inbound inquiry → AI first-line
handling → structured capture → CRM → team action.**

> **Live demo: https://rv-rental-lead-and-reservation-crm.vercel.app** — no setup. Sign in with a
> pre-filled demo account. Leads are stored in a sandbox Postgres database seeded with fictional data,
> and the conversation engine needs no API keys.

---

## What to try (2 minutes)

1. **`/`** — the marketing landing page.
2. **`/voice`** — talk to the agent. Ask *"do you allow pets?"* (FAQ), then say *"I want to rent an RV"*
   and answer its questions (reservation qualification). Or say *"I need to talk to a human about a refund"*
   (escalation).
3. **`/login`** — sign in to the staff CRM (pick a demo account, password is pre-filled — no signup).
4. **`/pipeline`** — once the agent has your name and email, watch the request you just made appear as a
   classified lead, then open it to see the request summary, the structured reservation, and the full transcript.
5. **`/knowledge`** — edit the FAQ knowledge base the agent answers from (no engineering needed). On this public
   site your edits stay in your browser: the agent answers you from them, and no other visitor sees them.
6. **`/how-it-works`** — the call-flow diagram and escalation logic.

---

## The operational chain

```
Inbound (voice / chat)
      │
      ▼
Greet & detect intent ──► FAQ answer (from editable knowledge base)
      │
      ├──► Reservation qualification (dates · group size · RV type · intent)
      │
      └──► Escalate to human (breakdown / refund / existing booking / repeated failure / on request)
      │
      ▼
CRM lead  ──►  Lead classification, rule-based (type · urgency · intent · booking readiness)
          ──►  enters the pipeline at New; staff assign the owner
          ──►  differentiated follow-up sequence
          ──►  instant alert for hot leads and urgent support requests
```

## Stack, and why

| Piece | Why it is here |
|---|---|
| Next.js 16 (App Router) | Pages, API routes and the auth proxy ship as one deployment, and the conversation engine runs server-side behind `/api/voice/turn`. |
| TypeScript | One set of types from the conversation state to the CRM records, checked at build time. |
| Tailwind CSS 4 | Styles live next to the markup, with no separate stylesheet layer to keep in sync. |
| Prisma + PostgreSQL | A typed schema behind the same call surface as the in-memory store, so `DATA_SOURCE_MODE` switches storage without touching any caller. |
| Zod | Validates every request body at the API boundary (demo login, intake, pipeline changes, voice turns) and the FAQ copy each visitor's browser sends. |
| Upstash Redis | Rate-limit counters shared by every serverless instance; without it, each instance counts in memory. |
| Resend | Transactional email; emails to a lead stay off unless `LEAD_EMAILS_ENABLED=true`, so the public demo never writes to an address a visitor typed. |
| Sentry SDK → Better Stack | A standard error-reporting SDK that Better Stack ingests; the build needs no account or token, only an optional DSN. |
| Vitest | Runs the TypeScript tests natively, fast enough to run on every change. |
| Web Speech API | Voice in the browser with no telephony account; the same state machine also serves text chat. |
| Gemini and Anthropic SDKs | Optional model layers, off in the live demo: the deterministic engine stays the source of truth, and model output is validated before use. |

## Architecture

- **Conversation engine** (`lib/voice/`): a channel-agnostic state machine — the same logic drives
  both the voice channel (browser Web Speech API) and text chat. Deterministic NLU (slot extraction,
  intent & escalation detection) with **no hard dependency on an external model**, so a demo
  conversation never dead-ends on a failed API call. Runs server-side (`/api/voice/turn`).
- **Knowledge base** (`lib/faq/`): a read-only shared FAQ plus each visitor's own edited copy, kept in their
  browser and sent with every agent turn (`lib/faq/visitor-faq.ts`, validated and bounded on the server), with
  deterministic keyword retrieval the agent queries before answering.
- **CRM core** (`lib/data/`): multichannel intake (`/api/intake/[source]` — web, email, chat, voice)
  with HMAC-verified webhooks and idempotent dedup, rule-based lead classification, a 6-stage pipeline, and
  differentiated follow-up sequences.
- **Dual data mode** (`DATA_SOURCE_MODE`): an in-memory store (default — the reason this runs with no
  setup) and a Prisma/PostgreSQL implementation for deployment, behind one call surface.
- **Auth:** frictionless demo login (account picker + pre-filled sandbox credential + logout). The
  session cookie is HMAC-signed with a key generated per build (`next.config.ts`) and read only by a
  `server-only` module (`lib/auth/session-key.ts`); one rule (`lib/auth/demo-session.ts`) decides the
  session for the proxy, the pages and the API routes.
- **Public surface hardening:** rate limits on the voice agent, the intake and the demo login
  (`lib/security/rate-limit.ts`: shared through Upstash Redis when configured, per instance in memory
  otherwise); the in-app intake form only accepts signed-in, same-origin requests and every other
  channel needs an HMAC signature; the daily cron fails closed without `CRON_SECRET`, first deletes the
  leads visitors created once they are a day old, then advances the follow-up sequences, which this
  exhibition records as simulated instead of emailing (`LEAD_EMAILS_ENABLED`); and every lead a visitor
  creates (through `/voice` or the `/intake` form) has its email and phone masked in every CRM view,
  while the seeded fictional leads are shown as they are (`lib/privacy/public-channel.ts`).
- **Error tracking:** Better Stack through the Sentry SDK (`instrumentation.ts`, `instrumentation-client.ts`),
  off without `NEXT_PUBLIC_SENTRY_DSN`. Reports carry no request body, cookies, query string, local
  variables or user, and of the request headers only the user-agent is kept. The SDK sends no IP address
  and asks the ingest not to infer one from the browser's connection (`lib/observability/sentry-options.ts`).

## How this maps to production

This deployment is **sandbox-first** and says so:

| Layer | This demo | Designed to connect to |
|---|---|---|
| Voice channel | Browser Web Speech API | Twilio / Vapi / Retell AI for real PSTN calls (adapter not included) |
| Reasoning | Deterministic NLU and rule-based lead classification; optional Google Gemini and Anthropic Claude layers, off in the live demo | A hosted language model behind the same output validation |
| Data store | Postgres in the live demo; in memory locally and in previews | Managed Postgres |
| Orchestration | In-app | Make.com / n8n / GoHighLevel |

The **conversation logic and CRM integration are identical** across both — only the transport and
persistence layers change.

## Run locally

```bash
npm install          # its postinstall script runs `prisma generate`
npm run dev          # DATA_SOURCE_MODE defaults to "local" — no database needed
```

The data layer imports the generated Prisma client even in local mode, so if you install with
`--ignore-scripts`, run `npm run postinstall` before `npm run dev`.

Open `http://localhost:3000`. The demo login works in development with no setup; a production
build (a Vercel preview included) only has it when `NEXT_PUBLIC_DEMO_AUTH=enabled` is set **at build
time** (Next inlines it, so setting it later needs a new build). The session signing key needs no
setup either: `next.config.ts` generates one per build; an optional `DEMO_SESSION_SECRET` of at least
32 characters replaces it. Tests: `npm test`.

## Notes

- Fictional company, seeded with **fictional data only**. The public chat and the intake form accept whatever
  a visitor types, so please use made-up details: those leads are masked in every CRM view and removed by a
  daily clean-up once they are a day old.
- The demo login credential is intentionally visible (it is a public demo login, not a real auth system)
  and is disabled in production builds unless explicitly enabled for exhibition.
- No secrets are committed; all keys are read from the environment.
