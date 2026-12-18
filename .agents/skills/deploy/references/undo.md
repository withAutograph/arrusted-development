# Undo the last schema change

Explain what undo rolls back and confirm the builder's intent before running:

- **Default (`pg_dump`, local `libpq` installed):** restores the entire `public`
  schema (app records and schema, including any sibling apps sharing the
  database) to just before the last migration; later record edits are lost.
  Current Auth accounts, sessions, memberships, and OAuth grants in `auth_*`
  schemas survive.
- **Neon API branch restore without local `libpq` (`NEON_UNDO_MODE=branch_restore`):**
  when `NEON_API_KEY`, `NEON_PROJECT_ID`, and `NEON_BRANCH_ID` were set during
  `migrate` and local `libpq` is not installed, explicitly opting in with
  `NEON_UNDO_MODE=branch_restore` rolls back the **entire Neon branch** (all
  databases, roles, and Better Auth tables—including user removals, password
  resets, and sessions) to the snapshot branch, while preserving pre-undo state
  in a `pre-undo-<branchId>-*` branch. Multi-database branches are refused
  unless `--force` is passed.

From the app directory, run:

```sh
bun --env-file=.env.local --env-file=.env.migrate run migrate:undo
```

Pass `-- --force` only after confirming shared-database / multi-auth-schema
impact with the builder.

Use the matching source commit printed by the command, including saved dirty
source files if it reports them. Redeploy that source with
`vercel deploy --prod`; do not apply an old schema as a forward migration. Check
restored records in the app. For code-only changes with no migration, redeploy
the matching earlier commit without undoing a database migration.
