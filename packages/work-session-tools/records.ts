import { createHash } from "node:crypto";
import type {
  DataContext,
  DataDefinition,
  DataField,
  DataModel,
} from "@autograph/generated-app-runtime/data";
import type { FieldValue, RowVersionWrite } from "../contracts/index";
import { ImportRowError, isValidIsoDate } from "./import/mapping";
import {
  batchMatchKey,
  duplicateMatchKey,
  readExactMatches,
  readUniqueMatches,
} from "./import/matches";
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

/** Version visibility is independent of whether the source columns are mapped. */
export class ImportVersionUnavailable extends WorkSessionToolInputError {}

export type RecordImportRow = {
  values: Record<string, unknown>;
  /** Optional per-row effective date (`YYYY-MM-DD`); falls back to batch `asOf`. */
  effectiveStart?: string;
  recordId?: string;
  /** Required when saving an update. Preview fills this from the effective-date version. */
  ifVersion?: string;
};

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
      throw new ImportRowError(
        rowNumber,
        `${String(field.label ?? field.name)} is required for a new record.`,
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
const maxRecordImportBytes = 768 * 1024;

function assertRecordImportByteLimit(payload: RecordImport) {
  if (new TextEncoder().encode(JSON.stringify(payload)).length > maxRecordImportBytes)
    throw new WorkSessionToolInputError("Import exceeds 768 KiB.");
}

/** Prepare ordinary kernel writes; neither this helper nor an MCP proposal grants write authority. */
export function prepareRecordImport(
  definition: DataDefinition,
  input: RecordImport,
  options: { allowMissingMatchKey?: boolean } = {},
) {
  if (
    !input ||
    typeof input !== "object" ||
    typeof input.model !== "string" ||
    !isValidIsoDate(input.asOf) ||
    typeof input.requestId !== "string" ||
    !/^[a-zA-Z0-9-]{16,128}$/.test(input.requestId) ||
    !Array.isArray(input.rows) ||
    !input.rows.length ||
    (input.matchBy !== undefined && (typeof input.matchBy !== "string" || !input.matchBy.trim()))
  )
    throw new WorkSessionToolInputError("Choose a valid date and include at least one row.");
  assertRecordImportByteLimit(input);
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
  const seenMatchDates = new Map<string, string>();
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
      let rowEffectiveStart = input.asOf;
      if (row.effectiveStart !== undefined) {
        if (!isValidIsoDate(row.effectiveStart))
          throw new ImportRowError(index + 1, "enter a valid effectiveStart date (YYYY-MM-DD).");
        rowEffectiveStart = row.effectiveStart;
      }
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
      if (
        row.ifVersion !== undefined &&
        (!resolvedRecordId || typeof row.ifVersion !== "string" || !uuidPattern.test(row.ifVersion))
      )
        throw new WorkSessionToolInputError(
          `Row ${index + 1}: ifVersion requires a recordId and a valid version UUID.`,
        );
      const values: WorkspaceDraft["rows"][number]["values"] = {};
      const clearFields: string[] = [];
      const touched = new Set<string>();
      const normalized: RecordImportRow = {
        values: {},
        ...(row.effectiveStart === undefined ? {} : { effectiveStart: row.effectiveStart }),
        ...(row.ifVersion === undefined ? {} : { ifVersion: row.ifVersion.toLowerCase() }),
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
            throw new ImportRowError(index + 1, `${name}: use true or false.`);
          value = value.toLowerCase() === "true";
        }
        if (
          typeof value === "string" &&
          ["json", "money_rate", "relation_list", "text_list", "known_aliases"].includes(field.type)
        ) {
          try {
            value = JSON.parse(value);
          } catch {
            throw new ImportRowError(index + 1, `${name}: enter valid JSON.`);
          }
        }
        const encoded = encodeCell(labels, field, value);
        if (encoded === null) clearFields.push(field.id);
        else Object.defineProperty(values, field.id, { value: encoded, enumerable: true });
      }
      if (!touched.size && !options.allowMissingMatchKey)
        throw new ImportRowError(index + 1, `enter at least one field.`);
      if (matchField !== undefined) {
        if (Object.hasOwn(values, matchField.id)) {
          const filterVal = matchFilterValue(matchField, values[matchField.id]);
          const canonical = duplicateMatchKey(matchField.type, filterVal);
          if (matchField.type === "number" && canonical === null) {
            throw new ImportRowError(
              index + 1,
              `${String(matchField.label ?? matchField.name)} must be a supported decimal number (or NaN) for matching (e.g., 100 or 1e2).`,
            );
          }
          if (matchField.type === "datetime" && canonical === null) {
            throw new ImportRowError(
              index + 1,
              `${String(matchField.label ?? matchField.name)} must be a valid ISO-8601 datetime with timezone and at most 6 fractional digits (e.g., 2024-01-01T12:00:00Z).`,
            );
          }
          const key =
            canonical !== null ? `${matchField.type}:${canonical}` : JSON.stringify(filterVal);
          const priorDate = seenMatchDates.get(key);
          if (priorDate !== undefined) {
            const hint =
              priorDate !== rowEffectiveStart
                ? " Import multiple dates for the same record in separate chronological batches."
                : "";
            throw new ImportRowError(
              index + 1,
              `duplicate ${String(matchField.label ?? matchField.name)} value in this file.${hint}`,
            );
          }
          seenMatchDates.set(key, rowEffectiveStart);
        } else if (resolvedRecordId === undefined) {
          if (options.allowMissingMatchKey) {
            return {
              rowId: String(index),
              modelId: model.id,
              recordId: "",
              operation: "create" as const,
              effectiveStart: rowEffectiveStart,
              values,
              clearFields,
            };
          }
          throw new ImportRowError(
            index + 1,
            `${String(matchField.label ?? matchField.name)} is empty and required for matching.`,
          );
        }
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
        effectiveStart: rowEffectiveStart,
        values,
        clearFields,
      };
    }),
  };
  const writes = buildWorkspaceWrites(draft).map((write, index) => {
    const { recordId, ifVersion } = normalizedRows[index]!;
    if (recordId === undefined) return write;
    const { new_record_id: _id, ...rest } = write;
    return {
      ...rest,
      record_key: { type: "record_id" as const, value: recordId },
      ...(ifVersion === undefined ? {} : { expected_version_id: ifVersion }),
    };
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
  options: {
    preview?: boolean;
    mode?: "mainline" | "draft";
    schemaRevisionId?: string;
    changeTypeId?: string;
  } = {},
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
  const missingVersion = preparedInput.rows.some((row) => row.recordId && !row.ifVersion);
  if (missingVersion && !options.preview)
    throw new WorkSessionToolInputError(
      "An import update requires ifVersion. Preview the rows again before saving.",
    );
  await context.authorize(`${model.id}.create`);
  if (needsMatchLookup || missingVersion) await context.authorize(`${model.id}.read`);
  if (needsMatchLookup || hasExplicitUpdates) await context.authorize(`${model.id}.update`);
  return context.transaction(async (db) => {
    const active = (await db.call("kernel_read_active_schema_revision", {})) as {
      schema_revision_id: string;
    };
    const schemaRevisionId = options.schemaRevisionId ?? String(active.schema_revision_id);
    let writes = preparedWrites;
    const resolvedRows = preparedInput.rows.map((row) => ({ ...row }));
    const queryForDate = (asOf: string) => ({
      kind: "list",
      schema_version: definition.schemaVersion,
      model_id: model.id,
      as_of: asOf,
    });
    const canBatchMatch =
      matchField !== undefined &&
      (matchField.type === "text" || matchField.type === "number") &&
      !matchField.aliasOf;
    if (needsMatchLookup && matchField !== undefined) {
      const resolved = [...preparedWrites];
      const indicesByDate = new Map<string, number[]>();
      for (let index = 0; index < preparedWrites.length; index++) {
        if (resolvedRows[index]!.recordId !== undefined) continue;
        const rowDate = preparedWrites[index]!.effective_start;
        const bucket = indicesByDate.get(rowDate);
        if (bucket) bucket.push(index);
        else indicesByDate.set(rowDate, [index]);
      }
      for (const [effectiveDate, indices] of indicesByDate) {
        const dateQuery = queryForDate(effectiveDate);
        const batchKeys: string[] = [];
        if (canBatchMatch) {
          for (const index of indices) {
            const key = matchFilterValue(
              matchField,
              preparedWrites[index]!.values?.[matchField.id],
            );
            if (typeof key === "string") batchKeys.push(key);
          }
        }
        const batched = canBatchMatch
          ? await readUniqueMatches(
              db,
              dateQuery,
              matchField.id,
              batchKeys,
              matchField.type as "text" | "number",
            )
          : undefined;
        for (const index of indices) {
          const write = preparedWrites[index]!;
          const filterVal = matchFilterValue(matchField, write.values?.[matchField.id]);
          const canonical = canBatchMatch ? batchMatchKey(matchField.type, filterVal) : null;
          const matches =
            (canonical !== null ? batched?.get(canonical) : undefined) ??
            (await readExactMatches(db, dateQuery, matchField.id, filterVal));
          if (matches.length > 1)
            throw new ImportRowError(
              index + 1,
              `multiple records match ${String(matchField.label ?? matchField.name)}.`,
            );
          const [recordId] = matches;
          if (recordId !== undefined) {
            if (recordId === write.new_record_id) {
              // Exact idempotent retry of a create write: preserve new_record_id so the kernel fingerprint matches.
              resolved[index] = write;
            } else {
              const { new_record_id: _id, ...rest } = write;
              resolvedRows[index] = { ...resolvedRows[index]!, recordId };
              resolved[index] = {
                ...rest,
                record_key: { type: "record_id" as const, value: recordId },
              };
            }
          } else {
            assertRequiredFieldsForCreate(model, write.values ?? {}, index + 1);
            resolved[index] = write;
          }
        }
      }
      writes = resolved;
    }
    // Catch duplicate resolved record IDs across spellings or dates during preview before Save.
    const resolvedIdDates = new Map<string, string>();
    for (let index = 0; index < resolvedRows.length; index++) {
      const id = resolvedRows[index]!.recordId?.toLowerCase();
      if (!id) continue;
      const rowDate = writes[index]!.effective_start;
      const priorDate = resolvedIdDates.get(id);
      if (priorDate !== undefined) {
        const hint =
          priorDate !== rowDate
            ? " Import multiple dates for the same record in separate chronological batches."
            : "";
        throw new ImportRowError(
          index + 1,
          `duplicate ${
            matchField ? `${String(matchField.label ?? matchField.name)} value` : "record"
          } in this file.${hint}`,
        );
      }
      resolvedIdDates.set(id, rowDate);
    }
    // Match first. A narrower $version grant must not hide an update and
    // turn it into a create. Read the key with its version so a rename during
    // preview cannot pair an old key with a new version.
    if (options.preview) {
      const pendingByDate = new Map<string, { id: string; index: number }[]>();
      for (let index = 0; index < resolvedRows.length; index++) {
        const row = resolvedRows[index]!;
        if (!row.recordId || row.ifVersion) continue;
        const rowDate = writes[index]!.effective_start;
        const bucket = pendingByDate.get(rowDate);
        const item = { id: row.recordId, index };
        if (bucket) bucket.push(item);
        else pendingByDate.set(rowDate, [item]);
      }
      for (const [effectiveDate, pending] of pendingByDate) {
        const dateQuery = queryForDate(effectiveDate);
        const readVersionPage = async (batch: typeof pending, field?: DataField) => {
          const batchedField =
            field !== undefined &&
            (field.type === "text" || field.type === "number") &&
            !field.aliasOf;
          const where: { field: string; op: string; value: unknown }[] = [
            { field: "$id", op: "in", value: batch.map(({ id }) => id) },
          ];
          const versions = (await db.call("kernel_data_query", {
            ...dateQuery,
            where,
            select: ["$id", "$version", ...(batchedField ? [field.id] : [])],
            limit: batch.length,
          })) as { record_id: string; version_id?: string; values?: Record<string, FieldValue> }[];
          const byId = new Map(versions.map((row) => [row.record_id, row]));
          for (const { id, index } of batch) {
            const row = byId.get(id);
            if (!row?.version_id || !uuidPattern.test(row.version_id))
              throw new ImportVersionUnavailable(
                `Row ${index + 1}: cannot read the record version on this date. Check access and preview again.`,
              );
            if (batchedField) {
              const expectedVal = matchFilterValue(field, writes[index]!.values?.[field.id]);
              const expectedKey = batchMatchKey(field.type, expectedVal);
              const actualCell = row.values?.[field.id];
              const actualKey =
                actualCell?.type === field.type && typeof actualCell.value === "string"
                  ? batchMatchKey(field.type, actualCell.value)
                  : null;
              if (actualKey === null && actualCell?.type === "number") {
                await readVersionPageExact([{ id, index }], field);
                continue;
              }
              if (actualKey === null || expectedKey === null || actualKey !== expectedKey)
                throw new ImportVersionUnavailable(
                  `Row ${index + 1}: the match key changed. Preview the rows again.`,
                );
            }
            resolvedRows[index]!.ifVersion = row.version_id;
            writes[index]!.expected_version_id = row.version_id;
          }
        };
        const readVersionPageExact = async (item: typeof pending, field: DataField) => {
          const { id, index } = item[0]!;
          const versions = (await db.call("kernel_data_query", {
            ...dateQuery,
            where: [
              { field: "$id", op: "in", value: [id] },
              {
                field: field.id,
                op: "eq",
                value: matchFilterValue(field, writes[index]!.values?.[field.id]),
              },
            ],
            select: ["$id", "$version"],
            limit: 1,
          })) as { record_id: string; version_id?: string }[];
          const row = versions.find((entry) => entry.record_id === id);
          if (!row?.version_id || !uuidPattern.test(row.version_id))
            throw new ImportVersionUnavailable(
              `Row ${index + 1}: cannot read the record version on this date. Check access and preview again.`,
            );
          resolvedRows[index]!.ifVersion = row.version_id;
          writes[index]!.expected_version_id = row.version_id;
        };
        // The kernel accepts at most 100 IDs per read. Only reads are paged.
        const readVersions = async (rows: typeof pending, field?: DataField) => {
          const pageSize = 100;
          for (let start = 0; start < rows.length; start += pageSize)
            await readVersionPage(rows.slice(start, start + pageSize), field);
        };
        await readVersions(pending.filter(({ index }) => preparedInput.rows[index]!.recordId));
        const matched = pending.filter(({ index }) => !preparedInput.rows[index]!.recordId);
        if (canBatchMatch && matchField !== undefined) {
          const batchable: typeof pending = [];
          const exactFallback: typeof pending = [];
          for (const item of matched) {
            const val = matchFilterValue(matchField, writes[item.index]!.values?.[matchField.id]);
            if (batchMatchKey(matchField.type, val) !== null) batchable.push(item);
            else exactFallback.push(item);
          }
          await readVersions(batchable, matchField);
          for (const row of exactFallback) await readVersionPageExact([row], matchField);
        } else if (matchField !== undefined) {
          for (const row of matched) await readVersionPageExact([row], matchField);
        }
      }
    }
    const { matchBy: _resolvedMatchBy, ...frozenInput } = preparedInput;
    const enrichedInput: RecordImport = { ...frozenInput, rows: resolvedRows };
    if (options.preview) assertRecordImportByteLimit(enrichedInput);
    const request = {
      schema_revision_id: schemaRevisionId,
      actor_id: db.actorId,
      source_kind: db.sourceKind,
      ...(db.sourceKind === "agent" && db.sourceRef !== undefined
        ? { source_ref: db.sourceRef }
        : {}),
      mode: options.mode ?? "mainline",
      ...(options.changeTypeId === undefined ? {} : { change_type_id: options.changeTypeId }),
      idempotency_key: input.requestId,
      writes,
    };
    const result = (await db.call(
      options.preview ? "kernel_validate_change_set_dry_run" : "kernel_apply_change_set",
      request,
    )) as { id: number };
    return {
      changeSetId: result.id,
      schemaRevisionId,
      count: writes.length,
      input: enrichedInput,
    };
  });
}
