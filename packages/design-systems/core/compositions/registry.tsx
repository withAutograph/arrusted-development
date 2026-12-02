import type { ReactNode } from "react";
import { ActivityFeedComposition } from "./ActivityFeed";
import { validateActivityFeedSpec } from "./ActivityFeed.validation";
import { ChartComposition, KpiStripComposition } from "./Charts";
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
import { validateChartSpec, validateKpiStripSpec } from "./Charts.validation";
import { DataTableComposition } from "./DataTable";
import { validateDataTableSpec } from "./DataTable.validation";
import { FilterSpecComposition, validateFilterSpec } from "./filters/FilterSpecAdapter";
import {
  createPageSectionsValidator,
  PageSectionsComposition,
  type PageSectionsSpec,
} from "./PageSections";
import { DocumentGeneratorComposition } from "./documents/DocumentGenerator";
import { validateDocumentGeneratorSpec } from "./documents/DocumentGenerator.validation";
import { DocumentViewComposition } from "./documents/DocumentView";
import { validateDocumentViewSpec } from "./documents/DocumentView.validation";
import { KanbanBoardComposition } from "./KanbanBoard";
import { validateKanbanBoardSpec } from "./KanbanBoard.validation";
import { RecordDetailComposition } from "./RecordDetailPanel";
import { validateRecordDetailSpec } from "./RecordDetailPanel.validation";
import { RelationNavigatorComposition } from "./relations/RelationNavigator";
import { validateRelationNavigatorSpec } from "./relations/RelationNavigator.validation";
import { SchemaFormComposition } from "./SchemaForm";
import { validateSchemaFormSpec } from "./SchemaForm.validation";
import { CompositionRegistry, type CompositionRenderer, type CompositionSpec } from "./spec";
import { StepRailComposition } from "./StepRail";
import { validateStepRailSpec } from "./StepRail.validation";
import {
  ListWorkspaceComposition,
  ReviewWorkspaceComposition,
  DashboardWorkspaceComposition,
  validateListWorkspaceSpec,
  validateReviewWorkspaceSpec,
  validateDashboardWorkspaceSpec,
} from "./workspaces";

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
  capabilities: {
    importName: "ActivityFeedComposition",
    description: "Render host-supplied history. The host loads authoritative events.",
    interactions: [],
    example: {
      type: "activity_feed",
      config: {
        items: [{ id: "created", occurredAt: "2026-09-15T12:00:00Z", title: "Record created" }],
      },
    },
  },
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
  capabilities: {
    importName: "RecordDetailComposition",
    description:
      "Render a validated record snapshot. Use RecordDetailPanel for host-controlled editing.",
    interactions: [],
    example: { type: "record_detail", config: { title: "Acme", sections: [] } },
  },
});

compositionRegistry.register({
  type: "chart",
  description:
    "Validated breakdown, timeline, waterfall, scatter, range, donut, combined, and heatmap renderer.",
  validate: validateChartSpec,
  render: renderValidated(ChartComposition),
  capabilities: {
    importName: "ChartComposition",
    description: "Supply normalized chart data and host callbacks for interactive controls.",
    interactions: ["onControlChange", "onSegmentClick", "onSegmentAction"],
    example: {
      type: "chart",
      config: { family: "breakdown", data: [{ id: "north", label: "North", value: 24 }] },
    },
  },
});

compositionRegistry.register({
  type: "kpi_strip",
  description: "KPI summary strip with optional deltas.",
  validate: validateKpiStripSpec,
  render: renderValidated(KpiStripComposition),
  capabilities: {
    importName: "KpiStripComposition",
    description: "Supply preformatted metric values and optional deltas.",
    interactions: [],
    example: {
      type: "kpi_strip",
      config: { items: [{ id: "count", label: "Accounts", value: "24" }] },
    },
  },
});

compositionRegistry.register({
  type: "step_rail",
  description: "Accordion rail for spec-driven setup, review, and approval steps.",
  validate: validateStepRailSpec,
  render: renderValidated(StepRailComposition),
  capabilities: {
    importName: "StepRailComposition",
    description: "Present host-owned workflow stages and their states.",
    interactions: [],
    example: {
      type: "step_rail",
      config: { steps: [{ id: "review", title: "Review", state: "current" }] },
    },
  },
});

compositionRegistry.register({
  type: "schema_form",
  description: "Form renderer from serializable field specs.",
  validate: validateSchemaFormSpec,
  render: renderValidated(SchemaFormComposition),
  capabilities: {
    importName: "SchemaFormComposition",
    description: "Supply field values and trusted callbacks for interactive forms.",
    interactions: ["onFieldChange", "onFieldRevert", "onSubmit", "onReset"],
    example: {
      type: "schema_form",
      config: {
        fields: [{ id: "name", label: "Name", control: "text", value: "Acme", disabled: true }],
      },
    },
  },
});

compositionRegistry.register({
  type: "list_workspace",
  description: "A page with a title and table; hosts can add controlled table interactions.",
  validate: validateListWorkspaceSpec,
  render: renderValidated(ListWorkspaceComposition),
  capabilities: {
    importName: "ListWorkspace",
    storyId: "design-system-compositions-workspace-templates--list",
    tests: [
      "packages/design-systems/core/compositions/workspaces/__tests__/WorkspaceTemplates.test.tsx",
    ],
    knownConsumers: ["packages/design-systems/core/stories/workspace-templates.stories.tsx"],
    description:
      "Use a serialized table for display, or tableSlot for a custom interactive table with host callbacks.",
    interactions: ["tableSlot", "actions", "navigation"],
    example: {
      type: "list_workspace",
      config: {
        title: "Accounts",
        table: {
          columns: [{ id: "name", label: "Account" }],
          rows: [{ name: "Acme" }],
          ariaLabel: "Accounts",
        },
      },
    },
  },
});

compositionRegistry.register({
  type: "review_workspace",
  description: "A review queue beside record details with host-controlled selection and actions.",
  validate: validateReviewWorkspaceSpec,
  render: renderValidated(ReviewWorkspaceComposition),
  capabilities: {
    importName: "ReviewWorkspace",
    storyId: "design-system-compositions-workspace-templates--review",
    tests: [
      "packages/design-systems/core/compositions/workspaces/__tests__/WorkspaceTemplates.test.tsx",
    ],
    knownConsumers: ["packages/design-systems/core/stories/workspace-templates.stories.tsx"],
    description:
      "The serialized version is a snapshot. Bind onSelectedItemChange and detail in app code for an interactive queue.",
    interactions: ["onSelectedItemChange", "detailSlot", "actions", "navigation"],
    example: {
      type: "review_workspace",
      config: {
        title: "Review accounts",
        queue: [{ id: "acme", label: "Acme" }],
        selectedItemId: "acme",
        detail: {
          title: "Acme",
          sections: [
            {
              id: "summary",
              title: "Summary",
              items: [{ type: "field", id: "owner", label: "Owner", value: "Casey" }],
            },
          ],
        },
      },
    },
  },
});

compositionRegistry.register({
  type: "dashboard_workspace",
  description: "A dashboard built from existing KPIs, chart compositions, and optional table.",
  validate: validateDashboardWorkspaceSpec,
  render: renderValidated(DashboardWorkspaceComposition),
  capabilities: {
    importName: "DashboardWorkspace",
    storyId: "design-system-compositions-workspace-templates--dashboard",
    tests: [
      "packages/design-systems/core/compositions/workspaces/__tests__/WorkspaceTemplates.test.tsx",
    ],
    knownConsumers: ["packages/design-systems/core/stories/workspace-templates.stories.tsx"],
    description:
      "Supply normalized data. Host callbacks resolve chart controls into queries and actions.",
    interactions: [
      "onChartControlChange",
      "onChartSegmentClick",
      "onChartSegmentAction",
      "navigation",
      "actions",
    ],
    example: {
      type: "dashboard_workspace",
      config: {
        title: "Overview",
        kpis: { items: [{ id: "accounts", label: "Accounts", value: "24" }] },
        charts: [
          {
            id: "accounts",
            title: "Accounts by region",
            chart: { family: "breakdown", data: [{ id: "north", label: "North", value: 24 }] },
          },
        ],
      },
    },
  },
});

const contentBlockTests = [
  "packages/design-systems/core/compositions/__tests__/ContentBlocks.test.tsx",
];

compositionRegistry.register({
  type: "banner",
  description: "A durable page message: stale data, a finished bulk action, or a failure.",
  validate: validateBannerSpec,
  render: renderValidated(BannerComposition),
  capabilities: {
    importName: "BannerComposition",
    storyId: "design-system-feedback--banners",
    tests: contentBlockTests,
    description:
      "State the fact and the next step. Links accept relative paths and https URLs only.",
    interactions: ["link"],
    example: {
      type: "banner",
      config: {
        tone: "warning",
        title: "Data is 3 days old",
        description: "The last sync finished on 2026-09-12.",
        link: { label: "Open sync settings", href: "/settings/sync" },
      },
    },
  },
});

compositionRegistry.register({
  type: "description_list",
  description: "Labelled facts about one record, in stacked columns or an inline label column.",
  validate: validateDescriptionListSpec,
  render: renderValidated(DescriptionListComposition),
  capabilities: {
    importName: "DescriptionListComposition",
    storyId: "design-system-data-display--description-lists",
    tests: contentBlockTests,
    description:
      "Supply display-ready text. A spec title wraps the list in a card. Empty values show Not set.",
    interactions: [],
    example: {
      type: "description_list",
      title: "Summary",
      config: {
        layout: "stacked",
        columns: 2,
        items: [
          { id: "owner", label: "Owner", value: "Group A" },
          { id: "status", label: "Status", value: "enabled" },
        ],
      },
    },
  },
});

const documentTests = [
  "packages/design-systems/core/compositions/documents/__tests__/merge-template.test.ts",
  "packages/design-systems/core/compositions/documents/__tests__/DocumentValidation.test.ts",
  "packages/design-systems/core/compositions/documents/__tests__/DocumentView.test.tsx",
];

compositionRegistry.register({
  type: "document",
  description:
    "A read-only document page with a title block, metadata, a Markdown body and signatures.",
  validate: validateDocumentViewSpec,
  render: renderValidated(DocumentViewComposition),
  capabilities: {
    importName: "DocumentViewComposition",
    storyId: "design-system-compositions-document--read-only-document",
    tests: documentTests,
    description:
      "Write the body in the supported Markdown subset: headings, paragraphs, lists, bold, italic and links. Raw HTML shows as text. Links accept relative paths and https URLs only.",
    interactions: ["link", "print"],
    example: {
      type: "document",
      config: validateDocumentViewSpec({
        title: "Services agreement",
        eyebrow: "Acme",
        status: { label: "Draft", tone: "warning" },
        metadata: [
          { id: "party", label: "Counterparty", value: "Beta Corp" },
          { id: "start", label: "Start date", value: "2026-10-01" },
        ],
        body: "## Scope\n\nAcme provides the services listed in the order form.\n\n## Term\n\nThe agreement runs for **12 months**.",
        signatures: [
          { id: "acme", role: "For Acme" },
          { id: "beta", role: "For Beta Corp" },
        ],
      }),
    },
  },
});

compositionRegistry.register({
  type: "document_generator",
  description: "A field form beside a live document preview that fills {{field_id}} tokens.",
  validate: validateDocumentGeneratorSpec,
  render: renderValidated(DocumentGeneratorComposition),
  capabilities: {
    importName: "DocumentGeneratorComposition",
    storyId: "design-system-compositions-document--generator",
    tests: documentTests,
    description:
      "Write the template in the supported Markdown subset with {{field_id}} tokens. Every token names a field. Merged values are escaped, so a value cannot add a link or a heading. Actions render only when the host handles them.",
    interactions: ["edit", "preview"],
    example: {
      type: "document_generator",
      config: validateDocumentGeneratorSpec({
        template:
          "Dear {{contact_name}},\n\nAcme will provide the services from **{{start_date}}** for a monthly fee of {{monthly_fee}}.",
        fields: [
          { id: "contact_name", label: "Contact name", type: "text", required: true },
          { id: "start_date", label: "Start date", type: "date", required: true },
          { id: "monthly_fee", label: "Monthly fee", type: "currency", currency: "USD" },
        ],
        document: { title: "Services letter", metadata: [], signatures: [] },
        actions: [],
      }),
    },
  },
});

compositionRegistry.register({
  type: "kanban_board",
  description: "A board of columns and cards for pipelines and review queues.",
  validate: validateKanbanBoardSpec,
  render: renderValidated(KanbanBoardComposition),
  capabilities: {
    importName: "KanbanBoardComposition",
    storyId: "design-system-compositions-kanban--read-only",
    tests: ["packages/design-systems/core/compositions/__tests__/KanbanBoard.test.tsx"],
    description:
      "Render a read-only board from columns { id, title, tone?, limit?, cards }. Use KanbanBoard with onMoveCard for drag, keyboard and menu moves; the host applies each move.",
    interactions: ["link"],
    example: {
      type: "kanban_board",
      config: validateKanbanBoardSpec({
        columns: [
          {
            id: "backlog",
            title: "Backlog",
            cards: [{ id: "alpha", title: "Item Alpha", subtitle: "Acme" }],
          },
          { id: "review", title: "In review", tone: "info", limit: 3, cards: [] },
        ],
      }),
    },
  },
});

compositionRegistry.register({
  type: "empty_state",
  description: "A region with nothing to show yet, or a region that failed to load.",
  validate: validateEmptyStateSpec,
  render: renderValidated(EmptyStateComposition),
  capabilities: {
    importName: "EmptyStateComposition",
    storyId: "design-system-feedback--empty-states",
    tests: contentBlockTests,
    description: "Say what would appear here and link the one action that fills the region.",
    interactions: ["link"],
    example: {
      type: "empty_state",
      config: {
        tone: "neutral",
        title: "No items yet",
        description: "Items appear here after the first import.",
      },
    },
  },
});

compositionRegistry.register<PageSectionsSpec>({
  type: "page_sections",
  description: "A page body built from content blocks in full, half, or third-width sections.",
  validate: createPageSectionsValidator(compositionRegistry),
  render: ({ spec, trust }) => (
    <PageSectionsComposition
      spec={spec as CompositionSpec<"page_sections", PageSectionsSpec>}
      registry={compositionRegistry}
      trust={trust}
    />
  ),
  capabilities: {
    importName: "PageSectionsComposition",
    storyId: "design-system-compositions-page-sections--overview",
    tests: contentBlockTests,
    description:
      "Place blocks as { id, span, type, config }. Blocks render under the page trust tier. Workspaces never nest.",
    interactions: [],
    example: {
      type: "page_sections",
      title: "Overview",
      config: {
        sections: [
          {
            id: "notice",
            span: "full",
            type: "banner",
            config: { tone: "info", title: "Numbers include pending items" },
          },
        ],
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
