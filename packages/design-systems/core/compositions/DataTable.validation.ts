import {
  isKnownCurrencyCode,
  parseIsoCalendarDate,
  TABLE_AGGREGATES,
  type TableAggregate,
} from "../../../engines/format/table";
import type { BadgeTone } from "../components/Display";
import type {
  DataTableCellValue,
  DataTableColumnSpec,
  DataTableFooterCell,
  DataTableFooterRowSpec,
  DataTableLink,
  DataTableRow,
  DataTableSort,
  DataTableSpec,
} from "./DataTable";
import { optionalString, requireArray, requireEnum, requireObject, requireString } from "./spec";

export const dataTableFormats = [
  "text",
  "number",
  "currency",
  "percent",
  "date",
  "badge",
  "link",
] as const;

export type DataTableFormat = (typeof dataTableFormats)[number];

export const dataTableAggregates = TABLE_AGGREGATES;

export type DataTableAggregate = TableAggregate;

const badgeTones: readonly BadgeTone[] = ["neutral", "success", "warning", "danger", "info"];
const numericFormats: readonly DataTableFormat[] = ["number", "currency", "percent"];

const allowedConfigKeys = new Set([
  "columns",
  "rows",
  "caption",
  "ariaLabel",
  "emptyLabel",
  "emptyTitle",
  "emptyDescription",
  "density",
  "frame",
  "footer",
  "stickyHeader",
  "stickyFirstColumn",
  "defaultSort",
  "nullLabel",
  "locale",
  "type",
  "id",
]);

const allowedColumnKeys = new Set([
  "id",
  "label",
  "format",
  "align",
  "width",
  "sortable",
  "wrap",
  "currency",
  "decimals",
  "signed",
  "percentBasis",
  "dateStyle",
  "badgeTones",
  "nullLabel",
]);

export function validateDataTableSpec(value: unknown): DataTableSpec {
  const object = requireObject(value, "data_table.config");
  rejectUnknownKeys(object, allowedConfigKeys, "data_table.config");

  const caption = optionalString(object.caption, "data_table.caption");
  const ariaLabel = optionalString(object.ariaLabel, "data_table.ariaLabel");

  const columns: DataTableColumnSpec[] = requireArray(
    object.columns,
    "data_table.columns",
    (item, index) => validateColumn(item, `data_table.columns[${index}]`),
  );

  const columnsById = new Map<string, DataTableColumnSpec>();
  for (const column of columns) {
    if (columnsById.has(column.id)) {
      throw new Error(`data_table.columns ids must be unique: ${column.id}`);
    }
    columnsById.set(column.id, column);
  }

  const rows: DataTableRow[] = requireArray(object.rows, "data_table.rows", (item, index) => {
    const name = `data_table.rows[${index}]`;
    const row = requireObject(item, name);
    const cells: DataTableRow = Object.create(null);
    for (const [key, cell] of Object.entries(row)) {
      const column = columnsById.get(key);
      cells[key] = column?.format
        ? validateTypedCell(cell, column, `${name}.${key}`)
        : validateUntypedCell(cell, `${name}.${key}`);
    }
    return cells;
  });

  const footer =
    object.footer === undefined || object.footer === null
      ? undefined
      : validateFooter(object.footer, columnsById);

  const defaultSort =
    object.defaultSort === undefined || object.defaultSort === null
      ? undefined
      : validateSort(object.defaultSort, columnsById);

  const locale = optionalString(object.locale, "data_table.locale");
  if (locale) {
    try {
      Intl.getCanonicalLocales(locale);
    } catch {
      throw new Error(`data_table.locale is not a valid locale: ${locale}`);
    }
  }

  const emptyLabel = optionalString(object.emptyLabel, "data_table.emptyLabel") ?? "No rows.";
  const emptyTitle = optionalString(object.emptyTitle, "data_table.emptyTitle");
  const emptyDescription = optionalString(object.emptyDescription, "data_table.emptyDescription");
  const stickyHeader = optionalBoolean(object.stickyHeader, "data_table.stickyHeader");
  const stickyFirstColumn = optionalBoolean(
    object.stickyFirstColumn,
    "data_table.stickyFirstColumn",
  );
  const nullLabel = optionalString(object.nullLabel, "data_table.nullLabel");

  return {
    columns,
    rows,
    ...(caption !== undefined ? { caption } : {}),
    ...(ariaLabel !== undefined ? { ariaLabel } : {}),
    emptyLabel,
    ...(emptyTitle !== undefined ? { emptyTitle } : {}),
    ...(emptyDescription !== undefined ? { emptyDescription } : {}),
    density:
      object.density === undefined || object.density === null
        ? "regular"
        : requireEnum(object.density, ["compact", "regular"] as const, "data_table.density"),
    frame: object.frame === "flat" ? "flat" : "outlined",
    ...(footer !== undefined ? { footer } : {}),
    ...(stickyHeader !== undefined ? { stickyHeader } : {}),
    ...(stickyFirstColumn !== undefined ? { stickyFirstColumn } : {}),
    ...(defaultSort !== undefined ? { defaultSort } : {}),
    ...(nullLabel !== undefined ? { nullLabel } : {}),
    ...(locale !== undefined ? { locale } : {}),
  };
}

function validateColumn(value: unknown, name: string): DataTableColumnSpec {
  const column = requireObject(value, name);
  rejectUnknownKeys(column, allowedColumnKeys, name);

  const format =
    column.format === undefined || column.format === null
      ? undefined
      : requireEnum(column.format, dataTableFormats, `${name}.format`);

  if (
    column.align !== undefined &&
    column.align !== null &&
    column.align !== "left" &&
    column.align !== "right" &&
    column.align !== "center"
  ) {
    throw new Error(`${name}.align is unsupported`);
  }

  let width: string | number | undefined;
  if (column.width !== undefined && column.width !== null) {
    if (typeof column.width === "number") {
      width = requireInteger(column.width, `${name}.width`, 40, 800);
    } else if (
      typeof column.width === "string" &&
      /^\d+(?:\.\d+)?(?:px|rem|em|ch|%)$/.test(column.width)
    ) {
      width = column.width;
    } else {
      throw new Error(
        `${name}.width must be a CSS length (px, rem, em, ch, %) or a whole number from 40 to 800`,
      );
    }
  }

  const spec: DataTableColumnSpec = {
    id: requireString(column.id, `${name}.id`),
    label: requireString(column.label, `${name}.label`),
    ...(format ? { format } : {}),
    ...(column.align ? { align: column.align } : {}),
    ...(width !== undefined ? { width } : {}),
  };

  const sortable = optionalBoolean(column.sortable, `${name}.sortable`);
  if (sortable !== undefined) spec.sortable = sortable;
  const wrap = optionalBoolean(column.wrap, `${name}.wrap`);
  if (wrap !== undefined) spec.wrap = wrap;
  const nullLabel = optionalString(column.nullLabel, `${name}.nullLabel`);
  if (nullLabel) spec.nullLabel = nullLabel;

  if (format === "currency") {
    spec.currency = requireCurrency(column.currency, `${name}.currency`);
  } else if (column.currency !== undefined && column.currency !== null) {
    throw new Error(`${name}.currency applies only to currency columns`);
  }

  if (column.decimals !== undefined && column.decimals !== null) {
    if (!format || !numericFormats.includes(format)) {
      throw new Error(`${name}.decimals applies only to number, currency and percent columns`);
    }
    spec.decimals = requireInteger(column.decimals, `${name}.decimals`, 0, 6);
  }

  const signed = optionalBoolean(column.signed, `${name}.signed`);
  if (signed !== undefined) spec.signed = signed;

  if (column.percentBasis !== undefined && column.percentBasis !== null) {
    spec.percentBasis = requireEnum(
      column.percentBasis,
      ["fraction", "hundred"] as const,
      `${name}.percentBasis`,
    );
  }

  if (column.dateStyle !== undefined && column.dateStyle !== null) {
    spec.dateStyle = requireEnum(
      column.dateStyle,
      ["short", "medium", "long"] as const,
      `${name}.dateStyle`,
    );
  }

  if (column.badgeTones !== undefined && column.badgeTones !== null) {
    if (format !== "badge") throw new Error(`${name}.badgeTones applies only to badge columns`);
    const tones = requireObject(column.badgeTones, `${name}.badgeTones`);
    const validatedTones: Record<string, BadgeTone> = Object.create(null);
    for (const [key, tone] of Object.entries(tones)) {
      validatedTones[key] = requireEnum(tone, badgeTones, `${name}.badgeTones.${key}`);
    }
    spec.badgeTones = validatedTones;
  }

  return spec;
}

function validateUntypedCell(cell: unknown, name: string): DataTableCellValue {
  if (typeof cell === "number" && !Number.isFinite(cell)) {
    throw new Error(`${name} must be a finite number`);
  }
  if (
    cell !== null &&
    typeof cell !== "string" &&
    typeof cell !== "number" &&
    typeof cell !== "boolean"
  ) {
    throw new Error(`${name} must be serializable`);
  }
  return cell;
}

function validateTypedCell(
  value: unknown,
  column: DataTableColumnSpec,
  name: string,
): DataTableCellValue {
  if (value === undefined || value === null || value === "") return null;
  switch (column.format) {
    case "number":
    case "currency":
    case "percent":
      if (typeof value === "number" && Number.isFinite(value)) return value;
      throw new Error(`${name} must be a finite number or null`);
    case "date":
      if (typeof value === "string" && parseIsoCalendarDate(value)) return value;
      throw new Error(`${name} must be an ISO date string or null`);
    case "link":
      return requireLink(value, name);
    case "text":
    case "badge":
    case undefined:
      if (typeof value === "string" || typeof value === "boolean") return value;
      if (typeof value === "number" && Number.isFinite(value)) return value;
      throw new Error(`${name} must be a string, number, boolean or null`);
  }
}

function validateFooter(
  value: unknown,
  columnsById: Map<string, DataTableColumnSpec>,
): DataTableFooterRowSpec[] {
  const ids = new Set<string>();
  return requireArray(value, "data_table.footer", (item, index) => {
    const name = `data_table.footer[${index}]`;
    const row = requireObject(item, name);
    const id = requireString(row.id, `${name}.id`);
    if (ids.has(id)) throw new Error(`data_table.footer contains duplicate id: ${id}`);
    ids.add(id);
    const cells: Record<string, DataTableFooterCell> = Object.create(null);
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
  column: DataTableColumnSpec,
  name: string,
): DataTableFooterCell {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${name} must be a finite number`);
    return value;
  }
  const object = requireObject(value, name);
  const aggregate = requireEnum(object.aggregate, dataTableAggregates, `${name}.aggregate`);
  if (aggregate !== "count" && (!column.format || !numericFormats.includes(column.format))) {
    throw new Error(`${name}.aggregate ${aggregate} needs a number, currency or percent column`);
  }
  return { aggregate };
}

function validateSort(
  value: unknown,
  columnsById: Map<string, DataTableColumnSpec>,
): DataTableSort {
  const object = requireObject(value, "data_table.defaultSort");
  const columnId = requireString(object.columnId, "data_table.defaultSort.columnId");
  const column = columnsById.get(columnId);
  if (!column) throw new Error(`data_table.defaultSort has unknown column: ${columnId}`);
  if (!column.sortable) {
    throw new Error(`data_table.defaultSort column is not sortable: ${columnId}`);
  }
  return {
    columnId,
    direction: requireEnum(
      object.direction ?? "ascending",
      ["ascending", "descending"] as const,
      "data_table.defaultSort.direction",
    ),
  };
}

function requireLink(value: unknown, name: string): DataTableLink {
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
  if (!isKnownCurrencyCode(code)) {
    throw new Error(`${name} must be an ISO 4217 currency code, such as USD`);
  }
  return code;
}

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

function rejectUnknownKeys(object: Record<string, unknown>, allowed: Set<string>, path: string) {
  const unknown = Object.keys(object).find((key) => !allowed.has(key));
  if (unknown) throw new Error(`${path}.${unknown} is not supported`);
}
