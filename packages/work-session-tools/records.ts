import { createHash } from "node:crypto";
import type {
  DataContext,
  DataDefinition,
  DataField,
  DataModel,
  DataSession,
} from "@autograph/generated-app-runtime/data";
import type { FieldValue, RowVersionWrite } from "../contracts/index";
import { KernelFailure } from "../kernel-client/postgres";
import { maxImportRows } from "./import/csv";
import { createLabelIndex, encodeCell, WorkSessionToolInputError } from "./labels";

type WorkspaceRow = {
  rowId: string;
  modelId: string;
  recordId: string;
  operation: "create" | "update";
  effectiveStart: string;
  values: Record<string, FieldValue>;
  clearFields: string[];
};
type WorkspaceDraft = { revision: number; rows: WorkspaceRow[] };

function buildWorkspaceWrites(draft: WorkspaceDraft): RowVersionWrite[] {
  return draft.rows.map((row) => ({
    model_id: row.modelId,
    ...(row.operation === "create"
      ? { new_record_id: row.recordId }
      : { record_key: { type: "record_id" as const, value: row.recordId } }),
    effective_start: row.effectiveStart,
    values: structuredClone(row.values),
    clear_fields: [...row.clearFields],
  }));
}

export type RecordImportRow = { values: Record<string, unknown>; recordId?: string };

export type RecordImport = {
  model: string;
  asOf: string;
  requestId: string;
  rows: RecordImportRow[];
  /** Optional `is_unique: true` field on `model` used to match existing records for upsert. */
  matchBy?: string;
};

function assertRequiredFieldsForCreate(
  model: DataModel,
  values: Record<string, unknown>,
  rowNumber: number,
) {
  for (const field of model.fields) {
    if (
      field.required &&
      !field.readOnly &&
      !field.aliasOf &&
      field.lifecycle !== "retired" &&
      !Object.hasOwn(values, field.id)
    )
      throw new WorkSessionToolInputError(
        `Row ${rowNumber}: ${String(field.label ?? field.name)} is required for a new record.`,
      );
  }
}

function matchFilterValue(field: DataField, encoded: unknown): string | boolean {
  if (
    encoded === null ||
    typeof encoded !== "object" ||
    !("type" in encoded) ||
    !("value" in encoded)
  )
    throw new WorkSessionToolInputError(`Field ${field.id} cannot be used for import matching.`);
  const value = (encoded as { type: string; value: unknown }).value;
  if (field.type === "relation") {
    if (
      value !== null &&
      typeof value === "object" &&
      (value as { type?: unknown }).type === "record_id" &&
      typeof (value as { value?: unknown }).value === "string"
    )
      return (value as { value: string }).value;
    throw new WorkSessionToolInputError(`Relation match field ${field.id} requires a record_id.`);
  }
  if (typeof value === "string" || typeof value === "boolean") return value;
  throw new WorkSessionToolInputError(
    `Field ${field.id} (${field.type}) cannot be used for import matching.`,
  );
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Leave room for a sentinel match below the kernel's 100-row query limit.
const matchBatchSize = 50;

async function readTextMatches(
  db: DataSession,
  query: Record<string, unknown>,
  field: DataField,
  writes: readonly RowVersionWrite[],
): Promise<Map<string, string[]>> {
  const matches = new Map<string, string[]>();
  if (field.type !== "text" || field.aliasOf) return matches;

  const keys: string[] = [];
  for (const write of writes) {
    if (write.record_key) continue;
    const key = matchFilterValue(field, write.values?.[field.id]);
    // Keep unusually large values, non-string input and invalid JSONB text on the row path.
    if (
      typeof key !== "string" ||
      key.length > 2048 ||
      key.includes("\0") ||
      /[\uD800-\uDFFF]/u.test(key)
    )
      return matches;
    keys.push(key);
  }
  for (let start = 0; start < keys.length; start += matchBatchSize) {
    const batch = keys.slice(start, start + matchBatchSize);
    if (batch.length < 2) break;
    const limit = batch.length + 1;
    let rows: { record_id: string; values?: Record<string, FieldValue> }[];
    try {
      rows = (await db.call("kernel_data_query", {
        ...query,
        where: [{ field: field.id, op: "in", value: batch }],
        select: ["$id", field.id],
        limit,
      })) as typeof rows;
    } catch (error) {
      // An older installed kernel only recognizes IN for record IDs.
      if (
        error instanceof KernelFailure &&
        error.envelope.code === "contract_validation_failed" &&
        error.envelope.details?.some(
          ({ message }) => message === "unsupported query operator or value",
        )
      )
        return matches;
      throw error;
    }
    if (rows.length >= limit) continue;

    // The kernel compares JSONB-extracted text using PostgreSQL's deterministic
    // default collation. Its exact matches can be grouped by the returned string.
    const group = new Map(batch.map((key) => [key, [] as string[]]));
    for (const row of rows) {
      const cell = row.values?.[field.id];
      const ids = cell?.type === "text" ? group.get(cell.value) : undefined;
      if (!ids || !uuidPattern.test(row.record_id)) {
        group.clear();
        break;
      }
      ids.push(row.record_id);
    }
    for (const [key, ids] of group) matches.set(key, ids);
  }
  return matches;
}

/** Prepare ordinary kernel writes; neither this helper nor an MCP proposal grants write authority. */
export function prepareRecordImport(definition: DataDefinition, input: RecordImport) {
  if (
    !input ||
    typeof input !== "object" ||
    typeof input.model !== "string" ||
    typeof input.asOf !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(input.asOf) ||
    !Number.isFinite(Date.parse(input.asOf)) ||
    new Date(input.asOf).toISOString().slice(0, 10) !== input.asOf ||
    typeof input.requestId !== "string" ||
    !/^[a-zA-Z0-9-]{16,128}$/.test(input.requestId) ||
    !Array.isArray(input.rows) ||
    !input.rows.length ||
    input.rows.length > maxImportRows ||
    (input.matchBy !== undefined && (typeof input.matchBy !== "string" || !input.matchBy.trim()))
  )
    throw new WorkSessionToolInputError(
      "Invalid record import; choose a valid date and 1–100 rows.",
    );
  if (new TextEncoder().encode(JSON.stringify(input)).length > 768 * 1024)
    throw new WorkSessionToolInputError("Import exceeds 768 KiB.");
  const labels = createLabelIndex(definition);
  const model = labels.model(input.model);
  let matchField: DataField | undefined;
  if (input.matchBy !== undefined) {
    matchField = labels.field(model, input.matchBy);
    if (
      matchField.is_unique !== true ||
      matchField.readOnly ||
      matchField.lifecycle === "retired" ||
      matchField.storage === "custom"
    )
      throw new WorkSessionToolInputError(
        `Field ${String(matchField.label ?? matchField.name)} is not an editable is_unique field and cannot be used for import matching.`,
      );
  }
  const seenMatchValues = new Set<string>();
  const seenRecordIds = new Set<string>();
  const normalizedRows: RecordImportRow[] = [];
  const draft: WorkspaceDraft = {
    revision: 0,
    rows: input.rows.map((row, index) => {
      if (!row || !row.values || typeof row.values !== "object" || Array.isArray(row.values))
        throw new WorkSessionToolInputError(`Row ${index + 1}: expected field values.`);
      if ("externalKey" in row || "external_key" in row)
        throw new WorkSessionToolInputError(
          `Row ${index + 1}: externalKey has been retired; use matchBy with an is_unique field instead.`,
        );
      let resolvedRecordId: string | undefined;
      if (row.recordId !== undefined) {
        if (typeof row.recordId !== "string" || !uuidPattern.test(row.recordId))
          throw new WorkSessionToolInputError(`Row ${index + 1}: invalid recordId.`);
        const lower = row.recordId.toLowerCase();
        if (seenRecordIds.has(lower))
          throw new WorkSessionToolInputError(
            `Row ${index + 1}: duplicate recordId in this import.`,
          );
        seenRecordIds.add(lower);
        resolvedRecordId = lower;
      }
      const values: WorkspaceDraft["rows"][number]["values"] = {};
      const clearFields: string[] = [];
      const touched = new Set<string>();
      const normalized: RecordImportRow = {
        values: {},
        ...(resolvedRecordId === undefined ? {} : { recordId: resolvedRecordId }),
      };
      normalizedRows.push(normalized);
      for (const [name, original] of Object.entries(row.values)) {
        const field = labels.field(model, name);
        if (field.readOnly || field.lifecycle === "retired" || field.storage === "custom")
          throw new WorkSessionToolInputError(`Field ${name} is not available for record entry.`);
        if (touched.has(field.id))
          throw new WorkSessionToolInputError(`Field ${name} is mapped more than once.`);
        touched.add(field.id);
        Object.defineProperty(normalized.values, field.id, { value: original, enumerable: true });
        let value = original;
        if (typeof value === "string" && field.type === "bool") {
          if (!/^(true|false)$/i.test(value))
            throw new WorkSessionToolInputError(`${name}: use true or false.`);
          value = value.toLowerCase() === "true";
        }
        if (
          typeof value === "string" &&
          ["json", "money_rate", "relation_list", "text_list", "known_aliases"].includes(field.type)
        ) {
          try {
            value = JSON.parse(value);
          } catch {
            throw new WorkSessionToolInputError(`${name}: enter valid JSON.`);
          }
        }
        const encoded = encodeCell(labels, field, value);
        if (encoded === null) clearFields.push(field.id);
        else Object.defineProperty(values, field.id, { value: encoded, enumerable: true });
      }
      if (!touched.size)
        throw new WorkSessionToolInputError(`Row ${index + 1}: enter at least one field.`);
      if (matchField !== undefined && resolvedRecordId === undefined) {
        if (!Object.hasOwn(values, matchField.id))
          throw new WorkSessionToolInputError(
            `Row ${index + 1}: ${String(matchField.label ?? matchField.name)} is empty and required for matching.`,
          );
        const filterVal = matchFilterValue(matchField, values[matchField.id]);
        const key = JSON.stringify(filterVal);
        if (seenMatchValues.has(key))
          throw new WorkSessionToolInputError(
            `Row ${index + 1}: duplicate ${String(matchField.label ?? matchField.name)} value in this file.`,
          );
        seenMatchValues.add(key);
      } else if (resolvedRecordId === undefined) {
        assertRequiredFieldsForCreate(model, values, index + 1);
      }
      const bytes = createHash("sha256")
        .update(JSON.stringify([input.requestId, model.id, index]))
        .digest();
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      const hex = bytes.subarray(0, 16).toString("hex");
      return {
        rowId: String(index),
        modelId: model.id,
        recordId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
        operation: "create",
        effectiveStart: input.asOf,
        values,
        clearFields,
      };
    }),
  };
  const writes = buildWorkspaceWrites(draft).map((write, index) => {
    const recordId = normalizedRows[index]!.recordId;
    if (recordId === undefined) return write;
    const { new_record_id: _id, ...rest } = write;
    return { ...rest, record_key: { type: "record_id" as const, value: recordId } };
  });
  return {
    model,
    matchField,
    writes,
    input: {
      ...input,
      model: model.id,
      ...(matchField === undefined ? {} : { matchBy: matchField.id }),
      rows: normalizedRows,
    },
  };
}

/** Member write composition. The host supplies authority; the kernel enforces the actor boundary. */
export async function applyRecordImport(
  definition: DataDefinition,
  context: DataContext,
  input: RecordImport,
  options: { preview?: boolean; mode?: "mainline" | "draft"; schemaRevisionId?: string } = {},
) {
  const {
    model,
    matchField,
    writes: preparedWrites,
    input: preparedInput,
  } = prepareRecordImport(definition, input);
  const needsMatchLookup =
    matchField !== undefined && preparedInput.rows.some((row) => row.recordId === undefined);
  if (needsMatchLookup && !options.preview) {
    throw new WorkSessionToolInputError(
      "Resolve matchBy via preview before applying so retries preserve resolved record IDs.",
    );
  }
  const hasExplicitUpdates = preparedInput.rows.some((row) => row.recordId !== undefined);
  await context.authorize(`${model.id}.create`);
  if (needsMatchLookup) await context.authorize(`${model.id}.read`);
  if (needsMatchLookup || hasExplicitUpdates) await context.authorize(`${model.id}.update`);
  return context.transaction(async (db) => {
    const active = (await db.call("kernel_read_active_schema_revision", {})) as {
      schema_revision_id: string;
    };
    const schemaRevisionId = options.schemaRevisionId ?? String(active.schema_revision_id);
    let writes = preparedWrites;
    const resolvedRows = preparedInput.rows.map((row) => ({ ...row }));
    if (needsMatchLookup && matchField !== undefined) {
      const query = {
        kind: "list",
        schema_version: definition.schemaVersion,
        model_id: model.id,
        as_of: input.asOf,
      };
      const textMatches = await readTextMatches(db, query, matchField, preparedWrites);
      const resolved = [];
      for (let index = 0; index < preparedWrites.length; index++) {
        const write = preparedWrites[index]!;
        if (resolvedRows[index]!.recordId !== undefined) {
          resolved.push(write);
          continue;
        }
        const filterVal = matchFilterValue(matchField, write.values?.[matchField.id]);
        const matches =
          (typeof filterVal === "string" ? textMatches.get(filterVal) : undefined) ??
          (
            (await db.call("kernel_data_query", {
              ...query,
              where: [{ field: matchField.id, op: "eq", value: filterVal }],
              select: ["$id"],
              limit: 2,
            })) as { record_id: string }[]
          ).map(({ record_id }) => record_id);
        if (matches.length > 1)
          throw new WorkSessionToolInputError(
            `Row ${index + 1}: multiple records match ${String(matchField.label ?? matchField.name)}.`,
          );
        const [recordId] = matches;
        if (recordId !== undefined) {
          if (recordId === write.new_record_id) {
            // Exact idempotent retry of a create write: preserve new_record_id so the kernel fingerprint matches.
            resolved.push(write);
          } else {
            const { new_record_id: _id, ...rest } = write;
            resolvedRows[index] = { ...resolvedRows[index]!, recordId };
            resolved.push({
              ...rest,
              record_key: { type: "record_id" as const, value: recordId },
            });
          }
        } else {
          assertRequiredFieldsForCreate(model, write.values ?? {}, index + 1);
          resolved.push(write);
        }
      }
      writes = resolved;
    }
    const request = {
      schema_revision_id: schemaRevisionId,
      actor_id: db.actorId,
      source_kind: db.sourceKind,
      mode: options.mode ?? "mainline",
      idempotency_key: input.requestId,
      writes,
    };
    const result = (await db.call(
      options.preview ? "kernel_validate_change_set_dry_run" : "kernel_apply_change_set",
      request,
    )) as { id: number };
    const { matchBy: _resolvedMatchBy, ...frozenInput } = preparedInput;
    return {
      changeSetId: result.id,
      schemaRevisionId,
      count: writes.length,
      input: { ...frozenInput, rows: resolvedRows },
    };
  });
}
