import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import {
  OperationalDataTable,
  type DataTableFilter,
  type DataTableSort,
} from "../compositions/DataTable";
import { TableViewManager } from "../compositions/TableViewManager";
import { createBrowserTableViewAdapter, type TableViewState } from "../compositions/TableView";

const meta = {
  title: "Compositions/Operational Table Views",
  component: OperationalTableViewsStory,
} satisfies Meta<typeof OperationalTableViewsStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ControlledOperationsAndBrowserPreferences: Story = {};

function OperationalTableViewsStory() {
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [openedRowId, setOpenedRowId] = useState<string | null>(null);
  const [state, setState] = useState<TableViewState>({
    filters: [],
    sort: null,
    visibleColumnIds: ["name", "group", "active"],
  });
  const [adapter] = useState(() =>
    createBrowserTableViewAdapter({
      storage: window.localStorage,
      appScope: "storybook",
      userScope: "storybook-user",
      tableId: "operational-example",
    }),
  );
  return (
    <div className="flex flex-col gap-[var(--space-4)] p-[var(--space-6)]">
      <TableViewManager
        adapter={adapter}
        state={state}
        onStateChange={setState}
        createId={() => crypto.randomUUID()}
      />
      <OperationalDataTable
        ariaLabel="Items"
        columns={[
          { id: "name", label: "Name", sortable: true, filterType: "text" },
          { id: "group", label: "Group", sortable: true, filterType: "text" },
          { id: "active", label: "Active", filterType: "boolean" },
        ]}
        rows={[
          { id: "item-1", values: { name: "Item Alpha", group: "Group A", active: true } },
          { id: "item-2", values: { name: "Item Beta", group: "Group B", active: false } },
        ]}
        selectedRowIds={selectedRowIds}
        onSelectedRowIdsChange={setSelectedRowIds}
        sort={state.sort as DataTableSort | null}
        onSortChange={(sort) => setState((current) => ({ ...current, sort }))}
        filters={state.filters as DataTableFilter[]}
        filterMatch={state.filterMatch}
        onFilterMatchChange={(filterMatch) => setState((current) => ({ ...current, filterMatch }))}
        onFiltersChange={(filters) => setState((current) => ({ ...current, filters }))}
        visibleColumnIds={state.visibleColumnIds}
        onVisibleColumnIdsChange={(visibleColumnIds) =>
          setState((current) => ({ ...current, visibleColumnIds }))
        }
        actions={[{ id: "open", label: "Open", onSelect: (row) => setOpenedRowId(row.id) }]}
      />
      {openedRowId ? <p role="status">Opened row: {openedRowId}</p> : null}
    </div>
  );
}
