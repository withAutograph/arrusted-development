---
name: deploy
description: Deploy an arrusted app from the builder's machine using Vercel CLI and Neon Postgres, or undo its last schema change.
---

# Deploy

Run commands from the app directory. Reuse the builder's Neon database and
Vercel project; follow `references/first-time-setup.md` if they do not exist.
Honor existing authorization and ask before creating resources or spending
money. The builder completes provider login themselves (`gh`, `vercel`, Neon).
Keep credentials, passwords, and API keys out of git and chat output — write
generated secrets directly into ignored env files (`.env.local`, `.env.migrate`)
and never print them.

1. Run `bun run compile` and `bun run check` for the intended source.
2. Optionally run `bun run migrate:rehearse` on a disposable copy. Supply
   `MIGRATION_DATABASE_URL` and required `APP_DATABASE_URL` for that copy, plus
   `PRODUCTION_APP_DATABASE_URL` so the command can refuse the production target.
3. Run `bun --env-file=.env.local --env-file=.env.migrate run migrate` with the
   Neon owner connection in `MIGRATION_DATABASE_URL` and the required restricted
   login in `APP_DATABASE_URL`. This creates a restore point, locks, applies,
   and binds the restricted runtime login. If the schema intentionally retires a
   field or table, pass `--allow-retire` only after confirming with the builder.
   Stop on failure.
4. After migration succeeds, run `vercel deploy --prod` from the same source.
   Use the Vercel CLI directly rather than a Git-connected Vercel project so no
   GitHub App installation or org-level grant is needed and code is never served
   without running `migrate` first.
5. Open the app, sign in, and check the changed table and an existing table.

Run one deploy at a time. A completed migration is a checked no-op on retry; a
failed one rolls back. If another migration holds the lock, wait. Rebuild the
same source if the command reports a build mismatch. If deployment fails after
migration, retry deployment from that source or follow `references/undo.md`; do
not migrate older source as a substitute for undo. Archives are one-way.

For undo, follow `references/undo.md` (confirm data loss and shared-database
impact with the builder first), then redeploy the matching commit it reports.
Report what actually ran; hosted behavior is unproved until exercised.

All owner commands (`migrate`, `migrate:undo`, `migrate:rehearse`) use
`MIGRATION_DATABASE_URL`. Keep it in `.env.migrate` on the builder's machine;
never put it or `NEON_API_KEY` into `.env.local` or Vercel's runtime
environment. Apply refuses a missing `APP_DATABASE_URL` before database work.
