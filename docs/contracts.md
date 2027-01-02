# Contracts

The root `app/` starter and apps made with `arrusted create` are single
deployments. Passages about HC, Vendor, Builder, the Gateway or managed
Production signup describe an earlier multi-app platform and do not apply to
them. For setup, use the [starter guide](../app/README.md) and
[package guide](../packages/arrusted/arrusted/README.md). For what a connected
agent may do, see [agent sign-in](#mcp-agent-sign-in-oauth-grants) and
[connected staging and submission](#connected-staging-and-submission).

The target ownership model
records the selected Auth, app, resource, and versioned-interface boundaries.
It keeps Arrusted app code and schemas on one Git main while adopting independent
app databases through protected provisioning. A clean synthetic Neon baseline
is a separate provider resource; existing Production main is not reset.
Current runtime behavior and the distinct
hosted evidence predicates remain defined below.

HC and Vendor emit a private `service-database-binding` runtime-log observation
once per process and selected connection kind (`runtime`, `initialization`, or
HC `schema-admin`). It reads built-in identity functions through the connection
already selected by the application, after its session configuration, in a
short read-only transaction that rolls back. The event contains the selected
environment key, deployment/environment metadata when available, timestamp,
and SHA-256 fingerprints of the configured host/database/login and observed
SQL database, login, effective role, schema, search path and optional Neon
identity settings. It contains no URL, credentials, customer scope, request
body, or raw resource names. Failure emits only `observation-unavailable` and
preserves the application result. There is no new HTTP route or grant.
(The legacy hosted HC/Vendor binding observation runbook has been removed.)

## Generated application implementation contract

Framework versions are exact root-catalog pins referenced by generated app
manifests through `catalog:`. New Builder builds resolve stable targets once per
accepted plan; ordinary app edits preserve versions and explicit upgrades carry
concrete framework targets through retries. `repository:upgrade-framework`
updates central framework pins and the package-manager-generated lockfile only,
restoring both on installation failure. Builder reviews the workspace-wide
shared dependency impact separately from its app-owned migration. Generation
and upgrade never fabricate product behavior or replace existing app source.

The current repository creation interface is `mise run create:app [app-id]`.
An optional AppSpec Markdown file is a copied product-intent snapshot, not a
schema or executable workflow contract. An optional app-owned CUE file selects
the compiled PostgreSQL backend. The checked CUE manifest and domain catalog
are logical schema inputs; Rust validates, lowers, and verifies immutable
release artifacts; the installed, hash-pinned PostgreSQL functions are the
request-time data authority. Generated TypeScript operations expose that
authority to server-only application code. App Server Actions own workflow,
authentication context, and browser-safe disclosure. The exact compiler input
surface and current runtime capabilities are in [the schema compiler
contract](schema-compiler.md) and [generated data operations](generated-data-operations.md).

Supported manifest members must survive normalization in their documented
destination: persisted schema, compiler-only extras, or optional app client
metadata. Unknown members at typed boundaries fail compilation. Typed
`agents` (`#AgentManifest`) and `connectors` (`#ConnectorManifest`) arrays are
preserved in app client metadata, validated at compile time (unique `id`,
non-empty `label`, optional `role` checked against declared authorization
roles, no unknown fields), and reconciled by `migrate` into
`kernel_actor_membership` bindings (`actor_kind = 'agent'` and `'service'`,
with removals gated by `--allow-retire`); their presence does not generate
provider integrations, agent execution, or authorization policies. They are not
a way to extend the compiler's schema vocabulary. App generation does not accept arbitrary
routes, Rust services, raw SQL, lifecycle overrides, or deployment instructions.
The optional integrations installer may compose platform-maintained webhook,
notification, setup and supported sync handlers through thin generated wiring.
This is a fixed capability boundary, not permission to generate arbitrary REST
backends. CUE owns domain schema and authorization; executable app-owned typed
integration definitions select supported recipes and bind generated fields.
Apps that do not select this capability receive none of its runtime wiring.

### Application discovery and isolated runtime

`mise run app:describe <app>` returns the versioned, source-derived identity,
backend, immutable selected release, declared roles, runtime binding, route and
validation commands. Route discovery is a capability observation; it does not
prove authenticated response behavior. Builder must author app-owned CUE and
business rules from accepted requirements, including explicit role policy.
The optional app-owned `package.json` `autograph.deployment` declaration supplies
`deployment.framework`, `deployment.sourceFilesOutsideRootDirectory`, and optional
`deployment.buildCommand` when present; `app.workspacePath` remains the source-derived
deployment root.

`mise run app:runtime <plan|prepare|verify|installed|resume-installed|cleanup> <app> <local|preview>`
owns isolated validation resources. `installed` reads the existing local
checkpoint without starting its database; `resume-installed` starts only the
recorded existing local PostgreSQL cluster and then returns its installed
identity. It never initializes or replaces the data directory. The private state is checkpointed before
provisioning and contains installer credentials, restricted runtime credentials
and fixture sessions outside the checkout. Public output is sanitized. Preparation
creates separate app and Auth databases, restricted principals, two tenants,
two real identities per role per tenant, or two explicitly admitted identities
per tenant when the checked app has no business roles, and one authenticated
organization member per tenant without app admission or kernel membership. The private
browser identity manifest represents that member with no app roles. With `APP_RUNTIME_CONTEXT_DIR`, a single
version-2 protected context checkpoint owns shared Auth, origin, credentials,
fixture actors and app installation references; each app retains its own database
and runtime principal. The public plan remains version 1 with optional
`authScope: "context"` and `authPrincipal`. Legacy per-app journals and
`APP_RUNTIME_STATE_DIR` remain supported and cannot be combined with context
mode. The context lock serializes preparation, verification and cleanup. A
second app preserves existing accounts, passwords, signing keys and sessions;
access still requires explicit per-app assignments and kernel membership.
Apps in one validation context share its Auth runtime principal and credential;
this is a trusted first-party synthetic realm. App assignments enforce application
access, while separate app databases/principals enforce the app-data boundary.
The shared Auth credential does not isolate malicious sibling application code.
App cleanup removes only its grants/database/principal and reference; Auth and
its local cluster remain until the last recorded app is cleaned. Interrupted
preparation retains its reference and original resources for explicit recovery.
Preparation installs the exact checked release
and creates both Auth assignments and database actor memberships for named-role
actors. Intentionally roleless local apps use positive-generation Auth
`app_actor_access` and database `kernel_actor_access` instead, without inventing a
business role. Their identity manifests distinguish `access: "admitted"` from the
`access: "unassigned"` negative actor even though both have `role: null`. Legacy
null-role entries without that discriminator remain unassigned. The local Auth
reader uses the journal-owned `PLATFORM_LOCAL_APP_ACCESS` workspace/resource
binding, restricted loopback connection and local TLS policy; it cannot select a
managed Production realm. Application processes cannot write admission rows.
Prepared local task launches omit inherited managed-realm, Production identity,
Auth resource and deployment-profile selectors before applying the saved local
environment. Explicit saved conflicts still fail Auth validation; nonlocal
launches and direct Auth parsing retain their existing authority checks.
Runtime verification rejects table or column mutation privileges on operator-owned
admission and invitation records. Local active-release verification uses the
fixture actor's positive admission or named-role membership fence; adding named
roles retains the principal's existing actor-binding requirement and resources.
Preparation reuses matching positive fences, and refuses revoked or conflicting
Auth/database grants rather than reactivating them. The unassigned member has
neither admission nor membership. Admission does not add a global record-owner
policy: applications own any private-per-actor filtering and write authorization. Verification
checks active release identity and resource authority; application behavior stays
unassessed until authenticated app tests execute. Cleanup checks ownership of
all resources before deleting any resource. Preview preparation requires an
approved isolated provider endpoint; it cannot provision Production.

`app:runtime run` injects the protected runtime environment only into declared
app development/browser tasks or the repository app validation tasks. Installer
credentials never enter application processes. CUE source and the selected
release are packaged by the generated Next config; historical releases remain
immutable and are excluded from runtime tracing. Provider adapters own hosted
binding and readback, while native Git delivery and operator activation retain
their existing boundaries.

### Evidence classes

Evidence is scoped to the exact source and release artifact under test. Each
class has its own predicate; passing an earlier class does not imply a later
one.

| Class      | Required evidence                                                                                                                                                                                        | Claim permitted                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Local      | Source digest, checked release checksums, successful compiler/app checks, and exercised local PostgreSQL or browser behavior for the named workflow                                                      | That workflow works with the tested local inputs and environment                                   |
| CI         | Passing applicable checks at the exact commit and artifact digest. PR checks cover quality and directly changed apps; affected main CI separately covers PostgreSQL parity and other specialized suites. | The named checks passed for the observed commit; PR success alone does not establish post-merge CI |
| Preview    | Provider read-back of the exact native Preview deployment and release, protected Gateway ingress, bound auth/tenant scope, and exercised workflow or readiness receipts on that deployment               | The named protected Preview path worked at the observed deployment                                 |
| Production | Provider read-back of the active Production deployment and route, exact release identity, authorized activation, and exercised read-only health/workflow proof with its receipt                          | The named Production path was observed at that deployment and time                                 |

For source-only app PRs, CI may reuse the checked release when schema, release,
compiler, runtime and global compilation inputs are unchanged in the PR
comparison. Reuse still verifies the CUE source hash, app identity and every
release member checksum. Changed or unknown compilation inputs retain schema
compilation; the default local application lifecycle continues to compile.

A policy check, fixture, dry run, pending check, or `not-run-*` receipt does not
count as hosted proof. Documentation and local or CI results alone cannot
establish Preview or Production behavior. Provider-owned deployment and
activation remain separate from repository validation and application creation.

Generated Next apps serve the root implementation at their registered
`/<app-id>` route through an editable `app/<app-id>/page.tsx` entry. The Gateway
forwards the registered pathname to Next. An app may provide its own page at
that route. For a CUE-backed app, resolve authenticated app scope inside the
feature's Suspense boundary. The shared server foundation exposes session-only
`getAppSession()` and operation-bearing `app/data` DAL functions. Both use the
existing authenticated app guard, and operations retain their
per-invocation and per-operation authorization and checked-release protections.
The generated scaffold does not mount a schema GET endpoint. An app that opts
into semantic Production proof may provide its optional authenticated release
receipt; the read-only proof uses it to verify installed-versus-packaged release
identity. This endpoint is not product data access, page authorization, or
activation authority. Product Server Components read through server-only app data functions;
client-triggered mutations use app-owned Server Actions that validate input,
authorize each invocation and revalidate affected routes after persistence.
Both call generated PostgreSQL operations directly, without self-directed HTTP.
Builder supplies the product page and actions in the same build. Product
acceptance requires evidence from the implemented workflow.

Generated app behavior acceptance relies on
the local authenticated fixture, independent readback, process-restart predicate
and portable assertion result consumed by acceptance reporting. Missing
behavior fails; absent infrastructure blocks; unexercised behavior stays
unassessed. A reference-app fixture run is not public Builder generation proof.

### Local repair and hosted validation

For a concrete failure, reproduce it locally when feasible through the real
serialization, command or request path with controlled test-owned inputs. Use
the observed failure to make the smallest functional repair and add focused
regressions before another hosted cycle. Preserve credential, tenant-isolation,
approval and cancellation boundaries; local fixtures do not authorize hosted
effects.

Once the integrated change is ready, run applicable local validation once.
Reuse valid evidence for unchanged behavior and inputs; repeat checks when a
change, failure or unresolved concern warrants it. Exact-head CI owns broad
deterministic checks. Hosted validation establishes actual provider credentials
and bindings, native deployment, and authenticated acceptance separately from
local and CI results.

If the failure is hosted-only or local reproduction is impractical, state the
evidence gap and use a targeted diagnostic deployment. This policy does not
require exhaustive local proof, add a generated-app test or release gate, or
change provider-owned activation.

## Repository validation ownership

`.config/konsistent.json` is the source of truth for syntax-local structural
filesystem and TypeScript import/export conventions. The repository's custom
validators own only semantics that require workspace resolution, generated
artifact comparison, package metadata, JSON/TOML parsing, Rust inspection,
deployment topology, or security-specific analysis. A rule moves between these
owners atomically with its positive and negative proof; the prior implementation
is removed rather than retained as a compatibility check.

## TypeScript configuration ownership

`@autograph/typescript-config` owns reusable compiler presets (`base`, `nextjs`,
and `vitest`). Root `tsconfig.json` owns only root TypeScript files, the root directory,
and only the generic `@/*` rule. Its `include` keeps root type checks scoped to
root files; TypeScript's default would select files throughout the workspace.
`${configDir}` resolves the alias to each extending project's directory.
`.config/typescript/workspace-paths.json` owns
the shared source aliases used by apps, packages, and repository tooling. The
generated Next app template extends it, so new apps start with the same source
aliases and an app-local `@/*` rule. Capability packages
such as `@autograph/canvas` and `@autograph/canvas-host` resolve through declared dependencies and
package exports. HC and Vendor use the shared alias map for legacy shared source
imports, including generated data runtime code. The shared map contains no
app-owned client aliases. The Next preset owns the standard app file patterns
using `${configDir}`; projects with different file sets own their selections
and deliberate overrides. `.config/typescript/domain-lib.json` owns the shared
file patterns for domain libraries while inheriting the package test preset.
TypeScript replaces a `paths` map rather than merging its entries, so the
shared map repeats `@/*` alongside its source aliases. A project that defines
`paths` must also restate any shared aliases it still uses.
Vercel repository scripts own their file list in
`.config/mise/scripts/vercel/tsconfig.json`.
The shared Next defaults provide `@/*` resolution for both Next bundlers,
matching TypeScript and Vite when they read `${configDir}`. Next also reads the
shared source alias map for both bundlers because its build does not resolve
those aliases from the inherited TypeScript config.
Declaration build configs copied into standalone package candidates remain
self-contained.

## Agent stream compatibility

`AgentPhase` includes `searching`, `drafting`, `checking`, `repairing`, and the
dormant `out_of_budget` value. Additive-only v1 readers retain
`out_of_budget` for rolling-deployment compatibility with older runtimes;
current runtimes do not emit it.

## Controlled composition state

Trusted `RecordDetailPanel` callers own the active tab. They supply
`activeTabId` and apply each opaque ID from `onTabChange`.

Serializable `record_detail` specs supply `tabs` and `tabSections` (each section
references a configured tab; tabs with no matching section remain valid empty
tabs), and the registry owns local tab selection. Plain `sections` and tabbed
content are mutually exclusive.

## Authoring And Compilation

**Implementation state:** the checked-in compiler normalizes the manifest AST
and emits deterministic schema, installation, migration, and generated
PostgreSQL runtime artifacts. PostgreSQL is the sole generic kernel runtime;
the legacy Rust PostgreSQL storage engine (`db.rs` / `facade.rs`) has been
retired and `packages/kernel` is a pure-Rust contract and validation crate.
Direct substrate DML and dual runtime authority are prohibited.

**Decision:** an app-owned manifest is the source for logical schema,
constraints, seeds, and generated read metadata. CUE is the first external
authoring frontend. The Rust compiler validates and normalizes that input into
the internal kernel schema and deterministic PostgreSQL artifacts.

The manifest is richer than the persisted `Schema` DTO because it also carries
inverse relations, authoritative and advisory constraints, typed derived fields,
and seed change-set templates. Every authored property must be consumed by
normalization, SQL generation, seed generation, or client generation, or fail
with a structured compiler error. Unsupported properties remain blocking
coverage gaps; silently dropping catalog metadata is forbidden.

A constraint with `authority: "advisory"` is recorded as metadata and listed as
a gap in the compiler's coverage report. PostgreSQL does not evaluate it, so a
write that breaks it succeeds. Use `authority: "authoritative"` for a rule that
must hold.

Compiler expressions use typed literals and field references, presence and
absence, boolean composition, cardinality, comparisons, set membership, and
compiler-owned conversions. Raw SQL is not accepted as manifest input.
An authoritative `text_starts_with` constraint accepts a non-empty literal
prefix for a text field. Generated PostgreSQL enforces it case-sensitively for
entity and lookup writes; SQL pattern characters have no special meaning.
Unknown expression kinds, extra SQL properties, empty prefixes, and non-text
fields fail compilation. Generated clients expose the referenced field ID from
the same validated AST.

A `non_overlapping_intervals` constraint is a cross-record expression.
It names a required date `start` field, a distinct date `end` field and one or
more `subjects` field sets on an entity model. Two live mainline rows (stage
`mainline`, open version, not tombstoned) whose values for every field of one
subject set are present and equal must not have overlapping inclusive
`[start, end]` date intervals; an absent `end` is open. Two intervals overlap
when the later start is on or before the earlier end, so a successor that
starts the day after another's `end` is adjacent and one that starts on that
`end` overlaps. A one-day interval has `start = end`; one whose `end` precedes
its `start` covers no date. It is valid only as a root expression. Nesting it,
using it on a lookup model, an optional `start`, a non-date bound, or a list,
JSON or money-rate subject fails compilation; `end` may be optional. It lowers to a `non_overlapping_intervals`
entry in the revision's constraint catalog, not to a CHECK. Generated mainline
apply and dry-run, draft approval and revert evaluate it after the planned
state is complete. Writers to a constrained model first take a per-tenant,
per-model transaction lock, before their canonical row locks. Because that lock
only protects writers that re-read committed rows after waiting, these writes,
draft approval, revert, installer readiness and activation must run under READ
COMMITTED; REPEATABLE READ and SERIALIZABLE fail closed with
`interval_rule_requires_read_committed`. Installer readiness
and app-base and tenant-overlay activation reject existing overlapping live rows. A violation is a
`constraint_violation` whose message is built from the constraint, model and
field labels. Its first detail (`path: "interval"`) repeats that message,
followed by the usual `model`, `constraint` and `field` IDs and a `record`
detail naming the conflicting record.

A `relation_paths_equal` constraint is a cross-record expression on an entity
model that names two or more distinct relation paths (`paths: [[...], [...]]`,
1 to 8 segments each) resolving to the same comparable single-column field type
(and, for relation leaves, the same `target_model`). Every intermediate segment
must be an active `relation` field targeting an entity model; nesting it,
declaring it on a lookup model, repeating a path, or using a list, JSON, or
money-rate leaf fails compilation. It lowers to a `relation_paths_equal` entry
in the revision's constraint catalog (not a row CHECK) recording the resolved
paths and every participating `watched_models` id. A live root row violates the
rule when two paths both resolve to non-null values that are not equal; rows
where any hop or leaf along a path is null are unconstrained (use
`required: true` on path fields to forbid nulls). Generated mainline apply and
dry-run, draft approval, and revert evaluate the rule after all writes in the
change set are complete, so a combined change set that moves both sides
together passes. Mainline writes, draft approval, and revert touching any
watched model acquire a per-tenant, per-constraint advisory transaction lock in
sorted constraint-id order before canonical subject locks and require READ
COMMITTED (`relation_path_rule_requires_read_committed`). Installer readiness
and activation reject existing violating live rows. Violations return
`constraint_violation` with the constraint's declared `message` (or a default
from `label`) and `model`, `constraint`, `field` (root path segments), and
`record` details; `toFormError` maps the violation to the root model's
referenced fields or to a watched model's path fields using the constraint's
declared `message`.

Inverse relations are generated read surfaces over authoritative scalar
relations. They do not create arrays or duplicate persisted relationship state.
Reusable catalog `is_multi_value` properties lower to read-only inverse
relations by resolving exactly one authoritative scalar child edge; missing or
ambiguous edges fail compilation. Explicit app-authored `many_relations` (on both lookup and entity models) are
stored as ordered, deduplicated target record-ID arrays in the version row's
`many_relations jsonb` column (`relation_list` replace/clear mutations). Targets
are validated for existence, liveness, and authorization on mainline apply,
draft approval, and revert; `kernel_data_query` supports `contains` membership
filtering in `where` on `many_relations`, while reverse projection tables and
`inverse_relations` over `many_relations` are out of scope. Associations that
carry their own fields, require pair uniqueness (`unique_together`), or need
independent per-edge history use explicit join entity models.
Derived fields lower to fixed, app-origin derived custom-field definitions in
the runtime schema, the single runtime representation shared with
tenant-authored derived fields, and are never accepted as persisted write
values. The generated runtime evaluates them over each read image; the
compiler validates the same AST with the same rules and error codes.
Runtime-evaluated forms are `field` (a declared, custom, or other derived field
of the same model, expanded with cycles rejected), `literal` (text, number,
bool, date, datetime), `coalesce`, `concat`, `add`, `subtract`, `multiply`,
`divide`, `normalize_money_rate`, `compare` (`eq`/`not_eq` on matching text,
number, bool, date, datetime or money; ordering on number, date, datetime or
money) yielding bool, `if` (bool condition, branches of one type; a null
condition takes `else`), `min`/`max`/`clamp` on matching number or money
(`clamp(x, lo, hi)` is `max(lo, min(x, hi))`), and `relation_field`, which reads
an active stored (not derived) field of the record related through an active
declared relation. The related value is read through an authorized query of
the related model, so field and record grants apply to it; an empty relation
or unreadable related record is null. `parameter` is valid only in working-session
rules and `inverse_aggregate` remains unsupported; derived fields reject both
with `unsupported_derived_expression`. Expanded expressions are bounded to 256 nodes and depth 32.
Any null operand yields null, as does division by zero; `coalesce` returns its
first non-null operand. Number addition, subtraction and multiplication are
exact; division is exact when the quotient terminates and otherwise rounds to 28
significant digits, half-even. Money adds, subtracts, compares and bounds only
within one currency and period (otherwise null), scales by a number, divides by
money of the same currency and period into a number (a ratio such as a
compa-ratio; otherwise null), and `normalize_money_rate`
converts periods through 2080 hours, 260 days, 52 weeks, or 12 months per year.

Seed change-set templates are deterministic, artifact-scoped data operations.
They preserve ordinary audit, idempotency, tenant, relation, and row-version
rules and become visible only when their effective artifact activates. A seed
write may address an existing `record_key` or declare a deterministic
`new_record_id`, but never both. Its change type is optional because installer
seeds may intentionally use the generic apply contract without claiming an app
workflow action.

`arrusted migrate` and `installGeneratedAppRuntime` install the schema without
applying seeds. `setupGeneratedAppLocal` from `arrusted/server` applies them for
local demo data.

When a manifest omits `authorization`, `arrusted compile` warns by default.
Setting `acknowledge_no_authorization: true` in the manifest silences that
warning only. The compiler records this as a diagnostic preference outside
the kernel schema. A declared policy and its diagnostics always take precedence.

The checked compiler artifact is lossless. It retains the normalized kernel
schema together with constraints, inverse and multi-value relations, derived
fields, metadata, and seed templates. Runtime-specific projections may omit
compiler-only metadata only when they are generated from, and checksummed
against, that complete artifact.

## Schema Lifecycle

**Decision:** app schema is the root contract the kernel stores, validates, materializes, and uses for generated clients.

Lifecycle:

1. An app authors a base schema in app-owned CUE, optionally selecting
   declarative schema blocks exported from `packages/domain-libs/`.
2. Customer extensions are expressed as overlays that may add optional fields, labels, import mappings, and app-owned configuration.
3. The app submits an effective schema revision for one `(app_id, customer_id)` pair.
4. The kernel validates the full logical schema.
5. The kernel stores the accepted revision in `schema_revision`.
6. The kernel materializes or validates Postgres DDL for that revision.
7. Generated TypeScript clients and types are produced from the normalized
   compiler contract and stored schema revision.
8. Runtime apply/read paths resolve against the active `(app_id, customer_id)` schema revision.

"Materialization" here means generating typed Postgres DDL (`<model>_record` and `<model>_version` tables with one column per declared field) once per schema apply. It is not row-level denormalization. After the DDL exists, all reads are normal SQL queries against typed columns; there is no decoder, no projection out of EAV cells, and no per-read materialization step.

Schema retirement and record tombstones retain physical and historical data.
Physical erasure is outside app manifests, generated operations, and ordinary
tenant-schema administration. No retention authority exists yet; separate
authorization, provider-evidence, and irreversible-history gates must be
resolved before any privileged implementation is proposed.

A native HC or Vendor deployment compiles the app-owned Rust source
with the pinned toolchain. Its build hook does not query Auth, receive database
installer credentials, or materialize tenant schema. A successful native
deployment therefore does not establish that any tenant is installed or ready.

The protected operator owns approved schema installation and tenant activation
for the exact authorized targets. Installation failures fail that operator
operation. Until the approved release is installed and read back for a tenant,
its database-backed APIs remain unready; deployment completion alone is not
evidence of installation or activation.

The Vendor local/development materialization command accepts
`PLATFORM_VENDOR_CUSTOMER_IDS` as a comma- or newline-separated customer set
and applies each unique customer in order. The generated artifact customer is
the fallback only when neither the plural nor singular setting is configured.
Hosted installation targets are fixed in the protected operator's approved
plan; native Vercel builds do not discover customers or perform installation.

Approved Vendor installation consumes the exact checked `sql-bundle.sql`
through the protected operator's direct initializer connection. It reads the
companion release manifest only to bind the compiled schema,
materialization-plan, transition-contract, and installer checksum hashes, then
invokes the generated prepare, readiness, and activation API with the
artifact's seed templates. No Rust schema materializer or seed-template to
`ApplyChangeSet` adapter participates in that production path. The bundle owns
the candidate seed ledger, defaults-once behavior, forced RLS, baseline role
grants, and drift checks. The same protected release-bundle effect grants and
reads back SELECT on Vendor's three tenant-scoped readiness metadata tables and
EXECUTE on their row-policy scope check for the generated runtime capability;
forced RLS still requires the exact tenant binding. A failed bundle install,
preparation, or activation leaves the previous active revision unchanged.

Stored shape:

```sql
schema_revision (
  id bigserial primary key,
  app_id text not null,
  customer_id text not null,
  version text not null,
  base_schema jsonb not null,
  customer_overlay jsonb not null default '{}',
  schema jsonb not null,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  schema_hash text,
  materialization_source text,
  materialization_git_sha text,
  materialization_vercel_deployment_id text,
  materialization_vercel_environment text,
  materialization_vercel_git_ref text,
  materialized_at timestamptz,
  unique (app_id, customer_id, version)
)

schema_activation_head (
  app_id text not null,
  customer_id text not null,
  base_schema_version text not null,
  advanced_at timestamptz not null default now(),
  primary key (app_id, customer_id)
)
```

Only one active revision per `(app_id, customer_id)` is visible to ordinary writes. Submitting a new accepted revision deactivates the prior active revision for that scope in the same transaction. Schema apply is transactional: a failed materialization cannot leave partial model tables behind.

`schema_activation_head` is created only when an app uses guarded
materialization to declare a forward-only base-schema transition. Today the
Rust reference accepts an app-owned transaction closure. The compiled target
replaces that closure with compiler-owned typed predecessor, catalog, data
assertion, and record-retirement steps; arbitrary app SQL or procedural hooks
are forbidden. The generated transaction holds the tenant's schema-activation
writer lock, checks the expected active artifact, executes the declared plan,
then advances the head and activates the new revision atomically. Guarded
preflight runs the same plan in validation-only mode without advancing the
head, creating a revision, or applying DDL. Once a head exists, ordinary materialization may validate
or reactivate only revisions whose persisted `base_schema.version` equals that
head. A later base-schema transition must use the guarded path to advance it.
Customer overlay revisions remain legal because their revision version changes
while their persisted base-schema version remains the head version.

The generated `kernel_read_runtime_release_observability` entrypoint exposes a
runtime-capability-authorized snapshot for one `(app_id, customer_id)` pair. It
reads checked artifact identities, the active base/effective revision, the
preparation/readiness ledger, tenant activation-lock waiters, and a current
expected-hash comparison. It cannot prepare, repair, or activate a release.
Readiness records completed phases only after all phases pass; partial external
backfill progress and actual failed activation attempts remain installer
receipts. The snapshot labels unmeasured physical drift as such rather than
claiming catalog validation from stored metadata.

The compiled API does not preserve the Rust closure type as a compatibility
surface. A guard is a versioned list of compiler-owned typed assertions in the
materialization plan. The installer evaluates those assertions in the same
transaction as the expected-hash activation compare-and-swap. Unsupported
closure behavior has no raw-SQL escape hatch and fails compilation until a
typed assertion is added to the compiler contract.

A release's compiler-generated transition contract is an immutable closure of
exact checked predecessor schemas, including checked historical artifacts for
a still-supported cutover. Before preparation can create or activate a new
base revision, the generated installer compares the active base schema against
that closure after applying the runtime customer scope. An unknown version or
any shape mutation fails the transition; application Rust cannot widen this
set.

For a new checked release adding one optional app-owned text field, the
compiler can include an exact predecessor in its hashed operation manifest
and generated data bindings. The runtime matches the predecessor artifact
hash and full schema in the authenticated tenant, with only the customer ID
scoped to that tenant. While the predecessor is active, existing-field reads
and writes continue and the added field reads as null. Requests that filter,
sort, aggregate, or write through the added field need its schema installed.
This runtime compatibility does not install a schema or select a deployment.

The allowed state is an active revision at the tenant's head, including a
runtime overlay derived from that base. The forbidden state is activation of a
revision derived from any other base version. Postgres enforces this with a
tenant-scoped trigger on `schema_revision`; the kernel repairs the trigger on
guarded materialization and validates its table, function, trigger, and RLS
contracts. The trigger must have no `WHEN` predicate, and no other `BEFORE ROW`
trigger may handle revision inserts or updates because one could rewrite the
row after the activation-head check. Consequently a binary that predates the head cannot reactivate its
older base schema: its activation transaction fails and rolls back. Both the
head table and schema revisions use forced `(app_id, customer_id)` RLS.

Postgres schema and catalog access follows one global lock order. A
client-owned materialization first completes a short query-role bootstrap
transaction: it acquires the global `kernel_query` advisory lock, creates the
role when absent, and releases the lock before any materialization transaction
or schema-catalog access begins. The materialization transaction then acquires
its Postgres-schema-scoped coordinator lock and tenant activation writer lock
before reading schema relations or catalogs. Schema validation/preflight takes
the corresponding activation reader lock before those reads. Every ordinary
kernel-owned tenant transaction likewise takes the activation reader before
tenant settings or relation access; caller-owned apply takes it at that API
boundary before idempotency, temporary-view cleanup, or schema-relation access.
Because its public database parameter also accepts an autocommit client, that
boundary first verifies a transaction-local probe survives across statements;
an autocommit call is rejected before activation or relation work instead of
allowing its transaction-scoped reader lock to expire after one statement.
The only pre-activation relation read is the client-owned exact-replay probe
described below, whose short transaction finishes and releases its relation
locks instead of later waiting for activation. Materialization's schema-local
query-role grants do not reacquire the global role lock. This ordering forbids
both advisory-after-catalog and activation-after-relation lock inversions.

The global query-role critical section covers only role existence, not DDL,
grants, catalog snapshots, or contract validation. Independent Postgres schemas
therefore remain concurrent after that short bootstrap; each schema's
coordinator continues to serialize only its own shared substrate DDL. Within a
materialization transaction, declared table advisory locks are acquired in one
deterministically ordered batch. After creating or repairing physical storage,
the kernel loads a fresh Postgres catalog snapshot and validates the complete
contract in memory. That snapshot uses at most six set-based catalog queries
for relations and sequences, columns and defaults, constraints, indexes, and
row-level-security state and policies; its query count does not grow with the
number of models or physical artifacts. Expected defaults, check expressions,
index predicates, and policy expressions remain canonicalized by Postgres
through batched temporary probe objects rather than by SQL-string normalization
in Rust. Materialization owns reconciliation of tenant RLS policy drift: when a
materialized table has no policy, an extra legacy policy, or a non-canonical
policy contract, the kernel drops every existing policy on that table and
creates the single canonical `platform_tenant_scope` policy before strict
validation. Guarded materialization performs that reconciliation inside the
materialization transaction before invoking the app transition guard, so a
repairable legacy policy cannot prevent the guarded migration that repairs it.
Read-only preflight uses the same reconciliation helper inside its
rollback-only transaction, so it proves repairability without persisting the
repair.

**Retired migration-only compatibility behavior:** test fixtures for the former
multi-app Rust materializer retain a narrow activation-head policy repair so
historical transition coverage remains reproducible. Production HC installation
does not call it. The checked HC
bundle installs and reconciles its compiler-owned `kernel_tenant_isolation`
policy transactionally, and failed installation rolls back partial schema
objects. Lookup models use generic lookup storage (`lookup_record` /
`lookup_version`) directly; the legacy `lookup_migration` /
`lookup_storage_authority` staging protocol has been retired. The complete
temporary compatibility register is in
[`schema-compiler.md`](schema-compiler.md#temporary-compatibility-register).

Every `kernel_tenant_isolation` policy (and the session owner policy) requires
`app_id` and `customer_id` to equal the transaction's kernel scope and checks
the principal-scope and raw-table authorities against that same scope. The
policy reads the scope once per statement in one subquery that yields the
authorized `(app_id, customer_id)` tuple (and `owner_id` for sessions), and the
rows are compared with that tuple; changing a kernel setting during the
statement therefore cannot pair one scope's rows with another scope's
authorization. The installer and admin drift checks expect that form.

Generated repair validates foreign keys over shared physical tables, not one
tenant's visible rows. Before validation it enumerates retained schema scopes
through the authorized schema-catalog policy and restores missing, value-free
lookup identities under each scope's forced RLS. This includes sibling tenants
and retained historical revisions. It restores the caller's scope before
continuing, preserves existing identities and all version history, and neither
creates lookup values nor changes lookup authority. An unauthorized or
unrepairable reference still fails closed; repair never disables tenant RLS.

`base_schema` is the app-authored schema. `customer_overlay` is tenant-authored schema state composed over that base. `schema` is the effective schema after applying the customer overlay to the app base schema. The kernel materializes the effective schema because that is what writes and generated clients use. App base schemas can be shared across customers, but persisted model data is always scoped by `customer_id`.

Schema revisions record the deterministic `schema_hash` plus deploy/source
provenance when materialization runs. Reusing a `(app_id, customer_id, version)`
for different normalized schema JSON is a hard conflict; diagnostics include
the existing and current hashes, not full schema JSON.

**Decision:** tenant schema revisions compose over the app base through typed
create, update, retire, and restore operations. App-owned definitions declare
whether they are fixed or tenant-manageable; runtime-created definitions are
tenant-managed. Tenant operations may manage lookup models and their fields,
enum options, and opted-in custom-field definitions, but cannot change immutable
identity, field type, or a lookup model's `display_field_id`, and never carry
arbitrary SQL. Required and unique
tightening follows expand/backfill/contract: activate the field as optional,
backfill it through ordinary audited generated apply calls, then submit the
tightening revision. Its resumable preparation ledger validates every visible
effective interval before activation. Operations that introduce relations or
other constraints likewise prepare and validate their data projections before
activation. The stored `schema` must equal the composed
`base_schema + customer_overlay`, and activation is an expected-revision and
expected-hash compare-and-swap under the tenant schema lock.

Generated runtime installation records an explicit binding from immutable
database `session_user` to capability and `(app_id, customer_id)` scope. A
schema-admin binding also pins the trusted actor. Request JSON and
`kernel.app_id`/`kernel.customer_id` settings never grant authority; generated
entrypoints authorize the binding first and only then set those GUCs as RLS
selectors. Forced RLS repeats the binding check as defense in depth. Shared
capability roles alone are insufficient to access any tenant.
Database `CONNECT` is independently provisioned for login principals and checked
by PostgreSQL at connection startup. Generated NOLOGIN capability roles need no
`CONNECT` grant of their own. Schema installation and validation neither change
the database ACL nor require a particular login-grant inheritance path.
The execution owner installs or revokes those bindings through
`kernel_bind_principal_scope(jsonb)` using the generated
`InstallerPrincipalScopeBindingRequest`; application request roles cannot write
the binding table or grant themselves scope. Query-only execution may assume
only the generated schema's deterministic query role, returned by the prepare
API after the runtime authorizes the immutable session principal and prepares
tenant-scoped temporary views. Query roles are schema-specific so independent
installers never require administration of a shared cluster-global role.

**Packaged apps in 0.3** change their CUE schema and run
`bunx arrusted compile && bunx arrusted migrate`. The HC example below describes the
underlying kernel interface and is not a supported starter workflow.

HC `POST /api/schema/revision` is a generated PostgreSQL application endpoint. It accepts the
generated `TenantSchemaRevisionRequest` unchanged, requires the authenticated
`tenant-schema:admin` permission, and rejects app, customer, or actor values
that differ from the authenticated scope. The route connects only through
`HC_SCHEMA_ADMIN_DATABASE_URL_UNPOOLED` or
`HC_SCHEMA_ADMIN_DATABASE_URL`; it never falls back to an ordinary
runtime or initialization credential. That login principal must be installed
with the matching schema-admin scope and actor binding. The server is a
transaction and trust boundary only: it invokes
`kernel_commit_tenant_schema_revision(jsonb)` without interpreting schema
operations in Rust.

Typed custom fields are opted into per model, entity or lookup, through the
app-authored `extensions.typed_custom_fields`; a model that does not opt in
(including every runtime-created lookup, whose extensions are always empty)
accepts no custom-field definitions or values. Freeform record metadata stays
entity-only: a lookup model never declares `extensions.record_metadata`.
Lookup custom values live in `lookup_version.custom_fields` and are written,
cleared, validated, read, and diffed exactly as entity custom values are. HC
opts all six of its lookups in; tenant administrators define their custom
fields in the same schema-administration form as entity custom fields and edit
their values as extra columns of the lookup's rows on that page.
Schema-administration clients discover these
capabilities, immutable runtime identities, the active revision, and its
effective hash from the generated active-schema read; each mutation returns the
authenticated actor to the server unchanged and remains subject to the
server-side capability and compare-and-swap checks.

`kernel_read_active_schema_revision` returns `{ schema_revision_id, schema,
effective_hash }` (`ActiveSchemaRevision`). `effective_hash` is computed with
the exact expression `kernel_commit_tenant_schema_revision` compares
`expected_effective_hash` against: the installation's effective artifact hash,
else the revision's recorded schema hash, else the SHA-256 of its canonical
schema JSON. Hosts take the hash from this runtime entrypoint and never read
the revision tables themselves, so a restricted runtime principal can supply
it.

HC `GET /api/schema/active` calls that entrypoint as the authenticated actor
and returns `{ schema, schema_revision_id, effective_hash, actor_id }`: the
tenant's active effective schema (app base plus tenant overlay), the active
revision id as a string, the effective hash, and the authenticated actor. A
revision request copies `schema_revision_id`, `effective_hash` and `actor_id`
into `expected_revision_id`, `expected_effective_hash` and `actor_id`; the
revision route still rejects an actor other than the authenticated one, and the
kernel a stale revision or hash. HC `GET /api/schema` returns only the compiled
app base schema; pages read `/api/schema/active` (`useActiveSchema`) so tenant
changes appear, and show an ordinary error when that read fails. HC
`/api/records-by-model` validates requested models and field projections once,
against the same active schema.

HC `POST /api/record-options` (`RecordOptionsRequest`: `model_id`, `as_of`,
optional `query` of at most 200 characters) returns the best 50 matches among
the records a link may choose, `{ options, truncated }`, for search-as-you-type
link pickers; pickers never load a whole target model. There is no paging: `truncated` says more records match, and pickers ask the
user to keep typing. It runs `kernel_data_query` as the authenticated actor
against the active schema for lookup and entity targets alike, with
`exclude_retired`, a `select` of only the fields that name a record, and a
`search` over those fields (display field, `name`, first required text field,
and alias fields; never record ids or external keys), best match first, then
by name. Each option carries a `record_key` (a `record_id` key) and the raw
label part `name`; the client applies the owner label
rule, so a record id is never a label.

## Logical Schema

By default, each write uses its supplied effective date. For a model declared
`temporal: "timeless"`, creation always starts on 1900-01-01. If a request
creates several versions of the same record, only the earliest date moves
to 1900-01-01. As with other models, submit versions of one record in
chronological order within a draft. Later edits and deletions use their
own effective dates and cannot precede that day.
The first values therefore appear in historical reports until a later
version takes effect. Publication history still records when each change
was made. A relationship must resolve on its effective date, including
1900-01-01 for a link supplied on creation. Adding a link never moves
the target's start date.
Changing an existing model's time semantics requires an explicit migration
to a new model.

```text
Schema {
  app_id
  customer_id
  version
  models: Model[]
  custom_fields?: CustomFieldDefinition[]  -- defaults to []
  change_types: ChangeType[]
}

Model {
  id
  kind: "entity" | "lookup"
  label
  display_field_id?  -- required for lookup models
  origin: "app" | "tenant"
  management: "fixed" | "tenant_managed"
  lifecycle: "active" | "retired"
  extensions?: { custom_fields, metadata, limits }
  fields: Field[]
  unique_together?: FieldId[][]  -- composite unique sets; omitted when empty
}

Field {
  id
  label
  type
  required
  is_unique?
  mutable?                       -- defaults to true; false marks write-once fields (omitted when true)
  target_model?
  option_set?
  origin
  management
  lifecycle
}

EnumOption {
  id
  label
  aliases?: string[]
  origin
  management
  lifecycle
}

ChangeType {
  id
  label
  target_model
  is_import_default?  -- defaults false; exactly one per importable model
  touches: field_id[]
  required: field_id[]
}

CustomFieldDefinition {
  id
  model_id
  field_id
  label
  type
  target_model_id?
  option_set?
  expression?   -- derived definitions only; a read-only DerivedExpr
  origin
  management
  lifecycle
}
```

`Model.kind` is required in runtime schema JSON; missing kinds fail closed.
Historical omission normalization belongs only to the compiler-owned checked
predecessor transition, not the general runtime deserializer.
`Model.kind` is the explicit runtime declaration for entity models vs lookup
models. Every lookup has a `display_field_id` that references an active,
required text field. An entity may also designate an active text field for
its display name. The generated data definition carries each model's
`display_field_id`, with `null` when the model has no display field. It
also carries a model's authored `field_groups` when the list is nonempty.
Groups and their fields keep their authored order, and membership uses stable
schema field IDs. Field groups are display metadata. IDs are immutable
identity. Labels and machine names are editable metadata. Runtime-created
IDs are opaque generated IDs. Whether a domain concept is a model, field-local
enum, or reference-data field is authored explicitly; no generic conversion
category infers or rewrites that choice.

V0 field types: `text`, `number`, `bool`, `date`, `datetime`, `relation`, `text_list`, `known_aliases`, `json`, `pdf`, `markdown`, `enum`, `iso_country`, `iso_currency`, `money_rate`. `known_aliases` is a text-list-shaped field type: values serialize as `FieldValue::TextList` / `{ type: "text_list", value: string[] }` and materialize as `text[]`. On `kind: "lookup"` models, normalized display names retain effective-dated uniqueness via the active unique projection index (permanent ownership and transfer apply only to `known_aliases`), while normalized `known_aliases` must be case-insensitively unique within each record and across records of that model (`lookup_alias_collision` when active on another record; `lookup_alias_reserved` when previously removed from another record without an explicit transfer), and `lookup_or_create` resolves unique normalized display names and `known_aliases`. On `kind: "entity"` models, `known_aliases` values are stored as supplied with no automatic deduplication or cross-record uniqueness enforcement. On both model kinds, `search` indexes `known_aliases`, renaming a record does not automatically add the previous name to `known_aliases`, and `arrusted/import` CSV `matchBy` / `relationLookup` do not automatically match `known_aliases`. `iso_country` and `iso_currency` are string-backed declared field types that materialize as `text` and validate supplied values at apply time against pinned in-repo ISO 3166-1 alpha-2 and ISO 4217 tender-currency lists. Declared `enum` fields carry ordered revision-scoped `EnumOption` values, store the selected immutable option ID as text, and validate membership at apply time. Retired options are hidden from new selection and matching but remain resolvable in historical and inherited values. Audit hydration resolves labels through the event change set's pinned schema revision. Deterministic CSV coercion matches active normalized option IDs, labels, and aliases, rejects unknown or ambiguous values, and binds only the canonical option ID. There is no enum DB check constraint because option sets are schema-revision state.

V0 custom field types: `text`, `number`, `bool`, `date`, `datetime`, `relation`, `text_list`, `enum`, `money_rate`. Custom enum definitions use the same option shape and membership validation as declared enums. Custom fields deliberately do not support `json`, `known_aliases`, `required`, or `is_unique` in V0. Custom definitions live in schema revision state, not in a parallel value store; adding a custom field is a runtime schema-revision operation on a model that opted into custom fields, without per-field DDL. Field types are immutable after creation.

A custom-field definition with an `expression` is a derived custom field: a
read-only `text`, `number`, `bool`, `date`, `datetime`, or `money_rate` value
evaluated from the compiler's derived-expression AST at read time and never
stored. A tenant creates one with the same `create_custom_field` revision
operation; the runtime validates its types, references, and cycles against the
active declared and custom fields of the same model before commit, with the
compiler's error codes. The expression is immutable, like the type, and an
active derived field blocks retiring a field it reads. References resolve
against active declared and custom fields only, in the compiler and the runtime
alike. Installer readiness re-validates every active derived field against the
effective schema, so an app-base release or overlay that retires or retypes a
field a derived field reads is not ready (`schema_revision_not_ready`, with the
derived issues as details) until that derived field is retired; activation never
retires tenant definitions implicitly. `kernel_data_query` evaluates only the
derived fields a request reads (select, filter, order, group, bin, and metric
fields, or every field for an unselected list read). It authorizes a derived
field through the stored fields its expression reads, and a declared field or
many-relation id, retired ones included, always resolves to the declared
element, never to a custom definition. The query builds relation lookups only
for the expressions the request reaches, including transitive derived
references. A stored derived cycle fails as `schema_drift`. Writes that set or
clear a derived field fail with `derived_field_read_only`. App-authored `derived_fields`
compile to fixed derived custom fields and need no `typed_custom_fields` opt-in;
tenant-authored derived fields follow the model's custom-field opt-in.

The compiler accepts custom-field definitions only as part of an effective
tenant schema manifest or overlay composition. Reusable app-base catalog blocks
do not silently acquire customer-owned custom fields. The normalized effective
artifact preserves definition identity, model and field identity, type,
relation target, enum options, and archive timestamp before SQL installation.

A tenant schema edit inherits the authorization policy of its compiled base
release. The runtime checks the active policy before preparing the edit and
validates the next revision's policy snapshot before activation, including
when resuming an earlier preparation. A tenant edit cannot repair a damaged
policy or alter its grants.

Within a schema, a custom `field_id` is permanently reserved for its `(model_id, field_id)` pair, including archived definitions; archived field ids cannot be reused for a new custom field. An active custom field, derived or stored, may not use a declared field or many-relation id of its model, retired declared fields included, compared after identifier normalization (`custom_field_declared_field_collision`). The compiler rejects every collision. Tenant schema revisions reject one they would add (creating or restoring a custom field, or creating a lookup field), and installer readiness (`schema_revision_not_ready`) rejects an app release that newly declares an id an active custom field uses. A collision the active revision already holds is tolerated rather than locking the tenant out: recomposition never fails on it, reads resolve the id to the declared element, and a tenant revision can retire the custom field.

`mutable` is optional field metadata that defaults to `true` (and is omitted from persisted schema JSON when `true`). Setting `mutable: false` marks a field as **write-once**: it may be set on record creation (mainline or draft), but any subsequent update (mainline, draft, backdated, or targeting a draft-created subject from another change set) that changes its value or clears it is refused by `kernel_apply_change_set` with `immutable_field` (`details` naming `model` and `field`). Re-sending the exact current value (including numeric equivalents such as `10.00` for `10`, instant-equivalent `datetime` values, or a resolved relation target) is a no-op, not an error. Turning `mutable: false` on for an existing field is an additive metadata migration; existing values stay as they are, and `kernel_approve_draft_change_set` validates pending drafts against the currently active schema's write-once fields before promotion. The active schema exposes `mutable: false`, so `EditableRowVersionGrid` keeps write-once cells editable only on unsaved new rows and `toFormError` maps `immutable_field` to a field-level form error.

`is_unique` is optional schema metadata that defaults to `false`. It is supported on single-column scalar fields (`text`, `number`, `bool`, `date`, `datetime`, `iso_country`, and `iso_currency`) and single `relation` fields. Ordinary `relation` fields remain many-to-one when `is_unique` is omitted or `false`; opting into `is_unique: true` on a single `relation` field enforces at-most-one live open-ended child per canonical target record (not exactly-one). Many-relations (`many_relations`), custom fields, list (`text_list`, `known_aliases`), JSON, `money_rate`, and `enum` fields do not support `is_unique` and are rejected at schema validation; enum is a controlled vocabulary, and per-option uniqueness is not a V0 capability.

`unique_together` is optional model metadata: a list of field sets whose combined values are unique, declared beside the fields in the manifest (`unique_together: [["ioi", "deal"]]`) on entity and lookup models alike. A model may declare several sets. Each set names two or more distinct, active fields declared on the same model; one-field sets use `is_unique`. Members may be `text`, `number`, `bool`, `date`, `datetime`, `iso_country`, `iso_currency`, `enum` (by option id), or `relation` (by target record id), so an association model can require one live row per related pair or triple. Derived fields and many relations have no stored column, and list, JSON, `known_aliases`, and `money_rate` fields have no single comparable column; naming any of them, an unknown or retired field, a repeated field, or a set that repeats another in any order fails compilation and schema validation. Sets whose physical index names would collide also fail. The persisted schema omits an empty list, so models without sets keep their schema JSON and hashes.

`app_id` and `customer_id` are opaque non-empty scope ids. They are persisted as text and are not normalized as SQL identifiers.

Relation fields must declare `target_model`. Logical model, field, and change-type ids are the API contract. The kernel normalizes those ids to lowercase ASCII physical identifiers by trimming, converting whitespace/hyphen/underscore runs to `_`, rejecting unsupported characters, bounding to Postgres identifier limits, and collision-checking the normalized and bounded names. SQL keywords such as `order`, `user`, and `group` are allowed because generated SQL quotes physical identifiers. Reserved row-version columns still cannot be used as field names.

Declared `markdown` fields carry a string on the text wire type. Declared `pdf` fields carry a JSON object with exactly four required properties. The immutable storage `key` and `filename` are nonblank strings, `sizeBytes` is a positive safe integer and `sha256` is a 64-character lowercase hex digest. The application must verify the file and authorize its storage key, including for historical reads. Removing a reference clears the current field. Keep older files in app storage as long as their historical versions are needed. The stock grid presents these fields read-only. Use the document components for custom entry. Neither type supports unique keys or grouping.

`number` and `money_rate.amount` use decimal values, not binary floating point. Decimal values serialize as JSON strings to preserve precision across Rust and TypeScript. `money_rate.currency` validates against the same pinned ISO 4217 tender-currency list as `iso_currency`; `money_rate.period` is one of `hourly`, `daily`, `weekly`, `monthly`, or `annual`.

Store a one-off amount such as an invoice total or deal value as a `number` field with a separate `iso_currency` field. Use `money_rate` for an amount that recurs over a period. The kernel does not link the two one-off fields, so mark both required when a record always has an amount. Group sums by the currency field. The ungrouped total of a `number` metric adds every currency together.

`money_rate` materializes to typed component columns: `<field>_amount numeric`, `<field>_currency text`, and `<field>_period text`. Those generated component names participate in physical-column collision checks.

`change_type_id`, when supplied on a write, must reference the active schema revision. The kernel does not enforce change-type `touches` or `required` sets at apply time in V0; those drive forms, UX, and audit labels.

### Enum Compilation Target

Declared enum fields continue to materialize as `text`, never PostgreSQL enum
types. Revision-scoped option metadata contains ordered immutable option IDs,
labels, aliases, ownership, management policy, and lifecycle with unique active
normalized match keys per revision/model/field. Generated apply functions
accept only active options under the write's pinned revision. Generated reads
preserve retired option IDs and resolve their labels through the appropriate
schema revision. Option-only revisions remain metadata revisions and do not
rewrite typed DDL.

### Lookup Compilation Target

Lookup models use the compiler-owned generic record/version substrate keyed by
`(app_id, customer_id, model_id, record_id)` plus fixed typed scalar, relation,
uniqueness, label, and alias projections. `kind = "lookup"` is logical model
metadata, not a lookup slot or parallel value-set abstraction. App-authored and
runtime-created lookup models share this substrate, so tenant administration
never emits model-specific DDL or indexes. Runtime-created lookup definitions
still pass through the same preparation ledger, schema-hash CAS, and activation
lock as app-authored schema revisions. Lookup rows remain ordinary change-set
writes with the full draft, history, revert, provenance, effective-date, and RLS
lifecycle.

Lookup matching remains app/import policy. Generated kernel functions accept
resolved record keys and enforce target model, existence, tenant visibility,
lifecycle visibility, and relation constraints. Operational hydration includes
the stable ID, as-of display label, and retirement state; audit hydration also
includes the current label and the event-visible label ordered by effective
date and causal `applied_order`.

## Row-Version Storage

Every entity model materializes to two typed tables. Lookup models materialize
to shared generic tables keyed by `(app_id, customer_id, model_id, record_id)`
plus compiler-owned typed scalar, relation, uniqueness, and alias projections.
The generic tables retain the same version lifecycle columns shown below; user
schema operations never create tables or indexes.

```sql
<model>_record (
  id uuid primary key,
  app_id text not null,
  customer_id text not null,
  created_at timestamptz not null default now()
)

<model>_version (
  id uuid primary key,
  record_id uuid not null references <model>_record(id),
  app_id text not null,
  customer_id text not null,
  stage text not null,                 -- draft | mainline | discarded | reverted
  effective_start date not null,
  effective_end date,
  change_set_id bigint not null references change_set(id),
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  tombstones_record bool not null default false,
  untombstones_record bool not null default false,
  provenance jsonb,
  <declared typed columns...>,
  custom_fields jsonb not null default '[]',
  metadata jsonb not null default '{}',
  many_relations jsonb not null default '{}'
)
```

Rules:

- `schema_revision`, `change_set`, `agent_run`, and every model record/version table enable row-level security. Policies constrain rows to the current request's `(app_id, customer_id)` scope, backed by transaction-scoped settings or the equivalent Rust/Postgres boundary chosen in PR 2.
- Version rows are full snapshots for one record at one point in time. Ordinary value writes are partial overlays onto the previous visible snapshot; omitted fields inherit their prior value.
- `applied_at` is non-null if and only if `stage = 'mainline'`.
- `effective_end` is null or greater than or equal to `effective_start`.
- A row cannot both tombstone and untombstone a record.
- Tombstone and untombstone rows do not carry typed field values.
- `custom_fields` is a full-snapshot JSONB array column on the version row. Each entry is `{ field_id, type, value }`; `field_id` must be unique within the array. Values mirror the typed field-value contract for supported custom types: relation values are `RecordKey`, money-rate values are `{ amount, currency, period }`, enum values are option IDs, and text-list values are string arrays. Retired definitions and enum options are hidden from new selection but preserved for pinned historical reads.
- Custom field writes use the same row-version write path as declared fields. There is no separate custom-value contract or table. Supplied entries overlay the prior snapshot, `clear_custom_fields` removes named entries, and omitted entries inherit. Declared values use the equivalent disjoint `clear_fields` set. The kernel validates supplied and cleared IDs against the write model and pinned schema revision. Custom relation target existence, same-tenant visibility, model identity, and tombstone state are resolved through the same relation path as declared relation fields.
- `metadata` is a separate full-snapshot object for models that opt in. Writes use explicit set/remove/clear patches with compiler-declared byte, key-count, key-length, depth, and scalar/array bounds. Metadata has no relation, enum, constraint, uniqueness, or typed-query semantics and cannot shadow declared or custom fields.
- Ordinary value snapshots are unique by `(record_id, effective_start, change_set_id)` regardless of stage. Distinct mainline change sets may retain ordinary value snapshots for the same record and effective date; one change set may not contain two ordinary snapshots for that logical coordinate, including while it is a draft.
- Mainline tombstone and untombstone rows retain cross-change-set uniqueness by `(record_id, effective_start, tombstones_record, untombstones_record)`. Materialization enforces the ordinary and lifecycle rules with separate partial unique indexes and rejects the retired all-mainline index as storage drift.
- Mainline visibility is ordered by greatest `effective_start`, then tombstone/untombstone/value lifecycle priority, then greatest owning `change_set.applied_order`. Every eligible mainline version joins a `status = 'mainline'` change set with non-null `applied_order`; disagreement is storage drift, never a timestamp or UUID fallback.
- A displaced same-date ordinary value closes at its own `effective_start`, so both retained versions cover that shared date and `applied_order` selects the winner. The successor inherits the displaced winner's former `effective_end`; a later effective-date boundary remains the day before that later start. A write at a later date retains the existing behavior of closing the predecessor on the preceding day.
- Fields declared with `is_unique` are unique when present across live mainline rows in the same `(app_id, customer_id, model)`. The kernel materializes one partial unique index per unique entity field over `(app_id, customer_id, <field_column>) where stage = 'mainline' and effective_end is null and <field_column> is not null`, so null or omitted values are reusable and tombstoned/closed historical values do not reserve the value. For unique `relation` fields, uniqueness is enforced on the canonical target record UUID; reparenting, clearing, or tombstoning the live owning record closes its prior open-ended version and frees the target for reuse, while drafts may coexist and are checked at approval. Existing effective-date limits are preserved unchanged: `is_unique` constrains only live open-ended mainline heads (`effective_end is null`), not arbitrary historical as-of states or temporal intervals across closed versions (use `non_overlapping_intervals` for temporal interval exclusion). Blank text is a supplied value, not absence, and is rejected for unique text fields. Direct mainline apply, draft approval, and revert reopen surface conflicts as `unique_field_conflict` with model, field, and value detail (the canonical target record UUID for unique relation fields); when an authorization policy is declared and the acting principal lacks unconditional (`record.kind = 'all'`) `read` permission on the conflicting field (or any member of a conflicting `unique_together` set), the `value` details are omitted while preserving `code`, `model`, and `field` details.
- In the current greenfield/prelaunch V0, adding `is_unique` assumes there are no live duplicate values. Adding it to a field that already has duplicate live mainline values is a schema/data migration, not a transparent metadata flip. Materialization fails loudly before creating the partial unique index; future non-greenfield rollouts must deduplicate or migrate existing rows before accepting that schema revision.
- Lookup uniqueness compares numbers by numeric value and datetimes by instant, including members of composite keys. The stored spelling stays intact. Upgrades refuse conflicting live keys and identify the model, fields and records to correct before retrying.
- Each `unique_together` set follows the same rule for its combined values. On entity models the generated SQL materializes one partial unique index per set over `(app_id, customer_id, <member columns...>) where stage = 'mainline' and effective_end is null` and every member column is not null, named `<version_table>_<member columns joined by _>_live_unique_set_idx`. On lookup models, which share `lookup_version`, the generated SQL materializes one per-model partial unique expression index per set over the app, customer and member keys scoped to `model_id = '<model>' and stage = 'mainline' and effective_end is null` with every member non-null, matching lookup `is_unique`. A row with any member null or omitted is not constrained, and closed or tombstoned rows do not reserve a combination. Direct mainline apply and dry run, draft approval (against mainline and between rows of the same draft), and revert reopen check the full planned snapshot, so an update that changes one member re-checks the whole combination; concurrent writers that race past those checks meet the partial index and receive the same error. A conflict is `unique_field_conflict` whose details are the `model`, then one `field` detail per member in declared order, then one `value` detail per member in the same order (omitted when an authorization policy is declared and the actor lacks unconditional `read` permission on any member); a single-field conflict keeps its existing three-detail shape (or two-detail shape when redacted). Blank text is a supplied value, not absence, so a blank text member of any set is rejected with `blank_unique_text_value` on the same paths and with the same error as a blank single unique text field.
- Adding a `unique_together` set over existing live duplicate combinations is the same schema/data migration as adding `is_unique`: creating the partial unique index fails loudly, so duplicates must be resolved first. Installer and materialized-catalog validation require each declared set's index, materialization drops an index no active or proposed schema still declares, and sibling tenants sharing a version table must declare the same sets. Tenant schema revisions preserve app-declared sets; tenants cannot author them. Like the active display field, a lookup field that belongs to a set cannot be retired by a tenant revision: `retire_field` fails with `unique_together_field_retirement`, naming the set, and the set must first be removed from the app schema. Sets are declared only on directly authored models (`#ModelManifest`, including `local_models`); catalog selections (`#ModelSelection`) cannot declare them yet. The Rust kernel harness never materializes or enforces sets: its materialization and preflight fail closed with `SchemaDrift` for any schema that declares one, rather than silently dropping the rule.
- When value and record-lifecycle rows share an `effective_start`, lifecycle rows determine visibility before value rows regardless of `applied_order`; a same-date tombstone hides the record.
- External keys are unique within `(app_id, customer_id, model_id)` when declared.

## Change Set

`change_set` is the audit, idempotency, review, and atomic-batch envelope.

```sql
change_set (
  id bigserial primary key,
  app_id text not null,
  customer_id text not null,
  schema_revision_id bigint not null references schema_revision(id),
  created_with_mode text not null,     -- mainline | draft
  status text not null,                -- draft | mainline | discarded
  actor_id text,
  source_kind text not null,
  source_ref text,
  idempotency_key text,
  request_fingerprint text,
  replay_subjects jsonb,                       -- kernel-only identity bindings
  saved_contributions jsonb,                   -- private authorship or prior agent participation
  change_type_id text,
  notes text,
  discard_reason text,
  decided_by_actor_id text,
  decision_agent_run_id text,
  decision_outcome text,               -- approved | discarded | replaced
  decided_at timestamptz,
  replaced_by_change_set_id bigint,
  threads jsonb not null default '{}',          -- review threads, keyed by thread id
  thread_receipts jsonb not null default '{}',  -- thread reply/resolve request receipts
  created_order bigint not null,
  applied_order bigint,
  created_at timestamptz not null default now(),
  applied_at timestamptz
)
```

Rules:

- The persisted `schema_revision_id` is always non-null. The apply DTO may omit it; in that case the kernel resolves the active schema revision for `(app_id, customer_id)` before inserting `change_set`. When supplied, `schema_revision_id` must match the active revision for `(app_id, customer_id)` or fail as a stale-schema write.
- `(app_id, customer_id, idempotency_key)` is unique when `idempotency_key` is not null.
- Replays with the same idempotency key return the existing equivalent change_set. The kernel persists a request fingerprint to compare replay equivalence.
- For an agent write retried from another recorded run, only the run reference can differ. The writer, recording actor, agent identity and schema revision must match within the same app and customer. The original change set keeps its run reference. Connected work sessions retain their own submission and decision receipts.
- Authorized replays use the receipt's canonical relation targets and current grants. For writes that allocate an anonymous record or synthesize a lookup create, the kernel keeps the UUID binding and the field names supplied by synthesized writes. Legacy receipts whose original subjects cannot be identified still fail closed under a declared policy.
- Reuse of the same idempotency key for a different request is an error. To retry, replay the exact original request with the same key. If the prior outcome is uncertain, check the persisted outcome before submitting another operation. Use a new idempotency key only for a genuinely new operation.
- `status` is the final lifecycle state of the envelope's model writes.
- `created_with_mode` is immutable. It records whether the envelope was originally created through a direct-mainline lifecycle path or draft save; approval/discard APIs use it to reject ordinary mainline change_sets. Revert audit change_sets are direct-mainline envelopes distinguished by `source_kind = 'revert'`, not ordinary apply writes.
- The original draft keeps its proposer (`actor_id`) and source. On the first successful decision the kernel stores `decision_outcome` (`approved`, `discarded` or `replaced`), the transaction time (`decided_at`) and the actor bound by the application (`decided_by_actor_id`). A name in a request alone cannot identify the reviewer. A tenant-only decision can have an unknown reviewer.
- Nullable `decision_agent_run_id` references the executing run in the `agent_run` ledger for the same app and customer. Existing decisions and human-only decisions have no decision run. The proposal's own source stays attached to the proposal.
- Replacement records the decision on the old draft and leaves the new one pending. A failed transaction or retry cannot change a recorded decision. Direct writes, reversals, pending drafts and decisions completed before this upgrade have no decision metadata. These storage fields do not change the public response shape.
- `created_order` / `applied_order` are kernel lifecycle sequence numbers. `applied_order` is the sole causal order for mainline state and is non-null if and only if `status = 'mainline'`; drafts and discarded change sets use `created_order` only for non-causal lifecycle presentation and stale-draft baselines.
- A direct-mainline change set allocates one value only after the request's complete canonical subject and required relation-target lock set is held and rechecked. It persists `created_order = applied_order` in the same insert, so no mainline/null-order state exists even inside the transaction.
- Draft save allocates `created_order` under the same locked observation boundary and leaves `applied_order` null. Approval performs stale, relation, lifecycle, and unique-field checks under the complete lock set, then allocates a fresh `applied_order` and promotes the envelope atomically; it never reuses the draft's `created_order` as causal order.
- `notes` is a free-text field on the change_set. Optional at create. It is editable in place while `status = 'draft'` and frozen once the change_set reaches `mainline` or `discarded`. No versioning of notes in V0; multi-author comments earn their own substrate later if a flow demands it.
- `threads` holds a draft's review threads in the work-session thread shape (`{id, anchor, resolved, messages: [{id, actor_id, author_kind, message, created_at}]}`). Draft Save fills it; see Draft threads below.
- There is no separate causal event table in V0. Version rows plus change_set metadata are the causal record.

## Agent Run Ledger

`agent_run` is the audit and reproducibility ledger for agent execution. It is
not client data, not conversation memory, and not a second write authority.
Agent runtimes may write this ledger directly before they attempt a client data
mutation.

```sql
agent_run (
  id bigserial primary key,
  app_id text not null,
  customer_id text not null,
  run_id text not null,
  schema_revision_id bigint not null references schema_revision(id),
  actor_id text,
  agent_identity_id text not null,
  execution_profile_id text not null,
  source_artifacts jsonb not null default '[]',
  alignment_decisions jsonb not null default '[]',
  model_calls jsonb not null default '[]',
  tool_calls jsonb not null default '[]',
  token_usage jsonb not null default '{}',
  validation_failures jsonb not null default '[]',
  final_outputs jsonb not null default '{}',
  approval_boundaries jsonb not null default '[]',
  compiled_preview_ids jsonb not null default '[]',
  created_at timestamptz not null default now(),
  unique (app_id, customer_id, run_id)
)
```

Rules:

- The persisted `schema_revision_id` is always the active schema revision for `(app_id, customer_id)` when the run is recorded. Supplying a stale revision is an error.
- `(app_id, customer_id, run_id)` is unique. Re-recording the same run id is idempotent only when the recorded envelope matches; conflicting identity, profile, evidence, or output fields are rejected.
- Every agent-produced client data write must use `change_set.source_kind = 'agent'` and `change_set.source_ref = <run_id>`. Staging alone creates no run. A human Save uses `source_kind = 'work_session'` with no run ID. When a connected agent submits its own staged work, the kernel records a completed `connected_work_session` run in the draft transaction. Its actor is the human, its agent identity is the verified connection digest, and its public reference is a fresh run ID. The private session receipt links the owner to the original draft across retries and subsequent decisions. Replacements retain their own authorship.
- Under a declared authorization policy, canonical apply requires an active trusted
  actor membership for the authenticated principal, app and tenant. The request
  actor must match that membership. A registered background agent submits drafts
  by default. Its mainline writes require a change type and operation allowed by
  `agent_writes.allow_mainline`, any applicable `change_type.touches` restriction,
  and the current model, record and field grants. Administrator-provisioned
  service actors use the separate source-identity gate. Even without a declared
  policy, a bound agent still needs an explicit mainline allowance.
  Membership kind determines authority independently of `source_kind`. A human may submit an
  agent-produced write with agent-run provenance.
- Agent client data writes fail closed unless `source_ref` points at an existing `agent_run` row for the same `(app_id, customer_id)` and active schema revision.
- The JSONB fields are evidence envelopes. Omitted fields use the table defaults shown above; explicit JSON `null` is rejected. V0 validates scope, identity/profile ids, schema binding, and the array/object evidence containers shown above, but does not yet impose narrower typed schemas on `source_artifacts`, `model_calls`, `tool_calls`, or final outputs.
- `update_agent_run_status` is the only terminal transition path. It takes a row lock, moves `recorded` to exactly one terminal status, and may merge terminal evidence at that transition: array fields append, object fields fill missing keys without overwriting recorded values. Replaying `record_agent_run` after a terminal update still compares only the original record envelope, not the later terminal evidence merge.

## Apply API

```text
ApplyChangeSet {
  app_id
  customer_id
  schema_revision_id?
  actor_id?
  source_kind
  source_ref?
  idempotency_key?
  change_type_id?
  notes?
  mode: mainline | draft
  writes: RowVersionWrite[]
}

RowVersionWrite {
  model_id
  record_key?             -- optional for value creates; required for tombstone writes
  new_record_id?          -- permanent UUID for an explicit create; mutually exclusive with record_key
  expected_version_id?   -- visible mainline version UUID for an existing-record write
  effective_start
  values?                 -- supplied declared values overwrite prior values
  clear_fields?           -- declared field ids to remove; disjoint from values
  custom_fields?          -- supplied typed custom values overwrite prior values
  clear_custom_fields?    -- custom field ids to remove; disjoint from custom_fields
  metadata_patch?         -- bounded object set/remove/clear for opted-in models
  tombstones_record?
  provenance?
}
```

Tagged enum DTOs serialize with `type` and `value` fields. For example, `record_key` uses `{ "type": "record_id", "value": "..." }` or `{ "type": "lookup_or_create", "value": { "label": "..." } }`.

Relation field values use the same `{ "type", "value" }` record-key shape as `record_key`; the kernel resolves them to tenant-scoped target record ids before writing version rows.

`new_record_id` is a write-subject operation, not a `RecordKey` variant. It creates the record with exactly that UUID and allows ordinary `record_id` relation values elsewhere in the same envelope to target it. The kernel reserves every explicit new subject before applying writes so it has a stable identity for validation and rollback. Every write/version for that new `(model_id, UUID)` in the envelope must use `new_record_id`; `record_key: { type: "record_id", ... }` addresses only an already-existing subject. A new subject cannot be combined with `record_key` or a tombstone. Omitting both subject fields retains anonymous creates for current writers.

Clearing is explicit and kernel-wide. Omitted declared values, custom values,
and metadata inherit from the predecessor snapshot; supplied values overwrite;
clear sets remove. A write may not both set and clear the same identity.
Tombstone and untombstone writes carry none of these value operations.

The app/import/agent compiler may start from any product input. Kernel apply sees only row-version writes. Direct-mainline preparation resolves or reserves every subject, builds one request-local address-to-UUID map, and validates the complete planned effective-date/lifecycle state before physical version insertion. A direct-mainline relation may therefore target a planned explicit-UUID or external-key record regardless of request position, but only when that target is visible and non-tombstoned as of the referring write. Within a direct-mainline envelope, planned timelines are materialized deterministically by subject, effective date, and lifecycle; this is not a general dependency topological sort and request order is not a causal tiebreak.

Draft writes retain envelope-order relation visibility. A target version must be written earlier in the draft before a later source may reference it; reserving the target record row alone does not make it visible. To create a parent with dependent records, put the parent first in one `operations.apply` batch. That order works in both modes, and the whole batch commits or fails together. See the [package example](../packages/arrusted/arrusted/README.md#create-a-parent-and-its-dependent-records-together). Dry runs follow the relation rule for the requested mode. Anonymous creates have no caller-addressable subject. If `provenance` is supplied, it is stored on the emitted version row.

An existing-record update or deletion may supply `expected_version_id` in either mode. Under a declared authorization policy, if one update supplies it, every write to that same record ID in the batch must supply its own reviewed version and a YYYY-MM-DD effective date. Other records are independent. The kernel compares it with the mainline version visible at `effective_start` under the record locks and returns `version_conflict` when that version changed, is missing, or is a tombstone. A declared policy must authorize the write before the kernel discloses a conflict. If the record ID does not resolve in the tenant, a declared policy returns `authorization_denied` because there is no subject to authorize. A draft guard compares with mainline even when an earlier write in the same envelope supplies the draft's predecessor.

All client data writes, including agent-produced writes, must enter through `ApplyChangeSet`. The agent runtime has its own `agent_run` ledger write path for audit/provenance, but that path cannot create, edit, tombstone, or approve client records.

### Direct-mainline lifecycle

A new direct-mainline request runs in two phases inside one transaction:

1. A client-owned apply with an idempotency key first probes for an exact replay
   in a short transaction. It takes the tenant-scoped idempotency lock, reads
   `change_set`, and finishes without waiting for the activation lock; all of
   its relation locks are therefore released at this boundary. A replay
   fingerprint is compared using the stored change set's schema revision, so an
   exact replay remains valid while or after schema activation advances.
2. If no replay exists, the mutation transaction takes the tenant activation
   reader before accessing `change_set` or another schema relation. It
   reacquires the idempotency lock and rechecks the replay before loading the
   active schema, reserving subjects, or taking record locks. Caller-owned apply
   starts at this ordered mutation boundary because its relation locks cannot be
   released independently from the caller's transaction. The boundary rejects
   an autocommit client by proving a transaction-local marker persists across
   two statements before it acquires the activation reader.
3. The kernel validates the complete request, canonicalizes UUID/external-key/anonymous subjects and explicit or inherited declared/custom relation targets, reserves new record rows and external keys deterministically, and freezes candidate predecessors without taking discovery-time row locks.
4. It deduplicates the complete subject/dependency set and locks records in ascending `(model_id, record_id)` order. It then rechecks idempotency, addresses, visibility, lifecycle, relations, unique values, and predecessors. Newly discovered dependency drift aborts the transaction: the top-level API restarts its owned transaction, while caller-owned transactional apply returns the serialization failure and requires the caller to roll back the entire outer unit.
5. Only after the stable lock set does the kernel allocate `applied_order`, insert the mainline change set, overlay full snapshots, close displaced intervals, and insert versions. Reservations, the envelope, and every version commit or roll back together.

No public `write_order_conflict` exists. Deadlock, serialization, connection, and transaction failures remain operational failures rather than a caller-facing causal-order inversion contract.

## Integration Apply Contract

The v1 hosted integration runtime has been removed (replacement `#32`
`importRecords()` is tracked on the roadmap); the kernel-level invariants below
still govern any app-owned integration write and `kernel_resolve_source_identities`.
Integration writes use the same row-version write contract as imports,
agents, and human edits. Raw provider payloads, notification envelopes, signed
URLs, OAuth/client secrets, API keys, JWT private keys, and webhook signing
secrets are transient transport inputs and must not be persisted or logged;
persist only canonical row-version writes, `change_set` metadata/idempotency,
and bounded non-secret provenance (`source_kind = 'integration'`, `source_ref`,
payload hashes). When an app compiles an integration delivery into
`ApplyChangeSet` input, its idempotency key is derived from the verified
delivery identity before any URL payload download; the payload hash is stored or
compared as provenance after retrieval and is not required to find an existing
`change_set` on replay. Provider ids are not hidden kernel record keys; if a
product workflow needs a provider id as durable app data, the app declares that
field in its own schema.

Generic `kernel_resolve_source_identities` supplies transactional source and
relation matching for already-normalized writes. It returns an ordinary apply
request or an explicitly requested, verified existing receipt and cannot persist
canonical records or receipts. Its caller must keep
the same transaction through ordinary apply. Protected source identity belongs
to administrator-provisioned `service` actors, independent of provider type.
An exact authenticated-input digest permits an authorized receipt lookup before
transient payload retrieval; both lookup and apply enforce current permissions.
See [Generated Data Operations](generated-data-operations.md#atomic-source-identity-resolution).

### Current membership grants

A grant on a task can restrict access to members of its project. Set its
`record` predicate in CUE as follows.

```cue
record: {
    kind:             "member_of"
    field:            "project"
    membership_model: "project_member"
    membership_field: "project"
    actor_field:      "user_id"
}
```

Both project fields must be required relations to the same model. To grant
access to the project itself, add a grant on the project model with the same
predicate and set `field: "$id"`. It matches the project's own record ID
against the membership relation. A task grant alone grants no project access.

The membership entity's required text field `user_id` holds the authenticated
actor ID. Restrict writes to that entity to trusted membership managers.
The grant still controls the role, operations and visible fields. It does
not grant permission to read the membership model.

Each operation checks published membership effective on the current UTC
date, even for a historical data date. For immediate enrollment or removal,
use the UTC date explicitly when the workspace day differs. Private edits and submitted drafts
cannot grant access. Once a revocation commits, the next operation on an
open connection checks the new membership, including on retries. An update
that moves a task must be permitted on both projects. Independent grants
still apply.

## Reads And History

Custom app `recordsGET` rejects missing or invalid calendar dates with HTTP 400.
Its default response is the visible row array. The optional query parameter
`include_truncation=true` returns `{ records, truncated }`. Both responses set
`X-Arrusted-Truncated: true` only when an additional readable row exists.
`useRecordReads` exposes that flag alongside the corresponding rows and date.
Until a response supplies this information, completeness is unknown (`null`).

**Decision:** arbitrary SQL workbench execution (`query_visible_sql` and its
session-scoped `pg_temp` temp-view helpers) has been retired; all reads execute
through structured `kernel_data_query` and generated read RPCs. Isolation from
caller-session `pg_temp` views uses two controls:

- **Install-time preflight:** the install bundle drops caller-session temporary
  views once before installing or reconciling kernel relations.
- **Function `search_path`:** installed `kernel_*` functions run with
  `search_path` set to `<kernel_schema>, pg_catalog, pg_temp`, so physical
  relations in the kernel schema always resolve ahead of any same-named
  temporary view without per-call temp-view drops. Physical relation references
  remain schema-local and unqualified; schema-qualifying every generated catalog
  and model reference is not the V0 isolation contract.

Mainline reads select `stage = 'mainline'` rows covering an as-of date and join their owning mainline change sets. The shared semantic precedence is:

1. greatest `effective_start`;
2. tombstone, then untombstone, then ordinary value; and
3. greatest `change_set.applied_order`.

Version UUIDs are defensive final sort keys only. `created_at`, `applied_at`, and wall-clock order have no visibility authority. Direct/list reads, record and relation visibility, previous-snapshot overlays, next-boundary selection, history/diffs, draft composition, approval, and revert all use this precedence. A mainline or reverted version whose owning change set is missing, non-mainline, or missing `applied_order` fails as storage drift.

Draft reads are explicit by `change_set_id`, with one exception: a data query
with `include_pending_drafts` previews every pending draft over mainline (see
"Pending drafts in reads" under Working sessions). History, diffs and draft composition do not. When one draft is composed with mainline candidates for relation or predecessor evaluation, effective date and lifecycle still win first, the active draft candidate wins an otherwise equal ordinary category/date, and `applied_order` orders mainline candidates.

History APIs derive from version rows and change_set metadata:

- `change_set_diff(change_set_id)`
- `field_history(model_id, record_id, field_id?, as_of?, limit?, changes_only?)`
- `recent_activity(scope, limit?, model_id?, model_ids?, statuses?, source_kinds?, source_ref?)`

`recent_activity` accepts either a single `model_id` or a list of `model_ids`.
A change that touches any selected model appears once in publication order.
An optional non-empty `source_ref` matches exactly. For a single agent run
pass its run ID with `source_kinds: ["agent"]`. Model, status, source-kind,
source-reference and history authorization filters apply before the limit.
A matching entry includes the same metadata and count of touched records
across all of its models as it does in the unfiltered feed. Revert entries
match the models of the reverted versions. An undeclared `model_id` returns
`record_target_missing`. A declared model with no matching activity returns
an empty list.

`change_set_diff` returns one entry per touched version row, not one entry per record id, because a single change_set may contain multiple effective-start entries for the same record. Each record diff reports declared-field changes in `fields` and custom-field changes in `custom_fields`; request projection filters both lists by `field_id`. A revert change_set is audit-only; diffing it resolves `source_ref` to the target change_set and returns the reverse effect without creating revert-owned version rows.

Published comparisons use the effective timeline known when that change was
applied. A later backfill or reversal cannot change an earlier receipt. A
reversal shows what it restored at its own publication order. Draft previews
and ordinary as-of reads still reflect the current timeline. All comparisons
use the reader’s current permissions.

To correct a pending proposal, call
`drafts.replace(id, { idempotencyKey, corrections })`. Each correction uses
`modelId`, `recordId`, `effectiveStart` and a `values` map keyed by declared
field ID. Supply application values or `null` to clear an optional field.
Custom fields carry forward unchanged. The host must authorize both
`drafts.replace` and `drafts.approve`. The kernel checks every reconstructed
write. This operation submits a replacement for review without approving it.

If `getDraftCorrectionConflicts(error)` returns changed records, retain the
edits and let the reviewer choose `keep` or `drop` for each one. Pass the
returned objects with their `choice` added as `resolutions`, omitting edits
for dropped records. If no records are returned, handle the original error.
Retry an uncertain submission with exactly the same input and key.

In the standard web Review, choose **Edit proposal** to correct proposed
text, number, date, boolean and enum values. **Clear** removes an optional
value. Other field types and record operations stay as proposed. If a
record changed, choose whether to keep its proposed changes or drop the
whole record from the proposal. **Submit for review** links the original
proposal to its replacement. Approval is a separate action.

Canvas requests `include_record_effect` for Review. Custom pages can request
the same labels with `drafts.diff(id, { includeRecordEffect: true })`.
The first dated row for
a record can carry `record_effect: "create" | "update"`. Creation means first
publication, even after revision. An earlier effective date alone does not
make an edit a creation. Delete and Restore retain their lifecycle flags.
Reversals and discarded drafts omit the label. With a declared policy,
the label requires a history grant covering all records of that model.
Callers that omit this option receive the original diff shape.

Canvas requests `include_proposed_fields` on the kernel diff. For a pending
draft, this marks visible declared fields the proposal explicitly set or
cleared with `proposed: true`, even when the latest published value now
matches. Differences caused only by later published edits stay read-only.
The default diff is unchanged. The typed client exposes the same option as
`drafts.diff(id, { includeProposedFields: true })`, returning `proposed?: boolean`
on each `DraftFieldDiff`.

A change-set diff requested with `include_agent_involvement: true`
(`drafts.diff(id, { includeAgentInvolvement: true })`) can include
`agent_involvement` when the reader can see actor identities. The value `submitted` means an agent submitted the draft.
The value `contributed` means a human saved work that includes recorded agent
changes. The value `prior` means an agent submitted or contributed to an
earlier proposal in the revision chain. It makes no claim about authorship
of the current values. The value `published` identifies a person’s direct
publication through a connected agent. An independent agent run and a
reversal do not carry this marker. Absence gives no assurance that all
work was human. Approval by an agent is recorded separately.

The kernel accepts `include_decision: true` on a diff request. If the requested
proposal has a recorded decision, the result includes `decision` with `outcome`,
`decided_at` and a nullable `actor_id`. The actor is null when unknown or when
the reader lacks the required `$historyActorId` grants. The optional
`agent_run_id` is present only when the decision has an executing run and the
deciding actor is visible. The object is absent
by default and for pending proposals, older decisions without attribution data,
direct writes and reversals. A reversal never inherits the original approval.

Canvas opts into recorded decisions when it loads Published and Rejected
history. When a proposal has a recorded decision, its card shows the outcome
and time separately from its original author and creation time. The host
resolves visible reviewer IDs in batches when its display name source is
configured. Independent Review clients can enable this with `historyDecisions`.

Canvas Review retains one row per version and shows its effective start and
inclusive end, when present. The review labels a record deletion or restoration
from the diff lifecycle flags, including changes with no field values. A deletion
shows the previous values supplied by the diff. A version without a lifecycle
label or visible field changes stays in Review with the message “No visible
field differences”. A field clear retains its field
diff. Review cards order the change type's declared fields first and include
every additional field supplied in the diff. Stock Review quotes text list
items so punctuation and whitespace remain part of the correct item. Stock Review cells show money
rates with the exact decimal amount, currency code and period, including the
previous rate on a deletion.

`field_history` without a `field_id` returns, per selected snapshot, an entry
for every declared field, many relation, and active (not retired or archived) custom field
of the model, in that order; record metadata and lookup lifecycle remain
explicit-`field_id` requests. It is one request with the same snapshot window
and limit semantics as a single-field request. Under a declared authorization
policy, an unqualified request still requires a history grant on the model and
a matching record grant for every selected snapshot, but it does not fail on
fields the actor may not read. Fields no current grant lets the actor read are
left out of every snapshot. A field the actor may read in some snapshots but
not in a given one (for example under an owner-conditioned grant) is emitted
for that snapshot with `withheld: true`, a null `value` and no `enum_value`,
so every authorized snapshot boundary stays visible even when none of its
fields are readable. Readers treat a withheld value as unknown, never as
empty, and infer no change across it. Every other entry has
`withheld: false`. An explicit `field_id` the actor may not read still fails
with `authorization_denied`.

For a deletion, history checks current grants against the record immediately
before deletion in publication order. Later backfills do not change that
authorization image. The deletion entry itself remains empty.

Every `field_history` entry also carries the physical row's `tombstones_record`
and `untombstones_record` flags and its owning change set's `actor_id`,
`source_kind`, `source_ref`, `applied_at` and `notes`. `applied_at` is the change
set's recorded time, so a reverted entry keeps it; drafts have none. These are
read-only attribution facts under the same history authorization as the entry's
field. Under a declared authorization policy, `actor_id` and `notes` are
withheld and returned as null by default on every entry; `source_kind`,
`source_ref` and `applied_at` are still returned. An app opts into disclosing
each independently through its CUE authorization grants by listing
`$historyActorId` and/or `$historyNotes` in `read_fields` on a grant whose
`operations` include `history`. Both are read-only history metadata
capabilities (rejected in `write_fields` and rejected when `history` is not in
`operations`), evaluated per snapshot against the matching history grants'
record predicates (combining across matching grants/roles on that snapshot,
just like field grants). `$historyActorId` discloses the owning change set's
`actor_id` as the original author — never reinterpreted as an approver or
separate provenance role. `$historyNotes` discloses the owning change set's
whole free-text `notes` (which belong to the entire change set, not only the
requested record or readable fields). Undeclared grants remain withheld, and
there is no global visibility toggle. Generated apply never
writes `untombstones_record` rows today: a deleted record is restored by
reverting its tombstone, which history shows as a reverted tombstone entry.

`field_history.as_of`, when supplied, excludes logical snapshots whose `effective_start` is later than that date before limiting. `field_history.limit` is clamped to `1..=100`; omission defaults to `100`. It selects the latest logical snapshots by descending effective date, lifecycle, and mainline `applied_order` (or non-causal `created_order` for explicitly requested draft/discarded rows) before applying the limit. Snapshots are keyed by `(change_set_id, effective_start)` and then expanded into their physical version rows. All rows belonging to a selected logical snapshot are returned in chronological semantic order. Record details requests 21 snapshots: one comparison-only predecessor plus 20 candidate snapshots. The predecessor is never emitted as a change; after snapshot deltas are flattened, displayed output is capped separately at 20 field-change entries. `truncated` is true whenever either the snapshot window or flattened-entry cap omits history.

With `changes_only: true`, supply a single stored `field_id` and use the
default published stages. The result is `{ origin, changes, incomplete }`.
The database checks the same explicit field grant on every snapshot through
`as_of` before returning any data. An inaccessible snapshot denies the read
even if it would fall outside the final change limit. Actor and notes grants
still apply separately to each event.

Each entry in `changes` carries the usual history attributes plus
`previous_value` and `applied_order`. Compare the stored value with its
predecessor at the time of publication, considering reversals at that time.
A later backfill cannot turn an unrelated edit into a change. A scalar clear
has `value: null`. A relation list starts empty. Only clearing a previously
populated list counts as a change to `[]`. Deleting the record does not clear each field. Reverted value
changes retain their stage and reversal reference.

The result lists the newest effective dates first, then the highest publication
order. The limit counts value changes only and `incomplete` indicates omitted
older changes. `origin` identifies the change behind the selected value or
clear, even outside that window. It is null for a deleted record or a field
with no value change. Omit `as_of` to include future versions too. This is a
single-record history scan. Load it on demand.

The work-session `record_history` tool formats the generated data client's
decoded `field_history` entries without issuing extra queries or widening
disclosure. Each entry keeps the per-field array shape and column header,
resolves non-withheld enum values from `enum_value.event_label` (falling back
to `current_label` and then the current definition) so renamed or retired
options retain their recorded label. When hydrated metadata is available on a
readable enum entry, the tool returns `enum_value` with the stable `option_id`,
the recorded `event_label`, and the `current_label` (explicitly null when
unavailable). A retired option can still have a current label. Check the
active schema before using an option in a new write. Other entries omit
`enum_value`, and withheld entries keep
`value: null` with `withheld: true`. The tool preserves `version_id`,
`applied_at` (when present), `reverted_by` (when present), `tombstones_record`
(when true), and `untombstones_record` (when true). It preserves `actor_id`
only as returned by the kernel, omits `notes` and `source_ref`, and never
infers record creation from the first visible entry.

Do not make a second field-change store the canonical truth. A denormalized cache or materialized read projection can be added later only if profiling proves it is needed; user-side SQL projection (`SELECT cols`) on the read surface is a different concept and is first-class.

## Working sessions

Compiler-owned `work_session` and `work_session_record` hold owner-private,
app/tenant-scoped working state. They install with the runtime and are neither
CUE business models nor bitemporal records. A session reads at its `as_of`
(set at creation, changeable with `update`) and holds layout, scope, rules,
threads and one overlay. The overlay is
one `work_session_record` row per staged (model, record, field): value, first
baseline and base version, and provenance (`source`, actor, trusted
`author_principal` and `author_kind`, and `rule_id` or `thread_id` when
relevant, and `turn_id` for an agent's turn), plus `replaced` (the human
value an agent overwrote) and `note` (an agent's rule note). Mutations insert, update or
delete only the rows they touch. A thread
message records its actor and whether an agent or a human wrote it
(`author_kind`). An entry's value, baseline and replaced value are bounded at
1 MiB, a note at 200 characters and threads at 8 MiB. Nothing staged is canonical business truth. A scenario is
a duplicated session; there are no forks.

`kernel_work_session` owns session, duplicate, change, rule, thread and proposal
operations. Edits are last-write-wins: `stage`, `unstage`, `discard_source`,
`discard_turn` and `update` (title, scope, layout, as-of; an agent's only
layout and as-of) take no expected revision
and no request ID (one that names either is refused) and keep no receipt, so a
person and an agent editing at once both land, the later write winning; a
repeated edit simply applies again. Every other mutation (create, duplicate,
pin, archive, unarchive, rules, threads, `save_request`, propose, pull,
dismiss and Save) requires an expected revision and request ID: rules and
threads create identities a retry must not create twice, pull and dismiss act
on the proposal the expected revision identifies, and Save on the overlay the
person reviewed. Every change to the overlay, rules, threads, proposals or
metadata advances the revision. A mutation answers with `{revision}` and only what it touched:
`entries` (touched entries as they now stand), `removed` (touched targets that
no longer hold an entry), and what the operation produced (create and duplicate
the `session_id`, thread_open the `thread`, reply the `message`, propose the
`proposal`, rule create/parameters the `rule` and `overlaps`, Save the
`change_set` and `cleared`, the overlay cleared). Entries a discard restores
are answered only where a fresh authorized read would show them. Only get
returns the session; a client applies an edit's touched entries to what it
shows when that edit's revision is the next one after its read, and re-reads
otherwise. A replay of a receipted mutation with the
same request ID and fingerprint repeats no effect and answers in the same
shape from current state (Save with its recorded change set): collections it
no longer touches are empty, a rule replay reports `overlaps: []` (and
`rule: null` once the rule was removed), and a superseded proposal is `null`. A replay returns only what a fresh authorized
read would, reauthorizing the entries, proposal changes and thread anchor it
returns; a reused request ID with a different payload fails. Direct generated
clients creating a session keep the original `session_id`, `request_id`,
and creation arguments for any retry.
Each mutation authorizes only the targets it touches: stage its changes, a
thread its anchor, a proposal its changes, a rule its scan and outputs, Save
everything it writes. Deleting entries reads nothing. A mutation does not
depend on whether unrelated entries are readable, and its response holds only
data it touched and authorized. Targets the server discovers (discard, rule
removal, rule outputs that left the match set, pull) are deleted regardless but
reported in `removed` only where a fresh authorized read would show them. Get authorizes every target under current
grants; `get` with `overlay: false` returns the header, rules and threads and
skips the entry capture. A header omits a discussion if its record anchor
or any proposed edit is unreadable. The stored discussion returns with
access. A full read still requires access to all targets. Full reads also return `deletions` when a record is
staged for removal. A client paging through field edits can request the same
list with `overlay: false, include_deletions: true`. Through the session client this requires
`work_session.get` access. The narrower agent read described below returns
only the revision and deletion summaries. Each deletion names the record, effective date
(`as_of`), staged version and author, and indicates whether the current
version has changed or the record is gone. Use only pages matching this
header's revision. A plain header read still omits deletion targets.

The `entries` read returns one page of staged entries
in `(model_id, record_id, field_id)` key order, filtered by `model_id`, `source`
and `turn_id`, after an `after` key (default 200, at most 1,000 per page). It
omits entries a fresh authorized read would not show, without naming them,
annotates the rest as get does, and answers with the session `revision`,
`has_more` and `next`, the key of the last returned entry to page after. Reads need no request ID. The first baseline and base version survive subsequent stages;
staging the current canonical value unstages, unless a pending draft wrote
that field on that record (as a read with pending drafts overlays it: the same
draft versions and recorded written fields). Then the entry is kept and
Save writes it, so a person can set a drafted value back to mainline. Human
and agent stages, rule outputs and pulls all apply this rule. An agent's
change to the canonical value over a person's entry is also kept (see below).

Staged entries are a shared working tree: humans and agents stage any entry.
When an agent overwrites a human's entry, the entry keeps
`replaced: {value, author_kind, actor_id, author_principal}` of the human's value, which the
canvas shows as "agent replaced your edit" and restores by staging it again as
the human; a later agent write keeps it and a human write clears it. An agent
never removes a person's edit: it may not unstage a person's entry
(`authorization_denied`, as for discarding others' changes); unstaging its own
entry that holds a person's `replaced` value puts that value back as the
person's entry; and its change back to the saved value over a person's entry
stays staged as its entry with the person's value as `replaced`, so Restore
works. A human unstages any entry, removing it whoever staged it; an agent
unstages any agent's entry. Discarding an agent's
changes (`discard_source` of `agent` or `discard_turn`) puts an entry that holds
a human's value back to that value as the human's entry, and answers with it
among its `entries`; other discarded entries return to their pre-session
baseline. There is no other history.

An agent asks the person to Save with `save_request` (`thread_id`, `reason`
of at most 200 characters; agents only): a thread of `kind: "save_request"`
with the reason, `resolved`, and the session `revision` the request made,
replacing (resolving) any open one. Save resolves every open request in its
own transaction, so a failed Save leaves the request open; the person's "Not
now" is `thread_resolve`. The agent may withdraw its own request by resolving
its `save_request` thread, as an author may close their own pull request; that
is intended, and "Not now" stays the person's answer. A request is session
state: Save never sends it with the change set's threads.

`presence` records the session owner's selection in the canvas
(`work_session_presence`: session, actor, `selection` of at most 200
`{model_id, record_id, field_id?}` targets, `updated_at`; owner-private under
row security). It is human-only, takes no `expected_revision` or `request_id`,
bumps no revision, keeps no receipt and notifies nobody, so it never races
edits or wakes other viewers. `get` returns it as `presence` (or null); the
agent reads it through `describe_workspace`, by record name and column
header.
`stage` takes an optional `note` (plain text, at most 200 characters) from a
human or an agent, stored on the entries it writes and replaced with each
write; an agent uses it for the rule behind a value. Bulk `discard_source` and
`discard_turn` remove only the calling agent's own entries. Pull stages a
proposal's changes with the proposal's provenance. Pull and dismiss act on the
proposal identified by the expected revision. Agents may open, reply to and
resolve threads, propose, dismiss their own proposals, create rules,
re-parameterize any rule, and remove only their own rules. An agent may update
a session's `layout` and `as_of` (a patch of only those keys); the agent's
canvas tools apply each layout change to the layout they read, last write
winning. An agent may create a session (`create_session`): it is
owned by and private to the person the agent acts for, as when the person
creates it, and starts with one arranged grid per model (no app supplies a
starting layout). Where the connected MCP tool advertises `request_key`,
generate and retain a fresh key for each intended session before calling
`create_session`. If the reply is lost, reuse the key with the same title
and date arguments under the same verified grant, even after reconnecting.
An omitted date stays omitted on the retry, even after midnight.
When configured, the starter passes `APP_TIME_ZONE` as
`DataDefinition.defaultTimeZone`. The IANA zone determines the calendar
day for undated Tables and Explore visits, new Canvas sessions, the Canvas
Today button, connected agents and background imports. Without it, browser
defaults use the local day and server tools use UTC. An explicit date
always wins. Stored effective dates and audit timestamps are unchanged.
Reusing the key with different arguments fails. A new grant has its own
retry scope. A successful keyed retry returns the existing session with
its current title and date. Keyless replay depends on the same conversation
and transport call, which a stateless or reconnected client cannot rely on.
Duplication,
archive, unarchive, title/scope/pin updates, pull, Save, and removing another
author's rule require a human actor. `unarchive` changes an archived session back to active under the
same revision and replay guards.

Changing `as_of` re-reads the session at the new date in the same
transaction: every rule re-runs, so rule outputs follow the matches at the new
date (outputs that no longer match are removed), and no other staged entry is
changed or dropped. Entries whose record version at the new date differs from their base version
read as stale (or gone) and are confirmed at Save as any stale entry. Each
Save takes effect on the session's as-of at that moment, so changes for
different dates are saved in separate Saves.

The platform agent context marks its transactions with
`kernel.actor_kind = 'agent'` and `kernel.turn_id`. A marked caller is an agent
whatever its membership says (`kernel_request_is_agent`); the mark never makes a
caller human, and membership still decides for unmarked callers. On every app,
with or without a declared policy, direct `kernel_request_marked_agent()` guards
allow a marked caller's work-session mutations (edits are last-write-wins and
every other mutation's revision and request ID receipt makes it retry-safe) and
refuse direct canonical apply, revert, lookup mutation and direct agent-run
recording. Approval requires the host to bind the exact instructed target and
the person to have approval rights for the whole draft. A permitted `submit_draft` call invokes the internal draft
writer and records its run atomically. An agent's
staged entries, and the outputs of an agent-owned rule restaged by its agent,
carry the context's turn; request input never sets it, human edits carry none,
restaging moves an entry to the current turn and duplicate copies none.
`discard_turn` deletes one turn's entries (not rules, threads or proposals): a
human any turn in their session, an agent only entries it authored, reporting
`removed` as other bulk removals do. Discarding a turn removes its current
entries; it does not restore values an earlier turn staged and that turn
replaced.

Every committed new revision (create, duplicate and each mutation; never a
receipt replay) notifies channel `kernel_work_session` with
`<customer>:<session id>:<revision>` and no session data.
`workSessionEventsResponse` (`packages/canvas-host/work-session-events.ts`) streams one session's
revisions as Server-Sent Events to a verified human: it listens on its own
direct connection, then reads the session without its overlay as that human,
so a session the human cannot read never streams, and forwards only that
customer's session. Each change set that becomes mainline (apply, draft
approval, revert), each new draft and each discard notifies channel
`kernel_canonical` with `<app>:<customer>`, and the stream forwards it as a
`data` event for that scope, so open canvases re-read published data and open
review surfaces their drafts. Clients re-read through their own authorized
reads. A browser holds one stream per session across its tabs: browsers allow
six HTTP/1.1 connections per host, so a stream per tab would leave a sixth tab
unable to read. The tab holding the session's Web Lock opens the stream and
passes its events to the browser's other tabs over a `BroadcastChannel`; when
it closes, the next tab takes the lock and opens its own stream, which every
tab treats as a reconnect.

List and aggregate reads use the existing `kernel_data_query` with optional
`work: { session_id }` at the session's as-of date. Values overlay canonical
visible rows before filters, grouping and metrics; derived fields are then
evaluated over the overlaid row. Current field and record grants govern the
resulting values as they govern canonical values (record grants are rechecked
on the overlaid image when a staged value changes a record-predicate field);
sessions grant no additional data access. A changed canonical version marks a staged entry stale without
silently rebasing its baseline. Restaging the first baseline after canonical
moves retains an explicit stale edit, requiring Save confirmation.

Pending drafts in reads: a `kernel_data_query` request may set `include_pending_drafts: true` (the
generated client's `includePendingDrafts`; `boolean | { changeTypes: readonly string[] }`,
false by default), optionally paired with `pending_draft_change_types` (a non-empty array of
up to 20 non-empty change type IDs; requires `include_pending_drafts: true`, and excludes
drafts whose `change_type_id` is null or not listed). The
read is then a preview of every matching pending draft change set in the app and
customer (`status = 'draft'`, neither approved nor discarded), whoever saved
it, composed between mainline and the session's staged entries: mainline,
then pending drafts in save order (`created_order`; the latest saved wins per
field and on whether a record shows), then staged entries. It is not a
promise of what approval will produce: approval applies one draft at a time
against mainline as it then is, and may refuse what the preview composes
(below). Every draft write records the fields it names,
set or cleared, declared or custom, on its change set (`written_fields`, keyed
by model, record and effective date; field ids only, never values); a
deletion (tombstone) records its record and date with no fields. A draft's
overlay for a record is the fields it wrote at or before the date of its
version effective at the read's `as_of` (its latest `stage = 'draft'` version
starting on or before it), each taking that version's value (absent means
cleared). Nothing is compared with mainline, so a draft that sets a field back
to the mainline value still overrides an older draft, and mainline moving or
being reverted after the save never changes what a draft shows. Two drafts
writing different fields of one record both show; fields a draft did not
write never override mainline. A draft applies to a record only when that version is at
least as new as the mainline version the read shows (its `effective_start` is
not before it); a draft deletion saved before mainline later changed the
record (a stale draft) therefore stops hiding it from that change's date on.
For a record with no mainline version at all, a draft version applies as the
record's creation; a draft version dated before a record's first mainline
version, or over a record the read does not show (a mainline tombstone, an
ended version, or a lookup filtered by `exclude_retired`), applies to
nothing. Of the drafts that apply to a record, the latest saved decides
whether it shows: a deletion hides it (in lists, gets, counts and aggregates
alike), any other version shows it, so a record a pending draft creates
appears with its draft values (`version_id`, dates and external key from that
draft). A later draft changing a record an earlier one deleted shows it
again, and a later deletion of a record an earlier draft created hides it.
These compositions are preview only: approving the deletion and then the
later change conflicts at approval (`tombstoned_record`), and approval
refuses a stale draft whose records mainline changed since (`stale_draft`), so the preview can show a
state no sequence of approvals reaches. Lookup retirement (availability) is
not read from drafts.
Each row a pending draft contributes to carries `pending_draft`: `created`
(the change set id of the earliest saved applicable draft that creates it,
only on a record with no mainline version) and `fields` (per field id, the
change set id whose value shows; a select keeps only selected fields, and a
field whose value is staged in the session is left out). A row carries
`pending_draft` only when it names a creation or at least one field: rows
with nothing from a pending draft (including a select or staged values
leaving no field), and every row of a read without the flag, carry none. The
generated client decodes it as `pendingDraft` with fields by name. A stale draft (mainline moved after its save) still shows its
written fields while it is pending. Discarded drafts drop out; approval moves
a draft to mainline, so it is never applied twice.

Every read path of the query applies it: lists (including a list filtered to
one record id), aggregates and counts, filters, search, ordering, relation
navigation (the source record is navigated from as previewed: a draft-created
source can be, a draft-deleted one cannot, with the source's record grants and
`read_relations` checked as without drafts), many relations (a draft's written relation list replaces the
canonical one, in the same save order) and derived and computed values
(relation lookups read with the same flag), so grids, charts, KPIs and totals
agree. The generated client's `get` takes no `includePendingDrafts`: it reads
mainline (with a session's staged values when given one). History reads (`field_history`, `change_set_diff`,
`recent_activity`) are unchanged. Record grants apply to the canonical image
and, when a draft or staged value changes a record-predicate field, to the
overlaid image too; field grants are unchanged, so a draft never reveals a
field the reader cannot read. Off, or when no pending draft wrote the read's
model, the read is exactly the canonical read (a cheap check of pending change
sets skips the draft scan); otherwise draft candidates are limited to the
read's records through a `stage = 'draft'` index on each version table. Drafts
saved before `written_fields` was recorded (before comp-canvas v23 and its
sibling releases) have none and contribute nothing to Show drafts (greenfield:
no backfill). There is no draft ownership. The canvas marks each value
`pending_draft` names with a quiet "draft" tag naming the draft on hover, and
a draft-created record once on its name; such a record is read-only in the
canvas (it is edited in Review), as staging needs a mainline record. Work rules evaluate over mainline and the
session's entries, never over pending drafts. The canvas reads with the flag on by default (its
header's Show drafts, view state), and so do the agent's `find_records`,
`aggregate` and `describe_workspace` selection reads. These tools accept the
optional boolean `include_pending_drafts`. Pass `false` to hide saved drafts
awaiting approval. Persisted session edits still apply under current grants.
`find_records` returns up to 25 matches by default. Its `has_more` flag is
true when another match exists and false at the end. A full page at the
100-record maximum returns null because the query cannot look past that
page. Continue with the next offset before treating those results as complete.
The `view` in each successful answer reports `session_id`, `as_of`,
`include_pending_drafts` and `includes_persisted_session_edits`. Draft inclusion
describes the read scope even when no draft contributes. The tools use the
session's stored date and cannot read the browser's local Show drafts setting
or edits the browser has yet to send. The web Canvas header's Copy for agent
prompt carries the active Show drafts value for those three reads and directs
the agent to use the session's stored date. The prompt identifies the session
by ID. A copy from the session menu still uses the plain session handoff.

Tombstoned or ended records, retired relationship lists and archived or inactive custom fields mark affected
entries, proposal changes and anchors `gone` (`record_gone` or `field_archived`).
Current read grants still apply; gone targets are not authorization failures.
Get, unstage, discard, duplicate, archive and replays remain usable.
Overlay reads and aggregates skip gone entries. Save requires `confirmed_stale`
with the target, `current_version` and `gone` reason, and leaves confirmed gone
entries out of the writes; canonical apply knows nothing of sessions. If nothing
is left to write, Save clears the overlay and returns `change_set: null`
without writing canonical data. A confirmed-gone record restored before the
write is not written: its staged change is dropped.

A rule is a target field, an optional boolean `condition`, a `value` and typed
`parameters`. Condition and value are derived expressions (`DerivedExpr`) with
`parameter` references, type-checked by the same inference as derived fields
and evaluated by the same SQL lowering, so rules and derived fields share one
arithmetic: 28-significant-digit half-even division, null on division by zero,
and unit-safe money (a unit mismatch is null). `relation_field` reads an active
stored field of the related record through an authorized lookup of the related
model, over the same overlay; a lookup is read only when an evaluated branch
uses it. A rule runs as the ordinary authorized query over the session's
overlay, excluding its own earlier outputs, and stages one entry per matching
record with the rule author's provenance. Rules skip fields holding any other
entry, so a manual edit always wins and the first rule to hold a field keeps
it; rule create and parameter responses report `overlaps: [{rule_id, records}]`
for cells another rule actually held. A null value or a false or null condition
stages nothing. Re-parameterizing re-evaluates the rule: outputs of records that
left its match set are deleted, and remaining outputs keep their first baseline.
Removing the rule deletes its outputs.
A person who saves outputs of a human-authored rule with parameters last
changed by an agent gets the existing agent involvement indicator in Review.
The person still owns the rule and its staged outputs. Review shows involvement
without exposing the connection or turn. Changing the parameters again as a
person clears that attribution.

Save always writes one draft; there is no Save mode and a request names
none. An approver publishes it through ordinary draft approval
(`kernel_approve_draft_change_set`), which refuses a context marked as an
agent unless the host has bound that exact draft for an instructed approval. A canvas approver's "Save and approve" is that Save followed by that
approval of the draft it wrote, through the host's approve route (approvers
only); a refused approval leaves the draft pending in Review. Under a declared
authorization policy, Save routes through canonical draft apply, which enforces
current CRUD and read grants (`write ⊆ read`) on every staged write before
clearing the overlay (any unauthorized write rolls back without changing
overlay or revision), and copies only open threads that are unanchored or
anchored to saved entries. A saved deletion carries open discussion of
that record and its fields. The change set's `entry_notes` maps
`model:record:field` to a field note and `model:record` to a deletion note.

Connected agents inspect staged field edits with `read_entries` and pending
record removals with `read_deletions`. The latter uses the separate
`work_session.read_deletions` capability and returns the revision and
authorized deletion summaries. A header-only read remains available for
recovery. Use `stage_delete` or `unstage_delete` with the observed revision,
model and record ID. A staged deletion removes the record from working
views and totals. The owner can undo it in Unsaved changes. Agents may
only undo their own removals. While deletions are pending, direct the person
to Unsaved changes instead of calling `request_save`. On retry, `pending_deletion` reports current
state, including an intervening Undo or restaging.

A session with staged deletions requires `include_deletions: true` on Save.
Send it only after presenting the deletions for that revision. Omitting it
refuses the entire Save. If a deletion target changed or is gone, undo the
deletion and review the current record before staging it again. Edits and
deletions are submitted as one draft. Save requires an active trusted human-kind membership. Actor kind belongs to
the principal/actor membership, not a claimed request source. Distinct human and
agent principals may bind the same owner actor while retaining their own kind.
Save acts on the overlay identified by the expected revision, requires explicit
confirmation of changed canonical versions, and invokes ordinary canonical
apply once for one draft change set (Save rechecks the observed versions
under the draft's locks). A failure rolls back both
working state and canonical apply. Each Save is its own change set; a session
does not keep its pending drafts in its overlay; a read with
`include_pending_drafts` shows them (and everyone else's) over mainline.

## Drafts, Reverts, Imports, Agents

A confirmed Review decision keeps
that change set’s controls busy until its request and any post-action reload
settle. Other change sets remain actionable. A request failure leaves the
decision available to retry.

### Draft threads

A human Save copies the session's eligible open threads onto
the new change set in the same transaction, in the session's thread shape, so
the workspace reads the discussion of every sent change. Resolved threads and
thread proposals stay in the session, and the session keeps its threads.

A session discussion can target a visible unsaved row or field. On Save or
agent submission, the session hides that discussion until the original draft
is approved. It cannot follow another creation with the same ID. An agent
submission never copies private session discussions into Review. After approval,
the original session thread and replies to it stay private on later Saves.
Start a new thread to include a comment with a later proposal.

`kernel_draft_threads(request)` reads and answers them. `get` takes
`change_set_id` and returns `{id, status, actor_id, notes, discard_reason, entry_notes,
created_at, source_kind, source_ref, threads}` for any status. The author is
null without history actor visibility. The Canvas client’s `drafts.get(id)`
reads one proposal summary without exposing the private source session. If the proposal was replaced
and the caller can currently read its immediate successor, `get` also returns
`replaced_by_change_set_id`. For a revision, `get` returns `replaces_change_set_id`
only if the caller can currently read its immediate predecessor. The two
links are independent. The status, notes and threads still belong to the
requested proposal.

Standalone Review opts into `include_revision_changes: true` on `get`. When
both adjacent versions are readable and comparable, `revision_changes` lists
field corrections by model, record, effective start and field. Each entry
contains the previous and revised typed values in `before` and `after`.
Enum edits carry the recorded labels in `before_enum` and `after_enum`,
including when only one side proposed the field. Later renames leave these
labels intact. An absent side means that version did not propose the field. An explicit
null means it proposed a clear. Returning to a published value still counts
as a correction. The approval preview continues to show the effect on
published data.

A record dropped during conflict resolution shows its earlier proposed
values as withdrawn at each proposed date. The other edits remain comparable.
An empty list means the recorded field edits match. An omitted list means
no comparison is available. Review keeps the authorized version links and
full preview for other changes to the record set, schema, dates or lifecycle,
and when it cannot compare every field.

`by_session` takes
`session_id` and returns `{id, status, notes, entry_notes, created_at, threads}` for every change set the
session saved or submitted (pending, approved or rejected), newest first, so the author sees reviewers' replies; only the session's
owner may list them (as work-session `get`). `reply`
(`thread_id`, `message`) appends a message and returns it; `resolve`
(`thread_id`) marks the thread resolved and returns it. Both require
`request_id`: a replay answers from current state, and a reused id with another
payload fails `idempotency_conflict`; reply and resolve receipts count toward
the threads' 8 MiB cap. Anyone who may read the tenant's drafts
(`kernel_draft_require_scope`) may `get`, reply and resolve by id; the kernel
has no approver role. A work session's changes are private to its owner. Once
saved, they belong to the workspace. The Canvas host lets Viewers, Drafters
(host members) and Approvers read drafts (pending, published or rejected),
their diffs, threads and authors. A Drafter or Approver may reply on any
thread. Resolution requires write access and either draft authorship
(ownership of its source session, `source_ref`) or current approval permission.
The host checks this in the same transaction. Its `get` answers `can_resolve`
in place of `source_kind` and `source_ref`, and its drafts list and activity
feed leave out a work session's `source_ref`. In Review and the session's
saved-draft discussion, `createCanvasClient` with `canDraft: false` hides
Reply and Resolve while leaving the discussion readable. Existing clients
that omit `canDraft` keep their previous controls. Only an approver publishes,
discards, reverts or edits notes. An agent, by membership or
context mark, may reply and resolve. Replies and resolutions work at every
status, so threads stay with an approved or discarded change set. Review cards,
threads and the Comments pane name a record and every related record by its
title column (the model's `display_field_id`, which the generated definition
carries for every lookup), read from published data at the session's as-of; a
name still loading shows as `…`, and no surface shows a record id. Agent
contexts may write draft thread replies and resolutions, as with work sessions.

`kernel_list_draft_change_sets` takes an optional `status`: `draft` (default)
lists pending drafts, and `discarded` lists rejected drafts with their original
`notes`, `discard_reason`, `replaced_by_change_set_id`, and `entry_notes`.

`kernel_discard_draft_change_set` accepts an optional `reason` string and stores
it in `change_set.discard_reason` without overwriting `change_set.notes`.
A repeat discard confirms the draft is rejected. It preserves the original
reviewer and reason even if the new request supplies a different reason.
A replaced proposal returns `draft_status_conflict`.

Pending drafts are immutable in their writes: editing a pending draft before
approval replaces it via `kernel_replace_draft_change_set`, which atomically
discards the original draft (recording optional `discard_reason`), stages the
replacement with `mode = 'draft'` via `kernel_apply_change_set`, and links
`replaced_by_change_set_id` on the discarded original. Any failure in staging
the replacement rolls back the discard in the same subtransaction so the
original draft stays pending. Exact retries with the same replacement
`idempotency_key` and `reason` replay the original replacement receipt;
mismatched statuses fail with `draft_status_conflict`, and reusing an
`idempotency_key` owned by another change set fails with
`idempotency_conflict`.

For targeted corrections, supply `replacement.idempotency_key` and
`replacement.corrections` instead of `replacement.writes`. Each correction
identifies an ordinary proposed snapshot by `model_id`, `record_id` and
`effective_start`. Its `values` object maps previously proposed fields to
typed values or JSON null to clear. Other writes and the change type
carry forward. Notes stay on the original proposal under its original access
rules because the replacement may have different readers. Omit `notes` and
`change_type_id`. Use `update_notes` to add notes to the replacement.
The original writes must have explicit record IDs and fixed `YYYY-MM-DD` dates.
Neither the original nor
the corrections may use `lookup_or_create`.

A publication or reversal affecting any proposed record after submission
returns `stale_draft` with a `record_changed` detail per affected record.
`kernel_approve_draft_change_set` (`drafts.approve`) and targeted corrections
(`drafts.replace` with `corrections`) both emit one `record_changed` detail per
changed `(model_id, record_id)`.
A detail with `deleted: true` means a proposed edit falls on a date when
the record is deleted. Drop the record or restore it separately before
retrying. A later deletion alone does not prevent an earlier edit.
Copy each detail's `model_id`, `record_id` and `observed_order` into
`replacement.resolutions` with `choice` set to `keep` to apply the proposed
edits against the current baseline or `drop` to omit that record at all
dates. Omit corrections for dropped records. At least one write must remain.
A newer change invalidates the choice. Keep the same corrections and choices
when retrying a completed request.

Drafts are a per-write mode, not an app-level capability toggle. Under a declared authorization policy, the runtime enforces a monotonic permission hierarchy (`approve ⊂ write ⊆ read`):

- **Write & replay authority:** Every mainline or draft write (`apply` and idempotent replay), draft management operation (`update_notes`, `discard`, `replace`), approval (`approve`), and revert (`revert`) derives authority from existing `create`, `update`, and `delete` model+field+record grants (no separate draft CUE verbs) **and** requires `read` grants on written/changed fields (plus `$id`, or all non-null predecessor fields on `delete`) against before- and after-images.
- **Draft-only writes:** A grant with `draft_only: true` contributes writes only to staging, submitting a draft and managing the caller's own draft. Managing another author's draft, approving, reverting and writing directly require unrestricted writes on every affected model. Read and history access are unchanged. Other active roles can still supply unrestricted grants. Omitting the option preserves existing behavior.
- **Draft management:** `update_notes`, `discard`, and `replace` require current write+read grants on every write in the draft **and** either original draft authorship (`cs.actor_id = request_actor`) or human authority (no revoked-author bypass; non-author agents are refused). Targeted corrections additionally require approval access to the original proposal and write access for the replacement.
- **Read visibility, projection & uniform metadata disclosure:** `list_drafts`, `read_draft`, `draft_threads`, `change_set_diff`, and `recent_activity` authorize on touched fields (`written_fields` for drafts; before/after diff for mainline), project `read_draft` and `change_set_diff` per field by caller `read` grants (tombstone rows return empty payloads), and uniformly withhold `actor_id` and free-text notes (`notes`, `discard_reason`, `entry_notes`, thread messages/authors) unless matching `$historyActorId` / `$historyNotes` grants allow them across all statuses.
- **Approve & revert:** Require human authority, re-authorize after acquiring canonical `FOR UPDATE` locks, and re-authorize relation targets on approve.
- **Agent runs:** `kernel_record_agent_run` and `kernel_update_agent_run_status` require active membership, reject turn-marked agents, and bind `actor_id` to the current trusted actor.

Saving a draft validates and reserves its complete write set, locks written subjects and required relation targets canonically, rechecks the ordered mainline baseline, and only then records `created_order`. It writes `stage = 'draft'` version rows and a `status = 'draft'` change set with null `applied_order`; it does **not** close, reopen, supersede, or otherwise mutate mainline version rows. Same-date draft values may overlay the ordered mainline winner, but duplicate ordinary `(change_set_id, record_id, effective_start)` snapshots remain invalid.

A draft that creates a record may also create the record-table identity row so version rows have a stable subject. That record row is not visible without an earlier draft or mainline version, and discard does not delete it. It flips draft version rows and the change set to `discarded` without allocating a mainline order.

For instructed correction, the host binds one exact pending proposal to
the connection and turn with `kernel.agent_revise_draft_id`. The agent may
submit targeted corrections under the person's current authority. The
replacement remains pending. The original decision and the new proposal
refer to the same agent run, and an identical retry preserves that run.
This action grants no standalone discard, approval or direct publication.

An enabled agent acting on a person's instruction can approve one exact draft. The host binds the target, agent connection and turn for the transaction. The kernel checks the person's current authority even on apps without a declared policy, records the executing run separately from the original proposal, and preserves the first decision on retry. A replacement needs its own approval. This delegation grants no authority to revert.

Under a declared authorization policy, approval requires a trusted human actor whose request actor matches the authenticated binding (without one, the actor is not bound yet; follow-up ad.51.5). It loads the complete draft, locks subjects and restored relation dependencies canonically, and performs stale-draft, lifecycle, relation, and unique-field validation before allocating a fresh `applied_order`. It then flips draft rows to `mainline`, sets `applied_at`, closes displaced same-date winners, normalizes timelines, and finalizes the change set as mainline atomically. Approval rejects as stale if a touched record received a mainline version whose owning change set has causal order after the draft's locked creation baseline.

Revert is mark-as-reverted, not a forward-inverse replay. The kernel prepares the target's complete row set and every candidate predecessor, includes declared/custom relation targets inherited by restored snapshots in the canonical lock set, locks and rechecks those dependencies, and only then allocates the revert change set's order. A target is a tip only when no outside row wins at a later effective date, by same-date lifecycle priority, or by greater same-date `applied_order`; rows inside the target change set do not conflict with one another.

The kernel flips the target's version rows to `stage = 'reverted'` (clearing their `applied_at`), rebuilds each affected timeline from the remaining semantic order, and restores the greatest lower-order same-date ordinary predecessor before falling back to an earlier effective date. The audit action is a new `status = 'mainline'` change set with `source_kind = 'revert'`, `source_ref = <target_change_set_id>`, and no version rows of its own. History annotates reverted rows by joining that source reference. The target change set stays `status = 'mainline'` and preserves its historical `applied_at`. Reverting a revert is not supported in V0. Reverting a record creation releases the orphaned external key only when no remaining draft or mainline version references that record.

Dry runs use the same preparation, canonical locks, predecessor/overlay, relation, unique-field, lifecycle, interval, draft, and mainline paths as committed apply. After locks, they use transaction-local synthetic orders and roll back all record reservations, change sets, versions, idempotency results, and sequence effects. Multi-change-set dry runs increment only the local synthetic order.

Import preview is a dry run. The caller retains the resolved input (including
the request ID, effective date and related record IDs), schema revision and
chosen mode. Arrusted does not persist the upload, mapping or preview under an
import ID. Hosts that need to resume after a restart must retain this request.

Both direct and draft import updates carry the subject's reviewed version as
`ifVersion`. Preview resolves it at the effective date for matched and explicit
IDs. For an explicit ID before its first version, preview instead sets
`beforeFirst` and pins the first published version. The kernel checks
`before_first` with `expected_version_id` under lock. That future image
guards identity and access and supplies no values to the opening row.
An ordinary update pins its starting version, not the end of the period.
A programmatic caller can supply the version directly. Creates have no
version guard. If any subject version differs at Save, the whole change set
is refused. Preview again after a confirmed conflict. If the reply was lost,
retry the exact prepared request without matching or refreshing versions.
The kernel checks current authority and returns the existing receipt for an
exact committed replay. Changing a committed request under its existing key
is a conflict.

Apps install CSV and recurring integration imports through the public
`arrusted/import`, `arrusted/import/server`, and `arrusted/import/ui` exports
(backed by `packages/work-session-tools/import/` and `packages/canvas/data-importer.tsx`),
plus the MCP App `open_importer` door over `/api/canvas`. Legacy
`@autograph/csv-workspace` was removed in `#125`; see `docs/import-principles.md`
for the current contract.

In scopes that declare an authorization policy, canonical writes and receipt
replays require a current trusted actor binding and authorization. New mainline
writes require human authority, an administrator-provisioned service actor
passing the reserved source-identity gate, or a registered background agent
satisfying `agent_writes.allow_mainline`. Membership, scope, fence and field
and record permissions still apply. Draft approval and revert require human
authority. Without a declared policy, the app supplies the trusted actor and
the kernel does not generally require a membership for canonical writes,
approval or revert. Existing agent bindings still constrain those operations.
Work-session Save and other human-only session operations require a
trusted human. Human provisioning must explicitly bind `actor_kind = human`.
Omission defaults to agent. Protected installer plans and approved access
inspection require an explicit human or agent classification.

Installer seed defaults during release activation have a separate installer-only exemption: they
preserve each seed template's `source_kind` provenance and write through the
schema-admin installer seed path. The revoked internal apply executor accepts
installer seed authority only from that path. Runtime callers cannot supply it
through request fields, session settings or runtime role grants; direct runtime
`system` provenance is rejected. Seed writes retain normal validation,
constraints, idempotency and atomic rollback.

A connected agent can submit its entire directly staged working set with
`submit_draft`, the session ID, expected revision and a stable request ID.
The host must enable submission and lookup for this connection. A grant ID alone only identifies the connection.
By default the connection must own every edit, creation and deletion. Leave
mixed work and restorable human edits for the person to Save in Canvas.
Only when the person explicitly instructs the agent to submit the entire
working set may it send `whole_session: true`. The host must separately allow
this with `canSubmitWholeSession`. Never broaden a failed request automatically.
The run records authorship for each contribution without copying field values.
Stale records still require human review in Canvas.
Submission creates one draft with an agent run and leaves private discussions
in the session. The receipt returns `change_set_id`, `submitted_revision` and
the live session `revision`. After a lost reply, retry the original request
unchanged or call `submission_outcome` with the same session and request ID.
Lookup checks the original connection and current read access at every step.
It returns the original ID and submission revision plus `current_change_set_id`,
`status`, `decision_outcome` and `decided_at` for the latest replacement.
An unavailable outcome does not establish that the submission failed.
This operation grants no direct publication or approval authority.

On explicit instruction, an enabled connection can use `publish_staged`
with the same session and revision guards. The host binds
`kernel.agent_publish_session_id` to this session for the transaction.
Only this connection's own changes qualify. Mixed work, stale records
and draft-only permissions leave the working set intact. The current
human's mainline grants apply to every write. The change set links to
the connected agent run and records no draft decision. A successful
receipt contains `status: "mainline"`, `change_set_id`, `submitted_revision`
and the current session `revision`. After a lost reply repeat the same
request, including its original revision and request ID. A retry never
publishes newer edits.

A registered background agent uses
the [Agent Run Ledger](#agent-run-ledger) and the
[generated background-job operations](generated-data-operations.md#background-jobs-that-submit-drafts-or-publish).
Its applied writes link the original agent run through `source_kind = 'agent'`
and `source_ref = <run_id>`. Direct publication creates its own change set
without a draft decision. Approval acts on the exact existing draft and
records a separate human actor.

## App And Library Contracts

An app contract is deliberately small:

```text
App {
  id
  label
  schema
  connectors
  agents
}
```

The kernel reads app id, customer id, and schema revision. Connectors, agents,
workflows, prompts, and surfaces are app-owned unless a kernel contract
explicitly names them. An entity's ordered import identity is owned by its
domain library; app workflow policy remains app-owned.

When review comments talk about app model or field IDs "drifting," name the
actual authority. The kernel schema is generic and has no awareness of a
particular app's model catalog. HC field/model literals can drift against
HC-owned schema declarations or generated HC client artifacts, not against a
kernel-owned list of app fields.

Libraries may provide:

- generated-client helpers
- import/source artifact helpers
- reusable review and diff components
- app shell options
- connector scaffolds
- agent scaffolds
- reference implementations

Checked-in app-generated clients are app-owned artifacts, even when exposed
through private package subpaths such as `@autograph/hc/generated-client`. Those
subpaths exist so TypeScript tooling and static analysis can see the same
generated artifact that the Rust app servers embed and serve from
`/generated/*-client.ts` and `/generated/*-client.js`; they are not a generic
cross-app runtime API.

Libraries must not own app-specific matching policy, derived domain values, product workflow rules, or kernel invariants.

Reusable domain blueprints (formerly in-tree `packages/domain-libs/` +
`packages/engines/schema-catalog`, now published in
[`withAutograph/model-home`](https://github.com/withAutograph/model-home)) are an
app-agnostic, optional starter layer between Libraries and Apps. They provide
copyable `#AppManifest` CUE schemas, optional `catalog.json` seed vocabulary,
and integration recipes; apps own their active schema and workflow decisions
after adoption. Domain blueprints must not own I/O, derived app values, product
workflow rules, or kernel invariants.

## Human membership source

Select the membership source at installation. The migration coordinator
defaults to Better Auth and retains existing schema digests. With
`ARRUSTED_IDENTITY=app` (programmatic `identity: "app"`), it binds the
restricted runtime principal and reconciles declared non-human actors.
The application owns authentication and human membership updates. The
coordinator installs no Better Auth tables, grants or membership trigger.
Apps allocate distinct IDs for humans and declared actors. Migration
rejects a declared actor ID already held by an active or inactive human.
A stable app-managed marker occupies the ledger's existing `auth_hash`
field. An apply or retry with a different identity source must stop before
changing the database. A missing provider package never selects the mode.

## Protected app actor bindings

The app database owns `kernel_actor_membership` for each runtime principal,
app, organization, actor, and role. The read-only `kernel_read_actor_binding`
entrypoint returns the exact `{ appId, actorId, organizationId, role, active,
fenceGeneration }` row or `null` for a missing assignment. It checks the current
session's runtime capability and exact app/organization scope; it grants no raw
membership-table access. The generated server bridge exports
`readPostgresAppActorBinding` for this read through the app's runtime pool.

Historical protected-installer activations marked runtime scopes with
`actor_binding_required = true` (the v1 `protected-installer` package has been
removed; the enforcement rules below still apply to scopes where
`actor_binding_required = true` is active). Activation is monotonic; ordinary runtime
principals cannot assign, reopen, advance, or clear bindings. Existing legacy
scopes retain their prior profile until this trusted activation. For protected
scopes, runtime authorization requires the current active actor role and fence
inside the actual operation transaction, holding a SHARE lock on that exact
membership row until commit. A concurrent protected revoke waits for an already
authorized mutation to finish before its closure can be accepted; later stale
mutations are denied. This scope check applies independently of model policy.
`createPostgresDataContext` accepts
`actorBinding: { role, fenceGeneration }` from the verified server boundary and
sets transaction-local bindings, clearing earlier connection settings first.
Omitting or replaying an old binding is denied for protected scopes.

## Request transactions & retired HTTP mutation replay

`createPostgresDataContext` exposes `requestTransaction(run)` so one Server
Action may perform multiple generated operations in a single PostgreSQL
`READ COMMITTED` transaction. Nested generated operations reuse the active
connection. Standalone `listAll` calls on `PostgresDataContext` run inside
`readSnapshot`, a `REPEATABLE READ` transaction enforcing the closed read-only
entrypoint allowlist (preserving PostgreSQL `FOR SHARE` actor-binding locks)
and rejecting mutations; when called inside an active `requestTransaction`,
`listAll` reuses that transaction and connection (note that concurrent
commits under `READ COMMITTED` can shift offset-paginated pages). Direct calls
to `readSnapshot` inside an active `READ COMMITTED` transaction still reject.
Application idempotency keys require equivalent canonical writes across retries.

The legacy v1 protected-Gateway HTTP replay protocol (`http_replay.rs`,
`protectedHttpRequest`, and `packages/canvas-host/policy/*`) has been retired.
The [0.3 installer](../packages/schema-compiler/src/sql_runtime/installer.rs)
removes `kernel_http_mutation_guard` and `kernel_http_mutation_record`. The
database no longer consumes Gateway nonces or verifies Gateway request expiry.
The application authenticates the request before opening its data context.
Idempotency protects equivalent retries of a write. It does not authenticate
the request or establish whether it is fresh.

All canonical write RPCs retain their direct `kernel_request_marked_agent()`
guards. By default, agent-marked transactions are limited to working sessions and
draft thread replies and resolutions. Submission, revision, approval and staged
publication each need their own [host permission](#connected-staging-and-submission).
Revision, approval and publication are also bound to one exact draft or session
for the transaction.

### Runtime release verification & Next.js tracing

`verifyCheckedRelease(releaseDirectory, sourceCue, { requireSqlAssets })`
verifies the checked release manifest and member checksums. In
`NODE_ENV === "production"`, successful runtime verification
(`requireSqlAssets: false`) is memoized in-process per
`(releaseDirectory, sourceCue)`; strict installation checks
(`requireSqlAssets: true`, or `readAndVerifyCheckedRelease`) and non-production
environments always bypass the cache and re-read disk so local rebuilds,
installations, and tamper tests always verify fresh bytes.
`requireSqlAssets` defaults to `false` so serverless runtimes can exclude
migration-only `sql-bundle.sql` and `sql-manifest.json` from Next.js tracing
(`outputFileTracingExcludes` in `nextAppConfig`), while still verifying their
checksums whenever present on disk and requiring them when `requireSqlAssets:
true` (such as during release installation). `nextAppConfig` scopes
`assets/mcp-app.html` tracing to `"/api/**"` and `"/**/api/**"` so `/api/mcp`,
`/<appId>/api/mcp`, and future `/api/arrusted/[...all]` handlers include it
without bloating UI/RSC routes.

## Generated application operation projection

For generated Next applications, the default request path is Server Components
with request-dependent work inside narrow Suspense boundaries. Follow
[Request-time Next rendering](guides/request-time-next-rendering.md) when adding
authenticated forms, uncached reads, or request-specific tokens; validation must
observe resolved content and persisted mutations, not only a rendered shell.
Server Components and app-owned Server Actions use generated TypeScript operations and
the generated PostgreSQL runtime. CUE remains schema authority. Model-specific
CRUD is a projection of audited lifecycle operations, not direct table access.
Generated mutations take values/changes separately from execution options.
Typed record and pending-create references normalize to canonical relation keys;
model and scope provenance are checked without granting authorization. Atomic
batches and idempotency keys remain explicit.
Business actions remain app-owned. Ordinary Server Action exports define browser
exposure; apps own authorization, input parsing, workflow composition, and route
invalidation. No separate action configuration or binding adapter is required.
Dedicated `actions.ts` and server-only `data.ts` modules belong to their route
feature; shared features move together under `features/<feature>/`. The shared
`app/data/` DAL binds trusted context per invocation; its feature functions return
explicit, authorized presentation fields. Generated model records
are not automatically safe UI DTOs. Share connections, never mutable principal
context; preserve resource authorization when extracting reusable workflows.

The schema generates the vocabulary; features compose it into workflows and views.
Schema-owned vocabulary includes fields, scalars, enums, relations, canonical
keys, write options, accepted create/update and form fields, selection inference,
persistence receipts, and form errors. Feature-owned usage includes form subsets,
action state, route interpretation, presentation disclosure and reshaping,
filters, ordering, limits, `asOf`, metrics, and workflow decisions. Projection
never grants authorization. Trusted server context owns authentication,
app/customer/tenant/actor resolution, checked release identity, credentials,
pooling, and local-demo restrictions. Generated database policy enforces
operation, field, and record authorization for policy-enabled releases; apps
retain resource-specific checks for policy-absent releases. Consolidate
imports, not ownership: infer generated field aliases and reuse one readonly field
tuple for parsing and error mapping, while `app/data/` owns authorized reads and mutations and returns minimal DTOs. Never move request scope, credentials, or authentication
into CUE; persisted actor and audit fields remain valid app-owned schema fields.

The host derives trusted app, customer, actor, source, and release context.
Every generated operation authorizes its capability. One pooled connection and
transaction bind scope, timeouts, and active schema revision for each write.
Browser inputs cannot override these values. Generated database runtime roles
remain restricted to capability entrypoints and forced tenant isolation.
Optional CUE authorization policies add model, field, and record grants inside
the database. The host authenticates the human; database memberships explicitly
authorize its runtime principal to delegate an actor in that tenant. Generated
queries apply the policy before filtering, counts, aggregates, and pagination; atomic writes
and replay receipts require current permission. Historical data uses current
policy against the requested temporal image. Legacy releases without policy
retain tenant isolation. Native or raw request paths that cannot enforce a
declared policy reject that capability explicitly.

Declarative aggregation reads authorized mainline rows at one `as_of`, optionally
overlaid with an owner session through `work` at its fixed date.
`count` and `countBy` use the same PostgreSQL aggregate path. Requests permit
at most two grouping dimensions, eight metrics, and 100 result groups; excess
groups fail rather than truncate. Group, bin, and metric fields require read
authorization. Numeric metrics return decimal strings, with null for empty
non-count results. Money metrics separate currency and period; they never
convert or sum across units. Bins include explicit underflow and overflow groups.
Derived fields, compiled or tenant-authored, are filter, order, select, group,
bin, and metric fields like their stored type. A derived value is authorized
exactly when every stored field its expression reads is authorized; derived
field IDs are not separately grantable. Derived and computed number and money
reads return canonical decimals (no trailing fractional zeros or `_`
separators), so a derived copy of a stored `100.50` money amount reads as
`100.5`; working-session rule outputs built from them, including a bare money
parameter, stage the same canonical value.

A `kernel_data_query` request may also declare up to eight `computed` columns,
`{ id, type, expression }`, in the same derived-expression AST. They are
validated with the same rules and codes (reported as `contract_validation_failed`
naming the column), may reference stored, derived, and other computed fields of
the queried model, must not reuse a field ID, and are never stored or visible to
any other request. They are select, filter, order, group, bin, and metric fields
exactly like derived fields, returned as `custom_fields` entries under their ID,
and authorized through the stored fields they read. Only the computed columns a
request reads are evaluated; a column another column reads is expanded inline.
Promoting a computed column creates a derived custom field with the same
expression; if it reads other computed columns, promote those first or inline
their expressions, because a derived custom field can reference only stored and
derived fields. Like derived values, computed values read the request's image:
mainline rows, overlaid with the owner session when the request names `work`.
A computed `relation_field` reads its related value through the same authorized
lookup as a derived one, and a computed `parameter` is rejected with
`unsupported_derived_expression`. The query API accepts no ad hoc value overlay.

`packages/engines/derived-expression` evaluates the same AST in TypeScript so
interfaces can preview derived values over staged edits without a round trip.
It is non-authoritative: persisted, aggregated, and agent-visible values come
from the kernel. The compiler, the SQL runtime, and the TypeScript evaluator
must agree on every case in `packages/contracts/__fixtures__/derived-expressions.json`,
including nulls, division by zero, decimal precision, comparisons, and
money-rate normalization. Callers supply related records' stored values for
`relation_field` and typed parameter values for working-session rules.

See [Generated Data Operations](generated-data-operations.md) for the generated
DTOs, exact query and payload bounds, lifecycle semantics, and verification.

Runtime validation lifecycle hardening: `app:runtime plan` is read-only and does
not allocate private state. `prepare <app> <environment> --checkpoint-only`
allocates private credentials and resource identities without starting PostgreSQL
or installing a database; Builder encrypts that checkpoint before full preparation.
Mutating lifecycle commands take an exclusive private
sibling `.lock` file; concurrent callers must retry. After an interrupted command,
an operator may remove that lock only after verifying its recorded process has
exited. State publication uses atomic rename. Local runtime clusters require
SCRAM password authentication and verified `data_directory` ownership before
reuse, verification, or cleanup. Legacy trust-authenticated fixtures must be
stopped and removed by their owning operator before preparing a replacement.
The restricted Auth runtime principal can read, but cannot mutate, the
operator-owned `app_actor_assignment` table. The runtime verifies this privilege
boundary along with release and actor membership. Checked release app and version
identity must agree with the checksummed artifact. Kernel version preconditions
and PostgreSQL serialization-failure retries preserve their existing concurrency
contract; write-capable runtime transactions use PostgreSQL `READ COMMITTED`
isolation, while standalone `listAll` reads on `PostgresDataContext` use
`readSnapshot` (`REPEATABLE READ` enforcing the closed read-only entrypoint
allowlist, preserving PostgreSQL `FOR SHARE` actor-binding locks, and
rejecting mutations). Nested `listAll` calls inside an active
`requestTransaction` reuse that transaction (where concurrent commits can shift
offset-paginated pages under `READ COMMITTED`), while direct `readSnapshot`
calls inside `READ COMMITTED` still reject.

### Protected app grants in Gateway principals

> Historical v1 protocol. The packaged 0.3 runtime has no protected Gateway.
> See [request transactions](#request-transactions--retired-http-mutation-replay)
> for the current boundary.

The EdDSA Gateway principal can carry `appActorGrants`, a nonempty array of
`{role, fenceGeneration}`. Roles are unique valid app role IDs; each generation
is a nonnegative safe integer from the active Auth assignment row. The trusted
Gateway verifies the human session, organization membership and app access
before reading these rows through `requireAppGrantContext`. It resolves this
context afresh for every request. Trusted composition selects protected apps
through `requiresAppGrants`; Spend Review must be enrolled in that policy before
its consumer switches to these claims. This shared SDK does not declare app IDs
or change the currently deployed composition. Ordinary legacy principal
readers remain compatible, but `requireVerifiedAppActorGrant` rejects a missing
claim, another app/actor/organization, or an ungranted role.

The application chooser filters managed apps through the same current
`requireAppGrantContext` authority for the authenticated actor and each explicit
organization. Repeated classification of an app used by multiple organizations
shares one promise within that render; each actor-and-organization grant is
still checked separately, and later renders read current authority again.
A named app role or explicit role-less admission can make the app available.
Organization catalog membership alone cannot select a managed app,
including through a requested `next` path or sole-app redirect. Only an
`app_access_required` 403 omits a managed app before organization and application
selection; tenant-membership and unavailable-authority failures remain errors.
Pre-existing memberships retain their organization entitlement policy for
unmanaged applications; protected-join-created memberships require explicit app
access there too. This navigation projection grants no access:
the Gateway and application reauthorize the eventual request independently.

Consumers first verify the principal with the public JWKS, including method,
request target, issuer, audience and expiry. The signed `jti` is a request
identifier; public-key verification does not consume it or prevent replay.
For a protected mutation, the consumer must atomically check/consume its
issuer/audience/JTI in a durable replay store bound to the actual method, target,
body digest, actor, organization and grant generation inside the mutation
transaction. A repeated nonce cannot authorize another mutation; an allowed
idempotent retry must resolve through the existing same-operation result.
Neither principal verification nor the grant helpers implement that replay store.
The grant claim is
an authorization observation, not a live grant or proof of human sign-in.
Before a mutation, protected consumers must compare the role and generation
to current authority in their own app database. The SDK
`requireCurrentVerifiedAppActorGrant` accepts only a scoped current-binding
reader and rejects a missing, inactive, rebound or different-generation row.
The consumer must execute this reader inside actual mutation authorization; the
helper does not create bindings or make an out-of-transaction read atomic.
The protected generated-app installer revokes the shared Auth assignment and
reads it back before closing and reading back kernel actor membership. A retry
at the same fence completes the remaining effect after process loss. The SDK
only checks current app binding inside mutation authorization; it does not
implement the protected worker sequence. After an app binding closes, the
current-binding helper rejects an old signed claim.
The installer checks the operator fence after an Auth grant commit. For legacy
private grants, a lost fence or failed grant readback closes only Auth assignments
still at that grant generation and verifies the organization projection. A newer
generation is not overwritten by this cleanup. Managed Production signup retains
its owned reservation and grant witnesses when a write, readback or authority
result is uncertain. It reports unknown; closure requires an authorized revoke
under a fresh higher fence. Operator fence calls remain outside Auth transactions.
JWT freshness alone does not prove immediate revocation.

Realm database credentials, Better Auth secrets, and Gateway signing keys must
remain in a trusted Auth/Gateway host. They must not enter generated app process
environments. An app process needs its own restricted database connection and
public verification configuration. A Services project environment shared by
all services cannot establish this separation through an app projection or by
unsetting environment variables in an app wrapper. Provider host/environment
separation and the app-binding consumer are separate required implementation
and deployment work; this signed-claim contract alone does not qualify them.
The private Auth schema history remains inaccessible to app/runtime consumers;
a schema target publication must expose sanitized target facts separately.

For protected API delegation, the trusted Gateway reissues an EdDSA principal
for the backend method and private request target, preserving the verified
actor, organization, app audience and `appActorGrants`. It adds a fresh JTI and
signed `bodySha256` (canonical base64url SHA-256), forwarding only the public
principal header. The actual backend target must match its signed target. `verifyProtectedAppApiPrincipal` uses a
public verifier and the actual request body; missing grants, a missing/mismatched
body digest, or method/target/audience rebinding fails closed. No realm credential
or app MAC signing secret is required for this protected path. Legacy API
principals retain the existing legacy delegation protocol; they cannot satisfy
the protected verifier. Delegation does not consume the JTI or replace the
required current-binding and atomic replay checks at mutation commit.

### MCP agent sign-in (OAuth grants)

In the default starter, Better Auth serves as the authorization server for MCP agents
(issuer `<public origin>/api/auth`), through the maintained `jwt`,
`@better-auth/oauth-provider` and `@better-auth/cimd` plugins. Each enrolled
app is one protected resource, `<public origin>/<appId>/api/mcp`. The base
scope is `work_session`. Request `offline_access` for a rotating refresh
token. Request `work_session_submit` alongside `work_session` to let an
agent submit its own staged changes for Review and check the result.
Registration alone grants no submission authority. Existing base-only
registrations can keep staging. A client whose registration does not allow
the extra scope needs a scope-aware registration and fresh consent before
it can submit. The starter verifies both token and current consent on use.
Submission alone never permits approval. The default provider can separately
authorize `work_session_delegate_submit_all` with `work_session_submit` for instructed
whole-session submission. With `work_session`, clients may request
`work_session_delegate_approve` for instructed approval,
`work_session_delegate_revise` for instructed corrections or
`work_session_delegate_publish` for direct publication independently. The host must also enable and enforce each action. An
app using another provider can supply verified permissions through its host.
The earlier development scopes `work_session_submit_all` and
`work_session_approve` do not grant these actions. Development clients
using them must request the new scopes and obtain fresh consent.

The trusted composition policy enrolls apps:
`PLATFORM_GATEWAY_PROTECTED_APPLICATIONS` (or `agentAppIds`). The plugins'
tables are always part of the realm schema and its runtime privileges, so the
Auth migration lane creates them; the plugins run only for an enrolled app.
Clients register by Client ID Metadata Document (`mcp-2026-07-28` profile,
pinned resolve-once fetch) or by dynamic registration. Dynamic registration
takes RFC 7591 public-client metadata only (the provider refuses
`skip_consent`; resources, key material, subject type and logout channels
are dropped), and HTTP redirects must be loopback. A client that omits
`application_type` and has only loopback HTTP redirects is registered as
native; an explicit `application_type` is kept, so a `web` client with a
loopback HTTP redirect is refused. A client that is not public (a metadata
document declaring `private_key_jwt`) is refused at consent and at issuance.
PKCE S256 is required. Access tokens are JWTs for 15 minutes (`aud` the
resource, `sub` the user, `azp` the client, `org`, `grant` the consent row
id, `scope`); refresh tokens last 30 days and rotate, and reuse revokes the
family.

A grant is one consent row per user, client, app and organization: the
`referenceId` is `agentGrantReference(appId, organizationId)` (the JSON array
`[appId, organizationId]`), and `(clientId, userId, referenceId)` is unique,
so concurrent Allows leave one row. A second app granted to the same client
in the same organization is its own grant, with its own consent page, id,
conversation identity and revocation; a new app never skips consent.
The shell's organization page (`/auth/oauth/organization`, skipped when one
organization qualifies) lists the user's organizations that grant the app and
where the user holds an active app assignment; the pick is stored for that one
authorization request (session, client, redirect, PKCE challenge, state,
resource) and re-checked at consent and issuance. It never changes the
session's active organization. The consent page (`/auth/oauth/consent`) names
the client (a metadata-document client by its verified domain, a registered
one as self-described), the app, the organization and the agent limits.
Deleting a grant also deletes that grant's refresh tokens and unexchanged
authorization codes, and no other app's, before and again after the consent
row is deleted. The token endpoint releases a response only if the consent
row its access token names still exists after the refresh row was written;
for a code or refresh exchange, it must also be the consent row the
presented credential was issued under (read with the credential before the
provider consumes or loads it). Otherwise it
deletes that refresh row and answers `invalid_grant`, so neither a refresh
nor a code exchange racing a revocation ever mints for a later grant of the
same app and organization. The shell serves
`/.well-known/oauth-protected-resource/<appId>/api/mcp` and the path-inserted
`/.well-known/oauth-authorization-server/api/auth`.

`requireGrantContext({ token, appId, kind })` is the one verifier, for both
grant kinds (`work_session` for agents, `canvas` for the canvas in a chat;
`kind` fixes the scope, the resource on the issuer's origin, the client and
the consent reference shape, so neither token passes as the other): it
checks the JWT against the
realm's own keys (signature, issuer, audience, expiry, scope; the key set is
cached at most 60 seconds and never past a key's expiry, and an unknown key
id refetches it), then re-reads
the exact consent row the token names (`grant`, for this user, client, app
and organization), the organization membership and app, and the app
assignment on every call. A deleted grant refuses an unexpired token, and
granting the same app and organization again (a new row) never revives it; a removed membership,
app or assignment answers 403. With only `work_session`, an agent can read,
stage and discuss work, including resolving session threads. It cannot Save,
submit, revise, approve or publish. The optional scopes above enable submission,
revision, approval and staged publication separately. No scope permits human
Save, revert or standalone discard of a saved draft.

For a single-organization deployment, completing a hosted password reset with
OAuth/Canvas enabled or running `people reset-password` revokes the member's
scoped consents, refresh and access tokens, unexchanged authorization codes,
and Canvas device codes in the password-reset transaction.
`people remove` does the same when it removes the membership. Revocation uses the
app's auth schema and the affected organization. MCP consent and authorization
code writes lock their originating session in the same transaction as the write.
Revocation deletes sessions before sweeping grants, so writes either complete
before the sweep or fail after the login is revoked. Token release waits for a
concurrent consent deletion before returning credentials.

The app's MCP route is bearer-only. It verifies the bearer in the app with
`requireGrantContext` (kind `work_session`), answers the `WWW-Authenticate`
challenge itself, and runs `createCanvasAgentSession` on its own pool with the
same capability list, re-reading the grant before each transaction. When the
realm origin is not configured, the MCP route answers 503 (no challenge). The
conversation identity is the grant id plus the MCP session; each tool call is
its own turn. `mise //apps/comp-canvas:mcp:local` proves the flow locally with
a real MCP client.

### Connected staging and submission

To create one record in a private session, call `stage_create` with the
observed revision, model and initial values. Use its record ID for later
edits. Stage a `relation_list` with ordered, distinct record ID keys using
lowercase, hyphenated UUIDs. Save creates private targets before records
linking to them. Undo refuses to remove a target while a current or
restorable link still needs it.
Check `read_creations` alongside `read_entries` and `read_deletions`
when resuming. A creation receipt identifies the original operation even if
someone later used Undo. Use `unstage_create` with the current revision to
remove a pending creation. Undo also removes its discussions. If they contain
messages or a proposal, warn the person first and pass `discard_comments: true` only with
their agreement at that revision. Agents cannot remove a person's replies.
Discarded thread IDs cannot be reused in that session.
A person can inspect all changes and Save from
Unsaved changes in Canvas.

For a recovery check, the human owner requests `get` with `overlay: false`
and `include_creations: true`. A full overlay read can fail with
`authorization_denied` while loading unavailable entries. If a staged
creation cannot be shown, the response includes `has_unavailable_creations: true`.
The warning gives no count or identifiers. Canvas blocks Save until a fresh
read can show all remaining creations. A change in permissions can clear
the warning without changing the session revision. The human owner can
confirm `discard_unavailable_creations` with the observed revision and
`visible_creations` (the visible model and record ID pairs). If that set
changed, refresh before trying again. This discards only unavailable new
rows and returns just the revision. Remove incoming staged links first.
Restore access before removing a row with a private discussion.

The starter exposes `recent_activity` on standard work-session connections.
It returns the latest 100 readable pending and published change sets at most,
including their IDs, status, source kind, timestamps and affected record count.
A full page sets `older_changes_possible`. Report that limit when summarizing.
Counts are per change set and may overlap. Private staging, discussions, notes,
actor IDs and source references are excluded. Custom hosts opt in separately
with `grant.canReadRecentActivity` and must return current roles from
`recheck` for `drafts.recentActivity`. This grants no decision or write access.

Use `inspect_draft` with the exact `change_set_id` to read a saved proposal
before acting on it. The connected person must still be able to read it,
and the host can restrict that access. Inspection requires neither submission
nor approval authority. It does not follow a replacement, read a private
working buffer or include discussions. Check the current proposal separately
if the original was replaced. In the starter, inspection is part of standard
work-session read access, including for existing connections. Custom hosts
can set `grant.canInspectDraft` in `createCanvasAgentSession` when their
`recheck` callback returns the current roles for `drafts.diff`. Leave it
unset if the callback only verifies the connection.

For an explicitly enabled connection, call `revise_draft` only when asked to
correct a specific pending draft. Pass its `change_set_id`, a unique
`request_key` and the same `corrections` as `drafts.replace`. Keep the
corrections if the tool reports changed records. Ask which proposals to
keep or drop, then supply those choices as `resolutions`, omitting edits
for dropped records. Retry a lost response with the same key and input.
The submission receipt names the original and replacement. Check the
replacement's Review link for its current status.

A custom host can enable `grant.canReviseDraft` after verifying the
connection. Recheck `drafts.revise` and return the person's current roles
on every use. This requires the person's approval and edit rights. The
connection receives no approval permission through this action.

A custom host can set `grant.canSubmitDraft` in `createCanvasAgentSession`
for a verified connection. Recheck the current grant on every call, including
`work_session.submit_draft` and `work_session.submission_outcome`. Omit the
flag for staging-only connections. The grant ID alone enables neither tool.

Before calling `submit_draft`, choose and retain a unique `request_key` of
1 to 128 characters. Pass the session ID and observed revision. If the reply
is lost, check `submission_outcome` with the same session and key, or retry
the original submission unchanged. The key survives an MCP reconnect under
the same grant. A new grant cannot recover another connection's receipt.
Keep the original draft ID distinct from the latest replacement ID. A missing
result does not justify submitting again under a fresh key.

Enabling these tools delegates interpretation of the person’s instructions
to the connected agent. Arrusted does not see the conversation or verify
that the person asked for a particular action. A trusted connection can
exercise its granted actions without another prompt, subject to the person's
current permissions. Hosts requiring independent confirmation should leave
those tools disabled or enforce that requirement in their own binding.

A duplicate value or a validation refusal from `publish_staged` requires
correcting the staged changes. The agent receives safe guidance and, for
recognized unique conflicts, the affected schema labels. An empty working set
asks the agent to stage changes first. If the outcome is uncertain, retry with
the same key and original revision.

Expose `publish_staged` only for a connection with `canPublishStaged`
and a stable retry scope. Recheck `work_session.publish_staged` and the
person’s current roles at execution. The standard Canvas requires an
approver and the kernel checks the human’s mainline grants. On explicit
instruction to publish this connection’s own staged changes directly,
supply `session_id`, `expected_revision` and a new `request_key`. The
result reports `status: "mainline"`, `change_set_id` and `submitted_revision`.
If the reply is lost, repeat those same arguments. Do not submit a draft
or approve a proposal to emulate publication.

Mixed work stays in Unsaved changes for the person to Save. Only when the
person explicitly asks to submit **everything**, use `whole_session: true`
on `submit_draft` with a verified `canSubmitWholeSession` grant. Never
escalate a failed submission automatically. The draft keeps its contributors.
When a person saves work that includes agent changes, the person remains the
submitter. The change set retains private authorship for the submitted edits,
creations and deletions. Whole-session agent submission keeps this evidence
in its existing run. Neither path records field values or notes in that evidence.
Older drafts without it have unknown contribution history.

Submitting for Review does not authorize approval. With `canApproveDraft`,
use `approve_draft` only when instructed to approve that exact
`change_set_id`. If it was replaced, ask about the new proposal. Success
means the requested draft is approved. A retry cannot change who approved
it. A delegated decision records the human and the executing connection.
Hosts must recheck consent for `work_session.submit_all` and `drafts.approve`
on every call and return the person's current roles. A background agent
operating independently uses its own permissions.

### The canvas in a chat (device sign-in and canvas API)

An MCP host that renders views shows the canvas as the MCP Apps resource
`ui://autograph/canvas` (`text/html;profile=mcp-app`): one self-contained
document built from `packages/canvas-host/mcp-app/` into
`packages/canvas-host/dist/mcp-app.html`, with its config (app, canvas API,
device and token endpoints, client id, definition, public AG keys) injected
at read time. Its `_meta.ui` names the app's public origin as the only
connect domain and Claude's frame domain, the first 32 hex characters of the
SHA-256 of the exact public MCP endpoint `<origin>/<app>/api/mcp`
`.claudemcpcontent.com`. `open_canvas` shows a session by id or title
(`_meta.ui.resourceUri`; `structuredContent` `{ session_id }`) and its text
stands alone for clients without views. The canvas never calls tools
through the host.

The canvas acts as the person, on its own grant. It signs in with the RFC
8628 device grant (`oauthDeviceAuthorization`, 10-minute codes, 5-second
polling) as the one static public client `autograph-canvas` (device and
refresh grants, scopes `canvas offline_access`, seeded and rewritten by the
realm), for the app's canvas resource `<origin>/<app>/api/canvas`. Only that
client may start a device sign-in, and only for one enrolled canvas
resource and the canvas scopes; no other client may register for, or be
issued, the `canvas` scope or a canvas resource, and the canvas client is
never issued `work_session` or an MCP resource (the claims gate and the
token response both hold this). The provider's `GET /api/auth/device`
redirects to `/auth/device`, carrying only `user_code` and leaving the code
unclaimed. The shell's `/auth/device?user_code=…` page
signs the person in if needed, loads the context without claiming the code,
and shows the consent
("Let <app> in this chat act as you: edit, Save, review and, if you approve
drafts, approve and publish"). Proceeding with approval claims the code and
binds the eligible organization in one update. Denial explicitly claims the
code before declining it. A claim or approval requires a live session in the
same database statement. Approve (`/device/approve`) re-checks eligibility,
then approves the code and upserts the consent in one statement (client
`autograph-canvas`, the person,
`canvasGrantReference(appId, organizationId)` = `["canvas", appId,
organizationId]`, the canvas scopes and resource). The provider's device exchange carries
no consent reference, so the token endpoint binds it: it reads the approved
code's consent row before the provider consumes the code, the claims name
that row (`org`, `grant`), the issued refresh row takes its reference, and
the response is released only for that live row. Refreshes then rotate and
stay bound like an agent's, and deleting the grant also deletes its device
codes. Tokens are 15-minute JWTs (`aud` the canvas resource, `azp`
`autograph-canvas`, scope `canvas offline_access`).

`CANVAS_FRAME_ORIGINS` (exact HTTPS origins; HTTP on loopback only) plus
Claude's derived frame origin per enrolled app is the one frame origin
list. It feeds Auth `trustedOrigins` and CORS on exactly
`/api/auth/device/code`, `/api/auth/oauth2/token`, `/<app>/api/canvas` and
`/<app>/api/canvas/events`: preflight answered without authentication (204,
or 403 for another origin), `Authorization` allowed, never credentials, and
the headers on every response, failures and the stream included. It is not
the Gateway's browser-origin allowance.

The canvas API is bearer only. `POST /<app>/api/canvas` (`CanvasApiRequest`:
`read`, `session`, `drafts`, `threads`, `create_session`, `viewer`; a `read`
body may be `{ batch }` of 1-40 read requests, answered in order with one
result each, a few at a time, one failure never failing the others) runs
every operation the web canvas performs through its server actions and read
route, through the same host calls and their member and approver checks.
`GET
/<app>/api/canvas/events?session_id=` is the session stream. The route
resolves the person once per request from the bearer and carries that
identity explicitly through access, read and write: never a cookie, and an
agent token is refused (as a canvas token is on the MCP route). The route
verifies the bearer in the app (`requireGrantContext`, kind `canvas`) and
opens a human context on its own pool with `createCanvasPerson`, re-reading
the grant before every transaction. In the frame, `createCanvasHttpClient`
provides the same `CanvasClient` over the canvas API, with a `fetch`
Server-Sent Events reader; the frame keeps its refresh token in
`localStorage` per canvas resource, person and organization (the resource's
own key names only the identity the origin last paired as, which a new frame
opens as), serializes refreshes with Web Locks, and returns to the sign-in
panel when a refresh is refused. Each frame works as the identity it paired as
and never adopts another: a token for anyone else signs it out, and pairing
again clears its canvas and model context first. An auth generation, bumped
by sign-out and by a pairing's start and finish, voids any refresh or device
poll answered after it moved on. An unreachable server is a
retryable state, never a stuck load. Approving a canvas device code records
the consent row and approves the code in one statement, only while the code
is pending under the organization the approval validated; an organization
pick racing it refuses the approval, and a pick after it is refused. Dynamic
registration takes `scope` only as a string or an array of strings and
refuses the `canvas` scope however it is separated, and a preflight on any
auth path but the device and token endpoints is answered 403. The Gateway's
bearer lane denies any path that is not exactly one of its own, assuming no
grant kind.

In the chat the canvas takes the host's theme, fonts (or the system stack)
and style variables (mapped onto the design tokens), offers Full screen
where the host lists both display modes, opens the session `open_canvas`
names, and sends the person's selection and last 20 actions there with
`updateModelContext`, 300 ms after the last change, as sentences by label
plus structured content (the selection's kind, model, column headers and
record count; never a record id, token, code or request id: the agent names
records through `describe_workspace`). `open_canvas` refuses a title several
sessions share and asks for the id. Its summary counts visible field edits
to existing records, new records (including empty ones) and deletions
separately. If reads fail or revisions disagree, it omits counts.
MCP `record_history` keeps its JSON array in the first text block and states
the snapshot limit in the next (default 50, maximum 100). A snapshot can
yield multiple fields. Visibility and the limit can omit older entries.
The app's build builds the canvas host's
`dist/mcp-app.html` before `next build`; where the document is absent the MCP
route offers no view (no resources capability, no `resourceUri`) and
`open_canvas` answers in text only. Presence is written once the session's
stored presence is known (a reopened canvas replaces an old selection), and
writes are serialized so a slow one never lands after a newer one. Token loss
returns it to the sign-in panel and closes its stream. The deployed shell,
generated from its adapter, serves `/auth/device` (the adapter's
`device-page`) and answers the auth route's `OPTIONS`. `mise
//apps/comp-canvas:mcp:bridge` proves the view end to end on an ext-apps
AppBridge host page.

### Protected Next static deployment controls

The Vercel preparation adapter maps deployment controls only for protected Next
static asset files at the selected catalog asset prefix, using GET or HEAD in the
ordinary non-suite request lane without a body. Framework document, RSC and
Server Action lanes retain their existing transport. Preparation uses a
snapshot of the app's already trusted, approved immutable deployment ID, not a
provider lookup or a newly selected deployment.

An absent `dpl` is a no-op. A present selector must be exactly one query entry
whose decoded, case-sensitive key is `dpl`, with a decoded value matching that
approved deployment ID; duplicate, empty or mismatched selectors fail closed.
Selector rejection is retained until ordinary authorization settles: denied
callers keep the existing auth response, while allowed callers receive a generic
400 before origin resolution or provider dispatch. Unexpected preparation errors
retain the existing Gateway failure path.
For that validated mapping, the adapter removes only the reserved entry from
the downstream URL and sets a fresh `x-deployment-id` from the trusted value,
overwriting the caller's header. Every ordinary query entry retains its raw
bytes and order, including empty entries, under the existing URL normalization;
an empty reconstructed search normalizes to an empty search. Cookie removal
applies only to the already sanitized child Cookie header and removes
`__vdpl`. Preparation never restores a raw browser-cookie snapshot or supplies
a replacement Cookie header.

Authorization still evaluates the public request target. The principal signs
the prepared wire target before dispatch, so ingress verification and the
post-signing query-change guard accept no alternate target and ignore no query
entry. This is consistency with the selected native deployment binding, not a
Git, latest-version or freshness gate. It neither discovers historical
deployments nor establishes old-client skew support after that binding rotates.
Source changes alone do not prove the hosted asset path works.

### Verified Gateway to generated PostgreSQL context (retired)

The v1 protected-Gateway adapter (`packages/canvas-host/policy/*`:
`createVerifiedGatewayDataContext`, `createProtectedNextProxy`,
`createVerifiedNextActionDataContext`, `createVerifiedNextReadDataContext`) has
been retired. Applications open `createPostgresDataContext` directly from their
own authenticated session/bearer layer. `workSessionEventsResponse` and
`agentCapabilityAllowed` live in `packages/canvas-host/work-session-events.ts`.

`nextAppConfig(config, { trustedPublicOrigin })` still accepts an explicit
HTTP(S) public origin and adds only the normalized `URL.host` to Next's
`experimental.serverActions.allowedOrigins`, preserving caller origins, body
limits and other options without mutation. Equivalent casing, default ports and
a trailing slash normalize to the same host; credentials, wildcard hosts and
non-origin paths, queries or fragments are rejected without echoing the value.
An absent option adds no origin and does not infer one from headers,
environment or deployment metadata.

### Starting a canvas session (page components)

`@autograph/canvas` exports the two generic pieces an app's canvas home page
uses before a session is open; the app binds them to its own server action,
router and Auth client and keeps its wording in props.

- `NewSessionForm({ create, onCreated, placeholder?, timeZone? })` takes a title and
  calls `create({ title, session_id, request_id, as_of })`, with `as_of` the
  calendar day in `timeZone` at submission (the browser's day if omitted).
  `create` answers
  `{ ok: true, value: { sessionId } }` or
  `{ ok: false, error: { code, message } }` (the host's `createSession`
  result); `onCreated(sessionId)` opens the new session. Only a success or
  `contract_validation_failed` ends the gesture: any other refusal or a
  thrown request keeps the ids and date, so resubmitting the same title
  (compared trimmed, as the host stores it) replays the create instead of
  making a second session.
- `OrganizationChooser({ organizations, appName, choose })` lists
  `{ id, name }` organizations when a person has several that open the app
  and none is active. `choose(organizationId)` makes one active and resolves
  whether it did; false or a rejection shows that it could not be opened.

## Currency rates

The reusable [currency-rate contract](currency-rates.md) supplies opt-in exchange-rate
schema vocabulary, a tenant-bound adapter over ordinary kernel operations, a pure
conversion function, and a package editor. Kernel versions remain the sole effective
history authority. Custom rates override automatic rates over their inclusive effective
periods; the latest monthly automatic version has no end until a successor is applied.
Provider fetching is explicit preparation outside reads and calculations.

### Managed Production app signup

Generated app access is private unless the accepted app intent and approved setup
select an app-scoped self-signup policy. The protected Auth-management worker
installs and reads back the exact policy version/digest, realm, organization,
return path, eligibility and explicitly approved app-catalog roles. Frontend
apps may use no business roles. Data-backed apps with named compiled roles must
select valid roles; an actually roleless compiled app uses actor-bound app
admission without an invented business role. Disabling signup retains a disabled
policy record and existing access.
An approved app entry-route revision updates the same policy at a newer fence,
preserving its realm, app, organization and origin. Exact retries reuse the
installed digest and approval; older fences and conflicting equal-fence writes
fail. A changed route changes the policy digest, invalidating earlier signup
claims and signed continuations before any new access grant.

The Auth runtime checks the installed policy before creating a password account.
The managed verification email includes a clickable HTML link and the same
complete URL in its plain-text fallback. Both carry the signed continuation
for the exact installed signup policy.
After email verification, a security-definer function checks the persisted user,
current live session, realm and eligibility and mints one frozen signup claim in
`app_access_invitation`. This claim sends no additional invitation email and
grants no membership, assignment or app-data binding. The existing private
Auth-workload callback carries only the signup discriminator, policy ID and
claim ID. Builder reads identity/roles from protected readback, then resumes the
same durable claim under the existing app lease and protected access worker.

Opening an Auth page or reading signup status never claims app access. An explicit
successful sign-in for an installed app policy continues through the same protected
admission path, including an existing Auth account entering from an app leaf. The
request carries only the selected policy's canonical app URL; existing positive
actor/app/organization access returns ready without a new claim or grant. An
immediate ready result may restore the separately validated requested leaf and
query. Verification and signed pending continuations retain the canonical app URL.
Failed completion stays on an actionable retry that retains the requested leaf;
blocked or mismatched responses never navigate into the app.

An expired, never-granted claim may renew under its original ID only with the
current verified session and enabled eligible policy, no grant reservation,
operation or fence witnesses, and no active or inactive Auth access history.
The claim and organization locks serialize renewal with reservation before any
kernel write. A new nonce changes the scope digest and invalidates earlier
proofs. Reserved claims retain their original identity and grant binding.

Production readiness requires observed positive app admission and, for a
data-backed app, its actual generated database memberships before the claim is
completed. A retry preserves the claim and grant operation; it cannot replace
established access, change roles or revive inactive access tombstones. Legacy
`enroll_app_signup_user` remains generation-zero Auth enrollment only and never
consumes a managed Production policy or establishes Production app-data access.

After a lost completion callback, the closed access-readback command may observe
the original witnessed grant operation and fence under current authority. It
checks the approved release, physical resources, actor, app, organization, roles
and complete Auth/kernel grants using read-only connections. Expired claim or
session state and disabled signup do not prevent observing already established
access. Only a complete owned result can settle the original Builder journal;
partial, mismatched or revoked access remains unknown.

An authorized People removal may close a retained partial signup under a fresh
app lease. Closure requires the exact actor's Auth admission and every assignment
inactive at the current fence, plus negative kernel readback for data-backed apps.
The original claim is rejected only after this coordinated proof; other pending
actors continue to block unrelated mutations.
Source tests and worker readback are separate from hosted signup/sign-in proof.
