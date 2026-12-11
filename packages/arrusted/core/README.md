# `@arrusted/core`

Core CUE schema compiler, shared-Postgres migration CLI, resilient connection pooling, generated data client, and Next.js App Router helpers for Arrusted applications.

## CLI (`arrusted`)

```bash
# Compile schema/*.cue into .generated/release/
bunx arrusted compile

# Apply additive schema & per-app auth_* / role migrations
bunx arrusted migrate

# Restore the shared public schema to the prior restore point (preserving marked auth_* schemas)
# Pass --force when multiple app auth schemas share the database
bunx arrusted migrate:undo [--force]
```

> **Shared-database warning (`migrate:undo`):** `migrate:undo` restores the **entire shared `public` schema** to the local restore point captured before the last migration. In a multi-app shared database, this rolls back app-table writes across **all** sibling apps since that migration (while preserving `auth_*` accounts, memberships, and sessions). When more than one marked app auth schema exists in the database, `migrate:undo` refuses unless `--force` is explicitly passed.

Native `schema-compiler` and `cue` binaries are resolved automatically from `@arrusted/cli-darwin-arm64` or `@arrusted/cli-linux-x64` (`optionalDependencies`).

## Environment Variables (`migrate` & Runtime)

| Variable                      | Required                                        | Description                                                                                                                                                                               |
| :---------------------------- | :---------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MIGRATION_DATABASE_URL`      | `migrate` / `migrate:undo` / `migrate:rehearse` | Direct (non-`-pooler`) PostgreSQL owner connection URL. Remote hosts require `?sslmode=verify-full` (on Neon, replace `?sslmode=require` with `?sslmode=verify-full`).                    |
| `APP_DATABASE_URL`            | `migrate` / App runtime                         | Restricted per-app PostgreSQL runtime login URL (supports Neon `-pooler` endpoints; remote hosts require `?sslmode=verify-full`). `migrate` provisions the role automatically if missing. |
| `AUTH_DATABASE_URL`           | Optional (`migrate` / Auth runtime)             | Dedicated Better Auth PostgreSQL login URL; defaults to `APP_DATABASE_URL` when omitted.                                                                                                  |
| `AUTH_SCHEMA`                 | Multi-app deployments                           | Dedicated Better Auth schema for this app (`public` default, or `auth_<app>` such as `auth_crm`).                                                                                         |
| `APP_KERNEL_ROLE`             | Policy-enabled schemas                          | CUE `authorization.roles` identifier granted to human members of this app (for example `crm_user`).                                                                                       |
| `PRODUCTION_APP_DATABASE_URL` | `migrate:rehearse` only                         | Production database URL used as a safety guard so rehearsal never runs against production.                                                                                                |
| `BETTER_AUTH_URL`             | Behind a reverse proxy                          | Canonical public app origin (e.g. `https://crm.example.com`) used as fallback for `/api/apply` CSRF checks when `createAppRoutes({ origin })` is not passed explicitly.                   |

Local `pg_dump` restore points default to `./.local/restore-points`, automatically creating `./.local/.gitignore` (`*`) when missing and refusing to write inside a git repository if the target restore-point path is not git-ignored.

## `0.1.0-alpha.4` Scope Notes

- **Mainline human CRUD & CSRF origin:** `createAppRoutes({ runtime, definition, session, origin })` targets human-authenticated mainline reads and writes. Pass `origin` (or set `BETTER_AUTH_URL`) when running behind a reverse proxy so same-origin browser saves to `/api/apply` match the public origin. Non-mainline `mode` and `dry_run` requests are rejected with `400 unsupported_capability`.
- **Bounded `/api/records` reads:** `recordsGET` caps reads via `maxRecords` (default `5000`), supports `?limit=`, and sets `X-Arrusted-Truncated: true` when more records exist.
- **Agent writes & drafts:** Agent writes default to drafts-only unless opted in via `agent_writes.allow_mainline`; typed `ops.drafts` / `ops.agentRuns` lifecycle (on policy-absent schemas), `sourceRef` on `runtime.dataContext` / `WriteOptions` (required at creation for agent contexts unless `agent: { turnId }` is set), and filtered reads over pending drafts (`includePendingDrafts: true | { changeTypes }`).
- **Kernel & auth hardening:** `unique_field_conflict` error envelopes redact field values under write-without-read policies; hosted password reset UI (`<ResetPasswordForm />`), pluggable `sendResetPassword` hook with atomic session revocation, and `arrusted-auth people reset-link` CLI.
- **Kernel enhancements:** Opt-in `is_unique` on single relation fields, multi-field `unique_together` composite constraints, independent `$historyActorId` / `$historyNotes` history grants under declared policies, and structured `required_field_missing` validation on backdated writes before a record's first version.
- **Policy-enabled schemas (`policy_declared = true`):** Role-scoped `list`, `get`, `aggregate`, `history` (including opt-in `$historyActorId` / `$historyNotes` grants), and mainline `apply` are active in `0.1.0-alpha.4`. Staging `draft` writes, `revert`, recent-activity feeds, change-set comparison/diff, and Canvas work sessions are deferred to `0.2`.
- **Additive-by-default migrations:** Retiring existing models, fields, enum options, or change types requires explicit `--allow-retire`.

## Non-Human Actors (`agents` & `connectors`)

Declare non-human writers directly in your CUE `#AppManifest` so `arrusted migrate` provisions and reconciles their `kernel_actor_membership` bindings automatically using the migration owner connection (no separate owner-credential script required):

```cue
manifest: #AppManifest & {
  agents: [
    { id: "message-agent", label: "Message agent" },
  ]
  connectors: [
    { id: "message-sync", label: "Message sync", source_kind: "integration_messages" },
  ]
}
```

- `agents` bind with `actor_kind: "agent"`; `connectors` bind with `actor_kind: "service"`.
- Each entry defaults to `APP_KERNEL_ROLE` (`"member"` by default), or pass an explicit `role` declared in `authorization.roles` / `authorization.grants`.
- Re-running `arrusted migrate` is idempotent. Removing a previously declared actor requires `--allow-retire`, which deactivates its membership (`active = false`). Human membership reconciliation never touches `agent` or `service` actors.

## Typed Drafts & Agent Runs

The generated data client supports typed draft staging and review without raw kernel calls (on policy-absent schemas; policy-aware drafts are planned for `0.2`). Pass `sourceRef` on `runtime.dataContext({ actorId, sourceKind: "agent", sourceRef: run.run_id, authorize })` so every write through that context (`create`, `update`, `delete`, and `apply`) carries the agent run reference automatically (a per-call `sourceRef` in `WriteOptions` overrides it):

```ts
const run = await ops.agentRuns.record({
  agentIdentityId: "message-agent",
  status: "completed",
  sourceArtifacts: [{ sourceId: "msg-1" }],
  finalOutputs: { proposed: 1 },
});

const agentOps = createOperations(
  runtime.dataContext({
    actorId: "message-agent",
    sourceKind: "agent",
    sourceRef: run.run_id,
    authorize,
  }),
);

const draft = await agentOps.apply({
  writes: [agentOps.order.writes.update(target, { status: "confirmed" })],
  mode: "draft",
  notes: "Proposed update",
  effectiveStart: "2026-01-15",
  idempotencyKey: `draft-${run.run_id}`,
});

const pending = await reviewerOps.drafts.list({ sourceKind: "agent" });
await reviewerOps.drafts.approve(draft.id);
// Or discard with a reason stored in draft notes:
await reviewerOps.drafts.discard(draft.id, { reason: "Wrong record" });
```
## Runtime Database Login Rotation

The runtime database role (`APP_DATABASE_URL`) is separate from the schema owner/migration role (`MIGRATION_DATABASE_URL`). To rotate the runtime login password cleanly:

1. Rotate the runtime role password in Postgres (or your managed Postgres provider).
2. Update `APP_DATABASE_URL` in your deployment environment and trigger a redeploy / restart so existing connection pools recycle cleanly.
3. If an active process begins returning `28P01` (`password authentication failed`) before restarting, draining/restarting the app instances clears pooled connections — no schema migration or kernel re-install is required because kernel grants bind to the role name, not its password.
