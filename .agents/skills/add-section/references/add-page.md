# Add a page

Use when the builder says "I want a page that stores this, shows that, and lets
me do X" and needs a board, a dashboard, a guided form, or a view across
tables. Table pages already support ordinary record creation and CSV import.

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

## Starter examples

- `app/(sections)/overview/page.tsx` is a signed-in custom page. It reads a
  session summary and links to table pages using the compiled schema. Add a
  `<Link>` in `app/workspace/section-shell.tsx` when you add your own page. The data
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
- Access is enforced in the data layer. If `schema/app.cue` has an
  `authorization` block, its grants decide what each role may read and write.
  Add grants for every new table. Without that block, every signed-in member may
  use every table. A page may hide what a person cannot use, but must not be the
  only thing stopping them.
- For editing an existing record, link to its table in Canvas
  (`/tables/<model>`) rather than rebuilding a record editor.
- Start with the shared [UI composition examples](../../design-app/references/ui-composition.md),
  [information composition guidance](../../design-app/references/information-composition.md)
  and [interaction guidance](../../design-app/references/interactions.md).
  When turning a prototype into a real page, keep its reviewed layout and
  interactions as you connect the generated operations. Use labeled inputs,
  native buttons and the existing styles in `app/styles.css`.
- Follow the record entry panel's status feedback with `role="status"` for
  success and `role="alert"` for errors. Use words the builder would use.

Use a `number` with an `iso_currency` field for a one-off amount. Group totals
by currency. For a new record and its dependents, build the parent once,
pass its pending create as the relation and submit them together in one
`operations.apply` call. Keep the IDs, date, values and key stable on retry.

## Pipeline board example

Columns per `pipeline_stage` option in order; each column shows its count and total
amount per currency; cards show deal name, company and owner; moving a card
calls a server action that updates the stage, so both columns' counts and
totals change; an owner filter sits above the board; opening a card goes to
Deals in Canvas. Counts come from `countBy` on `pipeline_stage`, not from counting in
the page.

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
could not be exercised.
