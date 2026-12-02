# `@arrusted/auth`

Single-organization Better Auth integration with isolated `auth_<app>` PostgreSQL schemas, closed sign-up by default (`allowSignUp: false`), and operator member provisioning CLI.

## CLI (`arrusted-auth`)

```bash
# Provision a member and write a generated temporary password to a 0600 file
# at .local/credentials/<auth_schema>--<email>.txt (prints only the file path to stdout)
bunx arrusted-auth people add alice@example.com --name "Alice" --org my-org --schema auth_crm

# Rotate an existing active member's password (revokes active sessions and writes a new 0600 file)
bunx arrusted-auth people reset-password alice@example.com --org my-org --schema auth_crm

# Generate a one-time password reset / invite link (writes a 0600 .reset-link.txt file;
# works even when no email delivery hook is configured)
bunx arrusted-auth people reset-link alice@example.com --org my-org --schema auth_crm --origin https://app.example.com

# Revoke active membership and sessions in auth_<app>
bunx arrusted-auth people remove alice@example.com --org my-org --schema auth_crm
```

Re-running `people add` for an already-active member leaves their password unchanged; use `people reset-password` to generate a new temporary password and revoke active sessions, or `people reset-link` to issue a single-use, time-bounded reset/invite link to `/auth/reset-password?token=...`. Generated temporary passwords and reset links are never accepted via CLI flags or printed to `stdout`. `.local/.gitignore` (`*`) is created automatically when missing, and credential writes refuse if inside a git repository where `.local/credentials/` is not git-ignored.

## Hosted Password Reset (`/auth/reset-password`)

- **Pluggable email delivery:** pass `sendResetPassword` (and optional `resetPasswordTokenExpiresIn` / `onPasswordReset`) to `createAppAuth(...)` to enable self-service `requestPasswordReset` via Better Auth (pass `redirectTo: "/auth/reset-password"` from client callers so Better Auth redirects back with `?token=...`); existing sessions are automatically revoked atomically when a password reset completes.
- **Operator one-time links (no email provider required):** run `arrusted-auth people reset-link <email>` (or call `createPasswordResetLink(...)` on the server) to generate a single-use Better Auth reset token pointing to `/auth/reset-password?token=...`.
- **Hosted UI:** mount `<ResetPasswordForm />` from `@arrusted/ui` on `/auth/reset-password`, wired to `requestPasswordReset` and `resetPassword` from `@arrusted/auth/client`.

## Environment Variables

- `AUTH_DATABASE_URL` (or `APP_DATABASE_URL`): PostgreSQL connection URL for the app's Auth login.
- `AUTH_SCHEMA`: Better Auth PostgreSQL schema (`public` default, or `auth_<app>` such as `auth_crm`).
- `AUTH_ORGANIZATION_ID` (or `CUSTOMER_ID`): Default organization identifier when `--org` is omitted.
- `BETTER_AUTH_SECRET` & `BETTER_AUTH_URL`: Better Auth signing secret (>=32 characters) and canonical app origin.
