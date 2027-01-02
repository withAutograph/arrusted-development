---
name: add-integration
description: Add recurring saved CSV mappings or external tool syncs (webhooks, MCP-pull crons, scheduled scripts) to an Arrusted app. Uses opt-in `import_mapping`, `connection`, and `sync_log` CUE templates, server operations from `arrusted/import/server`, and `<DataImporter />` from `arrusted/import/ui` for both saved mappings and the "needs mapping" drift queue. Use when a builder asks to save recurring CSV mappings, connect an external tool (Stripe, HubSpot, Rippling, webhooks, etc.), or set up scheduled syncs.
---

# Add Integration & Saved Mappings

Arrusted keeps the starter `schema/app.cue` purely domain-only on day 1.
Use this skill whenever a builder wants either:

1. **Saved recurring CSV mappings** (e.g., uploading the same vendor or payroll CSV every month without remapping columns/enums each time), or
2. **External integrations** (webhook-push Next.js API routes or scheduled MCP-pull / cron scripts that sync records from another tool into the app).

Both workflows share the exact same **`ImportMapping`** artifact (`arrusted/import`) and **`<DataImporter />`** component (`arrusted/import/ui`).

## 1. Add the opt-in CUE models to `schema/app.cue`

- For **saved CSV mappings only**: add `IMPORT_MAPPING_CUE_MODEL` (exported from `arrusted/import`) into `models: [...]` in `schema/app.cue`.
- For **external syncs & webhooks**: add all three models (`IMPORT_MAPPING_CUE_MODEL`, `CONNECTIONS_CUE_MODEL`, `SYNC_LOG_CUE_MODEL`, or `INTEGRATION_MODELS_CUE_TEMPLATE` from `arrusted/import`) into `models: [...]` in `schema/app.cue`.
- Run `bun run compile && bun --env-file=.env.local --env-file=.env.migrate run migrate` from the app root (`app/` inside the monorepo).

### Secret hygiene (non-negotiable)
- **Never** store API keys, webhook signing secrets, or OAuth tokens in `connection.config_json` or any database column.
- Store credentials in environment variables (`STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`, etc.) and keep only non-secret configuration (account id, endpoint URL, sync cursor) in `config_json`.

## 2. Wire saved mappings into `<DataImporter />`

When `import_mapping` exists in the schema, load saved mappings for the active table and pass them into `<DataImporter />`:

```tsx
<DataImporter
  asOf={asOf}
  mode={mode}
  model={model}
  models={schemaModels}
  savedMappings={savedMappings}
  onSaveMapping={saveImportMappingAction}
  onPreview={previewMappedCsvRecords}
  onSave={saveMappedRecords}
  onComplete={() => router.refresh()}
  onLockChange={setImporterLocked}
/>
```

- `savedMappings` is `SavedImportMapping[]` (`{ id, name, mapping }`).
- `onSaveMapping` upserts `{ name, source, target_model: mapping.model, mapping_json: mapping, last_used_at }` into `import_mapping` via the generated data client and returns `{ ok: true, saved }` or `{ ok: false, error }`.
- Leave `savedMappings` / `onSaveMapping` omitted when `import_mapping` is not in the schema — `<DataImporter />` automatically hides the saved-mapping controls.

## 3. Choose the delivery path

For webhooks and scheduled jobs that retry, follow the [prepared delivery example](references/retry.md).
Persist the resolved input, schema revision, mode, change type and run ID on the host's job record before sending. Use `applyRecordImport` on that same submission for every attempt. Never re-preview after an uncertain reply.

For a one-off send, use `importRecords()` from `arrusted/import/server`. It previews again on each call, so passing a request ID alone cannot guarantee replay.

```ts
import { importRecords } from "arrusted/import/server";

const result = await importRecords(definition, context, {
  table: "contact",
  source: "stripe_customers",
  records: batch, // raw source records
  mapping: savedMapping.mapping, // use a stable unique match field for updates
  requestId: deterministicBatchUuid, // optional UUID derived per batch (e.g. UUIDv5 of runId + batchIndex), never shared across batches
  mode: "mainline", // or "draft" if a human must approve every sync batch
});
```

- For a registered background agent, record the run and set the data context's
  `sourceRef` to that run ID. Choose `mode: "draft"` unless the app allows
  direct publication. For direct writes pass the configured `changeTypeId`
  to `importRecords()`. Check that `agent_writes.allow_mainline` covers its
  operations. Keep the run ID and change type stable across retries.
- **Atomic delivery.** Recommend 500 records per submission. Warn that larger imports may take longer or time out, and allow them within payload limits. Never split a delivery automatically. If the operator or integration explicitly chooses separate submissions, each has its own receipt and can succeed or fail independently. Derive a distinct, stable `requestId` for each submission and reuse it only for that submission's exact retry.

When logging the one-off result in `sync_log`, include `run_key`, `source`, `target_model`, `ran_at` and `status` in every entry.

- **Dates** — Prepare one confirmed date per row in `effectiveStartColumn`. A blank needs explicit `useImportDateForBlanks` or correction. Use `recordIdColumn` for existing Arrusted IDs when backfilling before the first version. Only set `history: true` for a confirmed changelog with distinct dates per ID or stable unique text key. Flag ambiguous identities, repeated events and moved event dates. Never infer a deletion from absence.
- **Imported** — Set `status: "imported"`, `record_count: result.count` and `change_set_id: String(result.changeSetId)`. Check `result.mode` for the original destination. A `draft` was submitted for review. If `connection.last_synced_at` tracks published data, advance it only for `mainline` or confirmed approval.
- **Unchanged** — No new writes or receipt. Never use a new preview to infer the outcome of an earlier delivery.
- **Needs mapping** — Pause the batch. Set `status: "needs_mapping"` and write only the returned diagnostics to `drift_json`. Keep the original data in the host's access-controlled source or delivery store. Before acknowledging a non-replayable webhook, persist the full batch there, including `records`, `asOf`, `mode`, `requestId` and any change type and run ID. Diagnostics alone cannot resume the batch.
- **Thrown errors** — Set `status: "error"` and record a safe summary in `error_message`. Omit raw input.

## 4. Build the "Needs mapping" drift queue

When `sync_log` is present, add a small section page (e.g. `app/(sections)/integrations/page.tsx`) listing `sync_log` rows where `status === "needs_mapping"`:

- Show the column names, one-based row numbers and reasons. A batch-level issue can have no row numbers.
- Let an authorized operator correct the saved mapping. For a paused job, only the host job may write records. If you reuse `<DataImporter />`, pass the job’s saved mapping as `initialMapping`. Verify the match field and overrides before saving via `onSaveMapping`. Keep the ordinary record Save disconnected here. Its required `onSave` callback should return `{ ok: false, error: "Save the mapping and resume the job." }` without writing.
- Build `initialSource` from a display copy with a file name, source headers and string cells. Use `""` for missing or null values and `String(value)` for scalars. Reserve structured values for JSON fields and display them with `JSON.stringify`. Enum and relation keys should be scalars. If the provider sends a nested key, extract it in the connector before mapping and use the same input for the job.
- Resume the paused job once with the corrected mapping, the original batch and its saved delivery options.

## 5. Verify before finishing

- Verify webhook signature checks reject unsigned/forged requests before preparing or sending any records.
- Test both the happy path (`status: "imported"`) and a simulated drift payload (unknown enum value or new column → `status: "needs_mapping"` logged to `sync_log` and resolvable in `<DataImporter />`).
- Run `bun run check` from the app root (`app/` inside the monorepo) and confirm `compile` + `migrate` succeed cleanly.
