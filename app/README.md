# Starter app

This is the source version of the starter. It uses the repository's kernel,
compiler, Canvas and Better Auth packages. `arrusted create` turns the same
files into a standalone project.

The deployment scope is `starter/starter`. The organization is created with the
first account and never appears as a picker. Membership and OAuth consent are
rechecked for every data operation. The database derives each person's data
access from their Auth member row.

Access depends on `schema/app.cue`.

- **This checkout** declares no authorization policy. Every member can open each
  table, publish directly and decide drafts.
- **A scaffolded app** declares three roles. Viewers read. Drafters (role ID
  `member`, the default) submit changes for review. Approvers can also publish
  directly and decide drafts.

If you replace the scaffolded models, replace their grants too and map your role
IDs in `canvasAccessByRole` in `app/data/canvas.ts`.

## First run

Use a dedicated database for each app. The migrator refuses to change the app or
organization ID of an installed database. Local migrations need `pg_dump` on
your PATH to create restore points.

From the repository root, install dependencies with the pinned Bun. In `app/`,
copy `.env.example` to `.env.local` for the runtime connections and random secret.
Copy `.env.migrate.example` separately to `.env.migrate` for the owner connection.
Never put owner credentials or Neon API keys in a Next `.env*` file such as
`.env.local`: Next loads these into the HTTP process. `.env.migrate` is read only
when explicitly passed to Bun. Do not use the owner as `APP_DATABASE_URL`.

For a disposable local PostgreSQL server, create the database as its owner:

```sql
CREATE DATABASE starter;
```

Set `APP_DATABASE_URL` to a separate runtime login with a generated password of
at least 32 characters; migrate creates it. Run these from `app/`:

```sh
bun scripts/compile.ts
bun --env-file=.env.local --env-file=.env.migrate scripts/migrate.ts apply
bun run dev
```

Open `http://localhost:3000` and create your account. `.env.example` leaves
sign-up open for this local step. Set `APP_ALLOW_SIGN_UP=false` before the app is
reachable by anyone else.

The migrator grants the runtime login only
the generated kernel capabilities and Auth table access. `bun run build`
compiles the CUE source without database credentials and builds Next.js.
`bun --env-file=.env.local --env-file=.env.migrate run start` applies the separate
migration step before opening the HTTP listener, then removes migration and Neon credentials from the server process.
A failed migration prevents startup. For hosted deploys, run owner `bun run migrate`
from the builder's machine, then `vercel deploy --prod`. Disable Git auto-deploy.
There is no hosted setup/check runner. See the deploy skill for the short flow.
Migration creates a missing restricted SQL login from `APP_DATABASE_URL` (use a
generated password of at least 32 characters), then grants kernel/Auth access.
No provider deployment has been exercised.

Search Tables by name to preview up to eight published rows you can read.
Set `APP_TIME_ZONE=America/New_York` (or another IANA time zone) to give
Tables, Explore, Canvas and connected agents the same calendar day. Without
it, the browser uses its local day and agents default to UTC. A date in a
link or a saved session always takes precedence. Use **Open canvas** to start a working session for the
displayed day. Canvas supplies grids, draft review and history. With draft
access, you can also create records or import CSV from a table or session.
Map columns, preview, then apply
directly or save native drafts. We recommend 500 records per import. Larger imports can take longer or time out. CSV files must fit within 512 KiB. Choose
an editable `is_unique` field to update existing records on repeated imports; duplicate
match values within one file are refused. The same kernel write path validates both
creation and imports. Session creation keeps its request ID on retries.

To add a sample Note, choose its table from Overview, open **Add records or import
CSV**, fill in the record, choose **Save as**, and preview before saving. For a new
app, you can replace the example models in `schema/app.cue` before the first
migration, then run `bun run compile && bun run check`. Overview and the table
pages use the compiled schema. To start a custom section, use
`app/(sections)/overview/page.tsx` as a route example and add navigation for your
new page in `app/workspace/section-shell.tsx`.

## Connect an agent

Open **Connect AI** in the app and copy its MCP address into your agent. Sign in
and review the consent page. The connection acts for you and never exceeds your
current role.

With the base `work_session` permission, an agent can read records, inspect
drafts you can read, and privately stage edits, new records and deletions. You
check them in **Unsaved changes** and Save. Save creates one draft. An approver
then decides it in Review. This is the normal path.

Your MCP client can request more through separate OAuth scopes. The consent page
lists each action before you allow it.

| Scope | What the agent may do when you ask |
| --- | --- |
| `work_session_submit` | Submit its own staged changes for Review and check the outcome |
| `work_session_delegate_submit_all` | Submit everything staged in the session, including your edits. Also needs `work_session_submit` |
| `work_session_delegate_revise` | Correct one named pending draft and leave the replacement in Review |
| `work_session_delegate_approve` | Approve one named draft |
| `work_session_delegate_publish` | Publish its own staged changes directly, without a draft |

Each scope is requested with `work_session`. None implies another, apart from
the pairing noted above. Revising, approving and publishing also require you to
be an approver. Arrusted checks your permissions each time but cannot see your
conversation, so it will not ask you to confirm each action. Allow these scopes
only for an agent you trust to follow your instructions. Connected agents cannot
revert or discard saved drafts.

A registered background job is a separate actor with its own permissions. See
[background jobs](../docs/generated-data-operations.md#background-jobs-that-submit-drafts-or-publish).

### Connection details

The MCP endpoint is `/starter/api/mcp` and uses the OAuth PKCE flow.
Discovery is at `/.well-known/oauth-protected-resource/starter/api/mcp` and
`/.well-known/oauth-authorization-server/api/auth`. Cookie-only MCP requests are
rejected. Device pairing at `/auth/device` gives the chat Canvas its separate
human token. The app’s build and dev commands build `packages/canvas-host` to
include its MCP Apps HTML resource. If that artifact is missing, the existing
host deliberately serves text tools only.
Set `CANVAS_FRAME_ORIGINS` for additional trusted MCP frame origins.

Agents stage field edits with `stage_changes` and new records with
`stage_create`. For a batch, `open_importer` shows the importer in clients that
support embedded views. Otherwise `propose_records` and `import_csv` return
proposal JSON without saving anything. Paste it under **Add records or import
CSV**, choose **Claude proposal**, and preview before saving.

From the builder terminal, `MIGRATION_DATABASE_URL` (owner connection) plus
`bun run records:import <table> <file.csv> [--match unique_field]` persists ordinary kernel
writes as the deployment's first member. Headers identify fields; pass `--match <field>`
for any editable `is_unique: true` field on the table to update matching records on repeat
imports and copy/fill updates (blank/omitted fields stay unchanged). Without `--match`,
rerunning creates new records with client-generated UUIDs (`new_record_id`). The owner
connection stays out of the running app's environment.

## People

Public sign-up is closed unless `APP_ALLOW_SIGN_UP=true`. With sign-up closed,
add accounts from the terminal.

```sh
bun run people add <email> --org starter
bun run people reset-link <email> --org starter
```

For a new account, open the temporary password file at the path printed by
`people add`. Sign in at `/auth/sign-in` with the email and that password.
To choose a new password, run `people reset-link` and open the one-time link
in the file at the path it prints.
Share either file's contents privately. The starter sends no email.

In an app with roles, pass `--role` to `people add` for someone new. For an
existing member, verify who controls the account before using `people set-role`.
Local sign-up does not verify email ownership. The command replaces their whole role list and
keeps their password.

## Checks and maintenance

Local checks: `bun run check`; the Auth regression tests run against a disposable
local PostgreSQL cluster under `AUTH_AGENT_GRANT_POSTGRES=1` (or an explicit
loopback `SINGLE_ORG_TEST_DATABASE_URL`), creating a unique database and dropping
it when complete. Provider deployment and connector UI behavior require separate
hosted proof.

Mise exposes the same app-owned commands from the repository root:
`mise //app:compile`, `mise //app:dev`, `mise //app:build`,
`mise //app:migrate`, `mise //app:migrate:undo -- --accept-data-loss`,
`mise //app:migrate:rehearse`, and `mise //app:records:import`. Review the
[undo procedure](../.agents/skills/deploy/references/undo.md) before confirming a
snapshot restore. The migration commands use `MIGRATION_DATABASE_URL` for the
target connection. Apply and rehearsal also require `APP_DATABASE_URL`;
omission is refused before migration.
For rehearsal, point both URLs at the disposable database and supply
`PRODUCTION_APP_DATABASE_URL` only for the production-target isolation check.
`AUTH_DATABASE_URL` is optional. Rehearsal refuses the production target and
executes every section list query using the restricted runtime login.
`MIGRATION_DATABASE_URL` is scrubbed before the app server starts.

The migration stores normalized schema, checksum, source commit, timestamp and
restore-point identity in `kernel_applied_schema`. Undo restores data and that
record together and prints the source commit to revert. It preserves current
Auth tables (users, accounts/passwords, sessions, memberships and OAuth grants),
and re-syncs the kernel membership projection using current runtime bindings.
The installed Auth checksum survives even undo of the first app migration.
Hosted libpq commands use
`sslmode=verify-full` with system root certificates. Local archives live in
ignored `.local/restore-points`; keep them on durable storage if they are your
recovery mechanism. Setting all three of `NEON_API_KEY`, `NEON_PROJECT_ID` and
`NEON_BRANCH_ID` selects the Neon branch adapter. Its provider path has only
mock evidence in this phase. Backups are retained until the owner removes them.

Run the database regressions from the repository root with the pinned toolchain
and PostgreSQL 17 client programs on PATH. Each suite creates and drops its own
disposable database; no provider credentials are used:

```sh
export KERNEL_TEST_DATABASE_URL=postgres://postgres:test@localhost:55432/postgres
export RESTORE_POINTS_TEST_DATABASE_URL="$KERNEL_TEST_DATABASE_URL"
export AUTH_AGENT_GRANT_POSTGRES=1
export CARGO_TARGET_DIR="$PWD/target"
export CARGO_INCREMENTAL=0
mise exec -- ./node_modules/.bin/vp test --config app/vite.config.ts --run
mise exec -- bun test app/scripts/restore-points.test.ts
mise exec -- ./node_modules/.bin/vp test --config packages/auth/vite.config.ts --run packages/auth/__tests__/single-organization.test.ts
```

The migration suite covers table/field additions, rename aliases with rows,
retirement, historical type refusal, real process interruption, lock exclusion,
undo alignment, runtime membership and agent write denial. The core upgrade
fixture changes real package SQL while leaving the model unchanged, and proves
upgrade/retry/undo through the same command. This is a controlled package fixture,
not evidence of a published npm package upgrade.

## Supported schema changes

The compiler supports new tables, optional fields on existing tables, stable-id
renames with retained aliases, and one-way archival by removing fields or tables. Archived IDs, names and
aliases cannot be reused: create a differently named field or table instead. Table public `name` and `aliases` work
like fields; choice options retain their stable ids and previous labels as aliases.

Required and unique constraints check current open mainline versions; closed
history and pending drafts keep their data. Failures list record ids. To add a
required field: add it optional, fill records through ordinary writes, then require
it. To change a type: add a new field, copy values through ordinary writes while
reporting conversion failures, then archive the old field. Types are immutable
across archival. Permanent deletion and bespoke data migrations are not supported.

The compiler accepts the deterministic build version as an explicit input;
release tooling does not rewrite compiled artifacts. Returning to identical
source after adding a field applies its removal as an archive. The ledger may
record the same release at separate applied positions; retrying the current
release remains a no-op. Re-running migration with
`APP_DATABASE_URL` repairs a missing runtime binding even without a schema change.

The create/import regression and rendered control tests can be run separately:

```sh
WORK_SESSION_TEST_DATABASE_URL=postgres://postgres:test@localhost:55432/postgres \
  CARGO_TARGET_DIR="$PWD/target" CARGO_INCREMENTAL=0 \
  mise exec -- ./node_modules/.bin/vp test --config packages/work-session-tools/vite.config.ts \
  --run packages/work-session-tools/__tests__/records-postgres.test.ts
mise exec -- ./node_modules/.bin/vp test --config packages/work-session-tools/vite.config.ts \
  --run packages/work-session-tools/__tests__/records.test.ts \
  packages/work-session-tools/__tests__/core.test.ts packages/work-session-tools/__tests__/adapters.test.ts
mise exec -- ./node_modules/.bin/vp test --config app/vite.ui.config.ts --run
```
