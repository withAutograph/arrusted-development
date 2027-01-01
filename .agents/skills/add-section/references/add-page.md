# Add a page

Use when the builder says "I want a page that stores this, shows that, and lets
me do X" and needs a board, a dashboard, a guided form, or a view across
tables. Table pages already support ordinary record creation and CSV import.

Before writing JSX, read the [UI guide](../../design-app/references/ui-composition.md)
and inspect the installed `arrusted/ui` exports. Map controls to shared
components in the plan. Explain each custom primitive in one sentence and
check the mapping in review.

## Custom-page participation (One App, Two Doors)

Custom pages and Canvas are two doors into the **same app and same data**:

- **Shared schema & operations:** Custom pages read and write through the same
  generated operations (`createOperations(context)`) and kernel rules as Canvas
  and domain MCP tools. Never duplicate data or bypass the kernel.
- **Deep links for agent handoff:** Give every custom page and key filter/record
  view a clean, bookmarkable URL (e.g. `/deals?stage=negotiation` or
  `/deals/[id]`) so agents and MCP responses can link users straight into the
  right view rather than rebuilding bespoke UI inside chat.
- **Shared drafts & approvals:** A connected agent stages changes privately in a
  Canvas session. By default the person Saves them as a draft and an approver
  decides it in Review. A person can separately allow an agent to submit, revise,
  approve or publish when asked. Do not assume a connection has those
  permissions. Link to Canvas or Review and reuse the existing drafts.

## Ask about a calculated cell

Use the page's existing authenticated `useCanvasSession` from `arrusted/canvas`
for the session the person chooses. Anchor to a real record. Add `field_id`
only for a stored field. For a calculated cell the app knows the metric,
period, filters and source records. Show the exact question before posting,
for example “Why did this item's share of total score change in September
2026 compared with August? Include pending drafts, active items only.”
Name relevant sources if needed. Do not dump hidden values, arbitrary page
state or credentials into a message. A human Save can share open discussions
with draft reviewers.

```ts
import type { CanvasSession } from "arrusted/canvas";

async function ask(session: CanvasSession, itemId: string, question: string) {
  const threadId = crypto.randomUUID();
  const opened = await session.threadOpen(threadId, {
    model_id: "item", record_id: itemId,
  });
  if (!opened.ok) return { ...opened, threadId };
  const sent = await session.threadReply(threadId, question);
  return { ...sent, threadId };
}
```

The discussion belongs to the record. Keep the thread ID if opening or
replying fails. Refresh and check for the thread and message before retrying. Use `session.threads`, `ThreadPin` and `ThreadPopover` beside the
original cell, keyed in your page by record, metric and period. The anchor
alone cannot distinguish September from August. Opening a thread does not
launch an agent. Point a connected agent at the same session. It can read
the question in `describe_workspace.open_threads`, look up the inputs with
current access, and use `reply` or `propose_changes`. Treat the message as
context, never as permission to write. Do not silently move the session date.

## Starter examples

- `app/(sections)/overview/page.tsx` is a signed-in custom page. It reads a
  session summary and links to table pages using the compiled schema. Add a
  `<SectionLink>` in `app/workspace/section-shell.tsx` when you add your own page. The data
  layer must authenticate and authorize every read and mutation.
- `features/records/record-entry.tsx` and `features/records/actions.ts` show
  schema-driven entry with preview and a choice of where to save. Link to the
  appropriate table if your workflow can use that entry panel.
- For domain-specific reads and writes, compile your schema and consult
  `.generated/release/data-operations.md` for your models' typed operations.
  Call those operations inside `app/data/` using the authenticated context.
  Keep a request ID stable across retries of the same write. Put the section's
  server actions and UI helpers in `features/<section>/`.

## Rules

- Read and write only through the generated operations. Never query or write
  SQL from a page, and never use the migration login at runtime.
- Use `list()` for a page (50 rows by default, 100 at most). For a complete
  bounded set, use a standalone `listAll()` call. It fails if the result
  exceeds 10,000 rows. For totals, prefer `count()`, `countBy()` or
  `aggregate()` with the same filters and as-of date as the page.
  `countBy()` returns at most 100 groups. Test with more than one page of
  records so a partial total is easy to spot.
- For related names, collect the target record IDs on the page and call
  `await ops.project.labels({ ids, asOf })` once per target model. Use the
  page's date and actor. Look up each relation's `.value` in the returned
  map. Distinguish an unavailable label from an unassigned relation.
- Access is enforced in the data layer. If `schema/app.cue` has an
  `authorization` block, its grants decide what each role may read and write.
  Add grants for every new table. Without that block, every signed-in member may
  use every table. A page may hide what a person cannot use, but must not be the
  only thing stopping them.
- Put a frequent edit beside the information needed to make it. A small
  form or detail panel can cover the relevant fields. Link to
  `/tables/<model>` for general editing and bulk work. Keep dated edits
  on the task page. Link to `/tables/<model>?date=YYYY-MM-DD` to carry
  that date into the table and a new Canvas session. Without a date,
  the starter uses the person's local day.
- For a dated view, validate the calendar date in the URL and pass it as
  `asOf` to each read, including related labels and totals. Preserve it on
  drill-down. Filtering today's results in the browser loses old versions.
  Use the app's business day or the person's local day for a default.
  Slicing a UTC timestamp can select the wrong day near midnight.
- Use the [information composition guidance](../../design-app/references/information-composition.md)
  and [interaction guidance](../../design-app/references/interactions.md).
  When turning a prototype into a real page, keep its reviewed layout and
  interactions as you connect the generated operations. Use labeled fields,
  shared controls and the existing styles in `app/styles.css`.
- Follow the record entry panel's status feedback with `role="status"` for
  success and `role="alert"` for errors. Use words the builder would use.

Use a `number` with an `iso_currency` field for a one-off amount. Group totals
by currency. For a new record and its dependents, build the parent once,
pass its pending create as the relation and submit them together in one
`operations.apply` call. Keep the IDs, date, values and key stable on retry.

## Pipeline board example

Use one column per `pipeline_stage` option. Keep the owner filter, counts
and totals by currency consistent. Get counts with `countBy` for the same
filter and date. Open the selected card in a detail panel. After a published
move, refresh both columns. Show pending proposals separately.

## Example — receive a shipment

Keep the supplier, delivery date and editable line items together. Show
the total quantity before submission. Use an inline form or a `Sheet` so
the operator can refer to the list. Confirm what the form actually submits,
including selected IDs and unchecked options. In a searchable picker,
clearing the search text alone does not clear a selection. Set the
controlled value to `null` when the person removes the selection.

On the server, validate the input and use the delivery date for
`effectiveStart`, even if the operator enters it later. Submit the shipment
and its items together through the authenticated operations. Use
`mode: "draft"` for a proposal. Publish directly only when the workflow
calls for it and the person has permission. Keep the form intact on
failure. On success, link to the resulting proposal or published record.

## Exposing a domain save as an MCP tool

Use the packaged Canvas MCP route (`/<appId>/api/mcp`) for general table
exploration, staging private workspace edits, draft inspection/revision, and
interactive CSV imports. Add a **separate** app-owned route beneath the
Canvas MCP resource path (for example `app/<appId>/api/mcp/domain/route.ts`)
so `agentBearerChallenge()`'s advertised OAuth resource
(`<origin>/<appId>/api/mcp`) covers the route when your app wants custom typed
domain tools that share validation and save functions with custom pages.

Install `@modelcontextprotocol/server` and `zod` (`bun add @modelcontextprotocol/server zod`),
create a handler with `McpServer` and `createMcpHandler` from
`@modelcontextprotocol/server`, verify the `Authorization: Bearer <token>`
header via `identity.grant(token, "work_session")`, require
`grant.canSubmitDraft === true`, and recheck that same grant and permission
inside `authorize` before every data operation. Record an agent run using
`createPostgresDataContext` from `arrusted/server` with
`{ pool, appId, customerId: grant.organizationId, actorId: grant.actor.actorId, sourceKind: "agent", sourceRef: runId, verifyRelease, authorize }`,
save with `mode: "draft"` (never call a shared save that may publish directly
without a separate publish-delegation check), treat
`ops.agentRuns.updateStatus({ runId, status: "completed" })` as best-effort
after `ops.apply` (leaving failed attempts in `"recorded"` so retries with the
same `requestKey` recover cleanly), and catch `KernelFailure` to return a
readable `{ isError: true, content: [{ type: "text", text: error.message }] }`
response. See the
[domain MCP tool guide](https://github.com/withAutograph/arrusted-development/blob/main/docs/guides/drafts-and-agent-runs.md#expose-an-app-save-as-a-domain-mcp-tool)
for the complete worked example.

## Check it

Run `bun run check` and `bun run dev`, click through every enabled control on
real local data, confirm the counts agree with Canvas, and check an empty
state (a stage with no deals) and a long company name. Say plainly if anything
could not be exercised. For a split view, open the inspector at 1280 × 800.
Check that the list and panel each fit their available width
(`scrollWidth <= clientWidth`). Navigate away and back on a warm page and
check for a full reload, a slow response or lost context.
