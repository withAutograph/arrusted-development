# Generated Data Operations

This is the current generated server-side interface for supported CUE-backed
apps. The [implementation contract](contracts.md#generated-application-implementation-contract)
defines its schema authority and evidence classes. The future reference app,
packaged app kit, and provider integrations in the roadmap are planned work;
this interface alone does not prove those product flows or hosted delivery.

## Explicit app-base installation targets

Programmatic setup can use
`installGeneratedAppRuntime({ appId, customerIds, databaseUrl, releaseDirectory, sourceCue })`
from `arrusted/server` to install a checked release without demo seeds for an
explicit tenant set. It prepares and validates every
requested tenant before one atomic app-base activation. Batch preparation,
readiness validation and activation share one transaction, so a later-target
failure leaves no earlier target staged by that attempt. Tenants sharing a
database must be included in the explicit complete target set; sequential
singleton installation does not establish a multi-tenant release.

The same complete, already-active set can be replayed. An explicitly requested
expansion may mix exact already-active targets with pending targets: the active
targets retain their revisions, activation timestamps and history while the
pending targets advance atomically. A failed attempt rolls back its preparation
and leaves existing active targets unchanged. Empty or duplicate sets and omitted
prepared targets fail closed. Use a one-element `customerIds` array for a
single tenant, or `setupGeneratedAppLocal` for local demo seeds.
`installGeneratedAppProductionTargets` remains an alias of
`installGeneratedAppRuntime`. Use `arrusted migrate` for the standard CLI
migration and restore-point workflow. Callers need the applicable environment
authorization to install a release.

The checked installer and local demo setup refuse to install a release if the
target has an active runtime tenant schema overlay in Arrusted 0.3. Keep that
database intact and verify a backup before planning recovery. The CLI also stops
when its applied release and the active tenant revision differ, including during
undo.

The application CUE schema generates its data-access interface. Server-only app data modules import from `@/schema`; Next Server Components
consume their authorized presentation results. Apps explicitly export browser mutations
from ordinary Server Action modules. Business workflows compose generated data operations.

## Proposal decisions

Pass `includeDecision: true` to include a proposal's recorded decision in its diff.

```ts
const { decision } = await operations.drafts.diff(changeSetId, { includeDecision: true });
```

A recorded decision includes `outcome` (`approved`, `discarded`, or `replaced`),
`decided_at`, and `actor_id`. The actor ID is null if unknown or withheld by
the caller's `$historyActorId` grants. A plain `diff(changeSetId)` omits the
decision. Canvas hosts can request the same metadata with
`include_decision: true` in the `/api/diff` read body alongside `change_set_id`
and optional `project`.

## Recent activity and revert

The generated `operations.drafts` client also exposes activity and revert
for published changes.

```ts
const activity = await operations.drafts.recentActivity({
  statuses: ["mainline"],
  limit: 20,
});
const receipt = await operations.drafts.revert(changeSetId, {
  idempotencyKey,
  notes: "Correcting an earlier change",
});
```

Activity accepts an optional generated `modelId`, a list of `statuses`, a
list of `sourceKinds` and an exact `sourceRef`. For one agent run, pass
`{ sourceKinds: ["agent"], sourceRef: run.run_id }`.
The kernel applies these filters before the limit
(default 50, clamped to 1–100). The default statuses are `mainline` and `draft`.
Each entry reports the total records touched by the change set, including other
models when you filter by model. Under declared authorization, activity omits
change sets the caller cannot read and returns `null` for `actor_id` and
`notes` that the caller's history grants withhold.

Revert takes the published change set's ID and returns the usual applied
change-set receipt for the new revert. Use the same idempotency key, target,
and notes when retrying after an uncertain response. The kernel checks current
authority on both the original request and its replay. Both operations use the
app, customer, and actor from the trusted context.

## Three ownership strata

The schema generates the vocabulary; features compose it into workflows and views.
Keep these strata distinct:

1. **Schema vocabulary** is generated from CUE: fields, scalars, enums, relations,
   canonical keys, write options, accepted create/update and form fields, selected
   result inference, generated model records, persistence receipts, and form
   errors. Generated `<Model>CreateField` and `<Model>UpdateField` aliases
   exclude readonly, derived, and retired fields while including active supported extension fields;
   prefer inference from generated operations and presentation return types.
   `CanonicalRecordKey` keeps UUID and external-key meaning explicit.
2. **Feature usage** is app-owned: form subsets, action state, route interpretation,
   presentation disclosure and reshaping, filters, ordering, limits, `asOf`,
   metrics, and business workflows. Features select the fields and policy values
   they need; projection does not grant authorization. Consolidate imports, not
   ownership.
3. **Trusted server context** is owned by the app's server foundation: authentication, app/customer/tenant/
   actor resolution, checked release and schema identity, database credentials,
   connection pooling, and local-demo restrictions. Generated database policy
   enforces operation, field, and record authorization for policy-enabled releases;
   apps retain resource-specific checks for policy-absent releases. The
   server-only app DAL constructs and binds this context; `app/data/context.ts`
   is the only application data-access boundary and returns safe feature DTOs. It does not move request scope,
   credentials, or authentication into CUE, nor expose generated records as
   browser identity contracts. Persisted actor or audit fields may still be
   ordinary app-owned schema vocabulary. Persistence receipts describe database
   outcomes; features still decide what is safe to disclose to the UI.

Prefer inference at feature boundaries. Generated create/update field aliases are
generated vocabulary, while the feature chooses its accepted subset. A small
Feature modules define their own accepted field subsets and action state.
Server Actions reuse that field subset for parsing and safe error projection;
parsing, authorization, persistence, and invalidation remain server-side.
`FormActionResult<Field>` is an optional convenience shape for simple form
submissions whose shared result is `ok: true` or a browser-safe `FormError`.
Features may return richer action-specific results, and own the initial `null`,
workflow state, runtime validation, authorization, and security. Route-local and
shared-feature modules can import model types from `@/schema` while keeping
presentation types and disclosure decisions feature-owned. Existing workflows
such as Review Queue, Request Detail, and `resolvePurchaseRequest`, including
their `asOf` choice, sorting, filtering, metrics, and state transitions, remain
feature/view policy rather than CUE vocabulary; `auth`, actor, and `sourceKind`
resolution remain in the app DAL.

## Build and release

`mise run schema:compile` discovers `apps/<app>/schema/<app>.cue`, validates and
normalizes it with the Rust compiler, and emits the checked release. HC and
Vendor retain their explicit predecessor inputs and existing client surfaces.
Issued bundles remain immutable. The local generated-app runtime selects the
unique checked bundle whose source map matches the current app CUE file, then
verifies its checksums. Directory ordering never selects a release.

`schema/index.ts` is a compiler-owned one-line static re-export of the current
release's `data-server.ts`. App imports use the `@/schema` app-root alias and stay
unchanged when a new release is compiled. The pointer is mutable and outside
the immutable release bundle; the release `data-server.ts` remains guarded and
immutable.
`schema:check` verifies its exact content and the unique matching checked release.
Do not hand-edit it or select a release by directory order.

The generated app inherits the shared workspace source alias map, including
`@/*`. Its `${configDir}` target resolves app-root files, including `@/schema`
to `schema/index.ts`. The map contains no app-owned client aliases. The backend
scaffold declares its generated-runtime package dependency, which TypeScript
resolves through package exports.

The release `data-server.ts` also exports shared application types: `CanonicalRecordKey`,
`QueryInput`, `WriteOptions`, `DataWrite`, `FormError`, `FormErrorCode`, and
`FormActionResult<Field>`, alongside each model's record, create-field, and
update-field types.
Use `import type` for these and model record types, including in client modules;
type-only imports do not load the server runtime. Runtime context/session types
remain implementation details. The compiler rejects model record names that
collide with these shared names or the internal `DataContext`, `DataDefinition`,
and `ModelRecord` aliases, rather than emitting ambiguous or invalid TypeScript.

The generated-app release adds these checksummed artifacts:

- `operation-manifest.json`: model/field types, stable names, capabilities,
  constraints, supported operators, limits, and operation descriptions.
- `data-operations.ts`: framework-neutral typed bindings and record types.
- `data-server.ts`: includes the `server-only` import guard for Next apps.
  Non-Next apps receive a framework-neutral re-export; it is not a browser security boundary.
- `data-operations.md`: the generated operation reference.

The normalized contract is the only model input. Runtime validators and field
conversion consume this generated metadata; no app maintains another schema.
`mise run schema:check` regenerates into temporary directories and detects drift,
including the unrelated Asset Register typed fixture.

A release that adds one optional text field can include a compiler-verified
predecessor in the operation manifest and generated bindings. When that exact
predecessor is still active, ordinary record queries and writes can continue
under the tenant activation lock. The new field reads as null until the update
completes. A write using the new field returns a pending error without changing
any records. Filtering, sorting, searching, grouping, or aggregating by the new
field also requires the update to finish. Work-session operations continue to
require the current schema.

An authenticated server data loader can call
`operations.<model>.fieldActivation({ field, operation: "create" })`
(or specify `"update"`) for a generated writable field. It uses the selected
operation's authorization and the same scoped schema read as writes. It
returns `"pending"` for the field waiting on the checked predecessor and
`"active"` for fields available in the active schema. An app can omit
the pending input while retaining the rest of the form, then refresh its
status on the next request. The result reports schema readiness only.
Server Actions still enforce record and field permissions, and mutations
recheck the active schema when submitted.

The compiler records the planned schema transition in `transition-plan.json`.
`arrusted migrate` checks retirements against the applied predecessor, then
installs the checked SQL bundle using a transition contract compiled under the
migration lock.

The generated runtime treats every successful kernel response as untrusted until
the operation boundary validates its wire shape. It validates active schema
identity before applying writes, complete or selected record projections before
exposing them, count receipts, apply receipts, and historical field events
against their event-time structure. A selected projection may omit containers
that were not selected and never receives full-record provenance. Full reads
enforce the compiler's active required-field backfill invariant; optional and
retired declared values remain nullable, while absent many-relations normalize
to an empty list. Malformed responses remain server failures rather than
browser-safe form errors, and diagnostics identify only the operation, shape
path, and expected structure.

One compatibility exception is deliberately narrow: legacy PostgreSQL history
JSON may encode an enum event's positive safe-integer schema revision as a JSON
number, although the public contract is its canonical decimal string. The
runtime accepts only that exact safe numeric representation and normalizes it
losslessly at the history boundary; active-revision and apply-receipt IDs remain
strict canonical strings. This preserves issued release SQL and the public read
shape without applying general response coercion.

Generated Next.js apps use the shared release configuration at build time to
trace the checked CUE and selected release at their mount and exclude historical
release files.

## Authenticated app foundation

For a generated Next app with CUE data, the generator places its server-only data
foundation under `app/data/`. This is the sole data-access boundary: it owns
trusted request scope, authentication, release verification, database setup,
authorization, and generated-operation calls. Feature-specific functions return
minimal DTOs and perform authorized mutations. Static apps receive neither this
foundation nor database dependencies.

Server Components call DAL read functions directly. Server Actions validate
untrusted input, call DAL mutation commands, then revalidate affected routes only
after successful persistence. Route and action modules never import generated
operations or return raw generated records. The DAL verifies the checked release
and binds app, customer, and actor scope for each operation; database policy
continues to enforce operation, field, and row access. The connection pool can
be shared across requests.

Authentication does not install a database principal or membership. Those must
already be configured by the administrator. The scaffold does not generate
product-specific read or mutation functions, demo workflows, or browser actions.

## Application interface

Server Components call feature-specific DAL read functions and receive only
their DTOs. The DAL performs authorized reads and maps them to presentation
shapes. Server Actions validate form input, delegate writes to `app/data/`
mutation commands, and revalidate after they succeed. Generated
operations stay private to the DAL.

### Authorization policy

Authorization metadata is optional CUE policy. When an app declares it, the
compiler validates role and grant references and emits an immutable policy
artifact keyed by app and base schema version. A grant names a role, model,
operation (`read`, `create`, `update`, `delete`, or `history`), permitted
`read_fields`/`write_fields`, optional relation navigation, and either all rows
or an `actor_equals_field` row predicate. The database enforces the installed
policy for model, field, and row access; the policy is never inferred from a
route, form, capability flag, or browser state. Unsupported combinations fail
at compilation.

For a `document` model with a required text `owner_id` field, this grant lets
editors read selected fields and change the title of documents they own:

```cue
authorization: {
  roles: [{id: "editor", label: "Editor"}]
  grants: [{
    role: "editor"
    model: "document"
    operations: ["read", "update"]
    read_fields: ["$id", "$version", "title", "owner_id"]
    write_fields: ["title"]
    record: {kind: "actor_equals_field", field: "owner_id"}
  }]
}
```

Policy references resolve normalized spelling to the declared logical schema IDs; case, spaces, and hyphens do not change the stored identity. Physical PostgreSQL identifier shortening does not change policy enforcement. Application code uses the generated
names, for example `document.list({ asOf, select: ["id", "title", "$version"] })`.
Omitted permission lists grant nothing; no role or operation is implicit.
A role string in application code cannot add a database membership.

The host authenticates the human session and resolves its app, customer, and actor
server-side. Roles come from administrator-managed database memberships. A pooled runtime connection delegates that verified
actor through an administrator-installed membership for the exact principal,
app, customer, and actor. Database scope and grants remain authoritative:
membership is delegation, not human authentication, and it cannot widen a
grant. Missing or inactive membership, mismatched or unbound actor/scope, and altered or
missing policy artifacts fail closed. Read refusals keep the code `authorization_denied` and say which failure it was: a missing or revoked binding reports the detail `tenant_scope_not_bound`, and a bound actor whose grants don't cover the requested fields or historical images reports `grant_not_authorized`. A revision retains whether its compiled release declared a policy, so removing the policy catalogs cannot turn that revision into legacy access. Pre-policy revisions without this marker retain their historical contract. Legacy policy-absent releases retain their
tenant-only contract and must not claim fine-grained authorization.

Reads authorize the complete requested projection before caller filters,
ordering, grouping, aggregates, pagination, external-key lookup, or relation target
access. Per-row grants may combine only when their row predicates match that
row; full reads omit unauthorized rows rather than redact fields. A literal
`select` still determines the exact TypeScript result shape, while authorization
determines whether that projection may be returned. `$version` and other
metadata are explicit permissions, never authority. History uses current
membership and policy against each requested temporal image and returns all or
an authorization error; it does not use an old policy snapshot to bypass a
revoked grant. Under a declared policy, history entries withhold `actor_id` and
`notes` (`null`) by default. An app opts into each independently on a grant
whose `operations` include `history` by listing `$historyActorId` (owning
change-set `actor_id`, keeping original author semantics without reinterpreting
it as an approver) and/or `$historyNotes` (owning change-set whole free-text
`notes`) in `read_fields`. Both are read-only history metadata capabilities
evaluated per snapshot against matching history grants' record predicates;
undeclared grants keep them withheld, with no global visibility flag or
separate settings store.

Every generated write and exact replay performs current scope, membership, and
operation/field/row authorization in the transaction. Policy-enabled generated
writes use immutable `new_record_id` create subjects and `record_id` existing
subjects. Relation values use canonical `record_id` keys.
Relations grant navigation only; target row and field permissions still apply. Raw SQL, prepared queries,
low-level helpers, native request paths, and table access cannot bypass a
declared policy. A path that cannot enforce it must reject policy-enabled
revisions explicitly. Policy does not provide provider provisioning, a browser
identity flow, or business workflow decisions; those remain host/app-owned.

The policy-enabled `operation-manifest.json` adds an `authorization` contract object. It records exact active principal/app/customer/actor/role membership, per-matching-row grant evaluation, all-or-error temporal history, and supported history metadata capabilities (`$historyActorId`, `$historyNotes`). Its `supported` inventory is generated CRUD, selected queries, counts, aggregates, inverse relation lists, history, work sessions, draft lifecycle, revert lifecycle, change-set diffs, recent activity, and agent-run endpoints. Its `unsupported` inventory is legacy raw SQL and prepared-query access, native request endpoints, and lookup lifecycle/hydration/reference-count operations. The object is omitted for legacy policy-absent releases. Policy discoverability uses this compiled authorization metadata and the app's checked CUE authorization policy as the single source of truth.

Numbers and money-rate amounts are decimal strings. Dates are calendar strings,
datetimes include a timezone, enums use option IDs, and relations retain explicit
record-key identity. Known custom fields have `custom<FieldName>` properties;
persisted many-relation values (on lookup and entity models) use record-key
arrays and support `contains` membership filtering in `where`. Derived fields
(compiled `derivedFields` and tenant-authored derived custom fields) are
read-only custom fields: `kernel_data_query` evaluates them over each
authorized read image and returns them as `custom_fields` entries, omitted when
the value is null. Generated clients may select, filter, order, group, bin, and
aggregate them like their stored type; create and update inputs exclude them,
and the kernel rejects writes with `derived_field_read_only`. Record-image reads
outside `kernel_data_query` (history, diffs, visible-record reads) return stored
values only. Derived values are computed from the request's read image:
mainline rows, overlaid with the owner session's staged values when the query
names `work`. Per-query
`computed` columns are a `kernel_data_query` request capability for trusted
server and agent callers; the generated typed client does not yet expose them.
For instant per-cell previews over staged values, use the TypeScript evaluator
in `packages/engines/derived-expression`, which follows the kernel's rules
exactly but never replaces kernel values.
For schema changes in 0.3, edit the app's CUE and run `arrusted compile && arrusted migrate`. The
generated `helpers.schemaAdmin.dryRunTenantSchemaRevision` can describe a
proposed runtime edit, but `commitTenantSchemaRevision` refuses before issuing a
mutation. An existing runtime tenant revision can also prevent Canvas and
connected work sessions from opening or saving.

### Writes and lifecycle

Mutations use `create(values, options)`, `update(recordOrId, changes, options)`,
and `delete(recordOrId, options)`. Options contain explicit `effectiveStart` and
`idempotencyKey`; derive a workflow idempotency key from the resolved canonical
record `id` when a workflow targets an existing record. Update and delete options also accept an explicit
`ifVersion` token when the definition advertises `capabilities.versionPreconditions`.
The token is compared with the visible mainline version locked for the write; it is
never inferred from the target. Capable full records expose a readonly `$version`
UUID. Narrow reads can explicitly select `"$version"`; other selected results omit
it. Selected objects cannot be used as generated record references. Legacy definitions
reject `ifVersion` and `$version` selections, and creates never accept a guard.
Update options also accept `clear` and `metadataPatch`.
Deferred `model.writes` builders use the same argument order, with optional
builder options; `operations.apply` supplies the batch date and idempotency key.
The `ifVersion` option also works when `operations.apply` saves a draft.
Create builder options can specify `id` and `metadataPatch`. There are no
compatibility overloads for the previous nested `values` input.

The exact-optional-properties compiler setting keeps absent optional members
distinct from explicit `undefined`. Clearing remains an explicit `clear` entry
or metadata patch operation, and explicit metadata `null` remains distinct from
omission on the wire.

Direct `create(values, options)` and `writes.create(values, options)` both accept
an explicit record UUID in `options.id`. If you omit it on a direct create, the
SDK derives the UUID from the app, tenant, model, and idempotency key. It uses
the same UUID after regenerating for a compatible schema change. Create reserves
a new record ID. It never assigns or upserts by external key. Existing external
keys remain readable. Use the builder to link new records in one atomic change
across models.

For retries, retain the effective date, idempotency key, values, metadata and
provenance, and the UUID if you supply one. Replay the original request under
the same actor and app scope. With the built-in PostgreSQL session, an identical
canonical write can recover the original receipt across a compatible schema
change. For outstanding creates submitted under the old automatic-ID rule, see the
[upgrade notes](../packages/arrusted/arrusted/README.md#upgrading-to-03).

Custom sessions without `lockSchemaActivation` include the active schema revision
in the request. After activation, even the same record ID and payload can return
an idempotency conflict. Check whether the original write committed before
proceeding. A fresh key and ID can create a duplicate.

Update addresses an existing UUID, changes supplied values only, and accepts an
explicit `clear` list for optional fields. Required or derived fields cannot be
cleared. Opted-in models also accept the canonical bounded `metadataPatch`. An
omitted guard preserves current behavior; malformed or non-UUID conditions are
invalid input, while a valid token for a missing or stale visible version returns
the safe fieldless `version_conflict`. The kernel compares each guarded write with
the pre-apply visible version at that write's effective date after canonical locks.
Delete creates a tombstone; historical assertions are retained.
`history` returns canonical field-history entries, not an app's narrative audit
model. Restore, drafts, revert, and schema administration are explicitly recorded
as unsupported projection capabilities; none is disguised as update or delete.

Workflow mutations can be composed in one `operations.apply` batch. Explicit
`ifVersion` guards make concurrent updates fail safely instead of overwriting a
newer status.

Relation inputs accept generated records and pending creates of the declared
target model, as well as explicit canonical UUID/external-key `RecordKey` values.
This applies to scalar relations, relation lists, and custom relations. Generated
records and creates retain app, tenant, schema, model, and original UUID provenance
internally; read-result JSON is unchanged. Copied or serialized objects lose that
provenance and must use an explicit canonical key. References grant no permissions.

Pending creates referenced by another write must be included in the same batch.
Use explicit IDs and keys for cyclic creates. Update/delete accept a generated
existing record or UUID, never a pending create. Builders normalize references
before taking immutable snapshots; changing caller objects cannot rewrite an intent.

Builders produce opaque write intents. A version guard is an explicit precondition
inside that intent; do not read a fresh version after building it or compare a
planned intra-batch version. Exact replay returns the original receipt even after
later writes; reusing the same idempotency key with a changed token is an
`idempotency_conflict`. Retain the same intents/payload and key when retrying an
uncertain atomic submission. The kernel owns replay validation,
atomicity, constraints, audit, and rollback. Separate unguarded reads and writes do not
enforce a version or business precondition. Spend Review's
request-scoped idempotency key permits only one review submission. Its form action
does not retain write intents across requests: after an uncertain response, reload
the persisted decision rather than resubmit it as a new operation. Other workflows
must define their own concurrency and retry rules.

### Background jobs that submit drafts or publish

Declare the job under `agents` in the app's CUE manifest and run
`arrusted migrate` to install its actor membership. The example below assumes a
`note` model with a required text field `title`. In CUE, grant `job` and the
human reviewer read access to `$id` and `title`, and permission to create with
`title`. Add the applicable `history` grants for `$historyActorId` and
`$historyNotes` if the reviewer needs to see actor IDs and notes.

Add these fields inside the app manifest.

```cue
agents: [{id: "garden-job", label: "Garden notebook job", role: "job"}]
change_types: [
  {id: "proposal", label: "Proposal", model: "note", touches: ["title"]},
  {id: "routine_log", label: "Routine log", model: "note", touches: ["title"]},
]
agent_writes: {
  default: "draft"
  allow_mainline: [{change_type: "routine_log", operations: ["create"]}]
}
```

Run the job on your trusted app server with the restricted Arrusted runtime
connection and app-owned authorization. Supply the registered actor from the
server's job configuration. In this example the trusted job code chooses the
destination and change type. Put the TypeScript at the app root after
compilation.

```ts
import type { DataContext } from "arrusted/data";
import type { GeneratedAppRuntime } from "arrusted/server";
import { createOperations } from "./.generated/release/data-operations";

type NoteRequest = {
  runId: string;
  recordId: string;
  title: string;
  effectiveStart: string;
  idempotencyKey: string;
};
type Destination =
  | { mode: "draft"; changeTypeId: "proposal" }
  | { mode: "mainline"; changeTypeId: "routine_log" };

export async function writeNote(
  runtime: GeneratedAppRuntime,
  authorize: DataContext["authorize"],
  request: NoteRequest,
  destination: Destination,
) {
  const operations = createOperations(
    runtime.dataContext({
      actorId: "garden-job",
      sourceKind: "agent",
      sourceRef: request.runId,
      authorize,
    }),
  );
  await operations.agentRuns.record({ runId: request.runId });
  return operations.apply({
    ...destination,
    writes: [operations.note.writes.create({ title: request.title }, { id: request.recordId })],
    effectiveStart: request.effectiveStart,
    idempotencyKey: request.idempotencyKey,
  });
}
```

Submit for review with `{ mode: "draft", changeTypeId: "proposal" }`. The receipt
identifies a durable draft and mainline remains unchanged. Before calling
`writeNote`, persist the run ID, record UUID, effective date, idempotency key,
payload, mode and change type. After a lost response or restart, reconnect under
the same actor and scope and replay the same inputs to recover the original
receipt. If registering the original run again, keep its registration inputs
identical. A restarted job can also use a different recorded run for the same
recording actor, agent identity and schema revision. Keep the writer and
write inputs unchanged, including the key. Current permissions still apply,
and the original run keeps credit. New writes require a run recorded against
the active schema revision.
Use `agentRuns.updateStatus` to record the terminal job outcome when it is known.

For a separate routine note, use a new request and
`{ mode: "mainline", changeTypeId: "routine_log" }`. The allowlist applies per
operation and change type in addition to the role's model, record and field
grants. A nonempty `touches` list limits the fields the agent can write on
mainline. This policy allows `routine_log` creation and refuses its update. It
also refuses a mainline write with change type `proposal`. Use `operations.apply`
for the explicit change type. The single-record `note.create` shortcut cannot
supply it.

A separate signed-in reviewer uses their own authorized context to call
`drafts.list({ sourceKind: "agent" })` and `drafts.diff(id)`. After inspecting the
changes and effective dates, the reviewer can approve that exact draft with
`drafts.approve(id)`. Read the recorded decision with
`drafts.diff(id, { includeDecision: true })`. Activity and field history preserve
the agent and run IDs, subject to the reader's grants. Direct publication has no
draft decision. The background agent cannot approve drafts or revert mainline.

If a reviewer corrects a proposal, [follow the replacement](guides/drafts-and-agent-runs.md#follow-a-replacement-after-a-restart)
from the original receipt. The new proposal may have a different author.

Connected agents can stage changes in a private Canvas session. The starter
enables inspection of saved drafts the person can read. Custom hosts must
enable `canInspectDraft` and recheck access. By default a person saves
the staged changes. Separate
[connection permissions](../app/README.md#connect-an-agent) enable submission,
revision, approval and direct publication under the person's current access.

### Query limits

Filtering, sorting, counts, aggregates, and grouping execute in PostgreSQL over canonical
visible versions, optionally overlaid with an owner session through `work`. `count` returns an integer decimal string, independently of
list pagination; `countBy` returns bounded `{ value, count }` groups whose
`value` has the selected supported group field's generated read type and whose
`count` remains an integer decimal string. Inverse relation
helpers generate target-model filters; resolving ordinary relation keys uses the
target model's `get` operation.

- Default page: 50 records; maximum: 100. Maximum offset: 10,000. Use
  `ops.<model>.listAll({ asOf, where?, orderBy?, select?, maxRows? })` to
  paginate all matching rows up to `maxRows` (default and maximum 10,000); it
  fails loudly if more rows match. On `PostgresDataContext`, standalone calls
  use a `REPEATABLE READ` snapshot (preserving kernel `FOR SHARE` actor-binding
  locks and rejecting writes); calls inside an active `requestTransaction` or on
  a custom `DataContext` without `readSnapshot` reuse that transaction (under
  `READ COMMITTED`, concurrent commits can cause missing or duplicate
  offset-paginated rows).
- `update` and `writes.update` accept `field: null` as shorthand for
  `clear: ["field"]` on optional non-`json` fields (`json` fields keep literal
  JSON `null` distinct from explicit `clear`). Writing a field's current value
  still records a new version and advances `$version`. Empty updates
  (`update(id, {}, options)`) fail with `empty_values`, which `toFormError` maps
  to `invalid_input` (`"Nothing to change"`) with empty `fieldErrors`.
- `writes.create()` allocates `recordId` eagerly so dependent writes in the same
  `apply()` batch can reference it; pass an explicit `options.id` or reuse the
  returned `DataWrite` object when retrying so `idempotency_conflict` does not
  fire on `record_key`. On conflict, `idempotency_conflict` reports a
  non-sensitive structural mismatch hint (such as `record_key`,
  `effective_start`, `actor`, or `values`) without echoing stored field values.
- At most 20 filters and five sort fields; record UUID breaks sorting ties.
- `eq`, `ne`, comparisons, `contains` for text, and `isNull` have field-type
  checks. `isNull` matches unset rows when `value` is omitted or `true`, and
  matches set rows when `value` is `false`. `ne` compares non-null values only
  and excludes rows where the field is null. Structured JSON, lists, and
  money-rate composite query operands are rejected; they are not coerced to
  misleading scalar comparisons.
- `where: [{ field: "id", op: "in", value: ids }]` and
  `where: [{ field: "<relationField>", op: "in", value: ids }]` limit the query
  to 1–100 lowercase record UUIDs. The normal authorization, effective date and
  overlay rules still apply. For `field: "id"`, set `limit` to the number of
  supplied IDs when requesting all matching records in one page (relation
  filters can match more records than supplied IDs). Internal
  `kernel_data_query` also accepts `op: "in"` with 1–100 string values on
  declared non-custom `is_unique` `text` and finite `number` fields for bounded
  import matching; the typed `DataClient` exposes `op: "in"` on `"id"` and
  scalar `relation` fields.
- An optional `search: { query, fields }` (1–10 declared text, list-of-text or
  alias fields) keeps records matching the shared search rule and sorts them
  best match first, ahead of `order_by`. The query must be a JSON string of at
  most 200 characters; anything else fails with `contract_validation_failed`.
  Values and query are normalized (accents stripped, lowercased, whitespace
  trimmed and collapsed) exactly as JavaScript's `normalize("NFD")`, accent
  strip, `toLowerCase()` and `/\s+/gu` do, whatever the database locale:
  `kernel_search_normalize` lowercases and finds word characters through the
  ICU root collation `und-x-icu` (so Greek, Cyrillic and other non-ASCII
  letters fold and split as in JavaScript even under the `C` locale; ICU is
  required, and Neon provides it) and collapses Unicode whitespace such as
  no-break and ideographic spaces. Values are then graded
  exact > prefix > word start > substring > fuzzy, where fuzzy means every
  query term starts a word of the value or is within an optimal string
  alignment distance (a transposition is one edit) of a word or of its
  same-length prefix: no edits under 4 characters, 1 for 4–7, 2 for 8+. It is
  plain SQL (`kernel_search_*`); generated installs use no extensions. HC
  Explore applies the same rule client-side (`apps/hc/frontend/src/explore/search-index.ts`).
- `exclude_retired: true` leaves retired lookup records out; entities have no
  retirement.
- `aggregate` accepts 0–2 group fields and 1–8 metrics: `count`,
  `count_distinct`, `sum`, `avg`, `min`, `max`, `median`, and `percentile`
  (`p` from 0 to 1). Non-count metrics require number or money-rate fields.
  Results contain `groups: [{ key: [...], metrics: [...] }]` and
  `total: { metrics: [...] }`; metric values are decimal strings or null.
  Aggregate response header: `{ as_of, units, groups, total }` (plus `other_units`
  for money bins). `units` has one entry per metric: `{ currency, period }`
  when a money metric has exactly one non-null unit among eligible rows, otherwise
  `null` (including non-money metrics and empty populations).
  Counts include rows; other metrics ignore null values. Empty `count` and
  `count_distinct` are `"0"`;
  other empty metrics are null. Reads use mainline rows at one `as_of`.
- Group fields support numbers, text, enums, booleans, dates, country, currency, and
  relations (target record identity), with null as its own group. Enum keys sort
  in declared option order for built-in and custom fields in either `group_by`
  position, with null last. Numeric keys
  use numeric equality and canonical decimal strings: `1`, `1.0`, and `1.00`
  form one group keyed by `"1"`, including custom number fields. At most 100
  result groups are allowed across both dimensions and implicit money units;
  excess groups fail with `query_rejected: group limit exceeded`.
- Numeric and money amount bins use 2–51 strictly ascending decimal-string
  edges. Intervals are left closed and right open, except the final interval
  includes its upper edge. Keys are `{ from, to }`, `"below"`, `"above"`, or null.
  Money bins require an explicit currency and period; `other_units` counts rows
  excluded because they are in another unit, not the number of distinct units.
- Money metrics append a `{ unit: { currency, period } }` key dimension for
  each distinct money metric field, in first metric occurrence order (null units
  identify absent values). Units
  never mix in a group. A money total spanning multiple units is null; use the
  separate unit groups for meaningful amounts. No conversion occurs.
- Groups sort lexicographically by the explicit grouping entries: discrete numbers
  numerically, dates chronologically, booleans false before true, text and record
  IDs by database collation, with null last. Bins sort `below`, then bins in edge
  order, then `above`, then null. For `[0,5,10]`, `[0,5)` precedes `[5,10]`.
  Appended money unit dimensions break ties deterministically by JSON key order.
- `count` and `countBy` build count metrics through the same SQL aggregate path.
  Group, bin, and metric fields participate in field authorization, and row
  grants filter before aggregation. Denied fields fail the whole query.
- For generated client submissions, we recommend 500 source records.
  Larger submissions may take longer or time out. Creating related records
  does not change the recommendation. The full batch is submitted atomically
  and must fit within the 1 MiB serialized payload limit.
- Shared PostgreSQL contexts use 10-second statement and five-second lock
  timeouts. Offset pages are deterministic for a stable dataset, not snapshots
  across separate concurrent requests.

## App-owned Server Actions

Apps write ordinary `"use server"` modules. Their exported async functions define
which mutations browsers may invoke. Generated data operations are server-side
capabilities; generating CRUD does not publish it as a browser endpoint.

Each action authenticates and authorizes its caller, parses its input, invokes or
composes generated data operations, and invalidates app-owned routes after
successful persistence. No action configuration file or binding adapter is needed.

### Feature ownership and the data boundary

Keep the single data-access boundary under `app/data/`. Add feature-specific
server-only read functions and mutation commands there when the feature defines
real data needs. Reads return minimal DTOs; mutation commands recheck scope and
resource authorization. Server Components call reads directly, while dedicated
`"use server"` modules validate browser input, delegate mutations, and revalidate
after successful persistence. Do not create separate backend or server code
roots, expose generic generated-operation getters, or import raw generated
operations from route and action modules.

## Verification

`mise run test:data-plane` creates and removes an isolated Asset Register database
on the local generated-app PostgreSQL server. It checks type/decimal round trips,
CRUD, clearing, replay conflicts, cyclic relations, bounded queries/aggregates,
rollback, history, and restricted-principal tenant/table denial.
Start that disposable server with `mise run app:local -- spend-review setup`, or configure
`DATA_PLANE_PROOF_DATABASE_URL` for an existing disposable PostgreSQL server.
If local setup cannot start `initdb` or `pg_ctl`, the task reports the executable
error; if either exits unsuccessfully, it reports the exit status and preserves
PostgreSQL's own output so the missing tool, data directory, permission, or
startup failure can be fixed before retrying.
The task sends server output to `.scratch/generated-app-postgres/server.log`,
which lets the local PostgreSQL process continue running after the setup
command exits and retains startup diagnostics for inspection.
`mise run test:data-plane` owns these generated-runtime database suites.
The Spend Review application test task runs its app suite; it does not run this
repository task. Credit database-suite CI coverage only when the run records an
actual invocation of the owning task, rather than inferring it from a passing
application job or dependency selection.

The release-upgrade suite compiles minimal test-owned v1/v2 schemas with the
current compiler and supplies the generated v1 artifact as v2's predecessor.
It checks atomic activation failure and retry across two tenants, retained
record identities and decoded history, and writes through the upgraded schema.
It does not establish compatibility between immutable historical app SQL bundles
and a newer shared client. Historical app releases remain unchanged. History
decoding requires the complete current protocol; withheld values remain unknown,
never empty or unchanged.

Compiler tests validate deterministic catalogs and named types. App action tests
verify explicit exports, per-invocation authorization, form validation, and
invalidation only after successful persistence. Spend Review app tests cover authenticated workflow composition and pagination.
Protected Preview acceptance proves persistence, concurrent decisions, and browser behavior. This proof does not provision providers, change
deployment routing, or migrate HC/Vendor callers.

Generated Next app TypeScript programs include both `app/**/__tests__/**` and
`e2e/**/*.ts`. Tests should use the same inferred selected-read shapes, accepted
form field tuples and errors, grouped-count unions, model-specific relations,
clearing, and version options as their owning feature. Do not replace these
contracts with broad mocks, ambient declarations, or test-only exclusions.

### TypeScript advisory baseline (2026-09-16)

This is an advisory local baseline, not a CI timing threshold. It uses TypeScript
7.0.2 on Darwin 24.6.0 arm64, with `--noEmit --incremental false
--extendedDiagnostics`; three sequential runs used the same installed workspace
and process environment. `check` and `total` report median seconds with the
three-run range; file, type, and instantiation counts were stable.

| Project                                        | Files |  Types | Instantiations |       Memory median (range) |  Check median (range) |  Total median (range) |
| ---------------------------------------------- | ----: | -----: | -------------: | --------------------------: | --------------------: | --------------------: |
| `packages/generated-app-runtime/tsconfig.json` |   295 | 39,300 |         53,702 | 115,639K (115,632–115,641K) | 0.069s (0.068–0.074s) | 0.111s (0.109–0.114s) |
| `apps/spend-review/tsconfig.json`              |   916 | 49,193 |         66,552 | 217,237K (217,208–217,261K) | 0.090s (0.086–0.105s) | 0.167s (0.161–0.181s) |

Use the named repository task to print diagnostics for one project. To reproduce
the three-run advisory measurement above, the caller runs the task three times;
no timing threshold is enforced:

```sh
mise run check:types-diagnostics -- packages/generated-app-runtime/tsconfig.json
```

## Form errors

- Form actions may return browser-safe `FormError` values for
  expected validation, conflict, constraint, not-found, or forbidden results.
  Use `import type` from `@/schema` for these types. Use
  `model.toFormError(error, { fields: ["fieldName"] })` with an exact writable
  field tuple; an undefined result is unexpected and must be rethrown. Never
  classify `Error.message` or serialize raw database diagnostics.
  A mapped constraint violation adds `constraintViolation` with the declared
  `constraintId` and a sorted `fieldIds` array of affected fields from the
  form's writable allowlist. Treat these schema IDs as a set. `fieldErrors`
  uses form field names. For relation path violations on a watched model, both
  refer to that model's fields.
  A `unique_field_conflict` maps to a `conflict` on its one field when that
  field is `is_unique`, or on every selected member when its fields are exactly
  one of the model's declared `unique_together` sets (generated model metadata
  carries `unique_together` only when declared); any other combination stays
  undefined.
- Use ordinary React `useActionState` in a small feature-owned client leaf for
  interactive forms. Keep authorization and persistence on the server, keep
  revalidation after successful persistence and outside error mapping catches,
  and preserve the existing atomic/idempotent operation flow.

Declared CHECK errors use compiler-owned physical table and constraint identities,
with referenced fields derived from the typed constraint expression. Each checked
release emits one immutable catalog per app and base schema version. Its bundle
binds the compiler-owned app and customer context transaction-locally before
writing the protected source. Authorized tenant installations share this definition
and retain separate tenant-scoped snapshots. A new installer prepare requires
that source for its base schema version; an empty
catalog is present and valid. Active source-less historical revisions remain
usable, but their CHECK failures stay generic database errors. Active schema
revisions retain their own catalog snapshot, including after tenant extensions;
unknown constraints remain unexpected errors. This metadata is generated
automatically and adds no app configuration.

## Transaction retries

Generated PostgreSQL transactions replay only aborted serialization failures
(SQLSTATE `40001`), preserving the same request and idempotency key. A transaction
callback must contain only database work; send notifications and other outward
effects after commit. Three immediate retries allow the kernel to reevaluate
version preconditions after a concurrent winner commits. Continuing contention
returns `serialization_retry_required`; the caller may retry the same request.
This bounds work within one request and does not limit subsequent recovery.

## Working sessions

Generated operations expose `workSessions`, a typed platform client for
`kernel_work_session`. It supports create/duplicate/get/list, layout and scope
updates, pin/archive/unarchive, staging and unstaging, source discard, rules
and parameter changes, threads/messages/proposals, and human Save. Edits
(`stage`, `unstage`, `discard_source`, `discard_turn`, `update`) are
last-write-wins and include only `session_id`; the client refuses one that
names `expected_revision` or `request_id`. Every other mutation includes
`session_id`, `expected_revision` and `request_id`; create and duplicate
supply a caller-retained UUID and revision zero. Mutations
answer with the new `revision` and only what they touched (`entries`,
`removed`) or produced (`session_id`, `thread`, `message`, `proposal`, `rule`
and `overlaps`, `change_set`); only `get` returns the session. A replay answers
in the same shape from current state without repeating its effect. Reads and
retries always use the current trusted actor and current data grants.

`QueryInput.work: { sessionId }` selects the session's overlay for list, count
and aggregate reads. Its query date must equal the session's current `as_of`.
A session is working state, not a generated business model; incomplete form
text remains local until it parses into a typed staged value. A scenario is a
duplicated session.

A staged change uses compiler model/field IDs and tagged kernel values. The
server captures its first baseline and canonical version. Session reads mark
changed bases stale and expose the current version for explicit confirmation.
Save supplies the expected revision of the overlay the user saw and any
confirmed stale current versions; pull and dismiss likewise rely on the
expected revision. Save always writes one draft change set (an approver
publishes it through draft approval), returns its receipt and clears the
overlay. A confirmed all-gone Save clears the
overlay, performs no canonical write, and returns `change_set: null`. Human Save and agent submission are separate operations. Both enforce
the current policy and leave staged work intact on refusal. Entries and proposals record trusted author
principal and kind separately from owner and source. Humans and agents change
any staged entry; an entry an agent overwrites keeps the human's value as
`replaced` for Restore, and an agent never unstages a person's entry. Rules (`WorkRule`) are
derived expressions (`DerivedExpr` with `parameter` references) for a
`value` and an optional boolean `condition`, with typed parameters.

The earlier per-record working-drafts proposal is retired. This interface adds no form editor, canvas UI, MCP tools or app
workflow.

## Atomic source identity resolution

`@autograph/generated-app-runtime/source` composes generic source identity
resolution with ordinary generated apply. `kernel_resolve_source_identities`
locks source references and canonical subjects, resolves relation references,
and returns an ordinary apply request. It creates no records or receipts.
The caller holds the same database transaction through `kernel_apply_change_set`,
which remains the sole lifecycle, authorization, audit and idempotency authority.
Resolver output is server-only and never a UI DTO. Provider normalization and
recipe/field selection remain outside the kernel.

This internal resolver has a separate 100-entry request limit. The public
generated client and `arrusted/import/server` do not use this resolver.

Source identity evidence is reserved to administrator-provisioned `service`
actors. Human memberships cannot seed the source index or elevate themselves.
The resolver also supports a write-less exact replay lookup using a SHA-256
digest of the authenticated input. It verifies current scope, membership and
field/record/relation permissions before returning the saved request; ordinary
apply authorizes it again. A miss returns null without inventing a receipt.
This lets integrations retry committed deliveries without downloading expiring
URL payloads. Changed authenticated input conflicts with the prior receipt.

For a cutover from a native ingestion writer, an explicit legacy receipt lookup
may supply complete normalized writes. The resolver accepts an existing
mainline receipt only when its source, payload provenance and submitted values
match, under the current service membership and policy. It returns the receipt
identity without executing the old actor's request. An explicit same-day mode
likewise returns a prior receipt only for an unchanged complete batch; changed,
mixed, or partial batches fail. Callers that use a maintenance fence hold their
application's transaction lock until the receipt check and apply finish.

### Authenticated apps without business roles

An app may omit schema authorization and still require authenticated app access.
The host can select explicit app admission through the server data context's
`actorBinding` with `role: null` and a current positive `fenceGeneration` for
the exact app, organization and actor. PostgreSQL checks the matching active
`kernel_actor_access` row under the restricted runtime principal on every
transaction. A request selecting a named role requires that role's ordinary
grant and membership.
Activating a schema with named roles closes existing role-free database admissions
in the same transaction, including access to work-session headers. It retains their
fence tombstones, so an old grant cannot restore them. Installing an already-active
named policy reconciles admissions left by older installers. Preparing an inactive
revision does not change current admission.
