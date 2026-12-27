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
//   Per change set    = named entries and entries with several version rows,
//                       with header-level actions.
//   Unnamed by type   = single-version entries grouped by change_type_id,
//                       with per-row actions.
//
// Declared change type columns come first, followed by additional fields
// supplied in the diff.

// Relative import (not `@engines/format`): the `mise run test:app`
// runner uses Bun without a tsconfig path resolver, so the alias fails to
// load at module-eval time.
import { formatField, formatIsoDateLong } from "../../../engines/format/index";
import type {
  AgentInvolvement,
  ChangeSetDecision,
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

/** A difference between the recorded field edits of two proposal versions. */
export type ReviewRevisionFieldChange = FieldDiff & {
  model_id: ModelId;
  record_id: RecordId;
  effective_start: string;
};

type ReviewRecordDiff = RecordDiff & {
  record_effect?: "create" | "update";
};

export type ReviewReversal = "reverted" | "reversal";

// Activity does not carry a schema revision. A direct proposal read also
// omits the source kind. Neither is needed to render a card.
export type DraftWithDiff = {
  // `entry_notes`: rule notes a working-session Save carried, keyed
  // `model:record:field`.
  draft: Omit<DraftSummary, "schema_revision_id" | "source_kind"> & {
    source_kind?: string;
    status?: "draft" | "discarded" | "mainline";
    replaces_change_set_id?: number;
    revision_changes?: ReadonlyArray<ReviewRevisionFieldChange>;
    entry_notes?: Readonly<Record<string, string>> | null;
  };
  records: ReadonlyArray<ReviewRecordDiff>;
  decision?: ChangeSetDecision;
  agent_involvement?: AgentInvolvement;
  reversal?: ReviewReversal;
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
  recordEffectLabel?: string;
  timeless?: boolean;
  // The change_set id that owns THIS row. For named-bulk cards every row
  // shares the same id (the bulk's id); for unnamed type-group cards each
  // row has its own (one row = one whole change_set).
  change_set_id: number;
  // Published changes grouped into one card have an outcome per row.
  reversal?: ReviewReversal;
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
      decision?: ChangeSetDecision;
      replaced?: boolean;
      agent_involvement?: AgentInvolvement;
      reversal?: ReviewReversal;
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
  // Limits this column's cells to the model on a mixed-model card.
  model_id?: ModelId;
  // Disambiguates headers when several models share this field ID.
  model_label?: string;
  // Pulled from `field.label` in the schema — NEVER snake_case.
  label: string;
  // The field's declared type — drives value formatting on both sides of
  // the diff.
  type: FieldType;
  option_set?: Field["option_set"];
};

// Apps resolve relation keys to display labels. The default card renderer
// supplies the source model for fields whose IDs are reused across models.
// Returning null or undefined falls back to the raw record ID.
export type RelationLabelLookup = (
  fieldId: string,
  key: Extract<RecordKey, { type: "record_id" }>,
  sourceModelId?: ModelId,
) => string | null | undefined;

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

// Whether a draft's notes counts as "named". Empty / whitespace-only notes
// fall back to the unnamed-by-type bucket.
export function isNamedDraft(notes: string | null | undefined): boolean {
  return typeof notes === "string" && notes.trim().length > 0;
}

// Reports whether a version diff contains a visible field or lifecycle change.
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

// Build the column spec list from the change type and the fields in the diff.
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
    for (const field of record.fields) add(field.field_id, record.model_id);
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
  const rowFor = (record: ReviewRecordDiff, draft: DraftWithDiff["draft"]): CardRow =>
    buildCardRow(record, draft.id, draft.entry_notes, modelsById.get(record.model_id));
  const fieldsByModel = new Map(
    Array.from(modelsById, ([id, model]) => [id, new Map(model.fields.map((f) => [f.id, f]))]),
  );
  const columnsFor = (
    changeType: ChangeType | null,
    records: ReadonlyArray<RecordDiff>,
  ): ColumnSpec[] => {
    const firstModelId = records[0]?.model_id;
    const mixedModels = records.some((record) => record.model_id !== firstModelId);
    const columns: ColumnSpec[] = [];
    for (const [id, modelIds] of columnModels(changeType, records)) {
      const sharedFieldId = modelIds.size > 1;
      for (const modelId of modelIds) {
        const column = columnSpec(id, fieldsByModel.get(modelId)?.get(id));
        if (mixedModels || sharedFieldId) column.model_id = modelId;
        if (sharedFieldId) column.model_label = modelsById.get(modelId)?.label ?? modelId;
        columns.push(column);
      }
    }
    return columns;
  };
  const changeTypeById = new Map<string, ChangeType>();
  for (const ct of changeTypes) changeTypeById.set(ct.id, ct);

  const named: ApprovalCard[] = [];
  const unnamedByType = new Map<
    string,
    { draft: DraftWithDiff["draft"]; record: ReviewRecordDiff; reversal?: ReviewReversal }[]
  >();

  for (const entry of drafts) {
    const draftId = entry.draft.id;
    const records = entry.records;
    if (records.length === 0) continue;
    const ctId = entry.draft.change_type_id ?? defaultChangeTypeId;
    const rejectionReason =
      isRejected && isNamedDraft(entry.draft.discard_reason)
        ? (entry.draft.discard_reason ?? "").trim()
        : null;
    const authorNotes = isNamedDraft(entry.draft.notes) ? (entry.draft.notes ?? "").trim() : null;
    const hasNoNote = authorNotes === null && rejectionReason === null;
    const decision = cardStatus === "draft" ? undefined : entry.decision;
    const replaced = isRejected && entry.draft.replaced_by_change_set_id != null;
    const reversal = cardStatus === "published" ? entry.reversal : undefined;
    const proposal = {
      author_id: entry.draft.actor_id ?? null,
      created_at: entry.draft.created_at,
      ...(decision ? { decision } : {}),
      ...(replaced ? { replaced } : {}),
      ...(entry.agent_involvement ? { agent_involvement: entry.agent_involvement } : {}),
    };
    if (
      args.cardPerDraft ||
      (hasNoNote && (records.length > 1 || decision || replaced || entry.agent_involvement))
    ) {
      const ct = changeTypeById.get(ctId) ?? null;
      named.push({
        kind: "named",
        key: `draft:${draftId}`,
        change_set_id: draftId,
        change_type_id: ctId,
        // No pill for a change type the schema does not declare.
        change_type_label: ct ? ct.label : "",
        title: isRejected && authorNotes ? authorNotes : modelsTitle(records, models),
        status: cardStatus,
        columns: columnsFor(ct, records),
        rows: records.map((r) => rowFor(r, entry.draft)).sort(compareRows),
        ...proposal,
        ...(reversal ? { reversal } : {}),
        note: isRejected ? rejectionReason : authorNotes,
      });
    } else if (!hasNoNote) {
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
          .map((r) => rowFor(r, entry.draft))
          .sort((a, b) => a.record_id.localeCompare(b.record_id)),
        ...(decision || replaced || entry.agent_involvement ? proposal : {}),
        ...(reversal ? { reversal } : {}),
        ...(rejectionReason !== null ? { note: rejectionReason } : {}),
      });
    } else {
      const single = { draft: entry.draft, record: records[0]!, ...(reversal ? { reversal } : {}) };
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
    const rows = entries.map(({ draft, record, reversal }) => ({
      ...rowFor(record, draft),
      ...(reversal ? { reversal } : {}),
    }));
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
  record: ReviewRecordDiff,
  change_set_id: number,
  entryNotes?: Readonly<Record<string, string>> | null,
  model?: Model,
): CardRow {
  const modelLabel = model?.label;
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
    ...(model?.temporal === "timeless" ? { timeless: true } : {}),
    effective_start: record.effective_start,
    effective_end: record.effective_end,
    operation: record.after_tombstones_record
      ? "delete"
      : record.before_tombstones_record || record.after_untombstones_record
        ? "restore"
        : undefined,
    change_set_id,
    diffByField: m,
    ...(record.record_effect === "create"
      ? { recordEffectLabel: `Create ${modelLabel || "record"}` }
      : record.record_effect === "update"
        ? { recordEffectLabel: `Update ${modelLabel || "record"}` }
        : {}),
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
