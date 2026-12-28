import { expect, test } from "vitest";
import { todayEffectiveDate } from "../src/calendar";

test.each([
  ["America/New_York", "2026-01-01T04:59:59Z", "2025-12-31"],
  ["America/New_York", "2026-01-01T05:00:00Z", "2026-01-01"],
  ["America/New_York", "2026-03-09T04:00:00Z", "2026-03-09"],
  ["America/New_York", "2026-11-02T04:59:59Z", "2026-11-01"],
  ["Asia/Kathmandu", "2028-02-28T18:15:00Z", "2028-02-29"],
  ["Pacific/Kiritimati", "2026-12-31T10:00:00Z", "2027-01-01"],
  ["UTC", "2026-01-01T00:00:00Z", "2026-01-01"],
])("%s resolves %s to %s", (zone, instant, expected) => {
  expect(todayEffectiveDate(zone, new Date(instant))).toBe(expected);
});

test("unconfigured callers keep the local day and invalid zones do not silently fall back", () => {
  expect(todayEffectiveDate(undefined, new Date(2026, 2, 1, 23, 59))).toBe("2026-03-01");
  expect(() => todayEffectiveDate("Mars/Olympus")).toThrow(RangeError);
});
