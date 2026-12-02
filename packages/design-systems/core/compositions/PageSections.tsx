import type { ReactNode } from "react";

import { cx } from "../components/utils";
import { ActivityFeedComposition, type ActivityFeedSpec } from "./ActivityFeed";
import { validateActivityFeedSpec } from "./ActivityFeed.validation";
import { ChartComposition, KpiStripComposition, type KpiStripSpec } from "./Charts";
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
  type BannerSpec,
  type DescriptionListSpec,
  type EmptyStateSpec,
} from "./ContentBlocks.validation";
import { DataTableComposition, type DataTableSpec } from "./DataTable";
import { validateDataTableSpec } from "./DataTable.validation";
import { RecordDetailComposition, type RecordDetailSpec } from "./RecordDetailPanel";
import { validateRecordDetailSpec } from "./RecordDetailPanel.validation";
import type { ChartConfig, ChartSegmentClick } from "./charting/types";
import type { CompositionRegistry, CompositionSpec, CompositionTrust } from "./spec";
import { optionalString, requireArray, requireEnum, requireObject } from "./spec";
import { requireUniqueId } from "./validation-helpers";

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

const DEFAULT_BLOCK_VALIDATORS: Record<
  PageSectionBlockType,
  (config: unknown, spec: CompositionSpec) => unknown
> = {
  banner: validateBannerSpec,
  kpi_strip: validateKpiStripSpec,
  chart: validateChartSpec,
  data_table: validateDataTableSpec,
  record_detail: validateRecordDetailSpec,
  activity_feed: validateActivityFeedSpec,
  description_list: validateDescriptionListSpec,
  empty_state: validateEmptyStateSpec,
};

function defaultValidateBlock(spec: CompositionSpec): CompositionSpec {
  const validator = DEFAULT_BLOCK_VALIDATORS[spec.type as PageSectionBlockType];
  if (!validator) throw new Error(`unknown composition: ${spec.type}`);
  return { ...spec, config: validator(spec.config, spec) };
}

export function validatePageSectionList(
  value: unknown,
  pathPrefix = "page_sections.sections",
  validateBlock: CompositionRegistry["validate"] = defaultValidateBlock,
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
    onChartControlChange,
    onChartSegmentClick,
    onChartSegmentAction,
    renderBlock,
    className,
  } = props;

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
            {renderBlock
              ? renderBlock(section)
              : renderDefaultSectionBlock(section, {
                  onChartControlChange,
                  onChartSegmentClick,
                  onChartSegmentAction,
                })}
          </div>
        ))}
      </div>
    </div>
  );
}

function renderDefaultSectionBlock(
  section: PageSection,
  callbacks: {
    onChartControlChange?: (chartId: string, controlId: string, value: string) => void;
    onChartSegmentClick?: (chartId: string, segment: ChartSegmentClick) => void;
    onChartSegmentAction?: (chartId: string, actionId: string, segment: ChartSegmentClick) => void;
  },
): ReactNode {
  const base = { title: section.title, description: section.description };
  switch (section.type) {
    case "banner":
      return (
        <BannerComposition
          spec={{ ...base, type: "banner", config: section.config as BannerSpec }}
        />
      );
    case "kpi_strip":
      return (
        <KpiStripComposition
          spec={{ ...base, type: "kpi_strip", config: section.config as KpiStripSpec }}
        />
      );
    case "chart":
      return (
        <ChartComposition
          spec={{ ...base, type: "chart", config: section.config as ChartConfig }}
          onControlChange={(controlId, value) =>
            callbacks.onChartControlChange?.(section.id, controlId, value)
          }
          onSegmentClick={(segment) => callbacks.onChartSegmentClick?.(section.id, segment)}
          onSegmentAction={(actionId, segment) =>
            callbacks.onChartSegmentAction?.(section.id, actionId, segment)
          }
        />
      );
    case "data_table":
      return (
        <DataTableComposition
          spec={{ ...base, type: "data_table", config: section.config as DataTableSpec }}
        />
      );
    case "record_detail":
      return (
        <RecordDetailComposition
          spec={{ ...base, type: "record_detail", config: section.config as RecordDetailSpec }}
        />
      );
    case "activity_feed":
      return (
        <ActivityFeedComposition
          spec={{ ...base, type: "activity_feed", config: section.config as ActivityFeedSpec }}
        />
      );
    case "description_list":
      return (
        <DescriptionListComposition
          spec={{
            ...base,
            type: "description_list",
            config: section.config as DescriptionListSpec,
          }}
        />
      );
    case "empty_state":
      return (
        <EmptyStateComposition
          spec={{ ...base, type: "empty_state", config: section.config as EmptyStateSpec }}
        />
      );
  }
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
      renderBlock={
        registry
          ? (section) =>
              registry.render(
                {
                  type: section.type,
                  title: section.title,
                  description: section.description,
                  config: section.config,
                },
                trust,
              )
          : undefined
      }
    />
  );
}
