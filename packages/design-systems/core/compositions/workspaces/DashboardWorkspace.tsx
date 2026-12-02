import type { ReactNode } from "react";

import { cx } from "../../components/utils";
import { ChartComposition, KpiStripComposition, type KpiStripSpec } from "../Charts";
import { DataTableComposition, type DataTableSpec } from "../DataTable";
import type { ChartConfig, ChartSegmentClick } from "../charting/types";
import type { CompositionSpec } from "../spec";
import { AppWorkspace, type AppWorkspaceNavigationItem } from "./AppWorkspace";
import type { WorkspaceEmptyStateSpec } from "./ListWorkspace";

export type DashboardChartSpec = {
  id: string;
  title?: string;
  description?: string;
  chart: ChartConfig;
};

export type DashboardWorkspaceSpec = {
  title: string;
  description?: string;
  kpis?: KpiStripSpec;
  charts?: DashboardChartSpec[];
  table?: DataTableSpec;
  emptyState?: WorkspaceEmptyStateSpec;
};

export type DashboardWorkspaceProps = DashboardWorkspaceSpec & {
  actions?: ReactNode;
  navigation?: readonly AppWorkspaceNavigationItem[];
  navigationLabel?: string;
  onChartControlChange?: (chartId: string, controlId: string, value: string) => void;
  onChartSegmentClick?: (chartId: string, segment: ChartSegmentClick) => void;
  onChartSegmentAction?: (chartId: string, actionId: string, segment: ChartSegmentClick) => void;
  className?: string;
};

export function DashboardWorkspace(props: DashboardWorkspaceProps) {
  const {
    kpis,
    charts = [],
    table,
    emptyState,
    onChartControlChange,
    onChartSegmentClick,
    onChartSegmentAction,
    ...workspace
  } = props;
  const isEmpty = !kpis?.items.length && charts.length === 0 && !table;

  return (
    <AppWorkspace
      {...workspace}
      resourceState={
        isEmpty
          ? {
              status: "empty",
              title: emptyState?.title ?? "No dashboard data",
              description:
                emptyState?.description ?? "Metrics and charts will appear when data is available.",
            }
          : { status: "ready" }
      }
    >
      <div className="grid min-w-0 gap-[var(--space-6)]">
        {kpis?.items.length ? (
          <KpiStripComposition spec={{ type: "kpi_strip", config: kpis }} />
        ) : null}
        {charts.length ? (
          <div className="grid min-w-0 gap-[var(--space-4)] xl:grid-cols-2">
            {charts.map((item, index) => (
              <div
                key={item.id}
                className={cx(
                  "min-w-0",
                  // A lone or trailing odd chart spans the row instead of leaving a gap.
                  index === charts.length - 1 && charts.length % 2 === 1 && "xl:col-span-2",
                )}
              >
                <ChartComposition
                  spec={{
                    type: "chart",
                    title: item.title,
                    description: item.description,
                    config: item.chart,
                  }}
                  onControlChange={(controlId, value) =>
                    onChartControlChange?.(item.id, controlId, value)
                  }
                  onSegmentClick={(segment) => onChartSegmentClick?.(item.id, segment)}
                  onSegmentAction={(actionId, segment) =>
                    onChartSegmentAction?.(item.id, actionId, segment)
                  }
                />
              </div>
            ))}
          </div>
        ) : null}
        {table ? <DataTableComposition spec={{ type: "data_table", config: table }} /> : null}
      </div>
    </AppWorkspace>
  );
}

export function DashboardWorkspaceComposition(props: {
  spec: CompositionSpec<"dashboard_workspace", DashboardWorkspaceSpec>;
}) {
  return <DashboardWorkspace {...props.spec.config} />;
}
