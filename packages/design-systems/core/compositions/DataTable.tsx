"use client";

import {
  useCallback,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type UIEvent,
} from "react";

import {
  formatTableDate,
  formatTableNumber,
  parseIsoCalendarDate,
} from "../../../engines/format/table";
import { Badge, type BadgeTone } from "../components/Display";
import { EmptyState } from "../components/EmptyState";
import { cx, focusRing } from "../components/utils";
import { ChevronDown, ChevronRight, ChevronUp } from "../icons";
import type { DataTableAggregate, DataTableFormat } from "./DataTable.validation";
import type { CompositionSpec } from "./spec";

export type { DataTableAggregate, DataTableFormat } from "./DataTable.validation";
export {
  OperationalDataTable,
  type DataTableFilter,
  type OperationalDataTableAction,
  type OperationalDataTableColumn,
  type OperationalDataTableProps,
  type OperationalDataTableRow,
} from "./OperationalDataTable";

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
export type DataTableColumn<Row extends object = DataTableRow> = DataTableColumnSpec & {
  /** Show the column label to assistive technology only. */
  headerSrOnly?: boolean;
  renderCell?: (value: DataTableCellValue | undefined, row: Row) => ReactNode;
};

export type DataTableGroupActions = {
  collapseAll(): void;
  expandAll(): void;
};

export type DataTableProps<Row extends object = DataTableRow> = {
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  /** Overrides by row and column ID. Omit for normal rendering. Null, undefined
   * and empty strings use the placeholder. Use an empty fragment for a blank. */
  cells?: Readonly<Record<string, Readonly<Record<string, ReactNode>>>>;
  rowClassName?: (row: Row) => string | undefined;
  /** Exclude a supplied subtotal or heading from aggregates and group counts. */
  isGroupRow?: (row: Row) => boolean;
  /** Group detail rows by a column's raw value or by a stable ID and display label. */
  groupBy?: string | ((row: Row) => { id: string; label: string });
  /** Control the groups in the current rows from an external toolbar. */
  groupActionsRef?: Ref<DataTableGroupActions>;
  /** Fixed definitions or app-computed totals from this group's detail rows only. */
  groupAggregates?:
    | Readonly<Record<string, DataTableFooterCell>>
    | ((rows: readonly Row[], groupId: string) => Readonly<Record<string, DataTableFooterCell>>);
  /** Order groups by numeric subtotal. Labels and missing values sort last. */
  sortGroupsBySubtotal?: boolean;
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
  /** Returns a stable, unique row ID. Defaults to a nonempty string or number in `row.id`. */
  getRowId?: (row: Row) => string;
  selectedRowId?: string;
  onRowSelect?: (rowId: string, row: Row) => void;
  /** Highlight a keyed data row on pointer entry or focus. Both arguments are null on exit. */
  onRowHover?: (rowId: string | null, row: Row | null) => void;
  selectionLabel?: string;
  className?: string;
};

type Align = "left" | "right" | "center";

const numericFormats = new Set<DataTableFormat>(["number", "currency", "percent"]);
const interactiveRowTarget = [
  "a, button, input, select, textarea, label, summary, audio[controls], video[controls]",
  '[contenteditable]:not([contenteditable="false"]), [tabindex]',
  '[role~="button"], [role~="link"], [role~="checkbox"], [role~="radio"], [role~="switch"]',
  '[role~="menuitem"], [role~="menuitemcheckbox"], [role~="menuitemradio"], [role~="option"], [role~="tab"]',
].join(", ");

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

function isLinkValue(value: unknown): value is DataTableLink {
  return (
    typeof value === "object" &&
    value !== null &&
    "href" in value &&
    typeof value.href === "string" &&
    "label" in value &&
    typeof value.label === "string"
  );
}

function rowProperty(row: object, key: string): unknown {
  return Object.hasOwn(row, key) ? (row as Record<string, unknown>)[key] : undefined;
}

function rowCellValue(row: object, columnId: string): DataTableCellValue | undefined {
  const value = rowProperty(row, columnId);
  return value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    isLinkValue(value)
    ? value
    : undefined;
}

function defaultRowId(row: object): string | undefined {
  const id = rowProperty(row, "id");
  return typeof id === "number" || (typeof id === "string" && id !== "") ? String(id) : undefined;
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

function DataTableCellContent<Row extends object>(props: {
  suppliedCells?: Readonly<Record<string, ReactNode>>;
  value: DataTableCellValue | undefined;
  column: DataTableColumn<Row>;
  row: Row;
  locale: string;
  nullLabel?: string;
  compact: boolean;
}) {
  const { value, column, row, locale, compact } = props;
  const explicitNullLabel = column.nullLabel ?? props.nullLabel;
  const nullLabel = explicitNullLabel ?? (column.format ? "Not set" : "-");
  const useDisabledNull = !explicitNullLabel && !column.format;

  const supplied = props.suppliedCells;
  const hasOverride = supplied && Object.hasOwn(supplied, column.id);
  if (hasOverride || column.renderCell) {
    const rendered = hasOverride ? supplied[column.id] : column.renderCell?.(value, row);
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
            "rounded-[var(--radius-ui-xs)] font-[var(--font-weight-medium)] text-[var(--color-link)] underline-offset-2 hover:text-[var(--color-link-hover)] hover:underline",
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

type KeyedRow<Row extends object> = { key: string; id: string | undefined; row: Row };

type GroupDetails<Row extends object> = {
  id: string;
  label: string;
  detailRows: Row[];
  totals?: Readonly<Record<string, DataTableFooterCell>>;
};

type RowGroup<Row extends object> = {
  group?: GroupDetails<Row>;
  rows: readonly KeyedRow<Row>[];
};

function columnGroup(row: object, columnId: string) {
  const value = rowCellValue(row, columnId);
  if (isEmptyCell(value)) return { id: "empty", label: "Not set" };
  if (isLinkValue(value)) return { id: `link:${value.href}`, label: value.label };
  return { id: `${typeof value}:${value}`, label: String(value) };
}

function groupDataTableRows<Row extends object>(
  rows: readonly KeyedRow<Row>[],
  groupBy: NonNullable<DataTableProps<Row>["groupBy"]>,
  isGroupRow: DataTableProps<Row>["isGroupRow"],
  aggregates: DataTableProps<Row>["groupAggregates"],
): RowGroup<Row>[] {
  const groups = new Map<string, { group: GroupDetails<Row>; rows: KeyedRow<Row>[] }>();
  for (const entry of rows) {
    const { id, label } =
      typeof groupBy === "function" ? groupBy(entry.row) : columnGroup(entry.row, groupBy);
    let bucket = groups.get(id);
    if (!bucket) {
      bucket = { group: { id, label, detailRows: [] }, rows: [] };
      groups.set(id, bucket);
    }
    bucket.rows.push(entry);
    if (!isGroupRow?.(entry.row)) bucket.group.detailRows.push(entry.row);
  }
  for (const { group } of groups.values()) {
    group.totals =
      typeof aggregates === "function" ? aggregates(group.detailRows, group.id) : aggregates;
  }
  return Array.from(groups.values());
}

function sortByValue<T>(
  rows: readonly T[],
  value: (entry: T) => string | number | null,
  direction: DataTableSort["direction"],
  collator: Intl.Collator,
): readonly T[] {
  if (rows.length < 2) return rows;
  const factor = direction === "ascending" ? 1 : -1;
  return rows
    .map((entry, index) => ({
      entry,
      index,
      key: value(entry),
    }))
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
    .map((item) => item.entry);
}

function aggregateColumn(
  kind: DataTableAggregate,
  column: DataTableColumnSpec,
  rows: readonly object[],
): number | null {
  const present = rows
    .map((row) => rowCellValue(row, column.id))
    .filter((value) => !isEmptyCell(value));
  if (kind === "count") return present.length;
  const numbers = present.filter((value): value is number => typeof value === "number");
  if (numbers.length === 0) return null;
  switch (kind) {
    case "sum":
      return numbers.reduce((total, value) => total + value, 0);
    case "average":
      return numbers.reduce((total, value) => total + value, 0) / numbers.length;
    case "min":
      return numbers.reduce((lowest, value) => Math.min(lowest, value));
    case "max":
      return numbers.reduce((highest, value) => Math.max(highest, value));
  }
}

function FooterContent(props: {
  cell: DataTableFooterCell | undefined;
  column: DataTableColumnSpec;
  rows: readonly object[];
  locale: string;
}) {
  const { cell, column, rows, locale } = props;
  if (cell === undefined || cell === null) return null;
  if (typeof cell === "string") return <>{cell}</>;
  const isNumeric = Boolean(column.format && numericFormats.has(column.format));
  if (typeof cell === "number") {
    if (!Number.isFinite(cell)) return null;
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
 * headers/first column, one level of grouping, client or controlled sorting,
 * and optional row selection. Use `OperationalDataTable` when you need
 * filters, search, or saved views.
 */
export function DataTable<Row extends object>(props: DataTableProps<Row>) {
  const {
    columns,
    rows,
    cells,
    footer,
    rowClassName,
    isGroupRow,
    groupBy,
    groupAggregates,
    sortGroupsBySubtotal = false,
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
    onRowHover,
    selectionLabel,
    className,
  } = props;

  const compact = density === "compact";
  const captionId = useId();
  const descriptionId = useId();

  const [uncontrolledSort, setUncontrolledSort] = useState<DataTableSort | null>(
    props.defaultSort ?? null,
  );
  const sort = props.sort !== undefined ? props.sort : uncontrolledSort;
  const sortColumn = sort ? columns.find((column) => column.id === sort.columnId) : undefined;
  const keyedInputRows = useMemo(
    () => keyedRows(rows, columns, getRowId),
    [rows, columns, getRowId],
  );
  const selectable = Boolean(
    onRowSelect && (getRowId || keyedInputRows.some(({ id }) => id !== undefined)),
  );
  const footerRows = useMemo(
    () => (footer?.length && isGroupRow ? rows.filter((row) => !isGroupRow(row)) : rows),
    [footer, isGroupRow, rows],
  );
  const groups = useMemo<RowGroup<Row>[]>(
    () =>
      groupBy === undefined || columns.length === 0
        ? [{ rows: keyedInputRows }]
        : groupDataTableRows(keyedInputRows, groupBy, isGroupRow, groupAggregates),
    [keyedInputRows, groupBy, isGroupRow, groupAggregates, columns.length],
  );
  const sortSubtotals =
    sortGroupsBySubtotal &&
    sortColumn !== undefined &&
    groups.some(({ group }) => {
      const cell = group?.totals?.[sortColumn.id];
      return cell != null && (typeof cell === "object" || Number.isFinite(cell));
    });
  const sortedGroups = useMemo(() => {
    const collator = sortColumn
      ? new Intl.Collator(locale, { numeric: true, sensitivity: "base" })
      : undefined;
    const direction = sort?.direction ?? "ascending";
    const ordered =
      sortSubtotals && sortColumn && collator
        ? sortByValue(
            groups,
            ({ group }) => {
              if (!group?.totals || !Object.hasOwn(group.totals, sortColumn.id)) return null;
              const cell = group.totals[sortColumn.id];
              const total =
                cell && typeof cell === "object"
                  ? aggregateColumn(cell.aggregate, sortColumn, group.detailRows)
                  : cell;
              return typeof total === "number" && Number.isFinite(total) ? total : null;
            },
            direction,
            collator,
          )
        : groups;
    let rowOffset = 0;
    return ordered.map(({ group, rows }) => {
      const startIndex = rowOffset;
      rowOffset += rows.length;
      return {
        group,
        startIndex,
        rows:
          sortColumn && collator
            ? sortByValue(
                rows,
                ({ row }) => staticSortValue(rowCellValue(row, sortColumn.id), sortColumn),
                direction,
                collator,
              )
            : rows,
      };
    });
  }, [groups, sortColumn, sort?.direction, locale, sortSubtotals]);
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set());
  // A toolbar can store the handle in state. Refresh its targets without
  // republishing the handle whenever the parent supplies new rows.
  const currentGroups = useRef(groups);
  useLayoutEffect(() => {
    currentGroups.current = groups;
  }, [groups]);
  useImperativeHandle(
    props.groupActionsRef,
    () => {
      function setAllCollapsed(collapsed: boolean) {
        const targets = currentGroups.current;
        setCollapsedGroups((current) => {
          // Leave groups filtered out of the current rows alone.
          const next = new Set(current);
          for (const { group } of targets) {
            if (!group) continue;
            if (collapsed) next.add(group.id);
            else next.delete(group.id);
          }
          return next.size === current.size ? current : next;
        });
      }
      return {
        collapseAll: () => setAllCollapsed(true),
        expandAll: () => setAllCollapsed(false),
      };
    },
    [],
  );
  const hoverRow = useRowHighlight(onRowHover, keyedInputRows);
  const toggleGroup = (id: string) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const changeSort = useCallback(
    (columnId: string) => {
      const next = nextTableSort(sort, columnId);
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
  const childPad = compact
    ? "pe-[var(--space-3)] ps-[calc(var(--space-3)+var(--space-4))] py-[var(--space-1-5)]"
    : "pe-[var(--space-4)] ps-[calc(var(--space-4)+var(--space-4))] py-[var(--space-2-5)]";
  const stickyCell = (index: number) =>
    stickyFirstColumn && !selectable && index === 0
      ? "sticky left-0 z-[1] max-w-[var(--size-table-sticky-column-max)] whitespace-normal group-data-[scrolled=true]/table:shadow-[var(--shadow-table-sticky-edge)]"
      : undefined;

  const groupCellClass = cx(
    "border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] align-middle font-[var(--font-weight-semibold)]",
    cellPad,
  );
  const renderGroupHeading = (group: GroupDetails<Row>, collapsed: boolean) => (
    <tr>
      {selectable ? <td className={groupCellClass} /> : null}
      {columns.map((column, index) => {
        const cell =
          group.totals && Object.hasOwn(group.totals, column.id)
            ? group.totals[column.id]
            : undefined;
        const subtotal = (
          <FooterContent cell={cell} column={column} rows={group.detailRows} locale={locale} />
        );
        if (index === 0) {
          const DisclosureIcon = collapsed ? ChevronRight : ChevronDown;
          const count = group.detailRows.length;
          return (
            <th
              key={column.id}
              scope="rowgroup"
              className={cx(groupCellClass, stickyCell(index), "text-left")}
            >
              <button
                type="button"
                aria-expanded={!collapsed}
                onClick={() => toggleGroup(group.id)}
                className={cx(
                  "-mx-[var(--space-1)] inline-flex max-w-full items-start gap-[var(--space-1)] rounded-[var(--radius-ui-xs)] px-[var(--space-1)] text-left",
                  focusRing,
                )}
              >
                <DisclosureIcon aria-hidden="true" className="size-[1em] shrink-0 self-center" />
                <span className="[overflow-wrap:anywhere]">
                  {group.label}{" "}
                  <span className="text-[var(--color-text-muted)]">
                    ({count} {count === 1 ? "row" : "rows"})
                  </span>
                </span>
              </button>
              {cell != null ? (
                <div className={alignClass[columnAlign(column)]}>{subtotal}</div>
              ) : null}
            </th>
          );
        }
        return (
          <td
            key={column.id}
            className={cx(
              groupCellClass,
              alignClass[columnAlign(column)],
              "whitespace-nowrap [font-variant-numeric:tabular-nums]",
            )}
          >
            {subtotal}
          </td>
        );
      })}
    </tr>
  );

  const hasCaption = caption !== undefined && caption !== null && caption !== "";
  const hasDescription = description !== undefined && description !== null && description !== "";
  const isFormattedTable = columns.some((column) => Boolean(column.format));
  const sortLabel = sortColumn
    ? `Sorted${groupBy === undefined ? "" : sortSubtotals ? " groups and rows" : " within groups"} by ${sortColumn.label}, ${sort?.direction}`
    : "";
  const hasRichEmpty = Boolean(emptyState || emptyTitle || emptyDescription);
  const totalColSpan = Math.max(1, columns.length + (selectable ? 1 : 0));

  if (rows.length === 0 && (columns.length === 0 || (!hasRichEmpty && !hasCaption))) {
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
                        headerSrOnly={column.headerSrOnly}
                        align={align}
                        direction={active}
                        onClick={() => changeSort(column.id)}
                      />
                    ) : column.headerSrOnly ? (
                      <span className="sr-only">{column.label}</span>
                    ) : (
                      column.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          {rows.length === 0 ? (
            <tbody>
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
            </tbody>
          ) : (
            sortedGroups.map(({ group, rows: groupRows, startIndex }) => {
              const collapsed = group !== undefined && collapsedGroups.has(group.id);
              return (
                <tbody key={group ? `group:${group.id}` : "flat"}>
                  {group ? renderGroupHeading(group, collapsed) : null}
                  {!collapsed
                    ? groupRows.map(({ key, id, row }, rowIndex) => {
                        const last = rowIndex === groupRows.length - 1;
                        const selectRow =
                          id !== undefined && onRowSelect ? () => onRowSelect(id, row) : undefined;
                        const isSelected = Boolean(selectRow && selectedRowId === id);
                        const suppliedCells =
                          cells && id !== undefined && Object.hasOwn(cells, id)
                            ? cells[id]
                            : undefined;
                        const firstCell = rowCellValue(row, columns[0]?.id ?? "");
                        const selectionTargetLabel = isLinkValue(firstCell)
                          ? firstCell.label
                          : String(firstCell ?? startIndex + rowIndex + 1);
                        // A subtotal replacing a detail row must not inherit its focus or hover.
                        const subtotal = isGroupRow?.(row);
                        return (
                          <tr
                            key={subtotal ? `subtotal:${key}` : key}
                            {...(onRowHover && id !== undefined && !subtotal
                              ? hoverRow(id, row)
                              : undefined)}
                            data-selected={isSelected ? "true" : undefined}
                            className={cx(
                              "group/row",
                              selectRow && "cursor-pointer",
                              rowClassName?.(row),
                            )}
                            onClick={
                              selectRow &&
                              ((event) => {
                                const target = event.target;
                                if (
                                  event.defaultPrevented ||
                                  !(target instanceof Element) ||
                                  target.closest("tr") !== event.currentTarget
                                )
                                  return;
                                const control = target.closest(interactiveRowTarget);
                                if (control && event.currentTarget.contains(control)) return;
                                selectRow();
                              })
                            }
                          >
                            {selectable ? (
                              <td
                                className={cx(
                                  "bg-[var(--color-bg-surface)] align-middle group-data-[selected=true]/row:bg-[var(--color-bg-selected)]",
                                  !last && "border-b border-[var(--color-border-subtle)]",
                                  cellPad,
                                )}
                              >
                                {selectRow ? (
                                  <button
                                    type="button"
                                    data-record-selection="true"
                                    aria-pressed={isSelected}
                                    aria-label={`${selectionLabel ?? "Select record"}: ${selectionTargetLabel}`}
                                    className={cx(
                                      "rounded-[var(--radius-control)] text-[var(--color-action-primary-ink)]",
                                      focusRing,
                                    )}
                                    onClick={selectRow}
                                    onKeyDown={(event) => {
                                      const offset =
                                        event.key === "ArrowDown"
                                          ? 1
                                          : event.key === "ArrowUp"
                                            ? -1
                                            : 0;
                                      if (!offset && event.key !== "Home" && event.key !== "End")
                                        return;
                                      event.preventDefault();
                                      const buttons = Array.from(
                                        event.currentTarget
                                          .closest("table")
                                          ?.querySelectorAll<HTMLButtonElement>(
                                            ":scope > tbody > tr > td > button[data-record-selection]",
                                          ) ?? [],
                                      );
                                      const current = buttons.indexOf(event.currentTarget);
                                      const next =
                                        event.key === "Home"
                                          ? 0
                                          : event.key === "End"
                                            ? buttons.length - 1
                                            : Math.max(
                                                0,
                                                Math.min(buttons.length - 1, current + offset),
                                              );
                                      buttons[next]?.focus();
                                    }}
                                  >
                                    {isSelected ? "Selected" : "Select"}
                                  </button>
                                ) : null}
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
                                    group && index === 0 ? childPad : cellPad,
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
                                    suppliedCells={suppliedCells}
                                    value={rowCellValue(row, column.id)}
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
                    : null}
                </tbody>
              );
            })
          )}
          {footer && footer.length > 0 && rows.length > 0 ? (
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
                          rows={footerRows}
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
  headerSrOnly?: boolean;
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
        direction || props.headerSrOnly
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
        "group/sort -mx-[var(--space-1)] inline-flex max-w-full items-center align-top leading-[inherit] gap-[var(--space-1)] rounded-[var(--radius-ui-xs)] px-[var(--space-1)] font-[inherit] hover:text-[var(--color-text-primary)]",
        direction && "text-[var(--color-text-primary)]",
        align === "right" && "flex-row-reverse",
        focusRing,
      )}
    >
      <span className={props.headerSrOnly ? "sr-only" : undefined}>{label}</span>
      {icon}
    </button>
  );
}

// The last input to enter wins. Leaving restores a still-focused or hovered
// row without moving focus or changing selection.
function useRowHighlight<Row extends object>(
  notify: DataTableProps<Row>["onRowHover"],
  rows: readonly KeyedRow<Row>[],
) {
  type Entry = { id: string; element: HTMLTableRowElement };
  const pointer = useRef<Entry | null>(null);
  const focus = useRef<Entry | null>(null);
  const active = useRef<string | null>(null);
  const latestNotify = useRef(notify);
  function report(entry: Entry | null, row?: Row) {
    const id = entry?.id ?? null;
    if (active.current === id) return;
    active.current = id;
    // When restoring focus after a refresh, use the current version of the row.
    const current = row ?? (id === null ? undefined : rows.find((item) => item.id === id)?.row);
    notify?.(current ? id : null, current ?? null);
  }

  // Removing a row (including collapsing a group) doesn't fire leave or blur.
  useLayoutEffect(() => {
    latestNotify.current = notify;
    if (pointer.current && !pointer.current.element.isConnected) pointer.current = null;
    if (focus.current && !focus.current.element.contains(document.activeElement))
      focus.current = null;
    if (active.current !== pointer.current?.id && active.current !== focus.current?.id) {
      report(pointer.current ?? focus.current);
    }
  });

  useLayoutEffect(() => {
    return () => {
      if (active.current !== null) latestNotify.current?.(null, null);
    };
  }, []);

  return (id: string, row: Row): React.HTMLAttributes<HTMLTableRowElement> => ({
    onPointerEnter(event) {
      if (event.pointerType === "touch") return;
      pointer.current = { id, element: event.currentTarget };
      report(pointer.current, row);
    },
    onPointerLeave(event) {
      if (pointer.current?.id !== id) return;
      pointer.current = null;
      report(focus.current);
    },
    onFocus(event) {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
        return;
      focus.current = { id, element: event.currentTarget };
      report(focus.current, row);
    },
    onBlur(event) {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
        return;
      if (focus.current?.id !== id) return;
      focus.current = null;
      report(pointer.current);
    },
  });
}

/** Renders a validated `data_table` spec. */
export function DataTableComposition(props: {
  spec: CompositionSpec<"data_table", DataTableSpec>;
  /** Returns the stable, unique identity for each selectable row. */
  getRowId?: (row: DataTableRow) => string;
  selectedRowId?: string;
  onRowSelect?: (rowId: string, row: DataTableRow) => void;
  onRowHover?: DataTableProps["onRowHover"];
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
      onRowHover={props.onRowHover}
      selectionLabel={props.selectionLabel}
    />
  );
}

export function nextTableSort(
  current: DataTableSort | null,
  columnId: string,
): DataTableSort | null {
  if (current?.columnId !== columnId) return { columnId, direction: "ascending" };
  if (current.direction === "ascending") return { columnId, direction: "descending" };
  return null;
}

function keyedRows<Row extends object>(
  rows: readonly Row[],
  columns: readonly DataTableColumnSpec[],
  getRowId?: (row: Row) => string,
): KeyedRow<Row>[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const id = getRowId ? getRowId(row) : defaultRowId(row);
    const baseKey = id ?? rowContentKey(row, columns);
    const count = seen.get(baseKey) ?? 0;
    seen.set(baseKey, count + 1);
    return { key: JSON.stringify([baseKey, count]), id, row };
  });
}

function rowContentKey(row: object, columns: readonly DataTableColumnSpec[]) {
  return JSON.stringify(columns.map((column) => [column.id, rowCellValue(row, column.id) ?? ""]));
}
