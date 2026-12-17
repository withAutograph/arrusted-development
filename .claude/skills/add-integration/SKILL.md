---
name: add-integration
description: Add recurring saved CSV mappings or external tool syncs (webhooks, MCP-pull crons, scheduled scripts) to an Arrusted app. Uses opt-in `import_mapping`, `connection`, and `sync_log` CUE templates, `importRecords()` from `arrusted/import/server`, and `<DataImporter />` from `arrusted/import/ui` for both saved mappings and the "needs mapping" drift queue. Use when a builder asks to save recurring CSV mappings, connect an external tool (Stripe, HubSpot, Rippling, webhooks, etc.), or set up scheduled syncs.
---

# Add Integration & Saved Mappings

Arrusted keeps the starter `app/schema/app.cue` purely domain-only on day 1.
Use this skill whenever a builder wants either:

1. **Saved recurring CSV mappings** (e.g., uploading the same vendor or payroll CSV every month without remapping columns/enums each time), or
2. **External integrations** (webhook-push Next.js API routes or scheduled MCP-pull / cron scripts that sync records from another tool into the app).

Both workflows share the exact same **`ImportMapping`** artifact (`arrusted/import`) and **`<DataImporter />`** component (`arrusted/import/ui`).

## 1. Add the opt-in CUE models to `app/schema/app.cue`

- For **saved CSV mappings only**: add `IMPORT_MAPPING_CUE_MODEL` (exported from `arrusted/import`) into `models: [...]` in `app/schema/app.cue`.
- For **external syncs & webhooks**: add all three models (`IMPORT_MAPPING_CUE_MODEL`, `CONNECTIONS_CUE_MODEL`, `SYNC_LOG_CUE_MODEL`, or `INTEGRATION_MODELS_CUE_TEMPLATE` from `arrusted/import`) into `models: [...]` in `app/schema/app.cue`.
- Run `bun run compile && bun run migrate` from `app/`.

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

## 3. Sync external records with `importRecords()`

Use `importRecords()` from `arrusted/import/server` in webhook routes (`app/api/integrations/<provider>/route.ts`) and scheduled pull scripts (`app/scripts/sync-<provider>.ts`):

```ts
import { importRecords } from "arrusted/import/server";

const result = await importRecords(definition, context, {
  table: "contact",
  source: "stripe_customers",
  records: batch, // 1..100 raw source objects per batch
  mapping: savedMapping.mapping, // should set `matchBy` to an `is_unique` field for idempotent upserts
  requestId: deterministicRunUuid, // optional UUID for idempotent webhook/cron retries
  mode: "mainline", // or "draft" if a human must approve every sync batch
});
```

- **`result.status === "imported"`**: records committed cleanly. Write a `sync_log` entry with `status: "imported"`, `record_count: result.count`, `change_set_id: String(result.changeSetId)`, and update `connection.last_synced_at`.
- **`result.status === "needs_mapping"`**: the upstream API added an unmapped column, introduced a new enum value, or failed relation lookup. **Never swallow or silently drop the batch.** Write a `sync_log` entry with `status: "needs_mapping"` and `drift_json: result` so it appears in the **"Needs mapping"** review queue.

## 4. Build the "Needs mapping" drift queue

When `sync_log` is present, add a small section page (e.g. `app/app/(sections)/integrations/page.tsx`) listing `sync_log` rows where `status === "needs_mapping"`:

- Clicking a drifted sync mounts the **exact same `<DataImporter />`** preloaded from `drift_json`:
  - `initialSource={{ fileName: drift.source, headers: drift.headers, rows: drift.sampleRows }}`
  - `initialMapping={drift.mapping}`
  - `onSaveMapping={...}` (updates the saved `import_mapping` record so future syncs succeed automatically!)
- After the human resolves the drifted column/enum and saves the mapping (and optionally imports the sample batch), re-running the sync commits cleanly with zero code changes.

## 5. Verify before finishing

- Verify webhook signature checks reject unsigned/forged requests before calling `importRecords()`.
- Test both the happy path (`status: "imported"`) and a simulated drift payload (unknown enum value or new column → `status: "needs_mapping"` logged to `sync_log` and resolvable in `<DataImporter />`).
- Run `bun run check` from `app/` and confirm `compile` + `migrate` succeed cleanly.
