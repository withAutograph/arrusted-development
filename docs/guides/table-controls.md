# Table controls

Use `TableControls` when an app composes its own table. `OperationalDataTable` already includes it.
Open Storybook story `design-system-compositions-table-controls--controlled-table`.

The control groups a filter button, an optional host search, a view slot, an action slot, and a column button.
The column panel uses shared buttons, fields, checkboxes, borders, and radius tokens.
It supports search, a visible count, Show all columns, and required columns.
It keeps one column visible when the host supplies a valid initial selection.

```tsx
import { OperationalDataTable } from "@autograph/compositions";

<OperationalDataTable
  ariaLabel="Vendors"
  columns={columns}
  rows={visibleRows}
  filters={filters}
  onFiltersChange={setFilters}
  sort={sort}
  onSortChange={setSort}
  visibleColumnIds={visibleColumnIds}
  onVisibleColumnIdsChange={setVisibleColumnIds}
  selectedRowIds={selectedRowIds}
  onSelectedRowIdsChange={setSelectedRowIds}
  requiredColumnIds={["vendor"]}
  search={{ value: query, onChange: setQuery, placeholder: "Search vendors" }}
  viewSlot={<SavedViewMenu />}
  toolbarActionSlot={<ExportButton />}
/>;
```

The host owns the search query and supplies matching rows. The control does not query data.
Use `filteringMode="manual"` when the host applies filters and sort on the server.
The host supplies authorized column IDs and labels. It also decides which columns must remain visible.
Persist `visibleColumnIds` with saved views when the app offers them.
Pass trusted React slots for saved views and actions. Keep write and export permissions in the host.
