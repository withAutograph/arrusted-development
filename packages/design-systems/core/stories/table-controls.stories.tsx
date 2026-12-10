import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { Button } from "../components";
import {
  OperationalDataTable,
  type DataTableFilter,
  type DataTableSort,
  type OperationalDataTableColumn,
  type OperationalDataTableRow,
} from "../compositions";

const columns: OperationalDataTableColumn[] = [
  {
    id: "vendor",
    label: "Vendor",
    description: "Vendor display name",
    filterType: "text",
    sortable: true,
  },
  { id: "owner", label: "Owner", description: "Account owner", filterType: "text", sortable: true },
  { id: "status", label: "Status", filterType: "text", sortable: true },
  {
    id: "spend",
    label: "Spend",
    description: "Current period",
    filterType: "number",
    renderCell: (value) =>
      typeof value === "number"
        ? new Intl.NumberFormat("en-US", {
            style: "currency",
            currency: "USD",
            maximumFractionDigits: 0,
          }).format(value)
        : String(value ?? ""),
    sortable: true,
    align: "right",
  },
];

const rows: OperationalDataTableRow[] = [
  {
    id: "atlas",
    values: { vendor: "Atlas Works", owner: "Morgan", status: "Review", spend: 1200 },
  },
  { id: "river", values: { vendor: "River Labs", owner: "Avery", status: "Ready", spend: 840 } },
  { id: "cedar", values: { vendor: "Cedar GmbH", owner: "Morgan", status: "Draft", spend: 420 } },
];

function ControlledWorkspace() {
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<DataTableFilter[]>([]);
  const [sort, setSort] = useState<DataTableSort | null>(null);
  const [visibleColumnIds, setVisibleColumnIds] = useState(columns.map((column) => column.id));
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const searchedRows = rows.filter((row) =>
    String(row.values.vendor).toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );

  return (
    <main className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)] text-[var(--color-text-primary)]">
      <div className="mx-auto grid max-w-[1200px] gap-[var(--space-4)]">
        <header>
          <h1 className="m-0 text-[length:var(--text-display-sm)]">Vendor records</h1>
          <p className="text-[var(--color-text-muted)]">
            Search, filter, and choose the columns you need.
          </p>
        </header>
        <OperationalDataTable
          ariaLabel="Vendor records"
          columns={columns}
          rows={searchedRows}
          selectedRowIds={selectedRowIds}
          onSelectedRowIdsChange={setSelectedRowIds}
          sort={sort}
          onSortChange={setSort}
          filters={filters}
          onFiltersChange={setFilters}
          visibleColumnIds={visibleColumnIds}
          onVisibleColumnIdsChange={setVisibleColumnIds}
          requiredColumnIds={["vendor"]}
          search={{ value: query, onChange: setQuery, placeholder: "Search vendors" }}
          viewSlot={
            <span className="text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)] text-[var(--color-text-primary)]">
              All vendors
            </span>
          }
          toolbarActionSlot={
            <Button
              size="sm"
              onClick={() => setMessage(`Host exports ${selectedRowIds.length} selected rows.`)}
            >
              Export
            </Button>
          }
        />
        {message ? <p role="status">{message}</p> : null}
      </div>
    </main>
  );
}

const meta = {
  title: "Design System/Compositions/Table Controls",
  component: ControlledWorkspace,
} satisfies Meta<typeof ControlledWorkspace>;
export default meta;
type Story = StoryObj<typeof meta>;
export const ControlledTable: Story = {};
