import { useMemo, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { Badge, Button, Sheet } from "../components";
import {
  createBrowserTableViewAdapter,
  DataTable,
  ListWorkspace,
  OperationalDataTable,
  RecordDetailComposition,
  RecordDetailPanel,
  RelationNavigator,
  TableViewManager,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableRow,
  type DataTableSort,
  type FilterField,
  type OperationalDataTableColumn,
  type OperationalDataTableRow,
  type RecordDetailPanelSectionSpec,
  type RecordDetailSpec,
  type RecordDetailValue,
  type RelationRecord,
  type SavedTableView,
  type TableViewPreferenceStorage,
  type TableViewState,
} from "../compositions";

const meta = {
  title: "Design System/Compositions/List detail drawer",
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

type RenewalRecord = {
  id: string;
  accountId: string;
  projectId: string;
  tierId: string;
  account: string;
  owner: string;
  region: string;
  stage: string;
  annualValue: number;
  renewalDate: string;
  autoRenew: boolean;
  notes: string;
};

const initialRenewals: RenewalRecord[] = [
  {
    id: "ren-101",
    accountId: "acc-acme",
    projectId: "proj-atlas",
    tierId: "tier-priority",
    account: "Acme",
    owner: "Casey",
    region: "North",
    stage: "In review",
    annualValue: 120_000,
    renewalDate: "2026-11-15",
    autoRenew: true,
    notes: "Annual renewal includes regional rollout milestones.",
  },
  {
    id: "ren-102",
    accountId: "acc-beta",
    projectId: "proj-beacon",
    tierId: "tier-standard",
    account: "Beta Corp",
    owner: "Morgan",
    region: "Central",
    stage: "Scheduled",
    annualValue: 84_000,
    renewalDate: "2026-12-01",
    autoRenew: false,
    notes: "Confirm updated scope before issuing final order form.",
  },
  {
    id: "ren-103",
    accountId: "acc-delta",
    projectId: "proj-crest",
    tierId: "tier-priority",
    account: "Delta Systems",
    owner: "Avery",
    region: "West",
    stage: "Approved",
    annualValue: 165_000,
    renewalDate: "2026-10-20",
    autoRenew: true,
    notes: "Multi-site agreement signed and ready for provisioning.",
  },
  {
    id: "ren-104",
    accountId: "acc-echo",
    projectId: "proj-drift",
    tierId: "tier-standard",
    account: "Echo Labs",
    owner: "Casey",
    region: "North",
    stage: "At risk",
    annualValue: 52_000,
    renewalDate: "2026-10-05",
    autoRenew: false,
    notes: "Follow up on pending integration checklist items.",
  },
];

const stageTone: Record<string, "info" | "success" | "warning" | "danger" | "neutral"> = {
  Approved: "success",
  "In review": "info",
  Scheduled: "neutral",
  "At risk": "warning",
};

const filterFields: FilterField[] = [
  {
    id: "owner",
    label: "Owner",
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
    id: "stage",
    label: "Stage",
    type: "text",
    priority: 3,
    options: [
      { value: "Approved", label: "Approved" },
      { value: "In review", label: "In review" },
      { value: "Scheduled", label: "Scheduled" },
      { value: "At risk", label: "At risk" },
    ],
  },
  { id: "annualValue", label: "Annual value", type: "number" },
  { id: "autoRenew", label: "Auto-renew", type: "boolean" },
];

const presetViews: SavedTableView[] = [
  {
    id: "view-review",
    name: "Needs attention",
    state: {
      filters: [{ columnId: "stage", operator: "in", value: ["In review", "At risk"] }],
      sort: { columnId: "annualValue", direction: "descending" },
      visibleColumnIds: ["account", "owner", "stage", "annualValue", "renewalDate"],
    },
  },
  {
    id: "view-north",
    name: "North region",
    state: {
      filters: [{ columnId: "region", operator: "equals", value: "North" }],
      sort: { columnId: "account", direction: "ascending" },
      visibleColumnIds: ["account", "owner", "region", "stage", "annualValue", "autoRenew"],
    },
  },
];

function createMemoryViewStorage(seed: readonly SavedTableView[]): TableViewPreferenceStorage {
  const store = new Map<string, string>();
  const seedPayload = JSON.stringify(seed);
  let seeded = false;
  return {
    getItem(key) {
      if (!seeded) {
        store.set(key, seedPayload);
        seeded = true;
      }
      return store.get(key) ?? null;
    },
    setItem(key, value) {
      seeded = true;
      store.set(key, value);
    },
  };
}

function buildRelationRecords(records: readonly RenewalRecord[]): RelationRecord[] {
  const renewalNodes: RelationRecord[] = records.map((record) => ({
    id: record.id,
    type: "Renewal",
    title: `${record.account} renewal`,
    subtitle: record.renewalDate,
    fields: [
      { label: "Owner", value: record.owner },
      { label: "Stage", value: record.stage },
      { label: "Annual value", value: `$${record.annualValue.toLocaleString("en-US")}` },
    ],
    relations: [
      { name: "Account", recordIds: [record.accountId] },
      { name: "Project", recordIds: [record.projectId] },
      { name: "Service tier", recordIds: [record.tierId] },
    ],
  }));

  const relatedNodes: RelationRecord[] = [
    {
      id: "acc-acme",
      type: "Account",
      title: "Acme",
      subtitle: "North region",
      fields: [
        { label: "Primary lead", value: "Casey" },
        { label: "Active projects", value: 2 },
      ],
      relations: [
        { name: "Renewals", recordIds: ["ren-101"] },
        { name: "Projects", recordIds: ["proj-atlas"] },
      ],
    },
    {
      id: "acc-beta",
      type: "Account",
      title: "Beta Corp",
      subtitle: "Central region",
      fields: [
        { label: "Primary lead", value: "Morgan" },
        { label: "Active projects", value: 1 },
      ],
      relations: [
        { name: "Renewals", recordIds: ["ren-102"] },
        { name: "Projects", recordIds: ["proj-beacon"] },
      ],
    },
    {
      id: "acc-delta",
      type: "Account",
      title: "Delta Systems",
      subtitle: "West region",
      fields: [
        { label: "Primary lead", value: "Avery" },
        { label: "Active projects", value: 3 },
      ],
      relations: [
        { name: "Renewals", recordIds: ["ren-103"] },
        { name: "Projects", recordIds: ["proj-crest"] },
      ],
    },
    {
      id: "acc-echo",
      type: "Account",
      title: "Echo Labs",
      subtitle: "North region",
      fields: [
        { label: "Primary lead", value: "Casey" },
        { label: "Active projects", value: 1 },
      ],
      relations: [
        { name: "Renewals", recordIds: ["ren-104"] },
        { name: "Projects", recordIds: ["proj-drift"] },
      ],
    },
    {
      id: "proj-atlas",
      type: "Project",
      title: "Project Atlas",
      subtitle: "Regional rollout",
      fields: [
        { label: "Status", value: "Active" },
        { label: "Lead", value: "Casey" },
      ],
      relations: [{ name: "Renewals", recordIds: ["ren-101"] }],
    },
    {
      id: "proj-beacon",
      type: "Project",
      title: "Project Beacon",
      subtitle: "Data migration",
      fields: [
        { label: "Status", value: "Planning" },
        { label: "Lead", value: "Morgan" },
      ],
      relations: [{ name: "Renewals", recordIds: ["ren-102"] }],
    },
    {
      id: "proj-crest",
      type: "Project",
      title: "Project Crest",
      subtitle: "Multi-site launch",
      fields: [
        { label: "Status", value: "Complete" },
        { label: "Lead", value: "Avery" },
      ],
      relations: [{ name: "Renewals", recordIds: ["ren-103"] }],
    },
    {
      id: "proj-drift",
      type: "Project",
      title: "Project Drift",
      subtitle: "Onboarding review",
      fields: [
        { label: "Status", value: "Blocked" },
        { label: "Lead", value: "Casey" },
      ],
      relations: [{ name: "Renewals", recordIds: ["ren-104"] }],
    },
    {
      id: "tier-priority",
      type: "Service tier",
      title: "Priority response",
      fields: [{ label: "Response target", value: "4 hours" }],
      relations: [{ name: "Renewals", recordIds: ["ren-101", "ren-103"] }],
    },
    {
      id: "tier-standard",
      type: "Service tier",
      title: "Standard response",
      fields: [{ label: "Response target", value: "1 business day" }],
      relations: [{ name: "Renewals", recordIds: ["ren-102", "ren-104"] }],
    },
  ];

  return [...renewalNodes, ...relatedNodes];
}

function detailSectionsForRenewal(record: RenewalRecord): RecordDetailPanelSectionSpec[] {
  return [
    {
      id: "summary",
      title: "Renewal terms",
      items: [
        {
          type: "field",
          id: "owner",
          label: "Owner",
          value: record.owner,
          control: "select",
          options: [
            { value: "Casey", label: "Casey" },
            { value: "Morgan", label: "Morgan" },
            { value: "Avery", label: "Avery" },
          ],
        },
        {
          type: "field",
          id: "region",
          label: "Region",
          value: record.region,
          control: "select",
          options: [
            { value: "North", label: "North" },
            { value: "Central", label: "Central" },
            { value: "West", label: "West" },
          ],
        },
        {
          type: "field",
          id: "stage",
          label: "Stage",
          value: record.stage,
          control: "select",
          options: [
            { value: "Approved", label: "Approved" },
            { value: "In review", label: "In review" },
            { value: "Scheduled", label: "Scheduled" },
            { value: "At risk", label: "At risk" },
          ],
        },
        {
          type: "field",
          id: "annualValue",
          label: "Annual value (USD)",
          value: record.annualValue,
          control: "number",
        },
        {
          type: "field",
          id: "renewalDate",
          label: "Renewal date",
          value: record.renewalDate,
          control: "date",
        },
        {
          type: "field",
          id: "autoRenew",
          label: "Auto-renew enabled",
          value: record.autoRenew,
          control: "checkbox",
        },
        {
          type: "field",
          id: "notes",
          label: "Notes",
          value: record.notes,
          control: "textarea",
          layout: "stacked",
        },
      ],
    },
  ];
}

function toDetailValues(record: RenewalRecord): Record<string, RecordDetailValue> {
  return {
    owner: record.owner,
    region: record.region,
    stage: record.stage,
    annualValue: record.annualValue,
    renewalDate: record.renewalDate,
    autoRenew: record.autoRenew,
    notes: record.notes,
  };
}

function OperationalListWithDrawerDemo() {
  const [records, setRecords] = useState<RenewalRecord[]>(initialRenewals);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [viewState, setViewState] = useState<TableViewState>({
    filters: [],
    sort: { columnId: "annualValue", direction: "descending" },
    visibleColumnIds: ["account", "owner", "region", "stage", "annualValue", "renewalDate"],
  });
  const [activeId, setActiveId] = useState<string | null>("ren-101");
  const [activeTabId, setActiveTabId] = useState("overview");
  const [mode, setMode] = useState<"read" | "edit">("read");
  const [draftValues, setDraftValues] = useState<Record<string, RecordDetailValue>>({});
  const [relationPath, setRelationPath] = useState<string[]>(["ren-101", "acc-acme"]);
  const [nextViewSeq, setNextViewSeq] = useState(1);

  const [viewAdapter] = useState(() =>
    createBrowserTableViewAdapter({
      storage: createMemoryViewStorage(presetViews),
      appScope: "storybook",
      userScope: "operator",
      tableId: "account-renewals",
    }),
  );

  const activeRecord = records.find((item) => item.id === activeId) ?? null;
  const relationRecords = useMemo(() => buildRelationRecords(records), [records]);

  const openRecord = (id: string) => {
    const target = records.find((item) => item.id === id);
    setActiveId(id);
    setMode("read");
    setDraftValues({});
    if (target) {
      setRelationPath([target.id, target.accountId]);
    }
  };

  const columns: OperationalDataTableColumn[] = [
    {
      id: "account",
      label: "Account",
      sortable: true,
      filterType: "text",
      renderCell: (value, row) => (
        <button
          type="button"
          onClick={() => openRecord(row.id)}
          className="font-[var(--font-weight-semibold)] text-[var(--color-action-primary-ink)] underline-offset-2 hover:underline"
        >
          {String(value ?? "")}
        </button>
      ),
    },
    { id: "owner", label: "Owner", sortable: true, filterType: "text" },
    { id: "region", label: "Region", sortable: true, filterType: "text" },
    {
      id: "stage",
      label: "Stage",
      sortable: true,
      filterType: "text",
      renderCell: (value) => {
        const label = String(value ?? "");
        return <Badge tone={stageTone[label] ?? "neutral"}>{label}</Badge>;
      },
    },
    {
      id: "annualValue",
      label: "Annual value",
      align: "right",
      sortable: true,
      filterType: "number",
      renderCell: (value) =>
        typeof value === "number" ? `$${value.toLocaleString("en-US")}` : "Not set",
    },
    { id: "renewalDate", label: "Renewal date", sortable: true, filterType: "text" },
    { id: "autoRenew", label: "Auto-renew", filterType: "boolean" },
  ];

  const searchedRows: OperationalDataTableRow[] = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return records
      .filter((record) => {
        if (!query) return true;
        return `${record.account} ${record.owner} ${record.region} ${record.stage}`
          .toLocaleLowerCase()
          .includes(query);
      })
      .map((record) => ({
        id: record.id,
        values: {
          account: record.account,
          owner: record.owner,
          region: record.region,
          stage: record.stage,
          annualValue: record.annualValue,
          renewalDate: record.renewalDate,
          autoRenew: record.autoRenew,
        },
      }));
  }, [records, searchQuery]);

  const savedValues = activeRecord ? toDetailValues(activeRecord) : {};

  return (
    <>
      <ListWorkspace
        title="Account renewals"
        description="Filter, save views, and inspect or edit renewal records in a non-modal drawer."
        navigation={[
          { id: "renewals", label: "Renewals", href: "#renewals", current: true },
          { id: "projects", label: "Projects", href: "#projects" },
          { id: "reports", label: "Reports", href: "#reports" },
        ]}
        actions={
          <Button
            intent="secondary"
            onClick={() => {
              setSearchQuery("");
              setViewState({
                filters: [],
                sort: { columnId: "annualValue", direction: "descending" },
                visibleColumnIds: [
                  "account",
                  "owner",
                  "region",
                  "stage",
                  "annualValue",
                  "renewalDate",
                ],
              });
            }}
          >
            Reset view
          </Button>
        }
        tableSlot={
          <div className="grid gap-[var(--space-3)]">
            <TableViewManager
              adapter={viewAdapter}
              state={viewState}
              onStateChange={setViewState}
              createId={() => {
                const id = `saved-view-${nextViewSeq}`;
                setNextViewSeq((current) => current + 1);
                return id;
              }}
            />
            <OperationalDataTable
              ariaLabel="Account renewals"
              columns={columns}
              rows={searchedRows}
              filterFields={filterFields}
              requiredColumnIds={["account"]}
              search={{
                value: searchQuery,
                onChange: setSearchQuery,
                placeholder: "Search accounts or owners",
              }}
              selectedRowIds={selectedRowIds}
              onSelectedRowIdsChange={setSelectedRowIds}
              sort={viewState.sort as DataTableSort | null}
              onSortChange={(sort) => setViewState((current) => ({ ...current, sort }))}
              filters={viewState.filters as DataTableFilter[]}
              onFiltersChange={(filters) => setViewState((current) => ({ ...current, filters }))}
              visibleColumnIds={viewState.visibleColumnIds}
              onVisibleColumnIdsChange={(visibleColumnIds) =>
                setViewState((current) => ({ ...current, visibleColumnIds }))
              }
              actions={[
                {
                  id: "inspect",
                  label: "Inspect",
                  onSelect: (row) => openRecord(row.id),
                },
              ]}
            />
          </div>
        }
      />

      <Sheet
        open={Boolean(activeRecord)}
        placement="edge"
        width="640px"
        eyebrow="Renewal record"
        title={activeRecord ? `${activeRecord.account} (${activeRecord.id})` : "Renewal"}
        onClose={() => {
          setActiveId(null);
          setMode("read");
        }}
        footer={
          activeRecord ? (
            <div className="flex flex-wrap items-center justify-between gap-[var(--space-2)]">
              <span className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                {mode === "edit" ? "Unsaved edits stay in draft until saved." : activeRecord.stage}
              </span>
              <div className="flex flex-wrap gap-[var(--space-2)]">
                {mode === "edit" ? (
                  <>
                    <Button
                      intent="secondary"
                      onClick={() => {
                        setDraftValues(savedValues);
                        setMode("read");
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      intent="primary"
                      onClick={() => {
                        setRecords((current) =>
                          current.map((item) =>
                            item.id === activeRecord.id
                              ? {
                                  ...item,
                                  owner: String(draftValues.owner ?? item.owner),
                                  region: String(draftValues.region ?? item.region),
                                  stage: String(draftValues.stage ?? item.stage),
                                  annualValue:
                                    typeof draftValues.annualValue === "number"
                                      ? draftValues.annualValue
                                      : item.annualValue,
                                  renewalDate: String(draftValues.renewalDate ?? item.renewalDate),
                                  autoRenew:
                                    typeof draftValues.autoRenew === "boolean"
                                      ? draftValues.autoRenew
                                      : item.autoRenew,
                                  notes: String(draftValues.notes ?? item.notes),
                                }
                              : item,
                          ),
                        );
                        setMode("read");
                      }}
                    >
                      Save changes
                    </Button>
                  </>
                ) : (
                  <Button
                    intent="secondary"
                    onClick={() => {
                      setDraftValues(savedValues);
                      setActiveTabId("overview");
                      setMode("edit");
                    }}
                  >
                    Edit fields
                  </Button>
                )}
              </div>
            </div>
          ) : undefined
        }
      >
        {activeRecord ? (
          <RecordDetailPanel
            embedded
            title={activeRecord.account}
            mode={mode}
            values={mode === "edit" ? draftValues : savedValues}
            originalValues={savedValues}
            activeTabId={activeTabId}
            onTabChange={setActiveTabId}
            onValueChange={(fieldId, value) =>
              setDraftValues((current) => ({ ...current, [fieldId]: value }))
            }
            onRevertField={(fieldId, originalValue) =>
              setDraftValues((current) => ({ ...current, [fieldId]: originalValue }))
            }
            tabs={[
              {
                id: "overview",
                label: "Overview",
                contentType: "sections",
                sections: detailSectionsForRenewal(activeRecord),
              },
              {
                id: "relations",
                label: "Related records",
                content: (
                  <div className="pt-[var(--space-2)]">
                    <RelationNavigator
                      ariaLabel="Renewal relations"
                      records={relationRecords}
                      rootId={activeRecord.id}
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

export const OperationalListWithDetailDrawer: Story = {
  render: () => <OperationalListWithDrawerDemo />,
};

const snapshotColumns: DataTableColumn[] = [
  { id: "account", label: "Account", format: "text", sortable: true },
  {
    id: "stage",
    label: "Stage",
    format: "badge",
    badgeTones: {
      Approved: "success",
      "In review": "info",
      Scheduled: "neutral",
      "At risk": "warning",
    },
  },
  { id: "region", label: "Region", format: "text" },
  {
    id: "annualValue",
    label: "Annual value",
    format: "currency",
    currency: "USD",
    decimals: 0,
    sortable: true,
  },
  { id: "renewalDate", label: "Renewal date", format: "date" },
];

const snapshotRows: DataTableRow[] = initialRenewals.map((record) => ({
  id: record.id,
  account: record.account,
  stage: record.stage,
  region: record.region,
  annualValue: record.annualValue,
  renewalDate: record.renewalDate,
}));

function SnapshotTableWithDrawerDemo() {
  const [selectedId, setSelectedId] = useState<string>("ren-101");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const selected = initialRenewals.find((item) => item.id === selectedId) ?? initialRenewals[0]!;

  const detailSpec: RecordDetailSpec = {
    title: selected.account,
    subtitle: `${selected.region} region`,
    status: { label: selected.stage, tone: stageTone[selected.stage] ?? "neutral" },
    metadata: [
      { id: "record-id", label: "Record", value: selected.id },
      { id: "owner", label: "Owner", value: selected.owner },
    ],
    sections: [
      {
        id: "terms",
        title: "Summary",
        items: [
          {
            type: "field",
            id: "value",
            label: "Annual value",
            value: `$${selected.annualValue.toLocaleString("en-US")}`,
          },
          { type: "field", id: "date", label: "Renewal date", value: selected.renewalDate },
          { type: "note", id: "notes", title: "Notes", body: selected.notes, tone: "info" },
        ],
      },
    ],
  };

  return (
    <>
      <ListWorkspace
        title="Renewal summary"
        description="Select a row to open its read-only detail snapshot in a non-modal sheet."
        tableSlot={
          <DataTable
            ariaLabel="Renewal summary"
            columns={snapshotColumns}
            rows={snapshotRows}
            footer={[
              {
                id: "total",
                cells: { account: "Total", annualValue: { aggregate: "sum" } },
              },
            ]}
            getRowId={(row) => String(row.id)}
            selectedRowId={selectedId}
            onRowSelect={(rowId) => {
              setSelectedId(rowId);
              setDrawerOpen(true);
            }}
          />
        }
      />
      <Sheet
        open={drawerOpen}
        placement="edge"
        eyebrow="Snapshot"
        title={selected.account}
        onClose={() => setDrawerOpen(false)}
      >
        <RecordDetailComposition spec={{ type: "record_detail", config: detailSpec }} />
      </Sheet>
    </>
  );
}

export const SnapshotTableWithDetailDrawer: Story = {
  render: () => <SnapshotTableWithDrawerDemo />,
};
