import type { BadgeTone } from "../components/Display";
import {
  optionalString,
  requireArray,
  requireEnum,
  requireObject,
  requireString,
  type CompositionSpec,
} from "./spec";

export const readOnlyTableFormats = [
  "text",
  "number",
  "currency",
  "percent",
  "date",
  "badge",
  "link",
] as const;

export type ReadOnlyTableFormat = (typeof readOnlyTableFormats)[number];

export const readOnlyTableAggregates = ["sum", "average", "min", "max", "count"] as const;

export type ReadOnlyTableAggregate = (typeof readOnlyTableAggregates)[number];

export type ReadOnlyTableLink = { label: string; href: string };

/** One data cell. A link column takes a link object; every other column takes a scalar. */
export type ReadOnlyTableCellValue = string | number | boolean | ReadOnlyTableLink | null;

/** A footer cell: a label, a fixed value, or a total the table computes from the rows. */
export type ReadOnlyTableFooterCell =
  | string
  | number
  | null
  | { aggregate: ReadOnlyTableAggregate };

export type ReadOnlyTableColumnSpec = {
  id: string;
  label: string;
  format: ReadOnlyTableFormat;
  align?: "left" | "right" | "center";
  /** Minimum column width in pixels. */
  width?: number;
  sortable?: boolean;
  /** Let long text wrap instead of keeping one line. */
  wrap?: boolean;
  /** ISO 4217 code. Required when the format is currency. */
  currency?: string;
  /** Fixed fraction digits for number, currency and percent columns. */
  decimals?: number;
  /** Show a plus sign on positive numbers, for change columns. */
  signed?: boolean;
  /** `fraction` reads 0.125 as 12.5%. `hundred` reads 12.5 as 12.5%. */
  percentBasis?: "fraction" | "hundred";
  dateStyle?: "short" | "medium" | "long";
  /** Badge columns: a tone per cell value. Unlisted values render neutral. */
  badgeTones?: Record<string, BadgeTone>;
  /** Text for an empty cell in this column. Falls back to the table label. */
  nullLabel?: string;
};

export type ReadOnlyTableRowSpec = {
  id: string;
  values: Record<string, ReadOnlyTableCellValue>;
};

export type ReadOnlyTableFooterRowSpec = {
  id: string;
  cells: Record<string, ReadOnlyTableFooterCell>;
};

export type ReadOnlyTableSort = {
  columnId: string;
  direction: "ascending" | "descending";
};

export type ReadOnlyTableSpec = {
  /** Visible table name. Give a caption or an ariaLabel. */
  caption?: string;
  ariaLabel?: string;
  columns: ReadOnlyTableColumnSpec[];
  rows: ReadOnlyTableRowSpec[];
  footer?: ReadOnlyTableFooterRowSpec[];
  density: "compact" | "regular";
  stickyHeader: boolean;
  stickyFirstColumn: boolean;
  defaultSort?: ReadOnlyTableSort;
  nullLabel: string;
  emptyTitle?: string;
  emptyDescription?: string;
  locale?: string;
};

const badgeTones: readonly BadgeTone[] = ["neutral", "success", "warning", "danger", "info"];
const numericFormats: readonly ReadOnlyTableFormat[] = ["number", "currency", "percent"];

export function validateReadOnlyTableSpec(
  value: unknown,
  spec?: Pick<CompositionSpec, "title">,
): ReadOnlyTableSpec {
  const object = requireObject(value, "read_only_table.config");
  const caption = optionalString(object.caption, "read_only_table.caption");
  const ariaLabel = optionalString(object.ariaLabel, "read_only_table.ariaLabel");
  const specTitle = optionalString(spec?.title, "read_only_table.title");
  if (!caption && !ariaLabel && !specTitle) {
    throw new Error("read_only_table needs a caption or an ariaLabel");
  }

  const columnIds = new Set<string>();
  const columns = requireArray(object.columns, "read_only_table.columns", (item, index) => {
    const column = validateColumn(item, `read_only_table.columns[${index}]`);
    if (columnIds.has(column.id)) {
      throw new Error(`read_only_table.columns contains duplicate id: ${column.id}`);
    }
    columnIds.add(column.id);
    return column;
  });
  if (columns.length === 0) throw new Error("read_only_table.columns must not be empty");
  const columnsById = new Map(columns.map((column) => [column.id, column]));

  const rowIds = new Set<string>();
  const rows = requireArray(object.rows, "read_only_table.rows", (item, index) => {
    const name = `read_only_table.rows[${index}]`;
    const row = requireObject(item, name);
    const id = requireString(row.id, `${name}.id`);
    if (rowIds.has(id)) throw new Error(`read_only_table.rows contains duplicate id: ${id}`);
    rowIds.add(id);
    const values = requireObject(row.values, `${name}.values`);
    const cells: Record<string, ReadOnlyTableCellValue> = Object.create(null);
    for (const [columnId, cell] of Object.entries(values)) {
      const column = columnsById.get(columnId);
      if (!column) throw new Error(`${name}.values has unknown column: ${columnId}`);
      cells[columnId] = validateCell(cell, column, `${name}.values.${columnId}`);
    }
    return { id, values: cells };
  });

  const footer =
    object.footer === undefined || object.footer === null
      ? undefined
      : validateFooter(object.footer, columnsById);

  const defaultSort =
    object.defaultSort === undefined || object.defaultSort === null
      ? undefined
      : validateSort(object.defaultSort, columnsById);

  const locale = optionalString(object.locale, "read_only_table.locale");
  if (locale) {
    try {
      Intl.getCanonicalLocales(locale);
    } catch {
      throw new Error(`read_only_table.locale is not a valid locale: ${locale}`);
    }
  }

  return {
    caption,
    ariaLabel,
    columns,
    rows,
    footer,
    density: requireEnum(
      object.density ?? "regular",
      ["compact", "regular"] as const,
      "read_only_table.density",
    ),
    stickyHeader: optionalBoolean(object.stickyHeader, "read_only_table.stickyHeader") ?? false,
    stickyFirstColumn:
      optionalBoolean(object.stickyFirstColumn, "read_only_table.stickyFirstColumn") ?? false,
    defaultSort,
    nullLabel: optionalString(object.nullLabel, "read_only_table.nullLabel") ?? "Not set",
    emptyTitle: optionalString(object.emptyTitle, "read_only_table.emptyTitle"),
    emptyDescription: optionalString(object.emptyDescription, "read_only_table.emptyDescription"),
    locale,
  };
}

function validateColumn(value: unknown, name: string): ReadOnlyTableColumnSpec {
  const object = requireObject(value, name);
  const format = requireEnum(object.format ?? "text", readOnlyTableFormats, `${name}.format`);
  const column: ReadOnlyTableColumnSpec = {
    id: requireString(object.id, `${name}.id`),
    label: requireString(object.label, `${name}.label`),
    format,
  };
  if (object.align !== undefined && object.align !== null) {
    column.align = requireEnum(object.align, ["left", "right", "center"] as const, `${name}.align`);
  }
  if (object.width !== undefined && object.width !== null) {
    column.width = requireInteger(object.width, `${name}.width`, 40, 800);
  }
  const sortable = optionalBoolean(object.sortable, `${name}.sortable`);
  if (sortable !== undefined) column.sortable = sortable;
  const wrap = optionalBoolean(object.wrap, `${name}.wrap`);
  if (wrap !== undefined) column.wrap = wrap;
  const nullLabel = optionalString(object.nullLabel, `${name}.nullLabel`);
  if (nullLabel) column.nullLabel = nullLabel;

  if (format === "currency") {
    column.currency = requireCurrency(object.currency, `${name}.currency`);
  } else if (object.currency !== undefined && object.currency !== null) {
    throw new Error(`${name}.currency applies only to currency columns`);
  }
  if (object.decimals !== undefined && object.decimals !== null) {
    if (!numericFormats.includes(format)) {
      throw new Error(`${name}.decimals applies only to number, currency and percent columns`);
    }
    column.decimals = requireInteger(object.decimals, `${name}.decimals`, 0, 6);
  }
  const signed = optionalBoolean(object.signed, `${name}.signed`);
  if (signed !== undefined) column.signed = signed;
  if (object.percentBasis !== undefined && object.percentBasis !== null) {
    column.percentBasis = requireEnum(
      object.percentBasis,
      ["fraction", "hundred"] as const,
      `${name}.percentBasis`,
    );
  }
  if (object.dateStyle !== undefined && object.dateStyle !== null) {
    column.dateStyle = requireEnum(
      object.dateStyle,
      ["short", "medium", "long"] as const,
      `${name}.dateStyle`,
    );
  }
  if (object.badgeTones !== undefined && object.badgeTones !== null) {
    if (format !== "badge") throw new Error(`${name}.badgeTones applies only to badge columns`);
    const tones = requireObject(object.badgeTones, `${name}.badgeTones`);
    column.badgeTones = Object.fromEntries(
      Object.entries(tones).map(([key, tone]) => [
        key,
        requireEnum(tone, badgeTones, `${name}.badgeTones.${key}`),
      ]),
    );
  }
  return column;
}

function validateCell(
  value: unknown,
  column: ReadOnlyTableColumnSpec,
  name: string,
): ReadOnlyTableCellValue {
  if (value === undefined || value === null || value === "") return null;
  switch (column.format) {
    case "number":
    case "currency":
    case "percent":
      if (typeof value === "number" && Number.isFinite(value)) return value;
      throw new Error(`${name} must be a finite number or null`);
    case "date":
      if (typeof value === "string" && parseTableDate(value)) return value;
      throw new Error(`${name} must be an ISO date string or null`);
    case "link":
      return requireLink(value, name);
    case "text":
    case "badge":
      if (typeof value === "string" || typeof value === "boolean") return value;
      if (typeof value === "number" && Number.isFinite(value)) return value;
      throw new Error(`${name} must be a string, number, boolean or null`);
  }
}

function validateFooter(
  value: unknown,
  columnsById: Map<string, ReadOnlyTableColumnSpec>,
): ReadOnlyTableFooterRowSpec[] {
  const ids = new Set<string>();
  return requireArray(value, "read_only_table.footer", (item, index) => {
    const name = `read_only_table.footer[${index}]`;
    const row = requireObject(item, name);
    const id = requireString(row.id, `${name}.id`);
    if (ids.has(id)) throw new Error(`read_only_table.footer contains duplicate id: ${id}`);
    ids.add(id);
    const cells: Record<string, ReadOnlyTableFooterCell> = {};
    for (const [columnId, cell] of Object.entries(requireObject(row.cells, `${name}.cells`))) {
      const column = columnsById.get(columnId);
      if (!column) throw new Error(`${name}.cells has unknown column: ${columnId}`);
      cells[columnId] = validateFooterCell(cell, column, `${name}.cells.${columnId}`);
    }
    return { id, cells };
  });
}

function validateFooterCell(
  value: unknown,
  column: ReadOnlyTableColumnSpec,
  name: string,
): ReadOnlyTableFooterCell {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${name} must be a finite number`);
    return value;
  }
  const object = requireObject(value, name);
  const aggregate = requireEnum(object.aggregate, readOnlyTableAggregates, `${name}.aggregate`);
  if (aggregate !== "count" && !numericFormats.includes(column.format)) {
    throw new Error(`${name}.aggregate ${aggregate} needs a number, currency or percent column`);
  }
  return { aggregate };
}

function validateSort(
  value: unknown,
  columnsById: Map<string, ReadOnlyTableColumnSpec>,
): ReadOnlyTableSort {
  const object = requireObject(value, "read_only_table.defaultSort");
  const columnId = requireString(object.columnId, "read_only_table.defaultSort.columnId");
  const column = columnsById.get(columnId);
  if (!column) throw new Error(`read_only_table.defaultSort has unknown column: ${columnId}`);
  if (!column.sortable) {
    throw new Error(`read_only_table.defaultSort column is not sortable: ${columnId}`);
  }
  return {
    columnId,
    direction: requireEnum(
      object.direction ?? "ascending",
      ["ascending", "descending"] as const,
      "read_only_table.defaultSort.direction",
    ),
  };
}

function requireLink(value: unknown, name: string): ReadOnlyTableLink {
  const object = requireObject(value, name);
  const href = requireString(object.href, `${name}.href`);
  if (!isSafeTableHref(href)) {
    throw new Error(`${name}.href must be a relative path or an https URL`);
  }
  return { label: requireString(object.label, `${name}.label`), href };
}

/** Relative targets (`/`, `#`, `?`, never `//` or backslashes) and https URLs pass. */
export function isSafeTableHref(href: string) {
  if (href.length === 0 || href !== href.trim()) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(href)) return false;
  if (href.startsWith("/") && !href.startsWith("//")) return true;
  if (href.startsWith("#") || href.startsWith("?")) return true;
  try {
    return new URL(href).protocol === "https:";
  } catch {
    return false;
  }
}

function requireCurrency(value: unknown, name: string): string {
  const code = typeof value === "string" ? value : "";
  if (!/^[A-Z]{3}$/.test(code) || !knownCurrencies().has(code)) {
    throw new Error(`${name} must be an ISO 4217 currency code, such as USD`);
  }
  return code;
}

let currencyCache: Set<string> | undefined;

function knownCurrencies(): Set<string> {
  if (currencyCache) return currencyCache;
  const intl = Intl as unknown as { supportedValuesOf?: (key: "currency") => string[] };
  const list = intl.supportedValuesOf?.("currency") ?? fallbackCurrencies;
  currencyCache = new Set(list);
  return currencyCache;
}

const fallbackCurrencies = [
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

function requireInteger(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new Error(`${name} must be a boolean`);
  return value;
}

/**
 * Reads an ISO date or date-time. A date without a time is a calendar day, so
 * it is pinned to UTC and formatted in UTC; it never shifts a day by zone.
 * Rejects impossible calendar dates such as 2026-02-31 or non-leap 2026-02-29.
 */
export function parseTableDate(value: string): { time: number; dateOnly: boolean } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendar = new Date(Date.UTC(year, month - 1, day));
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
