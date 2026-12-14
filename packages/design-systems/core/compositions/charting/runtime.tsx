import { Component, lazy, Suspense, type ErrorInfo, type ReactNode } from "react";
import type { AgChartOptions } from "ag-charts-community";
import type { AgCharts as AgChartsComponent } from "ag-charts-react";

let communityPromise: Promise<void> | undefined;
let advancedChartsBootstrapped = false;

export function isAdvancedChartsBootstrapped(): boolean {
  return advancedChartsBootstrapped;
}

export function markAdvancedChartsBootstrapped(): void {
  advancedChartsBootstrapped = true;
}

async function ensureCommunity() {
  if (advancedChartsBootstrapped) return;
  communityPromise ??= import("ag-charts-community").then((community) => {
    community.ModuleRegistry.registerModules([community.AllCommunityModule]);
  });
  return communityPromise;
}

type LazyAgChartsType = typeof AgChartsComponent;

const LazyAgCharts = lazy(async () => {
  await ensureCommunity();
  const charts = await import("ag-charts-react");
  return { default: charts.AgCharts as LazyAgChartsType };
}) as unknown as LazyAgChartsType;

export function AgChartsHost(props: {
  options: AgChartOptions;
  label: string;
  height: number;
  requiresEnterprise?: boolean;
}) {
  if (props.requiresEnterprise && !advancedChartsBootstrapped) {
    return (
      <div
        role="alert"
        className="flex items-center justify-center rounded-[var(--radius-panel)] bg-[var(--color-bg-muted)] p-[var(--space-4)] text-[length:var(--text-caption)] text-[var(--color-text-secondary)]"
        style={{ height: props.height }}
      >
        Chart unavailable: {props.label} requires AG Charts Enterprise. Call bootstrapAdvancedCharts
        from &quot;arrusted/canvas/charts-advanced&quot; to enable it.
      </div>
    );
  }
  return (
    <ChartErrorBoundary>
      <div aria-hidden="true" style={{ height: props.height, minWidth: 0, width: "100%" }}>
        <Suspense fallback={<ChartLoading label={props.label} height={props.height} />}>
          <LazyAgCharts options={props.options} style={{ height: "100%", width: "100%" }} />
        </Suspense>
      </div>
    </ChartErrorBoundary>
  );
}

function ChartLoading(props: { label: string; height: number }) {
  return (
    <div
      className="flex items-center justify-center rounded-[var(--radius-panel)] bg-[var(--color-bg-skeleton)] text-[length:var(--text-caption)] text-[var(--color-text-muted)]"
      style={{ height: props.height }}
    >
      Loading {props.label}…
    </div>
  );
}

class ChartErrorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[charts] Failed to render chart", error, info.componentStack);
  }

  override render() {
    if (this.state.error) {
      return (
        <div
          role="alert"
          className="rounded-[var(--radius-panel)] bg-[var(--color-bg-muted)] p-[var(--space-4)] text-[length:var(--text-caption)] text-[var(--color-text-secondary)]"
        >
          Chart unavailable: {this.state.error.message}
        </div>
      );
    }
    return this.props.children;
  }
}

export type { AgCartesianChartOptions, AgChartOptions } from "ag-charts-community";
