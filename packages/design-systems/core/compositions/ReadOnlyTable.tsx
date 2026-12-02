"use client";

import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type UIEvent,
} from "react";

import { Badge } from "../components/Display";
import { EmptyState } from "../components/EmptyState";
import { cx, focusRing } from "../components/utils";
import { ChevronDown, ChevronUp } from "../icons";
import {
  parseTableDate,
  type ReadOnlyTableAggregate,
  type ReadOnlyTableCellValue,
  type ReadOnlyTableColumnSpec,
  type ReadOnlyTableFooterCell,
  type ReadOnlyTableFooterRowSpec,
  type ReadOnlyTableRowSpec,
  type ReadOnlyTableSort,
  type ReadOnlyTableSpec,
} from "./ReadOnlyTable.validation";
import type { CompositionSpec } from "./spec";

export type {
  ReadOnlyTableAggregate,
  ReadOnlyTableCellValue,
  ReadOnlyTableColumnSpec,
  ReadOnlyTableFooterCell,
  ReadOnlyTableFooterRowSpec,
  ReadOnlyTableFormat,
  ReadOnlyTableLink,
  ReadOnlyTableRowSpec,
  ReadOnlyTableSort,
  ReadOnlyTableSpec,
} from "./ReadOnlyTable.validation";

/** A column for the props API. `renderCell` is a trusted slot and never comes from a spec. */
export type ReadOnlyTableColumn = ReadOnlyTableColumnSpec & {
  renderCell?: (value: ReadOnlyTableCellValue, row: ReadOnlyTableRowSpec) => ReactNode;
};

export type ReadOnlyTableProps = {
  columns: readonly ReadOnlyTableColumn[];
  rows: readonly ReadOnlyTableRowSpec[];
  /** Total or label rows under the body. */
  footer?: readonly ReadOnlyTableFooterRowSpec[];
  /** Visible table name. Give a caption or an ariaLabel. */
  caption?: ReactNode;
  description?: ReactNode;
  ariaLabel?: string;
  density?: "compact" | "regular";
  /** Cap the frame height and keep the header row visible while the body scrolls. */
  stickyHeader?: boolean;
  /** Keep the first column visible while a wide table scrolls sideways. */
  stickyFirstColumn?: boolean;
  /** Text for an empty cell. Defaults to "Not set". */
  nullLabel?: string;
  locale?: string;
  defaultSort?: ReadOnlyTableSort | null;
  /** Controlled sort. Pass `null` for the original row order. */
  sort?: ReadOnlyTableSort | null;
  onSortChange?: (sort: ReadOnlyTableSort | null) => void;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  /** Trusted slot that replaces the default empty state. */
  emptyState?: ReactNode;
  className?: string;
};

type Align = "left" | "right" | "center";

const numericFormats = new Set(["number", "currency", "percent"]);

function columnAlign(column: ReadOnlyTableColumnSpec): Align {
  return column.align ?? (numericFormats.has(column.format) ? "right" : "left");
}

const alignClass: Record<Align, string> = {
  left: "text-left",
  right: "text-right",
  center: "text-center",
};

/** Formats one scalar for a column. Numbers use a true minus sign so figures line up. */
export function formatReadOnlyTableNumber(
  value: number,
  column: Pick<
    ReadOnlyTableColumnSpec,
    "format" | "currency" | "decimals" | "signed" | "percentBasis"
  >,
  locale = "en-US",
): string {
  const signDisplay = column.signed ? ("exceptZero" as const) : ("auto" as const);
  let text: string;
  if (column.format === "currency" && column.currency) {
    text = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: column.currency,
      signDisplay,
      ...(column.decimals === undefined
        ? {}
        : { minimumFractionDigits: column.decimals, maximumFractionDigits: column.decimals }),
    }).format(value);
  } else if (column.format === "percent") {
    const decimals = column.decimals ?? 1;
    text = new Intl.NumberFormat(locale, {
      style: "percent",
      signDisplay,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(column.percentBasis === "hundred" ? value / 100 : value);
  } else {
    text = new Intl.NumberFormat(locale, {
      signDisplay,
      minimumFractionDigits: column.decimals ?? 0,
      maximumFractionDigits: column.decimals ?? 2,
    }).format(value);
  }
  return text.replace(/-/g, "−");
}

export function formatReadOnlyTableDate(
  value: string,
  column: Pick<ReadOnlyTableColumnSpec, "dateStyle">,
  locale = "en-US",
): string | null {
  const parsed = parseTableDate(value);
  if (!parsed) return null;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: column.dateStyle ?? "medium",
    ...(parsed.dateOnly ? { timeZone: "UTC" } : {}),
  }).format(parsed.time);
}

function isEmpty(value: ReadOnlyTableCellValue | undefined): value is null | undefined {
  return value === null || value === undefined || value === "";
}

function scalarText(value: string | number | boolean) {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function NullValue(props: { label: string }) {
  return <span className="text-[var(--color-text-muted)]">{props.label}</span>;
}

function CellContent(props: {
  value: ReadOnlyTableCellValue | undefined;
  column: ReadOnlyTableColumn;
  row: ReadOnlyTableRowSpec;
  locale: string;
  nullLabel: string;
  compact: boolean;
}) {
  const { value, column, row, locale, compact } = props;
  const nullLabel = column.nullLabel ?? props.nullLabel;
  if (column.renderCell) {
    const rendered = column.renderCell(value ?? null, row);
    if (rendered !== null && rendered !== undefined && rendered !== "") return <>{rendered}</>;
    return <NullValue label={nullLabel} />;
  }
  if (isEmpty(value)) return <NullValue label={nullLabel} />;

  switch (column.format) {
    case "number":
    case "currency":
    case "percent":
      if (typeof value !== "number") return <>{scalarText(value as string)}</>;
      return <>{formatReadOnlyTableNumber(value, column, locale)}</>;
    case "date": {
      const text =
        typeof value === "string" ? formatReadOnlyTableDate(value, column, locale) : null;
      if (!text) return <NullValue label={nullLabel} />;
      return (
        <time dateTime={value as string} title={value as string}>
          {text}
        </time>
      );
    }
    case "badge": {
      const text = typeof value === "object" ? value.label : scalarText(value);
      return (
        <Badge tone={column.badgeTones?.[text] ?? "neutral"} size={compact ? "xs" : "sm"}>
          {text}
        </Badge>
      );
    }
    case "link":
      if (typeof value !== "object") return <>{scalarText(value)}</>;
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
      return <>{typeof value === "object" ? value.label : scalarText(value)}</>;
  }
}

function sortValue(
  value: ReadOnlyTableCellValue | undefined,
  column: ReadOnlyTableColumnSpec,
): number | string | null {
  if (isEmpty(value)) return null;
  if (typeof value === "object") return value.label;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (column.format === "date" && typeof value === "string") {
    return parseTableDate(value)?.time ?? null;
  }
  return value;
}

function sortRows(
  rows: readonly ReadOnlyTableRowSpec[],
  column: ReadOnlyTableColumnSpec | undefined,
  direction: ReadOnlyTableSort["direction"],
  locale: string,
): readonly ReadOnlyTableRowSpec[] {
  if (!column) return rows;
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const factor = direction === "ascending" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, key: sortValue(row.values[column.id], column) }))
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

function aggregate(
  kind: ReadOnlyTableAggregate,
  column: ReadOnlyTableColumnSpec,
  rows: readonly ReadOnlyTableRowSpec[],
): number | null {
  const present = rows.map((row) => row.values[column.id]).filter((value) => !isEmpty(value));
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
  cell: ReadOnlyTableFooterCell | undefined;
  column: ReadOnlyTableColumnSpec;
  rows: readonly ReadOnlyTableRowSpec[];
  locale: string;
}) {
  const { cell, column, rows, locale } = props;
  if (cell === undefined || cell === null) return null;
  if (typeof cell === "string") return <>{cell}</>;
  if (typeof cell === "number") {
    return (
      <>
        {numericFormats.has(column.format) ? formatReadOnlyTableNumber(cell, column, locale) : cell}
      </>
    );
  }
  const value = aggregate(cell.aggregate, column, rows);
  if (value === null) return null;
  if (cell.aggregate === "count")
    return <>{formatReadOnlyTableNumber(value, { format: "number" }, locale)}</>;
  return <>{formatReadOnlyTableNumber(value, column, locale)}</>;
}

function nextSort(current: ReadOnlyTableSort | null, columnId: string): ReadOnlyTableSort | null {
  if (!current || current.columnId !== columnId) return { columnId, direction: "ascending" };
  if (current.direction === "ascending") return { columnId, direction: "descending" };
  return null;
}

/**
 * A static table for reports and record detail. It formats typed values, keeps
 * figures on tabular digits, and shows totals. It has no filters or views.
 */
export function ReadOnlyTable(props: ReadOnlyTableProps) {
  const {
    columns,
    rows,
    footer,
    caption,
    description,
    ariaLabel,
    density = "regular",
    stickyHeader = false,
    stickyFirstColumn = false,
    nullLabel = "Not set",
    locale = "en-US",
    onSortChange,
    className,
  } = props;
  const compact = density === "compact";
  const captionId = useId();
  const descriptionId = useId();

  const [uncontrolledSort, setUncontrolledSort] = useState<ReadOnlyTableSort | null>(
    props.defaultSort ?? null,
  );
  const sort = props.sort !== undefined ? props.sort : uncontrolledSort;
  const sortColumn = sort ? columns.find((column) => column.id === sort.columnId) : undefined;
  const sortedRows = useMemo(
    () => sortRows(rows, sortColumn, sort?.direction ?? "ascending", locale),
    [rows, sortColumn, sort?.direction, locale],
  );

  const changeSort = useCallback(
    (columnId: string) => {
      const next = nextSort(sort, columnId);
      if (props.sort === undefined) setUncontrolledSort(next);
      onSortChange?.(next);
    },
    [sort, props.sort, onSortChange],
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrolledX, setScrolledX] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [frameWidth, setFrameWidth] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => {
      setOverflows(
        element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
      );
      setFrameWidth(element.clientWidth || undefined);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);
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
    stickyFirstColumn && index === 0
      ? "sticky left-0 z-[1] max-w-[var(--size-table-sticky-column-max)] whitespace-normal group-data-[scrolled=true]/table:shadow-[var(--shadow-table-sticky-edge)]"
      : undefined;

  const hasCaption = caption !== undefined && caption !== null && caption !== "";
  const hasDescription = description !== undefined && description !== null && description !== "";
  const sortLabel = sortColumn ? `Sorted by ${sortColumn.label}, ${sort?.direction}` : "";

  return (
    <div
      data-read-only-table
      data-density={density}
      className={cx(
        "min-w-0 max-w-full overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]",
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
        ref={scrollRef}
        onScroll={onScroll}
        data-scrolled={scrolledX}
        // A scroll area that overflows takes focus so keyboard users can scroll it.
        tabIndex={overflows ? 0 : undefined}
        role={overflows ? "region" : undefined}
        aria-labelledby={overflows && hasCaption ? captionId : undefined}
        aria-label={overflows && !hasCaption ? ariaLabel : undefined}
        className={cx(
          "group/table overflow-auto overscroll-x-contain",
          stickyHeader && "max-h-[var(--size-table-scroll-max-height)]",
          overflows && focusRing,
        )}
      >
        <table
          aria-labelledby={hasCaption ? captionId : undefined}
          aria-label={hasCaption ? undefined : ariaLabel}
          aria-describedby={hasDescription ? descriptionId : undefined}
          className={cx(
            "w-full min-w-max border-separate border-spacing-0 text-[length:var(--text-control-sm)] leading-[var(--leading-body)] text-[var(--color-text-primary)]",
          )}
        >
          <thead>
            <tr>
              {columns.map((column, index) => {
                const align = columnAlign(column);
                const active = sort?.columnId === column.id ? sort.direction : undefined;
                return (
                  <th
                    key={column.id}
                    scope="col"
                    aria-sort={column.sortable ? (active ?? "none") : undefined}
                    style={column.width ? { minWidth: column.width } : undefined}
                    className={cx(
                      "whitespace-nowrap border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] align-bottom text-[length:var(--text-caption)] font-[var(--font-weight-medium)] leading-[var(--leading-caption)] text-[var(--color-text-muted)]",
                      headPad,
                      alignClass[align],
                      stickyHeader && "sticky top-0 z-[2]",
                      stickyCell(index),
                      stickyHeader && stickyFirstColumn && index === 0 && "z-[3]",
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
            {sortedRows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="p-0">
                  {/* Pin the empty state to the visible frame, so a wide table keeps it centred. */}
                  <div className="sticky left-0" style={{ width: frameWidth }}>
                    {props.emptyState ?? (
                      <EmptyState
                        appearance="plain"
                        headingLevel={3}
                        title={props.emptyTitle ?? "No rows yet"}
                        description={props.emptyDescription}
                        className="py-[var(--space-6)]"
                      />
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              sortedRows.map((row, rowIndex) => {
                const last = rowIndex === sortedRows.length - 1;
                return (
                  <tr key={row.id}>
                    {columns.map((column, index) => {
                      const Cell = index === 0 ? "th" : "td";
                      const align = columnAlign(column);
                      return (
                        <Cell
                          key={column.id}
                          scope={index === 0 ? "row" : undefined}
                          data-format={column.format}
                          className={cx(
                            "bg-[var(--color-bg-surface)] align-middle",
                            !last && "border-b border-[var(--color-border-subtle)]",
                            cellPad,
                            alignClass[align],
                            column.wrap
                              ? "min-w-[var(--size-table-wrap-column-min)] whitespace-normal"
                              : "whitespace-nowrap",
                            numericFormats.has(column.format) || column.format === "date"
                              ? "[font-variant-numeric:tabular-nums]"
                              : undefined,
                            index === 0
                              ? "font-[var(--font-weight-medium)]"
                              : "font-[var(--font-weight-normal)]",
                            stickyCell(index),
                          )}
                        >
                          <CellContent
                            value={row.values[column.id]}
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
          {footer && footer.length > 0 && sortedRows.length > 0 ? (
            <tfoot>
              {footer.map((footerRow, footerIndex) => (
                <tr key={footerRow.id}>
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
                          stickyHeader && stickyFirstColumn && index === 0 && "z-[3]",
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
  direction: ReadOnlyTableSort["direction"] | undefined;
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

/** Renders a validated `read_only_table` spec. */
export function ReadOnlyTableComposition(props: {
  spec: CompositionSpec<"read_only_table", ReadOnlyTableSpec>;
}) {
  const { spec } = props;
  const { config } = spec;
  return (
    <ReadOnlyTable
      columns={config.columns}
      rows={config.rows}
      footer={config.footer}
      caption={config.caption ?? spec.title}
      description={typeof spec.description === "string" ? spec.description : undefined}
      ariaLabel={config.ariaLabel}
      density={config.density}
      stickyHeader={config.stickyHeader}
      stickyFirstColumn={config.stickyFirstColumn}
      nullLabel={config.nullLabel}
      locale={config.locale}
      defaultSort={config.defaultSort}
      emptyTitle={config.emptyTitle}
      emptyDescription={config.emptyDescription}
    />
  );
}
