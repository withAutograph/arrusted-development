import type { ReactNode } from "react";

import type { KpiStripSpec } from "../Charts";
import type { DataTableSpec } from "../DataTable";
import { PageSections, type PageSection } from "../PageSections";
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
  /** Content blocks placed directly through the shared `PageSections` layout. */
  sections?: PageSection[];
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

export function dashboardSectionsFromSpec(
  spec: Pick<DashboardWorkspaceSpec, "kpis" | "charts" | "table" | "sections">,
): PageSection[] {
  const { kpis, charts = [], table, sections = [] } = spec;
  const reservedIds = new Set<string>([
    ...charts.map((item) => item.id),
    ...sections.map((section) => section.id),
  ]);
  const resolved: PageSection[] = [];

  if (kpis?.items.length) {
    resolved.push({
      id: allocateSectionId("kpis", reservedIds),
      span: "full",
      type: "kpi_strip",
      config: kpis,
    });
  }

  charts.forEach((item, index) => {
    const trailingOdd = index === charts.length - 1 && charts.length % 2 === 1;
    resolved.push({
      id: item.id,
      span: trailingOdd ? "full" : "half",
      type: "chart",
      ...(item.title ? { title: item.title } : {}),
      ...(item.description ? { description: item.description } : {}),
      config: item.chart,
    });
  });

  if (table) {
    resolved.push({
      id: allocateSectionId("table", reservedIds),
      span: "full",
      type: "data_table",
      config: table,
    });
  }

  resolved.push(...sections);
  return resolved;
}

function allocateSectionId(base: string, used: Set<string>): string {
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

export function DashboardWorkspace(props: DashboardWorkspaceProps) {
  const {
    kpis,
    charts,
    table,
    sections,
    emptyState,
    onChartControlChange,
    onChartSegmentClick,
    onChartSegmentAction,
    ...workspace
  } = props;
  const resolvedSections = dashboardSectionsFromSpec({ kpis, charts, table, sections });
  const isEmpty = resolvedSections.length === 0;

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
      <PageSections
        sections={resolvedSections}
        onChartControlChange={onChartControlChange}
        onChartSegmentClick={onChartSegmentClick}
        onChartSegmentAction={onChartSegmentAction}
      />
    </AppWorkspace>
  );
}

export function DashboardWorkspaceComposition(props: {
  spec: CompositionSpec<"dashboard_workspace", DashboardWorkspaceSpec>;
}) {
  return <DashboardWorkspace {...props.spec.config} />;
}
