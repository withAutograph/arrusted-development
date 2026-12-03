// Shared pure formatting and date/currency validation helpers for DataTable and GroupedGrid.
//
// React-free (lives in `packages/engines/format`) so both `@autograph/compositions`
// and `@modules/editable-grid/grouped-grid` share one formatting and calendar-date
// contract without pulling the full compositions registry barrel into `@arrusted/ui/grid-advanced`.

export const TABLE_AGGREGATES = ["sum", "average", "min", "max", "count"] as const;
export type TableAggregate = (typeof TABLE_AGGREGATES)[number];

/** Maps the canonical aggregate vocabulary (`average`) to AG Grid's built-in aggFunc name (`avg`). */
export function toAgGridAggFunc(
  aggregate: TableAggregate,
): "sum" | "avg" | "min" | "max" | "count" {
  return aggregate === "average" ? "avg" : aggregate;
}

const FALLBACK_CURRENCIES = [
  "AUD",
  "BRL",
  "CAD",
  "CHF",
  "CNY",
  "EUR",
  "GBP",
  "HKD",
  "INR",
  "JPY",
  "MXN",
  "NZD",
  "SEK",
  "SGD",
  "USD",
];

let currencyCache: Set<string> | undefined;

export function isKnownCurrencyCode(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  if (!currencyCache) {
    const intl = Intl as unknown as { supportedValuesOf?: (key: "currency") => string[] };
    currencyCache = new Set(intl.supportedValuesOf?.("currency") ?? FALLBACK_CURRENCIES);
  }
  return currencyCache.has(code);
}

/**
 * Parses an ISO date (`YYYY-MM-DD`) or ISO date-time (`YYYY-MM-DDT...`).
 * Validates exact calendar components so impossible dates like `2026-02-31` or
 * non-leap `2026-02-29` are rejected instead of silently rolled forward by `Date.parse`.
 */
export function parseIsoCalendarDate(value: string): { time: number; dateOnly: boolean } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return null;
  }
  const dateOnly = value.length === 10;
  const time = Date.parse(dateOnly ? `${value}T00:00:00Z` : value);
  return Number.isNaN(time) ? null : { time, dateOnly };
}

export type TableNumericFormatOptions = {
  type: "number" | "currency" | "percent";
  currency?: string;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  signed?: boolean;
  percentBasis?: "fraction" | "hundred";
  locale?: string;
};

const MAX_FORMATTER_CACHE = 64;
const numberFormatCache = new Map<string, Intl.NumberFormat>();
const dateFormatCache = new Map<string, Intl.DateTimeFormat>();

function getNumberFormatter(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = JSON.stringify([locale, options]);
  const cached = numberFormatCache.get(key);
  if (cached) return cached;
  if (numberFormatCache.size >= MAX_FORMATTER_CACHE) numberFormatCache.clear();
  const formatter = new Intl.NumberFormat(locale, options);
  numberFormatCache.set(key, formatter);
  return formatter;
}

function getDateFormatter(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, options]);
  const cached = dateFormatCache.get(key);
  if (cached) return cached;
  if (dateFormatCache.size >= MAX_FORMATTER_CACHE) dateFormatCache.clear();
  const formatter = new Intl.DateTimeFormat(locale, options);
  dateFormatCache.set(key, formatter);
  return formatter;
}

/**
 * Formats a numeric, currency, or percent cell with consistent Unicode minus (`−`)
 * and optional `+` prefix for signed deltas.
 */
export function formatTableNumber(value: number, options: TableNumericFormatOptions): string {
  const locale = options.locale ?? "en-US";
  const scaled =
    options.type === "percent" && options.percentBasis === "hundred" ? value / 100 : value;
  const normalized = Object.is(scaled, -0) ? 0 : scaled;

  const intlOptions: Intl.NumberFormatOptions = {};
  if (options.type === "currency") {
    intlOptions.style = "currency";
    intlOptions.currency = options.currency ?? "USD";
  } else if (options.type === "percent") {
    intlOptions.style = "percent";
  }
  if (options.minimumFractionDigits !== undefined) {
    intlOptions.minimumFractionDigits = options.minimumFractionDigits;
  }
  if (options.maximumFractionDigits !== undefined) {
    intlOptions.maximumFractionDigits = options.maximumFractionDigits;
  }

  const formatted = getNumberFormatter(locale, intlOptions).format(normalized);
  if (normalized < 0) return formatted.replace("-", "−");
  if (options.signed && normalized > 0) return `+${formatted}`;
  return formatted;
}

export function formatTableDate(
  value: string,
  options?: { dateStyle?: "short" | "medium" | "long"; locale?: string; timeZone?: string },
): string {
  const parsed = parseIsoCalendarDate(value);
  if (!parsed) return value;
  const locale = options?.locale ?? "en-US";
  const dateStyle = options?.dateStyle ?? "medium";
  return getDateFormatter(locale, {
    dateStyle,
    timeZone: options?.timeZone ?? (parsed.dateOnly ? "UTC" : undefined),
  }).format(parsed.time);
}
