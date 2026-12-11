# PORTFOLIO DESCRIPTION

**Project:** RV Rental Lead & Reservation CRM
**Category:** CAT-08 — CRM, RevOps & Commercial Automation
**Public URL:** https://rv-rental-lead-and-reservation-crm.vercel.app
**Repository:** https://github.com/Articrafter93/24-cat-08-s03-rv-rental-lead-and-reservation-crm

## Executive summary
An end-to-end customer-communication system for a fictional premium RV rental business. An inbound voice/chat agent answers FAQs, qualifies reservations through slot-filling, escalates to a human when needed, and turns every completed booking request or hand-off into a classified lead in a working CRM, so a finished request is never lost.

## Purpose and goals
Show a realistic revenue-operations product where an automated front line and a staff CRM are one system: capture demand from any channel, never lose a lead, and give the team a live operational picture, while keeping any language model on a tight leash so it can never misstate a policy figure or over-promise availability.

## What it can do
- **Voice/chat agent**: answers questions from an editable knowledge base, captures a reservation (dates, group size, RV type), and creates a lead.
- **Staff CRM**: dashboard KPIs, a six-stage pipeline with stage and owner changes, hot-lead alerts, follow-up sequences, and per-lead detail with the full transcript.
- **Editable knowledge base** that non-technical staff manage without engineering. On the public demo each visitor's edits stay in their own browser.
- **Frictionless demo login**: role-labeled demo accounts, pre-filled password, logout.

## Architecture and framework
Next.js 16 (App Router, Server Components) and TypeScript. A deterministic finite-state machine is the source of truth for the conversation. An optional Google Gemini layer can enrich it at an async boundary (semantic FAQ matching, destination extraction, tone naturalization) with a mechanical guarantee that it never alters a numeric figure; it is off in the live demo, which runs fully deterministic. Leads persist to Postgres through Prisma, so a lead created by the agent survives across serverless invocations. A daily job deletes the leads visitors create once they are a day old.

## Tools involved
- Next.js 16, React 19, TypeScript, Tailwind CSS 4
- Vercel (hosting and the daily cron job)
- Prisma and Supabase Postgres (dedicated schema)
- Upstash Redis for shared rate limits, when configured
- Better Stack Errors through the Sentry SDK (error tracking)
- Vitest (behavior tests for the conversation engine, the CRM rules, privacy and the API contracts)

## Integrations and external services
Supabase Postgres for persistence, server-side only through Prisma, with no client-side database key. Speech recognition and playback use the browser's built-in speech service (Web Speech API; in some browsers, such as Chrome, recognition runs on the browser maker's servers); each message is processed on the server. The agent is designed to connect to a telephony provider such as Twilio, Vapi or Retell AI for real phone calls; that adapter is not part of this build. Lead emails (Resend) are switched off in the exhibition and follow-up steps are recorded as simulated; lead classification is rule-based unless an Anthropic key is configured.

## Guide for recruiter or client
Open the public URL and click **Talk to an Agent**. Ask a policy question (for example "are pets allowed?") or say you want to book a trip; the agent collects the details and confirms it created a lead. Please use made-up details: the chat is public. Then open **Staff Login**, pick a demo account (password pre-filled) and check the **Pipeline**: the lead you just created is there, with its email and phone masked. The dashboard, alerts, follow-up and knowledge base all work on fictional data.
