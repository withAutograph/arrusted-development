import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  DataTable,
  DataTableComposition,
  RecordDetailPanel,
  validateDataTableSpec,
  type DataTableColumn,
  type DataTableRow,
} from "../compositions";

const meta = {
  title: "Design System/Compositions/Data Table",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function RecordSelection({ empty = false }: { empty?: boolean }) {
  const [selectedRowId, selectRow] = useState<string>();
  const rows = empty
    ? []
    : [
        { id: "a", name: "Item Alpha", status: "Enabled" },
        { id: "b", name: "Item Beta", status: "Pending" },
      ];
  const selected = rows.find((row) => row.id === selectedRowId);
  return (
    <div className="grid gap-[var(--space-4)]">
      <DataTableComposition
        spec={{
          type: "data_table",
          config: {
            ariaLabel: "Records",
            columns: [
              { id: "name", label: "Name" },
              { id: "status", label: "Status" },
            ],
            rows,
            density: "compact",
            emptyLabel: "No matching records. Clear filters to see all records.",
          },
        }}
        getRowId={(row) => String(row.id)}
        selectedRowId={selectedRowId}
        onRowSelect={selectRow}
      />
      {selected ? (
        <RecordDetailPanel
          title={selected.name}
          onClose={() => selectRow(undefined)}
          sections={[
            {
              id: "overview",
              title: "Overview",
              items: [{ type: "field", id: "status", label: "Status", value: selected.status }],
            },
          ]}
        />
      ) : (
        <p>Select a record to see its details.</p>
      )}
    </div>
  );
}

const formatsSpec = {
  type: "data_table" as const,
  description: "Every column format, with one empty value in each typed column.",
  config: {
    caption: "Acme items",
    columns: [
      { id: "item", label: "Item", format: "text" },
      {
        id: "status",
        label: "Status",
        format: "badge",
        badgeTones: { Active: "success", Pending: "warning", Blocked: "danger", Draft: "info" },
      },
      { id: "units", label: "Units", format: "number" },
      { id: "amount", label: "Amount", format: "currency", currency: "USD" },
      { id: "change", label: "Change", format: "percent", signed: true },
      { id: "updated", label: "Updated", format: "date" },
      { id: "record", label: "Record", format: "link" },
    ],
    rows: [
      {
        id: "alpha",
        item: "Item Alpha",
        status: "Active",
        units: 1240,
        amount: 18250.5,
        change: 0.124,
        updated: "2026-09-12",
        record: { label: "ACM-1001", href: "#alpha" },
      },
      {
        id: "beta",
        item: "Item Beta",
        status: "Pending",
        units: 86,
        amount: 940,
        change: -0.031,
        updated: "2026-08-30",
        record: { label: "ACM-1002", href: "#beta" },
      },
      {
        id: "gamma",
        item: "Item Gamma",
        status: "Blocked",
        units: null,
        amount: 102400,
        change: 0,
        updated: null,
        record: { label: "ACM-1003", href: "#gamma" },
      },
      {
        id: "delta",
        item: "Item Delta",
        status: "Draft",
        units: 3,
        amount: null,
        change: null,
        updated: "2026-07-01",
        record: null,
      },
    ],
  },
};

const budgetColumns: DataTableColumn[] = [
  { id: "group", label: "Group", format: "text", sortable: true },
  { id: "items", label: "Items", format: "number", sortable: true },
  {
    id: "budget",
    label: "Budget",
    format: "currency",
    currency: "USD",
    decimals: 0,
    sortable: true,
  },
  { id: "spent", label: "Spent", format: "currency", currency: "USD", decimals: 0 },
  { id: "used", label: "Used", format: "percent" },
];

const budgetRows: DataTableRow[] = [
  { id: "a", group: "Group A", items: 42, budget: 120000, spent: 98400, used: 0.82 },
  { id: "b", group: "Group B", items: 18, budget: 64000, spent: 66100, used: 1.033 },
  { id: "c", group: "Group C", items: 7, budget: 22500, spent: 9300, used: 0.413 },
  { id: "d", group: "Group D", items: 31, budget: 88000, spent: 71250, used: 0.81 },
];

export const SelectionAndDetail: Story = { render: () => <RecordSelection /> };
export const Empty: Story = { render: () => <RecordSelection empty /> };

export const ReportFormats: Story = {
  render: () => (
    <DataTableComposition
      spec={{ ...formatsSpec, config: validateDataTableSpec(formatsSpec.config) }}
    />
  ),
};

export const ReportTotalsAndSort: Story = {
  render: () => (
    <DataTable
      caption="Budget by group"
      description="Totals sum the rows. Select a header to sort."
      defaultSort={{ columnId: "budget", direction: "descending" }}
      columns={budgetColumns}
      rows={budgetRows}
      footer={[
        {
          id: "total",
          cells: {
            group: "Total",
            items: { aggregate: "sum" },
            budget: { aggregate: "sum" },
            spent: { aggregate: "sum" },
          },
        },
        { id: "average", cells: { group: "Average", used: { aggregate: "average" } } },
      ]}
    />
  ),
};
