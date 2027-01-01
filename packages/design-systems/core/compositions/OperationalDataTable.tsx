"use client";

import type { ReactNode } from "react";

import { compareDecimal } from "../../../engines/decimal";
import { Button } from "../components/Button";
import { Badge } from "../components/Display";
import {
  nextTableSort,
  type DataTableColumnSpec,
  type DataTableSort,
  type SerializableCellValue,
} from "./DataTable";
import {
  deriveFilterFields,
  deriveFilterValueOptions,
  parseFilterDecimal,
  validateFilterFields,
  validateFiltersForFields,
  type FilterField,
  type FilterMatch,
  type NumericFilterFormatter,
} from "./filters/filter-contract";
import { TableControls, type TableControlsProps } from "./TableControls";

export type OperationalDataTableRow = {
  id: string;
  values: Record<string, SerializableCellValue>;
};

export type DataTableFilter =
  | { columnId: string; operator: "contains" | "equals"; value: string }
  | { columnId: string; operator: "equals" | "greater_than" | "less_than"; value: number }
  | { columnId: string; operator: "greater_than" | "less_than"; value: string }
  | { columnId: string; operator: "equals"; value: boolean }
  | {
      columnId: string;
      operator: "in";
      value: (string | number | boolean)[];
    };

export type OperationalDataTableColumn = Pick<
  DataTableColumnSpec,
  "id" | "label" | "align" | "width"
> & {
  description?: string;
  filterType?: FilterField["type"];
  formatFilterValue?: NumericFilterFormatter;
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
  sort: DataTableSort | null;
  onSortChange: (sort: DataTableSort | null) => void;
  filters: readonly DataTableFilter[];
  filterMatch?: FilterMatch;
  onFilterMatchChange?: (match: FilterMatch) => void;
  onFiltersChange: (filters: DataTableFilter[]) => void;
  visibleColumnIds: readonly string[];
  onVisibleColumnIdsChange: (columnIds: string[]) => void;
  actions?: readonly OperationalDataTableAction[];
  emptyLabel?: string;
  filterFields?: readonly FilterField[];
  filteringMode?: "local" | "manual";
  search?: TableControlsProps["search"];
  searchableColumnIds?: readonly string[];
  viewSlot?: ReactNode;
  toolbarActionSlot?: ReactNode;
  requiredColumnIds?: readonly string[];
} & (
  | { selectedRowIds: readonly string[]; onSelectedRowIdsChange: (rowIds: string[]) => void }
  | { selectedRowIds?: never; onSelectedRowIdsChange?: never }
);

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
  const filterFieldById = new Map(filterFields.map((field) => [field.id, field]));
  const valueFormatters = new Map(
    props.columns.flatMap((column) =>
      column.formatFilterValue ? [[column.id, column.formatFilterValue] as const] : [],
    ),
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
  const searchableColumnIds = props.searchableColumnIds ?? [];
  const query =
    filteringMode === "local" && searchableColumnIds.length
      ? props.search?.value.trim().toLowerCase()
      : undefined;
  const sortedFieldType = props.sort
    ? (filterFieldById.get(props.sort.columnId)?.type ??
      columnById.get(props.sort.columnId)?.filterType)
    : undefined;
  const matchesFilters = (row: OperationalDataTableRow) => {
    if (!props.filters.length) return true;
    const matches = (filter: DataTableFilter) =>
      rowMatchesFilter(row, filter, filterFieldById.get(filter.columnId)?.type);
    return props.filterMatch === "any" ? props.filters.some(matches) : props.filters.every(matches);
  };
  const displayedRows = validationError
    ? []
    : filteringMode === "manual"
      ? [...props.rows]
      : sortOperationalRows(
          props.rows.filter(
            (row) =>
              (!query ||
                searchableColumnIds.some(
                  (id) => columnById.has(id) && rowMatchesSearch(row, id, query),
                )) &&
              matchesFilters(row),
          ),
          props.sort,
          sortedFieldType === "decimal",
        );
  const { selectedRowIds, onSelectedRowIdsChange } = props;
  const selected = new Set(selectedRowIds);
  const displayedIds = onSelectedRowIdsChange ? displayedRows.map((row) => row.id) : [];
  const selectedDisplayedCount = displayedIds.filter((id) => selected.has(id)).length;
  const allDisplayedSelected =
    displayedIds.length > 0 && selectedDisplayedCount === displayedIds.length;
  const someDisplayedSelected = selectedDisplayedCount > 0 && !allDisplayedSelected;
  const changeSelection = (ids: readonly string[], checked: boolean) => {
    const next = new Set(selected);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    onSelectedRowIdsChange?.([...next]);
  };

  return (
    <div className="flex w-full min-w-0 max-w-full flex-col gap-[var(--space-3)]">
      <TableControls
        ariaLabel={`Controls for ${props.ariaLabel}`}
        fields={filterFields}
        filters={props.filters}
        onFiltersChange={props.onFiltersChange}
        filterMatch={props.filterMatch}
        onFilterMatchChange={props.onFilterMatchChange}
        valueOptions={valueOptions}
        valueFormatters={valueFormatters}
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
              {onSelectedRowIdsChange ? (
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
                    onChange={(event) => changeSelection(displayedIds, event.target.checked)}
                  />
                </th>
              ) : null}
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
                      onClick={() => props.onSortChange(nextTableSort(props.sort, column.id))}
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
                {onSelectedRowIdsChange ? (
                  <td className="px-[var(--space-3)] py-[var(--space-2)]">
                    <input
                      type="checkbox"
                      className="checkbox"
                      aria-label={`Select row ${row.id}`}
                      checked={selected.has(row.id)}
                      onChange={(event) => changeSelection([row.id], event.target.checked)}
                    />
                  </td>
                ) : null}
                {visibleColumns.map((column) => (
                  <td
                    key={column.id}
                    className="px-[var(--space-3)] py-[var(--space-2-5)]"
                    style={{ textAlign: column.align }}
                  >
                    {column.renderCell
                      ? column.renderCell(row.values[column.id], row)
                      : renderOperationalCell(row.values[column.id])}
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
                  : query
                    ? "No rows match the search."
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

function rowMatchesSearch(row: OperationalDataTableRow, columnId: string, query: string) {
  if (!Object.hasOwn(row.values, columnId)) return false;
  const value = row.values[columnId];
  return value != null && String(value).toLowerCase().includes(query);
}

function rowMatchesFilter(
  row: OperationalDataTableRow,
  filter: DataTableFilter,
  type: FilterField["type"] | undefined,
) {
  const value = row.values[filter.columnId];
  if (filter.operator === "in") {
    return value !== null && value !== undefined && filter.value.includes(value);
  }
  if (type === "decimal") {
    const left = parseFilterDecimal(value);
    const right = parseFilterDecimal(filter.value);
    if (!left || !right) return false;
    const order = compareDecimal(left, right);
    if (filter.operator === "greater_than") return order > 0;
    if (filter.operator === "less_than") return order < 0;
    return order === 0;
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

function sortOperationalRows(
  rows: OperationalDataTableRow[],
  sort: DataTableSort | null,
  decimal: boolean,
) {
  if (!sort) return rows;
  const direction = sort.direction === "ascending" ? 1 : -1;
  if (decimal) {
    return rows
      .map((row) => ({ row, value: parseFilterDecimal(row.values[sort.columnId]) }))
      .sort((left, right) => {
        if (!left.value) return right.value ? direction : 0;
        if (!right.value) return -direction;
        return compareDecimal(left.value, right.value) * direction;
      })
      .map(({ row }) => row);
  }
  return rows.sort((left, right) => {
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

function renderOperationalCell(value: SerializableCellValue | undefined) {
  if (value === null || value === undefined || value === "") {
    return <span className="text-[var(--color-text-disabled)]">-</span>;
  }
  if (typeof value === "boolean") {
    return <Badge tone={value ? "success" : "neutral"}>{value ? "Yes" : "No"}</Badge>;
  }
  return value;
}
