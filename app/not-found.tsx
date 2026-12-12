import Link from "next/link";
import { SiteHeader } from "@/components/site/SiteHeader";
import { SiteFooter } from "@/components/site/SiteFooter";

export default function NotFound() {
  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />

      <section className="flex-1" style={{ backgroundColor: "var(--color-brand-forest)" }}>
        <div className="max-w-6xl mx-auto px-6 py-20 md:py-28">
          <div className="max-w-2xl">
            <span
              className="inline-block text-xs font-semibold uppercase tracking-wider px-3 py-1 rounded-full mb-5"
              style={{ border: "1px solid var(--color-brand-sand)", color: "var(--color-brand-sand)" }}
            >
              404 · Page not found
            </span>
            <h1 className="font-serif text-4xl md:text-6xl leading-tight text-white">
              This road doesn&apos;t lead anywhere.
            </h1>
            <p className="mt-5 text-lg leading-relaxed" style={{ color: "rgba(255,255,255,0.75)" }}>
              The page you are looking for does not exist or has moved. Head back home, or sign in to
              the staff CRM.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/"
                className="rounded-full px-6 py-3 text-sm font-semibold text-white transition-opacity hover:opacity-90"
                style={{ backgroundColor: "var(--color-brand-orange)" }}
              >
                Back to home
              </Link>
              <Link
                href="/login"
                className="rounded-full px-6 py-3 text-sm font-semibold transition-colors"
                style={{ backgroundColor: "rgba(255,255,255,0.1)", color: "white" }}
              >
                Staff login
              </Link>
            </div>
          </div>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}
