import { faqStore } from "./store";
import type { FaqEntry } from "./types";

// The shared base is read-only at run time: visitors edit their own copy in the browser
// (lib/faq/visitor-faq.ts), never this one.
export function listFAQ(): FaqEntry[] {
  return [...faqStore].sort((a, b) => a.category.localeCompare(b.category));
}
