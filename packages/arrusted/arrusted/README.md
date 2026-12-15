# `arrusted`

Unified runtime, schema compiler CLI, authentication helpers, and UI components for Arrusted applications.

## Install

```bash
bun add arrusted
```

Platform-native `schema-compiler` and `cue` binaries are installed automatically via optional platform packages (`@arrusted/cli-darwin-arm64` and `@arrusted/cli-linux-x64`).

Optional peer dependencies (install only what your app uses):

- `better-auth` — required when importing `arrusted/auth`, `arrusted/auth/server`, `arrusted/auth/client`, `arrusted/auth/agent`, or `arrusted/auth/ui`
- `@better-auth/oauth-provider` & `@better-auth/cimd` — required when using `arrusted/auth/agent` or `arrusted/auth/ui` (OAuth / agent grants / Canvas MCP framing)
- `next` — required for `arrusted/next` and `arrusted/routes`
- `react` & `react-dom` — required for `arrusted/ui`, `arrusted/canvas`, `arrusted/auth/ui`, and `arrusted/client`
- `ag-grid-enterprise` (`33.3.0`) — optional, required only when using `arrusted/ui/grid-advanced`
- `ag-charts-enterprise` (`14.1.0`) — optional, required only when using `arrusted/canvas/charts-advanced` (community charts `breakdown`, `donut`, `stacked_timeline`, `combined`, and `scatter` work out of the box via MIT `ag-charts-community`)

## Subpath Exports

| Subpath | Purpose |
| --- | --- |
| `arrusted` | Core runtime, compiler, migration, and restore-point APIs |
| `arrusted/server` | Server runtime (`createGeneratedAppRuntime`, `createPostgresDataContext`, `verifyCheckedRelease`, `setupGeneratedAppLocal`, `installGeneratedAppRuntime`) |
| `arrusted/data` | Typed data client (`createDataClient`, `WriteOptions`, `ApplyOptions`) |
| `arrusted/routes` | Next.js CRUD & `/api/apply` route handlers (`createAppRoutes`, `gridSchema`) |
| `arrusted/next` | Next.js integration helpers (`nextAppConfig`) |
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
| `arrusted/auth/agent` | Single-org OAuth, agent grants, and Canvas frame CORS helpers (`createSingleOrganizationAuth`, `withCanvasFrameCors`, `agentResourceMetadata`) |
| `arrusted/auth/ui` | OAuth consent, device authorization pages, and OAuth-aware React auth client (`AgentGrantPage`, `CanvasDevicePage`, `agentAuthClient`, `createAgentAuthClient`, `"use client"`) |
| `arrusted/ui` | Design-system components, `EditableRowVersionGrid`, `ResetPasswordForm`, `Icons` (`"use client"`) |
| `arrusted/ui/grid-basic` | AG Grid Community bootstrap (`bootstrapBasicGrid`) |
| `arrusted/ui/grid-advanced` | AG Grid Enterprise bootstrap + `GroupedGrid` (`bootstrapAdvancedGrid`) |
| `arrusted/ui/styles.css` | Theme tokens + editable-grid + org-chart styles (`@import "arrusted/ui/styles.css";`) |
| `arrusted/canvas` | Interactive Canvas workspace (`Canvas`, `CopySessionButton`, `formatAgentSessionPrompt`, `createMemoryCanvasClient`, `parseLayout`, `"use client"`) |
| `arrusted/canvas/client` | Canvas HTTP/SSE client (`createCanvasClient`, `createCanvasHttpClient`, `"use client"`) |
| `arrusted/canvas/server` | Canvas server host & MCP session helpers (`createCanvasHost`, `runtimeFromDatabaseUrl`) |
| `arrusted/canvas/protocol` | Canvas wire protocol types and path helpers |
| `arrusted/canvas/charts-advanced` | Optional AG Charts Enterprise bootstrap (`bootstrapAdvancedCharts`) for `heatmap`, `range_marker`, and `waterfall` charts |
| `arrusted/canvas/mcp-app` | Packaged MIT community Canvas MCP App HTML bundle (`readCanvasMcpAppHtml`) and resource constants |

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

## Runtime Login Rotation & Rebind Recovery

- **Rotating the runtime password (same role name):** `arrusted migrate` never resets an existing runtime role's password on rerun. Rotate the password interactively in `psql` with `\password "<runtime_role>"` (or `ALTER ROLE "<runtime_role>" WITH PASSWORD '...';`, which immediately replaces the password for new connections — coordinate a brief maintenance window or swap to a new role via the rebind steps below). Update `APP_DATABASE_URL` in your hosting environment — update `AUTH_DATABASE_URL` **only** when it uses that same rotated login (if `AUTH_DATABASE_URL` uses a separate auth role, leave it unchanged) — then redeploy and verify reads/writes.
- **Changing the runtime or auth role name (fail-closed `AUTH_SCHEMA` guard):** `arrusted migrate` refuses to rebind an existing `AUTH_SCHEMA` while `<authSchema>.member` still carries an `autograph_member_kernel` trigger bound to the old runtime login, and refuses in both runtime-only and split-auth setups while another login still holds auth-schema or Better Auth table grants (verify any other grants on a retired login yourself). To intentionally rebind an app to a new login during a maintenance window using the owner connection (`MIGRATION_DATABASE_URL`):
  1. Drop the existing `autograph_member_kernel` trigger on `<authSchema>.member` (`DROP TRIGGER IF EXISTS autograph_member_kernel ON "<authSchema>"."member";`).
  2. Revoke the old login's privileges on `<authSchema>` and its Better Auth tables (`REVOKE ALL ON ALL TABLES IN SCHEMA "<authSchema>" FROM "<old_role>";` and `REVOKE ALL ON SCHEMA "<authSchema>" FROM "<old_role>";`, plus any `ALTER DEFAULT PRIVILEGES` grants if applicable).
  3. Update only the connection URL(s) for the role(s) you are changing: if `AUTH_DATABASE_URL` is set to a separate auth login and only the runtime role changed, update `APP_DATABASE_URL` and leave `AUTH_DATABASE_URL` unchanged (if `AUTH_DATABASE_URL` is unset, it falls back to `APP_DATABASE_URL` and moves to the new login as well); if only the auth role changed, update `AUTH_DATABASE_URL` and leave `APP_DATABASE_URL` unchanged; update both to one login only when intentionally switching to a shared login. Then run `arrusted migrate` (which provisions the new login if absent, grants runtime/auth privileges, and recreates the `autograph_member_kernel` trigger for the new login).
  4. Redeploy the app with the updated URLs, and drop the retired login only once traffic has drained and neither `APP_DATABASE_URL` nor `AUTH_DATABASE_URL` still uses it.

## Typed Drafts & Agent Runs

The generated data client supports typed draft staging and review without raw kernel calls (on policy-absent schemas; policy-aware drafts are planned for `0.3`). Pass `sourceRef` on `runtime.dataContext({ actorId, sourceKind: "agent", sourceRef: run.run_id, authorize })` so every write through that context (`create`, `update`, `delete`, and `apply`) carries the agent run reference automatically (a per-call `sourceRef` in `WriteOptions` overrides it):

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
