/**
 * Default model id for apps that opt into persisting reusable `ImportMapping`
 * records inside their own CUE schema (shared by CSV uploads in #31 and
 * recurring connectors in #32).
 */
export const IMPORT_MAPPING_MODEL_ID = "import_mapping";

/**
 * Drop-in CUE `#ModelManifest` entry for `manifest.models` in `schema/app.cue`.
 * Zero compiler or kernel DDL changes required — mappings are ordinary versioned
 * records editable in the browser and readable by MCP agents.
 */
export const IMPORT_MAPPING_CUE_MODEL = `{
	id:    "import_mapping"
	kind:  "entity"
	label: "Import Mapping"
	fields: [
		{id: "name", label: "Name", type: "text", required: true},
		{id: "target_model", label: "Target Model", type: "text", required: true},
		{id: "mapping_key", label: "Mapping Key", type: "text", is_unique: true, required: true},
		{id: "mapping_json", label: "Mapping JSON", type: "json", required: true},
	]
}`;

/**
 * Scopes a header fingerprint to its target model so two tables whose CSVs
 * share headers (e.g. `Name, Email`) never overwrite each other's saved mapping.
 */
export function scopedMappingKey(modelId: string, headerFingerprint: string): string {
  return `${modelId.trim()}:${headerFingerprint}`;
}
