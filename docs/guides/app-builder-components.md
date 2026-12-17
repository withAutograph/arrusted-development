# Compose an app with the component kit

## Choose a page or data surface

Import shared UI from `arrusted/ui` (or `@autograph/components` and
`@autograph/compositions` inside the monorepo), record-editing state from
`@modules/record-detail`, grouped enterprise grids from `arrusted/ui/grid-advanced`,
and interactive Canvas workspaces from `arrusted/canvas`. Packaged `arrusted/ui`
and `arrusted/canvas` entrypoints keep optional commercial enterprise modules
out of the base bundle; community charts (`breakdown`, `donut`,
`stacked_timeline`, `combined`, `scatter`) work out of the box via MIT
`ag-charts-community`, while enterprise chart families (`heatmap`,
`range_marker`, `waterfall`) are enabled by calling `bootstrapAdvancedCharts`
from `arrusted/canvas/charts-advanced` with a license key. Custom pages
participate in the One App, Two Doors model by sharing the same generated
operations, domain MCP tools, and bookmarkable deep links into each view.

| User task                       | Surface or composition                       | Host responsibility                                             |
| ------------------------------- | -------------------------------------------- | --------------------------------------------------------------- |
| Browse records                  | `ListWorkspace`                              | Supply data, selection, table or `tableSlot`, and actions       |
| Filter, sort, and pick columns  | `OperationalDataTable`, `TableControls`      | Own controlled filter, sort, search, and visible-column state   |
| Save per-user table preferences | `TableViewManager`                           | Supply a `TableViewAdapter` and apply selected `TableViewState` |
| Group rows with subtotals       | `GroupedGrid` (`arrusted/ui/grid-advanced`) | Call `bootstrapAdvancedGrid()` once and supply `groupBy` specs  |
| Review a queue of records       | `ReviewWorkspace`                            | Change the selected item and handle review decisions            |
| Inspect or edit one record      | `RecordDetailPanel`, `useRecordDetailEditor` | Own reads, validation, conflict handling, and persistence       |
| Traverse linked records         | `RelationNavigator`                          | Supply authorized record nodes and control `path` state         |
| Monitor metrics                 | `DashboardWorkspace`                         | Supply normalized KPI, chart, and table or section specs        |
| Lay out a summary page          | `page_sections`                              | Supply validated content block specs                            |
| Track a pipeline                | `KanbanBoard`, `kanban_board`                | Apply each `onMoveCard` move (for example `applyKanbanMove`)    |
| Edit a document                 | `RichTextEditor`                             | Own Markdown state, baseline tracking, and persistence          |
| Read a document (SSR-capable)   | `MarkdownDocument`, `DocumentView`           | Supply supported Markdown content, metadata, and signatures     |
| Open or preview a PDF           | `DocumentCard`                               | Supply authorized open/download handlers or preview URLs        |
| Fill a document template        | `DocumentGenerator`, `document_generator`    | Handle host actions and store the merged Markdown               |
| Quick-jump or Spotlight search  | `CommandSurface` (`⌘K`)                      | Supply local items with optional inline previews or `onSubmitQuery` |

Use `RecordDetailComposition` (or `RecordDetailPanel` via `detailSlot`) inside
`ReviewWorkspace`, which composes `RecordListDetailLayout` for side-by-side
desktop review and narrow-viewport `Back` navigation.
`DashboardWorkspace` composes `PageSections` directly inside workspace chrome
(pass `sections` for arbitrary content blocks or the `kpis`, `charts`, and
`table` shorthand); use `page_sections` when embedding a section grid without
workspace page chrome, and use `KpiCardGrid` when placing custom `KpiCard`
elements outside `kpi_strip` (cards auto-fit cleanly across desktop grid columns).

## Discover validated examples

```tsx
import { compositionRegistry } from "@autograph/compositions";

const entry = compositionRegistry.catalog().find((item) => item.type === "list_workspace");
if (!entry?.example) throw new Error("Missing list workspace example");
const page = compositionRegistry.render(entry.example, "agent");
```

Catalog examples are serializable snapshots covering `activity_feed`, `banner`,
`chart`, `dashboard_workspace`, `data_table`, `description_list`, `document`,
`document_generator`, `empty_state`, `filter_summary`, `kanban_board`,
`kpi_strip`, `list_workspace`, `page_sections`, `record_detail`,
`relation_navigator`, `review_workspace`, `schema_form`, and `step_rail`.
Validate generated specs through the registry before rendering. Keep callbacks
and React slots in trusted app code. The host resolves record identifiers into
authorized operations.

## Build tables, filters, saved views, and grouped grids

Choose the table surface that matches the level of interactivity:

1. **Snapshot and report tables (`DataTable` / `data_table`):**
   - Columns support typed `format` values: `text`, `number`, `currency` (requires ISO 4217 `currency`), `percent` (`percentBasis` defaults to `"fraction"`, or `"hundred"` when `12.5` means `12.5%`), `date` (ISO calendar date), `badge` (with `badgeTones`), and `link` (relative path or `https` URL).
   - Pass `footer` rows with fixed labels/numbers or `{ aggregate: "sum" | "avg" | "min" | "max" | "count" }` to compute column totals.
   - Enable `sortable` on columns for client sort (or control `sort` / `onSortChange`), and use `stickyHeader` or `stickyFirstColumn` on dense report tables.
2. **Controlled operational lists (`OperationalDataTable` and `TableControls`):**
   - `OperationalDataTable` pairs multi-row selection (`selectedRowIds`), sorting (`sort`), filtering (`filters`), column visibility (`visibleColumnIds`), search (`search`), and row `actions` with built-in `TableControls`. Set `filteringMode="manual"` when the server executes filters and sorts.
   - Use standalone `TableControls` (which composes `FilterToolbar` and `ColumnVisibilityControl`) when wiring custom toolbar slots around `DataTable` or another list view. Pass `requiredColumnIds` so primary identifier columns stay visible.
3. **Structured filters (`FilterToolbar` and `filter_summary`):**
   - Declare `FilterField` items (`text`, `number`, or `boolean`) with optional `priority` ordering and `options` for searchable multi-select `in` checklists.
   - Use `FilterSpecComposition` (`type: "filter_summary"`) to render a validated, read-only summary of active filters from JSON, or `FilterSpecAdapter` when binding `onFiltersChange` in trusted host code.
4. **Saved table views (`TableViewManager`):**
   - Pass a `TableViewAdapter` (`list`, `save`, `rename`, `delete`), current `TableViewState` (`filters`, `sort`, `visibleColumnIds`), and `onStateChange`.
   - `createBrowserTableViewAdapter({ storage, appScope, userScope, tableId })` stores per-device preferences in browser storage; pass a host API adapter when views are shared on the server.
5. **Grouped analytical grids (`GroupedGrid` from `arrusted/ui/grid-advanced`):**
   - Import `bootstrapAdvancedGrid` and `GroupedGrid` (or `registerGroupedGridComposition`) from `arrusted/ui/grid-advanced` so `ag-grid-enterprise` stays out of the base `arrusted/ui` bundle.
   - Call `bootstrapAdvancedGrid()` once at app startup (passing your license key or `{ allowTrial: true }` in local development) before rendering `GroupedGrid` with `columns`, `rows`, `groupBy`, and optional `showGrandTotal`.

See `packages/design-systems/core/stories/operational-table-views.stories.tsx`,
`packages/design-systems/core/stories/table-controls.stories.tsx`, and
`packages/modules/editable-grid/grouped-grid/grouped-grid.stories.tsx`.

## Inspect, edit, and traverse records

Combine `ListWorkspace`, `OperationalDataTable` (or `DataTable` via `tableSlot`
with `getRowId`, `selectedRowId`, and `onRowSelect`), `RecordDetailPanel`,
`RelationNavigator`, and `Sheet`:

1. **Non-modal detail drawers (`Sheet` + `RecordDetailPanel`):**
   - Keep list selection and filter state in the host alongside the open record ID so closing the `Sheet` preserves table context. `Sheet` is non-modal: it restores focus on close and permits interaction with the list unless `backdrop` is enabled.
   - Pass `embedded` to `RecordDetailPanel` inside a `Sheet` so the drawer owns the header, card frame, and scroll container.
2. **Tabbed record details (`tabs`):**
   - In trusted host code, pass `tabs`, `activeTabId`, and `onTabChange` to `RecordDetailPanel`. Each tab can render structured field/table/note sections (`contentType: "sections"`, `sections`) or custom React content (`content`, such as a `RelationNavigator` or activity timeline).
   - In serializable `record_detail` specs, supply `tabs: [{ id, label }]` and `tabSections: [{ ...section, tabId }]` with an optional `activeTabId`.
3. **Draft editing controller (`useRecordDetailEditor`):**
   - Import `useRecordDetailEditor` from `@modules/record-detail` to manage `read` / `edit` mode, field-level dirty tracking (`isDirty`, `dirtyFieldIds`), per-field revert (`revertField`, `revertAll`), and async `onSave` outcomes (`saved`, `invalid` with `fieldErrors`, `conflict`, or `error`) keyed by `recordKey`.
4. **Related-record traversal (`RelationNavigator`):**
   - Supply `records` (`id`, `type`, `title`, `fields`, and named `relations`) plus `rootId`. Bind `path` and `onPathChange` to keep stacked panels and `RecordBreadcrumbs` synchronized with host router state, or render read-only graphs from JSON via `relation_navigator`.

See `packages/design-systems/core/stories/list-detail-drawer.stories.tsx`,
`packages/design-systems/core/stories/record-detail-panel.stories.tsx`, and
`packages/design-systems/core/stories/relation-navigator.stories.tsx`.

## Compose a page from content blocks

Use the `page_sections` spec when a page is a grid of validated content blocks
with no host callbacks. Each section names a block `type`, a `span`, and the
block `config`.

```json
{
  "type": "page_sections",
  "title": "Acme overview",
  "config": {
    "sections": [
      {
        "id": "stale",
        "span": "full",
        "type": "banner",
        "config": { "tone": "warning", "title": "Data is 3 days old" }
      },
      {
        "id": "facts",
        "span": "half",
        "type": "description_list",
        "title": "Summary",
        "config": { "items": [{ "id": "owner", "label": "Owner", "value": "Group A" }] }
      },
      {
        "id": "empty",
        "span": "half",
        "type": "empty_state",
        "config": { "title": "No follow-ups" }
      }
    ]
  }
}
```

1. Use `full`, `half`, or `third` for `span`. Every section is full width below the `md` breakpoint.
2. Place only these block types: `banner`, `kpi_strip`, `chart`, `data_table`, `record_detail`, `activity_feed`, `description_list`, and `empty_state`.
3. Put workspaces, filters, and forms in trusted app code. They need host callbacks, so `page_sections` refuses them.
4. Expect the registry to validate every block before the page renders. One bad block rejects the page.
5. Expect each block to render under the trust tier of the page.
6. Give `banner`, `data_table`, and `empty_state` links a relative path or an `https` URL. The validator refuses any other scheme.

Keep a page spec flat. The agent trust tier allows a nesting depth of 8, and a
chart block or scalar `data_table` footer inside a `page_sections` block already
reaches that depth (use top-level `data_table` or `dashboard_workspace.table`
when an agent-tier footer needs `{ aggregate }`).

## Connect workspace interactions

Use a client component when the page owns React state or event callbacks.
Keep state above the workspace so navigation and rerenders preserve it.

1. Pass `onSelectedItemChange` to `ReviewWorkspace`, updating `selectedItemId` and `detail` together from the same host record.
2. Put host decision buttons in `actions` or the trusted `detailSlot`.
3. Show pending, success, and failed states for each asynchronous action.
4. Pass a `DataTableSpec` to `table` on `ListWorkspace` for snapshot display, or pass `tableSlot` when supplying `OperationalDataTable` or `TableControls` + `DataTable`.
5. Supply stable row identifiers from the host data.
6. Pass `onChartControlChange`, `onChartSegmentClick`, and `onChartSegmentAction` to `DashboardWorkspace` or `PageSections` to connect interactive charts to host filters and navigation.

The host must expose only records and metadata that the current user can read,
and the server must enforce the same permissions for every query and action. UI
visibility does not grant access to a field or record.

End-to-end multi-view and workspace examples live in
`packages/design-systems/core/stories/app-builder-kit.stories.tsx` and
`packages/design-systems/core/stories/workspace-templates.stories.tsx`.

## Compose document tools and templates

Keep the document contract to headings (`h1`–`h3`), paragraphs, ordered and
bulleted lists, bold, italic, and safe links:

1. **Controlled editing (`RichTextEditor`):**
   - Pass `value`, `baselineValue`, `onChange`, `onDirtyChange`, and `onValidationChange`. Persist content only through an app-owned save flow.
   - Markdown conversion uses TipTap's Markdown extension (`gfm: false`, `breaks: false`). Raw HTML displays as literal text, pasted content inserts plain text, and link URLs are checked by `isSafeDocumentUrl`.
2. **Static and SSR reading (`MarkdownDocument` and `DocumentView`):**
   - `MarkdownDocument` parses Markdown through the exact same TipTap schema and `MarkdownManager` as `RichTextEditor` and emits semantic React elements directly, so `MarkdownDocument`, `DocumentView` (`document`), and `DocumentGenerator` previews render complete HTML during server-side rendering (`renderToStaticMarkup`) without a browser DOM or extra dependencies.
   - `DocumentView` adds a printed-page header, `DescriptionList` metadata, signature blocks, and print styles that hide action chrome.
3. **PDF cards and previews (`DocumentCard`):**
   - `DocumentCard` displays host-supplied metadata and delegates open/download actions to the host. `pdfPreviewUrl` uses a sandboxed native browser frame with an open-link fallback for authorized HTTP, HTTPS, blob, or relative URLs.
4. **Template merging (`DocumentGenerator`, `document_generator`, and `mergeTemplate`):**
   - Write templates in the supported Markdown subset with `{{field_id}}` tokens. Every token must match a declared `MergeFieldSpec` (`text`, `textarea`, `number`, `currency`, `percent`, `date`, or `select`).
   - `mergeTemplate` escapes every merged value so user input cannot inject links, headings, lists, or HTML. Unfilled fields highlight in the live `DocumentView` preview and jump focus back to the corresponding form control when activated.

## Move cards on a board

`KanbanBoard` reports each move through `onMoveCard({ cardId, fromColumnId, toColumnId, toIndex })`.
The host applies the move, for example with `applyKanbanMove`. A board with no
`onMoveCard` is read-only, and the `kanban_board` spec is always read-only.
Columns support optional `tone` accents and WIP `limit` indicators. Cards move
by pointer drag, by keyboard (Space lifts, arrow keys move, Space drops, Escape
cancels), or by the card's "Move to" menu.

## Ask before a destructive action or bounded prompt

| Situation                                                                 | Component       |
| ------------------------------------------------------------------------- | --------------- |
| Two-click inline confirmation on a reversible or row-level action         | `ConfirmButton` |
| Blocking modal confirmation with a consequence line or typed word         | `ConfirmDialog` |
| Collect a bounded interrupt prompt (rename, export options, quick create) | `FormModal`     |
| Show other interrupt content over the current page                        | `Modal`         |

1. Prefer `ConfirmButton` (two-click inline arming with a 5-second auto-revert) for lightweight or row-level actions that stay in context and need no consequence prose. Reach for `ConfirmDialog` (blocking modal `alertdialog`) when the blast radius is high or the action cannot be undone, adding a `consequence` callout and `requireText` where appropriate.
2. Pass `dirty` to `FormModal` for bounded interrupt prompts (rename, export options, quick create); it asks inside the footer before discarding unsaved input. Do not use `FormModal` for full record editing — use `Sheet` with `RecordDetailPanel` or inline grid editing (`docs/frontend-architecture.md`).
3. Escape closes an open popup inside a modal first; the next Escape closes the modal. A `Sheet` beneath an open modal ignores Escape.

## Show state and feedback

Pick the component from what the reader must do next.

| Situation                                      | Component                  |
| ---------------------------------------------- | -------------------------- |
| A durable message about the page or its data   | `InlineBanner`             |
| A brief confirmation that needs no follow-up   | `toast`                    |
| A region with no data, or a region that failed | `EmptyState`               |
| Content that is on its way                     | `Skeleton`, `SkeletonText` |
| A task that moves toward done                  | `ProgressBar`              |
| A level inside a known range                   | `ProgressBar kind="meter"` |
| Labelled facts about one record                | `DescriptionList`          |
| A person or an organization                    | `Avatar`, `AvatarGroup`    |
| An action with an icon and no visible label    | `IconButton`               |

1. Write the banner title as the fact: "Data is 3 days old". Put the cause and the next step in the description.
2. Give a danger banner or a failed `EmptyState` the `alert` role. `InlineBanner` sets the role from its tone.
3. Mark a loading region with `aria-busy`. Skeletons are hidden from assistive technology.
4. Keep the button label while the button loads. `Button loading` sets `aria-busy` and shows a spinner in place of the leading icon.
5. Give every `IconButton` a `label`. The label is the accessible name and the tooltip.
6. Use a soft `Badge` for status and an outline `Badge` next to other filled elements.

`AppWorkspace` resource states use these components: the loading state shows
skeleton blocks, and the failed state shows a danger `EmptyState` with a retry
button.

## Keep page styling consistent

1. Reuse semantic colors, spacing, typography, and radius tokens.
2. Give peer containers the same border, shadow, and radius treatment.
3. Use neutral styling for ordinary notes.
4. Reserve accent styling for selection and meaningful status.
5. Verify desktop and narrow layouts with representative content.
6. Keep table overflow inside its container.

Use `Surface` for standalone card panels. Both appearances use `--radius-panel`
(10px) and a subtle 1px border; `raised` adds a shadow without removing the border.
Use `--radius-control` (6px) for inputs and buttons, `--radius-badge` (6px) for badges and tags, and `--radius-pill` for circular dots/chips.
Do not select larger legacy radius tokens for ordinary panels.
Explicit flat frames belong inside an already framed parent. Status borders and
selection indicators retain their semantic colors.

## Verify the generated app

1. Check all imports against the public catalog and entrypoints (`@autograph/components`, `@autograph/compositions`, `@modules/record-detail`, `arrusted/ui/grid-advanced`).
2. Validate generated specs with the `agent` trust tier (or `saved_view` for persisted view payloads).
3. Test navigation, filter/sort/view state transitions, and host action callbacks.
4. Test empty, loading, and failed states, plus SSR markup when rendering documents on the server.
5. Check keyboard interaction and narrow layout in a browser.
6. Run the generated workspace's typechecks, tests, and Storybook/app build.

The scaffold includes the design-system theme and Tailwind source discovery.
Hosted builder integration requires that builder to consume this repository
revision and public contracts. Local stories do not prove a hosted generation run.
