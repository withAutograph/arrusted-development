# Compose an app with the component kit

## Choose a page

Import shared UI from `@autograph/components` and `@autograph/compositions`.
The repository TypeScript and frontend configuration resolve these public aliases.
They are source aliases in this repository, not independently published packages.

| User task              | Composition          | Host responsibility                                            |
| ---------------------- | -------------------- | -------------------------------------------------------------- |
| Browse records         | `ListWorkspace`      | Supply data, filters, selection, and actions                   |
| Filter records         | `FilterSpecAdapter`  | Supply authorized field metadata and handle controlled changes |
| Control a table        | `TableControls`      | Supply columns, search results, and controlled view state      |
| Review one record      | `ReviewWorkspace`    | Change the selected record and handle decisions                |
| Monitor metrics        | `DashboardWorkspace` | Supply normalized chart and KPI data                           |
| Lay out a summary      | `page_sections`      | Supply block specs; each block validates on its own terms      |
| Edit a document        | `RichTextEditor`     | Keep the value, handle save, show save failures                |
| Read a document        | `MarkdownDocument`   | Supply the supported Markdown content                          |
| Open a PDF             | `DocumentCard`       | Supply authorized open/download callbacks                      |
| Show a report table    | `read_only_table`    | Supply typed columns, rows, and optional totals                |
| Show a document page   | `document`           | Supply the title block and the Markdown body                   |
| Fill a template        | `document_generator` | Handle the actions and store the filled Markdown               |
| Group rows             | `grouped_grid`       | Register it from `@modules/editable-grid` at the app root      |
| Track a pipeline       | `kanban_board`       | Apply each `onMoveCard` move to app data                       |
| Follow related records | `relation_navigator` | Supply a record graph; optionally keep the path in the URL     |

Use the existing record-detail panel inside the review workspace. Use the
existing chart and KPI compositions inside the dashboard.
Use `KpiCardGrid` for dashboard KPI cards. It gives each card one desktop grid column of four.

## Discover validated examples

```tsx
import { compositionRegistry } from "@autograph/compositions";

const entry = compositionRegistry.catalog().find((item) => item.type === "list_workspace");
if (!entry?.example) throw new Error("Missing list workspace example");
const page = compositionRegistry.render(entry.example, "agent");
```

Catalog examples are serializable snapshots. Validate generated specs through
the registry before rendering. Keep callbacks and React slots in trusted app
code. The host resolves record identifiers into authorized operations.

Filter field metadata must come from the host schema or reviewed column
definitions. Declare stable IDs, labels, types, operators, and choice options.
Do not infer a type from row samples or formatted cell text. Keep runtime option
lookups and credentials outside the serialized spec.

## Compose a page from content blocks

Use the `page_sections` spec when a page is a column of blocks with no host
callbacks. Each section names a block `type`, a `span` and the block `config`.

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

1. Use `full`, `half` or `third` for `span`. Every section is full width below the `md` breakpoint.
2. Place only these block types: `banner`, `kpi_strip`, `chart`, `data_table`, `record_detail`, `activity_feed`, `description_list` and `empty_state`.
3. Put workspaces, filters and forms in trusted app code. They need host callbacks, so `page_sections` refuses them.
4. Expect the registry to validate every block before the page renders. One bad block rejects the page.
5. Expect each block to render under the trust tier of the page.
6. Give `banner` and `empty_state` links a relative path or an `https` URL. The validator refuses any other scheme.

Keep a page spec flat. The agent trust tier allows a nesting depth of 8, and a
chart block inside a section already reaches that depth.

## Connect interactions

Use a client component when the page owns React state or event callbacks.
Keep state above the workspace so navigation and rerenders preserve it.

1. Pass `onSelectedItemChange` to `ReviewWorkspace`.
2. Update `selectedItemId` and `detail` together from the same host record.
3. Put host decision buttons in `actions` or the trusted detail slot.
4. Show pending, success, and failed states for each asynchronous action.
5. Use `tableSlot` to supply `OperationalDataTable` inside `ListWorkspace`.
6. Supply stable row identifiers from the host data.
7. Keep filtering and sorting state controlled by the host.
8. Pass explicit `filterFields` when the filter metadata differs from columns.
9. Use `filteringMode="manual"` when the host loads remote results.

`OperationalDataTable` supports text, number, and boolean fields. Text fields
can declare fixed options. The `in` operator matches any selected value in a
bounded array. Dates, relations, array-valued cells, and nested filter groups remain unsupported.

The toolbar stages filter conditions before it applies them. A user can add the
same field more than once. The table combines all conditions with `AND`, so a
numeric lower bound and upper bound can form one range.

The compact editor offers searchable value checklists and explicit Apply/Cancel controls.
Desktop panels show properties on the left and their controls on the right.
Narrow screens show property buttons above the controls. Field descriptors supply the labels and order.
Search preserves selections outside the current results. Select shown and Clear shown affect only visible choices.
An empty selection cannot apply. Remove the chip to remove its constraint.
Use Condition mode for text comparisons or numeric bounds.
Mode, operator, and fixed-value choices use the shared `SearchableListbox`.
Escape closes an open listbox before it closes the filter panel.

Local tables derive distinct choices from unfiltered rows using declared field types.
They never infer field types from sampled values. Fixed field options take precedence.
Manual tables use declared choices only; they never infer choices from a remote page.
Distinct lists have a 500-value limit. Larger lists fall back to condition controls.
Blank and null choices remain unsupported. Remote value lookup remains host-owned.
Explicit operator lists remain authoritative. Include `in` to permit a value checklist.

```ts
const filters: DataTableFilter[] = [
  { columnId: "owner", operator: "in", value: ["casey", "morgan"] },
  { columnId: "amount", operator: "greater_than", value: 100 },
];
```

This matches either owner and an amount greater than 100.
Remote query adapters must implement `in` before enabling it in their field descriptors.
Existing scalar saved filters remain readable. Older clients cannot read new membership conditions.

Use local filtering only when `rows` contains the complete dataset. A remote
table must send committed filters to its host query. Reset pagination when the
filters change. Track each request and ignore a stale response after a newer
request starts. The repository does not supply a remote query adapter.

The host must expose only metadata and options that the current user can read.
The server must enforce the same permissions for each query. UI visibility does
not grant access to a field or record.

The table already includes its filter toolbar. Use `FilterSpecAdapter` separately
when another surface needs the same controls:

```tsx
import {
  FilterSpecAdapter,
  validateFilterSpec,
  type DataTableFilter,
} from "@autograph/compositions";

const definition = validateFilterSpec({
  fields: [{ id: "amount", label: "Amount", type: "number" }],
  filters: [],
  ariaLabel: "Amount filters",
});

// Inside a trusted host component:
const [filters, setFilters] = useState<DataTableFilter[]>(definition.filters);
<FilterSpecAdapter spec={{ ...definition, filters }} onFiltersChange={setFilters} />;
```

Import `useState` from React in the host. Supply reviewed descriptors from its
schema adapter instead of the illustrative field above. `deriveFilterFields`
can map existing columns that explicitly declare `filterType`.
Lower `priority` numbers place fields earlier; fields without a priority follow.

Manual mode also delegates sorting to the host. Send sort changes through the
same request lifecycle.

The workspace template examples live in
`packages/design-systems/core/stories/workspace-templates.stories.tsx`.
They demonstrate list, review, dashboard, and resource-state workspaces with deterministic data.

## Inspect a record without leaving the list

Combine `ListWorkspace`, `OperationalDataTable`, `RecordDetailComposition`, and `Sheet` through the public packages.
Keep table state in the host alongside the selected detail ID so closing the sheet preserves filters, sort, and selection.
The existing sheet is non-modal: it restores focus on close and permits interaction with the list.
This pattern adds no persistence, authorization, or new composition spec.

## Save table preferences

`TableViewState` contains filters, sort order, and visible columns.
`TableViewManager` uses a host adapter for save, load, rename, and delete.
Selecting a saved view loads it immediately. Use **Save view** to name the
current table state. Use **Manage view** to rename or delete the selected view.
The shared `SearchableListbox` searches saved views. An empty state explains how to save the first view.

The supplied browser adapter requires explicit application, user, and table
scopes. It validates stored input and reports storage failures. These scopes
separate preferences; browser storage does not enforce authorization.

Browser preferences stay on the device. A server adapter must enforce tenant
and user access. Keep canonical record data out of saved view definitions.
Keep an adapter instance stable across renders.

Validate restored filters against the current field descriptors before use.
Reject unknown fields, unsupported operators, and values with the wrong type.
Report a stale saved condition to the user. Do not drop it and broaden the
result set. Treat an agent-provided filter spec through the same validation
path after a JSON round trip.

## Compose document tools

Keep the first document contract to headings, paragraphs, lists, emphasis, and
links. Use `RichTextEditor` with `value` and `onChange` for controlled editing.
Persist content only through an app-owned save flow.

Markdown conversion uses TipTap's Markdown extension. Supported-subset tests
define the conversion guarantee. Arbitrary Markdown may not round-trip unchanged.
The editor treats pasted content as text and restricts link protocols.

PDF display uses the browser's native surface with an open-link fallback.
The host must supply authorized PDF resources. The component does not inspect
file contents, upload files, or enforce resource authorization.

## Generate a document from a template

Use `document_generator` for letters and agreements that a person fills in.
Write the template in the supported Markdown subset with `{{field_id}}` tokens.

1. Name a field for every token. The validator rejects an unknown token.
2. The merge escapes each value, so a value cannot add a link, a heading or a list.
3. The preview highlights each unfilled field. The form lists missing required fields before the primary action.
4. The host owns generate, copy and download. `DocumentGenerator` gives the filled Markdown through `onChange`.

Use `document` to show the result as a read-only page with signatures. The page prints without the app chrome.

## Group rows in a grid

`grouped_grid` uses AG Grid Enterprise row grouping. Only `@modules/editable-grid` may import AG Grid, so the core registry does not include it.

1. Call `bootstrapAgGrid` once at the app root.
2. Call `registerGroupedGridComposition(compositionRegistry)` after it.
3. List group columns in `groupBy` order. Give each numeric column an aggregate: sum, avg, min, max or count.

## Move cards on a board

`KanbanBoard` reports each move through `onMoveCard({ cardId, fromColumnId, toColumnId, toIndex })`. The host applies the move, for example with `applyKanbanMove`. A board with no `onMoveCard` is read-only. The `kanban_board` spec is always read-only.

A card moves by pointer drag, by keyboard (Space lifts, the arrow keys move, Space drops, Escape cancels) or by its "Move to" menu.

## Follow related records

Use `relation_navigator` when records link to other records across several hops, such as family, level, title and person. Each opened record stacks a panel. Earlier panels stay as spines, and breadcrumbs show the path.

1. Pass `path` and `onPathChange` to `RelationNavigator` to keep the path in the URL.
2. Opening a record already on the path cuts the path back to it.
3. The spec holds at most 100 records. Page larger graphs in the host and use the props API.

## Ask before a destructive action

| Situation                                | Component       |
| ---------------------------------------- | --------------- |
| Confirm an action, or a danger action    | `ConfirmDialog` |
| Edit a short form over the current page  | `FormModal`     |
| Show other content over the current page | `Modal`         |

1. Give a danger `ConfirmDialog` a consequence line. Add `requireText` when the action cannot be undone.
2. Pass `dirty` to `FormModal`. It asks inside the footer before it discards changes.
3. Escape closes an open popup inside a modal first. The next Escape closes the modal. A `Sheet` under an open modal ignores Escape.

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

`AppWorkspace` resource states use these components. The loading state shows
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
Use `--radius-control` (8px) for inputs and buttons. Keep pills on `--radius-pill`.
Do not select larger legacy radius tokens for ordinary panels.
Explicit flat frames belong inside an already framed parent. Status borders and
selection indicators retain their semantic colors.

## Verify the generated app

1. Check all imports against the public catalog.
2. Validate generated specs with the agent trust tier.
3. Test navigation and host action callbacks.
4. Test empty, loading, and failed states.
5. Reload saved views through the selected persistence adapter.
6. Check keyboard interaction and narrow layout in a browser.
7. Run the generated workspace's checks and build.

The scaffold includes the design-system theme and Tailwind source discovery.
Hosted builder integration requires that builder to consume this repository
revision and public contracts. Local stories do not prove a hosted generation run.
