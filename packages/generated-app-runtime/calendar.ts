/**
 * Calendar date in a workspace's IANA time zone. Omitting the zone uses the
 * host's local calendar. Server callers without workspace settings pass "UTC".
 * Only use this for defaults, never to reinterpret an existing effective date.
 */
export function todayEffectiveDate(timeZone?: string, now = new Date()): string {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = format.formatToParts(now);
  const part = (name: "year" | "month" | "day") => parts.find(({ type }) => type === name)!.value;
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}
