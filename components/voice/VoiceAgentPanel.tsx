"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { initVoiceState, greetingMessage } from "@/lib/voice/session";
import { isSpeechRecognitionSupported, isSpeechSynthesisSupported, startListening, speak } from "@/lib/voice/speech";
import {
  evaluateGuard,
  readGuardState,
  writeGuardState,
  isLocked,
  formatRemainingLock,
  type GuardState,
} from "@/lib/voice/guard";
import type { VoiceSessionState } from "@/lib/voice/types";
import { readVisitorFaq } from "@/lib/faq/visitor-faq";

interface DisplayMessage {
  role: "agent" | "user";
  text: string;
}

// `processors`: the services that handle what the visitor sends, worked out by the page from the
// configuration (lib/privacy/processors.ts).
export function VoiceAgentPanel({ processors }: { processors: string[] }) {
  const [state, setState] = useState<VoiceSessionState>(() => ({
    ...initVoiceState(),
    turns: [{ role: "agent", text: greetingMessage(), timestamp: new Date() }],
  }));
  const [messages, setMessages] = useState<DisplayMessage[]>([{ role: "agent", text: greetingMessage() }]);
  const [inputValue, setInputValue] = useState("");
  const [listening, setListening] = useState(false);
  const [sending, setSending] = useState(false);
  const [leadId, setLeadId] = useState<string | null>(null);
  // Lazy init reads localStorage once. Safe for SSR/hydration: readGuardState
  // returns the empty default when `window` is undefined, and every piece of UI
  // derived from guardState/nowTick is gated behind `mounted` (false until after
  // hydration), so the server and first client render produce identical DOM.
  const [guardState, setGuardState] = useState<GuardState>(() => readGuardState());
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const sessionIdRef = useRef<string>(crypto.randomUUID());
  const stopListeningRef = useRef<(() => void) | null>(null);

  // Tick every 30s so the lockout countdown stays live.
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  // Browser-capability detection must be deferred past hydration: on the server
  // `window` is undefined, so evaluating it during render would make the server
  // HTML differ from the client's and trigger a hydration mismatch. useSyncExternalStore
  // returns the server snapshot (false) during SSR + hydration, then the client
  // snapshot (true) — the sanctioned hydration-safe "am I on the client" pattern.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );
  const speechSupported = mounted && isSpeechRecognitionSupported();
  const ttsSupported = mounted && isSpeechSynthesisSupported();
  const locked = mounted && isLocked(guardState, nowTick);
  const lockRemaining =
    locked && guardState.lockUntil ? formatRemainingLock(guardState.lockUntil - nowTick) : null;

  async function sendTurn(utterance: string, mode: "voice" | "chat") {
    const trimmed = utterance.trim();
    if (!trimmed || state.done || sending) return;

    // Anti-abuse guard (client-side, lib/voice/guard.ts): stop clearly
    // off-topic / troll input before spending a backend turn, with escalating
    // friction and a persisted 24h lockout. Guard replies are display-only — they
    // never enter `state`, so the FSM and the CRM transcript stay clean.
    const recentUserTexts = messages.filter((m) => m.role === "user").slice(-5).map((m) => m.text);
    const outcome = evaluateGuard(trimmed, recentUserTexts, guardState);
    if (outcome.type !== "allow") {
      setMessages((prev) => [...prev, { role: "user", text: trimmed }, { role: "agent", text: outcome.message }]);
      setInputValue("");
      setGuardState(outcome.state);
      writeGuardState(outcome.state);
      setNowTick(Date.now());
      return;
    }

    setSending(true);
    setMessages((prev) => [...prev, { role: "user", text: trimmed }]);
    setInputValue("");

    try {
      const res = await fetch("/api/voice/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The visitor's own FAQ edits, if any, travel with the turn; the server never stores them.
        body: JSON.stringify({ sessionId: sessionIdRef.current, mode, utterance: trimmed, state, faq: readVisitorFaq() ?? undefined }),
      });

      if (!res.ok) {
        const text =
          res.status === 429
            ? "You're sending messages faster than this chat allows. Please wait a moment and try again."
            : "Sorry, something went wrong. Please try again.";
        setMessages((prev) => [...prev, { role: "agent", text }]);
        return;
      }

      const data = await res.json();
      setState(data.state);
      setMessages((prev) => [...prev, { role: "agent", text: data.agentReply }]);
      if (data.leadId) setLeadId(data.leadId);
      if (mode === "voice" && ttsSupported) speak(data.agentReply);
    } finally {
      setSending(false);
    }
  }

  function handleMicClick() {
    if (listening) {
      stopListeningRef.current?.();
      setListening(false);
      return;
    }
    const stop = startListening(
      (text) => {
        setListening(false);
        sendTurn(text, "voice");
      },
      () => setListening(false)
    );
    if (stop) {
      stopListeningRef.current = stop;
      setListening(true);
    }
  }

  function handleTextSubmit(e: React.FormEvent) {
    e.preventDefault();
    sendTurn(inputValue, "chat");
  }

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      {/* What the visitor needs to know before typing: where their words go and who handles them. */}
      <div
        className="rounded-xl p-4 text-sm"
        style={{ backgroundColor: "rgba(196, 168, 130, 0.15)", border: "1px solid rgba(196, 168, 130, 0.4)" }}
      >
        <p className="font-medium" style={{ color: "var(--color-brand-earth)" }}>
          What runs where
        </p>
        <p style={{ color: "var(--color-neutral-700)" }}>
          Speech recognition and playback use your browser&apos;s built-in speech service (Web Speech API; in some
          browsers, such as Chrome, recognition runs on the browser maker&apos;s servers); each message is processed
          on the server. The agent is designed to connect to a telephony provider such as Twilio, Vapi or Retell AI for
          real phone (PSTN) calls; that adapter is not part of this build. The conversation logic and CRM
          integration below would stay the same.
        </p>
        {processors.length > 0 && (
          <p className="mt-2" style={{ color: "var(--color-neutral-700)" }}>
            Services that handle your messages here: {processors.join(", ")}.
          </p>
        )}
        <p className="mt-2 font-medium" style={{ color: "var(--color-neutral-700)" }}>
          Please don&apos;t share real personal data. This chat is public: the leads it creates appear in a CRM
          that other visitors can open, with email and phone masked, and they are removed by a daily clean-up once
          they are a day old. Use made-up details.
        </p>
      </div>

      {/* Transcript */}
      <div
        className="rounded-xl p-5 space-y-3 max-h-[420px] overflow-y-auto"
        style={{ backgroundColor: "white", border: "1px solid var(--color-neutral-100)" }}
      >
        {messages.map((m, i) => (
          <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <div
              className="max-w-[80%] rounded-xl px-4 py-2 text-sm"
              style={{
                backgroundColor: m.role === "user" ? "var(--color-brand-orange)" : "var(--color-neutral-50)",
                color: m.role === "user" ? "white" : "var(--color-neutral-950)",
              }}
            >
              {/* Rendered as plain, React-escaped text. With a model key configured, an FAQ
                  answer can be reworded by lib/voice/llm.ts, and plain-text rendering is what
                  keeps that text inert. SECURITY GATE: before switching to rich rendering
                  (markdown/links), sanitize link schemes against an https:/tel:/mailto:
                  allowlist. See lib/voice/nlu.ts header. */}
              {m.text}
            </div>
          </div>
        ))}
      </div>

      {leadId && (
        <div className="rounded-xl p-4" style={{ backgroundColor: "#F0FDF4", border: "1px solid #86EFAC" }}>
          <p className="text-sm font-medium" style={{ color: "#15803D" }}>
            ✅ Lead created — this conversation is now in the CRM.
          </p>
          <Link href={`/leads/${leadId}`} className="text-xs" style={{ color: "var(--color-success)" }}>
            View in CRM (staff login required) →
          </Link>
        </div>
      )}

      {locked && (
        <div
          className="rounded-xl p-3 text-sm font-medium"
          style={{ backgroundColor: "#FEF2F2", border: "1px solid #FECACA", color: "#B91C1C" }}
        >
          🚫 This chat is temporarily locked due to off-topic use. Time remaining: {lockRemaining}.
        </div>
      )}

      {/* Input row */}
      <form onSubmit={handleTextSubmit} className="flex gap-2">
        {speechSupported && (
          <button
            type="button"
            onClick={handleMicClick}
            disabled={state.done || locked}
            className="rounded-full w-11 h-11 flex-shrink-0 flex items-center justify-center text-lg transition-opacity disabled:opacity-50"
            style={{
              backgroundColor: listening ? "#DC2626" : "var(--color-brand-orange)",
              color: "white",
            }}
            aria-label={listening ? "Stop listening" : "Start speaking"}
          >
            {listening ? "⏹" : "🎙"}
          </button>
        )}
        <input
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          disabled={state.done || sending || locked}
          placeholder={locked ? "Chat locked" : speechSupported ? "Or type instead…" : "Type your message…"}
          className="min-w-0 flex-1 rounded-lg px-3 py-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-brand-orange-hover disabled:opacity-60"
          style={{ border: "1px solid var(--color-neutral-200)" }}
        />
        <button
          type="submit"
          disabled={state.done || sending || locked || !inputValue.trim()}
          className="rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          style={{ backgroundColor: "var(--color-brand-orange)" }}
        >
          Send
        </button>
      </form>

      {mounted && !speechSupported && (
        <p className="text-xs text-center" style={{ color: "var(--color-neutral-400)" }}>
          Voice input isn&apos;t supported in this browser — chat works the same conversation engine.
        </p>
      )}
    </div>
  );
}
