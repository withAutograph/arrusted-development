import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  ReadOnlyTable,
  ReadOnlyTableComposition,
  type ReadOnlyTableColumn,
  type ReadOnlyTableRowSpec,
} from "../compositions/ReadOnlyTable";
import { validateReadOnlyTableSpec } from "../compositions/ReadOnlyTable.validation";

const meta = {
  title: "Design System/Compositions/Read-only table",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-4)] text-[var(--color-text-primary)] sm:p-[var(--space-6)]">
        <div className="mx-auto max-w-[1100px]">
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/** A JSON spec, shaped the way an agent writes it. */
const formatsSpec = {
  type: "read_only_table" as const,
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
        values: {
          item: "Item Alpha",
          status: "Active",
          units: 1240,
          amount: 18250.5,
          change: 0.124,
          updated: "2026-09-12",
          record: { label: "ACM-1001", href: "#alpha" },
        },
      },
      {
        id: "beta",
        values: {
          item: "Item Beta",
          status: "Pending",
          units: 86,
          amount: 940,
          change: -0.031,
          updated: "2026-08-30",
          record: { label: "ACM-1002", href: "#beta" },
        },
      },
      {
        id: "gamma",
        values: {
          item: "Item Gamma",
          status: "Blocked",
          units: null,
          amount: 102400,
          change: 0,
          updated: null,
          record: { label: "ACM-1003", href: "#gamma" },
        },
      },
      {
        id: "delta",
        values: {
          item: "Item Delta",
          status: "Draft",
          units: 3,
          amount: null,
          change: null,
          updated: "2026-07-01",
          record: null,
        },
      },
    ],
  },
};

export const Formats: Story = {
  render: () => (
    <ReadOnlyTableComposition
      spec={{ ...formatsSpec, config: validateReadOnlyTableSpec(formatsSpec.config) }}
    />
  ),
};

const budgetColumns: ReadOnlyTableColumn[] = [
  { id: "group", label: "Group", format: "text" },
  { id: "items", label: "Items", format: "number" },
  { id: "budget", label: "Budget", format: "currency", currency: "USD", decimals: 0 },
  { id: "spent", label: "Spent", format: "currency", currency: "USD", decimals: 0 },
  { id: "used", label: "Used", format: "percent" },
];

const budgetRows: ReadOnlyTableRowSpec[] = [
  { id: "a", values: { group: "Group A", items: 42, budget: 120000, spent: 98400, used: 0.82 } },
  { id: "b", values: { group: "Group B", items: 18, budget: 64000, spent: 66100, used: 1.033 } },
  { id: "c", values: { group: "Group C", items: 7, budget: 22500, spent: 9300, used: 0.413 } },
  { id: "d", values: { group: "Group D", items: 31, budget: 88000, spent: 71250, used: 0.81 } },
];

export const FooterTotals: Story = {
  render: () => (
    <ReadOnlyTable
      caption="Budget by group"
      description="Totals sum the rows. The last line averages the used share."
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

export const Compact: Story = {
  render: () => (
    <ReadOnlyTable
      caption="Budget by group"
      density="compact"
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
      ]}
    />
  ),
};

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const names = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta", "Iota"];

const wideColumns: ReadOnlyTableColumn[] = [
  { id: "item", label: "Item", format: "text" },
  ...months.map((month): ReadOnlyTableColumn => ({
    id: month.toLowerCase(),
    label: month,
    format: "currency",
    currency: "USD",
    decimals: 0,
  })),
  { id: "year", label: "Full year", format: "currency", currency: "USD", decimals: 0 },
];

const wideRows: ReadOnlyTableRowSpec[] = Array.from({ length: 18 }, (_, rowIndex) => {
  const values: ReadOnlyTableRowSpec["values"] = {
    item: `Item ${names[rowIndex % names.length]} ${Math.floor(rowIndex / names.length) + 1}`,
  };
  let year = 0;
  months.forEach((month, monthIndex) => {
    const amount = 4000 + ((rowIndex * 7919 + monthIndex * 1543) % 9000);
    values[month.toLowerCase()] = amount;
    year += amount;
  });
  values.year = year;
  return { id: `row-${rowIndex}`, values };
});

export const StickyFirstColumn: Story = {
  render: () => (
    <ReadOnlyTable
      caption="Monthly spend by item"
      description="Scroll sideways. The item column and the header stay in view."
      stickyFirstColumn
      stickyHeader
      columns={wideColumns}
      rows={wideRows}
      footer={[
        {
          id: "total",
          cells: Object.fromEntries([
            ["item", "Total"],
            ...[...months.map((month) => month.toLowerCase()), "year"].map((id) => [
              id,
              { aggregate: "sum" as const },
            ]),
          ]),
        },
      ]}
    />
  ),
};

export const Sortable: Story = {
  render: () => (
    <ReadOnlyTable
      caption="Acme items"
      description="Select a column header to sort. Empty values stay at the bottom."
      defaultSort={{ columnId: "amount", direction: "descending" }}
      columns={[
        { id: "item", label: "Item", format: "text", sortable: true },
        { id: "group", label: "Group", format: "text", sortable: true },
        { id: "amount", label: "Amount", format: "currency", currency: "USD", sortable: true },
        { id: "updated", label: "Updated", format: "date", sortable: true },
        { id: "note", label: "Note", format: "text", wrap: true },
      ]}
      rows={[
        {
          id: "1",
          values: {
            item: "Item Alpha",
            group: "Group B",
            amount: 18250.5,
            updated: "2026-09-12",
            note: "Renewal due next quarter.",
          },
        },
        {
          id: "2",
          values: {
            item: "Item Beta",
            group: "Group A",
            amount: 940,
            updated: "2026-08-30",
            note: null,
          },
        },
        {
          id: "3",
          values: {
            item: "Item Gamma",
            group: "Group C",
            amount: null,
            updated: "2026-09-01",
            note: "Awaiting a quote from Beta Corp.",
          },
        },
        {
          id: "4",
          values: {
            item: "Item Delta",
            group: "Group A",
            amount: 102400,
            updated: null,
            note: null,
          },
        },
        {
          id: "5",
          values: {
            item: "Item Epsilon",
            group: "Group B",
            amount: 5120,
            updated: "2026-06-18",
            note: "Moved from Group A.",
          },
        },
      ]}
    />
  ),
};

export const Empty: Story = {
  render: () => (
    <ReadOnlyTable
      caption="Acme items"
      columns={budgetColumns}
      rows={[]}
      emptyTitle="No items in this period"
      emptyDescription="Items appear here after the first import for Acme."
    />
  ),
};
