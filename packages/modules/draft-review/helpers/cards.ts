// Draft-review module — pure helpers (grouping + diff stringification).
//
// Layer rules:
//   - Lives under `packages/modules/draft-review/`. Imports `@contracts`
//     type-only.
//   - No app-narrowed identifiers (no `position`, no `department`, no
//     `person` in names or string literals here). App-specific dispatch
//     for relation labels is delegated to the `relationLabel` callback
//     supplied to value-formatting helpers.
//
// Concept map (USER COPY, not substrate):
//   draft     — change_set with status=draft (USER WORD: "Draft")
//   published — change_set with status=mainline (USER WORD: "Published")
//
// Grouping (same shape both tabs):
//   Per change set    = named entries and entries with several material rows,
//                       with header-level actions.
//   Unnamed by type   = single-material-row entries grouped by change_type_id,
//                       with per-row actions.
//
// Declared change type columns come first, even when a row has no diff for
// them. The default multi-row card also includes every changed field.

// Relative import (not `@engines/format`): the `mise run test:app`
// runner uses Bun without a tsconfig path resolver, so the alias fails to
// load at module-eval time.
import { formatField, formatIsoDateLong } from "../../../engines/format/index";
import type {
  ChangeType,
  ChangeTypeId,
  DraftSummary,
  Field,
  FieldDiff,
  FieldType,
  FieldValue,
  Model,
  ModelId,
  RecordDiff,
  RecordId,
  RecordKey,
} from "@contracts";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

// Subset of `DraftSummary` the card builders actually read. Mirrored as
// an `Omit<DraftSummary, "schema_revision_id">` because the published
// loader (`usePublished`) synthesizes this shape from a
// `RecentActivityEntry`, which the kernel does NOT issue with a
// `schema_revision_id` field — and the wire contract states 0 is never
// a valid value (kernel uses positive ids for real revisions). Keeping
// the field on `DraftWithDiff.draft` would have forced `usePublished`
// to stamp a fake `0`, which leaked a wire-contract violation into a
// shape that's structurally typed downstream. Now both real drafts
// (consume DraftSummary directly) and synthesized published entries
// (which never had a revision id) satisfy the shape honestly.
//
// P11 P4: see the helper file's CHANGELOG / FR-A flow.
export type DraftWithDiff = {
  // `entry_notes`: rule notes a working-session Save carried, keyed
  // `model:record:field`.
  draft: Omit<DraftSummary, "schema_revision_id"> & {
    entry_notes?: Readonly<Record<string, string>> | null;
  };
  records: ReadonlyArray<RecordDiff>;
};

// One row in a card.
export type CardRow = {
  // The model the record belongs to, so an app can name records of any model.
  model_id: ModelId;
  record_id: RecordId;
  // Optional for consumers that provide their own card rows.
  version_id?: RecordDiff["version_id"];
  effective_start: string;
  effective_end?: string | null;
  operation?: "delete" | "restore";
  // The change_set id that owns THIS row. For named-bulk cards every row
  // shares the same id (the bulk's id); for unnamed type-group cards each
  // row has its own (one row = one whole change_set).
  change_set_id: number;
  // Map field_id → diff. Cells whose field_id isn't in the map render "—".
  diffByField: ReadonlyMap<string, FieldDiff>;
  // Map field_id → the rule note the value was staged with ("By rule: …").
  ruleNotes?: ReadonlyMap<string, string>;
};

// One card. `kind="named"` cards have a single `change_set_id`; the actions
// at the header act on the whole change set. `kind="unnamed-by-type"` cards
// aggregate multiple change_sets of the same change_type — actions live in
// the per-row strip and target each row's `change_set_id`.
export type ApprovalCard =
  | {
      kind: "named";
      key: string;
      change_set_id: number;
      change_type_id: ChangeTypeId;
      // Schema-declared label for `change_type_id`, resolved at card-build
      // time so the named-bulk header pill renders the canonical label
      // rather than a snake_case-prettified fallback.
      change_type_label: string;
      title: string; // notes or affected model labels
      // Status drives the actions: drafts get Discard/Publish; published get
      // Revert; rejected (discarded) drafts are read-only.
      status: CardStatus;
      columns: ReadonlyArray<ColumnSpec>;
      rows: ReadonlyArray<CardRow>;
      // Per-draft cards (`cardPerDraft`) also carry who saved the draft,
      // when, and its note (on a rejected draft, the rejection note).
      author_id?: string | null;
      created_at?: string;
      note?: string | null;
    }
  | {
      kind: "unnamed-by-type";
      key: string;
      change_type_id: ChangeTypeId;
      title: string; // change_type.label, pluralized
      status: CardStatus;
      columns: ReadonlyArray<ColumnSpec>;
      rows: ReadonlyArray<CardRow>;
      // Number of distinct change_sets aggregated into this card. Useful
      // for the meta line ("2 records · 2 separate drafts").
      changeSetCount: number;
    };

export type CardStatus = "draft" | "published" | "rejected";

export type ColumnSpec = {
  field_id: string;
  // Present when this field ID has a separate column for each affected model.
  model_id?: ModelId;
  model_label?: string;
  // Pulled from `field.label` in the schema — NEVER snake_case.
  label: string;
  // The field's declared type — drives value formatting on both sides of
  // the diff.
  type: FieldType;
  option_set?: Field["option_set"];
};

// App-supplied resolver from a relation's (field_id, target record_id) to
// a display label. Returns null/undefined when the label hasn't loaded yet;
// the caller falls back to the raw record id.
//
// Why a callback instead of a typed lookup: the module deliberately does
// not name app-domain relations (e.g. `department`, `person`). The app
// captures whatever lookup tables it has in closure and dispatches on
// `field_id` itself.
export type RelationLabelLookup = (
  fieldId: string,
  key: Extract<RecordKey, { type: "record_id" }>,
) => string | null | undefined;

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

// Whether a draft's notes counts as "named". Empty / whitespace-only notes
// fall back to the unnamed-by-type bucket.
export function isNamedDraft(notes: string | null | undefined): boolean {
  return typeof notes === "string" && notes.trim().length > 0;
}

// Drop records that have no actual field changes (and no tombstone changes).
// Seeded data and round-trip no-ops can produce these.
export function isMaterialDiff(record: RecordDiff): boolean {
  if (record.fields.length > 0 || (record.custom_fields ?? []).length > 0) return true;
  if (
    record.before_tombstones_record !== record.after_tombstones_record ||
    record.before_untombstones_record !== record.after_untombstones_record
  ) {
    return true;
  }
  return false;
}

// Build the column spec list for a change_type — these are the columns the
// CARD displays, regardless of what any individual row touches. Falls back
// to the union of touched fields across the diff if `change_type.touches`
// is empty (catch-all types).
export function columnsForCard(args: {
  changeType: ChangeType | null;
  fieldsById: ReadonlyMap<string, Field>;
  diffs: ReadonlyArray<RecordDiff>;
}): ColumnSpec[] {
  const { changeType, fieldsById, diffs } = args;
  return Array.from(columnModels(changeType, diffs).keys(), (id) =>
    columnSpec(id, fieldsById.get(id)),
  );
}

function columnModels(
  changeType: ChangeType | null,
  diffs: ReadonlyArray<RecordDiff>,
  includeAllFields = false,
): Map<string, Set<ModelId>> {
  const columns = new Map<string, Set<ModelId>>();
  const add = (fieldId: string, modelId: ModelId) => {
    const modelIds = columns.get(fieldId);
    if (modelIds) modelIds.add(modelId);
    else columns.set(fieldId, new Set([modelId]));
  };

  if (changeType) {
    for (const id of changeType.touches) add(id, changeType.target_model);
  }
  for (const record of diffs) {
    for (const field of record.fields) {
      if (includeAllFields || !changeType?.touches.length || columns.has(field.field_id)) {
        add(field.field_id, record.model_id);
      }
    }
  }
  // Tenant custom fields are never in a change type's touches; show every
  // one the diffs change, after the declared columns.
  for (const record of diffs) {
    for (const field of record.custom_fields ?? []) add(field.field_id, record.model_id);
  }
  return columns;
}

function columnSpec(id: string, field: Field | undefined): ColumnSpec {
  return {
    field_id: id,
    label: field?.label ?? id,
    type: field?.type ?? "text",
    option_set: field?.option_set,
  };
}

// Build the card list from the loaded drafts + their diffs.
//
// Order:
//   - Per-change-set cards first, sorted by change_set id desc (newest first).
//   - Then unnamed type-group cards, sorted by change_type label asc.
//
// Each card's rows are sorted by record_id for stable paint.
export function buildDraftCards(args: {
  drafts: ReadonlyArray<DraftWithDiff>;
  primaryModel: Model | null;
  changeTypes: ReadonlyArray<ChangeType>;
  // Default change_type to attribute drafts to when the wire's
  // `change_type_id` is null. Apps thread their catch-all type id here;
  // module doesn't pick.
  defaultChangeTypeId: ChangeTypeId;
  // Every model a draft may touch. When given, each record's columns are
  // labelled from its own model (drafts spanning several models), and
  // per-draft card titles name the models.
  models?: ReadonlyArray<Model>;
  // One card per draft, never grouped by change type, carrying its author,
  // time and note. Two drafts touching the same cell stay apart.
  cardPerDraft?: boolean;
  status?: CardStatus;
}): ApprovalCard[] {
  const { drafts, primaryModel, changeTypes, defaultChangeTypeId, models } = args;
  const cardStatus: CardStatus = args.status ?? "draft";
  const isRejected = cardStatus === "rejected";
  const modelsById = new Map(models?.map((model) => [model.id, model]));
  if (primaryModel) modelsById.set(primaryModel.id, primaryModel);
  const fieldsByModel = new Map(
    Array.from(modelsById, ([id, model]) => [id, new Map(model.fields.map((f) => [f.id, f]))]),
  );
  const columnsFor = (
    changeType: ChangeType | null,
    records: ReadonlyArray<RecordDiff>,
    includeAllFields = false,
  ): ColumnSpec[] => {
    const columns: ColumnSpec[] = [];
    for (const [id, modelIds] of columnModels(changeType, records, includeAllFields)) {
      for (const modelId of modelIds) {
        const column = columnSpec(id, fieldsByModel.get(modelId)?.get(id));
        columns.push(
          modelIds.size > 1
            ? {
                ...column,
                model_id: modelId,
                model_label: modelsById.get(modelId)?.label ?? modelId,
              }
            : column,
        );
      }
    }
    return columns;
  };
  const changeTypeById = new Map<string, ChangeType>();
  for (const ct of changeTypes) changeTypeById.set(ct.id, ct);

  const named: ApprovalCard[] = [];
  const unnamedByType = new Map<string, { draft: DraftWithDiff["draft"]; record: RecordDiff }[]>();

  for (const entry of drafts) {
    const draftId = entry.draft.id;
    const records = entry.records.filter(isMaterialDiff);
    if (records.length === 0) continue;
    const ctId = entry.draft.change_type_id ?? defaultChangeTypeId;
    const rejectionReason =
      isRejected && isNamedDraft(entry.draft.discard_reason)
        ? (entry.draft.discard_reason ?? "").trim()
        : null;
    const authorNotes = isNamedDraft(entry.draft.notes) ? (entry.draft.notes ?? "").trim() : null;
    const unnamedMultiRow = authorNotes === null && rejectionReason === null && records.length > 1;
    if (args.cardPerDraft || unnamedMultiRow) {
      const ct = changeTypeById.get(ctId) ?? null;
      named.push({
        kind: "named",
        key: `draft:${draftId}`,
        change_set_id: draftId,
        change_type_id: ctId,
        // No pill for a change type the schema does not declare.
        change_type_label: ct ? ct.label : "",
        title: modelsTitle(records, models),
        status: cardStatus,
        columns: columnsFor(ct, records, !args.cardPerDraft),
        rows: records
          .map((r) => buildCardRow(r, draftId, entry.draft.entry_notes))
          .sort(compareRows),
        author_id: entry.draft.actor_id ?? null,
        created_at: entry.draft.created_at,
        note: rejectionReason ?? authorNotes,
      });
    } else if (authorNotes !== null || rejectionReason !== null) {
      const ct = changeTypeById.get(ctId) ?? null;
      named.push({
        kind: "named",
        key: `named:${draftId}`,
        change_set_id: draftId,
        change_type_id: ctId,
        change_type_label: ct ? ct.label : ctId,
        title: authorNotes ?? modelsTitle(records, models),
        status: cardStatus,
        columns: columnsFor(ct, records),
        rows: records
          .map((r) => buildCardRow(r, draftId, entry.draft.entry_notes))
          .sort((a, b) => a.record_id.localeCompare(b.record_id)),
        ...(rejectionReason !== null ? { note: rejectionReason } : {}),
      });
    } else {
      const single = { draft: entry.draft, record: records[0]! };
      const bucket = unnamedByType.get(ctId);
      if (bucket) {
        bucket.push(single);
      } else {
        unnamedByType.set(ctId, [single]);
      }
    }
  }

  named.sort((a, b) =>
    a.kind === "named" && b.kind === "named" ? b.change_set_id - a.change_set_id : 0,
  );

  const unnamed: ApprovalCard[] = [];
  for (const [ctId, entries] of unnamedByType.entries()) {
    const ct = changeTypeById.get(ctId) ?? null;
    const allRecords = entries.map(({ record }) => record);
    const rows = entries.map(({ draft, record }) =>
      buildCardRow(record, draft.id, draft.entry_notes),
    );
    unnamed.push({
      kind: "unnamed-by-type",
      key: `unnamed:${ctId}`,
      change_type_id: ctId,
      title: pluralizeChangeTypeLabel(ct ? ct.label : ctId),
      status: cardStatus,
      columns: columnsFor(ct, allRecords),
      rows: rows.sort((a, b) => a.record_id.localeCompare(b.record_id)),
      changeSetCount: entries.length,
    });
  }
  unnamed.sort((a, b) => a.title.localeCompare(b.title));

  return [...named, ...unnamed];
}

// Build the card list for the Published tab. Same shape as drafts; relabels
// status="published" so the renderer swaps actions (Revert) and pill color.
export function buildPublishedCards(args: {
  entries: ReadonlyArray<DraftWithDiff>;
  primaryModel: Model | null;
  changeTypes: ReadonlyArray<ChangeType>;
  defaultChangeTypeId: ChangeTypeId;
  models?: ReadonlyArray<Model>;
  cardPerDraft?: boolean;
  // Defaults to "published"; the Rejected tab passes "rejected".
  status?: Exclude<CardStatus, "draft">;
}): ApprovalCard[] {
  const { entries, status = "published", ...rest } = args;
  return buildDraftCards({ ...rest, drafts: entries, status });
}

function buildCardRow(
  record: RecordDiff,
  change_set_id: number,
  entryNotes?: Readonly<Record<string, string>> | null,
): CardRow {
  const m = new Map<string, FieldDiff>();
  for (const f of record.fields) m.set(f.field_id, f);
  // Custom-field diffs share the declared diff shape; one map serves both.
  for (const f of record.custom_fields ?? []) m.set(f.field_id, f as FieldDiff);
  const ruleNotes = new Map<string, string>();
  for (const fieldId of m.keys()) {
    const note = entryNotes?.[`${record.model_id}:${record.record_id}:${fieldId}`];
    if (typeof note === "string" && note.trim() !== "") ruleNotes.set(fieldId, note.trim());
  }
  return {
    model_id: record.model_id,
    record_id: record.record_id,
    version_id: record.version_id,
    effective_start: record.effective_start,
    effective_end: record.effective_end,
    operation: record.after_tombstones_record
      ? "delete"
      : record.before_tombstones_record || record.after_untombstones_record
        ? "restore"
        : undefined,
    change_set_id,
    diffByField: m,
    ...(ruleNotes.size > 0 ? { ruleNotes } : {}),
  };
}

// A per-draft card's title: the labels of the models it changes.
function modelsTitle(
  records: ReadonlyArray<RecordDiff>,
  models: ReadonlyArray<Model> | undefined,
): string {
  const labels = [...new Set(records.map((r) => r.model_id))].map(
    (id) => models?.find((item) => item.id === id)?.label ?? "Records",
  );
  return [...new Set(labels)].join(", ");
}

const compareRows = (a: CardRow, b: CardRow) =>
  a.model_id.localeCompare(b.model_id) || a.record_id.localeCompare(b.record_id);

// Hyper-naive pluralization: append 's' if not already plural. Good enough
// for the labels apps typically have ("Title change" → "Title changes";
// already-plural labels untouched).
export function pluralizeChangeTypeLabel(label: string): string {
  if (label.endsWith("s")) return label;
  return `${label}s`;
}

// ---------------------------------------------------------------------------
// Value formatting (diff-cell stringification)
// ---------------------------------------------------------------------------

export function formatFieldValue(
  value: FieldValue | null | undefined,
  type: FieldType,
  fieldId: string,
  relationLabel: RelationLabelLookup,
  optionSet?: Field["option_set"],
): string {
  if (value?.type === "relation_list") {
    return value.value
      .map((key) => {
        if (key.type === "lookup_or_create") return key.value.label;
        return relationLabel(fieldId, key) ?? key.value;
      })
      .join(", ");
  }
  if (value?.type === "schema_lifecycle") {
    return value.value === "active" ? "Active" : "Retired";
  }
  return formatField(
    value,
    { id: fieldId, label: fieldId, type, option_set: optionSet },
    {
      relationLabel: (key) =>
        key.type === "lookup_or_create" ? key.value.label : relationLabel(fieldId, key),
    },
  );
}

// ---------------------------------------------------------------------------
// Effective-date formatting — long form (May 15, 2026) to match cards/grid.
// ---------------------------------------------------------------------------

export function formatEffectiveDate(iso: string): string {
  return formatIsoDateLong(iso);
}

// ---------------------------------------------------------------------------
// Avatar initials — generic 2-character initial from a label string. Used
// by `renderPrimaryCell` implementations that surface an avatar block.
// ---------------------------------------------------------------------------

export function avatarInitials(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "??";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
}
