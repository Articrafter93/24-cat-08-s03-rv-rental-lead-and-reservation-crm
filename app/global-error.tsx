"use client";

// Last-resort error page: it replaces the root layout when the app itself fails to render, so it
// brings its own <html> and <body>. It reports the error to error tracking and offers a way back.
import * as Sentry from "@sentry/nextjs";
import Link from "next/link";
import { useEffect } from "react";
import "./globals.css";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col" style={{ backgroundColor: "var(--color-brand-forest)" }}>
        <main className="flex-1">
          <div className="max-w-6xl mx-auto px-6 py-20 md:py-28">
            <div className="max-w-2xl">
              <span
                className="inline-block text-xs font-semibold uppercase tracking-wider px-3 py-1 rounded-full mb-5"
                style={{ border: "1px solid var(--color-brand-sand)", color: "var(--color-brand-sand)" }}
              >
                Something went wrong
              </span>
              <h1 className="font-serif text-4xl md:text-6xl leading-tight text-white">
                We hit a pothole.
              </h1>
              <p className="mt-5 text-lg leading-relaxed" style={{ color: "rgba(255,255,255,0.75)" }}>
                The page could not be displayed. Try again, or head back home.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={reset}
                  className="rounded-full px-6 py-3 text-sm font-semibold text-white transition-opacity hover:opacity-90"
                  style={{ backgroundColor: "var(--color-brand-orange)" }}
                >
                  Try again
                </button>
                <Link
                  href="/"
                  className="rounded-full px-6 py-3 text-sm font-semibold transition-colors"
                  style={{ backgroundColor: "rgba(255,255,255,0.1)", color: "white" }}
                >
                  Back to home
                </Link>
              </div>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
