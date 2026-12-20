# Add a page

Use when the builder says "I want a page that stores this, shows that, and lets
me do X" and needs a board, a dashboard, a guided form, or a view across
tables. Table pages already support ordinary record creation and CSV import.

> Components & styles: import shared UI primitives, compositions, and grids from
> `arrusted/ui` (with `@import "arrusted/ui/styles.css";` in `app/styles.css`).

## Custom-page participation (One App, Two Doors)

Custom pages and Canvas are two doors into the **same app and same data**:

- **Shared schema & operations:** Custom pages read and write through the same
  generated operations (`createOperations(context)`) and kernel rules as Canvas
  and domain MCP tools. Never duplicate data or bypass the kernel.
- **Deep links for agent handoff:** Give every custom page and key filter/record
  view a clean, bookmarkable URL (e.g. `/deals?stage=negotiation` or
  `/deals/[id]`) so agents and MCP responses can link users straight into the
  right view rather than rebuilding bespoke UI inside chat.
- **Shared drafts & approvals:** On both policy-absent and policy-enabled
  schemas, agent-proposed changes land as drafts in the same kernel (under a
  policy, `write ⊆ read` and human-only approve/revert apply); link users to
  Canvas or surface pending drafts cleanly rather than inventing a parallel
  staging mechanism.

## Starter examples

- `app/(sections)/overview/page.tsx` is a signed-in custom page. It reads a
  session summary and links to table pages using the compiled schema. Add a
  `<Link>` in `app/(sections)/layout.tsx` when you add your own page. The data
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
- Access is enforced in the data layer (every signed-in member may use every
  table today). A page may hide what a person cannot use, but must not be the
  only thing stopping them.
- For editing an existing record, link to its table in Canvas
  (`/tables/<model>`) rather than rebuilding a record editor.
- Design: read `../../design-app/references/information-composition.md` and
  `../../design-app/references/interactions.md`. Use semantic HTML (labeled
  inputs, real buttons, tables for tabular data) and the existing classes in
  `app/styles.css`; add a class only when nothing fits.
- Follow the record entry panel's status feedback with `role="status"` for
  success and `role="alert"` for errors. Use words the builder would use.

## Pipeline board example

Columns per `stage` option in order; each column shows its count and total
amount (with currency); cards show deal name, company and owner; moving a card
calls a server action that updates the stage, so both columns' counts and
totals change; an owner filter sits above the board; opening a card goes to
Deals in Canvas. Counts come from `countBy` on `stage`, not from counting in
the page.

## Check it

Run `bun run check` and `bun run dev`, click through every enabled control on
real local data, confirm the counts agree with Canvas, and check an empty
state (a stage with no deals) and a long company name. Say plainly if anything
could not be exercised.
