// Serializable spec for the read-only grouped grid.
//
// The spec is JSON: an agent or a saved view can produce it. The validator
// checks every id, every row value and every aggregate before AG Grid sees
// the data. Limits follow the `agent` trust tier in
// `@autograph/compositions` (100 array items, 100 object keys, 10000
// characters a string); the composition registry also enforces the tier on
// the whole spec.

import {
  optionalString,
  rejectUnknownKeys as rejectUnknownSpecKeys,
  requireArray,
  requireEnum,
  requireObject,
  requireString,
} from "../../../engines/format/spec-primitives";
import {
  isKnownCurrencyCode,
  parseIsoCalendarDate,
  TABLE_AGGREGATES,
  type TableAggregate,
} from "../../../engines/format/table";

export const GROUPED_GRID_COLUMN_FORMATS = [
  "text",
  "number",
  "currency",
  "percent",
  "date",
] as const;
export type GroupedGridColumnFormat = (typeof GROUPED_GRID_COLUMN_FORMATS)[number];

export const GROUPED_GRID_AGGREGATES = TABLE_AGGREGATES;
export type GroupedGridAggregate = TableAggregate;

export const GROUPED_GRID_NUMERIC_FORMATS: readonly GroupedGridColumnFormat[] = [
  "number",
  "currency",
  "percent",
];

export const GROUPED_GRID_LIMITS = {
  maxColumns: 100,
  maxRows: 100,
  /** Nesting deeper than the agent depth limit does not read as a table. */
  maxGroupBy: 8,
  maxStringLength: 10_000,
  maxIdLength: 64,
} as const;

export type GroupedGridCellValue = string | number | boolean | null;
export type GroupedGridRow = Record<string, GroupedGridCellValue>;

export type GroupedGridColumn = {
  id: string;
  label: string;
  format: GroupedGridColumnFormat;
  /** Numeric columns only. Group rows and the grand total show this value. */
  aggregate?: GroupedGridAggregate;
  /** ISO 4217 code for a currency column. Defaults to USD. */
  currency?: string;
};

export type GroupedGridSpec = {
  columns: GroupedGridColumn[];
  rows: GroupedGridRow[];
  /** Ordered column ids. The first id is the outer group level. */
  groupBy: string[];
  /** Split each aggregate into columns by this dimension instead of showing detail rows. */
  pivotBy?: string;
  /** Header of the group column. Defaults to the group labels joined by " / ". */
  groupColumnLabel?: string;
  /** Levels open on first render. -1 opens every level. Defaults to 1. */
  defaultExpanded?: number;
  /** Adds a bottom row with the aggregate of every row. */
  showGrandTotal?: boolean;
  /** Accessible name of the grid region. */
  label?: string;
};

// A column id becomes an AG Grid `field`. Dots would read as a nested path, so
// the id stays a flat identifier.
const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

export function isNumericGroupedGridFormat(format: GroupedGridColumnFormat): boolean {
  return GROUPED_GRID_NUMERIC_FORMATS.includes(format);
}

export function checkPivotColumn(
  columns: readonly GroupedGridColumn[],
  groupBy: readonly string[],
  pivotBy: string,
  rows: readonly GroupedGridRow[],
) {
  const column = columns.find((candidate) => candidate.id === pivotBy);
  if (!column) throw new Error("grouped grid pivotBy must name an existing column");
  if (groupBy.includes(pivotBy) || column.aggregate)
    throw new Error("grouped grid pivotBy must be separate from row groups and aggregates");
  if (!columns.some((candidate) => candidate.aggregate))
    throw new Error("grouped grid pivotBy requires an aggregate");
  // AG Grid 33 looks up sparse pivot buckets on plain JavaScript objects.
  if (rows.some((row) => Object.hasOwn(Object.prototype, String(row[pivotBy]))))
    throw new Error("grouped grid pivotBy contains a reserved key. Rename the category.");
}

export function validateGroupedGridSpec(value: unknown): GroupedGridSpec {
  const spec = requireObject(value, "grouped grid");
  rejectUnknownKeys(
    spec,
    [
      "columns",
      "rows",
      "groupBy",
      "pivotBy",
      "groupColumnLabel",
      "defaultExpanded",
      "showGrandTotal",
      "label",
    ],
    "grouped grid",
  );

  const columns = requireBoundedArray(
    spec.columns,
    "grouped grid columns",
    GROUPED_GRID_LIMITS.maxColumns,
    validateColumn,
  );
  if (columns.length === 0) throw new Error("grouped grid columns must not be empty");
  const byId = new Map<string, GroupedGridColumn>();
  for (const column of columns) {
    if (byId.has(column.id)) throw new Error(`grouped grid column id "${column.id}" is duplicated`);
    byId.set(column.id, column);
  }

  const groupBy = requireBoundedArray(
    spec.groupBy,
    "grouped grid groupBy",
    GROUPED_GRID_LIMITS.maxGroupBy,
    (item, index) => requireString(item, `grouped grid groupBy[${index}]`),
  );
  if (groupBy.length === 0) throw new Error("grouped grid groupBy must name at least one column");
  const seenGroups = new Set<string>();
  for (const id of groupBy) {
    const column = byId.get(id);
    if (!column) throw new Error(`grouped grid groupBy names unknown column "${id}"`);
    if (seenGroups.has(id)) throw new Error(`grouped grid groupBy repeats column "${id}"`);
    if (column.aggregate) {
      throw new Error(`grouped grid column "${id}" cannot both group rows and aggregate`);
    }
    seenGroups.add(id);
  }
  if (groupBy.length === columns.length) {
    throw new Error("grouped grid needs at least one column that is not in groupBy");
  }

  const pivotBy =
    spec.pivotBy === undefined ? undefined : requireString(spec.pivotBy, "grouped grid pivotBy");

  const rows = requireBoundedArray(
    spec.rows,
    "grouped grid rows",
    GROUPED_GRID_LIMITS.maxRows,
    (item, index) => validateRow(item, index, byId),
  );

  if (pivotBy !== undefined) checkPivotColumn(columns, groupBy, pivotBy, rows);
  const groupColumnLabel = optionalBoundedString(
    spec.groupColumnLabel,
    "grouped grid groupColumnLabel",
  );
  const label = optionalBoundedString(spec.label, "grouped grid label");

  let defaultExpanded: number | undefined;
  if (spec.defaultExpanded !== undefined) {
    const raw = spec.defaultExpanded;
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < -1 ||
      raw > GROUPED_GRID_LIMITS.maxGroupBy
    ) {
      throw new Error(
        `grouped grid defaultExpanded must be an integer from -1 to ${GROUPED_GRID_LIMITS.maxGroupBy}`,
      );
    }
    defaultExpanded = raw;
  }

  let showGrandTotal: boolean | undefined;
  if (spec.showGrandTotal !== undefined) {
    if (typeof spec.showGrandTotal !== "boolean") {
      throw new Error("grouped grid showGrandTotal must be a boolean");
    }
    showGrandTotal = spec.showGrandTotal;
  }

  return {
    columns,
    rows,
    groupBy,
    ...(pivotBy !== undefined ? { pivotBy } : {}),
    ...(groupColumnLabel !== undefined ? { groupColumnLabel } : {}),
    ...(defaultExpanded !== undefined ? { defaultExpanded } : {}),
    ...(showGrandTotal !== undefined ? { showGrandTotal } : {}),
    ...(label !== undefined ? { label } : {}),
  };
}

function validateColumn(item: unknown, index: number): GroupedGridColumn {
  const name = `grouped grid columns[${index}]`;
  const column = requireObject(item, name);
  rejectUnknownKeys(column, ["id", "label", "format", "aggregate", "currency"], name);
  const id = requireId(column.id, `${name}.id`);
  const label = requireBoundedString(column.label, `${name}.label`);
  const format = requireEnum(column.format, GROUPED_GRID_COLUMN_FORMATS, `${name}.format`);

  let aggregate: GroupedGridAggregate | undefined;
  if (column.aggregate !== undefined) {
    aggregate = requireEnum(column.aggregate, GROUPED_GRID_AGGREGATES, `${name}.aggregate`);
    if (!isNumericGroupedGridFormat(format)) {
      throw new Error(
        `${name}.aggregate needs a number, currency or percent column; "${id}" is ${format}`,
      );
    }
  }

  let currency: string | undefined;
  if (column.currency !== undefined) {
    if (format !== "currency")
      throw new Error(`${name}.currency applies only to a currency column`);
    const code = requireString(column.currency, `${name}.currency`);
    if (!isKnownCurrencyCode(code))
      throw new Error(`${name}.currency must be an ISO 4217 code such as USD`);
    currency = code;
  }

  return {
    id,
    label,
    format,
    ...(aggregate ? { aggregate } : {}),
    ...(currency ? { currency } : {}),
  };
}

function validateRow(
  item: unknown,
  index: number,
  columns: ReadonlyMap<string, GroupedGridColumn>,
): GroupedGridRow {
  const name = `grouped grid rows[${index}]`;
  const row = requireObject(item, name);
  const result: GroupedGridRow = {};
  for (const [key, cell] of Object.entries(row)) {
    const column = columns.get(key);
    if (!column) throw new Error(`${name} has unknown column "${key}"`);
    result[key] = validateCell(cell, column, `${name}.${key}`);
  }
  return result;
}

function validateCell(
  value: unknown,
  column: GroupedGridColumn,
  name: string,
): GroupedGridCellValue {
  if (value === null) return null;
  if (isNumericGroupedGridFormat(column.format)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`${name} must be a finite number or null`);
    }
    return value;
  }
  if (column.format === "date") {
    if (typeof value !== "string" || !parseIsoCalendarDate(value)) {
      throw new Error(`${name} must be an ISO date such as 2026-01-31, or null`);
    }
    return value;
  }
  if (typeof value === "string") {
    if (value.length > GROUPED_GRID_LIMITS.maxStringLength) {
      throw new Error(`${name} exceeds ${GROUPED_GRID_LIMITS.maxStringLength} characters`);
    }
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  throw new Error(`${name} must be a string, number, boolean or null`);
}

function requireId(value: unknown, name: string): string {
  const id = requireString(value, name);
  if (id.length > GROUPED_GRID_LIMITS.maxIdLength || !ID_PATTERN.test(id)) {
    throw new Error(
      `${name} must start with a letter and use letters, digits, "_" or "-" (at most ${GROUPED_GRID_LIMITS.maxIdLength} characters)`,
    );
  }
  return id;
}

function requireBoundedString(value: unknown, name: string): string {
  const text = requireString(value, name);
  if (text.length > GROUPED_GRID_LIMITS.maxStringLength) {
    throw new Error(`${name} exceeds ${GROUPED_GRID_LIMITS.maxStringLength} characters`);
  }
  return text;
}

function optionalBoundedString(value: unknown, name: string): string | undefined {
  const text = optionalString(value, name);
  if (text === undefined) return undefined;
  return requireBoundedString(text, name);
}

function requireBoundedArray<T>(
  value: unknown,
  name: string,
  max: number,
  map: (item: unknown, index: number) => T,
): T[] {
  if (Array.isArray(value) && value.length > max) {
    throw new Error(`${name} exceeds ${max} items`);
  }
  return requireArray(value, name, map);
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  name: string,
) {
  rejectUnknownSpecKeys(value, allowed, name, (path, key) => `${path} has unknown key "${key}"`);
}
