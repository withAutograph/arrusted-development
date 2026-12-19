import { useMemo, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button, Sheet } from "../components";
import {
  applyKanbanMove,
  AppWorkspace,
  DashboardWorkspace,
  DataTable,
  FilterSpecComposition,
  KanbanBoard,
  ListWorkspace,
  RecordDetailPanel,
  RelationNavigator,
  TableControls,
  type AppWorkspaceNavigationItem,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableRow,
  type DataTableSort,
  type FilterField,
  type KanbanColumn,
  type RelationRecord,
} from "../compositions";
import { DocumentGenerator, type MergeFieldSpec } from "../compositions/documents";

const meta = {
  title: "Design System/Compositions/App builder kit",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] text-[var(--color-text-primary)]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

type AppSectionId = "overview" | "projects" | "pipeline" | "agreements";

type ProjectRecord = {
  id: string;
  accountId: string;
  name: string;
  account: string;
  lead: string;
  region: "North" | "Central" | "West";
  status: "On track" | "In review" | "Delayed";
  budget: number;
  completion: number;
  targetDate: string;
};

const projects: ProjectRecord[] = [
  {
    id: "proj-atlas",
    accountId: "acc-acme",
    name: "Project Atlas",
    account: "Acme",
    lead: "Casey",
    region: "North",
    status: "On track",
    budget: 180_000,
    completion: 0.78,
    targetDate: "2026-11-30",
  },
  {
    id: "proj-beacon",
    accountId: "acc-beta",
    name: "Project Beacon",
    account: "Beta Corp",
    lead: "Morgan",
    region: "Central",
    status: "In review",
    budget: 125_000,
    completion: 0.54,
    targetDate: "2026-12-15",
  },
  {
    id: "proj-crest",
    accountId: "acc-delta",
    name: "Project Crest",
    account: "Delta Systems",
    lead: "Avery",
    region: "West",
    status: "On track",
    budget: 210_000,
    completion: 0.91,
    targetDate: "2026-10-25",
  },
  {
    id: "proj-drift",
    accountId: "acc-acme",
    name: "Project Drift",
    account: "Acme",
    lead: "Casey",
    region: "North",
    status: "Delayed",
    budget: 95_000,
    completion: 0.35,
    targetDate: "2026-10-12",
  },
];

const initialBoardColumns: KanbanColumn[] = [
  {
    id: "backlog",
    title: "Backlog",
    cards: [{ id: "task-1", title: "Publish rollout checklist", subtitle: "Project Beacon" }],
  },
  {
    id: "active",
    title: "In progress",
    tone: "info",
    limit: 3,
    cards: [{ id: "task-2", title: "Complete staging validation", subtitle: "Project Atlas" }],
  },
  {
    id: "review",
    title: "In review",
    tone: "warning",
    limit: 2,
    cards: [{ id: "task-3", title: "Sign off launch readiness", subtitle: "Project Crest" }],
  },
];

const agreementFields: MergeFieldSpec[] = [
  { id: "account_name", label: "Account name", type: "text", required: true },
  { id: "project_lead", label: "Project lead", type: "text", required: true },
  { id: "start_date", label: "Start date", type: "date", required: true },
  { id: "annual_fee", label: "Annual fee", type: "currency", currency: "USD", required: true },
];

const agreementTemplate = [
  "## Scope of work",
  "",
  "{{account_name}} engages the delivery group led by **{{project_lead}}** starting {{start_date}}.",
  "",
  "- Annual fee: {{annual_fee}}",
  "- Quarterly milestone reviews with written status summaries",
].join("\n");

const projectFilterFields: FilterField[] = [
  {
    id: "region",
    label: "Region",
    type: "text",
    priority: 1,
    options: [
      { value: "North", label: "North" },
      { value: "Central", label: "Central" },
      { value: "West", label: "West" },
    ],
  },
  {
    id: "status",
    label: "Status",
    type: "text",
    priority: 2,
    options: [
      { value: "On track", label: "On track" },
      { value: "In review", label: "In review" },
      { value: "Delayed", label: "Delayed" },
    ],
  },
];

const allProjectColumns: DataTableColumn[] = [
  { id: "name", label: "Project", format: "text", sortable: true },
  { id: "account", label: "Account", format: "text", sortable: true },
  { id: "lead", label: "Lead", format: "text" },
  { id: "region", label: "Region", format: "text" },
  {
    id: "status",
    label: "Status",
    format: "badge",
    badgeTones: { "On track": "success", "In review": "info", Delayed: "warning" },
  },
  {
    id: "budget",
    label: "Budget",
    format: "currency",
    currency: "USD",
    decimals: 0,
    sortable: true,
  },
  { id: "completion", label: "Completion", format: "percent" },
  { id: "targetDate", label: "Target date", format: "date" },
];

const relationGraph: RelationRecord[] = [
  ...projects.map((project) => ({
    id: project.id,
    type: "Project",
    title: project.name,
    subtitle: project.account,
    fields: [
      { label: "Lead", value: project.lead },
      { label: "Status", value: project.status },
    ],
    relations: [{ name: "Account", recordIds: [project.accountId] }],
  })),
  {
    id: "acc-acme",
    type: "Account",
    title: "Acme",
    fields: [{ label: "Region", value: "North" }],
    relations: [{ name: "Projects", recordIds: ["proj-atlas", "proj-drift"] }],
  },
  {
    id: "acc-beta",
    type: "Account",
    title: "Beta Corp",
    fields: [{ label: "Region", value: "Central" }],
    relations: [{ name: "Projects", recordIds: ["proj-beacon"] }],
  },
  {
    id: "acc-delta",
    type: "Account",
    title: "Delta Systems",
    fields: [{ label: "Region", value: "West" }],
    relations: [{ name: "Projects", recordIds: ["proj-crest"] }],
  },
];

function IntegratedWorkspaceAppDemo() {
  const [section, setSection] = useState<AppSectionId>("overview");
  const [boardColumns, setBoardColumns] = useState<KanbanColumn[]>(initialBoardColumns);
  const [filters, setFilters] = useState<DataTableFilter[]>([]);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<DataTableSort | null>({
    columnId: "budget",
    direction: "descending",
  });
  const [visibleColumnIds, setVisibleColumnIds] = useState<string[]>([
    "name",
    "account",
    "status",
    "budget",
    "completion",
    "targetDate",
  ]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [detailTabId, setDetailTabId] = useState("details");
  const [relationPath, setRelationPath] = useState<string[]>(["proj-atlas", "acc-acme"]);

  const navigation: AppWorkspaceNavigationItem[] = (
    [
      ["overview", "Overview"],
      ["projects", "Projects"],
      ["pipeline", "Pipeline"],
      ["agreements", "Agreements"],
    ] as const
  ).map(([id, label]) => ({
    id,
    label,
    current: section === id,
    onSelect: () => setSection(id),
  }));

  const filteredProjects = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return projects.filter((project) => {
      if (query && !`${project.name} ${project.account}`.toLocaleLowerCase().includes(query)) {
        return false;
      }
      return filters.every((filter) => {
        const raw = project[filter.columnId as keyof ProjectRecord];
        if (filter.operator === "in") return filter.value.includes(raw as string);
        if (filter.operator === "contains" && typeof filter.value === "string") {
          return String(raw).toLocaleLowerCase().includes(filter.value.toLocaleLowerCase());
        }
        return filter.operator === "equals" ? raw === filter.value : true;
      });
    });
  }, [filters, search]);

  const tableRows: DataTableRow[] = useMemo(
    () => filteredProjects.map(({ accountId: _accountId, ...row }) => row),
    [filteredProjects],
  );

  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null;

  if (section === "overview") {
    const totalBudget = projects.reduce((sum, item) => sum + item.budget, 0);
    const regionTotals = (["North", "Central", "West"] as const).map((region, index) => ({
      id: region,
      label: region,
      value: projects
        .filter((item) => item.region === region)
        .reduce((sum, item) => sum + item.budget, 0),
      color: `chart-${index + 1}` as "chart-1" | "chart-2" | "chart-3",
    }));

    return (
      <DashboardWorkspace
        title="Delivery overview"
        description="Click a regional bar to filter the project list, then select a row to inspect details."
        navigation={navigation}
        actions={
          <Button intent="primary" onClick={() => setSection("projects")}>
            Browse projects
          </Button>
        }
        kpis={{
          items: [
            { id: "projects", label: "Active projects", value: String(projects.length) },
            {
              id: "budget",
              label: "Committed budget",
              value: `$${totalBudget.toLocaleString("en-US")}`,
            },
            {
              id: "delayed",
              label: "Delayed",
              value: String(projects.filter((item) => item.status === "Delayed").length),
              tone: "warning",
            },
          ],
        }}
        charts={[
          {
            id: "budget-by-region",
            title: "Budget by region",
            chart: {
              family: "breakdown",
              frame: "card",
              height: 260,
              valueFormat: { kind: "currency", currency: "USD", maximumFractionDigits: 0 },
              data: regionTotals,
            },
          },
        ]}
        onChartSegmentClick={(_chartId, segment) => {
          setFilters([{ columnId: "region", operator: "equals", value: segment.label }]);
          setSection("projects");
        }}
      />
    );
  }

  if (section === "pipeline") {
    return (
      <AppWorkspace title="Delivery pipeline" navigation={navigation}>
        <KanbanBoard
          columns={boardColumns}
          onMoveCard={(move) => setBoardColumns((current) => applyKanbanMove(current, move))}
        />
      </AppWorkspace>
    );
  }

  if (section === "agreements") {
    return (
      <AppWorkspace title="Service agreements" navigation={navigation}>
        <DocumentGenerator
          template={agreementTemplate}
          fields={agreementFields}
          defaultValues={{ account_name: "Acme", project_lead: "Casey" }}
          document={{
            eyebrow: "Order form",
            title: "Delivery services agreement",
            status: { label: "Draft", tone: "info" },
            signatures: [{ id: "provider", role: "For delivery team", name: "Casey" }],
          }}
        />
      </AppWorkspace>
    );
  }

  return (
    <>
      <ListWorkspace
        title="Projects"
        description="Filter and sort projects, then open a row in the non-modal detail drawer."
        navigation={navigation}
        tableSlot={
          <div className="grid gap-[var(--space-3)]">
            <TableControls
              ariaLabel="Project table controls"
              fields={projectFilterFields}
              filters={filters}
              onFiltersChange={setFilters}
              columns={allProjectColumns.map((column) => ({ id: column.id, label: column.label }))}
              visibleColumnIds={visibleColumnIds}
              onVisibleColumnIdsChange={setVisibleColumnIds}
              requiredColumnIds={["name"]}
              search={{ value: search, onChange: setSearch, placeholder: "Search projects" }}
            />
            {filters.length > 0 ? (
              <FilterSpecComposition
                spec={{
                  type: "filter_summary",
                  config: {
                    ariaLabel: "Active project filters",
                    fields: projectFilterFields,
                    filters,
                  },
                }}
              />
            ) : null}
            <DataTable
              ariaLabel="Projects"
              columns={allProjectColumns.filter((column) => visibleColumnIds.includes(column.id))}
              rows={tableRows}
              sort={sort}
              onSortChange={setSort}
              footer={
                visibleColumnIds.includes("budget")
                  ? [{ id: "total", cells: { name: "Total", budget: { aggregate: "sum" } } }]
                  : undefined
              }
              getRowId={(row) => String(row.id)}
              selectedRowId={selectedProjectId ?? undefined}
              onRowSelect={(rowId) => {
                const match = projects.find((item) => item.id === rowId);
                setSelectedProjectId(rowId);
                if (match) setRelationPath([match.id, match.accountId]);
              }}
            />
          </div>
        }
      />

      <Sheet
        open={Boolean(selectedProject)}
        placement="edge"
        width="560px"
        eyebrow="Project"
        title={selectedProject?.name ?? "Project"}
        onClose={() => setSelectedProjectId(null)}
      >
        {selectedProject ? (
          <RecordDetailPanel
            embedded
            title={selectedProject.name}
            activeTabId={detailTabId}
            onTabChange={setDetailTabId}
            tabs={[
              {
                id: "details",
                label: "Details",
                contentType: "sections",
                sections: [
                  {
                    id: "summary",
                    title: "Summary",
                    items: [
                      {
                        type: "field",
                        id: "account",
                        label: "Account",
                        value: selectedProject.account,
                      },
                      { type: "field", id: "lead", label: "Lead", value: selectedProject.lead },
                      {
                        type: "field",
                        id: "target",
                        label: "Target date",
                        value: selectedProject.targetDate,
                      },
                    ],
                  },
                ],
              },
              {
                id: "relations",
                label: "Relations",
                content: (
                  <div className="pt-[var(--space-2)]">
                    <RelationNavigator
                      ariaLabel="Project relations"
                      records={relationGraph}
                      rootId={selectedProject.id}
                      path={relationPath}
                      onPathChange={setRelationPath}
                    />
                  </div>
                ),
              },
            ]}
          />
        ) : null}
      </Sheet>
    </>
  );
}

export const IntegratedWorkspaceApp: Story = {
  render: () => <IntegratedWorkspaceAppDemo />,
};
