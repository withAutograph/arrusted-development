import { ActivityFeedComposition } from "./ActivityFeed";
import { validateActivityFeedSpec } from "./ActivityFeed.validation";
import { ChartComposition, KpiStripComposition } from "./Charts";
import { validateChartSpec, validateKpiStripSpec } from "./Charts.validation";
import { DataTableComposition } from "./DataTable";
import { validateDataTableSpec } from "./DataTable.validation";
import { FilterSpecComposition, validateFilterSpec } from "./filters/FilterSpecAdapter";
import { ReadOnlyTableComposition } from "./ReadOnlyTable";
import { validateReadOnlyTableSpec } from "./ReadOnlyTable.validation";
import { RecordDetailComposition } from "./RecordDetailPanel";
import { validateRecordDetailSpec } from "./RecordDetailPanel.validation";
import { RelationNavigatorComposition } from "./relations/RelationNavigator";
import { validateRelationNavigatorSpec } from "./relations/RelationNavigator.validation";
import { CompositionRegistry, type CompositionRenderer, type CompositionSpec } from "./spec";
import { SchemaFormComposition } from "./SchemaForm";
import { validateSchemaFormSpec } from "./SchemaForm.validation";
import { StepRailComposition } from "./StepRail";
import { validateStepRailSpec } from "./StepRail.validation";
import type { ReactNode } from "react";

export const compositionRegistry = new CompositionRegistry();

function renderValidated<TType extends string, TConfig>(
  Component: (props: { spec: CompositionSpec<TType, TConfig> }) => ReactNode,
): CompositionRenderer<TConfig> {
  return ({ spec }) => {
    // CompositionRegistry validates config before render; this cast localizes
    // the type erasure required by a registry whose renderer API is uniform.
    return <Component spec={spec as CompositionSpec<TType, TConfig>} />;
  };
}

compositionRegistry.register({
  type: "activity_feed",
  description: "Timeline renderer for activity and before/after changes.",
  validate: validateActivityFeedSpec,
  render: renderValidated(ActivityFeedComposition),
});

compositionRegistry.register({
  type: "data_table",
  description: "Presentational table from serializable row and column specs.",
  validate: validateDataTableSpec,
  render: renderValidated(DataTableComposition),
  capabilities: {
    importName: "DataTableComposition",
    storyId: "design-system-compositions-table-controls--controlled-table",
    tests: [
      "packages/design-systems/core/compositions/__tests__/DataTable.test.tsx",
      "packages/design-systems/core/compositions/__tests__/TableControls.test.tsx",
    ],
    knownConsumers: ["packages/design-systems/core/stories/table-controls.stories.tsx"],
    description:
      "Render a serializable table snapshot. Use OperationalDataTable and TableControls for host-controlled search, filters, columns, and slots.",
    interactions: [
      "onFiltersChange",
      "onSortChange",
      "onVisibleColumnIdsChange",
      "onSelectedRowIdsChange",
      "search",
      "viewSlot",
      "toolbarActionSlot",
    ],
    example: {
      type: "data_table",
      config: { columns: [{ id: "name", label: "Name" }], rows: [{ name: "Acme" }] },
    },
  },
});

compositionRegistry.register({
  type: "filter_toolbar",
  description: "Validated filter fields and applied conditions for a host-controlled table.",
  validate: validateFilterSpec,
  render: renderValidated(FilterSpecComposition),
  capabilities: {
    importName: "FilterSpecAdapter",
    storyId: "design-system-compositions-table-controls--controlled-table",
    tests: [
      "packages/design-systems/core/compositions/filters/__tests__/FilterSpecAdapter.test.tsx",
    ],
    knownConsumers: ["packages/design-systems/core/stories/table-controls.stories.tsx"],
    description:
      "Render a read-only snapshot from JSON. Trusted hosts bind onFiltersChange. Supplied options enable searchable value checklists; in matches any selected value.",
    interactions: ["onFiltersChange"],
    example: {
      type: "filter_toolbar",
      config: {
        fields: [
          {
            id: "owner",
            label: "Owner",
            type: "text",
            operators: ["equals", "in"],
            options: [
              { value: "morgan", label: "Morgan" },
              { value: "casey", label: "Casey" },
            ],
            priority: 1,
          },
        ],
        filters: [{ columnId: "owner", operator: "in", value: ["casey", "morgan"] }],
        ariaLabel: "Plan filters",
      },
    },
  },
});

compositionRegistry.register({
  type: "record_detail",
  description: "Record detail sections with labeled values, notes, and compact tables.",
  validate: validateRecordDetailSpec,
  render: renderValidated(RecordDetailComposition),
});

compositionRegistry.register({
  type: "chart",
  description:
    "Validated breakdown, timeline, waterfall, scatter, range, donut, combined, and heatmap renderer.",
  validate: validateChartSpec,
  render: renderValidated(ChartComposition),
});

compositionRegistry.register({
  type: "kpi_strip",
  description: "KPI summary strip with optional deltas.",
  validate: validateKpiStripSpec,
  render: renderValidated(KpiStripComposition),
});

compositionRegistry.register({
  type: "step_rail",
  description: "Accordion rail for spec-driven setup, review, and approval steps.",
  validate: validateStepRailSpec,
  render: renderValidated(StepRailComposition),
});

compositionRegistry.register({
  type: "schema_form",
  description: "Form renderer from serializable field specs.",
  validate: validateSchemaFormSpec,
  render: renderValidated(SchemaFormComposition),
});

compositionRegistry.register({
  type: "read_only_table",
  description: "A static table for reports and record detail, with typed formats and totals.",
  validate: validateReadOnlyTableSpec,
  render: renderValidated(ReadOnlyTableComposition),
  capabilities: {
    importName: "ReadOnlyTableComposition",
    storyId: "design-system-compositions-read-only-table--formats",
    tests: ["packages/design-systems/core/compositions/__tests__/ReadOnlyTable.test.tsx"],
    description:
      'Give a caption or ariaLabel. Each column has a format: text, number, currency (ISO code), percent (fractions by default; set percentBasis "hundred" for 12.5 = 12.5%), date (ISO), badge (badgeTones), or link (relative or https). Footer cells take a label, a number, or { aggregate }. Mark columns sortable for client sort.',
    interactions: ["sort", "link"],
    example: {
      type: "read_only_table",
      config: {
        caption: "Budget by group",
        density: "regular",
        stickyHeader: false,
        stickyFirstColumn: false,
        nullLabel: "Not set",
        columns: [
          { id: "group", label: "Group", format: "text", sortable: true },
          {
            id: "status",
            label: "Status",
            format: "badge",
            badgeTones: { "On track": "success", Over: "danger" },
          },
          {
            id: "budget",
            label: "Budget",
            format: "currency",
            currency: "USD",
            decimals: 0,
            sortable: true,
          },
          { id: "used", label: "Used", format: "percent" },
        ],
        rows: [
          { id: "a", values: { group: "Group A", status: "On track", budget: 120000, used: 0.82 } },
          { id: "b", values: { group: "Group B", status: "Over", budget: 64000, used: 1.033 } },
        ],
        footer: [{ id: "total", cells: { group: "Total", budget: { aggregate: "sum" } } }],
      },
    },
  },
});

compositionRegistry.register({
  type: "relation_navigator",
  description: "Follow links between records through stacked panels with breadcrumbs.",
  validate: validateRelationNavigatorSpec,
  render: renderValidated(RelationNavigatorComposition),
  capabilities: {
    importName: "RelationNavigatorComposition",
    storyId: "design-system-compositions-relation-navigator--generic-graph",
    tests: [
      "packages/design-systems/core/compositions/relations/__tests__/RelationNavigator.test.tsx",
      "packages/design-systems/core/compositions/relations/__tests__/RelationNavigator.validation.test.ts",
    ],
    description:
      "Supply a graph of records with display-ready fields and named relations, and a root id. Every relation id must exist. An initial path must follow relations from the root.",
    interactions: ["open_related", "return", "escape_close"],
    example: {
      type: "relation_navigator",
      title: "Groups and items",
      config: validateRelationNavigatorSpec({
        rootId: "group-a",
        initialPath: ["group-a", "item-alpha"],
        records: [
          {
            id: "group-a",
            type: "Group",
            title: "Group A",
            fields: [{ label: "Owner", value: "Acme" }],
            relations: [{ name: "Items", recordIds: ["item-alpha"] }],
          },
          {
            id: "item-alpha",
            type: "Item",
            title: "Item Alpha",
            subtitle: "Level 1",
            fields: [{ label: "Status", value: "Enabled" }],
            relations: [
              { name: "Groups", recordIds: ["group-a"] },
              { name: "Tiers", recordIds: ["tier-1"] },
            ],
          },
          {
            id: "tier-1",
            type: "Tier",
            title: "Tier 1",
            fields: [{ label: "Rank", value: 1 }],
            relations: [{ name: "Items", recordIds: ["item-alpha"] }],
          },
        ],
      }),
    },
  },
});
