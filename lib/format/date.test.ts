import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime } from "./date";

describe("date formatting", () => {
  it("formats in the company time zone, not in the runtime's", () => {
    // 06:35 UTC in July is 00:35 in Denver (UTC-6, daylight time).
    expect(formatDateTime(new Date("2026-07-15T06:35:15Z"))).toBe("Jul 15, 2026, 00:35");
    // 18:00 UTC in January is 11:00 in Denver (UTC-7, standard time).
    expect(formatDateTime("2026-01-10T18:00:00Z")).toBe("Jan 10, 2026, 11:00");
  });

  it("puts the date on the company's day when UTC is already on the next one", () => {
    expect(formatDate("2026-07-15T03:00:00Z")).toBe("Jul 14, 2026");
  });

  it("accepts a Date, an ISO string and a timestamp alike", () => {
    const iso = "2026-07-15T06:35:15Z";
    const expected = formatDateTime(iso);
    expect(formatDateTime(new Date(iso))).toBe(expected);
    expect(formatDateTime(Date.parse(iso))).toBe(expected);
  });
});
