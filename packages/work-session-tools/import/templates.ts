import type { ImportMapping } from "./mapping";

/** A persisted `ImportMapping` record loaded from an app's `import_mapping` table. */
export type SavedImportMapping = {
  id: string;
  name: string;
  mapping: ImportMapping;
};

/**
 * Opt-in CUE model for persisting reusable CSV and integration column mappings.
 * Paste into `models: [...]` in `app/schema/app.cue` and run `arrusted compile && arrusted migrate`.
 */
export const IMPORT_MAPPING_CUE_MODEL = `{
  id: "import_mapping"
  kind: "entity"
  label: "Import Mapping"
  display_field_id: "name"
  fields: [
    {id: "name", label: "Name", type: "text", required: true, is_unique: true},
    {id: "source", label: "Source", type: "text", required: true},
    {id: "target_model", label: "Target Table", type: "text", required: true},
    {id: "mapping_json", label: "Mapping", type: "json", required: true},
    {id: "last_used_at", label: "Last Used", type: "datetime"},
  ]
}`;

/**
 * Opt-in CUE model for external integration connections (store OAuth secrets in env vars,
 * never in `config_json`).
 */
export const CONNECTIONS_CUE_MODEL = `{
  id: "connection"
  kind: "entity"
  label: "Connection"
  display_field_id: "name"
  fields: [
    {id: "name", label: "Name", type: "text", required: true, is_unique: true},
    {id: "provider", label: "Provider", type: "text", required: true},
    {id: "status", label: "Status", type: "enum", required: true, option_set: [
      {id: "active", label: "Active"},
      {id: "paused", label: "Paused"},
      {id: "error", label: "Error"},
    ]},
    {id: "config_json", label: "Configuration", type: "json"},
    {id: "last_synced_at", label: "Last Synced", type: "datetime"},
  ]
}`;

/**
 * Opt-in CUE model for recording sync runs and surfacing `"needs_mapping"` drift items
 * into the shared `<DataImporter />` review queue.
 */
export const SYNC_LOG_CUE_MODEL = `{
  id: "sync_log"
  kind: "entity"
  label: "Sync Log"
  display_field_id: "run_key"
  fields: [
    {id: "run_key", label: "Run Key", type: "text", required: true, is_unique: true},
    {id: "connection", label: "Connection", type: "relation", target_model: "connection"},
    {id: "source", label: "Source", type: "text", required: true},
    {id: "target_model", label: "Target Table", type: "text", required: true},
    {id: "status", label: "Status", type: "enum", required: true, option_set: [
      {id: "imported", label: "Imported"},
      {id: "needs_mapping", label: "Needs Mapping"},
      {id: "error", label: "Error"},
    ]},
    {id: "record_count", label: "Records", type: "number"},
    {id: "change_set_id", label: "Change Set", type: "text"},
    {id: "drift_json", label: "Drift Payload", type: "json"},
    {id: "error_message", label: "Error", type: "text"},
    {id: "ran_at", label: "Ran At", type: "datetime", required: true},
  ]
}`;

/** Combined opt-in CUE snippet containing `import_mapping`, `connection`, and `sync_log`. */
export const INTEGRATION_MODELS_CUE_TEMPLATE = `${IMPORT_MAPPING_CUE_MODEL},
${CONNECTIONS_CUE_MODEL},
${SYNC_LOG_CUE_MODEL}`;
