import { describe, expect, it } from "vitest";
import type { ErrorEvent } from "@sentry/nextjs";
import { maskPersonalData, scrubBreadcrumb, scrubEvent, sentryOptions } from "./sentry-options";

function eventWithVisitorData(): ErrorEvent {
  return {
    type: undefined,
    message: "Intake failed",
    request: {
      url: "https://example.com/api/intake/form-web?email=jamie@example.com",
      method: "POST",
      data: { name: "Jamie Visitor", email: "jamie@example.com", phone: "+1 555 010 0199" },
      cookies: { rv_session: "signed-value" },
      query_string: "email=jamie@example.com",
      headers: {
        "content-type": "application/json",
        "User-Agent": "Mozilla/5.0",
        Referer: "https://example.com/intake?email=jamie@example.com",
        Authorization: "Bearer secret",
        Cookie: "rv_session=signed-value",
        "x-forwarded-for": "203.0.113.7",
        "x-vercel-forwarded-for": "203.0.113.7",
        "x-vercel-ip-city": "Austin",
        "x-vercel-ip-country": "US",
      },
    },
    user: { email: "jamie@example.com", ip_address: "203.0.113.7" },
    extra: { body: { email: "jamie@example.com" } },
    breadcrumbs: [
      { category: "console", message: "lead jamie@example.com" },
      { category: "navigation", data: { from: "/", to: "/intake" } },
      { category: "ui.click", timestamp: 1700000000, message: 'a[aria-label="Open lead Jamie Visitor"]' },
    ],
  };
}

describe("scrubEvent", () => {
  it("removes what a visitor typed and who they are", () => {
    const event = scrubEvent(eventWithVisitorData());

    expect(event.request?.data).toBeUndefined();
    expect(event.request?.cookies).toBeUndefined();
    expect(event.request?.query_string).toBeUndefined();
    expect(event.user).toBeUndefined();
    expect(event.extra).toBeUndefined();
  });

  it("keeps only the user-agent header, so no auth, address or geo header leaves the app", () => {
    const event = scrubEvent(eventWithVisitorData());

    expect(event.request?.headers).toEqual({ "User-Agent": "Mozilla/5.0" });
  });

  it("drops the local variables of every stack frame", () => {
    const event = scrubEvent({
      type: undefined,
      exception: {
        values: [
          {
            type: "Error",
            value: "Booking failed",
            stacktrace: {
              frames: [
                { function: "createLead", vars: { name: "Jamie Visitor", email: "jamie@example.com" } },
                { function: "handler", lineno: 12 },
              ],
            },
          },
        ],
      },
    });

    expect(event.exception?.values?.[0].stacktrace?.frames).toEqual([
      { function: "createLead" },
      { function: "handler", lineno: 12 },
    ]);
  });

  it("keeps the error itself, drops console breadcrumbs and strips click breadcrumbs", () => {
    const event = scrubEvent(eventWithVisitorData());

    expect(event.message).toBe("Intake failed");
    expect(event.request?.url).toBe("https://example.com/api/intake/form-web");
    expect(event.breadcrumbs).toEqual([
      { category: "navigation", data: { from: "/", to: "/intake" } },
      { category: "ui.click", timestamp: 1700000000 },
    ]);
  });

  it("leaves an event without request data untouched", () => {
    const event = scrubEvent({ type: undefined, message: "plain" });

    expect(event).toEqual({ type: undefined, message: "plain" });
  });

  it("keeps only the contexts the SDK fills about the environment, without the visitor's locale or time zone", () => {
    const event = scrubEvent({
      type: undefined,
      contexts: {
        os: { name: "Linux" },
        runtime: { name: "node", version: "22" },
        trace: { trace_id: "abc", span_id: "def" },
        culture: { locale: "en-US", timezone: "America/Bogota" },
        lead: { email: "jamie@example.com" },
      },
    });

    expect(Object.keys(event.contexts ?? {}).sort()).toEqual(["os", "runtime", "trace"]);
  });

  it("masks email addresses and phone-like numbers in the error message", () => {
    const event = scrubEvent({
      type: undefined,
      message: "Lead rejected for jamie@example.com",
      exception: {
        values: [{ type: "ZodError", value: "Invalid phone +1 (555) 010-0199 for jamie@example.com" }],
      },
    });

    expect(event.message).toBe("Lead rejected for [email]");
    expect(event.exception?.values?.[0].value).toBe("Invalid phone [number] for [email]");
    expect(event.exception?.values?.[0].type).toBe("ZodError");
  });
});

describe("maskPersonalData", () => {
  it("keeps short numbers such as counts and status codes", () => {
    expect(maskPersonalData("Request failed with status 500 after 3 retries")).toBe(
      "Request failed with status 500 after 3 retries",
    );
  });
});

describe("scrubBreadcrumb", () => {
  it("drops console breadcrumbs", () => {
    expect(scrubBreadcrumb({ category: "console", message: "lead jamie@example.com" })).toBeNull();
  });

  it("keeps only that a click or an input happened, and when", () => {
    const click = scrubBreadcrumb({
      category: "ui.click",
      type: "default",
      level: "info",
      timestamp: 1700000000,
      message: 'div.card > a[aria-label="Open lead Jamie Visitor"][title="jamie@example.com"]',
      data: { "ui.component_name": "LeadCard" },
    });
    const input = scrubBreadcrumb({
      category: "ui.input",
      timestamp: 1700000001,
      message: 'input[name="phone"][title="+1 555 010 0199"]',
    });

    expect(click).toEqual({ category: "ui.click", type: "default", level: "info", timestamp: 1700000000 });
    expect(input).toEqual({ category: "ui.input", timestamp: 1700000001 });
  });

  it("keeps navigation and fetch breadcrumbs as they are", () => {
    const navigation = { category: "navigation", data: { from: "/pipeline", to: "/contacts" } };
    const fetch = { category: "fetch", type: "http", data: { method: "PATCH", url: "/api/pipeline/abc/stage", status_code: 200 } };

    expect(scrubBreadcrumb(navigation)).toEqual(navigation);
    expect(scrubBreadcrumb(fetch)).toEqual(fetch);
  });
});

describe("sentryOptions", () => {
  it("stays off without a DSN", () => {
    const options = sentryOptions(undefined, undefined);

    expect(options.enabled).toBe(false);
    expect(options.environment).toBe("development");
  });

  it("reports errors only, through scrubEvent, when a DSN is set", () => {
    const options = sentryOptions("https://token@ingest.example.com/1", "production");

    expect(options.enabled).toBe(true);
    expect(options.environment).toBe("production");
    expect(options.tracesSampleRate).toBe(0);
    expect(options.beforeSend).toBe(scrubEvent);
    expect(options.beforeBreadcrumb).toBe(scrubBreadcrumb);
  });

  it("tells the SDK to collect no user info, cookies, bodies, query strings or local variables", () => {
    const { dataCollection } = sentryOptions("https://token@ingest.example.com/1", "production");

    expect(dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: { request: { allow: ["user-agent"] }, response: false },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 5,
    });
  });
});
