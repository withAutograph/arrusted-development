# Import Principles

## Public `arrusted/import*` Boundary (Web-First Deterministic CSV & Integration Import)

Starter `app/` and downstream apps import CSV and integration ingestion primitives
from the public `arrusted` package rather than private `@autograph/*` workspaces:

- **`arrusted/import`** (universal pure TS): `readImportCsv` (up to 100 rows /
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
  `importRecords()` for recurring webhook/cron syncs. Preview batches unique text
  keys for import targets and related records in bounded reads of the caller's
  authorized records at the import effective date. Preview uses exact lookups
  capped at two matches for nonunique relation fields and keys whose batches
  cannot establish all matches. Save uses the IDs resolved during preview.
  Import updates also retain the subject's effective-date `ifVersion`. If any
  record changed, preview the batch again. After a lost reply, retry the same
  resolved input, schema revision and mode to recover the original receipt.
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
  retaining a text fallback for text-only clients.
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
in `#115` after `arrusted/import*` (`#31`) and `importRecords()` (`#32`) shipped.

## Retry a scheduled delivery

A successful update to employee E17 changes the record version even if the
employee number stays the same. Calling `importRecords()` again previews the
new version. Reusing the request ID alone can then return `idempotency_conflict`.

For retryable jobs, use two steps. First check the source columns against
the approved mapping and stop on drift. For each new batch of up to 100 rows,
prepare once in the job's trusted context and **persist before sending**.

```ts
import { previewMappedImport, applyRecordImport } from "arrusted/import/server";

const options = { mode: "mainline" as const, changeTypeId: "stock" };
// Explicitly ignored headers are present in mapping.columns with an empty target.
if (rows.some(row => Object.keys(row).some(key => !Object.hasOwn(mapping.columns, key)))) {
  throw new Error("Mapping review required");
}
const result = await previewMappedImport(definition, context, {
  ...options, asOf, mapping, rows, requestId,
});
if (!result.ok) throw new Error("Mapping review required");
const { input, schemaRevisionId } = result.preview;
const prepared = { input, options: { ...options, schemaRevisionId }, runId };
```

Save `prepared` as private JSON on the host's existing job record. Associate
one immutable batch with each request ID in the same app, tenant and actor.
Use `mode: "draft"` for review. Keep the original effective date, resolved
IDs, versions, change type and schema revision. Never acknowledge a delivery
before the host can recover it.

For **both the first send and every retry**, load that stored JSON and open
the same actor's context with `sourceRef` set to the stored run ID.

```ts
const receipt = await applyRecordImport(definition, context, saved.input, saved.options);
```

Record the returned change set ID. On a lost reply, retry this step only.
A confirmed stale refusal requires fresh review. A changed batch requires
a new request ID. See the [executable PostgreSQL example](../packages/work-session-tools/__tests__/background-import-postgres.test.ts).
