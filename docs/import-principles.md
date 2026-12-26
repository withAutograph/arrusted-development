# Import Principles

## Public `arrusted/import*` Boundary (Web-First Deterministic CSV & Integration Import)

Starter `app/` and downstream apps import CSV and integration ingestion primitives
from the public `arrusted` package rather than private `@autograph/*` workspaces:

- **`arrusted/import`** (universal pure TS): `readImportCsv` (up to 10,000 data rows /
  512 KiB), `ImportMapping`, `suggestImportMapping` (2-pass bidirectional
  unambiguous header auto-match, create-only `matchBy: undefined` by default),
  `applyImportMapping` (explicit user enum overrides + unambiguous enum matching,
  relation ID substitution, blank cells omitted / unchanged on update), and
  opt-in CUE schema templates (`IMPORT_MAPPING_CUE_MODEL`,
  `CONNECTIONS_CUE_MODEL`, `SYNC_LOG_CUE_MODEL`,
  `INTEGRATION_MODELS_CUE_TEMPLATE`). `ImportMapping.effectiveStartColumn`
  optionally names a CSV column supplying per-row `$effectiveStart`
  (`YYYY-MM-DD`) — either a column also mapped to a domain date field such as
  `hire_date` or `invoice_date`, or an unmapped standalone date column — with
  blank cells falling back to the batch `asOf` and malformed dates flagged as
  `invalid_effective_start` during preview.
- **`arrusted/import/server`** (Node): `prepareRecordImport`, `applyRecordImport`,
  `WorkSessionToolInputError`, `previewMappedImport` (validates request bounds
  before querying, resolves non-UUID scalar relation text lookups at each row's
  effective date, generates or validates `requestId`, and runs canonical dry-run
  validation), and `importRecords()` for one-off sends. `RecordImportRow.effectiveStart`
  carries per-row `YYYY-MM-DD` dates. See [size guidance](#size-and-matching-cost)
  for payload limits. Version reads use pages of at most 100 IDs. Save submits
  the confirmed rows in one atomic operation. Preview batches unique text and
  plain-decimal unique numeric keys for import targets (and unique text keys for
  related records) in bounded reads of the caller's authorized records grouped
  by each row's effective date. Preview uses exact lookups capped at two
  matches for nonunique relation fields, exotic numeric spellings, and keys
  whose batches cannot establish all matches. Save uses the IDs resolved during
  preview.
  Import updates also retain the subject's effective-date `ifVersion`. If any
  record changed, preview the batch again. The starter displays corrective
  guidance for business-rule refusals without raw database diagnostics. After
  a lost reply, retry the same resolved input, schema revision and mode to
  recover the original receipt.
  Use a stable, unique match field. Preview confirms the match key
  alongside the record version and stops if the key has changed.
- **`arrusted/import/ui`** (`"use client"`): `<DataImporter />` (host-controlled
  `model`, `asOf`, `mode`, `onLockChange` with internal upload → map → preview →
  explicit Save workflow, optional preloaded `initialSource` / `initialMapping`,
  optional `savedMappings` / `onSaveMapping`, resolved relation display labels in
  preview, and frozen-request retry on uncertain transport errors).
- **MCP App Door (`open_importer` + `/api/canvas`)**: `open_importer` renders the
  exact same `<DataImporter />` inside the signed-in human's MCP App frame
  (`ui://autograph/canvas`, `mode: "import"`), optionally preloaded with rows and
  an agent-proposed `ImportMapping`. Preview (`import_preview`) and Save
  (`import_save`) run over `/api/canvas` strictly as the signed-in human — never
  on the agent's connection — eliminating JSON copy-paste for MCP App hosts while
  retaining a text fallback for text-only clients. Import history credits the
  person who saves. It does not record who prepared the rows or mapping.
- **Integrations & Saved Mappings (`#32`)**:
  - For one-off sends, `importRecords()` (`arrusted/import/server`) runs the
    `ImportMapping` + `previewMappedImport` pipeline for webhooks and scheduled
    syncs: valid mappings commit automatically via `applyRecordImport`
    while unmapped new columns, disappeared/blank
    required or `matchBy` columns, unknown enum values, or relation lookup drift
    return `needs_mapping` with reasons, column names and one-based row numbers.
    Load the original rows from the host for authorized mapping review.
    On success, `mode` distinguishes submission for review (`draft`) from
    direct publication (`mainline`). It describes the original submission.
  - For a registered background agent, pass the recorded run ID as `sourceRef`
    on the trusted data context. Preview and Save use that reference for
    attribution. The integration's `source` names the feed and cannot identify
    the agent run. Use `mode: "draft"` for review. To publish directly, supply
    the app's `changeTypeId` to `importRecords()`. The schema must allow that
    change type and operation in `agent_writes.allow_mainline`. For retries, use the prepared submission below.
  - When `effectiveStartColumn` is configured, `importRecords()` returns
    `status: "needs_mapping"` if that key is absent from every record in a batch
    (fail-closed so upstream field renames cannot silently stamp batch `asOf`).
    JSON connectors using `effectiveStartColumn` should include `null` or `""`
    when a batch has no date values, or omit `effectiveStartColumn` when all
    writes use `asOf`.
  - Opt-in CUE schema templates and optional `savedMappings` / `onSaveMapping`
    props on `<DataImporter />` keep starter `app/schema/app.cue` domain-only
    until an app opts in (guided by `.agents/skills/add-integration/SKILL.md`).

Legacy `packages/csv-workspace` and `packages/modules/source-import` were removed
in `#125` after `arrusted/import*` (`#31`) and `importRecords()` (`#32`) shipped.

## Size and matching cost

We recommend 500 source records per submission (`recommendedImportRows`).
Larger requests may take longer or time out. Count each source record once.
Related creations count toward the serialized request size. The CSV parser
limit is 512 KiB and 10,000 data rows. Prepared import input is limited to
768 KiB — enforced both before matching and again during
`applyRecordImport(..., { preview: true })` after `recordId` and `ifVersion`
UUIDs are populated (before the kernel dry run) so an import cannot pass
preview and then fail on Save. The generated client limits serialized write
requests to 1 MiB.

Preview batches matches and `$version` verification on both unique `text` and
unique `number` keys (50-key `op: "in"` match batches + 100-row `$version`
pages, preserving PostgreSQL `numeric` equality such as `"12"` and `"12.0"`).
Exotic numeric spellings (such as scientific notation or underscores) and
truncated batches fall back to exact lookups. Because `kernel_data_query` evaluates one `as_of` date per query, historical
imports with many distinct per-row `effectiveStart` dates group `matchBy`,
relation, and `$version` reads per distinct effective date. Lookups are
point-in-time as of each row's effective date (`row.effectiveStart ?? asOf`):
a row dated earlier than an existing record's first version plans a create
(which mainline dry-run refuses with a unique-conflict error if the key is
live; in `draft` mode, uniqueness is checked when the draft is approved), so run
historical backfills in chronological order. When `effectiveStartColumn` is
paired with `matchBy` updates, matched updates apply effective on each row's
date; leave `effectiveStartColumn` unset for current-day syncs that carry an
existing date field such as `hire_date`. See
[#403](https://github.com/withAutograph/arrusted-development/issues/403) for
planned `0.4` timeless models and earliest-referenced inception backdating.

If you know the target UUID, pass it as `RecordImportRow.recordId` to
`applyRecordImport` from `arrusted/import/server`. Updates also require
`ifVersion`. To submit for review, preview with
`{ mode: "draft", preview: true }` to resolve missing versions. Save the
returned `input` with `{ mode: "draft", schemaRevisionId }` using the revision
from that preview. For direct publication (the default), use `mode: "mainline"`
throughout and include the allowed `changeTypeId` for a registered agent.
For a [retry](#retry-a-scheduled-delivery), repeat the save with the same
input, options and caller.

The mapped APIs `importRecords` and `previewMappedImport` use field values for
matching. Both unique `text` and unique `number` keys batch cleanly when rows
share an effective date; for exotic numeric spellings or many distinct dates in
one file, measure preview against your database before relying on it in an
interactive workflow.

## Scope boundaries and `0.4` deferrals

Four historical-import extensions are intentionally deferred past `0.3.1`:

1. **One row per matched record per batch:** Each import enforces at most one
   row per `recordId` or `matchBy` key (regardless of per-row
   `effectiveStart`), so historical event tables (invoices, transactions,
   observations) import in one batch while multi-date timelines for the *same*
   entity (e.g., multiple status changes for one employee) run in separate
   chronological batches. Single-file multi-version entity sequencing is
   deferred to `0.4`.
2. **No `$effectiveEnd` mapping:** Kernel `RowVersionWrite` has no writable
   `effective_end` field; `effective_end` is derived from subsequent versions
   or tombstones. Mapping an end-date column to synthetic deletes would risk
   deleting expired records. Put contract or period end dates on declared `date`
   fields.
3. **No schema-level `sets_effective_start` attribute yet:** Declaring a field
   like `hire_date` as automatically setting `$effectiveStart` has cross-surface
   effects across `schema-compiler`, `ops.<model>.create`, Canvas Grid, and MCP
   tools, including create-vs-update asymmetry (an update carrying an existing
   `hire_date` must not backdate the update). `ImportMapping.effectiveStartColumn`
   in `0.3.1` is forward-compatible with auto-defaulting from a future `0.4`
   schema rule on create.
4. **No timeless models or earliest-referenced inception backdating yet:**
   Records with no intrinsic start date or targets referenced at an earlier date
   are tracked for `0.4` in
   [#403](https://github.com/withAutograph/arrusted-development/issues/403).

## Retry a scheduled delivery

Follow the [prepared delivery example](../.agents/skills/add-integration/references/retry.md)
shipped with the starter. See the [executable PostgreSQL example](../packages/work-session-tools/__tests__/background-import-postgres.test.ts).
