import type { ReactNode } from "react";
import { ActivityFeedComposition } from "./ActivityFeed";
import { validateActivityFeedSpec } from "./ActivityFeed.validation";
import { ChartComposition, KpiStripComposition } from "./Charts";
import { validateChartSpec, validateKpiStripSpec } from "./Charts.validation";
import { DataTableComposition } from "./DataTable";
import { validateDataTableSpec } from "./DataTable.validation";
import { FilterSpecComposition, validateFilterSpec } from "./filters/FilterSpecAdapter";
import { RecordDetailComposition } from "./RecordDetailPanel";
import { validateRecordDetailSpec } from "./RecordDetailPanel.validation";
import { RelationNavigatorComposition } from "./relations/RelationNavigator";
import { validateRelationNavigatorSpec } from "./relations/RelationNavigator.validation";
import { SchemaFormComposition } from "./SchemaForm";
import { validateSchemaFormSpec } from "./SchemaForm.validation";
import { CompositionRegistry, type CompositionRenderer, type CompositionSpec } from "./spec";
import { StepRailComposition } from "./StepRail";
import { validateStepRailSpec } from "./StepRail.validation";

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
  description:
    "Static table for reports, snapshots, and record detail, with typed formats, footer totals, sticky headers, and client sort.",
  validate: validateDataTableSpec,
  render: renderValidated(DataTableComposition),
  capabilities: {
    importName: "DataTableComposition",
    description:
      'Render a serializable table snapshot or report. Columns support optional format: text, number, currency (ISO code), percent (fractions by default; set percentBasis "hundred" for 12.5 = 12.5%), date (ISO), badge (badgeTones), or link (relative or https). Footer cells take a label, number, or { aggregate }. Mark columns sortable for client sort. Use OperationalDataTable and TableControls for host-controlled search, filters, columns, and saved views.',
    interactions: ["onRowSelect", "sort", "link"],
    example: {
      type: "data_table",
      config: {
        caption: "Budget by group",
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
          { group: "Group A", status: "On track", budget: 120000, used: 0.82 },
          { group: "Group B", status: "Over", budget: 64000, used: 1.033 },
        ],
        footer: [{ id: "total", cells: { group: "Total", budget: { aggregate: "sum" } } }],
      },
    },
  },
});

compositionRegistry.register({
  type: "filter_summary",
  description: "Read-only summary of validated filter fields and applied conditions.",
  validate: validateFilterSpec,
  render: renderValidated(FilterSpecComposition),
  capabilities: {
    importName: "FilterSpecComposition",
    description:
      "Render a read-only summary of applied filters from JSON. Trusted hosts bind interactive filtering with FilterSpecAdapter and onFiltersChange; supplied options enable searchable value checklists and in matches any selected value.",
    interactions: [],
    example: {
      type: "filter_summary",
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
  type: "relation_navigator",
  description: "Follow links between records through stacked panels with breadcrumbs.",
  validate: validateRelationNavigatorSpec,
  render: renderValidated(RelationNavigatorComposition),
  capabilities: {
    importName: "RelationNavigatorComposition",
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
