import { useMemo, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  Badge,
  Button,
  ConfirmButton,
  ConfirmDialog,
  FieldFrame,
  FormModal,
  InlineBanner,
  Select,
  Sheet,
  TextField,
} from "../components";
import {
  applyKanbanMove,
  AppWorkspace,
  DashboardWorkspace,
  DataTable,
  DocumentGenerator,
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
  type MergeFieldSpec,
  type RelationRecord,
} from "../compositions";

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
  region: string;
  status: string;
  budget: number;
  completion: number;
  targetDate: string;
};

const initialProjects: ProjectRecord[] = [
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
    accountId: "acc-echo",
    name: "Project Drift",
    account: "Echo Labs",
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
    cards: [
      {
        id: "task-1",
        title: "Publish rollout checklist",
        subtitle: "Project Beacon",
        meta: "Morgan",
      },
      {
        id: "task-2",
        title: "Verify regional data feed",
        subtitle: "Project Drift",
        meta: "Casey",
      },
    ],
  },
  {
    id: "active",
    title: "In progress",
    tone: "info",
    limit: 3,
    cards: [
      {
        id: "task-3",
        title: "Complete staging validation",
        subtitle: "Project Atlas",
        meta: "Casey",
        badges: [{ label: "Priority", tone: "info" }],
      },
    ],
  },
  {
    id: "review",
    title: "In review",
    tone: "warning",
    limit: 2,
    cards: [
      {
        id: "task-4",
        title: "Sign off launch readiness",
        subtitle: "Project Crest",
        meta: "Avery",
        badges: [{ label: "Ready", tone: "success" }],
      },
    ],
  },
  {
    id: "done",
    title: "Complete",
    tone: "success",
    cards: [
      {
        id: "task-5",
        title: "Kickoff scope review",
        subtitle: "Project Atlas",
        meta: "Casey",
      },
    ],
  },
];

const agreementFields: MergeFieldSpec[] = [
  { id: "account_name", label: "Account name", type: "text", required: true },
  { id: "project_lead", label: "Project lead", type: "text", required: true },
  { id: "start_date", label: "Start date", type: "date", required: true },
  { id: "annual_fee", label: "Annual fee", type: "currency", currency: "USD", required: true },
  {
    id: "service_tier",
    label: "Service tier",
    type: "select",
    required: true,
    options: [
      { value: "priority", label: "Priority response" },
      { value: "standard", label: "Standard response" },
    ],
  },
];

const agreementTemplate = [
  "## Scope of work",
  "",
  "{{account_name}} engages the delivery group led by **{{project_lead}}** under the **{{service_tier}}** plan starting {{start_date}}.",
  "",
  "## Commercial summary",
  "",
  "- Annual fee: {{annual_fee}}",
  "- Quarterly milestone reviews with written status summaries",
  "- Shared issue tracking and release notes",
].join("\n");

const projectFilterFields: FilterField[] = [
  {
    id: "lead",
    label: "Lead",
    type: "text",
    priority: 1,
    options: [
      { value: "Casey", label: "Casey" },
      { value: "Morgan", label: "Morgan" },
      { value: "Avery", label: "Avery" },
    ],
  },
  {
    id: "region",
    label: "Region",
    type: "text",
    priority: 2,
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
    priority: 3,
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
  { id: "lead", label: "Lead", format: "text", sortable: true },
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
  { id: "completion", label: "Completion", format: "percent", sortable: true },
  { id: "targetDate", label: "Target date", format: "date" },
];

function rowMatchesProjectFilters(
  project: ProjectRecord,
  filters: readonly DataTableFilter[],
  query: string,
): boolean {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (
    normalizedQuery &&
    !`${project.name} ${project.account} ${project.lead} ${project.region}`
      .toLocaleLowerCase()
      .includes(normalizedQuery)
  ) {
    return false;
  }

  return filters.every((filter) => {
    const raw = project[filter.columnId as keyof ProjectRecord];
    if (filter.operator === "in") {
      return filter.value.includes(raw as string | number | boolean);
    }
    if (filter.operator === "contains" && typeof filter.value === "string") {
      return String(raw).toLocaleLowerCase().includes(filter.value.toLocaleLowerCase());
    }
    if (filter.operator === "equals") {
      return raw === filter.value;
    }
    return true;
  });
}

function buildProjectRelationGraph(projects: readonly ProjectRecord[]): RelationRecord[] {
  return [
    ...projects.map((project) => ({
      id: project.id,
      type: "Project",
      title: project.name,
      subtitle: project.account,
      fields: [
        { label: "Lead", value: project.lead },
        { label: "Status", value: project.status },
        { label: "Budget", value: `$${project.budget.toLocaleString("en-US")}` },
      ],
      relations: [{ name: "Account", recordIds: [project.accountId] }],
    })),
    {
      id: "acc-acme",
      type: "Account",
      title: "Acme",
      fields: [{ label: "Region", value: "North" }],
      relations: [{ name: "Projects", recordIds: ["proj-atlas"] }],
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
    {
      id: "acc-echo",
      type: "Account",
      title: "Echo Labs",
      fields: [{ label: "Region", value: "North" }],
      relations: [{ name: "Projects", recordIds: ["proj-drift"] }],
    },
  ];
}

function IntegratedWorkspaceAppDemo() {
  const [section, setSection] = useState<AppSectionId>("overview");
  const [projects, setProjects] = useState<ProjectRecord[]>(initialProjects);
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
    "lead",
    "status",
    "budget",
    "completion",
    "targetDate",
  ]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [detailTabId, setDetailTabId] = useState("details");
  const [relationPath, setRelationPath] = useState<string[]>(["proj-atlas", "acc-acme"]);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newAccount, setNewAccount] = useState("Acme");
  const [newLead, setNewLead] = useState("Casey");
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const navigation: AppWorkspaceNavigationItem[] = [
    {
      id: "overview",
      label: "Overview",
      current: section === "overview",
      onSelect: () => setSection("overview"),
    },
    {
      id: "projects",
      label: "Projects",
      current: section === "projects",
      onSelect: () => setSection("projects"),
    },
    {
      id: "pipeline",
      label: "Pipeline",
      current: section === "pipeline",
      onSelect: () => setSection("pipeline"),
    },
    {
      id: "agreements",
      label: "Agreements",
      current: section === "agreements",
      onSelect: () => setSection("agreements"),
    },
  ];

  const filteredProjects = useMemo(
    () => projects.filter((project) => rowMatchesProjectFilters(project, filters, search)),
    [projects, filters, search],
  );

  const visibleColumns = useMemo(
    () => allProjectColumns.filter((column) => visibleColumnIds.includes(column.id)),
    [visibleColumnIds],
  );

  const tableRows: DataTableRow[] = useMemo(
    () =>
      filteredProjects.map((project) => ({
        id: project.id,
        name: project.name,
        account: project.account,
        lead: project.lead,
        region: project.region,
        status: project.status,
        budget: project.budget,
        completion: project.completion,
        targetDate: project.targetDate,
      })),
    [filteredProjects],
  );

  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null;
  const relationGraph = useMemo(() => buildProjectRelationGraph(projects), [projects]);

  if (section === "overview") {
    const totalBudget = projects.reduce((sum, item) => sum + item.budget, 0);
    return (
      <DashboardWorkspace
        title="Delivery overview"
        description="Portfolio budget, regional allocation, and active delivery milestones."
        navigation={navigation}
        actions={
          <Button intent="primary" onClick={() => setSection("projects")}>
            Browse projects
          </Button>
        }
        kpis={{
          items: [
            {
              id: "projects",
              label: "Active projects",
              value: String(projects.length),
              delta: "+1 this quarter",
              tone: "success",
            },
            {
              id: "budget",
              label: "Committed budget",
              value: `$${totalBudget.toLocaleString("en-US")}`,
            },
            {
              id: "delayed",
              label: "Needs follow-up",
              value: String(projects.filter((item) => item.status === "Delayed").length),
              tone: "warning",
            },
            { id: "regions", label: "Regions", value: "3", delta: "North, Central, West" },
          ],
        }}
        charts={[
          {
            id: "budget-by-region",
            title: "Budget by region",
            description: "Click a bar to filter the project list to that region.",
            chart: {
              family: "breakdown",
              frame: "card",
              height: 280,
              valueFormat: { kind: "currency", currency: "USD", maximumFractionDigits: 0 },
              data: [
                { id: "North", label: "North", value: 275_000, color: "chart-1" },
                { id: "Central", label: "Central", value: 125_000, color: "chart-2" },
                { id: "West", label: "West", value: 210_000, color: "chart-3" },
              ],
            },
          },
        ]}
        onChartSegmentClick={(_chartId, segment) => {
          setFilters([{ columnId: "region", operator: "equals", value: segment.label }]);
          setSection("projects");
        }}
        table={{
          caption: "Current projects",
          columns: [
            { id: "name", label: "Project", format: "text", sortable: true },
            { id: "account", label: "Account", format: "text" },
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
          ],
          rows: projects.map((project) => ({
            name: project.name,
            account: project.account,
            status: project.status,
            budget: project.budget,
          })),
          footer: [{ id: "total", cells: { name: "Total", budget: { aggregate: "sum" } } }],
        }}
      />
    );
  }

  if (section === "pipeline") {
    return (
      <AppWorkspace
        title="Delivery pipeline"
        description="Move tasks across stages by drag, keyboard, or card action menu."
        navigation={navigation}
        actions={
          <ConfirmButton
            confirmLabel="Confirm board reset"
            onConfirm={() => setBoardColumns(initialBoardColumns)}
          >
            Reset board
          </ConfirmButton>
        }
      >
        <KanbanBoard
          columns={boardColumns}
          onMoveCard={(move) => setBoardColumns((current) => applyKanbanMove(current, move))}
        />
      </AppWorkspace>
    );
  }

  if (section === "agreements") {
    return (
      <AppWorkspace
        title="Service agreements"
        description="Fill typed merge fields and preview the formatted agreement before issuing."
        navigation={navigation}
      >
        {statusBanner ? (
          <InlineBanner
            tone="success"
            title={statusBanner}
            onDismiss={() => setStatusBanner(null)}
          />
        ) : null}
        <DocumentGenerator
          template={agreementTemplate}
          fields={agreementFields}
          defaultValues={{
            account_name: "Acme",
            project_lead: "Casey",
            service_tier: "priority",
          }}
          document={{
            eyebrow: "Order form",
            title: "Delivery services agreement",
            status: { label: "Draft", tone: "info" },
            metadata: [{ id: "ref", label: "Reference", value: "OF-2026-019" }],
            signatures: [
              { id: "provider", role: "For delivery team", name: "Casey" },
              { id: "client", role: "For account" },
            ],
          }}
          actions={(result) => (
            <Button
              intent="primary"
              disabled={!result.complete}
              onClick={() => setStatusBanner("Agreement draft prepared for review.")}
            >
              Prepare agreement
            </Button>
          )}
        />
      </AppWorkspace>
    );
  }

  return (
    <>
      <ListWorkspace
        title="Projects"
        description="Combine TableControls, FilterToolbar, formatted DataTable, and a tabbed detail drawer."
        navigation={navigation}
        actions={
          <div className="flex flex-wrap gap-[var(--space-2)]">
            <Button intent="secondary" onClick={() => setResetDialogOpen(true)}>
              Reset portfolio
            </Button>
            <Button intent="primary" onClick={() => setCreateOpen(true)}>
              New project
            </Button>
          </div>
        }
        tableSlot={
          <div className="grid gap-[var(--space-3)]">
            {statusBanner ? (
              <InlineBanner
                tone="info"
                title={statusBanner}
                onDismiss={() => setStatusBanner(null)}
              />
            ) : null}
            <TableControls
              ariaLabel="Project table controls"
              fields={projectFilterFields}
              filters={filters}
              onFiltersChange={setFilters}
              columns={allProjectColumns.map((column) => ({ id: column.id, label: column.label }))}
              visibleColumnIds={visibleColumnIds}
              onVisibleColumnIdsChange={setVisibleColumnIds}
              requiredColumnIds={["name"]}
              search={{
                value: search,
                onChange: setSearch,
                placeholder: "Search projects",
              }}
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
              columns={visibleColumns}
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
                    title: "Project summary",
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
                        id: "region",
                        label: "Region",
                        value: selectedProject.region,
                      },
                      {
                        type: "field",
                        id: "budget",
                        label: "Budget",
                        value: `$${selectedProject.budget.toLocaleString("en-US")}`,
                      },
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

      <FormModal
        open={createOpen}
        title="New project"
        description="Add a project to the current portfolio."
        submitLabel="Create project"
        dirty={newName.trim().length > 0}
        onClose={() => {
          setCreateOpen(false);
          setNewName("");
        }}
        onSubmit={() => {
          const trimmed = newName.trim() || "Project Horizon";
          const id = `proj-${projects.length + 1}`;
          setProjects((current) => [
            ...current,
            {
              id,
              accountId: "acc-acme",
              name: trimmed,
              account: newAccount,
              lead: newLead,
              region: "North",
              status: "On track",
              budget: 110_000,
              completion: 0.1,
              targetDate: "2026-12-20",
            },
          ]);
          setNewName("");
          setCreateOpen(false);
          setStatusBanner(`Created ${trimmed}.`);
        }}
      >
        <div className="grid gap-[var(--space-4)]">
          <FieldFrame label="Project name" required>
            <TextField
              value={newName}
              onValueChange={setNewName}
              placeholder="e.g. Project Horizon"
            />
          </FieldFrame>
          <FieldFrame label="Account">
            <Select
              value={newAccount}
              onValueChange={setNewAccount}
              options={[
                { value: "Acme", label: "Acme" },
                { value: "Beta Corp", label: "Beta Corp" },
                { value: "Delta Systems", label: "Delta Systems" },
              ]}
            />
          </FieldFrame>
          <FieldFrame label="Project lead">
            <Select
              value={newLead}
              onValueChange={setNewLead}
              options={[
                { value: "Casey", label: "Casey" },
                { value: "Morgan", label: "Morgan" },
                { value: "Avery", label: "Avery" },
              ]}
            />
          </FieldFrame>
        </div>
      </FormModal>

      <ConfirmDialog
        open={resetDialogOpen}
        tone="danger"
        title="Reset project portfolio?"
        description="This restores the initial example projects and clears any newly added rows."
        consequence="Unsaved portfolio additions in this session will be removed."
        confirmLabel="Reset portfolio"
        onClose={() => setResetDialogOpen(false)}
        onConfirm={() => {
          setProjects(initialProjects);
          setFilters([]);
          setSearch("");
          setSelectedProjectId(null);
          setResetDialogOpen(false);
          setStatusBanner("Restored initial project portfolio.");
        }}
      />
    </>
  );
}

export const IntegratedWorkspaceApp: Story = {
  render: () => <IntegratedWorkspaceAppDemo />,
};

export const ToolbarAndFilterComposition: Story = {
  render: () => {
    function StandaloneControlsDemo() {
      const [filters, setFilters] = useState<DataTableFilter[]>([
        { columnId: "status", operator: "in", value: ["On track", "In review"] },
      ]);
      const [search, setSearch] = useState("");
      const [visibleIds, setVisibleIds] = useState<string[]>([
        "name",
        "account",
        "lead",
        "status",
        "budget",
      ]);
      const rows = initialProjects
        .filter((project) => rowMatchesProjectFilters(project, filters, search))
        .map((project) => ({
          id: project.id,
          name: project.name,
          account: project.account,
          lead: project.lead,
          region: project.region,
          status: project.status,
          budget: project.budget,
          completion: project.completion,
          targetDate: project.targetDate,
        }));

      return (
        <div className="mx-auto grid max-w-[1200px] gap-[var(--space-4)] p-[var(--space-6)]">
          <div className="flex flex-wrap items-center justify-between gap-[var(--space-2)]">
            <h1 className="m-0 text-[length:var(--text-page-title)] font-[var(--font-weight-semibold)]">
              Standalone table controls
            </h1>
            <Badge tone="info">{rows.length} matching projects</Badge>
          </div>
          <TableControls
            ariaLabel="Standalone project controls"
            fields={projectFilterFields}
            filters={filters}
            onFiltersChange={setFilters}
            columns={allProjectColumns.map((column) => ({ id: column.id, label: column.label }))}
            visibleColumnIds={visibleIds}
            onVisibleColumnIdsChange={setVisibleIds}
            requiredColumnIds={["name"]}
            search={{ value: search, onChange: setSearch, placeholder: "Filter by keyword" }}
          />
          <DataTable
            ariaLabel="Filtered projects"
            columns={allProjectColumns.filter((column) => visibleIds.includes(column.id))}
            rows={rows}
            footer={
              visibleIds.includes("budget")
                ? [{ id: "total", cells: { name: "Total", budget: { aggregate: "sum" } } }]
                : undefined
            }
          />
        </div>
      );
    }

    return <StandaloneControlsDemo />;
  },
};
