# Table controls

Use `TableControls` when an app composes its own table. `OperationalDataTable` already includes it.
Open Storybook story `design-system-compositions-table-controls--controlled-table`.

The control groups a filter button, an optional search, a view slot, an action slot, and a column button.
The column panel uses shared buttons, fields, checkboxes, borders, and radius tokens.
It supports search, a visible count, Show all columns, and required columns.
It keeps one column visible when the host supplies a valid initial selection.

```tsx
import { OperationalDataTable } from "arrusted/ui";

<OperationalDataTable
  ariaLabel="Vendors"
  columns={columns}
  rows={rows}
  filters={filters}
  onFiltersChange={setFilters}
  sort={sort}
  onSortChange={setSort}
  visibleColumnIds={visibleColumnIds}
  onVisibleColumnIdsChange={setVisibleColumnIds}
  requiredColumnIds={["vendor"]}
  search={{ value: query, onChange: setQuery, placeholder: "Search vendors" }}
  searchableColumnIds={["vendor"]}
  viewSlot={<SavedViewMenu />}
  toolbarActionSlot={<ExportButton />}
/>;
```

Pass both `selectedRowIds` and `onSelectedRowIdsChange` to add the selection column.
Select-all changes selection for the displayed rows and retains selection for hidden rows.

The host owns the search query. In local mode, `searchableColumnIds` enables a case-insensitive
substring match on those columns' raw values. Search ignores surrounding whitespace and applies
alongside the active filter conditions before sorting. Omit the field list for host-managed search
or use `filteringMode="manual"` when the host supplies searched, filtered, and sorted rows.

Use `filterType: "decimal"` for a column of plain decimal strings such as `"9007199254740992.001"`.
Local sorting and conditions compare those values exactly. Decimal thresholds and value choices
keep their original string values in saved views. On `"decimal"` and `"number"` columns,
`formatFilterValue` can format labels for choices and condition summaries. For example, use an
`Intl.NumberFormat` configured for USD and pass its `format` function. Cell formatting continues
to use `renderCell`.

The host supplies authorized column IDs and labels. It also decides which columns must remain visible.
Persist `visibleColumnIds` with saved views when the app offers them.
Pass trusted React slots for saved views and actions. Keep write and export permissions in the host.
