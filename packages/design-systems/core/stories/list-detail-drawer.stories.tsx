import { useMemo, useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { useRecordDetailEditor } from "../../../modules/record-detail";
import { Badge, Button, Sheet } from "../components";
import {
  ListWorkspace,
  OperationalDataTable,
  RecordDetailPanel,
  RelationNavigator,
  TableViewManager,
  type DataTableFilter,
  type DataTableSort,
  type FilterField,
  type OperationalDataTableColumn,
  type OperationalDataTableRow,
  type RecordDetailPanelSectionSpec,
  type RecordDetailValue,
  type RelationRecord,
  type SavedTableView,
  type TableViewAdapter,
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
  account: string;
  owner: string;
  region: string;
  stage: string;
  annualValue: number;
  renewalDate: string;
  autoRenew: boolean;
};

const initialRenewals: RenewalRecord[] = [
  {
    id: "ren-101",
    accountId: "acc-acme",
    projectId: "proj-atlas",
    account: "Acme",
    owner: "Casey",
    region: "North",
    stage: "In review",
    annualValue: 120_000,
    renewalDate: "2026-11-15",
    autoRenew: true,
  },
  {
    id: "ren-102",
    accountId: "acc-beta",
    projectId: "proj-beacon",
    account: "Beta Corp",
    owner: "Morgan",
    region: "Central",
    stage: "Scheduled",
    annualValue: 84_000,
    renewalDate: "2026-12-01",
    autoRenew: false,
  },
  {
    id: "ren-103",
    accountId: "acc-delta",
    projectId: "proj-crest",
    account: "Delta Systems",
    owner: "Avery",
    region: "West",
    stage: "Approved",
    annualValue: 165_000,
    renewalDate: "2026-10-20",
    autoRenew: true,
  },
];

const stageTone: Record<string, "info" | "success" | "warning" | "neutral"> = {
  Approved: "success",
  "In review": "info",
  Scheduled: "neutral",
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
  { id: "annualValue", label: "Annual value", type: "number" },
  { id: "autoRenew", label: "Auto-renew", type: "boolean" },
];

const initialSavedViews: SavedTableView[] = [
  {
    id: "view-review",
    name: "In review",
    state: {
      filters: [{ columnId: "owner", operator: "in", value: ["Casey", "Morgan"] }],
      sort: { columnId: "annualValue", direction: "descending" },
      visibleColumnIds: ["account", "owner", "stage", "annualValue", "renewalDate"],
    },
  },
];

function createInMemoryViewAdapter(seed: readonly SavedTableView[]): TableViewAdapter {
  let saved = [...seed];
  return {
    list: async () => saved,
    save: async (view) => {
      saved = [...saved.filter((item) => item.id !== view.id), view];
    },
    rename: async (id, name) => {
      saved = saved.map((item) => (item.id === id ? { ...item, name } : item));
    },
    delete: async (id) => {
      saved = saved.filter((item) => item.id !== id);
    },
  };
}

function buildRelationRecords(records: readonly RenewalRecord[]): RelationRecord[] {
  return [
    ...records.map((record) => ({
      id: record.id,
      type: "Renewal",
      title: `${record.account} renewal`,
      subtitle: record.renewalDate,
      fields: [
        { label: "Owner", value: record.owner },
        { label: "Stage", value: record.stage },
      ],
      relations: [
        { name: "Account", recordIds: [record.accountId] },
        { name: "Project", recordIds: [record.projectId] },
      ],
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
      id: "proj-atlas",
      type: "Project",
      title: "Project Atlas",
      fields: [{ label: "Lead", value: "Casey" }],
      relations: [{ name: "Renewals", recordIds: ["ren-101"] }],
    },
    {
      id: "proj-beacon",
      type: "Project",
      title: "Project Beacon",
      fields: [{ label: "Lead", value: "Morgan" }],
      relations: [{ name: "Renewals", recordIds: ["ren-102"] }],
    },
    {
      id: "proj-crest",
      type: "Project",
      title: "Project Crest",
      fields: [{ label: "Lead", value: "Avery" }],
      relations: [{ name: "Renewals", recordIds: ["ren-103"] }],
    },
  ];
}

function detailSections(record: RenewalRecord): RecordDetailPanelSectionSpec[] {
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
          id: "stage",
          label: "Stage",
          value: record.stage,
          control: "select",
          options: [
            { value: "Approved", label: "Approved" },
            { value: "In review", label: "In review" },
            { value: "Scheduled", label: "Scheduled" },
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
          id: "autoRenew",
          label: "Auto-renew enabled",
          value: record.autoRenew,
          control: "checkbox",
        },
      ],
    },
  ];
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
  const [relationPath, setRelationPath] = useState<string[]>(["ren-101", "acc-acme"]);
  const nextViewSeq = useRef(1);
  const [viewAdapter] = useState(() => createInMemoryViewAdapter(initialSavedViews));

  const activeRecord = records.find((item) => item.id === activeId) ?? null;
  const relationRecords = useMemo(() => buildRelationRecords(records), [records]);

  const controlledValues = useMemo<Record<string, RecordDetailValue>>(
    () =>
      activeRecord
        ? {
            owner: activeRecord.owner,
            stage: activeRecord.stage,
            annualValue: activeRecord.annualValue,
            autoRenew: activeRecord.autoRenew,
          }
        : {},
    [activeRecord],
  );

  const editor = useRecordDetailEditor({
    recordKey: activeRecord?.id ?? "closed",
    values: controlledValues,
    onSave: (draft) => {
      const nextAnnual = Number(draft.annualValue);
      if (!Number.isFinite(nextAnnual) || nextAnnual <= 0) {
        return {
          status: "invalid",
          fieldErrors: { annualValue: "Enter a positive annual value." },
        };
      }
      const saved: Record<string, RecordDetailValue> = {
        owner: String(draft.owner ?? ""),
        stage: String(draft.stage ?? ""),
        annualValue: nextAnnual,
        autoRenew: Boolean(draft.autoRenew),
      };
      if (activeRecord) {
        setRecords((current) =>
          current.map((item) =>
            item.id === activeRecord.id
              ? {
                  ...item,
                  owner: String(saved.owner),
                  stage: String(saved.stage),
                  annualValue: nextAnnual,
                  autoRenew: Boolean(saved.autoRenew),
                }
              : item,
          ),
        );
      }
      return { status: "saved", values: saved };
    },
  });

  const openRecord = (id: string) => {
    const target = records.find((item) => item.id === id);
    setActiveId(id);
    if (target) setRelationPath([target.id, target.accountId]);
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

  const rows: OperationalDataTableRow[] = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return records
      .filter(
        (record) =>
          !query ||
          `${record.account} ${record.owner} ${record.region}`.toLocaleLowerCase().includes(query),
      )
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

  return (
    <>
      <ListWorkspace
        title="Account renewals"
        description="Filter, save views, and inspect or edit records in a non-modal drawer."
        tableSlot={
          <div className="grid gap-[var(--space-3)]">
            <TableViewManager
              adapter={viewAdapter}
              state={viewState}
              onStateChange={setViewState}
              createId={() => `saved-view-${nextViewSeq.current++}`}
            />
            <OperationalDataTable
              ariaLabel="Account renewals"
              columns={columns}
              rows={rows}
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
              filterMatch={viewState.filterMatch}
              onFilterMatchChange={(filterMatch) =>
                setViewState((current) => ({ ...current, filterMatch }))
              }
              onFiltersChange={(filters) => setViewState((current) => ({ ...current, filters }))}
              visibleColumnIds={viewState.visibleColumnIds}
              onVisibleColumnIdsChange={(visibleColumnIds) =>
                setViewState((current) => ({ ...current, visibleColumnIds }))
              }
              actions={[{ id: "inspect", label: "Inspect", onSelect: (row) => openRecord(row.id) }]}
            />
          </div>
        }
      />

      <Sheet
        open={Boolean(activeRecord)}
        placement="edge"
        width="620px"
        eyebrow="Renewal record"
        title={activeRecord ? `${activeRecord.account} (${activeRecord.id})` : "Renewal"}
        onClose={() => {
          editor.cancel();
          setActiveId(null);
        }}
        footer={
          activeRecord ? (
            <div className="flex flex-wrap justify-end gap-[var(--space-2)]">
              {editor.mode === "edit" ? (
                <>
                  <Button intent="secondary" onClick={editor.cancel}>
                    Cancel
                  </Button>
                  <Button
                    intent="primary"
                    loading={editor.status === "saving"}
                    disabled={!editor.isDirty}
                    onClick={() => void editor.save()}
                  >
                    Save changes
                  </Button>
                </>
              ) : (
                <Button
                  intent="secondary"
                  onClick={() => {
                    setActiveTabId("overview");
                    editor.beginEdit();
                  }}
                >
                  Edit fields
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {activeRecord ? (
          <RecordDetailPanel
            embedded
            title={activeRecord.account}
            mode={editor.mode}
            values={editor.values}
            originalValues={editor.originalValues}
            errors={editor.fieldErrors}
            activeTabId={activeTabId}
            onTabChange={setActiveTabId}
            onValueChange={editor.setValue}
            onRevertField={(fieldId) => editor.revertField(fieldId)}
            tabs={[
              {
                id: "overview",
                label: "Overview",
                contentType: "sections",
                sections: detailSections(activeRecord),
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
