---
name: add-section
description: Turn an approved prototype or a plain request ("track deals", "add a source field", "rename amount to value", "I want a pipeline board") into real tables and pages in the one app. Writes CUE in schema/app.cue, refuses unsafe changes with a safe alternative, compiles, rehearses the migration locally, shows which sections and pages a change touches, and checks the table in Canvas or builds a custom page. Use after the builder says "build this", or for any later schema or page change.
---

# Add Section

> Reusable starter CUE blueprints live in
> [`withAutograph/model-home`](https://github.com/withAutograph/model-home)
> (see `references/cue-patterns.md`).

A **section** is one workflow in the team's one app. Tables are shared across
sections: there is one People table and one Vendors table, and any section may
reference them. Run every command below from the app root (`app/` inside the monorepo).

The schema is CUE in `schema/app.cue` (`manifest: #AppManifest & {...}`,
checked against `node_modules/arrusted/assets/app-manifest.cue`). `bun run
compile` turns it into SQL and TypeScript operations under the git-ignored
`.generated/`; the separate `migrate` step applies it. **Never hand-write
SQL or migrations, never edit `.generated/`, and never commit it.** Safety
comes from the compiler and the migrator, not from the builder reading a plan.

## 0. Know what exists

For a page or control, read the [UI guide](../design-app/references/ui-composition.md)
and inspect the installed `arrusted/ui` exports **before writing JSX**. Include
the component mapping in the plan and check it in review.

- Read `schema/app.cue`, `app/(sections)/` and `features/`, so you
  reuse tables and pages instead of duplicating them.
- If this comes from `design-app`, read `features/<section>/BRIEF.md`.
- For a people-, company- or vendor-like table, check the 11 starter blueprints
  in [`withAutograph/model-home`](https://github.com/withAutograph/model-home)
  (`schemas/{accounting,compensation,contractor,employee,org-assignment,position,recruiting,requisition,revenue,shared-lookups,vendor}.cue`
  or `catalog.json`) and reuse their field ids, labels and types (see
  `references/cue-patterns.md`).
- If the request also calls for saved recurring CSV mappings or syncing from an
  external tool (webhooks, cron/MCP pulls), finish the core domain tables here
  first, then follow the `add-integration` skill to add the opt-in
  `import_mapping` / `connection` / `sync_log` models and choose a delivery path.

## 1. Decide the tables

For each thing the section keeps track of:

1. **Already a table in the app?** Reference it, and add fields only if this
   workflow needs them.
2. **A `model-home` starter blueprint fits?** Model it on the starter's fields (same ids,
   labels and types), keeping only what the workflow needs.
3. **Otherwise** a new table.

Prefer a link (`relation`) to a shared table over a free-text copy: a deal's
company is a link to the companies table, not a company-name string. Choice
lists (stages, statuses) are `enum` fields with `option_set` in display order.
Set `display_field_id` so Canvas and Claude show a readable name for each row.
Fields are optional unless the workflow cannot act without them.

## 2. Change rules (enforced by the compiler and migrator)

Apply these to new requests and later edits. Explain refusals in plain words
and offer the safe alternative in the same message.

| Request | Do |
| --- | --- |
| New table | Add it. Its fields may be required. |
| New field on an existing table | Add it **optional**. A new required field on an existing table is refused. If they need it required, add it optional, fill existing rows through the normal record write path, then make it required and rehearse. |
| Remove a field | Delete it from `app.cue`. The migrator retires it (hidden, data kept) and requires an explicit `--allow-retire` flag on `migrate`. Confirm with the builder before retiring. |
| Rename a field | Keep its `id` and set a new public `name` (and `label`). Keep every earlier name in `aliases` after successive renames, including renaming back. The old names keep working for reads. Never change an existing `id`. |
| Change a field's type | **Refuse.** Types are immutable; archived fields cannot return. Offer: a new field (new `id`) with the new type, copy values across, switch pages to it, then remove the old one. |
| Change a relation's target, or an enum option's meaning | Treat as a type change: new field, copy, remove. Adding enum options is fine. |
| Rename a table or choice option | Keep the stable `id`, change `name`, and retain earlier names in `aliases`. |
| Bring back a field/table | Refuse: archived IDs and names cannot be reused. Create a new field/table with a different ID and name. |
| Make a field required/unique | Rehearse. Existing current rows must pass; the migrator lists failing record ids. Fill or correct those rows through ordinary writes, then retry. |
| Remove a table | Remove it from the schema; it is archived with data kept and requires `--allow-retire` on `migrate`. Rehearse, explain affected sections, and confirm with the builder. |
| Delete archived data permanently | Refuse; permanent deletion is not supported. |

Prefer adding over renaming, and renaming over removing. If a rename or
removal is "just to tidy up", show what it touches (step 4) and suggest
leaving it.

**Copying values** for a type change is a records change. Once the new field
is live, prepare a CSV with an editable unique text key and the converted
values. Use the table's CSV import control. Select that key for matching and
preview the batch. Stop if a row would be created instead of updated, or a
conversion failed. List the exceptions for review. Without a match field the
import creates records. If there is no suitable key, use the generated operations
to update the existing record IDs. Never write SQL to copy or fill records.

## 3. Write the CUE, then compile and check

- Edit `schema/app.cue` following `references/cue-patterns.md`.
- Run `bun run compile`. It rejects invalid schemas. Fix errors yourself; do
  not change the compiler or its CUE definitions to make an error go away.
- Run `bun run check` for type errors in pages that use the generated
  operations (a rename or removal shows up here).
- The generated operations for each table are described in
  `.generated/release/data-operations.md`.

## 4. Show what the change touches

Because tables are shared, a change can affect other sections. There is no
usage report from the compiler yet, so search `app/` and `features/`
for the table and field names (and `createOperations(...).<table>`), and tell
the builder which **sections and pages** use them, not file paths. Every table
also appears in Canvas and to Claude over MCP; mention that for renames and
removals. For a pure addition one line is enough ("New field; nothing else
uses Deals yet").

## 5. Apply locally, then rehearse

- Apply to the local database:
  `bun --env-file=.env.local --env-file=.env.migrate run migrate`.
  If the schema retires any field or table, run without `--allow-retire` first so
  the refusal prints the complete list of retired elements, confirm that exact
  list with the builder, and only then re-run with `--allow-retire`.
  It takes a restore point, applies under a lock, and records the applied
  schema. Owner credentials live only in `.env.migrate`, never in
  `.env.local`.
- Rehearse against an isolated database, never the real database. Set
  `MIGRATION_DATABASE_URL` to its owner connection,
  `APP_DATABASE_URL` to its restricted runtime login, and
  `PRODUCTION_APP_DATABASE_URL` to production’s runtime URL for the isolation check. Then run
  `bun run migrate:rehearse`. To rehearse a retirement, start from an isolated
  database that already holds the previously applied schema (an empty database
  runs as an initial install and does not exercise `--allow-retire`), run without
  `--allow-retire` first to inspect the full refusal list, and confirm with the
  builder before re-running with `--allow-retire`. It applies the migration and runs every table's
  list query as the runtime login. This rehearsal is optional for the spike.
- If either fails, read the message, fix the schema, and try again. If the fix
  would be an unsafe change, go back to step 2. Never work around a refusal.
- To check custom app writes without touching your working database, run the
  entire rehearsal inside one guarded `set -eu` subshell (`( ... )`): set
  `OWNER_ADMIN_URL="postgresql://<owner>@<host>:<port>/postgres"` (never the
  restricted runtime login) and pick a unique database name such as
  `CHECK_DB="<appId>_check_$(date +%s)_$$"`, run
  `createdb --maintenance-db="$OWNER_ADMIN_URL" "$CHECK_DB"` **before**
  registering
  `trap 'dropdb --if-exists --maintenance-db="$OWNER_ADMIN_URL" "$CHECK_DB"' EXIT`
  (so a `createdb` failure aborts immediately without running writes against or
  dropping any existing database, and both commands target the right server on
  local PostgreSQL and Neon), then
  `export MIGRATION_DATABASE_URL="postgresql://<owner>@<host>:<port>/$CHECK_DB"`,
  `export APP_DATABASE_URL="postgresql://<runtime>@<host>:<port>/$CHECK_DB"`,
  `export AUTH_DATABASE_URL=` (or pointed at `$CHECK_DB` when using a dedicated
  auth login), and `export NEON_API_KEY= NEON_PROJECT_ID= NEON_BRANCH_ID=`.
  Inside that same subshell, run `bun run migrate`,
  `bun run people add tester@example.com --org <appId> --role approver`,
  `export MIGRATION_DATABASE_URL=` (an empty export rather than `unset` keeps
  Bun and Next.js from reloading `.env.local`), and your `bun run dev` or
  action/sample-record checks so subsequent commands never fall back to
  `.env.local` (`people add` also scopes credential files by database name and
  hash so your working password file is not overwritten). Exiting the subshell
  drops `$CHECK_DB`.
- Explain the result in plain words ("adds a Source field to Deals; existing
  deals keep their data").

Production is migrated only through the `deploy` skill.

## 6. Use it in the app

Start with the task the person came to do. Keep an approved prototype's
pages and replace sample data with generated operations. For example, someone
receiving a shipment should be able to enter the delivery and its items,
check the result and submit once without visiting several tables.
For custom workflows, [choose existing UI components by task](../design-app/references/ui-composition.md)
and follow [Add a page](references/add-page.md) for authorized reads and writes.
Use the prototype examples for layout only. Replace sample state with real operations.

Use **Canvas** when the task is to browse or edit table rows, import a file
or make bulk changes. Each table has an entry at `/tables/<model>` where a
person can open a Canvas session. Check that the rows show the right names
and fields. Reuse Review for proposal decisions.

Every table and Canvas session has Create and CSV import controls. Map columns,
preview, then apply directly or save native drafts for review. Match an editable
`is_unique: true` text or number field to update
existing rows without duplicating them; repeated match values in one file are
refused so the member can resolve the ambiguity.

Run `bun run dev` and complete the main task with local data. Reload the
page and verify the result in the right place. A draft belongs in Review
and must leave published records unchanged. A direct save should appear on
the effective date. Check the sections listed in step 4 still load and
delete unused sample data.

## 7. Hand off to deploy

Summarize for the builder in a few lines: what the section now does, what
changed in shared tables, anything renamed or retired, and anything refused
with the alternative taken. Then follow the `deploy` skill. Do not commit,
push or merge without the builder's go-ahead.

## The comparison brief's requests

- "Add an optional source field to Deal": add, compile, migrate, rehearse.
- "Rename amount to value": keep `id: "amount"`, set `name: "value"`; list pages.
- "Change value from a number to text": refuse; offer a new text field + copy.
- "Remove source": delete the field; it is retired with its data kept.
- "A pipeline board grouped by stage": custom page (`references/add-page.md`).
