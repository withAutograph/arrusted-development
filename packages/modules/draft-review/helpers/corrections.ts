// Corrections to a pending proposal: which cells can be edited, and the request
// a reviewer's edits and conflict choices make. Pure, no React and no fetch.
import type { Field, FieldDiff, FieldType, ModelId, RecordId } from "@contracts";

import type { ApprovalCard, CardRow, ColumnSpec } from "./cards";

export type ProposalCard = Extract<ApprovalCard, { kind: "named" }>;

/** A native app input. Numbers are decimal strings, enums are option ids. Null clears. */
export type CorrectionValue = string | boolean | null;

export type CorrectionEdit = {
  modelId: ModelId;
  recordId: RecordId;
  effectiveStart: string;
  field: Field;
  value: CorrectionValue;
};

/** A record that changed after the proposal was submitted. */
export type RecordConflict = { modelId: ModelId; recordId: RecordId; observedOrder: number };
export type ConflictChoice = "keep" | "drop";

export type CorrectionSession = {
  /** The proposal as it was when editing began. */
  card: ProposalCard;
  edits: ReadonlyMap<string, CorrectionEdit>;
  conflicts: ReadonlyArray<RecordConflict & { choice?: ConflictChoice }>;
  submitting: boolean;
  refreshRequired?: boolean;
  error: string | null;
  /** While a reply is missing, only an identical retry is allowed. */
  retryKey?: string;
};

export type FieldLookup = (modelId: ModelId, fieldId: string) => Field | null;

const EDITABLE_TYPES: ReadonlySet<FieldType> = new Set(["text", "number", "bool", "date", "enum"]);

export const columnKey = (column: ColumnSpec) => JSON.stringify([column.model_id, column.field_id]);

/** A record's identity across its dated rows. */
export const recordKey = (modelId: ModelId, recordId: RecordId) =>
  JSON.stringify([modelId, recordId]);

/** One field of one dated row. The same record can appear at several dates. */
export const cellKey = (
  row: Pick<CardRow, "model_id" | "record_id" | "effective_start">,
  fieldId: string,
) => JSON.stringify([row.model_id, row.record_id, row.effective_start, fieldId]);

/**
 * The proposal's editable cells: a proposed value of a standard type. Deleted
 * and restored rows, unchanged cells and every other type stay as submitted.
 */
export function correctableCells(
  card: ProposalCard,
  fieldFor: FieldLookup,
): ReadonlyMap<string, Field> {
  const cells = new Map<string, Field>();
  for (const row of card.rows) {
    if (row.operation !== undefined) continue;
    for (const [fieldId, diff] of row.diffByField) {
      const field = fieldFor(row.model_id, fieldId);
      if (!field || !EDITABLE_TYPES.has(field.type)) continue;
      if (diff.after != null && diff.after.type !== field.type) continue;
      cells.set(cellKey(row, fieldId), field);
    }
  }
  return cells;
}

/** The proposed value of an editable cell, as its control takes it. */
export function proposedValue(diff: FieldDiff | undefined): CorrectionValue {
  const value = diff?.after?.value;
  return typeof value === "string" || typeof value === "boolean" ? value : null;
}

/** Why a corrected value cannot be sent, or null when it can. */
export function correctionProblem({ field, value }: CorrectionEdit): string | null {
  if (field.required && (value === null || value === "")) return "Enter a value.";
  // Native date inputs report an incomplete date as "". Only Clear sends null.
  if (field.type === "date" && value === "") return "Enter a date or choose Clear.";
  if (field.type === "number" && value !== null && !/^-?\d+(\.\d+)?$/u.test(String(value)))
    return "Enter a number, such as 1250.50.";
  return null;
}

/**
 * The card to edit: the rows and cells editing began with, compared against the
 * latest read. A cell that left the diff now matches the published value.
 */
export function correctionCard(started: ProposalCard, live: ProposalCard): ProposalCard {
  const rowKey = (row: CardRow) => cellKey(row, row.operation ?? "");
  const liveRows = new Map(live.rows.map((row) => [rowKey(row), row]));
  const columns = new Set(started.columns.map(columnKey));
  return {
    ...live,
    columns: [
      ...started.columns,
      ...live.columns.filter((column) => !columns.has(columnKey(column))),
    ],
    rows: started.rows.map((row) => {
      const current = liveRows.get(rowKey(row));
      if (!current) return row;
      const diffByField = new Map(current.diffByField);
      for (const [fieldId, diff] of row.diffByField) {
        if (!diffByField.has(fieldId))
          diffByField.set(fieldId, { ...diff, before: diff.after, before_enum: diff.after_enum });
      }
      return { ...current, diffByField };
    }),
  };
}

/**
 * Adds the conflicts a submission returned. A record that changed again loses
 * its earlier choice. A record the host accepted keeps it.
 */
export function mergeConflicts(
  previous: CorrectionSession["conflicts"],
  found: ReadonlyArray<RecordConflict>,
): CorrectionSession["conflicts"] {
  const next = new Map(
    previous.map((conflict) => [recordKey(conflict.modelId, conflict.recordId), conflict]),
  );
  for (const { modelId, recordId, observedOrder } of found)
    next.set(recordKey(modelId, recordId), { modelId, recordId, observedOrder });
  return [...next.values()];
}

export function droppedRecords(session: CorrectionSession): ReadonlySet<string> {
  return new Set(
    session.conflicts
      .filter((conflict) => conflict.choice === "drop")
      .map((conflict) => recordKey(conflict.modelId, conflict.recordId)),
  );
}

type Correction = {
  modelId: ModelId;
  recordId: RecordId;
  effectiveStart: string;
  values: Record<string, CorrectionValue>;
};
export type CorrectionChanges = {
  corrections: Correction[];
  resolutions?: (RecordConflict & { choice: ConflictChoice })[];
};

/** What the session would send, or why it cannot be sent yet. */
export function correctionChanges(
  session: CorrectionSession,
): { blocked: string } | { blocked: null; changes: CorrectionChanges } {
  const dropped = droppedRecords(session);
  const resolutions: NonNullable<CorrectionChanges["resolutions"]> = [];
  for (const { choice, ...conflict } of session.conflicts) {
    if (!choice) return { blocked: "Choose whether to keep or drop each changed record." };
    resolutions.push({ ...conflict, choice });
  }
  const isDropped = (modelId: ModelId, recordId: RecordId) =>
    dropped.has(recordKey(modelId, recordId));
  if (session.card.rows.every((row) => isDropped(row.model_id, row.record_id)))
    return { blocked: "Keep at least one record, or cancel and reject the proposal." };

  // A dropped record leaves the replacement, so its corrections go with it.
  const byRow = new Map<string, Correction>();
  for (const edit of session.edits.values()) {
    const { modelId, recordId, effectiveStart, field, value } = edit;
    if (isDropped(modelId, recordId)) continue;
    if (correctionProblem(edit)) return { blocked: "Fix the marked values." };
    const key = JSON.stringify([modelId, recordId, effectiveStart]);
    const row = byRow.get(key) ?? { modelId, recordId, effectiveStart, values: {} };
    row.values[field.id] = value;
    byRow.set(key, row);
  }
  const corrections = [...byRow.values()];
  if (corrections.length === 0 && resolutions.length === 0)
    return { blocked: "Change at least one value." };
  return {
    blocked: null,
    changes: { corrections, ...(resolutions.length > 0 ? { resolutions } : {}) },
  };
}
