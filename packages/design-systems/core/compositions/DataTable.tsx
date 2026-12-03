"use client";

import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
  type UIEvent,
} from "react";

import {
  formatTableDate,
  formatTableNumber,
  parseIsoCalendarDate,
} from "../../../engines/format/table";
import { Button } from "../components/Button";
import { Badge, type BadgeTone } from "../components/Display";
import { EmptyState } from "../components/EmptyState";
import { cx, focusRing } from "../components/utils";
import { ChevronDown, ChevronUp } from "../icons";
import type { DataTableAggregate, DataTableFormat } from "./DataTable.validation";
import {
  deriveFilterFields,
  deriveFilterValueOptions,
  validateFilterFields,
  validateFiltersForFields,
  type FilterField,
} from "./filters/filter-contract";
import type { CompositionSpec } from "./spec";
import { TableControls, type TableControlsProps } from "./TableControls";

export type { DataTableAggregate, DataTableFormat } from "./DataTable.validation";

export type SerializableCellValue = string | number | boolean | null;

export type DataTableLink = { label: string; href: string };

/** One data cell. A link column takes a link object; every other column takes a scalar. */
export type DataTableCellValue = SerializableCellValue | DataTableLink;

export type DataTableRow = Record<string, DataTableCellValue>;

/** A footer cell: a label, a fixed value, or a total the table computes from the rows. */
export type DataTableFooterCell = string | number | null | { aggregate: DataTableAggregate };

export type DataTableFooterRowSpec = {
  id: string;
  cells: Record<string, DataTableFooterCell>;
};

export type DataTableColumnSpec = {
  id: string;
  label: string;
  format?: DataTableFormat;
  align?: "left" | "right" | "center";
  /** Column width as a CSS length or minimum width in pixels. */
  width?: string | number;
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

export type DataTableSort = {
  columnId: string;
  direction: "ascending" | "descending";
};

export type DataTableSpec = {
  columns: DataTableColumnSpec[];
  rows: DataTableRow[];
  caption?: string;
  ariaLabel?: string;
  emptyLabel?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  density?: "compact" | "regular";
  frame?: "outlined" | "flat";
  footer?: DataTableFooterRowSpec[];
  stickyHeader?: boolean;
  stickyFirstColumn?: boolean;
  defaultSort?: DataTableSort;
  nullLabel?: string;
  locale?: string;
};

/** A column for the `DataTable` props API. `renderCell` is a trusted slot and never comes from a spec. */
export type DataTableColumn = DataTableColumnSpec & {
  renderCell?: (value: DataTableCellValue | undefined, row: DataTableRow) => ReactNode;
};

export type DataTableProps = {
  columns: readonly DataTableColumn[];
  rows: readonly DataTableRow[];
  /** Total or label rows under the body. */
  footer?: readonly DataTableFooterRowSpec[];
  /** Visible table name. Give a caption or an ariaLabel. */
  caption?: ReactNode;
  description?: ReactNode;
  ariaLabel?: string;
  density?: "compact" | "regular";
  frame?: "outlined" | "flat";
  /** Cap the frame height and keep the header row visible while the body scrolls. */
  stickyHeader?: boolean;
  /** Keep the first column visible while a wide table scrolls sideways. Ignored when row selection is enabled. */
  stickyFirstColumn?: boolean;
  /** Text for an empty cell. Defaults to "Not set" on formatted columns and "-" on untyped columns. */
  nullLabel?: string;
  locale?: string;
  defaultSort?: DataTableSort | null;
  /** Controlled sort. Pass `null` for the original row order. */
  sort?: DataTableSort | null;
  onSortChange?: (sort: DataTableSort | null) => void;
  emptyLabel?: string;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  /** Trusted slot that replaces the default empty state. */
  emptyState?: ReactNode;
  /** Returns the stable, unique identity for each selectable row. */
  getRowId?: (row: DataTableRow) => string;
  selectedRowId?: string;
  onRowSelect?: (rowId: string, row: DataTableRow) => void;
  selectionLabel?: string;
  className?: string;
};

export type OperationalDataTableRow = {
  id: string;
  values: Record<string, SerializableCellValue>;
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

type Align = "left" | "right" | "center";

const numericFormats = new Set<DataTableFormat>(["number", "currency", "percent"]);

function columnAlign(column: DataTableColumnSpec): Align {
  if (column.align) return column.align;
  return column.format && numericFormats.has(column.format) ? "right" : "left";
}

const alignClass: Record<Align, string> = {
  left: "text-left",
  right: "text-right",
  center: "text-center",
};

function isEmptyCell(value: DataTableCellValue | undefined): value is null | undefined {
  return value === null || value === undefined || value === "";
}

function isLinkValue(value: DataTableCellValue | undefined): value is DataTableLink {
  return typeof value === "object" && value !== null && "href" in value && "label" in value;
}

function scalarText(value: string | number | boolean) {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function NullValue(props: { label: string; disabled?: boolean }) {
  return (
    <span
      className={
        props.disabled ? "text-[var(--color-text-disabled)]" : "text-[var(--color-text-muted)]"
      }
    >
      {props.label}
    </span>
  );
}

function formatColumnNumber(
  value: number,
  column: Pick<DataTableColumnSpec, "format" | "currency" | "decimals" | "signed" | "percentBasis">,
  locale: string,
): string {
  const type =
    column.format === "currency" || column.format === "percent" ? column.format : "number";
  if (type === "currency") {
    return formatTableNumber(value, {
      type,
      currency: column.currency,
      signed: column.signed,
      locale,
      ...(column.decimals === undefined
        ? {}
        : { minimumFractionDigits: column.decimals, maximumFractionDigits: column.decimals }),
    });
  }
  if (type === "percent") {
    const decimals = column.decimals ?? 1;
    return formatTableNumber(value, {
      type,
      signed: column.signed,
      percentBasis: column.percentBasis,
      locale,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }
  return formatTableNumber(value, {
    type: "number",
    signed: column.signed,
    locale,
    minimumFractionDigits: column.decimals ?? 0,
    maximumFractionDigits: column.decimals ?? 2,
  });
}

function DataTableCellContent(props: {
  value: DataTableCellValue | undefined;
  column: DataTableColumn;
  row: DataTableRow;
  locale: string;
  nullLabel?: string;
  compact: boolean;
}) {
  const { value, column, row, locale, compact } = props;
  const explicitNullLabel = column.nullLabel ?? props.nullLabel;
  const nullLabel = explicitNullLabel ?? (column.format ? "Not set" : "-");
  const useDisabledNull = !explicitNullLabel && !column.format;

  if (column.renderCell) {
    const rendered = column.renderCell(value, row);
    if (rendered !== null && rendered !== undefined && rendered !== "") return <>{rendered}</>;
    return <NullValue label={nullLabel} disabled={useDisabledNull} />;
  }

  if (isEmptyCell(value)) return <NullValue label={nullLabel} disabled={useDisabledNull} />;

  if (!column.format) {
    if (typeof value === "boolean") {
      return (
        <Badge tone={value ? "success" : "neutral"} size={compact ? "xs" : "sm"}>
          {value ? "Yes" : "No"}
        </Badge>
      );
    }
    return <>{isLinkValue(value) ? value.label : value}</>;
  }

  switch (column.format) {
    case "number":
    case "currency":
    case "percent":
      if (typeof value !== "number") {
        return <>{isLinkValue(value) ? value.label : scalarText(value)}</>;
      }
      return <>{formatColumnNumber(value, column, locale)}</>;
    case "date": {
      const text =
        typeof value === "string" && parseIsoCalendarDate(value)
          ? formatTableDate(value, { dateStyle: column.dateStyle, locale })
          : null;
      if (!text) return <NullValue label={nullLabel} />;
      return (
        <time dateTime={value as string} title={value as string}>
          {text}
        </time>
      );
    }
    case "badge": {
      const text = isLinkValue(value) ? value.label : scalarText(value);
      return (
        <Badge tone={column.badgeTones?.[text] ?? "neutral"} size={compact ? "xs" : "sm"}>
          {text}
        </Badge>
      );
    }
    case "link":
      if (!isLinkValue(value)) return <>{scalarText(value)}</>;
      return (
        <a
          href={value.href}
          className={cx(
            "rounded-[var(--radius-xs)] font-[var(--font-weight-medium)] text-[var(--color-action-primary-ink)] underline-offset-2 hover:underline",
            focusRing,
          )}
        >
          {value.label}
        </a>
      );
    case "text":
      return <>{isLinkValue(value) ? value.label : scalarText(value)}</>;
  }
}

function staticSortValue(
  value: DataTableCellValue | undefined,
  column: DataTableColumnSpec,
): number | string | null {
  if (isEmptyCell(value)) return null;
  if (isLinkValue(value)) return value.label;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (column.format === "date" && typeof value === "string") {
    return parseIsoCalendarDate(value)?.time ?? null;
  }
  return value;
}

function sortDataTableRows(
  rows: readonly DataTableRow[],
  column: DataTableColumnSpec | undefined,
  direction: DataTableSort["direction"],
  locale: string,
): readonly DataTableRow[] {
  if (!column) return rows;
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const factor = direction === "ascending" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, key: staticSortValue(row[column.id], column) }))
    .sort((a, b) => {
      // Empty values stay at the bottom in both directions.
      if (a.key === null || b.key === null) {
        if (a.key === b.key) return a.index - b.index;
        return a.key === null ? 1 : -1;
      }
      const order =
        typeof a.key === "number" && typeof b.key === "number"
          ? a.key - b.key
          : collator.compare(String(a.key), String(b.key));
      return order === 0 ? a.index - b.index : order * factor;
    })
    .map((entry) => entry.row);
}

function aggregateColumn(
  kind: DataTableAggregate,
  column: DataTableColumnSpec,
  rows: readonly DataTableRow[],
): number | null {
  const present = rows.map((row) => row[column.id]).filter((value) => !isEmptyCell(value));
  if (kind === "count") return present.length;
  const numbers = present.filter((value): value is number => typeof value === "number");
  if (numbers.length === 0) return null;
  switch (kind) {
    case "sum":
      return numbers.reduce((total, value) => total + value, 0);
    case "average":
      return numbers.reduce((total, value) => total + value, 0) / numbers.length;
    case "min":
      return Math.min(...numbers);
    case "max":
      return Math.max(...numbers);
  }
}

function FooterContent(props: {
  cell: DataTableFooterCell | undefined;
  column: DataTableColumnSpec;
  rows: readonly DataTableRow[];
  locale: string;
}) {
  const { cell, column, rows, locale } = props;
  if (cell === undefined || cell === null) return null;
  if (typeof cell === "string") return <>{cell}</>;
  const isNumeric = Boolean(column.format && numericFormats.has(column.format));
  if (typeof cell === "number") {
    return <>{isNumeric ? formatColumnNumber(cell, column, locale) : cell}</>;
  }
  const value = aggregateColumn(cell.aggregate, column, rows);
  if (value === null) return null;
  if (cell.aggregate === "count") {
    return <>{formatColumnNumber(value, { format: "number" }, locale)}</>;
  }
  return <>{formatColumnNumber(value, column, locale)}</>;
}

/**
 * A static table for reports, snapshots, and record detail. Formats typed
 * values with tabular digits, computes footer aggregates, supports sticky
 * headers/first column, client or controlled sorting, and optional row
 * selection. Use `OperationalDataTable` when you need filters, search, or
 * saved views.
 */
export function DataTable(props: DataTableProps) {
  const {
    columns,
    rows,
    footer,
    caption,
    description,
    ariaLabel,
    density = "regular",
    frame = "outlined",
    stickyHeader = false,
    stickyFirstColumn = false,
    nullLabel,
    locale = "en-US",
    onSortChange,
    emptyLabel = "No rows.",
    emptyTitle,
    emptyDescription,
    emptyState,
    getRowId,
    selectedRowId,
    onRowSelect,
    selectionLabel,
    className,
  } = props;

  const compact = density === "compact";
  const selectable = Boolean(getRowId && onRowSelect);
  const captionId = useId();
  const descriptionId = useId();

  const [uncontrolledSort, setUncontrolledSort] = useState<DataTableSort | null>(
    props.defaultSort ?? null,
  );
  const sort = props.sort !== undefined ? props.sort : uncontrolledSort;
  const sortColumn = sort ? columns.find((column) => column.id === sort.columnId) : undefined;
  const sortedRows = useMemo(
    () => sortDataTableRows(rows, sortColumn, sort?.direction ?? "ascending", locale),
    [rows, sortColumn, sort?.direction, locale],
  );
  const rowsWithKeys = useMemo(
    () => keyedRows(sortedRows, columns, getRowId),
    [sortedRows, columns, getRowId],
  );

  const changeSort = useCallback(
    (columnId: string) => {
      const next = nextSort(sort, columnId);
      if (props.sort === undefined) setUncontrolledSort(next);
      onSortChange?.(next);
    },
    [sort, props.sort, onSortChange],
  );

  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const [scrolledX, setScrolledX] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [frameWidth, setFrameWidth] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!scrollElement) {
      setScrolledX(false);
      setOverflows(false);
      setFrameWidth(undefined);
      return;
    }
    const measure = () => {
      setOverflows(
        scrollElement.scrollWidth > scrollElement.clientWidth ||
          scrollElement.scrollHeight > scrollElement.clientHeight,
      );
      setFrameWidth(scrollElement.clientWidth || undefined);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(scrollElement);
    if (scrollElement.firstElementChild) observer.observe(scrollElement.firstElementChild);
    return () => observer.disconnect();
  }, [scrollElement]);
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const next = event.currentTarget.scrollLeft > 0;
    if (next !== scrolledX) setScrolledX(next);
  };

  const cellPad = compact
    ? "px-[var(--space-3)] py-[var(--space-1-5)]"
    : "px-[var(--space-4)] py-[var(--space-2-5)]";
  const headPad = compact
    ? "px-[var(--space-3)] py-[var(--space-1-5)]"
    : "px-[var(--space-4)] py-[var(--space-2)]";
  const stickyCell = (index: number) =>
    stickyFirstColumn && !selectable && index === 0
      ? "sticky left-0 z-[1] max-w-[var(--size-table-sticky-column-max)] whitespace-normal group-data-[scrolled=true]/table:shadow-[var(--shadow-table-sticky-edge)]"
      : undefined;

  const hasCaption = caption !== undefined && caption !== null && caption !== "";
  const hasDescription = description !== undefined && description !== null && description !== "";
  const isFormattedTable = columns.some((column) => Boolean(column.format));
  const sortLabel = sortColumn ? `Sorted by ${sortColumn.label}, ${sort?.direction}` : "";
  const hasRichEmpty = Boolean(emptyState || emptyTitle || emptyDescription);
  const totalColSpan = Math.max(1, columns.length + (selectable ? 1 : 0));

  if (sortedRows.length === 0 && (columns.length === 0 || (!hasRichEmpty && !hasCaption))) {
    return (
      <div
        data-data-table
        data-density={density}
        data-frame={frame}
        className={cx(
          "rounded-[var(--radius-panel)] bg-[var(--color-bg-surface)] p-[var(--space-6)] text-center text-[length:var(--text-body)] text-[var(--color-text-muted)]",
          frame === "outlined" ? "border border-[var(--color-border-subtle)]" : "border-0",
          className,
        )}
      >
        {emptyState ??
          (hasRichEmpty ? (
            <EmptyState
              appearance="plain"
              headingLevel={3}
              title={emptyTitle ?? emptyLabel}
              description={emptyDescription}
            />
          ) : (
            emptyLabel
          ))}
      </div>
    );
  }

  return (
    <div
      data-data-table
      data-density={density}
      data-frame={frame}
      className={cx(
        "min-w-0 max-w-full overflow-hidden rounded-[var(--radius-panel)] bg-[var(--color-bg-surface)]",
        frame === "outlined" ? "border border-[var(--color-border-subtle)]" : "border-0",
        className,
      )}
    >
      {hasCaption || hasDescription ? (
        <div
          className={cx(
            "grid gap-[var(--space-0-5)] border-b border-[var(--color-border-subtle)]",
            compact
              ? "px-[var(--space-3)] py-[var(--space-2)]"
              : "px-[var(--space-4)] py-[var(--space-3)]",
          )}
        >
          {hasCaption ? (
            <div
              id={captionId}
              className="text-[length:var(--text-control-lg)] font-[var(--font-weight-semibold)] leading-[var(--leading-title)] text-[var(--color-text-primary)]"
            >
              {caption}
            </div>
          ) : null}
          {hasDescription ? (
            <p
              id={descriptionId}
              className="m-0 text-[length:var(--text-caption)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]"
            >
              {description}
            </p>
          ) : null}
        </div>
      ) : null}
      <div
        ref={setScrollElement}
        onScroll={onScroll}
        data-scrolled={scrolledX}
        // A scroll area that overflows takes focus so keyboard users can scroll it.
        tabIndex={overflows ? 0 : undefined}
        role={overflows ? "region" : undefined}
        aria-labelledby={overflows && hasCaption ? captionId : undefined}
        aria-label={overflows && !hasCaption ? ariaLabel : undefined}
        className={cx(
          "group/table overflow-x-auto overscroll-x-contain",
          stickyHeader && "max-h-[var(--size-table-scroll-max-height)] overflow-y-auto",
          overflows && focusRing,
        )}
      >
        <table
          aria-labelledby={hasCaption ? captionId : undefined}
          aria-label={hasCaption ? undefined : ariaLabel}
          aria-describedby={hasDescription ? descriptionId : undefined}
          className="w-full min-w-max border-separate border-spacing-0 text-[length:var(--text-control-sm)] leading-[var(--leading-body)] text-[var(--color-text-primary)]"
        >
          <thead>
            <tr>
              {selectable ? (
                <th
                  scope="col"
                  className={cx(
                    "whitespace-nowrap border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] text-left align-bottom text-[length:var(--text-caption)] font-[var(--font-weight-medium)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]",
                    headPad,
                    stickyHeader && "sticky top-0 z-[2]",
                  )}
                >
                  {selectionLabel ?? "Select record"}
                </th>
              ) : null}
              {columns.map((column, index) => {
                const align = columnAlign(column);
                const active = sort?.columnId === column.id ? sort.direction : undefined;
                const headerStyle = {
                  ...(typeof column.width === "number"
                    ? { minWidth: column.width }
                    : column.width
                      ? { width: column.width }
                      : {}),
                  ...(column.align ? { textAlign: column.align } : {}),
                };
                return (
                  <th
                    key={column.id}
                    scope="col"
                    aria-sort={column.sortable ? (active ?? "none") : undefined}
                    style={Object.keys(headerStyle).length > 0 ? headerStyle : undefined}
                    className={cx(
                      "whitespace-nowrap border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] align-bottom text-[length:var(--text-caption)] font-[var(--font-weight-medium)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]",
                      headPad,
                      alignClass[align],
                      stickyHeader && "sticky top-0 z-[2]",
                      stickyCell(index),
                      stickyHeader && stickyFirstColumn && !selectable && index === 0 && "z-[3]",
                    )}
                  >
                    {column.sortable ? (
                      <SortButton
                        label={column.label}
                        align={align}
                        direction={active}
                        onClick={() => changeSort(column.id)}
                      />
                    ) : (
                      column.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rowsWithKeys.length === 0 ? (
              <tr>
                <td colSpan={totalColSpan} className="p-0">
                  {/* Pin the empty state to the visible frame, so a wide table keeps it centred. */}
                  <div className="sticky left-0" style={{ width: frameWidth }}>
                    {emptyState ? (
                      emptyState
                    ) : hasRichEmpty ? (
                      <EmptyState
                        appearance="plain"
                        headingLevel={3}
                        title={emptyTitle ?? emptyLabel}
                        description={emptyDescription}
                        className="py-[var(--space-6)]"
                      />
                    ) : (
                      <div className="p-[var(--space-6)] text-center text-[length:var(--text-body)] text-[var(--color-text-muted)]">
                        {emptyLabel}
                      </div>
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              rowsWithKeys.map(({ key, row }, rowIndex) => {
                const last = rowIndex === rowsWithKeys.length - 1;
                const rowId = selectable ? getRowId!(row) : undefined;
                const isSelected = selectable && selectedRowId === rowId;
                const firstCell = row[columns[0]?.id ?? ""];
                const selectionTargetLabel = isLinkValue(firstCell)
                  ? firstCell.label
                  : String(firstCell ?? rowIndex + 1);
                return (
                  <tr
                    key={key}
                    data-selected={isSelected ? "true" : undefined}
                    className="group/row"
                  >
                    {selectable ? (
                      <td
                        className={cx(
                          "bg-[var(--color-bg-surface)] align-middle group-data-[selected=true]/row:bg-[var(--color-bg-selected)]",
                          !last && "border-b border-[var(--color-border-subtle)]",
                          cellPad,
                        )}
                      >
                        <button
                          type="button"
                          data-record-selection="true"
                          aria-pressed={isSelected}
                          aria-label={`${selectionLabel ?? "Select record"}: ${selectionTargetLabel}`}
                          className={cx(
                            "rounded-[var(--radius-control)] text-[var(--color-action-primary-ink)]",
                            focusRing,
                          )}
                          onClick={() => onRowSelect!(rowId!, row)}
                          onKeyDown={(event) => {
                            const offset =
                              event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
                            if (!offset && event.key !== "Home" && event.key !== "End") return;
                            event.preventDefault();
                            const buttons = event.currentTarget
                              .closest("table")
                              ?.querySelectorAll<HTMLButtonElement>(
                                "button[data-record-selection]",
                              );
                            const next =
                              event.key === "Home"
                                ? 0
                                : event.key === "End"
                                  ? rowsWithKeys.length - 1
                                  : Math.max(
                                      0,
                                      Math.min(rowsWithKeys.length - 1, rowIndex + offset),
                                    );
                            buttons?.[next]?.focus();
                          }}
                        >
                          {isSelected ? "Selected" : "Select"}
                        </button>
                      </td>
                    ) : null}
                    {columns.map((column, index) => {
                      const Cell =
                        index === 0 && columns.length > 1 && isFormattedTable ? "th" : "td";
                      const align = columnAlign(column);
                      return (
                        <Cell
                          key={column.id}
                          scope={Cell === "th" ? "row" : undefined}
                          data-format={column.format}
                          style={column.align ? { textAlign: column.align } : undefined}
                          className={cx(
                            "bg-[var(--color-bg-surface)] align-middle group-data-[selected=true]/row:bg-[var(--color-bg-selected)]",
                            !last && "border-b border-[var(--color-border-subtle)]",
                            cellPad,
                            alignClass[align],
                            column.wrap
                              ? "min-w-[var(--size-table-wrap-column-min)] whitespace-normal"
                              : "whitespace-nowrap",
                            (column.format && numericFormats.has(column.format)) ||
                              column.format === "date"
                              ? "[font-variant-numeric:tabular-nums]"
                              : undefined,
                            index === 0 && isFormattedTable
                              ? "font-[var(--font-weight-medium)]"
                              : "font-[var(--font-weight-normal)]",
                            stickyCell(index),
                          )}
                        >
                          <DataTableCellContent
                            value={row[column.id]}
                            column={column}
                            row={row}
                            locale={locale}
                            nullLabel={nullLabel}
                            compact={compact}
                          />
                        </Cell>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
          {footer && footer.length > 0 && rowsWithKeys.length > 0 ? (
            <tfoot>
              {footer.map((footerRow, footerIndex) => (
                <tr key={footerRow.id}>
                  {selectable ? (
                    <td
                      className={cx(
                        "bg-[var(--color-bg-subtle)]",
                        footerIndex === 0
                          ? "border-t border-[var(--color-border-strong)]"
                          : "border-t border-[var(--color-border-subtle)]",
                        cellPad,
                        stickyHeader &&
                          footerIndex === footer.length - 1 &&
                          "sticky bottom-0 z-[2]",
                      )}
                    />
                  ) : null}
                  {columns.map((column, index) => {
                    const Cell = index === 0 ? "th" : "td";
                    return (
                      <Cell
                        key={column.id}
                        scope={index === 0 ? "row" : undefined}
                        className={cx(
                          "whitespace-nowrap bg-[var(--color-bg-subtle)] font-[var(--font-weight-semibold)] [font-variant-numeric:tabular-nums]",
                          footerIndex === 0
                            ? "border-t border-[var(--color-border-strong)]"
                            : "border-t border-[var(--color-border-subtle)]",
                          cellPad,
                          alignClass[columnAlign(column)],
                          // Totals stay in view while a capped body scrolls.
                          stickyHeader &&
                            footerIndex === footer.length - 1 &&
                            "sticky bottom-0 z-[2]",
                          stickyCell(index),
                          stickyHeader &&
                            stickyFirstColumn &&
                            !selectable &&
                            index === 0 &&
                            "z-[3]",
                        )}
                      >
                        <FooterContent
                          cell={footerRow.cells[column.id]}
                          column={column}
                          rows={rows}
                          locale={locale}
                        />
                      </Cell>
                    );
                  })}
                </tr>
              ))}
            </tfoot>
          ) : null}
        </table>
      </div>
      <span role="status" aria-live="polite" className="sr-only">
        {sortLabel}
      </span>
    </div>
  );
}

function SortButton(props: {
  label: string;
  align: Align;
  direction: DataTableSort["direction"] | undefined;
  onClick: () => void;
}) {
  const { label, align, direction, onClick } = props;
  const Icon = direction === "descending" ? ChevronDown : ChevronUp;
  // The glyph slot is always present, so a sort never shifts the header text.
  const icon = (
    <Icon
      aria-hidden="true"
      data-sort-icon={direction ?? "none"}
      className={cx(
        "size-[var(--size-table-sort-icon)] shrink-0 stroke-2 transition-opacity duration-[var(--duration-fast)]",
        direction
          ? "text-[var(--color-text-primary)] opacity-100"
          : "text-[var(--color-text-muted)] opacity-0 group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100",
      )}
    />
  );
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        "group/sort -mx-[var(--space-1)] inline-flex max-w-full items-center align-top leading-[inherit] gap-[var(--space-1)] rounded-[var(--radius-xs)] px-[var(--space-1)] font-[inherit] hover:text-[var(--color-text-primary)]",
        direction && "text-[var(--color-text-primary)]",
        align === "right" && "flex-row-reverse",
        focusRing,
      )}
    >
      <span>{label}</span>
      {icon}
    </button>
  );
}

/** Renders a validated `data_table` spec. */
export function DataTableComposition(props: {
  spec: CompositionSpec<"data_table", DataTableSpec>;
  /** Returns the stable, unique identity for each selectable row. */
  getRowId?: (row: DataTableRow) => string;
  selectedRowId?: string;
  onRowSelect?: (rowId: string, row: DataTableRow) => void;
  selectionLabel?: string;
}) {
  const { spec } = props;
  const { config } = spec;
  return (
    <DataTable
      columns={config.columns}
      rows={config.rows}
      footer={config.footer}
      caption={config.caption ?? spec.title}
      description={typeof spec.description === "string" ? spec.description : undefined}
      ariaLabel={config.ariaLabel}
      density={config.density}
      frame={config.frame}
      stickyHeader={config.stickyHeader}
      stickyFirstColumn={config.stickyFirstColumn}
      nullLabel={config.nullLabel}
      locale={config.locale}
      defaultSort={config.defaultSort}
      emptyLabel={config.emptyLabel}
      emptyTitle={config.emptyTitle}
      emptyDescription={config.emptyDescription}
      getRowId={props.getRowId}
      selectedRowId={props.selectedRowId}
      onRowSelect={props.onRowSelect}
      selectionLabel={props.selectionLabel}
    />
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
      : sortOperationalRows(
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

function sortOperationalRows(rows: readonly OperationalDataTableRow[], sort: DataTableSort | null) {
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

function renderOperationalCell(value: SerializableCellValue | undefined) {
  if (value === null || value === undefined || value === "") {
    return <span className="text-[var(--color-text-disabled)]">-</span>;
  }
  if (typeof value === "boolean") {
    return <Badge tone={value ? "success" : "neutral"}>{value ? "Yes" : "No"}</Badge>;
  }
  return value;
}

function keyedRows(
  rows: readonly DataTableRow[],
  columns: readonly DataTableColumnSpec[],
  getRowId?: (row: DataTableRow) => string,
): Array<{ key: string; row: DataTableRow }> {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const baseKey = getRowId
      ? getRowId(row)
      : typeof row.id === "string" && row.id.length > 0
        ? row.id
        : rowContentKey(row, columns);
    const count = seen.get(baseKey) ?? 0;
    seen.set(baseKey, count + 1);
    return { key: JSON.stringify([baseKey, count]), row };
  });
}

function rowContentKey(row: DataTableRow, columns: readonly DataTableColumnSpec[]) {
  return JSON.stringify(columns.map((column) => [column.id, row[column.id] ?? ""] as const));
}
