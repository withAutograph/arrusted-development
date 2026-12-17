# Import Principles

## Public `arrusted/import*` Boundary (Web-First Deterministic CSV Import)

Starter `app/` and downstream apps import CSV ingestion primitives from the
public `arrusted` package rather than private `@autograph/*` workspaces:

- **`arrusted/import`** (universal pure TS): `readImportCsv` (up to 100 rows /
  512 KiB), `ImportMapping`, `suggestImportMapping` (2-pass bidirectional
  unambiguous header auto-match, create-only `matchBy: undefined` by default),
  and `applyImportMapping` (explicit user enum overrides + unambiguous enum
  matching, relation ID substitution, blank cells omitted / unchanged on update).
- **`arrusted/import/server`** (Node): `prepareRecordImport`, `applyRecordImport`,
  `WorkSessionToolInputError`, and `previewMappedImport` (validates request bounds
  before querying, resolves non-UUID scalar relation `text` lookups via targeted
  `where: eq` (`limit: 2`) queries against the caller's authorized visible records,
  generates a server-owned `requestId`, and runs canonical dry-run validation).
- **`arrusted/import/ui`** (`"use client"`): `<DataImporter />` (host-controlled
  `model`, `asOf`, `mode`, `onLockChange` with internal upload → map → preview →
  explicit Save workflow, optional preloaded `initialSource` / `initialMapping`,
  resolved relation display labels in preview, and frozen-request retry on
  uncertain transport errors).
- **MCP App Door (`open_importer` + `/api/canvas`)**: `open_importer` renders the
  exact same `<DataImporter />` inside the signed-in human's MCP App frame
  (`ui://autograph/canvas`, `mode: "import"`), optionally preloaded with rows and
  an agent-proposed `ImportMapping`. Preview (`import_preview`) and Save
  (`import_save`) run over `/api/canvas` strictly as the signed-in human — never
  on the agent's connection — eliminating JSON copy-paste for MCP App hosts while
  retaining a text fallback for text-only clients.

- **Integrations & Saved Mappings (`#32`)**:
  - `importRecords()` (`arrusted/import/server`) runs the exact same
    `ImportMapping` + `previewMappedImport` pipeline for webhooks and scheduled
    syncs: valid mappings commit automatically via `applyRecordImport`
    (idempotent on `requestId`), while unmapped new columns, unknown enum
    values, or relation lookup drift return `{ status: "needs_mapping", ... }`
    with `sampleRows` ready to open in `<DataImporter />`.
  - Opt-in CUE schema templates (`IMPORT_MAPPING_CUE_MODEL`,
    `CONNECTIONS_CUE_MODEL`, `SYNC_LOG_CUE_MODEL`,
    `INTEGRATION_MODELS_CUE_TEMPLATE`) and optional `savedMappings` /
    `onSaveMapping` props on `<DataImporter />` keep starter `app/schema/app.cue`
    domain-only until an app opts in (guided by `.claude/skills/add-integration/SKILL.md`).

Legacy `packages/csv-workspace` removal (`#115`) is tracked separately.

---

## Legacy Agent-Led CSV Workspace (`packages/csv-workspace`, tracked for removal in `#115`)

The section below documents the legacy `packages/csv-workspace` contract still
retained in-tree until `#115` removes it. Historical plans record the superseded
plan/compiler/session architecture; they are not current implementation authority.

## Product contract

A CSV import is one agent-assisted editing workspace over ordinary typed record
writes:

1. The human chooses a CSV file and effective date.
2. The agent inspects the active schema, source rows, current draft, saved
   records, and domain identity policy through bounded tools.
3. The agent proposes one replacement draft. The human reviews and edits that
   draft in the real grid and may ask the agent to refine it. Each refinement
   receives the current grid edits, so untouched human work is preserved.
4. Canonical dry-run validation gates the draft.
5. One explicit human Save submits all rows in one mainline
   `ApplyChangeSet`. The kernel owns authorization, validation, idempotency,
   atomicity, and persistence.

The agent is essential to preparation. There is no CSV plan DSL, accepted-plan
compiler lifecycle, alias-confirmation protocol, or durable unfinished import
session. The optional computation tool runs synchronous pure JavaScript over
captured source, draft, date, and identity-grant data in an isolated bounded
runtime. It produces the same proposal shape as the ordinary agent tool and has
no host I/O, network, credentials, or Save capability.
The same executor can produce up to 1,000 ordinary identity requests in a batch.
They use the existing exact resolver; grants and matched current values stay
tool-side for draft computation instead of being copied through model output.

## Draft, feedback, and Save

There is exactly one transient draft. It is the shared editing buffer for agent
proposals and human grid edits. Before feedback or Save, mounted grid
controllers capture the user's current edits. A new accepted proposal replaces
the prior attempt relative to that captured draft; it is not a durable plan or
a second source of truth. Refresh discards the unfinished draft and bounded
conversation.

Save is the only durable transition. Immediately before the request, the
browser retains an exact pending-Save receipt containing:

- the stable idempotency key;
- the serialized draft payload;
- the authenticated app, customer, and actor context;
- the frozen effective date;
- the reviewed schema revision; and
- the source filename.

While that receipt exists, editing and new imports are blocked. A refresh offers
only retry of that exact request. A canonical `not_applied` rejection clears the
receipt; transport uncertainty or a missing post-apply receipt retains it for
same-key replay. This recovery receipt is not an unfinished-session store.

Successful imports use ordinary human attribution:
`source_kind = "human"` and `source_ref = "csv:<filename>"`. Recent imports are
derived from canonical activity, and their details come from the canonical
change-set diff. Do not add an import history or session database for facts the
kernel already owns.

## Identity and reference context

Ordered identity policy is domain authority and is exported by `packages/domain-libs/`.
Apps pass those policies unchanged to the reusable workspace. Exact matching
and UUID allocation happen through the workspace identity tool; proposal rows
must preserve its target grants. The complete amended draft, captured grid
draft, and fresh Save check final identity against the prospective population
using that same resolver. Updates combine stored values with all proposed
patches and clears; creates must author identity values. Intentional renames
to unused identities are allowed; missing or conflicting identities are not.
This snapshot preflight does not replace transactional schema constraints.
Canonical dry-run detects exact applied replays before this live check, so
later record edits do not prevent recovery of an already committed Save.

Models without an identity policy are still searchable read-only reference
context. They are not authorable merely because the active schema exposes
them. Aliases are ordinary fields only when the domain policy declares them as
identity evidence; there is no special confirmation machine or hidden identity
store. Repeat-import matching uses explicit `is_unique` schema fields (`matchBy`)
resolving to `record_id` updates or `new_record_id` creates rather than legacy
`external_key` values.

## Authority and layering

- The kernel and app write guards remain authoritative. Reusable TypeScript may
  decode proposal shape, enforce identity grants, and call the canonical dry-run, but it cannot create a privileged write path.
- `packages/csv-workspace` is the public browser/server product boundary. It
  owns parsing, bounded tools, agent execution, transient draft handling, grid
  capture, exact Save recovery, canonical transport composition, and history
  presentation.
- `packages/modules/source-import` retains reusable source intake and
  grid-preview presentation leaves only. It owns no workflow, identity,
  compiler, session, or Save authority.
- Apps own authentication and origin checks, tenant/app/actor binding, the
  frozen date, active schema revision, domain instructions, identity policies,
  model selection and canonical kernel transport.
  HC and Vendor contain concrete adapters for this contract.
- The deleted `packages/agents/csv`, `packages/csv-import-host`, and
  `packages/engines/csv-derivation` boundaries must not be referenced as current
  architecture. Identity matching is `resolveImportIdentity`; there is no
  upstream identity-graph classifier.

Separate universal kernel durable-import APIs remain valid substrate. They are
not the state model for this interactive CSV workspace and must not be removed
or reinterpreted to manufacture workspace resume behavior.

## Current limits

The HTTP handler caps request bodies at 3 MiB. Source and draft tools page at
100 rows; conversation retains only a bounded recent window; current record
populations are loaded server-side; and one turn cannot author multiple
effective dates for the same record. The isolated JavaScript executor also has
time, memory, stack, and I/O limits.
The history view shows imports among the latest 30 human activity entries.
Tenant custom-field authoring is outside the initial workspace draft contract.

These are explicit constraints, not a scalability claim. Installed HC and Vendor
flows have passed local live acceptance. Subsequent shared repairs have
deterministic regression coverage; the migration report distinguishes their
package fingerprints. Hosted deployment acceptance is not established.
