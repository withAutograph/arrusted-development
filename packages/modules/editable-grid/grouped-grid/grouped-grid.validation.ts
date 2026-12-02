// Serializable spec for the read-only grouped grid.
//
// The spec is JSON: an agent or a saved view can produce it. The validator
// checks every id, every row value and every aggregate before AG Grid sees
// the data. Limits follow the `agent` trust tier in
// `@autograph/compositions` (100 array items, 100 object keys, 10000
// characters a string); the composition registry also enforces the tier on
// the whole spec.

// Local pure spec-validation primitives so importing `grouped-grid.validation`
// (for example via `@arrusted/ui/grid-advanced`) does not pull in the full
// `@autograph/compositions` registry barrel (and its charting dependencies).
function requireObject(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${name} must be a non-empty string`);
  }
  return value;
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requireString(value, name);
}

function requireArray<T>(
  value: unknown,
  name: string,
  map: (item: unknown, index: number) => T,
): T[] {
  if (!Array.isArray(value)) {
    throw new Error(`${name} must be an array`);
  }
  return value.map(map);
}

function requireEnum<const T extends string | number>(
  value: unknown,
  allowed: readonly T[],
  name: string,
): T {
  if ((allowed as readonly unknown[]).includes(value)) return value as T;
  throw new Error(`${name} must be one of ${allowed.join(", ")}`);
}

export const GROUPED_GRID_COLUMN_TYPES = ["text", "number", "currency", "percent", "date"] as const;
export type GroupedGridColumnType = (typeof GROUPED_GRID_COLUMN_TYPES)[number];

export const GROUPED_GRID_AGGREGATES = ["sum", "avg", "min", "max", "count"] as const;
export type GroupedGridAggregate = (typeof GROUPED_GRID_AGGREGATES)[number];

export const GROUPED_GRID_NUMERIC_TYPES: readonly GroupedGridColumnType[] = [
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
  type: GroupedGridColumnType;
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
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?$/;
const CURRENCY_CODE = /^[A-Z]{3}$/;

export function isNumericGroupedGridType(type: GroupedGridColumnType): boolean {
  return GROUPED_GRID_NUMERIC_TYPES.includes(type);
}

export function validateGroupedGridSpec(value: unknown): GroupedGridSpec {
  const spec = requireObject(value, "grouped grid");
  rejectUnknownKeys(
    spec,
    [
      "columns",
      "rows",
      "groupBy",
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

  const rows = requireBoundedArray(
    spec.rows,
    "grouped grid rows",
    GROUPED_GRID_LIMITS.maxRows,
    (item, index) => validateRow(item, index, byId),
  );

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
    ...(groupColumnLabel !== undefined ? { groupColumnLabel } : {}),
    ...(defaultExpanded !== undefined ? { defaultExpanded } : {}),
    ...(showGrandTotal !== undefined ? { showGrandTotal } : {}),
    ...(label !== undefined ? { label } : {}),
  };
}

function validateColumn(item: unknown, index: number): GroupedGridColumn {
  const name = `grouped grid columns[${index}]`;
  const column = requireObject(item, name);
  rejectUnknownKeys(column, ["id", "label", "type", "aggregate", "currency"], name);
  const id = requireId(column.id, `${name}.id`);
  const label = requireBoundedString(column.label, `${name}.label`);
  const type = requireEnum(column.type, GROUPED_GRID_COLUMN_TYPES, `${name}.type`);

  let aggregate: GroupedGridAggregate | undefined;
  if (column.aggregate !== undefined) {
    aggregate = requireEnum(column.aggregate, GROUPED_GRID_AGGREGATES, `${name}.aggregate`);
    if (!isNumericGroupedGridType(type)) {
      throw new Error(
        `${name}.aggregate needs a number, currency or percent column; "${id}" is ${type}`,
      );
    }
  }

  let currency: string | undefined;
  if (column.currency !== undefined) {
    if (type !== "currency") throw new Error(`${name}.currency applies only to a currency column`);
    const code = requireString(column.currency, `${name}.currency`);
    if (!CURRENCY_CODE.test(code))
      throw new Error(`${name}.currency must be an ISO 4217 code such as USD`);
    currency = code;
  }

  return {
    id,
    label,
    type,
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
  if (isNumericGroupedGridType(column.type)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`${name} must be a finite number or null`);
    }
    return value;
  }
  if (column.type === "date") {
    if (typeof value !== "string" || !isValidIsoCalendarDate(value)) {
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

function isValidIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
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
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`${name} has unknown key "${key}"`);
  }
}
