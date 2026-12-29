# `arrusted`

Unified runtime, schema compiler CLI, authentication helpers, and UI components for Arrusted applications.

## Install

This guide describes the 0.4.1 package. See [Upgrading from 0.4.0](#upgrading-from-040-to-041) for existing apps.

You need

- Bun and Node.js. The repository is tested with Node.js 24.
- Git, unless you pass `--no-git` to `create`.
- PostgreSQL 16 or newer. The installer checks the server version before applying changes.
- PostgreSQL client tools (`psql`, `pg_dump`, and `pg_restore`) at least as new as your server for local restore points and undo (auto-resolved from `PATH` or standard versioned directories such as `/opt/homebrew/opt/postgresql@<major>/bin` and `/usr/lib/postgresql/<major>/bin`).
- An Apple silicon Mac or x64 Linux for the prebuilt `schema-compiler` and `cue` binaries. They install automatically through `@arrusted/cli-darwin-arm64` and `@arrusted/cli-linux-x64`. On another platform, set `ARRUSTED_SCHEMA_COMPILER_BIN` and `ARRUSTED_CUE_BIN` to your own builds.

Once 0.4.1 is on npm, start a new app with one command. For a source checkout, see the [repository setup](https://github.com/withAutograph/arrusted-development#readme).

```bash
bunx arrusted@0.4.1 create inventory --brief "Track equipment and the sites that use it" --agent codex --deploy no
```

It writes the starter, a brief, and instructions for Claude Code, Codex or Cursor. Open the project in your agent and ask it to follow `BRIEF.md` and `AGENTS.md`. Then follow [the first sign-in steps](#sign-in-as-the-first-approver).

To add Arrusted to an existing app, install the package. Check the installed version before using the 0.4 examples below.

```bash
bun add arrusted
```

Optional peer dependencies (install only what your app uses):

- `better-auth` — required when importing `arrusted/auth`, `arrusted/auth/server`, `arrusted/auth/client`, `arrusted/auth/agent`, or `arrusted/auth/ui`
- `@better-auth/oauth-provider` & `@better-auth/cimd` — required when using `arrusted/auth/agent` or `arrusted/auth/ui` (OAuth / agent grants / Canvas MCP framing)
- `next` — required for `arrusted/next` and `arrusted/routes`
- `react` & `react-dom` — required for `arrusted/ui`, `arrusted/canvas`, `arrusted/auth/ui`, and `arrusted/client`
- `ag-grid-enterprise` (`33.3.0`) — optional, required only when using `arrusted/ui/grid-advanced` (MIT `ag-grid-community` via `arrusted/ui/grid-basic` works out of the box)
- `ag-charts-enterprise` (`14.1.0`) — optional, required only when using `arrusted/canvas/charts-advanced` (community charts `breakdown`, `donut`, `stacked_timeline`, `combined`, and `scatter` work out of the box via MIT `ag-charts-community`)

## Quickstart

### 1. Define `schema/app.cue`

```cue
package schema

manifest: #AppManifest & {
  app_id: "acme"
  customer_id: "acme"
  version: "v1"
  label: "Acme Workspace"
  models: [
    {
      id: "company"
      kind: "entity"
      label: "Company"
      display_field_id: "name"
      fields: [
        {id: "name", label: "Name", type: "text", required: true},
        {id: "domain", label: "Domain", type: "text", is_unique: true},
      ]
    },
    {
      id: "invoice"
      kind: "entity"
      label: "Invoice"
      display_field_id: "number"
      fields: [
        {id: "number", label: "Invoice #", type: "text", required: true, is_unique: true},
        {id: "company", label: "Company", type: "relation", target_model: "company", required: true},
        {id: "status", label: "Status", type: "enum", required: true, option_set: [
          {id: "draft", label: "Draft"},
          {id: "sent", label: "Sent"},
          {id: "paid", label: "Paid"},
        ]},
        {id: "amount", label: "Amount", type: "number", required: true},
        {id: "currency", label: "Currency", type: "iso_currency", required: true},
      ]
    },
  ]
}
```

Store a one-off amount as a `number` with a separate `iso_currency` field, as above. Use `money_rate` for an amount per period, such as a salary. When you sum one-off amounts, group by currency and read each group. The overall total adds different currencies together.

> **Note on `authorization:`:** Single-team workspace access works out of the box without declaring `authorization:`. When you declare an `authorization:` block, DB/API reads, writes, Drafts, Revert, `change_set_diff`, `recent_activity`, Canvas Save/Review, and `agent_run` recording all enforce policy grants. Every write, draft management, approve, and revert operation enforces **`write ⊆ read`** (callers must hold `read` grants on `$id` plus every written or changed field — and on all non-null predecessor fields for `delete` — in addition to CRUD write grants), and `$historyActorId` / `$historyNotes` on `'history'` grants gate change-set and thread metadata. *Upgrading from `0.2`:* ensure every write-capable role includes `$id` and all written fields in `read_fields` (plus all readable fields needed for `delete`) before running `arrusted compile && arrusted migrate`.

By default a record starts on its supplied effective date. For a reference
with no meaningful start date, declare `temporal: "timeless"` on the model.
Its first version always starts on 1900-01-01. A site entered today as North
can appear on a 2020 report. Rename it Central effective in 2027 and the
2020 report still shows North. Edits and deletions use normal effective
dates from 1900 onward. Publication history records when the change was made.

Use this only when the initial values should apply back to 1900. A link
supplied at creation must resolve on that day. If its target starts later,
add the link in a dated edit or use an ordinary dated model. A model's
time setting cannot change in place.

### 2. Compile and migrate

Choose your sign-in path before the first migration, and give each app its own database. App-managed identity requires that database to be empty. With either path, migration refuses to change the installed `app_id` or `customer_id`. Several frontends can share one database only when they share the same schema and IDs. With Better Auth, each frontend then needs its own `AUTH_SCHEMA` and restricted login.

- **Existing login.** Follow [the existing-app recipe](#use-your-existing-sign-in-to-submit-and-review-a-draft). It covers the migration and how to submit and review a draft from your own routes.
- **Starter with Better Auth.** Set `MIGRATION_DATABASE_URL` to the database-owner login and `APP_DATABASE_URL` to the restricted runtime login. Run the commands below, then [wire Next.js, CSS, and routes](#3-wire-nextjs-config-css-and-routes).

Hosted PostgreSQL URLs (including Neon's default `?sslmode=require&channel_binding=require`) are automatically upgraded to `sslmode=verify-full` by both `arrusted migrate` and `runtimeFromDatabaseUrl()`. Runtime login passwords provisioned by `migrate` must be at least 32 characters.

```bash
# Compile schema/app.cue into .generated/release/ (auto-detects schema/catalog.json if present, or pass --catalog)
bunx arrusted compile

# Install or upgrade Arrusted with Better Auth
bunx arrusted migrate
```

#### Sign in as the first approver

These steps apply to an app made with `arrusted create`, after its first migration. Use the app ID from `BRIEF.md` for `<app-id>`.

Before granting access, verify who controls any existing account, including a former member's. Local sign-up does not verify email ownership. For a current member, skip `people add` and use `set-role` below. Re-adding a former member keeps the existing password.

For a new account, run

```bash
bun run people add <owner-email> --org <app-id> --role approver
bun run dev
```

1. Open the temporary password file at the path printed by `people add`.
2. Go to `http://localhost:3000/auth/sign-in` and sign in with that email and the temporary password. The account already exists, so skip **Create an account**.
3. To choose your own password, run `bun run people reset-link <owner-email> --org <app-id>` and open the link in the file at the path it prints.

For a current member, change access with `set-role`. It replaces their whole role list and keeps their password.

```bash
bun run people set-role <email> --org <app-id> --role approver
```

`people add --role` stops with an error for an existing member. If an existing member has lost their password, use `people reset-link`.

#### Use your existing sign-in to submit and review a draft

Keep your existing login and tables. For app-managed identity, reserve an empty PostgreSQL database for this one Arrusted app. Set `MIGRATION_DATABASE_URL` to its owner login and `APP_DATABASE_URL` to a separate restricted login named `acme_runtime` for this example. Give the app process only the restricted Arrusted URL. Leave `AUTH_DATABASE_URL` and `AUTH_SCHEMA` unset. Have `pg_dump` on your migration runner's PATH for local restore points.

For a hosted database, set `sslmode=verify-full` explicitly on `APP_DATABASE_URL`. The generated runtime below passes that URL to the PostgreSQL driver unchanged. Migration normalizes its own connection settings only.

Use the Company model and `acme` app and customer IDs from the schema above. Add this block inside its `manifest`. Both roles need permission to apply what the draft changes. Your app separately decides who may approve.

```cue
authorization: {
  roles: [{id: "editor", label: "Editor"}, {id: "reviewer", label: "Reviewer"}]
  grants: [
    for roleId in ["editor", "reviewer"] {
      role: roleId
      model: "company"
      operations: ["read", "create"]
      read_fields: ["$id", "name"]
      write_fields: ["name"]
      record: {kind: "all"}
    },
  ]
}
```

```sh
bunx arrusted compile
ARRUSTED_IDENTITY=app APP_KERNEL_ROLE=editor bunx arrusted migrate
```

Choose app-managed identity on the first migration. Keep the same mode and restricted login on every apply and rehearsal. For programmatic setup, pass `identity: "app"` to `migrate` or `rehearse` and supply `runtimeRole` when calling `migrate` directly. You can derive the roles with `runtimeRoles(ownerUrl, appUrl, undefined, "app")`.

**Project memberships from your app.** Sign-in establishes identity. Explicit memberships grant Arrusted access. In your administration job, use a connected PostgreSQL schema-admin client to call this function for two different existing users, one with each role. Reserve distinct IDs for people, agents and connectors. Keep inactive IDs reserved.

```ts
import type { Client } from "pg";

export async function syncMembership(admin: Client, change: {
  actorId: string; role: "editor" | "reviewer"; active: boolean; generation: number;
}) {
  const { rows: [row] } = await admin.query(
    "select public.kernel_bind_actor_membership($1::jsonb) as result",
    [JSON.stringify({
      principal_name: "acme_runtime", app_id: "acme", customer_id: "acme",
      actor_id: change.actorId, role: change.role, actor_kind: "human",
      active: change.active, fence_generation: change.generation,
    })],
  );
  if (!row.result.ok) throw new Error(row.result.error.message);
}
```

Store an increasing generation for each actor and role in your membership source. Reuse the generation for an exact retry and check the returned result even when the SQL query succeeds. To offboard a user, project `active: false` with a newer generation for each assigned role. The binding rejects stale activation. With this policy, access is denied on the next data operation even if the user's login remains valid.

**Use the verified actor for each operation.** Place this TypeScript in a server-side file at the app root. Supply a callback that checks your current app session, tenant access and review permission. Use your app's usual protections for session-authenticated requests and mutations.

```ts
import { createGeneratedAppRuntime } from "arrusted/server";
import { createOperations } from "./.generated/release/data-operations";

const databaseUrl = process.env.APP_DATABASE_URL;
if (!databaseUrl) throw new Error("APP_DATABASE_URL is required");
const runtime = createGeneratedAppRuntime({
  databaseUrl, appId: "acme", customerId: "acme", releaseDirectory: ".generated/release",
});

type VerifySession = () => Promise<{
  actorId: string; customerId: string; canReview: boolean;
} | null>;

export async function operationsFor(verifySession: VerifySession) {
  const session = await verifySession();
  if (!session || session.customerId !== runtime.customerId) throw new Error("Access denied");
  const operations = createOperations(runtime.dataContext({
    actorId: session.actorId,
    sourceKind: "user",
    authorize: async (capability) => {
      const current = await verifySession();
      if (!current || current.actorId !== session.actorId ||
          current.customerId !== runtime.customerId ||
          (capability === "drafts.approve" && !current.canReview)) throw new Error("Access denied");
    },
  }));
  return { operations, actorId: session.actorId };
}

export async function submitCompany(verifySession: VerifySession, draft: {
  name: string; recordId: string; effectiveStart: string; requestKey: string;
}) {
  const { operations, actorId } = await operationsFor(verifySession);
  return operations.apply({
    writes: [operations.company.writes.create({ name: draft.name }, { id: draft.recordId })],
    mode: "draft", effectiveStart: draft.effectiveStart,
    idempotencyKey: JSON.stringify([actorId, draft.requestKey]),
  });
}
```

Submit as the signed-in editor. Allocate a UUID for the record and a unique request key before submitting, and preserve both with the input and effective date across retries. Return the receipt's `id` so a second signed-in user can open that proposal. Use `operationsFor` with the reviewer's session and call `operations.drafts.diff(id, { includeProposedFields: true })`.

Show proposed values and effective dates. A diff can also include changes published by someone else since submission. For supported fields, `proposed: true` identifies the draft's own edits. Keep unmarked changes visible too. Some changes, including `relation_list` and custom fields, never receive a marker. After confirmation, obtain operations using the reviewer's current session and call `operations.drafts.approve(id)` with the same proposal ID.

Keep your existing routes, UI and people management. For a server outside Next.js, use the generated `data-operations.ts` as above. To generate the server bridge without a Next.js dependency, call `compileSchema` from `arrusted` with `nextApp: false` and `runtimeModuleSpecifier: "arrusted"`.

The generic `/api/apply` route accepts mainline writes only. The starter's sign-in and `arrusted auth people` commands use Better Auth.

**Recovery in app mode.** Migration still creates restore points. Automatic `migrate:undo` is unavailable. Stop and drain writers, preserve a recoverable copy of the current database, restore into an isolated target with matching code, and synchronize current memberships, including revocations. Verify access and data before switching traffic. Later writes require separate recovery.

#### Mount Review in an existing React app

Pass the active schema and the current viewer's review permission from your app. Supply record and relation names from reads authorized for that viewer. For a relation, resolve the target model using the source model and field. Use a neutral label when a name is unavailable.

```tsx
import { createFetchKernelClient, type Schema } from "arrusted/client";
import {
  DraftReviewSurface,
  ToastProvider,
  useDraftReview,
  type RelationLabelLookup,
} from "arrusted/ui";

const client = createFetchKernelClient("/review");

type ReviewProps = {
  schema: Schema;
  primaryModel: string;
  canReview: boolean;
  recordName: (modelId: string, recordId: string) => string | undefined;
  relationName: RelationLabelLookup;
};

export function ExistingAppReview(props: ReviewProps) {
  return (
    <ToastProvider>
      <Review {...props} />
    </ToastProvider>
  );
}

function Review({ schema, primaryModel, canReview, recordName, relationName }: ReviewProps) {
  const controller = useDraftReview({
    client,
    scope: { appId: schema.app_id, customerId: schema.customer_id },
    schema,
    primaryModel,
    defaultChangeTypeId: "",
    cardPerDraft: true,
    compactActions: true,
  });

  return (
    <DraftReviewSurface
      controller={controller}
      readOnly={!canReview}
      renderPrimaryCell={(row) => recordName(row.model_id, row.record_id) ?? "Record"}
      relationLabel={(fieldId, key, modelId) => relationName(fieldId, key, modelId) ?? "Related record"}
    />
  );
}
```

With Tailwind CSS v4, import `arrusted/ui/styles.css` before `tailwindcss` in your global stylesheet. Without Tailwind, import `arrusted/ui/styles.css` directly. For the optional Preflight reset, import `arrusted/ui/base.css` first.

Implement these same-origin routes using `operationsFor` with the current verified session. Return the generated read results directly as JSON and return `{ ok: true }` after a successful decision. Return a non-success HTTP status with a safe `code` and `message` when a request fails.

| Method and path | Generated operation |
| --- | --- |
| `GET /review/api/drafts` | `operations.drafts.list()` |
| `POST /review/api/diff` | `operations.drafts.diff(id, { includeProposedFields: true, includeRecordEffect: true, includeAgentInvolvement: true })` |
| `POST /review/api/activity` | `operations.drafts.recentActivity({ statuses: ["mainline"], limit: 25, sourceKinds })` |
| `POST /review/api/draft/approve` | `operations.drafts.approve(id)` |
| `POST /review/api/draft/discard` | `operations.drafts.discard(id, { reason })` |
| `POST /review/api/revert` | `operations.drafts.revert(id, { idempotencyKey })` |

For each record, use `record_effect` when present to label a creation or update.
A backdated update can have no previous value. Leave the label out when the
database omits it, including when the reviewer lacks full model history access.
Delete and Restore use their own flags.

For activity, validate the request’s `source_kinds` as an array of non-empty strings and pass it as `sourceKinds`. The default includes starter writes (`human`), sessions, integrations and reversals. Set `publishedSourceKinds` for a narrower feed. Enforce access on the server independently of this display filter.

Validate `change_set_id` as a positive safe integer for `id` and validate any optional discard `reason` as text. Derive the revert key on the server from the verified actor and proposal ID, and reuse it for retries. Scope every operation to the app and customer selected by the server. Apply your usual request protections.

The `readOnly` prop hides controls. In the runtime's `authorize` callback, check the viewer's access to draft reads (`drafts.list`, `drafts.diff`) and Published history (`drafts.recentActivity`). Extend the walkthrough's approval check to authorize `drafts.approve`, `drafts.discard`, and `drafts.revert` individually.

This completes the existing-app recipe. The next step applies to the starter path.

### 3. Wire Next.js Config, CSS, and Routes

Wrap `next.config.ts` with `nextAppConfig` from `arrusted/next` so `.generated/release/**/*` and `assets/mcp-app.html` are included in serverless builds:

```ts
import { nextAppConfig } from "arrusted/next";

export default nextAppConfig({});
```

Import `arrusted/ui/styles.css` in your global stylesheet:

- **Tailwind CSS v4 apps** (import **before** `@import "tailwindcss";` so your `@theme` tokens and utilities win cleanly):

```css
@import "arrusted/ui/styles.css";
@import "tailwindcss";
```

- **Non-Tailwind apps** (opt in to Preflight via `arrusted/ui/base.css` first):

```css
@import "arrusted/ui/base.css";
@import "arrusted/ui/styles.css";
```

The starter provides auth, Canvas, and MCP routes. Custom apps can also
mount the optional CRUD handlers below.

| Route | Handler |
| --- | --- |
| `app/api/auth/[...all]/route.ts` | For sign-in only, use `toNextJsHandler(appAuth.auth)` from `arrusted/auth/server`. For connected agents, follow the starter’s OAuth handler below. |
| `app/api/schema/active/route.ts` | `routes.schemaActiveGET` from `createAppRoutes` (`arrusted/routes`) |
| `app/api/records/route.ts` | `routes.recordsGET` |
| `app/api/apply/route.ts` | `routes.applyPOST` |
| `app/api/canvas/read/route.ts` & `events/[sessionId]/route.ts` | `createCanvasHost` (`arrusted/canvas/server`) |
| `app/starter/api/mcp/route.ts` | The starter mounts `canvas.routes.mcp` under its app ID. |

For a policy-enabled app, `createAppRoutes` reads the signed-in person’s
current roles for the schema and records on each request. Set `role` to
limit a page to that role’s columns within the person’s existing access.
The grid needs one set of columns for all rows. It uses fields
readable on every row. If all read grants have conditions, it uses the
fields shared across those conditions. The database still checks each row. Use the generated data client for more specific projections.

**Custom grid completeness.** `recordsGET` requires a real calendar date in `as_of`. It returns an array
and sets `X-Arrusted-Truncated: true` when more rows match than fit the
limit (5,000 by default). Request `include_truncation=true` for
`{ records, truncated }` instead. The `useRecordReads` hook from `arrusted/ui`
requests this automatically. Show a notice when `reads.truncated` is true.
Compute full totals only when `!reads.loading && !reads.error && reads.truncated === false`.
The hook hides the previous rows when the client, model or date changes.
An array-only handler leaves `truncated` at `null` because completeness is unknown.

#### Better Auth with connected agents

For sign-in only, create `appAuth` with `createAppAuth` from
`arrusted/auth/server`. To add connected agents, use
`createSingleOrganizationAuth` from `arrusted/auth/agent`. It provides
sign-in, OAuth consent, and `identity.grant(token, kind)` for verifying
connections. The starter uses the OAuth-aware `agentAuthClient` and
`AgentGrantPage` from `arrusted/auth/ui`.

Pass OAuth requests to `identity.auth.handler` and limit Canvas frame CORS
to the configured auth endpoints. Expose authorization server metadata
and the protected-resource metadata for your app’s MCP URL.
[Starter auth handler](https://github.com/withAutograph/arrusted-development/blob/main/app/app/api/auth/%5B...all%5D/route.ts) ·
[Authorization server metadata](https://github.com/withAutograph/arrusted-development/blob/main/app/app/.well-known/oauth-authorization-server/api/auth/route.ts) ·
[Protected-resource metadata](https://github.com/withAutograph/arrusted-development/blob/main/app/app/.well-known/oauth-protected-resource/starter/api/mcp/route.ts)

The MCP binding verifies the bearer token with
`identity.grant(token, "work_session")` before opening a
`createCanvasAgentSession` from `arrusted/canvas/server`. Pass the verified
connection ID, actor, organization, and enabled capabilities. In `recheck`,
verify the grant again, require current consent for the requested action,
and return the person’s current roles.

By default a connected agent reads and stages private changes. The person
Saves them as a draft and an approver decides it in Review. Submission,
whole-session submission, revision, approval, and direct publication of the
agent’s own staged work are separate opt-in permissions. The agent may use a
granted action only when the person asks for it. Arrusted checks current
permissions but does not see the conversation or ask for confirmation each
time. See the [scope list](https://github.com/withAutograph/arrusted-development/blob/main/app/README.md#connect-an-agent).
[Starter Canvas binding](https://github.com/withAutograph/arrusted-development/blob/main/app/app/data/canvas.ts)

To expose your app's own domain saves as typed MCP tools alongside custom pages,
mount a separate route beneath the Canvas MCP resource path (for example
`app/<appId>/api/mcp/domain/route.ts`) using `McpServer` and `createMcpHandler`
from `@modelcontextprotocol/server`, verify the bearer token with
`identity.grant(token, "work_session")`, require `grant.canSubmitDraft === true`,
recheck the grant inside `authorize` on every data operation, and run the save
with `mode: "draft"` through
`createPostgresDataContext({ pool, appId, customerId, actorId, sourceKind: "agent", sourceRef: runId, verifyRelease, authorize })`
with `agentRuns.record` / `agentRuns.updateStatus`. Use the packaged Canvas MCP
route (`/<appId>/api/mcp`) for general table exploration, staging, draft
review, and CSV imports. See the [worked example](https://github.com/withAutograph/arrusted-development/blob/main/docs/guides/drafts-and-agent-runs.md#expose-an-app-save-as-a-domain-mcp-tool).

## Subpath Exports

| Subpath | Purpose |
| --- | --- |
| `arrusted` | Core runtime, compiler, migration, and restore-point APIs |
| `arrusted/server` | Server runtime (`createGeneratedAppRuntime`, `createPostgresDataContext`, `KernelFailure`, `verifyCheckedRelease`, `setupGeneratedAppLocal`, `installGeneratedAppRuntime`) |
| `arrusted/calendar` | Browser and server helper for the workspace calendar day |
| `arrusted/data` | Typed data client, including `createDataClient`, `CorrectDraftInput`, `DraftCorrection`, `DraftCorrectionResolution`, and `getDraftCorrectionConflicts` |
| `arrusted/routes` | Next.js CRUD & `/api/apply` route handlers (`createAppRoutes`, `gridSchema`) |
| `arrusted/next` | Next.js integration helpers (`nextAppConfig`) |
| `arrusted/client` | Client-side runtime helpers (`"use client"`) |
| `arrusted/pool` | `ResilientPool`, `bindPoolToSearchPath` |
| `arrusted/errors` | Structured kernel error helpers |
| `arrusted/actor-binding` | Actor binding helpers |
| `arrusted/artifact-helpers` | Generated artifact helpers |
| `arrusted/cli` | Programmatic CLI entrypoint |
| `arrusted/auth` | Server auth helpers (`createAppAuth`, `addPerson`, `setPersonRoles`, `removePerson`, `resetPersonPassword`, `createPasswordResetLink`) |
| `arrusted/auth/server` | Server auth helpers |
| `arrusted/auth/client` | Better Auth React client (`"use client"`) |
| `arrusted/auth/cli` | Programmatic auth CLI entrypoint |
| `arrusted/auth/agent` | Single-org OAuth, agent grants, and Canvas frame CORS helpers (`createSingleOrganizationAuth`, `withCanvasFrameCors`, `agentResourceMetadata`) |
| `arrusted/auth/ui` | OAuth consent, device authorization pages, and OAuth-aware React auth client (`AgentGrantPage`, `CanvasDevicePage`, `agentAuthClient`, `createAgentAuthClient`, `"use client"`) |
| `arrusted/ui` | Design-system components (`JumpPalette`, forms, dialogs, tabs), compositions (`DataTable`, `OperationalDataTable`, `KanbanBoard`, `RecordDetailPanel`, `RecordListDetailLayout`, `SchemaForm`, `ActivityFeed`, `StepRail`, `Charts`, `RelationNavigator`, `TableControls`, `TableViewManager`, `PageSections`, `ContentBlocks`, workspaces), `EditableRowVersionGrid`, `useRecordDetailEditor`, `DraftReviewSurface` / `useDraftReview`, `OrgChart` / `RelationGraph`, `ResetPasswordForm`, `Icons` (`"use client"`) |
| `arrusted/ui/documents` | TipTap/ProseMirror document compositions (`DocumentView`, `DocumentGenerator`, `MarkdownDocument`, `RichTextEditor`) and `registerDocumentCompositions(compositionRegistry)` (`"use client"`) |
| `arrusted/ui/grid-basic` | AG Grid Community bootstrap (`bootstrapBasicGrid`, MIT) |
| `arrusted/ui/grid-advanced` | AG Grid Enterprise bootstrap + `GroupedGrid` (`bootstrapAdvancedGrid`, optional commercial peer) |
| `arrusted/ui/styles.css` | Layered precompiled theme tokens + auth UI + editable-grid + org-chart styles |
| `arrusted/ui/base.css` | Opt-in Preflight base reset for non-Tailwind consumers |
| `arrusted/ui/themes/instrument.css` | Opt-in "Instrument" warm porcelain + mineral petrol theme preset |
| `arrusted/canvas` | Interactive Canvas workspace (`Canvas`, `CopySessionButton`, `formatAgentSessionPrompt`, `createMemoryCanvasClient`, `parseLayout`, `"use client"`) |
| `arrusted/canvas/client` | Canvas HTTP/SSE client (`createCanvasClient`, `createCanvasHttpClient`, `"use client"`) |
| `arrusted/canvas/server` | Canvas host and app-managed identity helpers (`createCanvasHost`, `createCanvasAgentSession`, `createCanvasPerson`, `runtimeFromDatabaseUrl`) |
| `arrusted/canvas/protocol` | Canvas wire protocol types and path helpers |
| `arrusted/canvas/charts-advanced` | Optional AG Charts Enterprise bootstrap (`bootstrapAdvancedCharts`) for `heatmap`, `range_marker`, and `waterfall` charts |
| `arrusted/canvas/mcp-app` | Packaged MIT community Canvas MCP App HTML bundle (`readCanvasMcpAppHtml`) and resource constants (supports both Canvas sessions and `open_importer`) |
| `arrusted/currency` | Exchange-rate conversion helpers (`convertCurrency`, `resolveCurrencyRate`) |
| `arrusted/currency/server` | Exchange-rate storage (`createCurrencyRateStore`) |
| `arrusted/import` | Universal CSV parsing, `ImportMapping`, `suggestImportMapping`, `applyImportMapping`, and opt-in CUE schema templates (`IMPORT_MAPPING_CUE_MODEL`, `CONNECTIONS_CUE_MODEL`, `SYNC_LOG_CUE_MODEL`, `INTEGRATION_MODELS_CUE_TEMPLATE`) |
| `arrusted/import/server` | Server-side `previewMappedImport`, `importRecords`, `prepareRecordImport`, `applyRecordImport`, and `WorkSessionToolInputError` |
| `arrusted/import/ui` | Controlled `<DataImporter />` React component (`"use client"`) supporting ad-hoc CSV uploads, preloaded MCP App / drift sources, and opt-in saved mappings |

### Lists with an inspector

Use `DataTable` from `arrusted/ui`. A server page can supply rendered cells
by row and column ID while the original values still drive sorting and totals.

```tsx
import { DataTable } from "arrusted/ui";

<DataTable
  rows={[{ id: "north", site: "North", quantity: 17 }]}
  columns={[{ id: "site", label: "Site" }, { id: "quantity", label: "Units", format: "number" }]}
  ariaLabel="Inventory"
  footer={[{ id: "total", cells: { site: "Total", quantity: { aggregate: "sum" } } }]}
  cells={{ north: { site: <a href="/sites/north">North</a> } }}
/>
```

Omit a cell override to render the row value. Both
`cells` and `renderCell` use the configured `nullLabel` for `null`, `undefined`
and `""`. Use `<></>` for a deliberate blank. Zero and links render as supplied.

In a client component, use `onRowSelect` to open an inspector. Rows default
to their `id` unless you supply `getRowId`. Links and buttons keep their own
actions. Use `rowClassName` for row styles like opacity. To override cell
backgrounds, target the cells in your own CSS (for example,
`.subtotal > :is(th, td) { background: #fef3c7 }`).
Use `headerSrOnly` to visually hide a
column label, and `isGroupRow` to exclude your subtotal rows from the footer.
Sorting still applies to the whole list. For fixed group order, sort in the
app and add subtotals afterward.

Pair `Tabs` and `TabPanel` with the same `idPrefix` and pass the selected tab
ID to `activeTabId`. Use `ExplainedValue` for an inline value with supporting
detail. Give it a descriptive `label` and pass a node or an async loader as
`content`. The loader runs once per opening. When reusing an inspector
across records, key the explanation by record ID to reset it. For a controlled `Popover`, supply `onOpenChange` to handle dismissal.
Set `aria-haspopup` and `aria-expanded` on the trigger so an enclosing sheet
can leave Escape to the popup. Use inline links inside a focus-trapping
modal, where tabbing into a body portal is restricted.
Use `MarkdownDocument` from `arrusted/ui/documents` with `frame="flat"`
inside a card. In an `AppWorkspace`, use `navigationStart` and `navigationEnd`
for app-wide controls. To use a router, forward all `renderLink` props to the
router's link in a client component.

### UI value callbacks

Use `onValueChange` with `TextField`, `TextArea`, `Select`, `DateField`,
`SegmentedControl`, and `PageTabs`. It receives the control's typed value.
`DateField`, `SegmentedControl`, and `PageTabs` also accept the deprecated
`onChange` value callback. If both are supplied, only `onValueChange` runs.

`TextField`, `TextArea`, and `Select` accept native React `onChange` handlers,
including handlers passed through a props spread. When both callbacks are
supplied, the field sends the React event to `onChange` and the value to
`onValueChange`.

### Host-managed grid toolbars

Pass `trackActiveEdit: true` on `hostStaging` when a preview grid has its own
Save and Discard toolbar. The controller's `activeEdit` reports the cell's
record and field IDs, raw text, validity and validation message for text and
number inputs. The grid uses the field's existing validator. Finish other
editor types inside the grid before saving.

Enable Discard when an editor is open or there are staged changes. Call
`controller.cancelActiveEdit()` before clearing the host's staged changes.
If `onStage` can still be running, invalidate those requests before clearing
so that a late completion cannot repopulate the host's staging store.
Disable Save when `controller.activeEdit?.valid === false`. From the Save
handler, await `controller.commitActiveEdit()` and submit only if it returns
`true`. Read from the host's current staging store after that call. A React
render's closed-over `pending` array may still contain an earlier value.
When `onStage` performs asynchronous work, return its promise and reject it
if staging fails.

Pass `highlightEditableCells` on `EditableRowVersionGrid` for an outline on
editable cells. It follows the current mode, column editability and row
locks. Pass `singleClickEdit` to open editors with one click.

### Native form values

Give related checkboxes the same `name` and distinct string `value` props.
Read the checked, enabled values with `formData.getAll(name)`. Without a
value, a checked box submits `"on"`. Handle groups in your form action.
The generated `parseForm` expects one control per field.

A named `RelationSearchSelect` submits the selected key as JSON, for example
`{"type":"record_id","value":"<uuid>"}`. Editing or clearing the label
removes the selection. Disabled or unselected controls submit nothing.
For edits, show the current relation alongside the picker and start the
picker at `null`. It does not fetch an initial label from a key. Omitting
the field preserves the stored relation. To remove an optional relation
on update, submit only `clear:<field>` with value `"true"` for that field.

The app owns the selected values. In the form's `onReset`, restore the
checkbox state, clear the picker's value and change its React `key` to
reset the search text.

## Opt-In Capabilities

Starter `app/` ships lean and domain-only. Opt into additional capabilities only when an app needs them:

| Capability | How to enable |
| --- | --- |
| **Ad-hoc CSV Import (Web + MCP App)** | Built in via `arrusted/import*` (`<DataImporter />` in `/tables/[model]` and `open_importer` in `arrusted/canvas/mcp-app`). |
| **Saved Recurring CSV Mappings** | Add `IMPORT_MAPPING_CUE_MODEL` to `schema/app.cue`, run `arrusted compile && arrusted migrate`, and pass `savedMappings` + `onSaveMapping` to `<DataImporter />`. |
| **External Syncs & Webhooks** | Add `INTEGRATION_MODELS_CUE_TEMPLATE` (`import_mapping`, `connection`, `sync_log`) to `schema/app.cue`, follow the retry example in the generated app’s `.agents/skills/add-integration/references/retry.md` for jobs or use `importRecords()` for one-off sends, and load the original source into `<DataImporter />` for authorized mapping review (see the `add-integration` skill). |
| **Enterprise Grid & Advanced Charts** | Install `ag-grid-enterprise` / `ag-charts-enterprise` and call `bootstrapAdvancedGrid()` (`arrusted/ui/grid-advanced`) or `bootstrapAdvancedCharts()` (`arrusted/canvas/charts-advanced`). |
| **Neon Branch-Snapshot Undo (No Local `libpq`)** | Set `NEON_API_KEY`, `NEON_PROJECT_ID`, and `NEON_BRANCH_ID`. `arrusted migrate` creates read-only Neon snapshot branches. `arrusted migrate:undo` defaults to `NEON_UNDO_MODE=pg_dump` (uses local `libpq` so live Better Auth tables—users, password resets, sessions, OAuth grants—and sibling databases are preserved, failing loudly if local `libpq` is missing). To undo without local `libpq`, explicitly opt in with `NEON_UNDO_MODE=branch_restore`, which calls Neon's `POST /branches/{id}/restore` API with `preserve_under_name` (rolling back all databases, roles, and Better Auth tables on the branch while preserving pre-undo state in a `pre-undo-*` branch; refuses branches with multiple databases unless `--force` is passed). |

## CLI

```bash
arrusted create [dir] [--name <name>] [--brief <text>] [--agent <claude|codex|cursor>] [--github <owner/repo>] [--deploy <yes|no>] [--no-git]
arrusted compile [--schema <path>] [--out <dir>] [--catalog <file>]
arrusted migrate [apply] [--release <dir>] [--allow-retire]
arrusted migrate:undo --accept-data-loss [--force]
arrusted migrate:rehearse [--release <dir>] [--allow-retire]
arrusted auth people add <email> [--name <name>] [--role <role>]... [--org <orgId>] [--schema <auth_schema>]
arrusted auth people set-role <email> --role <role> [--role <role>]... --org <orgId> [--schema <auth_schema>]
arrusted auth people reset-password <email> [--org <orgId>] [--schema <auth_schema>]
arrusted auth people reset-link <email> [--org <orgId>] [--schema <auth_schema>] [--origin <url>] [--reset-path <path>] [--expires <seconds>]
arrusted auth people remove <email> [--org <orgId>] [--schema <auth_schema>]
```

`arrusted compile` warns on stderr when the manifest has no authorization policy. Tenant isolation still applies. Add an `authorization` block to enforce model, field, and record permissions within each tenant.
If everyone in a tenant intentionally shares access, set
`acknowledge_no_authorization: true` inside `manifest` in `schema/app.cue`.
This silences only the missing-policy warning. It never changes access or
disables a declared policy.

For a declared policy, it also warns about fields required for an ordinary write
that no read grant covers on that model. Read grants can come from different
roles and record predicates. Actual access still depends on the trusted actor
and the record.

`arrusted migrate:undo` (also `arrusted migrate undo`) restores the
pre-migration snapshot. With the default restore this can discard later writes
to app records in `public`. With Neon branch restore it can discard later
writes across the whole branch, including Better Auth changes. Prefer a forward
migration when you need to keep those writes.

Before confirming, pause and drain writers, verify that the current database
has a recoverable copy, and have the code that matches the restored release
ready. Check reads with that code before resuming writes. The flag confirms
your choice. These preparations and read checks are operator steps. Use
`acceptDataLoss: true` with the exported `undo` API. Where required,
`--force` (API `force: true`) is a separate override for shared targets.

## Upgrading from `0.1.0-alpha.4` (`@arrusted/{core,auth,ui}`)

`0.2` consolidates `@arrusted/core`, `@arrusted/auth`, and `@arrusted/ui` into `arrusted`:

- `@arrusted/core/*` → `arrusted/*`
- `@arrusted/auth/*` → `arrusted/auth/*` (`createAppAuth` lives on `arrusted/auth`; OAuth / auto-join `createSingleOrganizationAuth` lives on `arrusted/auth/agent`)
- `@arrusted/ui/*` → `arrusted/ui/*`
- `arrusted-auth ...` → `arrusted auth ...`
- `external_key` and `records:import --key` have been removed — match existing records on any editable `is_unique: true` field or pass `new_record_id`.
- Theme overrides that previously targeted `--font-sans`, `--font-mono`, `--tracking-tight`, or `--radius-xs` should target `--font-ui`, `--font-ui-mono`, `--tracking-ui-tight`, and `--radius-ui-xs` so they do not collide with Tailwind v4 defaults.
- Re-run `arrusted compile && arrusted migrate` after upgrading so `.generated/release` and installed SQL functions match `0.2`.

## Environment Variables

| Variable | Required for | Purpose |
| --- | --- | --- |
| `MIGRATION_DATABASE_URL` | `migrate`, `migrate:undo`, `migrate:rehearse` | PostgreSQL login that owns the database or, for a non-superuser, inherits the owner role's privileges. Used to install or upgrade kernel and auth tables. |
| `APP_DATABASE_URL` | Runtime + `migrate` | Least-privilege runtime PostgreSQL connection used by the web app (password ≥ 32 chars). |
| `ARRUSTED_IDENTITY` | Migration and rehearsal | `better-auth` by default. Set `app` for app-managed human memberships. |
| `AUTH_DATABASE_URL` | Optional split auth role / `arrusted auth` | Optional separate PostgreSQL connection for Better Auth tables (falls back to `APP_DATABASE_URL`). |
| `AUTH_SCHEMA` | Multi-app deployments | Dedicated Better Auth schema for this app (`public` default, or `auth_<app>` such as `auth_crm`). |
| `APP_KERNEL_ROLE` | Policy-enabled schemas | CUE role for rehearsal and the fallback for declared agents and connectors. The Better Auth integration also assigns it to human members. Auto-inferred on first Better Auth install when `authorization.roles` declares a single role; existing Better Auth databases preserve their installed member-trigger default (app-managed installs must keep setting `APP_KERNEL_ROLE`); otherwise defaults to `member`. |
| `BETTER_AUTH_SECRET` | Runtime auth | Random secret (≥ 32 characters) used to sign Better Auth sessions and tokens. |
| `BETTER_AUTH_URL` | Behind a reverse proxy / `reset-link` | Canonical public app origin (e.g. `https://crm.example.com`). |
| `CANVAS_FRAME_ORIGINS` | Embedded MCP Canvas | Optional comma-separated additional trusted origins allowed to frame the Canvas MCP App. |
| `PRODUCTION_APP_DATABASE_URL` | `migrate:rehearse` only | Production database URL used as a safety guard so rehearsal never runs against production. |

With the default Better Auth connection (`APP_DATABASE_URL`), a database
owner with `CREATEROLE` and no row-policy bypass can install a new app,
provision and change explicit data roles, and repeat an unchanged migration.
With a separate `AUTH_DATABASE_URL` login, explicit role assignment through
that login fails when the membership trigger was installed by an owner
subject to forced row policies.

A changed migration must first create a complete restore point. The default
local `pg_dump` path needs a migration login permitted to dump tables with
forced row policies and refuses the migration if it cannot do so.

## Runtime Login Rotation & Rebind Recovery

- **Rotating the runtime password (same role name):** `arrusted migrate` never resets an existing runtime role's password on rerun. Rotate the password interactively in `psql` with `\password "<runtime_role>"` (or `ALTER ROLE "<runtime_role>" WITH PASSWORD '...';`, which immediately replaces the password for new connections — coordinate a brief maintenance window or swap to a new role via the rebind steps below). Update `APP_DATABASE_URL` in your hosting environment — update `AUTH_DATABASE_URL` **only** when it uses that same rotated login (if `AUTH_DATABASE_URL` uses a separate auth role, leave it unchanged) — then redeploy and verify reads/writes.
- **Changing the runtime or auth role name (fail-closed `AUTH_SCHEMA` guard):** `arrusted migrate` refuses to rebind an existing `AUTH_SCHEMA` while `<authSchema>.member` still carries an `arrusted_member_sync` trigger bound to the old runtime login, and refuses in both runtime-only and split-auth setups while another login still holds auth-schema or Better Auth table grants (verify any other grants on a retired login yourself). To intentionally rebind an app to a new login during a maintenance window using the owner connection (`MIGRATION_DATABASE_URL`):
  1. Drop the membership trigger on `<authSchema>.member` using its installed name. Before the 0.3 migration, run `DROP TRIGGER IF EXISTS autograph_member_kernel ON "<authSchema>"."member";`. After migration, run `DROP TRIGGER IF EXISTS arrusted_member_sync ON "<authSchema>"."member";`.
  2. Revoke the old login's privileges on `<authSchema>` and its Better Auth tables (`REVOKE ALL ON ALL TABLES IN SCHEMA "<authSchema>" FROM "<old_role>";` and `REVOKE ALL ON SCHEMA "<authSchema>" FROM "<old_role>";`, plus any `ALTER DEFAULT PRIVILEGES` grants if applicable).
  3. Update only the connection URL(s) for the role(s) you are changing: if `AUTH_DATABASE_URL` is set to a separate auth login and only the runtime role changed, update `APP_DATABASE_URL` and leave `AUTH_DATABASE_URL` unchanged (if `AUTH_DATABASE_URL` is unset, it falls back to `APP_DATABASE_URL` and moves to the new login as well); if only the auth role changed, update `AUTH_DATABASE_URL` and leave `APP_DATABASE_URL` unchanged; update both to one login only when intentionally switching to a shared login. Then run `arrusted migrate` (which provisions the new login if absent, grants runtime/auth privileges, and recreates the `arrusted_member_sync` trigger for the new login).
  4. Redeploy the app with the updated URLs, and drop the retired login only once traffic has drained and neither `APP_DATABASE_URL` nor `AUTH_DATABASE_URL` still uses it.

## Create a parent and its dependent records together

Build the parent first, pass it to each dependent record, and send them in one `apply` call. The batch commits or fails as a whole. This uses the Company and Invoice models above.

```ts
const company = operations.company.writes.create({ name: "Acme" }, { id: companyId });
const receipt = await operations.apply({
  writes: [
    company,
    operations.invoice.writes.create(
      { number: "INV-1", company, status: "draft", amount: "1250.00", currency: "USD" },
      { id: invoiceId },
    ),
  ],
  mode: "draft",
  effectiveStart: "2026-01-15",
  idempotencyKey,
});
```

`mode: "draft"` sends the whole batch to Review as one proposal. Omit it to publish directly where the actor may do so. Drafts need the parent before its dependents. Choose the UUIDs and key before the first attempt and reuse them, with the same input, on every retry. Because `writes.create()` allocates a random `recordId` eagerly so dependent writes can reference it, pass an explicit `options.id` or reuse the returned `DataWrite` object when retrying an `apply()` call; otherwise the retry fails with `idempotency_conflict` reporting `` `record_key` ``. On conflict, `idempotency_conflict` names a non-sensitive structural mismatch hint (such as `record_key`, `effective_start`, `actor`, or `values`) and never echoes stored field values. Under an authorization policy, the actor needs create and read grants on both models.

## Handling `KernelFailure` in Agent Tools

`KernelFailure` (exported from `arrusted/server`) carries the canonical error `envelope` (`code`, `message`, `details`). Its `error.message` includes the first detail's path and message (`"<headline> (<path>): <detail>"`) so logs and simple catches identify the failing field immediately. Use `error.message` for trusted server/agent diagnostics only; return `error.envelope` or `toFormError` to browser-facing clients rather than forwarding raw `error.message`.

```ts
import { KernelFailure } from "arrusted/server";

try {
  return await agentOps.apply(input);
} catch (error) {
  if (error instanceof KernelFailure) {
    return {
      ok: false,
      code: error.envelope.code,
      message: error.message,
      details: error.envelope.details,
    };
  }
  throw error;
}
```

## Reading Complete Lists, Clearing Fields, and Empty Updates

- **`listAll`:** `ops.<model>.list({ asOf })` returns one bounded page (default 50, max 100 rows). Use `ops.<model>.listAll({ asOf, where, orderBy, select, maxRows })` to paginate all matching rows up to `maxRows` (default and maximum 10,000); it fails loudly if more rows match. On `PostgresDataContext`, standalone calls use a `REPEATABLE READ` snapshot; calls inside an active `requestTransaction` or on a custom `DataContext` without `readSnapshot` reuse that transaction (concurrent commits under `READ COMMITTED` can cause missing or duplicate offset-paginated rows).
- **Clearing fields with `null`:** `update` and `writes.update` accept `field: null` as shorthand for `clear: ["field"]` on optional non-`json` fields. `json` fields keep literal JSON `null` distinct from explicit `{ clear: ["field"] }`.
- **Empty and same-value updates:** `update(id, {}, options)` fails with `empty_values`, which `toFormError` maps to `{ ok: false, code: "invalid_input", message: "Nothing to change", fieldErrors: {} }`. Writing a field's current value still succeeds and records a new version, advancing `$version`.

### Interpreting record history

`ops.<model>.history({ id })` returns snapshots of readable fields, including
unchanged values. The actor on a version that changed the title may have
inherited the price. Compare visible values across successive applicable
versions. If the price is already present at the start of the window or its
predecessor is withheld, report its origin as unknown. The limit counts
record versions (default 50, maximum 100), not changes to a particular field.

To explain a stored field, use `fieldHistory` from a server handler with the
signed-in reader's context. After upgrading, compile and migrate first.

```ts
const { origin, changes, incomplete } = await ops.product.fieldHistory({
  id: product.id, field: "price", asOf, limit: 3,
});
```

Use `origin` to explain the value on the selected date. It can differ from
`changes[0]` after a backfill or reversal. Show the effective date alongside
`applied_at` (when it was recorded). Only show a name or source when the
application can resolve it for this reader. A source reference can identify
a run, without granting access to its evidence. An inaccessible historical
snapshot can deny the entire request. Keep the value visible if the reader
can read it and show “History unavailable” in the explanation.

`changes` contains actual changes, latest effective date first, with
`previous_value`, `value` and `applied_order`. A clear has a null value for a scalar or an empty list for a relation list.
Mark reverted entries and show “Older changes omitted” when `incomplete`
is true. The limit counts changes (default 50, maximum 100).

For a clickable price, load the explanation only when opened. In this client
example, the app's `loadPriceExplanation` calls that handler and returns
formatted text scoped to the reader. Key it by record, date and version.

```tsx
<ExplainedValue
  key={JSON.stringify([product.id, asOf, product.$version])}
  label="Explain this price"
  content={() => loadPriceExplanation(product.id, asOf)}
>
  {formattedPrice}
</ExplainedValue>
```

## Typed Drafts & Agent Runs

The generated data client supports typed draft staging and review without raw kernel calls on both policy-absent and policy-enabled schemas. Pass `sourceRef` on `runtime.dataContext({ actorId, sourceKind: "agent", sourceRef: run.run_id, authorize })` so every write through that context (`create`, `update`, `delete`, and `apply`) carries the agent run reference automatically (a per-call `sourceRef` in `WriteOptions` overrides it):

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
  writes: [agentOps.invoice.writes.update(target, { status: "sent" })],
  mode: "draft",
  notes: "Proposed update",
  effectiveStart: "2026-01-15",
  idempotencyKey: `invoice-sent-${workItemId}`,
});
```

Use a unique `workItemId` for each intended save, stable across runs.
If the response is lost, reuse the original key, record IDs, effective
dates, notes, mode, change type and writes in the same order. Keep those
inputs with the work item across restarts. A new recorded run for the same
agent and recording actor can retry the same writer's request on the same
schema revision. The caller still needs permission. A successful retry
returns the original receipt and keeps the original run in history.

**Find changes from one run.** After updating the package,
recompile and migrate the app so the database also knows the filter.

```ts
const changes = await ops.drafts.recentActivity({
  sourceKinds: ["agent"],
  sourceRef: run.run_id,
  limit: 100,
});
```

The exact source reference is matched before the limit, so unrelated activity
cannot displace an older run. A retry that recovers a prior receipt still
belongs to the original run. This returns the most recent visible change sets
(default 50, maximum 100), with draft and mainline statuses by default. A full
page may omit older changes. Use `drafts.diff(change_set_id)` to inspect a change.

Use the [draft correction guide](https://github.com/withAutograph/arrusted-development/blob/main/docs/guides/drafts-and-agent-runs.md#correct-one-field-in-a-saved-proposal)
to edit a saved proposal from the generated client or a connected agent.
The replacement returns to Review for its own decision.

An agent run is pinned to the active schema revision when it is recorded. After
`arrusted migrate` activates a new schema, record a fresh run with a new `runId`
and recreate the `agentOps` context (or pass the new `runId` as `sourceRef` on
each write); a matching replay of `agentRuns.record` with the previous `runId`
retains the old revision, while a conflicting payload fails with
`agent_run_conflict`.

## Historical imports

In the CSV preview, choose **Effective date column** to date each change. The
same column can also supply an ordinary date field. Leave the selector empty
when a date is just a fact about the record, such as an original opening date.

For example, set `effectiveStartColumn: "Changed on"` in an `ImportMapping`,
or supply `effectiveStart` on an individual `RecordImportRow`. This dates
**both creates and updates**. The one exception is a new `timeless` record,
which always starts on 1900-01-01. To use the import's `asOf` date, leave a mapped
CSV cell blank or omit `effectiveStart` from a direct row.
Use YYYY-MM-DD. Preview flags invalid dates and missing mapped columns.

Matching and relationship resolution use each row's date.
For dated targets, establish the relevant history before importing links.
A match key that only exists later does not identify a record on an earlier
date. A conflicting new record can pass draft preview and still fail
uniqueness checks at approval.

Imports can update only a record with a version on the row's date. To add
an earlier version before the first one, use the generated data client
outside the importer. Submit a draft with `operations.apply`, the earlier
`effectiveStart` and a `writes.update` for the known record ID. Supply all
required opening values. There is no earlier version to use as `ifVersion`.
Review that draft before importing the rows that depend on it.

Use separate imports for
multiple changes to the same record. Loading older versions first can make
matching easier. Each submission is atomic and never moves another record's
start date. Lookups run by date, so many distinct dates can slow preview.

Connected agents can use `open_importer` with `effectiveStartColumn`.
The older `propose_records` and `import_csv` proposal tools use the session
date. Custom preview actions should forward `resolvedLabelsByDate` to show
the labels resolved for each historical date.

## Import size and matching

We recommend 500 source records per submission. Larger imports can
continue together and may take longer or time out. The CSV parser allows up
to 512 KiB and 10,000 data rows. Prepared imports must fit within 768 KiB,
and generated client writes must fit within a 1 MiB serialized request.
See [Import principles](https://github.com/withAutograph/arrusted-development/blob/main/docs/import-principles.md#size-and-matching-cost)
for batching behavior on text and numeric match keys.

## Seeds, advisory rules and timeouts

- **Seeds.** `arrusted migrate` installs the schema and leaves `seed_change_sets` unapplied. Add starting records through the app, an import or the generated client. `setupGeneratedAppLocal` from `arrusted/server` applies seeds for local demo data.
- **Advisory rules.** A constraint with `authority: "advisory"` is metadata for your app to read. The database does not evaluate it, and a write that breaks it succeeds. Use `authority: "authoritative"` for a rule that must hold.
- **Timeouts.** The built-in PostgreSQL context allows 10 seconds per statement and 5 seconds to wait for a lock. A custom data context sets its own limits. If a write times out, retry with the same idempotency key and input. Only choose smaller submissions if they may succeed independently.

## Which day is today?

In new starters, set `APP_TIME_ZONE` on the server to an IANA name such as
`America/New_York`. Restart the app after changing it. At 8 pm in New York
on December 31, Tables, Explore, new Canvas sessions and agent imports will
all use December 31 even when the server is already on January 1 UTC.

Existing apps own their starter files. Pass the same definition to your
Canvas host, browser client, MCP tools and background imports. For custom
reads, pass the date explicitly.

```ts
import { todayEffectiveDate } from "arrusted/calendar";

const definition = { ...compiled, defaultTimeZone: "America/New_York" };
const asOf = todayEffectiveDate(definition.defaultTimeZone);
```

Here `compiled` is the generated data definition. Send the zone with the
definition to browser components and use the helper when opening an
undated view. For a standalone `NewSessionForm`, pass its `timeZone` prop.
The helper uses the local calendar if called without a zone. Unconfigured
starter browsers use their own day and server tools use UTC. An invalid
zone throws instead of silently shifting a date. Explicit dates, saved
sessions and audit timestamps are unchanged.

## Upgrading from 0.4.0 to 0.4.1

1. Back up the database and rehearse on a copy. Install `arrusted@0.4.1`,
   then run the app's installed `arrusted compile` and `arrusted migrate`.
   This regenerates the client and installs the SQL function that filters
   `drafts.recentActivity` by `sourceRef` before applying the limit.
   Check a known run with newer activity from a different run.
2. To share a [workspace calendar](#which-day-is-today), pass the configured
   zone through your existing app. Updating the package leaves your starter
   files and stored dates unchanged.
3. Check custom grids with a result larger than the row limit. Show full
   totals only after a successful read with `truncated === false`. Pass a
   valid calendar date in `as_of` to avoid an HTTP 400 response.
4. Review [native form values](#native-form-values) and remove duplicate
   hidden inputs for named checkboxes or relation pickers. In `DataTable`,
   use `<></>` for a deliberately blank cell. An empty string now shows
   `nullLabel` in both `cells` and `renderCell`.

## Upgrading from 0.3.0 to 0.4.0

1. Back up the database and try the upgrade on a copy. Install `arrusted@0.4.0`
   in the application, then run the installed `arrusted compile` and
   `arrusted migrate` before starting the new runtime. Compilation regenerates the
   operations client. Review open proposals on the copy.
   Give new models and fields distinct public names and labels. Migration
   checks for conflicts with archived ones against the database history.
2. Existing models keep their effective dates. Choose `temporal: "timeless"`
   only for a new reference model whose first version should start on
   1900-01-01. Later edits take effect on their own dates.
   Import dated relationships only when the target exists on the row's date.
3. Check custom pages. A `DataTable` with `onRowSelect` now uses `row.id`
   by default and responds to clicks on ordinary cells. Remove redundant row
   click handlers. Use `onValueChange` for field values and see
   [UI value callbacks](#ui-value-callbacks) for native event behavior.
   When displaying an error detail, handle an absent `path`. For custom Review
   pages, request `includeRecordEffect` and `includeProposedFields` in
   `drafts.diff` when you need Create/Update labels and proposed fields.
4. Test a lost reply. Submit an agent draft and retry the identical request
   from a new run with the same agent, recording actor, writer, permissions,
   schema revision and key. Expect the original draft ID and one pending
   draft for that request, still attributed to the original run. Changing the
   values or `ifVersion` under that key yields `idempotency_conflict`.

New apps get the updated starter. Upgrading the package does not replace
your routes, layout or local skills.

## Upgrading to 0.3

For an upgrade from 0.2.1, follow these steps with your chosen 0.3.x release.

1. Check that PostgreSQL is at least version 16. Resolve uncertain saves and discard unsent import previews. Keep the 0.2.1 CLI and matching code available for recovery.
2. Update `arrusted` to that release and replace the removed APIs listed below.
3. Check that every role that writes can also read `$id` and each field it writes. Run `arrusted compile` and your typecheck.
4. Run `arrusted migrate:rehearse` against a disposable copy of your data and resolve any conflicts before migrating the live app.
5. Pause writers, verify a recoverable copy, and run `arrusted migrate` with the owner connection. Keep `APP_KERNEL_ROLE` and `AUTH_SCHEMA` at their current values.
6. Deploy the new code, check reads and writes with real roles, then resume writers.

Existing accounts, passwords and memberships stay in place, so nobody needs to be added again. Members without explicit roles keep the `APP_KERNEL_ROLE` default. Use `arrusted auth people set-role` to change someone's access.

- Document compositions (`DocumentView`, `DocumentGenerator`, `MarkdownDocument`, `RichTextEditor`, and document types such as `MergeFieldSpec`) moved from `arrusted/ui` to `arrusted/ui/documents` so importing core components from `arrusted/ui` does not bundle TipTap/ProseMirror. `compositionRegistry` remains in `arrusted/ui`; call `registerDocumentCompositions(compositionRegistry)` from `arrusted/ui/documents` if you render `document` or `document_generator` specs via the registry.
- **Decision provenance.** Migration adds a nullable decision run reference.
  Existing decisions retain their original attribution. A diff requested with
  `includeDecision: true` can include `decision.agent_run_id` when the decision
  has a recorded execution run and the reviewer ID is visible to the reader.

- **Lookup uniqueness.** Numbers such as `1` and `1.0` are equal, as are
  datetimes that name the same instant in different time zones. This also
  applies within `unique_together`. If live records collide, migration stops
  and lists the lookup, fields and record IDs. Correct the conflicting values
  in the previous version and retry. Migration never merges records.

- **Import updates require a version.** When a row has a `recordId`, pass
  its effective-date `$version` as `ifVersion`, or preview with
  `applyRecordImport(definition, context, input, { preview: true, mode })`
  and save the returned `input` with the same `mode` and `schemaRevisionId`.
  `previewMappedImport` also fills in the version. Grant importers read access
  to `$version` on updated records. Discard older unsent previews and preview
  again. Resolve any uncertain saves before upgrading. Creates take no version.
  Ordinary generated update and delete operations still accept optional guards.
- **Scheduled jobs that retry.** `importRecords()` is for one-off sends.
  Repeating it can return `idempotency_conflict` even with the same request ID,
  because the first save changed the record version. Use `previewMappedImport`
  once. Persist the resolved input, schema revision, mode, change type and run
  ID on your job record before dispatch. Use `applyRecordImport` with that exact
  request and the same actor and run on every attempt.

- Rebuild with the 0.3 CLI and run `arrusted migrate` once, even if the model
  definitions are unchanged. Migrate before using the updated importer so the
  database can match unique text keys in batches. After taking a restore point,
  the migrator renames
  `public.autograph_applied_schema` to `public.kernel_applied_schema`. Update
  custom backup scripts to recognize both names. For Better Auth, the marker
  changes from `autograph:auth-schema:` to `arrusted:auth-schema:`, the trigger
  from `autograph_member_kernel` to `arrusted_member_sync`, the function from
  `autograph_sync_member()` to `arrusted_sync_member()` and the index from
  `autograph_member_identity` to `arrusted_member_identity`. Retrying the same
  build adds no migration. If you choose to restore the snapshot, use
  `arrusted migrate:undo --accept-data-loss` with the 0.3 CLI, then use the
  CLI matching the restored release.
  If you already undid the very first migration with 0.2.1 and kept the Auth
  tables, reapply that release with 0.2.1 first. This restores the history
  that identifies those tables during upgrade.
- For `importRecords()`, check `mode` on an `imported` receipt. A `draft` was
  submitted for review, while `mainline` went live immediately. For
  `needs_mapping`, use `rowNumbers` (one-based), `unmappedColumns`, `issues`
  and `reasons`. Load rows, headers and the saved mapping from your app.
  Diagnostics omit samples, mapping contents, raw values and raw issue messages.
- Upgrade servers running PostgreSQL 15 or earlier before migrating to 0.3.
  The role checks used during installation and the activity queries require
  PostgreSQL 16 or newer. Keep the previous CLI available for recovery on an
  older server.
- Update undo automation to pass `--accept-data-loss` (or `acceptDataLoss: true`
  to `undo`) only after an operator confirms the snapshot restore and its impact.
- **Outstanding direct creates with automatic IDs.** Before replacing an older
  client, resolve requests whose receipts are missing. The updated client derives
  automatic IDs independently of the schema version. A request sent under the
  old rule can return `idempotency_conflict` under the new rule. Existing IDs
  are preserved.

  Replay with the original client and SDK while compatible, or pass the
  original UUID as `options.id` to the updated client. Keep the original key,
  effective date, values, metadata, provenance and actor. After a compatible
  schema change, receipt recovery requires the built-in PostgreSQL session
  or a custom session with `lockSchemaActivation`. Other sessions send the
  new revision and can conflict even with the original UUID. If you cannot
  recover the receipt, verify whether the original write committed. Never
  retry an unresolved create with a fresh key.
- Check any record rules edited or removed under 0.2. The first 0.3 migration
  reconciles the database checks with the current schema. A tighter rule
  must also accept historical versions or the migration rolls back.
- Replace `installGeneratedAppProduction({ customerId, ...options })` from
  `arrusted/server` with `installGeneratedAppRuntime({ customerIds: [customerId], ...options })`.
  Pass every tenant in the installation's scope when they share an app and
  database. The v1 `ProtectedInstallationAuthority` type and `authority`
  option have been removed. Use `arrusted migrate` for the supported CLI
  workflow, which creates a restore point and validates the installation.
- **Runtime tenant schema edits.** Use CUE and `arrusted compile && arrusted migrate` for schema
  changes in 0.3. Generated schema-admin helpers can build dry-run requests and
  refuse commit requests. An active tenant overlay blocks release installation
  and can prevent Canvas and connected work sessions from opening or saving.
  If a tenant already has an overlay, preserve the current database and verify
  a backup before planning recovery.
- **Retired `queryVisibleSql` / arbitrary SQL workbench:** `QueryVisibleSql` and the `kernel_query_visible_sql` / `kernel_prepare_visible_query` SQL functions have been removed. Use typed reads on `createDataClient()` (`list`, `get`, `count`, `aggregate`, `history`) backed by `kernel_data_query`.
- For app-managed Canvas setup, use `createCanvasAgentSession` and
  `createCanvasPerson` from `arrusted/canvas/server`. The former names
  `createLegacyAgentSession` and `createLegacyCanvasPerson` are deprecated
  aliases supported in 0.3. Existing `CanvasAgentBinding` descriptors with
  `kind: "legacy"` still work. New descriptors only need `open`.
- **Retired `canvas-host` `"protected"` Gateway mode & `policy/*` exports:** Canvas uses app-owned bearer authentication, and `protectedHttpRequest` has been removed from `createPostgresDataContext`. Upgrading an existing database with `arrusted migrate` idempotently drops the retired `kernel_query_visible_sql`, `lookup_migration`, and `kernel_http_*` SQL functions and tables using `RESTRICT` (any consumer-owned view or trigger depending on those retired functions blocks `arrusted migrate` until dropped or rewritten, after which `arrusted migrate` can be rerun). Databases with unmigrated non-`'generic'` rows in `lookup_storage_authority` must finish migrating to generic lookup storage on `0.2.x` before upgrading to `0.3` (the `0.3` installer fails closed if any non-`'generic'` row is present).
- **Runtime release verification & Next.js tracing:** `nextAppConfig()` excludes migration-only `sql-bundle.sql` and `sql-manifest.json` from Next.js server tracing and scopes `assets/mcp-app.html` to `"/api/**"` and `"/**/api/**"`. `verifyCheckedRelease()` memoizes runtime checks (`requireSqlAssets: false`) in `NODE_ENV === "production"`, always re-reads disk when `requireSqlAssets: true` or outside production, and allows missing SQL assets by default unless `{ requireSqlAssets: true }` is passed.
