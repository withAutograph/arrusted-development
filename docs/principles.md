# Principles

## What Arrusted is for

Arrusted helps people and agents maintain structured records that change over
time. An app defines the models and access rules. The generated PostgreSQL
runtime keeps effective dates, history, review decisions and retry behavior
consistent across the app's forms, imports and agent workflows.

Consider an equipment register. A technician corrects a location effective last
Monday while a planned transfer takes effect next month. A reviewer needs to
see both dates, check the correction and later explain which location applied
on a particular day. That mix of dated facts, corrections and review is a good
fit. A read-only reporting page or a table that only needs its latest values
may gain little from carrying this lifecycle.

## Layer Boundaries

The [generated application implementation contract](contracts.md#generated-application-implementation-contract)
defines the accepted authority chain and the separate Local, CI, Preview, and
Production evidence predicates. Roadmap goals are planned behavior until the
named implementation and evidence exist.

Arrusted separates four responsibilities.

1. **Kernel** is a generic PostgreSQL runtime API compiled by Rust from
   app-owned manifests. PostgreSQL owns schema installation, row-version apply,
   draft/revert mechanics, audit envelope, idempotency, provenance, and
   auth/policy enforcement. Rust owns build-time validation, lowering,
   installation, generated artifacts, migrations, and parity tests; it is not
   the target request-time authority.
2. **Libraries** provide reusable clients, import tools and review components.
   They use the kernel contract and leave domain decisions to the app.
3. **Optional blueprints** supply reusable model vocabulary and seed data.
   An app can also author all its models directly.
4. **Apps** own workflows, identity, access policy, connectors, routes, user
   interfaces and the instructions their agents follow. For example, the app
   decides when a transfer needs confirmation.

### Repository layout

- [`app/`](../app/README.md) is the deployable starter. Consumer applications
  keep their own schema, routes and deployment in their own projects.
- [`packages/arrusted/arrusted/`](../packages/arrusted/arrusted/README.md)
  defines the public package, its exports and CLI.
- [`packages/kernel/`](../packages/kernel/src/lib.rs) defines Rust contracts and
  validation. [`packages/schema-compiler/`](../packages/schema-compiler/src/lib.rs)
  compiles manifests and generates the SQL runtime.
- Reusable code lives under `packages/`. Cargo workspace membership identifies
  Rust packages, including those without a `package.json`.

### Compiler And Runtime Authority

**Decision:** app-owned manifests are the logical schema source, Rust is the
compiler, and PostgreSQL is the compiled execution target.

- CUE is the first external authoring frontend. Equivalent Rust fixtures remain
  available for compiler and parity tests; neither is a request-time dependency.
- A consumer that starts with a blueprint owns the resulting CUE package.
  TypeScript recipes use the generated schema.
- The compiler emits canonical `schema.json`, generated wire/client artifacts,
  deterministic SQL, install metadata, checksums, and drift assertions.
- Raw app-authored SQL, ORM metadata, GraphQL schemas, frontend types, and YAML
  are not schema authority.
- Generated SQL must work on managed PostgreSQL without superuser rights,
  host access, C extensions, privileged hooks or an in-database Rust runtime.
  Rust builds and verifies artifacts. PostgreSQL executes data operations.
  Use parity tests to check generated behavior against the contracts.
- Apps own import policy, provider selection, target bindings, source identity,
  matching precedence and workflow even when persisted schema is compiled from
  CUE. Platform-maintained provider recipe factories may normalize supported
  provider formats; apps select those factories and bind their writable generated
  schema. Neither provider semantics nor recipe selection is lowered into kernel
  SQL. The shared runtime executes supplied recipes and authorization contracts.

### Deterministic Architecture Enforcement

**Decision:** every architecture boundary that matters in review must have a
deterministic enforcement mechanism. Prose and reviewer attention explain a
boundary but do not enforce it.

Use the smallest mechanism that owns the invariant. Prefer, in order:

1. enforcement by construction through package exports or visibility, typed or
   generated APIs, and runtime schemas at the authority boundary;
2. declarative structural enforcement through Cargo/package dependency
   metadata or ast-grep when the violation is a dependency or local syntax
   shape;
3. a focused checker for a repository-specific invariant that cannot be
   expressed clearly by construction or declaratively;
4. the central boundary scanner only for rules that genuinely require its
   repository-wide import graph or classification model.

Every architecture enforcement rule must name the allowed and forbidden edges
or states and include both positive proof and a negative fixture that
demonstrates the violation fails. Rule changes must update that proof. Existing
enforcement stays active until an equivalent replacement and its proof land
together. Changing the mechanism must never weaken a product, tenant,
authority, or security boundary.

CI gates cover observable behavior, actual repository or provider command
failures, credential and tenant isolation, approval boundaries, and security
properties. Spelling, naming, branding, product vocabulary, visual design,
style preferences, and design scores may produce useful reports, but are
advisory only and do not block merge, delivery, or app acceptance. Preserve
these findings in their reports; do not turn them into app-content admission
rules. Tests may gate behavior, credentials, tenant isolation, approval,
security, and actual command failures.

**Decision:** the kernel uses opaque `app_id`, `customer_id`, and active schema revision for scoping. These scope ids are non-empty text, not SQL identifiers. They may come from external platform ids and must not derive physical table or column names.

Several routes or views may share an `app_id` and models. The app decides which
routes a person can open. PostgreSQL enforces the tenant boundary and, when
declared, the app's model, field and record grants. Hiding a route or column
does not revoke a data grant.

**Decision:** multi-tenant isolation is enforced in Postgres with row-level
security on `schema_revision`, `change_set`, and every model record/version
table. The installer binds immutable login principals and capabilities to
explicit `(app_id, customer_id)` scopes. Application code still passes the
scope, but request JSON and user-settable GUCs never authorize it; generated
entrypoints verify `session_user` and RLS repeats the binding check as the final
tenant boundary.

The kernel must not hardcode specific apps, models, provider catalogs, or domain semantics. Everything else is app-owned code/config unless a contract explicitly says the kernel reads it.

Integrations follow the same layer rule. Provider manifests, object selection,
mappings, source identity, normalization policy, and provider-to-app recipes
remain app-owned; provider semantics and connection authority do not move into
the kernel. Raw provider payloads, signed URLs, and provider secrets remain
transient and are never persisted or logged. (The v1 Ampersand hosted
control-plane runtime has been removed in favor of the lightweight `#32`
`importRecords()` convention.)

New cross-process DTOs are generated from their Rust/OpenAPI authority or live
in `packages/contracts`; no consumer may hand-type a mirror.

The kernel may store generic platform/workflow evidence such as agent run
records, source artifact references, or import job metadata when a contract
names that storage. That does not make the kernel aware of frontend packages,
agent framework concepts, prompts, tools, skills, or app-domain policy.

## Extraction Timing

**Decision:** extract abstractions when good engineering says so, not by reflex and not by LOC count.

Reasons to extract:

- **Substrate-shaped or lifecycle-shaped abstractions, even with one consumer.** The abstraction is forced by the system's invariants — schema, type system, kernel lifecycle, UI lifecycle (blocking vs degraded reads, dirty buffer, apply/revert mechanics) — not extrapolated from observed behavior. The shape is canonical; there is no "first consumer's accidental decisions" to lock in.
- **No-regret separation of concerns and composability.** When two responsibilities are obviously different — rendering vs orchestrating, mechanics vs policy, layout vs content — keep them in separate units. Cheap to do up front, expensive to untangle later.
- **DRYness within a single consumer.** Eliminate intra-page or intra-app duplication even when no second consumer exists. Hand-writing N columns that re-encode what the schema already declares is duplication today, regardless of future consumers.
- **Avoid parallel implementations of the same business logic within one app or domain.** Two formatters, two validators, two change_type catalogs in the same app are drift waiting to happen. Centralize.
- **App-wide domain policy.** Domain rules that apply across multiple flows in
  one app should become app-level shared code, not generic library code and not
  flow-local code. Share the same matching rules across CSV import, grid edits
  and agent actions within an app.

Reasons to wait — defer extraction until the second consumer:

- **Behavior-shaped abstractions across consumers.** When the abstraction's shape would be informed by patterns across different consumers or domains — page layout taxonomy, slot naming, role conventions, product copy taxonomy — the first consumer's choices may be accidental. Extracting prematurely locks in the wrong shape, and the abstraction either ossifies under multi-tenancy or fights the second consumer when it arrives.
- **Product chrome rather than substrate mechanics.** Toolbar layout, sheet copy, page composition, and form ordering belong in apps. Substrate mechanics belong in libraries.

One-line version: extract schema- and lifecycle-shaped abstractions early; wait for second-consumer pressure on product-layout or behavior-shaped abstractions. Apps declare policy; libraries execute generic schema and lifecycle mechanics.

In this OSS package repository, external app builders are first-class consumers of shared packages (`design-systems/`, `engines/`, and `modules/`). Generic, domain-neutral substrate or UI-lifecycle contracts (such as `useRecordDetailEditor`) may land with documented ownership boundaries and bounded unit/type/boundary test proof without first requiring an internal in-repo consumer, while product chrome and app-specific policy remain in consuming apps.

When placement is ambiguous, pause and ask. Specifically ask whether the object
is likely to be reused by another near-term flow, whether it is app-domain
policy or generic substrate mechanics, and whether keeping it flow-local would
create a parallel implementation inside the same app. Do not silently promote
uncertain behavior-shaped code into a shared package.

In-tree precedents that informed this rule:

- The AG Grid pivot deleted four modules (`schema-browser`, `record-editor`, `draft-inbox`, `activity-feed`) that were extracted from a single `apps/dev/frontend` consumer. When the consumer was wiped, the modules went with it because their shape was a single-consumer accident dressed as a contract. These were behavior-shaped extractions; they should have waited for a second consumer.
- The same pivot kept `@modules/editable-grid` and its underlying engines (`edit-buffer`, `field-value-adapter`, `field-validation`) because they are substrate-shaped: the schema declares fields, the kernel apply lifecycle exists, the substrate mechanics are canonical regardless of which app consumes them.

## Persisted Meaning

**Decision:** one active kernel path owns persisted correctness. The target is
generated PostgreSQL, installed by a Rust compiler. During migration, each
operation remains on the existing Rust/PostgreSQL path until SQL parity and
caller cutover complete atomically.

- TypeScript may compose UI, generated clients, forms, review panels, workflow layout, prompts, and non-authoritative previews.
- If a TypeScript bug can corrupt persisted business meaning, that invariant
  belongs in the app-owned manifest and must compile into PostgreSQL enforcement.
- Prompts are never correctness authority.

## Authority Boundaries

**Decision:** frontend and library helpers may preview, transform, and propose. They
do not create canonical business state.

- TypeScript engines are advisory. They can parse CSV, compile chart specs,
  derive form visibility, rank matches, and prepare review UI. The kernel apply
  path is the only authority for persisted data.
- Imports are source-artifact workflows, not a second lifecycle authority. An
  import preview/commit may store source bytes, compiled plans, and reviewed
  status for the import job, but record state still changes only through
  `apply_change_set(...)`.
- Agents are proposal/review workflows, not a second lifecycle authority. Agent
  runs may store model/tool evidence, artifacts, and reviewed plans, but those
  artifacts do not create canonical business records and cannot bypass kernel
  apply.
- SQL reads are read surfaces, not shadow models. Query results can power charts,
  tables, and saved views, but they do not define persisted schema, lifecycle,
  or write semantics.
- Saved views and composition specs may persist UI state (columns, filters,
  chart config, layout). They may not persist values that contradict the kernel's
  row-version state or bypass kernel validation.
- Controlled composition state remains caller-owned. A composition emits an
  opaque state change and renders the state that its caller supplies.

## Application ownership and deployment

The consuming project owns its schema source, routes, access policy, secrets,
deployment and recovery plan. Keep the source and release history available
across development sessions. An agent continuing work on an existing app
should use those records to identify the app and its target environment.

The starter uses Better Auth. Existing applications can keep their own sign-in
and supply trusted memberships. Use a dedicated Arrusted database, which may
share a PostgreSQL server with other databases. Neither Neon nor Vercel is
required. Check the [package guide](../packages/arrusted/arrusted/README.md)
for identity configuration and the recovery limits of each mode.

Publishing a package makes it available to consumers. Each app controls when
to adopt it, regenerate artifacts, migrate its database and deploy its code.
Verify each step independently. Rolling back a deployment can leave newer
schema revisions and data in place. Check compatibility before running older
code against that database.

See the [compatibility contract](public-compatibility.md) for upgrade checks
and the [compiler guide](schema-compiler.md) for generated artifacts.

## Storage Authority

**Decision:** every persisted model uses typed row-version storage.

- `<model>_record` stores stable record identity and external keys.
- `<model>_version` stores full typed snapshots with effective ranges and row stage.
- `change_set` groups one atomic write, review, import commit, or revert.

Do not add another canonical value store for domain/client model state.
Platform/workflow artifacts such as uploaded files, import jobs, source
artifact metadata, saved UI configs, and agent run evidence may use separate
storage when a contract explicitly names them, but they may not become a
parallel store for model values or lifecycle state. Do not wrap the write
boundary in compatibility translators. Fallbacks, backwards compatibility,
shims, adapters, or similar compatibility layers require explicit developer
permission. Never infer that hosted stores are empty from the V0 label;
retained users, sessions, app records and audit history require verified
ownership and an explicitly approved migration/retention plan.

## Write Boundary

**Decision:** all client/domain data writes flow through one path.
`apply_change_set(...)` opens a `change_set` envelope and emits one or more
`<model>_version` rows that reference it. There is no direct field-write API,
no per-field write event, and no second envelope shape. Schema apply (DDL) is
the only other write surface and is separate from data apply.

Forms, CSV rows, connector events, and agent proposals are prepared and
validated before kernel apply. The agent-led CSV workspace stages ordinary
typed rows in one transient human-editable draft; it has no plan DSL or durable
unfinished-session authority. By the time data reaches the kernel, every flow
is shaped as `RowVersionWrite[]` carried inside an `ApplyChangeSet`.

Different workflows may have different review surfaces and may store
non-canonical workflow artifacts before commit. After review, any change to
client/domain model state must enter the same apply lifecycle. Do not add
parallel save hooks, direct import apply endpoints, agent save endpoints,
compatibility translators, or alternate data-write envelopes.

A connected Canvas agent stages changes by default. An app can separately
enable submission for Review, correction, approval or direct publication.
An instructed action uses the person's current permissions and records
both identities. Publishing a connection's own staged changes does not
grant authority to decide an existing proposal.

A background agent uses its own membership and run provenance. Such agents
default to drafts. Direct publication requires an allowed change type and
operations under `agent_writes.allow_mainline`, along with applicable grants.
See the [compiler guide](schema-compiler.md).

The interactive CSV workspace's exact pending-Save recovery receipt is not a
second write path or durable import session. It retains the same request for
idempotent replay after an uncertain response. Separate universal kernel
durable-import APIs remain valid substrate for workflows that explicitly use
them.

## Lifecycle Authority

**Decision:** lifecycle has two related authorities with different jobs.

- `version.stage` tracks one row's relationship to mainline: `draft`, `mainline`, `discarded`, `reverted`.
- `change_set.status` tracks the batch/review envelope: `draft`, `mainline`, `discarded`.

They move together at draft → mainline (approval) and at draft → discarded (rejection). They **diverge on revert**: the original change_set's `status` stays `mainline` (it was, and remains historically, applied), and its `applied_at` stays set. Only its version rows transition to `stage = 'reverted'` and clear `applied_at`. The revert action is a new `status = 'mainline'` change_set with `source_kind = 'revert'` and `source_ref = <target_change_set_id>`. Reverting a revert is not supported in V0; restoring a reverted effect is a fresh ordinary write or draft. Mental model: a reverted git commit stays in history; the revert is a new commit.

Invariant: `change_set.applied_at IS NOT NULL ⇔ change_set.status = 'mainline'`. No exceptions, no conditional CHECKs.

Do not add event logs, prompt-derived status, side tables, or competing lifecycle columns as canonical state.

## Attribution Granularity

**Decision:** attribution is per-change_set, not per-field. `change_set` carries `actor_id`, `source_kind`, `source_ref`, `change_type_id`, and free-text `notes`; every version row inherits this attribution via its `change_set_id`. Optional version-row `provenance jsonb` carries per-record metadata that doesn't earn its own column.

A draft keeps its original proposer. The first decision records the deciding
actor, outcome and time separately. Older decisions may lack this evidence.
Never infer the reviewer from the proposer.

Staged agent work in a canvas session that a human saves is human-disposed: the
Save change set is the human's, with `source_kind = 'work_session'`, and carries
no agent run id. Who staged each value stays session-level working provenance
(the entry's author and turn) and is not copied onto canonical rows.

Changes move in sets. Unless a dramatic and unexpected need arises (e.g. a flow where the same record-write must record different sources or actors per field), there should be no per-field provenance, no per-field event log, and no field-level attribution table. If such a need does appear, document it explicitly with the triggering flow before introducing a new substrate.

## Universal Capabilities

**Decision:** capabilities are universal substrate, not app-level toggles.

Audit, provenance, idempotency, generated clients, imports, draft writes, agent actions, and source artifacts are substrate capabilities. Apps configure how they use them; they do not declare whether the capability exists.

## Tests

**Decision:** tests are contract tests.

When code exists, tests must prove:

- materialized DDL exactly matches declared row-version contracts
- invalid drift fails loudly
- writes are transactional and idempotent
- generated/client-facing contracts stay aligned with stored schema revisions
- no ignored tests or dead public APIs ship

Tests must assert observable behavior, a public contract, or an externally
meaningful effect. Do not test production code by reading its source text or by
asserting the presence or absence of strings, syntax, imports, private helper
calls, or a particular implementation sequence. The only exception is an
owning static-analysis, generated-artifact freshness, or configuration-policy
checker whose stated purpose is to inspect that artifact; keep those checks in
their dedicated validation lane with a documented invariant and positive and
negative fixtures.

Platform tests own controlled application, schema and compiled-release inputs.
Do not copy a mutable generated application's source or release archives into a
platform fixture. A generated app's current roles, schema shape, workflow and
release version are app policy, not platform requirements. Compile minimal
test-owned schemas to exercise compiler, installer, authorization, rollback and
runtime behavior, preserving the real isolation and approval assertions.
App-owned tests can verify their accepted product requirements. This ownership
rule is guidance for test design, not another checker or admission gate.

Application check and test lifecycles compile the current app inputs before
exercising behavior. Do not require a previously checked release to match the
current compiler byte for byte before compilation: ordinary compiler and app
changes are expected. Compilation failures and verification of the selected
release's actual payload hashes remain authoritative. CI compiles in its
disposable checkout; it does not publish regenerated app releases or change an
approved hosted release, its hash, or its installation history. Explicit
generated-artifact freshness checks belong to their owning diagnostic lane.
