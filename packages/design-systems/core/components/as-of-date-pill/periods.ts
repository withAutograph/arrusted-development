/*
 * Pure period-end math shared by AsOfDatePill and anything that must snap to
 * the same dates, such as a chart scrubber. Dates are YYYY-MM-DD strings.
 * An invalid date, or a result outside the supported years, returns "".
 */
import {
  formatDateForDisplay,
  localDate,
  MAX_YEAR,
  MIN_YEAR,
  parseISODate,
  toIsoDateString,
} from "../date-picker/helpers";

export type PeriodGranularity = "day" | "month" | "quarter" | "year";

export type PeriodOptions = {
  /**
   * The month the fiscal year ends in, 1 to 12. Defaults to 12 (December).
   * A fiscal year is named for the calendar year it ends in. Fiscal periods
   * always end on the last day of a month.
   */
  fiscalYearEndMonth?: number;
};

const MONTHS_PER_PERIOD = { month: 1, quarter: 3, year: 12 } as const;

const MONTH_LABEL_FORMATTER = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric" });

function yearEndMonth(options: PeriodOptions | undefined): number {
  const month = options?.fiscalYearEndMonth ?? 12;
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError("fiscalYearEndMonth must be a whole number from 1 to 12.");
  }
  return month;
}

function isoOrEmpty(date: Date): string {
  const year = date.getFullYear();
  return year >= MIN_YEAR && year <= MAX_YEAR ? toIsoDateString(date) : "";
}

// Months are counted from year 0, so stepping across a year is plain addition.
function endMonthIndex(date: Date, months: number, options: PeriodOptions | undefined): number {
  const index = date.getFullYear() * 12 + date.getMonth();
  const monthsLeft = (yearEndMonth(options) + 11 - date.getMonth()) % months;
  return index + monthsLeft;
}

function lastDayOfMonth(monthIndex: number): string {
  return isoOrEmpty(localDate(Math.floor(monthIndex / 12), (monthIndex % 12) + 1, 0));
}

/** The last day of the period that contains `date`. For "day", `date` itself. */
export function periodEnd(
  date: string,
  granularity: PeriodGranularity,
  options?: PeriodOptions,
): string {
  const parsed = parseISODate(date);
  if (!parsed) return "";
  if (granularity === "day") return toIsoDateString(parsed);
  return lastDayOfMonth(endMonthIndex(parsed, MONTHS_PER_PERIOD[granularity], options));
}

/** The nearest period end strictly before (-1) or after (1) `date`. */
export function stepPeriod(
  date: string,
  granularity: PeriodGranularity,
  direction: -1 | 1,
  options?: PeriodOptions,
): string {
  const parsed = parseISODate(date);
  if (!parsed) return "";
  if (granularity === "day") {
    return isoOrEmpty(
      localDate(parsed.getFullYear(), parsed.getMonth(), parsed.getDate() + direction),
    );
  }
  const months = MONTHS_PER_PERIOD[granularity];
  const end = endMonthIndex(parsed, months, options);
  if (direction === -1) return lastDayOfMonth(end - months);
  const currentEnd = lastDayOfMonth(end);
  return toIsoDateString(parsed) === currentEnd ? lastDayOfMonth(end + months) : currentEnd;
}

/**
 * "Sep 2025", "Q3 2025" or "FY 2025" when `date` is a period end, otherwise the
 * exact date. Quarters of a fiscal year that does not end in December read
 * "Q3 FY 2025", so they are not mistaken for calendar quarters.
 */
export function periodLabel(
  date: string,
  granularity: PeriodGranularity,
  options?: PeriodOptions,
): string {
  const parsed = parseISODate(date);
  if (!parsed || granularity === "day") return formatDateForDisplay(date);
  if (toIsoDateString(parsed) !== periodEnd(date, granularity, options)) {
    return formatDateForDisplay(date);
  }
  if (granularity === "month") return MONTH_LABEL_FORMATTER.format(parsed);

  const fiscalYearEnd = endMonthIndex(parsed, 12, options);
  const fiscalYear = Math.floor(fiscalYearEnd / 12);
  if (granularity === "year") return `FY ${fiscalYear}`;

  const quarter = 4 - (fiscalYearEnd - (parsed.getFullYear() * 12 + parsed.getMonth())) / 3;
  return `Q${quarter} ${yearEndMonth(options) === 12 ? "" : "FY "}${fiscalYear}`;
}
