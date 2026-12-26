# First deployment

Reuse or, with the builder's authorization, create a Neon database and a Vercel
project for the app using the builder's existing CLI logins (`vercel` CLI +
Neon via the Vercel Marketplace or existing Neon project). The builder signs in
themselves. Use manual `vercel deploy --prod` deployments; leave Git auto-deploy
disconnected so no GitHub App install is required and migrations always run
before code goes live.

Keep the direct (non-pooler) Neon owner URL as `MIGRATION_DATABASE_URL` in
ignored `.env.migrate`. Never put it or Neon API credentials in `.env.local` or
Vercel's app environment, and never print generated passwords or secrets in
chat.

- **Restore points:**
  - With local PostgreSQL 17 client tools (`psql`, `pg_dump`, `pg_restore`) on
    `PATH`, local `.local/restore-points` works out of the box and preserves
    live Better Auth tables during undo.
  - To take Neon branch snapshots on `migrate`, set `NEON_API_KEY`,
    `NEON_PROJECT_ID`, and `NEON_BRANCH_ID` in `.env.migrate`. On machines
    without local `libpq`, you can explicitly opt into Neon API branch undo
    with `NEON_UNDO_MODE=branch_restore` (see `references/undo.md`).

Generate a separate SQL runtime login name and a random password of at least 32
characters directly into `.env.local` (never echo it in chat). Set its
connection URL as `APP_DATABASE_URL` in `.env.local` and Vercel. Do not create
the login in the Neon console: `bun run migrate` creates it if missing, checks
that it is unprivileged, and grants kernel/Auth access. `AUTH_DATABASE_URL` may
be omitted to reuse that login. Existing passwords are never reset on migration
retries.

Also set `BETTER_AUTH_URL` to the app's public origin and generate a
`BETTER_AUTH_SECRET` of at least 32 characters directly into `.env.local` and
Vercel. Use `.env.example` for remaining runtime settings.

For a custom default, set `APP_KERNEL_ROLE` in the migration environment
on every run, including repeat migrations. Setting it only on the web
server has no effect on the installed default. Omitting it infers the sole
declared role on first install and otherwise selects `member` (on existing
Better Auth databases, it preserves the installed member-trigger default;
app-managed installs must keep setting `APP_KERNEL_ROLE`).
If the policy lists roles, migration rejects a default outside that list.
An empty role list skips this check and grants no access.

Before changing an existing default, check who inherits it.

- For people, look for this organization's `member` rows with null
  `arrusted_roles` in the auth database. If the column is missing, first
  migrate with the old default. Use `people set-role` to assign explicit
  roles to people who should keep their access.
- Agents and connectors without a declared `role` also inherit the default.
  To keep their access unchanged, set their `role` in the schema before
  compiling. Migrate only the freshly compiled release.

Compile and check the app, run `migrate` as the owner, and set
`APP_ALLOW_SIGN_UP=false` in Vercel **before** deploying so public sign-up is
never open on a reachable URL.

Use the `organizationId` from `app/data/auth.ts` for `<appId>`. For the
generated starter policy, provision people offline before deployment.

- For a new owner, run `bun run people add <email> --org <appId> --role approver`.
- For a new teammate, run `bun run people add <email> --org <appId>` to
  inherit the installed default (Drafter unless configured otherwise).
  To assign Drafter explicitly, add `--role member`.
- If the owner already belongs to the organization, skip creation. To change
  their access, use `bun run people set-role <email> --org <appId> --role approver`
  only after checking the intended roles. This replaces the entire list.
  Repeat `--role` for each additional role to keep.

If the schema has no authorization policy, omit `--role` for everyone and
skip role assignment. For a custom policy, use the role IDs it declares.

The add command saves credentials in an ignored `.local/` file. Then run
`vercel deploy --prod`.
