# Import Principles

This document is the implementation contract for data ingestion and mapping in
Arrusted (`arrusted/import`, `arrusted/import/server`, and `arrusted/import/ui`).

## Product contract (Web-First, Two Doors)

Every import workflow works **100% end-to-end in the browser** with no AI host
required, while allowing external MCP agents (Claude, Codex, Cursor, etc.) to
prepare complex files through the exact same typed record-write boundary:

1. **Source intake:** The human drops or pastes a CSV file (up to 100 rows /
   512 KiB per batch) and selects the target table, effective date, and save
   mode (`mainline` or `draft`).
2. **Deterministic mapping (`ImportMapping`):**
   - `autoSuggestImportMapping` recalls any saved `ImportMapping` whose
     `headerFingerprint` matches the uploaded file (making repeat imports from
     the same source 1-click), or auto-matches columns by normalized id/name/label.
   - Unrecognized enum values surface inline for explicit option remapping.
   - Non-UUID relation values resolve deterministically against a chosen target
     lookup field (defaulting to `display_field_id`, e.g. Company Name -> `record_id`),
     reporting missing or ambiguous references before commit.
   - Repeat-import upserts use an explicit `is_unique` schema field (`matchBy`)
     resolving to `record_id` updates or `new_record_id` creates rather than
     retired `external_key` values.
3. **Optional agent assist & handoff:**
   - Host apps may optionally wire `onSuggestMapping` for a 1-shot stateless
     mapping suggestion, without bundling an LLM SDK or agent chat sidebar into
     `arrusted`.
   - For messy, multi-sheet, or pivoted files where deterministic column mapping
     is suboptimal, `<DataImporter />` provides a 1-click *"Copy for AI agent"*
     handoff prompt (`formatAgentImportHandoff`) so the user's external agent can
     prepare and stage the records.
4. **Canonical dry-run validation & Save:**
   - Preview runs server-side relation resolution, `matchBy` lookup, and
     `kernel_validate_change_set_dry_run` before showing creates vs. updates.
   - One explicit human Save submits all rows in one atomic `ApplyChangeSet`
     (`mainline` or `draft`). The kernel owns authorization, validation,
     idempotency, atomicity, and persistence.

## First-class `ImportMapping` artifact

- Saved mappings are plain versioned JSON (`ImportMapping`, `version: 1`)
  containing `model`, `headerFingerprint`, `columns`, optional `enumValues`,
  optional `relationLookup`, and optional `matchBy`.
- Apps that want persistent 1-click repeat imports drop `IMPORT_MAPPING_CUE_MODEL`
  into their `schema/app.cue`. Mappings are stored as ordinary auditable records
  (zero kernel DDL changes), shared by both one-off CSV uploads (`#31`) and
  recurring connectors (`#32`).

## Authority and layering

- **Kernel & app write guards remain authoritative.** `arrusted/import` is pure
  universal TypeScript (zero Node or React dependencies); `arrusted/import/server`
  executes all relation lookups, saved-mapping reads/writes, and dry-run/apply
  writes strictly through the caller's authorized `DataContext`.
- **Single public boundary:** Starter `app/` and downstream consumers import
  from `arrusted/import`, `arrusted/import/server`, and `arrusted/import/ui`
  (never private `@autograph/*` workspace packages).
- Legacy `packages/csv-workspace` and `packages/modules/source-import` are
  superseded and tracked for removal in issue #115.
