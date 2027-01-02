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
  `INTEGRATION_MODELS_CUE_TEMPLATE`).
- **`arrusted/import/server`** (Node): `prepareRecordImport`, `applyRecordImport`,
  `WorkSessionToolInputError`, `previewMappedImport` (validates request bounds
  before querying, resolves non-UUID scalar relation text lookups, generates or
  validates `requestId`, and runs canonical dry-run validation), and
  `importRecords()` for one-off sends. See [size guidance](#size-and-matching-cost)
  for payload limits. Version reads use pages of at most 100 IDs. Save submits
  the confirmed rows in one atomic operation. Preview batches unique text and
  plain-decimal unique number keys for import targets (and unique text keys for
  related records) in bounded reads of the caller's authorized records at the
  import effective date. Preview uses exact lookups capped at two matches for
  nonunique relation fields, exotic numeric spellings (such as `1e2`, `1_000`,
  or `NaN`), and keys whose batches cannot establish all matches. Save uses the
  IDs resolved during preview.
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
  - Opt-in CUE schema templates and optional `savedMappings` / `onSaveMapping`
    props on `<DataImporter />` keep starter `app/schema/app.cue` domain-only
    until an app opts in (guided by `.agents/skills/add-integration/SKILL.md`).

Legacy `packages/csv-workspace` and `packages/modules/source-import` were removed
in `#125` after `arrusted/import*` (`#31`) and `importRecords()` (`#32`) shipped.

## Size and matching cost

We recommend 500 source records per submission (`recommendedImportRows`).
Larger requests may take longer or time out. Count each source record once.
Related creations count toward the serialized request size. The CSV parser
limit is 512 KiB and 10,000 data rows. Prepared import input is limited to 768 KiB both upfront and after preview
enrichment (`recordId` / `ifVersion`), before `kernel_validate_change_set_dry_run`.
The generated client limits serialized write requests to 1 MiB.

Preview batches both unique `text` keys and plain-decimal unique `number` keys
in 50-key `op: "in"` reads and 100-row `$version` pages (15 `kernel_data_query`
calls for 500 existing numeric records in PostgreSQL regression tests).
Exotic numeric spellings (such as exponents, underscores, or `NaN`), truncated
batches, and other unique field types fall back to exact `eq` lookups. Scalar
relation lookups remain text fields.

If you know the target UUID, pass it as `RecordImportRow.recordId` to
`applyRecordImport` from `arrusted/import/server`. Updates also require
`ifVersion`. To submit for review, preview with
`{ mode: "draft", preview: true }` to resolve missing versions. Save the
returned `input` with `{ mode: "draft", schemaRevisionId }` using the revision
from that preview. For direct publication (the default), use `mode: "mainline"`
throughout and include the allowed `changeTypeId` for a registered agent.
For a [retry](#retry-a-scheduled-delivery), repeat the save with the same
input, options and caller.

The mapped APIs `importRecords` and `previewMappedImport` use field values for matching.
Both unique `text` and plain-decimal unique `number` keys are batched during preview.
Keep the schema's natural type and measure preview against your database when
importing large batches with exotic numeric spellings or many relation lookups.

## Retry a scheduled delivery

Follow the [prepared delivery example](../.agents/skills/add-integration/references/retry.md)
shipped with the starter. See the [executable PostgreSQL example](../packages/work-session-tools/__tests__/background-import-postgres.test.ts).

## Historical events

A source date is a business field until the mapping explicitly names an
`effectiveStartColumn`. That setting dates each write, including updates.
A blank mapped date holds the row unless the mapping explicitly opts into
`useImportDateForBlanks: true`. This replaces the implicit fallback to
`asOf`. An invalid date always needs correction. A missing mapped column
requires remapping.
A single column may serve both purposes. Direct callers can specify
`RecordImportRow.effectiveStart` in YYYY-MM-DD format.

Resolve matches, relationship labels, corrections and version guards at the
row's effective date. Freeze those dates with the reviewed values and targets.
An unresolved relationship never changes a related record's timeline. Ordinary imports
reject repeated identities. For a confirmed changelog use `history: true`
with distinct dates per record and an Arrusted ID column or stable unique
text key. Preview follows source order. Apply the frozen writes oldest first
in one submission. Never split a record's history to skip a failed row.

Only an explicit Arrusted record ID may extend a record before its first
version. Provide complete opening values. A later name match cannot establish
identity. The preview shows the inclusive end where readable. The database
derives it from the next version at publication. A new intervening version
can shorten that range.

### Preview a mixed file

Use app conventions first. An agent can propose a prepared date column and
explain its choices. For example, in a roster use the start date for a hire,
the exit date for a departure and the selected reporting date for routine
changes. Show the proposed rules to the person before submission. A missing
employee is never an instruction to delete. Ask about an unknown former
employee instead of inventing their employment history.

For an event feed, identify transactions by a stable source key. Check for
moved event dates and reused keys before importing. A lookup on the new date
alone cannot prove the identity of an older transaction. Hold ambiguous rows.
For a correction on the same date, show the changed values.

Use `changeLabelColumn` and `dateSourceColumn` for optional descriptive
headers such as “Hire” and “Start date”. These are preview hints. They never
select an operation, authorize a write or set an effective date. The person
can edit a date in the table and preview again. Report counts from the latest
successful preview only. Keep uploaded values out of model context.

Use `preview.previewRows` to display
the whole comparison and `preview.writeRowNumbers` to locate the actual
writes in the submitted source. `preview.input` contains only the frozen
writes. When the count is zero, skip Save. A new delivery using
`importRecords` can return `status: "unchanged"` without a receipt. This
is not proof that a previous request succeeded. Replay the original frozen
request to recover a lost receipt.
