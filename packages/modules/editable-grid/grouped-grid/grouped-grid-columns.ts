// Pure AG Grid column building for the grouped grid.
//
// No React here, so tests can check the column defs without mounting AG Grid.
// The component adds the React inner renderer for the group column.

import type { ColDef, ValueFormatterParams } from "ag-grid-community";

import {
  formatTableDate,
  formatTableNumber,
  parseIsoCalendarDate,
  toAgGridAggFunc,
} from "../../../engines/format/table";

import {
  isNumericGroupedGridFormat,
  type GroupedGridAggregate,
  type GroupedGridColumn,
  type GroupedGridRow,
  type GroupedGridSpec,
} from "./grouped-grid.validation";

export const GROUPED_GRID_EMPTY_VALUE = "Not set";

const AGGREGATE_HEADER_SUFFIX: Record<GroupedGridAggregate, string | null> = {
  sum: null,
  average: "avg",
  min: "min",
  max: "max",
  count: "count",
};

const AGGREGATE_DESCRIPTION: Record<GroupedGridAggregate, string> = {
  sum: "Group rows show the sum",
  average: "Group rows show the average",
  min: "Group rows show the lowest value",
  max: "Group rows show the highest value",
  count: "Group rows show the row count",
};

/** AG Grid returns `avg` and `count` as objects with a `value` field. */
export function aggregateNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value && typeof value === "object" && "value" in value) {
    const inner = (value as { value: unknown }).value;
    return typeof inner === "number" && Number.isFinite(inner) ? inner : null;
  }
  return null;
}

/**
 * Fraction digits for a numeric column: the most any row uses, capped at two.
 * One scale per column keeps the tabular figures aligned, and an average
 * rounds to the same scale as its inputs.
 */
export function columnFractionDigits(
  column: GroupedGridColumn,
  rows: readonly GroupedGridRow[],
): number {
  if (column.format === "percent") return 1;
  let digits = 0;
  for (const row of rows) {
    const value = row[column.id];
    if (typeof value !== "number" || Number.isInteger(value)) continue;
    const text = String(value);
    const dot = text.indexOf(".");
    if (dot >= 0 && !text.includes("e")) digits = Math.max(digits, text.length - dot - 1);
    else digits = 2;
    if (digits >= 2) return 2;
  }
  return digits;
}

/** `aggregated` is true when the value comes from a group or total row. */
export type GroupedGridFormatter = (value: unknown, aggregated?: boolean) => string;

export function createGroupedGridFormatter(
  column: GroupedGridColumn,
  rows: readonly GroupedGridRow[],
  locale = "en-US",
): GroupedGridFormatter {
  if (column.format === "date") {
    return (value) => {
      if (typeof value !== "string") return GROUPED_GRID_EMPTY_VALUE;
      return formatTableDate(value, { dateStyle: "medium", locale, timeZone: "UTC" });
    };
  }
  if (column.format === "text") {
    return (value) => {
      if (value === null || value === undefined || value === "") return GROUPED_GRID_EMPTY_VALUE;
      if (typeof value === "boolean") return value ? "Yes" : "No";
      return String(value);
    };
  }

  const digits = columnFractionDigits(column, rows);
  const numericFormat = column.format;
  return (value, aggregated = false) => {
    const number = aggregateNumber(value);
    if (number === null) return aggregated ? "" : GROUPED_GRID_EMPTY_VALUE;
    if (aggregated && column.aggregate === "count") {
      return formatTableNumber(number, {
        type: "number",
        maximumFractionDigits: 0,
        locale,
      });
    }
    if (aggregated && column.aggregate === "average" && !Number.isInteger(number)) {
      return formatTableNumber(number, {
        type: numericFormat,
        currency: column.currency,
        minimumFractionDigits: numericFormat === "currency" ? Math.max(digits, 2) : digits,
        maximumFractionDigits: Math.max(digits, 2),
        locale,
      });
    }
    return formatTableNumber(number, {
      type: numericFormat,
      currency: column.currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      locale,
    });
  };
}

export function groupedGridHeaderName(column: GroupedGridColumn): string {
  const suffix = column.aggregate ? AGGREGATE_HEADER_SUFFIX[column.aggregate] : null;
  return suffix ? `${column.label} (${suffix})` : column.label;
}

export const GROUPED_GRID_NUMBER_CELL_CLASS = "grouped-grid-number";
export const GROUPED_GRID_EMPTY_CELL_CLASS = "grouped-grid-empty";

export function buildGroupedGridColumnDefs(
  spec: Pick<GroupedGridSpec, "columns" | "rows" | "groupBy" | "pivotBy">,
  locale = "en-US",
): ColDef<GroupedGridRow>[] {
  const groupIndex = new Map(spec.groupBy.map((id, index) => [id, index]));
  return spec.columns.map((column, index) => {
    const format = createGroupedGridFormatter(column, spec.rows, locale);
    const numeric = isNumericGroupedGridFormat(column.format);
    const rowGroupIndex = groupIndex.get(column.id);
    const grouped = rowGroupIndex !== undefined;

    const def: ColDef<GroupedGridRow> = {
      // AG Grid joins pivot keys and measure IDs with "_". Use a distinct,
      // delimiter-free suffix so US + net_sales cannot collide with US_net + sales.
      // Pivot results copy the formatter, so invalidate them when the scale or unit changes.
      colId:
        spec.pivotBy && column.aggregate
          ? [
              "measure",
              index,
              column.format,
              column.currency,
              columnFractionDigits(column, spec.rows),
            ].join(":")
          : column.id,
      field: column.id,
      ...(column.id === spec.pivotBy ? { pivot: true } : {}),
      headerName: groupedGridHeaderName(column),
      ...(column.format === "text" ? { cellDataType: false } : {}),
      valueFormatter: (params: ValueFormatterParams<GroupedGridRow>) => {
        // A group row has no value for a column without an aggregate; keep
        // that cell blank rather than print the placeholder on every group.
        const aggregated = Boolean(params.node?.group || params.node?.footer);
        if (aggregated && (params.value === null || params.value === undefined)) return "";
        return format(params.value, aggregated);
      },
      cellClassRules: {
        [GROUPED_GRID_EMPTY_CELL_CLASS]: (params) =>
          !params.node?.group &&
          (params.value === null || params.value === undefined || params.value === ""),
      },
      minWidth: numeric ? 128 : 144,
      flex: 1,
    };

    if (numeric) {
      // Own props replace a column type's classes, so name AG Grid's
      // right-aligned classes here instead of `type: "rightAligned"`.
      def.cellClass = ["ag-right-aligned-cell", GROUPED_GRID_NUMBER_CELL_CLASS];
      def.headerClass = ["ag-right-aligned-header", GROUPED_GRID_NUMBER_CELL_CLASS];
    }
    if (column.aggregate) {
      def.aggFunc = toAgGridAggFunc(column.aggregate);
      def.headerTooltip = AGGREGATE_DESCRIPTION[column.aggregate];
    }
    if (column.format === "date") {
      def.comparator = (a, b) => {
        const left = String(a ?? "");
        const right = String(b ?? "");
        const leftTime = left ? (parseIsoCalendarDate(left)?.time ?? Number.NaN) : Number.NaN;
        const rightTime = right ? (parseIsoCalendarDate(right)?.time ?? Number.NaN) : Number.NaN;
        if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
          return leftTime - rightTime;
        }
        return left.localeCompare(right);
      };
    }
    if (grouped) {
      def.rowGroup = true;
      def.rowGroupIndex = rowGroupIndex;
      def.hide = true;
    }
    return def;
  });
}

export function groupedGridGroupColumnLabel(
  spec: Pick<GroupedGridSpec, "columns" | "groupBy" | "groupColumnLabel">,
): string {
  if (spec.groupColumnLabel) return spec.groupColumnLabel;
  const labels = spec.groupBy.map(
    (id) => spec.columns.find((column) => column.id === id)?.label ?? id,
  );
  return labels.join(" / ");
}

export function buildGroupedGridAutoGroupColumnDef(
  spec: Pick<GroupedGridSpec, "columns" | "groupBy" | "groupColumnLabel">,
): ColDef<GroupedGridRow> {
  return {
    headerName: groupedGridGroupColumnLabel(spec),
    // Pinned so the group labels stay in view while numbers scroll sideways
    // on a narrow screen.
    pinned: "left",
    minWidth: 176 + Math.min(spec.groupBy.length - 1, 4) * 20,
    flex: 2,
    sortable: true,
    cellRendererParams: {
      suppressCount: true,
    },
  };
}

/** Number of distinct first-level groups. Rows with a blank key form one group. */
export function countTopLevelGroups(spec: Pick<GroupedGridSpec, "rows" | "groupBy">): number {
  const [first] = spec.groupBy;
  if (!first) return 0;
  return new Set(
    spec.rows.map((row) => {
      const value = row[first];
      return value === null || value === undefined || value === "" ? null : value;
    }),
  ).size;
}
