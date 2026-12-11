import type { Breadcrumb, ErrorEvent, init } from "@sentry/nextjs";

// Error tracking goes to Better Stack Errors through the Sentry SDK (Better Stack ingests the Sentry
// protocol). One set of options is shared by the browser, Node and Edge runtimes so the three can
// never drift apart on what leaves the app.
//
// Visitors type their own name, email, phone and trip details into the public intake form and the
// voice agent. None of that may travel with an error report, so the event is stripped before it is
// sent: request body, cookies, query string, auth headers, user, extra data and any context the SDK
// did not fill itself. Console breadcrumbs go too, because a log line can quote a request; click and
// input breadcrumbs keep only that they happened, because the SDK describes the element with its id,
// classes, aria-label, title, name and alt, and a label can name a lead. The error message keeps no email address
// or phone-like number, because a validation error can quote what a visitor typed.
//
// The IP address is personal data too. The SDK is told not to collect it (see DATA_COLLECTION), and the
// request keeps only the user-agent header: an allowlist, so the address and geo headers the hosting
// platform adds (x-vercel-forwarded-for, x-vercel-ip-*) and any header added later never leave the app.
// The user-agent stays because browser- and OS-specific bugs cannot be fixed without it, and on its own
// it identifies no one.

const KEPT_HEADER_NAMES = ["user-agent"];
const KEPT_HEADERS = new Set(KEPT_HEADER_NAMES);

type SentryInitOptions = NonNullable<Parameters<typeof init>[0]>;

// What the SDK may collect on its own. Since SDK 11 this replaces sendDefaultPii, and every key left out
// defaults to collecting: user info (on the server the SDK copies the client IP from x-forwarded-for into
// the event; in the browser it lets the ingest infer it), cookies, headers, bodies and query strings, plus
// the local variables of each stack frame if local-variable capture is ever switched on. The allowlist
// only masks the values of other headers; scrubEvent is what removes their names.
// `Required` and `satisfies` make the build fail when an SDK upgrade renames or removes a key, or adds one
// that would otherwise default to collecting, instead of ignoring it, which is how sendDefaultPii
// stopped working in SDK 11.
const DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: { allow: KEPT_HEADER_NAMES }, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  // Lines of source code around each stack frame: the app's own code, not visitor data.
  frameContextLines: 5,
} satisfies Required<NonNullable<SentryInitOptions["dataCollection"]>>;

// Contexts the SDK fills with facts about the environment (OS, browser, runtime, trace ids). Any other
// context would have been attached by code, possibly with request values in it, so it is dropped. So is
// the culture context: in the browser its locale and time zone hint at where the visitor is, and the
// user-agent already gives what a browser-specific bug needs.
const SAFE_CONTEXTS = new Set(["os", "browser", "runtime", "device", "trace", "app", "cloud_resource"]);

const EMAIL_ADDRESS = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// Seven or more digits, with the separators people type in phone numbers. Dates in a message are
// masked too: an error report loses little by that, and a phone number is never let through.
const LONG_NUMBER = /\+?\d(?:[\s().-]{0,2}\d){6,}/g;

export function maskPersonalData(text: string): string {
  return text.replace(EMAIL_ADDRESS, "[email]").replace(LONG_NUMBER, "[number]");
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.query_string;
    // The URL keeps its path, never its query string: that can carry the same values.
    if (event.request.url) event.request.url = event.request.url.split("?")[0];
    if (event.request.headers) {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(event.request.headers)) {
        if (KEPT_HEADERS.has(name.toLowerCase())) headers[name] = value;
      }
      event.request.headers = headers;
    }
  }
  delete event.user;
  // Free-form extra data is where a caller would attach request values; it never leaves the app.
  delete event.extra;
  if (event.contexts) {
    event.contexts = Object.fromEntries(
      Object.entries(event.contexts).filter(([name]) => SAFE_CONTEXTS.has(name)),
    );
  }
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = maskPersonalData(exception.value);
    // Local variables are already off in DATA_COLLECTION; this keeps them out even if an integration adds them.
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }
  if (typeof event.message === "string") event.message = maskPersonalData(event.message);
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb).filter((crumb) => crumb !== null);
  }
  return event;
}

// One rule for breadcrumbs, applied when they are recorded (beforeBreadcrumb) and again on the event.
// Console lines go entirely. A ui.click or ui.input breadcrumb keeps only that it happened and when:
// its message is a selector built from the element's attributes, and its data can hold a component name.
export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  if (crumb.category === "console") return null;
  if (crumb.category?.startsWith("ui.")) {
    const { category, timestamp, type, level } = crumb;
    return { category, timestamp, type, level };
  }
  return crumb;
}

// The DSN is public by design (it ships in the browser bundle). Without it the SDK stays off, which is
// the case in preview deployments, in tests and on a laptop that has no DSN set. With it, any build
// reports errors: production, or a local build run once to check that error reports arrive.
export function sentryOptions(dsn: string | undefined, environment: string | undefined) {
  return {
    dsn,
    enabled: Boolean(dsn),
    environment: environment || "development",
    dataCollection: DATA_COLLECTION,
    // Errors only. No performance traces, no session replay: they would spend the free quota and
    // could capture what a visitor types.
    tracesSampleRate: 0,
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  } satisfies SentryInitOptions;
}
