# Compose an app with the component kit

## Choose a page

Import shared UI from `@autograph/components` and `@autograph/compositions`.
The repository TypeScript and frontend configuration resolve these public aliases.
They are source aliases in this repository, not independently published packages.

| User task            | Composition          | Host responsibility                                |
| -------------------- | -------------------- | -------------------------------------------------- |
| Browse records       | `ListWorkspace`      | Supply data, selection, custom table, and actions  |
| Review one record    | `ReviewWorkspace`    | Change the selected record and handle decisions    |
| Monitor metrics      | `DashboardWorkspace` | Supply normalized chart and KPI data               |
| Lay out a summary    | `page_sections`      | Supply block specs; each block validates on its own |
| Edit a document      | `RichTextEditor`     | Keep the value, handle save, show save failures    |
| Read a document      | `MarkdownDocument`   | Supply the supported Markdown content              |
| Open a PDF           | `DocumentCard`       | Supply authorized open/download callbacks          |
| Show a document page | `document`           | Supply the title block and the Markdown body       |
| Fill a template      | `document_generator` | Handle the actions and store the filled Markdown   |
| Track a pipeline     | `kanban_board`       | Apply each `onMoveCard` move to app data           |

Use `RecordDetailComposition` (or `RecordDetailPanel`) inside `ReviewWorkspace`,
which composes `RecordListDetailLayout` for side-by-side desktop review and
narrow-viewport `Back` navigation.
`DashboardWorkspace` composes `PageSections` directly inside workspace chrome
(pass `sections` for arbitrary content blocks or the `kpis`, `charts`, and
`table` shorthand); use `page_sections` when embedding a section grid without
workspace page chrome, and use `KpiCardGrid` when placing custom `KpiCard`
elements outside `kpi_strip` (each card spans one of four desktop grid columns).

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
3. Put host decision buttons in `actions` or the trusted `detailSlot`.
4. Show pending, success, and failed states for each asynchronous action.
5. Pass a `DataTableSpec` to `table` on `ListWorkspace` for snapshot display, or pass `tableSlot` when the host supplies a custom interactive table.
6. Supply stable row identifiers from the host data.
7. Pass `onChartControlChange`, `onChartSegmentClick`, and `onChartSegmentAction` to `DashboardWorkspace` to connect interactive charts to host state.

The host must expose only records and metadata that the current user can read,
and the server must enforce the same permissions for every query and action. UI
visibility does not grant access to a field or record.

The workspace template examples live in
`packages/design-systems/core/stories/workspace-templates.stories.tsx`.
They demonstrate list, review, dashboard, and resource-state workspaces with deterministic data.

## Inspect a record without leaving the list

Combine `ListWorkspace`, `DataTableComposition` (via `tableSlot` with `getRowId`, `selectedRowId`, and `onRowSelect`), `RecordDetailComposition`, and `Sheet` through the public packages.
Keep selection state in the host alongside the open detail ID so closing the sheet preserves list state.
The existing sheet is non-modal: it restores focus on close and permits interaction with the list.
This pattern adds no persistence, authorization, or new composition spec.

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

## Move cards on a board

`KanbanBoard` reports each move through `onMoveCard({ cardId, fromColumnId, toColumnId, toIndex })`. The host applies the move, for example with `applyKanbanMove`. A board with no `onMoveCard` is read-only. The `kanban_board` spec is always read-only.

A card moves by pointer drag, by keyboard (Space lifts, the arrow keys move, Space drops, Escape cancels) or by its "Move to" menu.

## Ask before a destructive action

| Situation                                                                 | Component       |
| ------------------------------------------------------------------------- | --------------- |
| Two-click inline confirmation on a reversible or row-level action         | `ConfirmButton` |
| Blocking modal confirmation with a consequence line or typed word         | `ConfirmDialog` |
| Collect a bounded interrupt prompt (rename, export options, quick create) | `FormModal`     |
| Show other interrupt content over the current page                        | `Modal`         |

1. Prefer `ConfirmButton` (two-click inline arming with a 5-second auto-revert) for lightweight or row-level actions that stay in context and need no consequence prose. Reach for `ConfirmDialog` (blocking modal `alertdialog`) when the blast radius is high or the action cannot be undone, adding a consequence line and `requireText` where appropriate.
2. Pass `dirty` to `FormModal` for bounded interrupt prompts (rename, export options, quick create); it asks inside the footer before discarding changes. Not for record editing — use `Sheet` or inline grid editing (`docs/frontend-architecture.md`).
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
5. Check keyboard interaction and narrow layout in a browser.
6. Run the generated workspace's checks and build.

The scaffold includes the design-system theme and Tailwind source discovery.
Hosted builder integration requires that builder to consume this repository
revision and public contracts. Local stories do not prove a hosted generation run.
