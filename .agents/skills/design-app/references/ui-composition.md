# Compose a page with Arrusted UI

Unless noted, import these components from `arrusted/ui`. The starter's global
`app/styles.css` already includes `@import "arrusted/ui/styles.css";`. Reuse the
shared variants and tokens. Put interactive state and callbacks in a client
component within the section.

## Before writing JSX

Check the exports and props in the installed `arrusted/ui` declarations.
Include a short mapping in the plan or prototype brief. For example, use
`KpiCard` for totals, `DataTable` for rows and `RecordDetailPanel` for details.
For each custom control, give one sentence explaining the behavior the shared
components cannot provide. Use semantic HTML for surrounding layout.
In review, compare the actual imports and controls with the plan.

## Choose by task

| Task | Start with |
| --- | --- |
| Compare records | `DataTable` for a list or a one-level grouped report, `OperationalDataTable` for a working table. |
| Filter and return later | `FilterToolbar`, `TableControls`, `TableViewManager`. The app supplies saved-view storage. |
| Work through a queue | `RecordListDetailLayout`, `RecordList`, `RecordDetailPanel`. See the example below. |
| Navigate relationships | `JumpPalette`, `RelatedRecords`, `RelationNavigatorComposition`, `RelationGraph`. Carry the selected day into related reads. |
| Edit many records | Use Canvas for shared staging and Review. For a custom grid, choose the tier for `EditableRowVersionGrid` and connect authorized writes. |
| Move cards between stages | `KanbanBoard` with `onMoveCard`. `applyKanbanMove` updates local state. Persist the change through the app’s write path. |
| Make a decision | `ReviewWorkspace`, `DecisionCard`, `FloatingDecisionBar`. Use `DraftReviewSurface` for Arrusted proposals. |
| Explain a value | `ExplainedValue` for evidence on demand, `ActivityFeedComposition` for a sequence of changes. |
| Explore a measure | `KpiCard`, `BreakdownChart`, `CombinedBarLineChart`, `ScatterChart`, `StackedTimelineChart`. Use the same date and filters for the details. |

For a one-level report, pass detail rows to `DataTable` and set
`groupBy="category"` or `groupBy={(row) => ({ id: row.categoryId, label: row.categoryName })}`.
Use `groupAggregates={{ amount: { aggregate: "sum" } }}` for subtotals and
`footer` for grand totals. Sorting orders rows within each group. Collapsing
groups keeps subtotals and grand totals based on all supplied detail rows.
For bulk controls, pass `groupActionsRef={groups}` with
`const groups = useRef<DataTableGroupActions>(null)` and call
`groups.current?.collapseAll()` or `groups.current?.expandAll()` from the toolbar.
If the app supplies its own subtotal rows, use `isGroupRow` to exclude them
from aggregates. Never present one page as the full total.

For a ratio, supply `groupAggregates={(rows, groupId) => ...}` and return a
map of column IDs to numeric subtotals. Divide the summed inputs and use
`null` when the denominator is zero. Set `sortGroupsBySubtotal` to order
groups too. For a linked chart, use `onRowHover={setHighlightedId}` to
follow pointer and focus on keyed detail rows. Clear the highlight on
`null`. Use `Tooltip` directly on a native trigger inside scrollable tables.
The panel renders outside the scroll region.

Use `GroupedGrid` for nested groups and more advanced reports. `GroupedGrid`
and `bootstrapAdvancedGrid` come from `arrusted/ui/grid-advanced` and require
AG Grid Enterprise.

## Follow a record

Clicking a chart segment for overdue requests should open its filtered list.
Once someone chooses a row, keep a compact label beside the view controls,
such as **North Pier · Building B**. Use the record ID for selection, highlight
the same row on return and preserve filters and scroll position. If the date
changes, refresh the label with fields the reader can see on that day. Clear
unavailable details when the record leaves scope.

## Review records

Use `RecordList` and `RecordListDetailLayout` when each row needs an identity,
secondary context, and status beside the selected record's evidence. Keep
selection in section state so Back can clear it and the detail follows it.

```tsx
"use client";

import { useState } from "react";
import { RecordDetailPanel, RecordList, RecordListDetailLayout, Tag } from "arrusted/ui";
import { sampleRequests } from "./sample-data";

export function RequestReview() {
  const [selectedId, setSelectedId] = useState<string>();
  const selected = sampleRequests.find((request) => request.id === selectedId);

  return (
    <RecordListDetailLayout
      selectedId={selectedId}
      hasSelection={Boolean(selected)}
      onBack={() => setSelectedId(undefined)}
      list={
        <RecordList
          ariaLabel="Requests"
          items={sampleRequests.map(({ id, name, owner, status }) => ({
            id,
            primary: name,
            secondary: owner,
            trailing: <Tag label={status} />,
          }))}
          emptyState="No requests to review."
          selectedId={selectedId}
          onSelect={setSelectedId}
        />
      }
      detail={
        selected ? (
          <RecordDetailPanel title={selected.name} sections={selected.sections} />
        ) : (
          <p>Choose a request to see its details.</p>
        )
      }
    />
  );
}
```

Each sample request has a stable string `id`, `name`, `owner`, `status`, and
`sections` typed as `RecordDetailPanelSectionSpec[]`. For tabular comparison,
use `DataTable` with `columns`, `rows` and a stable `getRowId`. Connect
`selectedRowId` and `onRowSelect` to the same selection state when opening detail.

For searchable reports, use `OperationalDataTable` and list the authorized
`searchableColumnIds` for local search. Omit selection when there are no bulk
actions. Use `filterType: "decimal"` in the column definition for exact decimal
strings, with `formatFilterValue` for display. Keep identifiers as text.

## Proposed changes to a view or form

Use one controlled state for toolbar edits, shortcuts and assistant suggestions.
The app chooses the active view, which fields are allowed now and when to apply
a suggestion. Never take the field definitions or the allowed actions from
the proposal. Describe only fields and options the caller can use.

```ts
import {
  getFilterOperators, prefillSchemaForm, validateFiltersForFields,
  type FilterField, type SchemaFormSpec, type TableViewState,
} from "arrusted/ui";

function describeView(fields: FilterField[]) {
  return {
    actions: ["replace_filters", "clear_filters"],
    fields: fields.map(field => ({ ...field, operators: getFilterOperators(field) })),
  };
}

function replaceFilters(view: TableViewState, fields: FilterField[], input: unknown) {
  try {
    const filters = validateFiltersForFields(input, fields);
    return { ok: true, view: { ...view, filters } } as const;
  } catch (error) {
    return { ok: false, code: "invalid_filters", message: String(error) } as const;
  }
}

function suggestDraft(form: SchemaFormSpec, input: unknown) {
  try {
    return { ok: true, form: prefillSchemaForm(form, input) } as const;
  } catch (error) {
    return { ok: false, code: "invalid_prefill", message: String(error) } as const;
  }
}
```

Give `OperationalDataTable` those same `filterFields` and `view.filters`.
Use `replaceFilters(view, fields, next)` for both `onFiltersChange` and
proposed conditions such as `[{ columnId: "cost", operator: "greater_than", value: 25 }]`.
Set the view only on success. Pass `[]` to clear. This preserves sort and
visible columns. Save separately through the app's saved-view adapter.

For a partial suggestion like `{ quantity: 3 }`, pass the current
`SchemaFormComposition` config to `suggestDraft`. Mark read-only fields
`disabled`. Show the returned config for review. A bad entry rejects the
whole patch. Required and step checks still run on native submission. Never
invoke submit to prefill. Recheck permissions and values on the server at Save.

### Live text requests

Use the packaged inputs below with app-owned async callbacks taking
`(text, signal)`. Key by the current view, permissions and destination so
old replies cannot affect a new context. Change `accessRevision` whenever
permissions or allowed fields change, even within the same view. Send only
permitted fields. Pass the same permitted value options to the preview as
to the table so people can replace suggested choices.
For filters return `{ filters, filterMatch: "all" | "any" }`. Preview chips
are editable before Apply. Use one match choice for the list, preserve it
with saved views and ask about unsupported nested logic. Manual queries
must honor the same choice. For new records return an array of field
patches on Enter or Stage. Render the staged forms with stable keys and
individual edit and discard controls. Keep Save separate.

```tsx
<FilterSuggestionInput key={JSON.stringify([viewId, accessRevision])} label="Describe a filter"
  fields={fields} valueOptions={valueOptions} suggest={suggestFilters}
  onApply={next => setView(current => ({ ...current, ...next }))} />
<OperationalDataTable {...tableProps} filterFields={fields}
  filters={view.filters} filterMatch={view.filterMatch}
  onFiltersChange={filters => setView(current => ({ ...current, filters }))}
  onFilterMatchChange={filterMatch => setView(current => ({ ...current, filterMatch }))} />

<RecordEntryInput key={JSON.stringify([destinationId, accessRevision])} label="Add records"
  template={emptyForm} suggest={suggestRecords}
  onStage={forms => {
    const additions = forms.map(form => ({ id: crypto.randomUUID(), form }));
    setDrafts(current => [...current, ...additions]);
  }} />
```

For **Submit via agent**, connect the corrected forms to one server-side
agent run and one draft as described in the package guide. Recheck the
session, allowed fields and app policy. Keep run identity server-owned.
Plain human form saves do not carry agent credit automatically. Use Canvas
for a shared session that tracks mixed contributions.

## Collect input

Use `SchemaFormComposition` for a structured form. Pass a
`spec={{ type: "schema_form", config: { fields, submitLabel: "Add request" } }}`
and feed values and validation messages back through `fields` after
`onFieldChange`. Wire `onSubmit` to a visible result and supply `onReset` if
you offer a reset. For a sheet footer, set `formId="details"`, omit the built-in
button labels and use `<Button type="submit" form="details">Save</Button>`.
Fields use their IDs as names by default. Pass `required` and numeric `min`,
`max`, `step` to let the browser validate before submit. A required checkbox must
be checked. Use a required choice with an empty initial option when either
Yes or No is a valid answer. For one or two inputs, use `FieldFrame`, `TextField` and
`Button` in a semantic form.

Use `onValueChange` to update state from `TextField`, `TextArea`, `Select`,
`DateField`, `SegmentedControl`, and `PageTabs`. The text fields and select also
accept native React `onChange` handlers from form registration props. For dates,
segments, and tabs, `onChange` is a deprecated alias for the value callback.

## Summarize a workflow

Start with `PageHeader`, a `KpiCard` for each measure the person needs, and a
primary list or `DataTable`. Pair a label with its value, for example
`<KpiCard title="Open requests" value={openRequests.length} />`. Keep counts
and details derived from the same data so a simulated change updates both.

In a prototype, keep rows in `features/<section>/sample-data.ts` and writes in
memory. Label consequential actions as simulated. Connect real reads and
writes through `add-section` after the builder says to implement the workflow.

## Set the reporting context

Put scope that applies to every page, such as the as-of date and owners, in
`AppWorkspace`'s `context`. Keep the values in the app and supply a short
`contextSummary` for the small-screen button that opens the same controls in a
sheet. Controls used by one page stay in that page's `actions`.

```tsx
<AppWorkspace
  title="Holdings"
  navigation={navigation}
  context={
    <AsOfDatePill
      value={asOf}
      onValueChange={setAsOf}
      today={today}
      granularity={granularity}
      onGranularityChange={setGranularity}
      stepping
    />
  }
  contextSummary={periodLabel(asOf, granularity)}
/>
```

Previous steps back through future periods. Next stops at `today()` unless you
set `allowFuture`. Both arrows and the calendar respect `minDate` and `maxDate`.
Set `fiscalYearEndMonth` (1 to 12) for a fiscal year that ends in another month.
Use `periodEnd`, `stepPeriod` and `periodLabel` with the same options for a chart
scrubber.

`AppWorkspace` sets `--app-workspace-header-height` to its header's measured
height. The header scrolls with the page by default. If the app makes it
sticky, place page toolbars with `top: var(--app-workspace-header-height)`.
Give a `Popover` or `DropdownMenu` near the right edge `align="end"`.
