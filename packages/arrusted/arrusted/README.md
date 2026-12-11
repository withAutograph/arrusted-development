# `arrusted`

Unified runtime, schema compiler CLI, authentication helpers, and UI components for Arrusted applications.

## Install

```bash
bun add arrusted
```

Platform-native `schema-compiler` and `cue` binaries are installed automatically via optional platform packages (`@arrusted/cli-darwin-arm64` and `@arrusted/cli-linux-x64`).

Optional peer dependencies (install only what your app uses):

- `better-auth` — required when importing `arrusted/auth` or `arrusted/auth/server` / `arrusted/auth/client`
- `next` — required for `arrusted/next` and `arrusted/routes`
- `react` & `react-dom` — required for `arrusted/ui` and `arrusted/client`
- `ag-grid-enterprise` (`33.3.0`) — optional, required only when using `arrusted/ui/grid-advanced`

## Subpath Exports

| Subpath | Purpose |
| --- | --- |
| `arrusted` | Core runtime, compiler, migration, and restore-point APIs |
| `arrusted/server` | Server runtime (`createGeneratedAppRuntime`, `setupGeneratedAppLocal`, `installGeneratedAppRuntime`) |
| `arrusted/data` | Typed data client (`createDataClient`, `WriteOptions`, `ApplyOptions`) |
| `arrusted/routes` | Next.js CRUD & `/api/apply` route handlers (`createAppRoutes`, `gridSchema`) |
| `arrusted/next` | Next.js integration helpers |
| `arrusted/client` | Client-side runtime helpers (`"use client"`) |
| `arrusted/pool` | `ResilientPool`, `bindPoolToSearchPath` |
| `arrusted/errors` | Structured kernel error helpers |
| `arrusted/actor-binding` | Actor binding helpers |
| `arrusted/artifact-helpers` | Generated artifact helpers |
| `arrusted/cli` | Programmatic CLI entrypoint |
| `arrusted/auth` | Server auth helpers (`createAppAuth`, `addPerson`, `removePerson`, `resetPersonPassword`, `createPasswordResetLink`) |
| `arrusted/auth/server` | Server auth helpers |
| `arrusted/auth/client` | Better Auth React client (`"use client"`) |
| `arrusted/auth/cli` | Programmatic auth CLI entrypoint |
| `arrusted/ui` | Design-system components, `EditableRowVersionGrid`, `ResetPasswordForm`, `Icons` (`"use client"`) |
| `arrusted/ui/grid-basic` | AG Grid Community bootstrap (`bootstrapBasicGrid`) |
| `arrusted/ui/grid-advanced` | AG Grid Enterprise bootstrap + `GroupedGrid` (`bootstrapAdvancedGrid`) |
| `arrusted/ui/styles.css` | Theme tokens + editable-grid styles (`@import "arrusted/ui/styles.css";`) |

## CLI

```bash
arrusted compile [--schema <path>] [--out <dir>] [--catalog <file>]
arrusted migrate [apply] [--release <dir>] [--allow-retire]
arrusted migrate:undo [--force]
arrusted migrate:rehearse [--release <dir>] [--allow-retire]
arrusted auth people add <email> [--name <name>] [--org <orgId>] [--schema <auth_schema>]
arrusted auth people reset-password <email> [--org <orgId>] [--schema <auth_schema>]
arrusted auth people reset-link <email> [--org <orgId>] [--schema <auth_schema>] [--origin <url>] [--reset-path <path>] [--expires <seconds>]
arrusted auth people remove <email> [--org <orgId>] [--schema <auth_schema>]
```

## Upgrading from `0.1.0-alpha.x` (`@arrusted/{core,auth,ui}`)

`0.2.0-alpha.1` consolidates `@arrusted/core`, `@arrusted/auth`, and `@arrusted/ui` into `arrusted`:

- `@arrusted/core/*` → `arrusted/*`
- `@arrusted/auth/*` → `arrusted/auth/*`
- `@arrusted/ui/*` → `arrusted/ui/*`
- `arrusted-auth ...` → `arrusted auth ...`
- Re-run `arrusted compile` after upgrading so `.generated/release` imports from `arrusted`.

## Environment Variables

| Variable | Required for | Purpose |
| --- | --- | --- |
| `MIGRATION_DATABASE_URL` | `migrate`, `migrate:undo`, `migrate:rehearse` | Owner-privileged PostgreSQL connection used to install/upgrade kernel and auth tables. |
| `APP_DATABASE_URL` | Runtime + `migrate` | Least-privilege runtime PostgreSQL connection used by the web app. |
| `AUTH_DATABASE_URL` | Optional split auth role / `arrusted auth` | Optional separate PostgreSQL connection for Better Auth tables (falls back to `APP_DATABASE_URL`). |
| `AUTH_SCHEMA` | Multi-app deployments | Dedicated Better Auth schema for this app (`public` default, or `auth_<app>` such as `auth_crm`). |
| `APP_KERNEL_ROLE` | Policy-enabled schemas | CUE `authorization.roles` identifier granted to human members of this app (for example `crm_user`). |
| `PRODUCTION_APP_DATABASE_URL` | `migrate:rehearse` only | Production database URL used as a safety guard so rehearsal never runs against production. |
| `BETTER_AUTH_URL` | Behind a reverse proxy / `reset-link` | Canonical public app origin (e.g. `https://crm.example.com`). |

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
```
