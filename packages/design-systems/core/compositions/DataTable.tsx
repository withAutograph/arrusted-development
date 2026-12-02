"use client";

import type { ReactNode } from "react";
import { Badge } from "../components/Display";
import { Button } from "../components/Button";
import { cx, focusRing } from "../components/utils";
import {
  deriveFilterFields,
  deriveFilterValueOptions,
  validateFilterFields,
  validateFiltersForFields,
  type FilterField,
} from "./filters/filter-contract";
import { TableControls, type TableControlsProps } from "./TableControls";
import type { CompositionSpec } from "./spec";

export type SerializableCellValue = string | number | boolean | null;

export type DataTableColumnSpec = {
  id: string;
  label: string;
  align?: "left" | "right" | "center";
  width?: string;
};

export type DataTableSpec = {
  columns: DataTableColumnSpec[];
  rows: Array<Record<string, SerializableCellValue>>;
  ariaLabel?: string;
  emptyLabel?: string;
  density?: "compact" | "regular";
  frame?: "outlined" | "flat";
};

export type OperationalDataTableRow = {
  id: string;
  values: Record<string, SerializableCellValue>;
};

export type DataTableSort = {
  columnId: string;
  direction: "ascending" | "descending";
};

export type DataTableFilter =
  | { columnId: string; operator: "contains" | "equals"; value: string }
  | { columnId: string; operator: "equals" | "greater_than" | "less_than"; value: number }
  | { columnId: string; operator: "equals"; value: boolean }
  | {
      columnId: string;
      operator: "in";
      value: (string | number | boolean)[];
    };

export type OperationalDataTableColumn = DataTableColumnSpec & {
  description?: string;
  filterType?: "text" | "number" | "boolean";
  sortable?: boolean;
  renderCell?: (
    value: SerializableCellValue | undefined,
    row: OperationalDataTableRow,
  ) => ReactNode;
};

export type OperationalDataTableAction = {
  id: string;
  label: string;
  onSelect: (row: OperationalDataTableRow) => void;
};

export type OperationalDataTableProps = {
  ariaLabel: string;
  columns: readonly OperationalDataTableColumn[];
  rows: readonly OperationalDataTableRow[];
  selectedRowIds: readonly string[];
  onSelectedRowIdsChange: (rowIds: string[]) => void;
  sort: DataTableSort | null;
  onSortChange: (sort: DataTableSort | null) => void;
  filters: readonly DataTableFilter[];
  onFiltersChange: (filters: DataTableFilter[]) => void;
  visibleColumnIds: readonly string[];
  onVisibleColumnIdsChange: (columnIds: string[]) => void;
  actions?: readonly OperationalDataTableAction[];
  emptyLabel?: string;
  filterFields?: readonly FilterField[];
  filteringMode?: "local" | "manual";
  search?: TableControlsProps["search"];
  viewSlot?: ReactNode;
  toolbarActionSlot?: ReactNode;
  requiredColumnIds?: readonly string[];
};

export function DataTableComposition(props: {
  spec: CompositionSpec<"data_table", DataTableSpec>;
  /** Returns the stable, unique identity for each selectable row. */
  getRowId?: (row: Record<string, SerializableCellValue>) => string;
  selectedRowId?: string;
  onRowSelect?: (rowId: string, row: Record<string, SerializableCellValue>) => void;
  selectionLabel?: string;
}) {
  const {
    columns,
    rows,
    emptyLabel = "No rows.",
    density = "regular",
    frame = "outlined",
  } = props.spec.config;
  const selectable = Boolean(props.getRowId && props.onRowSelect);
  const rowsWithKeys = keyedRows(rows, columns);
  if (rows.length === 0) {
    return (
      <div className="rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] p-[var(--space-6)] text-center text-[length:var(--text-body)] text-[var(--color-text-muted)]">
        {emptyLabel}
      </div>
    );
  }
  return (
    <div
      className={`max-w-full overflow-x-auto rounded-[var(--radius-control)] bg-[var(--color-bg-surface)] ${
        frame === "outlined" ? "border border-[var(--color-border-subtle)]" : "border-0"
      }`}
      data-frame={frame}
    >
      <table
        aria-label={props.spec.config.ariaLabel}
        className="w-full min-w-max border-collapse text-left text-[length:var(--text-body)]"
      >
        <thead className="bg-[var(--color-bg-subtle)] text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] uppercase tracking-[var(--tracking-label)] text-[var(--color-text-muted)]">
          <tr>
            {selectable ? (
              <th scope="col" className="px-[var(--space-3)] py-[var(--space-2)]">
                {props.selectionLabel ?? "Select record"}
              </th>
            ) : null}
            {columns.map((column) => (
              <th
                key={column.id}
                scope="col"
                style={{ width: column.width, textAlign: column.align }}
                className="border-b border-[var(--color-border-subtle)] px-[var(--space-3)] py-[var(--space-2)]"
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rowsWithKeys.map(({ key, row }, index) => (
            <tr
              key={key}
              data-selected={
                selectable && props.selectedRowId === props.getRowId?.(row) ? "true" : undefined
              }
              className="border-b border-[var(--color-border-subtle)] last:border-0 data-[selected=true]:bg-[var(--color-bg-selected)]"
            >
              {selectable ? (
                <td className="px-[var(--space-3)] py-[var(--space-2)]">
                  <button
                    type="button"
                    data-record-selection="true"
                    aria-pressed={props.selectedRowId === props.getRowId?.(row)}
                    aria-label={`${props.selectionLabel ?? "Select record"}: ${String(row[columns[0]?.id ?? ""] ?? index + 1)}`}
                    className={cx(
                      "rounded-[var(--radius-control)] text-[var(--color-action-primary-ink)]",
                      focusRing,
                    )}
                    onClick={() => props.onRowSelect?.(props.getRowId!(row), row)}
                    onKeyDown={(event) => {
                      const offset =
                        event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
                      if (!offset && event.key !== "Home" && event.key !== "End") return;
                      event.preventDefault();
                      const buttons = event.currentTarget
                        .closest("table")
                        ?.querySelectorAll<HTMLButtonElement>("button[data-record-selection]");
                      const next =
                        event.key === "Home"
                          ? 0
                          : event.key === "End"
                            ? rows.length - 1
                            : Math.max(0, Math.min(rows.length - 1, index + offset));
                      buttons?.[next]?.focus();
                    }}
                  >
                    {props.selectedRowId === props.getRowId?.(row) ? "Selected" : "Select"}
                  </button>
                </td>
              ) : null}
              {columns.map((column) => (
                <td
                  key={column.id}
                  className={
                    density === "compact"
                      ? "px-[var(--space-3)] py-[var(--space-1-5)]"
                      : "px-[var(--space-3)] py-[var(--space-2-5)]"
                  }
                  style={{ textAlign: column.align }}
                >
                  {renderCell(row[column.id])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function OperationalDataTable(props: OperationalDataTableProps) {
  assertOperationalTableIdentity(props.columns, props.rows, props.actions ?? []);
  const columnById = new Map(props.columns.map((column) => [column.id, column]));
  const visibleColumns = props.visibleColumnIds.flatMap((id) => {
    const column = columnById.get(id);
    return column ? [column] : [];
  });
  const filterFields = validateFilterFields(
    props.filterFields ?? deriveFilterFields(props.columns),
  );
  let validationError: string | null = null;
  try {
    validateFiltersForFields(props.filters, filterFields);
  } catch (error) {
    validationError = error instanceof Error ? error.message : "The filters are invalid.";
  }
  const invalidFilters =
    validationError === null
      ? []
      : props.filters.flatMap((filter) => {
          try {
            validateFiltersForFields([filter], filterFields);
            return [];
          } catch (error) {
            return [
              { filter, message: error instanceof Error ? error.message : "Invalid filter." },
            ];
          }
        });
  const filteringMode = props.filteringMode ?? "local";
  const declaredValueOptions = Object.fromEntries(
    filterFields.flatMap((field) =>
      field.options
        ? [
            [
              field.id,
              field.options.map((option) => ({ value: option.value, label: option.label })),
            ],
          ]
        : [],
    ),
  );
  const valueOptions =
    filteringMode === "local"
      ? { ...deriveFilterValueOptions(filterFields, props.rows), ...declaredValueOptions }
      : declaredValueOptions;
  const displayedRows = validationError
    ? []
    : filteringMode === "manual"
      ? [...props.rows]
      : sortRows(
          props.rows.filter((row) =>
            props.filters.every((filter) => rowMatchesFilter(row, filter)),
          ),
          props.sort,
        );
  const selected = new Set(props.selectedRowIds);
  const displayedIds = displayedRows.map((row) => row.id);
  const selectedDisplayedCount = displayedIds.filter((id) => selected.has(id)).length;
  const allDisplayedSelected =
    displayedIds.length > 0 && displayedIds.every((id) => selected.has(id));
  const someDisplayedSelected = selectedDisplayedCount > 0 && !allDisplayedSelected;

  return (
    <div className="flex w-full min-w-0 max-w-full flex-col gap-[var(--space-3)]">
      <TableControls
        ariaLabel={`Controls for ${props.ariaLabel}`}
        fields={filterFields}
        filters={props.filters}
        onFiltersChange={props.onFiltersChange}
        valueOptions={valueOptions}
        columns={props.columns}
        visibleColumnIds={props.visibleColumnIds}
        onVisibleColumnIdsChange={props.onVisibleColumnIdsChange}
        requiredColumnIds={props.requiredColumnIds}
        search={props.search}
        viewSlot={props.viewSlot}
        actionSlot={props.toolbarActionSlot}
      />
      {validationError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-[var(--space-2)] rounded-[var(--radius-control)] border border-[var(--color-status-danger)] bg-[var(--color-status-danger-bg)] p-[var(--space-3)] text-[length:var(--text-control-sm)]"
        >
          <span>{validationError} Remove the invalid condition or clear all filters.</span>
          {invalidFilters[0] ? (
            <Button
              size="xs"
              onClick={() =>
                props.onFiltersChange(
                  props.filters.filter((filter) => filter !== invalidFilters[0]!.filter),
                )
              }
            >
              Remove invalid filter
            </Button>
          ) : null}
          <Button size="xs" intent="ghost" onClick={() => props.onFiltersChange([])}>
            Clear filters
          </Button>
        </div>
      ) : null}
      {filteringMode === "manual" ? (
        <span className="sr-only">
          The host supplies filtered and sorted rows when manual filtering is active.
        </span>
      ) : null}
      <div className="w-full min-w-0 max-w-full overflow-x-auto rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]">
        <table
          aria-label={props.ariaLabel}
          className="w-full min-w-max border-collapse text-left text-[length:var(--text-body)]"
        >
          <thead className="bg-[var(--color-bg-subtle)] text-[length:var(--text-caption)] font-[var(--font-weight-semibold)] text-[var(--color-text-muted)]">
            <tr>
              <th className="border-b border-[var(--color-border-subtle)] px-[var(--space-3)] py-[var(--space-2)]">
                <input
                  type="checkbox"
                  className="checkbox"
                  aria-label="Select all displayed rows"
                  aria-checked={someDisplayedSelected ? "mixed" : allDisplayedSelected}
                  checked={allDisplayedSelected}
                  disabled={displayedIds.length === 0}
                  ref={(node) => {
                    if (node) node.indeterminate = someDisplayedSelected;
                  }}
                  onChange={(event) => {
                    const next = new Set(props.selectedRowIds);
                    for (const id of displayedIds) {
                      if (event.target.checked) next.add(id);
                      else next.delete(id);
                    }
                    props.onSelectedRowIdsChange([...next]);
                  }}
                />
              </th>
              {visibleColumns.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  aria-sort={
                    column.sortable
                      ? props.sort?.columnId === column.id
                        ? props.sort.direction
                        : "none"
                      : undefined
                  }
                  style={{ width: column.width, textAlign: column.align }}
                  className="border-b border-[var(--color-border-subtle)] px-[var(--space-3)] py-[var(--space-2)]"
                >
                  {column.sortable ? (
                    <button
                      type="button"
                      className="font-[var(--font-weight-semibold)] underline-offset-2 hover:underline"
                      aria-label={`Sort by ${column.label}`}
                      onClick={() => props.onSortChange(nextSort(props.sort, column.id))}
                    >
                      {column.label}
                      {props.sort?.columnId === column.id
                        ? props.sort.direction === "ascending"
                          ? " ↑"
                          : " ↓"
                        : null}
                    </button>
                  ) : (
                    column.label
                  )}
                </th>
              ))}
              {props.actions?.length ? (
                <th
                  scope="col"
                  className="border-b border-[var(--color-border-subtle)] px-[var(--space-3)] py-[var(--space-2)]"
                >
                  Actions
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {displayedRows.map((row) => (
              <tr
                key={row.id}
                className="border-b border-[var(--color-border-subtle)] last:border-0"
              >
                <td className="px-[var(--space-3)] py-[var(--space-2)]">
                  <input
                    type="checkbox"
                    className="checkbox"
                    aria-label={`Select row ${row.id}`}
                    checked={selected.has(row.id)}
                    onChange={(event) => {
                      const next = new Set(props.selectedRowIds);
                      if (event.target.checked) next.add(row.id);
                      else next.delete(row.id);
                      props.onSelectedRowIdsChange([...next]);
                    }}
                  />
                </td>
                {visibleColumns.map((column) => (
                  <td
                    key={column.id}
                    className="px-[var(--space-3)] py-[var(--space-2-5)]"
                    style={{ textAlign: column.align }}
                  >
                    {column.renderCell
                      ? column.renderCell(row.values[column.id], row)
                      : renderCell(row.values[column.id])}
                  </td>
                ))}
                {props.actions?.length ? (
                  <td className="px-[var(--space-3)] py-[var(--space-2)]">
                    <div className="flex gap-[var(--space-2)]">
                      {props.actions.map((action) => (
                        <button
                          key={action.id}
                          type="button"
                          className="text-[var(--color-action-primary)] underline-offset-2 hover:underline"
                          aria-label={`${action.label} row ${row.id}`}
                          onClick={() => action.onSelect(row)}
                        >
                          {action.label}
                        </button>
                      ))}
                    </div>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
        {displayedRows.length === 0 ? (
          <div className="flex flex-col items-center gap-[var(--space-2)] p-[var(--space-6)] text-center text-[var(--color-text-muted)]">
            <p>
              {validationError
                ? "Rows are hidden until the invalid filter is removed."
                : props.rows.length === 0
                  ? (props.emptyLabel ?? "No rows.")
                  : "No rows match the active filters."}
            </p>
            {props.filters.length > 0 ? (
              <Button size="sm" onClick={() => props.onFiltersChange([])}>
                Clear filters
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function nextSort(current: DataTableSort | null, columnId: string): DataTableSort | null {
  if (current?.columnId !== columnId) return { columnId, direction: "ascending" };
  if (current.direction === "ascending") return { columnId, direction: "descending" };
  return null;
}

function rowMatchesFilter(row: OperationalDataTableRow, filter: DataTableFilter) {
  const value = row.values[filter.columnId];
  if (filter.operator === "in") {
    return value !== null && value !== undefined && filter.value.includes(value);
  }
  if (typeof filter.value === "string") {
    if (typeof value !== "string") return false;
    return filter.operator === "contains"
      ? value.toLocaleLowerCase().includes(filter.value.toLocaleLowerCase())
      : value === filter.value;
  }
  if (typeof filter.value === "number") {
    if (typeof value !== "number") return false;
    if (filter.operator === "greater_than") return value > filter.value;
    if (filter.operator === "less_than") return value < filter.value;
    return value === filter.value;
  }
  return typeof value === "boolean" && value === filter.value;
}

function sortRows(rows: readonly OperationalDataTableRow[], sort: DataTableSort | null) {
  if (!sort) return [...rows];
  const direction = sort.direction === "ascending" ? 1 : -1;
  return [...rows].sort((left, right) => {
    const leftValue = left.values[sort.columnId];
    const rightValue = right.values[sort.columnId];
    if (leftValue === rightValue) return 0;
    if (leftValue === null || leftValue === undefined) return direction;
    if (rightValue === null || rightValue === undefined) return -direction;
    if (typeof leftValue === "number" && typeof rightValue === "number") {
      return (leftValue - rightValue) * direction;
    }
    if (typeof leftValue === "boolean" && typeof rightValue === "boolean") {
      return (Number(leftValue) - Number(rightValue)) * direction;
    }
    return (
      String(leftValue).localeCompare(String(rightValue), undefined, { sensitivity: "base" }) *
      direction
    );
  });
}

function assertOperationalTableIdentity(
  columns: readonly OperationalDataTableColumn[],
  rows: readonly OperationalDataTableRow[],
  actions: readonly OperationalDataTableAction[],
) {
  assertUniqueNonEmpty(
    columns.map((column) => column.id),
    "column",
  );
  assertUniqueNonEmpty(
    rows.map((row) => row.id),
    "row",
  );
  assertUniqueNonEmpty(
    actions.map((action) => action.id),
    "action",
  );
}

function assertUniqueNonEmpty(ids: readonly string[], kind: string) {
  const seen = new Set<string>();
  for (const id of ids) {
    if (id.length === 0) throw new Error(`OperationalDataTable ${kind} ids must be non-empty`);
    if (seen.has(id)) throw new Error(`OperationalDataTable ${kind} ids must be unique: ${id}`);
    seen.add(id);
  }
}

function renderCell(value: SerializableCellValue | undefined) {
  if (value === null || value === undefined || value === "") {
    return <span className="text-[var(--color-text-disabled)]">-</span>;
  }
  if (typeof value === "boolean") {
    return <Badge tone={value ? "success" : "neutral"}>{value ? "Yes" : "No"}</Badge>;
  }
  return value;
}

function keyedRows(
  rows: readonly Record<string, SerializableCellValue>[],
  columns: readonly DataTableColumnSpec[],
): Array<{ key: string; row: Record<string, SerializableCellValue> }> {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const baseKey = rowContentKey(row, columns);
    const count = seen.get(baseKey) ?? 0;
    seen.set(baseKey, count + 1);
    return { key: `${baseKey}:${count}`, row };
  });
}

function rowContentKey(
  row: Record<string, SerializableCellValue>,
  columns: readonly DataTableColumnSpec[],
) {
  return JSON.stringify(columns.map((column) => [column.id, row[column.id] ?? ""] as const));
}
