// Dates render the same text on the server and in the browser: a fixed locale and the fictional
// company's time zone. Without them, a client component formats on the server with en-US and UTC and
// in the browser with the visitor's own locale and zone, and React throws a hydration error (#418).
// The 24-hour clock avoids the AM/PM separator, which differs between ICU versions.
export const APP_LOCALE = "en-US";
export const APP_TIME_ZONE = "America/Denver";

const dateTimeFormat = new Intl.DateTimeFormat(APP_LOCALE, {
  timeZone: APP_TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const dateFormat = new Intl.DateTimeFormat(APP_LOCALE, {
  timeZone: APP_TIME_ZONE,
  year: "numeric",
  month: "short",
  day: "numeric",
});

type DateInput = Date | string | number;

// "Jul 15, 2026, 00:35"
export function formatDateTime(value: DateInput): string {
  return dateTimeFormat.format(new Date(value));
}

// "Jul 15, 2026"
export function formatDate(value: DateInput): string {
  return dateFormat.format(new Date(value));
}
