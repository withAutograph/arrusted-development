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

Compile and check the app, run `migrate` as the owner, and set
`APP_ALLOW_SIGN_UP=false` in Vercel **before** deploying so public sign-up is
never open on a reachable URL. For the generated starter policy, provision the owner offline with
`bun run people add <email> --org <appId> --role approver`. Omit `--role approver`
for teammates who should submit drafts. If the schema has no authorization
policy, omit `--role` for everyone, including the owner. For custom policies,
use roles declared in your schema. Replace `<appId>` with `organizationId` from `app/data/auth.ts`.
The command saves credentials in an ignored `.local/` file. Then run
`vercel deploy --prod`.
