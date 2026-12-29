// Read-only AG Grid with nested row groups and aggregates.
//
// The serializable spec (`GroupedGridSpec`) holds the columns, rows and the
// ordered `groupBy` ids. Trusted props (height, empty copy, extra actions)
// stay outside the spec. Apps call `bootstrapAdvancedGrid()` from
// `@arrusted/ui/grid-advanced` once before this renders: row grouping is an
// AG Grid Enterprise feature.

import { useCallback, useId, useMemo, useRef, type ReactNode } from "react";
import { AgGridReact } from "ag-grid-react";
import type {
  ColDef,
  GridApi,
  GridReadyEvent,
  ICellRendererParams,
  RowClassParams,
} from "ag-grid-community";

import { Button, EmptyState } from "@autograph/components";
import type { CompositionSpec } from "@autograph/compositions";
import { ChevronDown, ChevronRight, TableCells } from "@autograph/icons";

import { isAdvancedGridBootstrapped } from "../grid-state";
import { AgGridReadTheme } from "../theme";
import {
  buildGroupedGridAutoGroupColumnDef,
  buildGroupedGridColumnDefs,
  countTopLevelGroups,
  columnFractionDigits,
  GROUPED_GRID_EMPTY_VALUE,
} from "./grouped-grid-columns";
import {
  checkPivotColumn,
  type GroupedGridRow,
  type GroupedGridSpec,
} from "./grouped-grid.validation";

import "../header-chrome.css";
import "./grouped-grid.css";

const GroupedGridTheme = AgGridReadTheme.withParams({
  rowGroupIndentSize: 20,
});

const DEFAULT_COL_DEF: ColDef<GroupedGridRow> = {
  editable: false,
  sortable: true,
  resizable: true,
  filter: false,
  suppressHeaderMenuButton: true,
  suppressMovable: true,
};

export type GroupedGridProps = GroupedGridSpec & {
  /** Fixed grid height in pixels. Without it the grid grows with its rows. */
  height?: number;
  /** Trusted controls placed next to Expand all and Collapse all. */
  actions?: ReactNode;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  className?: string;
};

export function GroupedGrid(props: GroupedGridProps) {
  if (!isAdvancedGridBootstrapped()) {
    throw new Error(
      "GroupedGrid requires bootstrapAdvancedGrid() from 'arrusted/ui/grid-advanced' before rendering.",
    );
  }
  const {
    columns,
    rows,
    groupBy,
    pivotBy,
    groupColumnLabel,
    defaultExpanded = 1,
    showGrandTotal = false,
    label,
    height,
    actions,
    emptyTitle = "No rows to group",
    emptyDescription,
    className,
  } = props;
  const gridId = useId();
  const apiRef = useRef<GridApi<GroupedGridRow> | null>(null);

  const columnDefs = useMemo(() => {
    if (pivotBy !== undefined) checkPivotColumn(columns, groupBy, pivotBy, rows);
    return buildGroupedGridColumnDefs({ columns, rows, groupBy, pivotBy });
  }, [columns, rows, groupBy, pivotBy]);
  // AG Grid caches result formatters. Rebuild all measures together when a
  // scale or unit changes so a refreshed column doesn't jump to the end.
  const pivotKey = useMemo(() => {
    if (pivotBy === undefined) return undefined;
    const measures = columns.filter((column) => column.aggregate);
    return JSON.stringify([
      pivotBy,
      measures.map((column) => [
        column.id,
        column.format,
        column.currency,
        columnFractionDigits(column, rows),
      ]),
    ]);
  }, [pivotBy, columns, rows]);
  const autoGroupColumnDef = useMemo<ColDef<GroupedGridRow>>(() => {
    const base = buildGroupedGridAutoGroupColumnDef({ columns, groupBy, groupColumnLabel });
    return {
      ...base,
      cellRendererParams: { ...base.cellRendererParams, innerRenderer: GroupCellLabel },
    };
  }, [columns, groupBy, groupColumnLabel]);

  const groupLabels = groupBy.map((id) => columns.find((column) => column.id === id)?.label ?? id);
  const pivotLabel = columns.find((column) => column.id === pivotBy)?.label;
  const accessibleName =
    label ??
    `Rows grouped by ${groupLabels.join(", then ")}${pivotLabel ? ", pivoted by " + pivotLabel : ""}`;

  const onGridReady = useCallback((event: GridReadyEvent<GroupedGridRow>) => {
    apiRef.current = event.api;
  }, []);
  const expandAll = useCallback(() => apiRef.current?.expandAll(), []);
  const collapseAll = useCallback(() => apiRef.current?.collapseAll(), []);

  if (rows.length === 0) {
    return (
      <section aria-label={accessibleName} data-grid="grouped" data-empty className={className}>
        <EmptyState
          title={emptyTitle}
          description={
            emptyDescription ?? `Rows appear here grouped by ${groupLabels.join(", then ")}.`
          }
          icon={TableCells}
          headingLevel={3}
          role="status"
        />
      </section>
    );
  }

  const groupCount = countTopLevelGroups({ rows, groupBy });

  return (
    <section
      aria-label={accessibleName}
      data-grid="grouped"
      className={["flex min-w-0 flex-col gap-[var(--space-3)]", className]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="flex flex-wrap items-center justify-between gap-[var(--space-2)]">
        <p className="m-0 text-[length:var(--text-control-sm)] text-[var(--color-text-secondary)] tabular-nums">
          {formatCount(rows.length, "row")} in {formatCount(groupCount, "group")}
          {pivotLabel && ` · Pivoted by ${pivotLabel}`}
        </p>
        <div className="flex flex-wrap items-center gap-[var(--space-2)]">
          {actions}
          {(pivotBy === undefined || groupBy.length > 1) && (
            <>
              <Button
                size="sm"
                leading={<ChevronDown aria-hidden="true" />}
                onClick={expandAll}
                aria-controls={gridId}
              >
                Expand all
              </Button>
              <Button
                size="sm"
                leading={<ChevronRight aria-hidden="true" />}
                onClick={collapseAll}
                aria-controls={gridId}
              >
                Collapse all
              </Button>
            </>
          )}
        </div>
      </div>
      <div id={gridId} className="min-w-0" style={height ? { height } : undefined}>
        <AgGridReact<GroupedGridRow>
          key={pivotKey}
          pivotMode={pivotBy !== undefined}
          theme={GroupedGridTheme}
          rowData={rows}
          columnDefs={columnDefs}
          defaultColDef={DEFAULT_COL_DEF}
          autoGroupColumnDef={autoGroupColumnDef}
          groupDisplayType="singleColumn"
          groupDefaultExpanded={defaultExpanded}
          grandTotalRow={showGrandTotal ? "bottom" : undefined}
          suppressAggFuncInHeader
          rowGroupPanelShow="never"
          domLayout={height ? "normal" : "autoHeight"}
          getRowClass={groupedGridRowClass}
          cellSelection={false}
          animateRows={false}
          ensureDomOrder
          onGridReady={onGridReady}
        />
      </div>
    </section>
  );
}

export function groupedGridRowClass(params: Pick<RowClassParams<GroupedGridRow>, "node">): string {
  const { node } = params;
  if (node.footer && node.level === -1) return "grouped-grid-total";
  if (node.group) return `grouped-grid-group grouped-grid-level-${node.level}`;
  return "grouped-grid-leaf";
}

function GroupCellLabel(params: ICellRendererParams<GroupedGridRow>) {
  const { node } = params;
  if (node.footer && node.level === -1) {
    return <span className="grouped-grid-group-label">Total</span>;
  }
  if (!node.group) return null;
  const formatted = params.valueFormatted ?? (params.value == null ? "" : String(params.value));
  const blank = formatted === "" || formatted === GROUPED_GRID_EMPTY_VALUE;
  const count = node.allChildrenCount ?? 0;
  return (
    <span className="grouped-grid-group-cell">
      <span className="grouped-grid-group-label" data-blank={blank || undefined}>
        {blank ? GROUPED_GRID_EMPTY_VALUE : formatted}
      </span>
      <span className="grouped-grid-count" aria-hidden="true">
        {count}
      </span>
      <span className="grouped-grid-visually-hidden">, {formatCount(count, "row")}</span>
    </span>
  );
}

function formatCount(count: number, noun: string): string {
  return `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
}

/** Registry renderer shape: the registry validates `spec.config` first. */
export function GroupedGridComposition(props: {
  spec: CompositionSpec<"grouped_grid", GroupedGridSpec>;
}) {
  const { config, title } = props.spec;
  return <GroupedGrid {...config} label={config.label ?? title} />;
}
