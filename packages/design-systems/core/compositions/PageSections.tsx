import type { ReactNode } from "react";

import { cx } from "../components/utils";
import { ActivityFeedComposition } from "./ActivityFeed";
import { validateActivityFeedSpec } from "./ActivityFeed.validation";
import { ChartComposition, KpiStripComposition } from "./Charts";
import { validateChartSpec, validateKpiStripSpec } from "./Charts.validation";
import {
  BannerComposition,
  DescriptionListComposition,
  EmptyStateComposition,
} from "./ContentBlocks";
import {
  validateBannerSpec,
  validateDescriptionListSpec,
  validateEmptyStateSpec,
} from "./ContentBlocks.validation";
import { DataTableComposition } from "./DataTable";
import { validateDataTableSpec } from "./DataTable.validation";
import { RecordDetailComposition } from "./RecordDetailPanel";
import { validateRecordDetailSpec } from "./RecordDetailPanel.validation";
import type { ChartConfig, ChartSegmentClick } from "./charting/types";
import {
  CompositionRegistry,
  optionalString,
  requireArray,
  requireEnum,
  requireObject,
  type CompositionRenderer,
  type CompositionSpec,
  type CompositionTrust,
} from "./spec";
import { requireUniqueId } from "./validation-helpers";

function renderBlockValidated<TType extends string, TConfig>(
  Component: (props: { spec: CompositionSpec<TType, TConfig> }) => ReactNode,
): CompositionRenderer<TConfig> {
  return ({ spec }) => <Component spec={spec as CompositionSpec<TType, TConfig>} />;
}

// Default registry for the 8 block types allowed inside PageSections. Kept
// separate from `compositionRegistry` so PageSections does not pull in
// document/TipTap dependencies.
const defaultPageSectionRegistry = new CompositionRegistry();
defaultPageSectionRegistry.register({
  type: "banner",
  description: "Status or announcement banner.",
  validate: validateBannerSpec,
  render: renderBlockValidated(BannerComposition),
});
defaultPageSectionRegistry.register({
  type: "kpi_strip",
  description: "KPI strip.",
  validate: validateKpiStripSpec,
  render: renderBlockValidated(KpiStripComposition),
});
defaultPageSectionRegistry.register({
  type: "chart",
  description: "Chart block.",
  validate: validateChartSpec,
  render: renderBlockValidated(ChartComposition),
});
defaultPageSectionRegistry.register({
  type: "data_table",
  description: "Data table block.",
  validate: validateDataTableSpec,
  render: renderBlockValidated(DataTableComposition),
});
defaultPageSectionRegistry.register({
  type: "record_detail",
  description: "Record detail block.",
  validate: validateRecordDetailSpec,
  render: renderBlockValidated(RecordDetailComposition),
});
defaultPageSectionRegistry.register({
  type: "activity_feed",
  description: "Activity feed block.",
  validate: validateActivityFeedSpec,
  render: renderBlockValidated(ActivityFeedComposition),
});
defaultPageSectionRegistry.register({
  type: "description_list",
  description: "Description list block.",
  validate: validateDescriptionListSpec,
  render: renderBlockValidated(DescriptionListComposition),
});
defaultPageSectionRegistry.register({
  type: "empty_state",
  description: "Empty state block.",
  validate: validateEmptyStateSpec,
  render: renderBlockValidated(EmptyStateComposition),
});

export type PageSectionSpan = "full" | "half" | "third";

/**
 * Block types a page may place. Workspaces own the page chrome, so they never
 * nest inside a page. Filters and forms need host callbacks, so they stay out.
 */
export const PAGE_SECTION_BLOCK_TYPES = [
  "banner",
  "kpi_strip",
  "chart",
  "data_table",
  "record_detail",
  "activity_feed",
  "description_list",
  "empty_state",
] as const;

export type PageSectionBlockType = (typeof PAGE_SECTION_BLOCK_TYPES)[number];

/** One placed block. The input shape and the validated shape are the same. */
export type PageSection = {
  id: string;
  span: PageSectionSpan;
  type: PageSectionBlockType;
  title?: string;
  description?: string;
  config: unknown;
};

export type PageSectionsSpec = { sections: PageSection[] };

export function validatePageSectionList(
  value: unknown,
  pathPrefix = "page_sections.sections",
  validateBlock: CompositionRegistry["validate"] = (spec) =>
    defaultPageSectionRegistry.validate(spec),
  options?: { requireNonEmpty?: boolean },
): PageSection[] {
  const ids = new Set<string>();
  const sections = requireArray(value, pathPrefix, (item, index) => {
    const name = `${pathPrefix}[${index}]`;
    const section = requireObject(item, name);
    const id = requireUniqueId(section.id, ids, pathPrefix, `${name}.id`);
    const type = requireEnum(section.type, PAGE_SECTION_BLOCK_TYPES, `${name}.type`);
    const block = validateBlock({
      type,
      title: optionalString(section.title, `${name}.title`),
      description: optionalString(section.description, `${name}.description`),
      config: section.config,
    });
    return {
      id,
      span: requireEnum(section.span ?? "full", ["full", "half", "third"] as const, `${name}.span`),
      type,
      ...(block.title ? { title: block.title } : {}),
      ...(block.description ? { description: block.description } : {}),
      config: block.config,
    };
  });
  if (options?.requireNonEmpty && sections.length === 0) {
    throw new Error(`${pathPrefix} must not be empty`);
  }
  return sections;
}

export function validatePageSectionsSpec(value: unknown): PageSectionsSpec {
  const object = requireObject(value, "page_sections.config");
  return {
    sections: validatePageSectionList(object.sections, "page_sections.sections", undefined, {
      requireNonEmpty: true,
    }),
  };
}

/**
 * Checks the page shape and every block against its own validator, so a bad
 * block fails before anything renders.
 */
export function createPageSectionsValidator(registry: Pick<CompositionRegistry, "validate">) {
  return function validateRegistryPageSectionsSpec(value: unknown): PageSectionsSpec {
    const object = requireObject(value, "page_sections.config");
    return {
      sections: validatePageSectionList(
        object.sections,
        "page_sections.sections",
        (spec) => registry.validate(spec),
        { requireNonEmpty: true },
      ),
    };
  };
}

const spanClass: Record<PageSectionSpan, string> = {
  full: "lg:col-span-6",
  half: "lg:col-span-3",
  third: "md:col-span-3 lg:col-span-2",
};

export type PageSectionsProps = {
  title?: string;
  description?: string;
  sections: readonly PageSection[];
  registry?: Pick<CompositionRegistry, "render">;
  trust?: CompositionTrust;
  onChartControlChange?: (chartId: string, controlId: string, value: string) => void;
  onChartSegmentClick?: (chartId: string, segment: ChartSegmentClick) => void;
  onChartSegmentAction?: (chartId: string, actionId: string, segment: ChartSegmentClick) => void;
  renderBlock?: (section: PageSection) => ReactNode;
  className?: string;
};

export function PageSections(props: PageSectionsProps) {
  const {
    title,
    description,
    sections,
    registry,
    trust,
    onChartControlChange,
    onChartSegmentClick,
    onChartSegmentAction,
    renderBlock,
    className,
  } = props;
  const activeRegistry = registry ?? defaultPageSectionRegistry;
  const hasChartCallbacks = Boolean(
    onChartControlChange || onChartSegmentClick || onChartSegmentAction,
  );

  return (
    <div data-page-sections className={cx("grid min-w-0 gap-[var(--space-4)]", className)}>
      {title || description ? (
        <header className="grid gap-[var(--space-1)]">
          {title ? (
            <h2 className="m-0 text-[length:var(--text-section-title)] font-[var(--font-weight-semibold)] leading-[var(--leading-title)] text-[var(--color-text-primary)]">
              {title}
            </h2>
          ) : null}
          {description ? (
            <p className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">
              {description}
            </p>
          ) : null}
        </header>
      ) : null}
      <div className="grid min-w-0 grid-cols-1 gap-[var(--space-4)] md:grid-cols-6">
        {sections.map((section) => (
          <div
            key={section.id}
            data-section-id={section.id}
            data-span={section.span}
            className={cx("grid min-w-0 md:col-span-6", spanClass[section.span])}
          >
            {renderBlock ? (
              renderBlock(section)
            ) : section.type === "chart" && hasChartCallbacks ? (
              <ChartComposition
                spec={{
                  type: "chart",
                  title: section.title,
                  description: section.description,
                  config: section.config as ChartConfig,
                }}
                onControlChange={(controlId, value) =>
                  onChartControlChange?.(section.id, controlId, value)
                }
                onSegmentClick={(segment) => onChartSegmentClick?.(section.id, segment)}
                onSegmentAction={(actionId, segment) =>
                  onChartSegmentAction?.(section.id, actionId, segment)
                }
              />
            ) : (
              activeRegistry.render(
                {
                  type: section.type,
                  title: section.title,
                  description: section.description,
                  config: section.config,
                },
                trust,
              )
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function PageSectionsComposition(props: {
  spec: CompositionSpec<"page_sections", PageSectionsSpec>;
  registry?: Pick<CompositionRegistry, "render">;
  trust?: CompositionTrust;
}) {
  const { spec, registry, trust } = props;
  return (
    <PageSections
      title={spec.title}
      description={spec.description}
      sections={spec.config.sections}
      registry={registry}
      trust={trust}
    />
  );
}
