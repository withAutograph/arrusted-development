import { KernelFailure, type KernelFailureEnvelope } from "../kernel-client/postgres";
import { compareDecimal, parseDecimal } from "../engines/decimal";
import { datetimeMicroseconds } from "../engines/derived-expression";
import { isPdfValue } from "../generated-app-runtime/pdf";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import type {
  DataContext,
  DataDefinition,
  DataField,
  DataModel,
} from "@autograph/generated-app-runtime/data";
import type { FieldValue, RecordKey, RowVersionWrite } from "../contracts/index";
import { ImportRowError, isValidIsoDate } from "./import/mapping";
import { batchMatchKey, readExactMatches, readUniqueMatches } from "./import/matches";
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
  /** An explicit effective date (YYYY-MM-DD). An omitted date uses the import's asOf. */
  effectiveStart?: string;
  recordId?: string;
  /** Reviewed version at the effective date, or the first published version for a backfill. */
  ifVersion?: string;
  /** Preview pinned the first published version because this row predates it. */
  beforeFirst?: boolean;
  /** Preview groups new history rows under one request-scoped identity. */
  newRecordGroup?: string;
};

export type RecordImport = {
  model: string;
  asOf: string;
  requestId: string;
  rows: RecordImportRow[];
  /** Explicit changelog. Multiple dates must identify the same subject unambiguously. */
  history?: boolean;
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

const duplicateRecordHint = "Import multiple changes to one record in separate batches.";

/** Check identity even when a held row has no usable values yet. */
export function registerImportId(
  seen: Set<string>,
  id: string,
  index: number,
  historyDate?: string,
) {
  if (typeof id !== "string" || !uuidPattern.test(id))
    throw new WorkSessionToolInputError(`Row ${index + 1}: invalid recordId.`);
  const lower = id.toLowerCase();
  const identity = historyDate ? lower + "/" + historyDate : lower;
  if (seen.has(identity)) {
    if (historyDate)
      throw new ImportRowError(index + 1, "duplicate date for this record in the changelog.");
    throw new WorkSessionToolInputError(
      `Row ${index + 1}: duplicate recordId in this import. ${duplicateRecordHint}`,
    );
  }
  seen.add(identity);
  return lower;
}

/** Prepare ordinary kernel writes; neither this helper nor an MCP proposal grants write authority. */
export function prepareRecordImport(definition: DataDefinition, input: RecordImport) {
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
  if (input.history !== undefined && typeof input.history !== "boolean")
    throw new WorkSessionToolInputError("Invalid history option.");
  if (
    input.history &&
    (model.temporal === "timeless" || (matchField && matchField.type !== "text"))
  )
    throw new WorkSessionToolInputError(
      "Use Arrusted record IDs or a unique text key on a dated model for history.",
    );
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
      if (row.effectiveStart !== undefined && !isValidIsoDate(row.effectiveStart))
        throw new ImportRowError(index + 1, "enter an effective date in YYYY-MM-DD format.");
      const effectiveStart = row.effectiveStart ?? input.asOf;
      if (
        row.newRecordGroup !== undefined &&
        (!input.history ||
          matchField ||
          row.recordId ||
          typeof row.newRecordGroup !== "string" ||
          !row.newRecordGroup)
      )
        throw new ImportRowError(index + 1, "invalid new history group.");
      if (
        input.history &&
        ((!row.recordId && !row.newRecordGroup && !matchField) || !row.effectiveStart)
      )
        throw new ImportRowError(index + 1, "history needs a stable key and a date on every row.");
      if (row.beforeFirst !== undefined && (row.beforeFirst !== true || !row.ifVersion))
        throw new ImportRowError(index + 1, "preview the earlier version again.");
      const resolvedRecordId =
        row.recordId === undefined
          ? undefined
          : registerImportId(
              seenRecordIds,
              row.recordId,
              index,
              input.history ? effectiveStart : undefined,
            );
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
        ...(row.effectiveStart === undefined ? {} : { effectiveStart }),
        ...(row.newRecordGroup ? { newRecordGroup: row.newRecordGroup } : {}),
        ...(row.beforeFirst ? { beforeFirst: true } : {}),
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
          ["json", "pdf", "money_rate", "relation_list", "text_list", "known_aliases"].includes(
            field.type,
          )
        ) {
          try {
            value = JSON.parse(value);
          } catch {
            throw new ImportRowError(index + 1, `${name}: enter valid JSON.`);
          }
        }
        if (field.type === "pdf" && original !== null && !isPdfValue(value))
          throw new ImportRowError(index + 1, `${name}: enter a valid PDF reference.`);
        if (value === null && original !== null)
          throw new ImportRowError(
            index + 1,
            `${name}: a JSON null cannot clear a field. Omit the cell to leave it unchanged.`,
          );
        const encoded = encodeCell(labels, field, value);
        if (encoded === null) clearFields.push(field.id);
        else Object.defineProperty(values, field.id, { value: encoded, enumerable: true });
      }
      if (!touched.size) throw new ImportRowError(index + 1, `enter at least one field.`);
      if (matchField !== undefined) {
        if (resolvedRecordId === undefined && !Object.hasOwn(values, matchField.id))
          throw new ImportRowError(
            index + 1,
            `${String(matchField.label ?? matchField.name)} is empty and required for matching.`,
          );
        if (Object.hasOwn(values, matchField.id)) {
          const filterVal = matchFilterValue(matchField, values[matchField.id]);
          const key = batchMatchKey(matchField.type, filterVal) ?? JSON.stringify(filterVal);
          const identity = input.history ? JSON.stringify([key, effectiveStart]) : key;

          if (seenMatchValues.has(identity) && input.history)
            throw new ImportRowError(index + 1, "duplicate date for this key in the changelog.");
          if (seenMatchValues.has(identity))
            throw new ImportRowError(
              index + 1,
              `duplicate ${String(matchField.label ?? matchField.name)} value in this file. ${duplicateRecordHint}`,
            );
          seenMatchValues.add(identity);
        }
      } else if (resolvedRecordId === undefined && !input.history) {
        assertRequiredFieldsForCreate(model, values, index + 1);
      }
      const bytes = createHash("sha256")
        .update(
          JSON.stringify([
            input.requestId,
            model.id,
            normalized.newRecordGroup ??
              (input.history && matchField && !resolvedRecordId
                ? String(matchFilterValue(matchField, values[matchField.id]))
                : index),
          ]),
        )
        .digest();
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      const hex = bytes.subarray(0, 16).toString("hex");
      return {
        rowId: String(index),
        modelId: model.id,
        recordId: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
        operation: "create",
        effectiveStart,
        values,
        clearFields,
      };
    }),
  };
  const writes = buildWorkspaceWrites(draft).map((write, index) => {
    const { recordId, ifVersion, beforeFirst } = normalizedRows[index]!;
    if (recordId === undefined) return write;
    const { new_record_id: _id, ...rest } = write;
    return {
      ...rest,
      record_key: { type: "record_id" as const, value: recordId },
      ...(beforeFirst ? { before_first: true } : {}),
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

type ImportBaseline = {
  record_id: string;
  version_id?: string;
  effective_end?: string | null;
  values?: Record<string, FieldValue>;
  many_relations?: Record<string, string[]>;
};

export type ComparedImportRow = RecordImportRow & {
  /** Empty only when every supplied value matched its readable baseline. */
  changedFields?: string[];
  previousValues?: Record<string, unknown>;
  /** Inclusive date as of preview. A subsequent publication can shorten the period. */
  effectiveEnd?: string;
  /** Later change to a subject first created in this same changelog. */
  continuation?: boolean;
};

// Only suppress a write for a verified equivalent value. Leave unusual inputs
// to the kernel. Bound the exponent before materializing a bigint coefficient.
function sameDecimal(stored: string, value: string) {
  if (
    typeof value !== "string" ||
    value.length > 256 ||
    Math.abs(Number(value.split(/[eE]/u)[1] ?? 0)) > 256
  )
    return false;
  try {
    const decimal = parseDecimal(value);
    // Equality to a stored value establishes the magnitude bound, not scale.
    return decimal.scale <= 28 && compareDecimal(parseDecimal(stored), decimal) === 0;
  } catch {
    return false;
  }
}

function canonicalKey(key: RecordKey) {
  return key?.type === "record_id" && typeof key.value === "string"
    ? { ...key, value: key.value.toLowerCase() }
    : key;
}

function sameCell(before: FieldValue | undefined, after: FieldValue | undefined) {
  // A noncanonical wire envelope must reach kernel validation even if the value matches.
  if (after && Object.keys(after).some((key) => key !== "type" && key !== "value")) return false;
  if (before?.type === "number" && after?.type === "number")
    return sameDecimal(before.value, after.value);
  if (before?.type === "money_rate" && after?.type === "money_rate") {
    const rate = after.value;
    return (
      !!rate &&
      sameDecimal(before.value.amount, rate.amount) &&
      isDeepStrictEqual(before.value, { ...rate, amount: before.value.amount })
    );
  }
  if (before?.type === "relation" && after?.type === "relation")
    return isDeepStrictEqual(before.value, canonicalKey(after.value));
  if (before?.type === "relation_list" && after?.type === "relation_list")
    return (
      Array.isArray(after.value) && isDeepStrictEqual(before.value, after.value.map(canonicalKey))
    );
  if (before?.type === "datetime" && after?.type === "datetime") {
    // Only compare valid instants. Leave malformed input for the ordinary kernel validation.
    const value = after.value;
    if (
      typeof value !== "string" ||
      value.length > 127 ||
      !isValidIsoDate(value.slice(0, 10)) ||
      !/^.{10}T(?:(?:[01]\d|2[0-3]):[0-5]\d:(?:[0-5]\d(?:\.\d+)?|60(?:\.0+)?)|24:00:00(?:\.0+)?)(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/u.test(
        value,
      )
    )
      return false;
    return datetimeMicroseconds(before.value) === datetimeMicroseconds(value);
  }
  return isDeepStrictEqual(before, after);
}

function dayBefore(date: string) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function compareImportRow(
  row: RecordImportRow,
  write: RowVersionWrite,
  baseline: ImportBaseline,
  previous = new Map<string, FieldValue | undefined>(),
): ComparedImportRow {
  const previousValues: Record<string, unknown> = Object.create(null);
  const changedFields: string[] = [];
  for (const field of Object.keys(row.values)) {
    const links = baseline.many_relations?.[field];
    const before: FieldValue | undefined = previous.has(field)
      ? previous.get(field)
      : Array.isArray(links)
        ? { type: "relation_list", value: links.map((value) => ({ type: "record_id", value })) }
        : baseline.values?.[field];
    const after = write.values?.[field];
    if (sameCell(before, after)) continue;
    changedFields.push(field);
    // Never send storage keys or raw IDs as a previous display label.
    if (
      before &&
      before.type !== "relation" &&
      before.type !== "relation_list" &&
      before.type !== "json"
    )
      previousValues[field] = before.value;
  }
  // Server Actions require plain objects even when no fields changed.
  return { ...row, changedFields, previousValues: { ...previousValues } };
}

// Kernel detail paths index the actual writes, not the original mapped rows.
// The packed host may have a different copy of the KernelFailure class.
function previewFailure(error: unknown, rows: readonly number[]) {
  if (!(error instanceof Error) || !("envelope" in error)) return error;
  const envelope = error.envelope as KernelFailureEnvelope;
  if (!Array.isArray(envelope?.details)) return error;
  const details = envelope.details.map((detail) => {
    const match = /^writes\[(\d+)\]/u.exec(detail.path ?? "");
    const source = match && rows[Number(match[1])];
    return source
      ? { ...detail, path: "writes[" + (source - 1) + "]" + detail.path.slice(match[0].length) }
      : detail;
  });
  return new KernelFailure({ ...envelope, details });
}

type ImportOptions = {
  preview?: boolean;
  mode?: "mainline" | "draft";
  schemaRevisionId?: string;
  changeTypeId?: string;
};

/** Plain writes and their dry runs always retain their exact input. */
export async function applyRecordImport(
  definition: DataDefinition,
  context: DataContext,
  input: RecordImport,
  options: ImportOptions = {},
) {
  const {
    changeSetId,
    schemaRevisionId,
    count,
    input: resolved,
  } = await runRecordImport(definition, context, input, options);
  if (changeSetId === undefined) throw new Error("Missing import receipt.");
  return { changeSetId, schemaRevisionId, count, input: resolved };
}

export function previewComparedImport(
  definition: DataDefinition,
  context: DataContext,
  input: RecordImport,
  options: Pick<ImportOptions, "mode" | "changeTypeId">,
) {
  return runRecordImport(definition, context, input, {
    ...options,
    preview: true,
    compareChanges: true,
  });
}

async function runRecordImport(
  definition: DataDefinition,
  context: DataContext,
  input: RecordImport,
  options: ImportOptions & { compareChanges?: boolean },
) {
  const {
    model,
    matchField,
    writes: preparedWrites,
    input: preparedInput,
  } = prepareRecordImport(definition, input);
  // Compare the original source in full. Frozen versions belong to Save and retry.
  if (options.compareChanges && input.history && preparedInput.rows.some((row) => row.ifVersion))
    throw new WorkSessionToolInputError(
      "Compare changelogs from unversioned source rows. Use the frozen preview for Save or retry.",
    );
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
    const queryAt = (asOf: string) => ({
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
      const batchKeysByDate = new Map<string, string[]>();
      if (canBatchMatch) {
        for (const write of preparedWrites) {
          if (write.record_key) continue;
          const key = matchFilterValue(matchField, write.values?.[matchField.id]);
          if (typeof key !== "string") continue;
          const keys = batchKeysByDate.get(write.effective_start);
          if (keys) keys.push(key);
          else batchKeysByDate.set(write.effective_start, [key]);
        }
      }
      const matchesByDate = new Map<string, Map<string, string[]>>();
      for (const [date, keys] of batchKeysByDate) {
        matchesByDate.set(
          date,
          await readUniqueMatches(
            db,
            queryAt(date),
            matchField.id,
            keys,
            matchField.type as "text" | "number",
          ),
        );
      }
      const resolved = [];
      const historyTargets = new Map<string, string | undefined>();
      for (let index = 0; index < preparedWrites.length; index++) {
        const write = preparedWrites[index]!;
        if (resolvedRows[index]!.recordId !== undefined) {
          resolved.push(write);
          continue;
        }
        const filterVal = matchFilterValue(matchField, write.values?.[matchField.id]);
        const canonical = canBatchMatch ? batchMatchKey(matchField.type, filterVal) : null;
        const matches =
          (canonical !== null
            ? matchesByDate.get(write.effective_start)?.get(canonical)
            : undefined) ??
          (await readExactMatches(db, queryAt(write.effective_start), matchField.id, filterVal));
        if (matches.length > 1)
          throw new ImportRowError(
            index + 1,
            `multiple records match ${String(matchField.label ?? matchField.name)}.`,
          );
        const [recordId] = matches;
        const group = input.history ? String(filterVal) : undefined;
        if (group !== undefined) resolvedRows[index]!.newRecordGroup = group;
        if (group !== undefined) {
          if (historyTargets.has(group) && historyTargets.get(group) !== recordId)
            throw new ImportRowError(
              index + 1,
              "this key refers to different or missing records across dates. Supply Arrusted record IDs.",
            );
          historyTargets.set(group, recordId);
        }
        if (recordId !== undefined) {
          if (recordId === write.new_record_id) {
            // Exact idempotent retry of a create write: preserve new_record_id so the kernel fingerprint matches.
            resolved.push(write);
          } else {
            const { new_record_id: _id, ...rest } = write;
            resolvedRows[index] = { ...resolvedRows[index]!, recordId };
            delete resolvedRows[index]!.newRecordGroup;
            resolved.push({
              ...rest,
              record_key: { type: "record_id" as const, value: recordId },
            });
          }
        } else {
          if (!input.history) assertRequiredFieldsForCreate(model, write.values ?? {}, index + 1);
          resolved.push(write);
        }
      }
      writes = resolved;
    }
    // Catch duplicate resolved record IDs across spellings (e.g. "1e2" vs "100")
    // or explicit recordId + matchBy targeting the same record.
    const seenResolvedIds = new Set<string>();
    for (let index = 0; index < writes.length; index++) {
      const write = writes[index]!;
      const key = write.record_key;
      // A matched create retry retains new_record_id for its original receipt.
      const id = (key?.type === "record_id" ? key.value : write.new_record_id)?.toLowerCase();
      if (!id) continue;
      const identity = input.history ? id + "/" + write.effective_start : id;
      if (seenResolvedIds.has(identity)) {
        throw new ImportRowError(
          index + 1,
          `duplicate ${
            matchField ? `${String(matchField.label ?? matchField.name)} value` : "record"
          } in this file. ${duplicateRecordHint}`,
        );
      }
      seenResolvedIds.add(identity);
    }
    // Match first. A narrower $version grant must not hide an update and
    // turn it into a create. Read the key with its version so a rename during
    // preview cannot pair an old key with a new version.
    const previewRows: ComparedImportRow[] = [...resolvedRows];
    const baselines = new Map<number, ImportBaseline>();
    const order = writes.map((_, i) => i);
    if (input.history)
      order.sort((a, b) => writes[a]!.effective_start.localeCompare(writes[b]!.effective_start));
    if (options.preview) {
      const compare = options.compareChanges === true;
      const projection = (index: number) =>
        compare ? Object.keys(resolvedRows[index]!.values) : [];
      function retainBaseline(index: number, row: ImportBaseline) {
        resolvedRows[index]!.ifVersion = row.version_id!;
        writes[index]!.expected_version_id = row.version_id!;
        baselines.set(index, row);
      }
      // A later matching name says nothing about earlier ownership. Only a supplied
      // ID may use this path. The kernel locks and verifies the first version again.
      const firstVersions = new Map<string, { date: string; version: string }>();
      const unavailable = (index: number) =>
        new ImportVersionUnavailable(
          `Row ${index + 1}: cannot read the record version on this date. Check access and preview again.`,
        );
      async function backfill(id: string, index: number, date: string) {
        if (!preparedInput.rows[index]!.recordId || model.temporal === "timeless")
          throw unavailable(index);
        let first = firstVersions.get(id);
        if (!first) {
          await context.authorize(`${model.id}.history`);
          const entries = (await db.call("kernel_field_history", {
            model_id: model.id,
            record_id: id,
            stages: ["mainline"],
            limit: 100,
          })) as { effective_start: string }[];
          const start = entries[0]?.effective_start;
          if (!start || date >= start) throw unavailable(index);
          const [visible] = (await db.call("kernel_data_query", {
            ...queryAt(start),
            where: [{ field: "$id", op: "in", value: [id] }],
            select: ["$id", "$version"],
            limit: 1,
          })) as ImportBaseline[];
          if (!visible?.version_id || visible.record_id !== id) throw unavailable(index);
          first = { date: start, version: visible.version_id };
          firstVersions.set(id, first);
        }
        if (date >= first.date) throw unavailable(index);
        resolvedRows[index]!.beforeFirst = true;
        writes[index]!.before_first = true;
        retainBaseline(index, {
          record_id: id,
          version_id: first.version,
          effective_end: dayBefore(first.date),
        });
      }
      // Adding the optional end date can narrow the projection under row policies.
      // Retry without it rather than hiding an otherwise readable subject.
      async function readVersionsAt(request: Record<string, unknown> & { select: string[] }) {
        let dated: ImportBaseline[] = [];
        if (compare) {
          try {
            dated = (await db.call("kernel_data_query", {
              ...request,
              select: [...request.select, "$effectiveEnd"],
            })) as ImportBaseline[];
            if (dated.length === request.limit) return dated;
          } catch (error) {
            if ((error as KernelFailure)?.envelope?.code !== "authorization_denied") throw error;
          }
        }
        const rows = (await db.call("kernel_data_query", request)) as ImportBaseline[];
        if (!dated.length) return rows;
        const ends = new Map(dated.map((r) => [r.version_id, r.effective_end]));
        return rows.map((r) => ({ ...r, effective_end: ends.get(r.version_id) }));
      }
      const pending = resolvedRows.flatMap((row, index) =>
        row.recordId && !row.ifVersion
          ? [{ id: row.recordId, index, date: writes[index]!.effective_start }]
          : [],
      );
      const readVersionExact = async (item: (typeof pending)[number], field: DataField) => {
        const versions = await readVersionsAt({
          ...queryAt(item.date),
          where: [
            { field: "$id", op: "in", value: [item.id] },
            {
              field: field.id,
              op: "eq",
              value: matchFilterValue(field, writes[item.index]!.values?.[field.id]),
            },
          ],
          select: ["$id", "$version", ...projection(item.index)],
          limit: 1,
        });
        const row = versions.find((entry) => entry.record_id === item.id);
        if (!row?.version_id || !uuidPattern.test(row.version_id)) throw unavailable(item.index);
        retainBaseline(item.index, row);
      };
      const readVersionPage = async (date: string, batch: typeof pending, field?: DataField) => {
        const versions = await readVersionsAt({
          ...queryAt(date),
          where: [{ field: "$id", op: "in", value: batch.map(({ id }) => id) }],
          select: [
            "$id",
            "$version",
            ...new Set([...(field ? [field.id] : []), ...projection(batch[0]!.index)]),
          ],
          limit: batch.length,
        });
        const byId = new Map(versions.map((row) => [row.record_id, row]));
        for (const item of batch) {
          const { id, index } = item;
          const row = byId.get(id);
          if (!row && !field) {
            try {
              await backfill(id, index, date);
            } catch (error) {
              if ((error as KernelFailure)?.envelope?.code !== "authorization_denied") throw error;
              throw unavailable(index);
            }
            continue;
          }
          if (!row?.version_id || !uuidPattern.test(row.version_id)) throw unavailable(index);
          if (field) {
            const expectedVal = matchFilterValue(field, writes[index]!.values?.[field.id]);
            const expectedKey = batchMatchKey(field.type, expectedVal);
            const actualCell = row.values?.[field.id];
            const actualKey =
              actualCell?.type === field.type && typeof actualCell.value === "string"
                ? batchMatchKey(field.type, actualCell.value)
                : null;
            if (actualKey === null && actualCell?.type === "number") {
              await readVersionExact(item, field);
              continue;
            }
            if (actualKey === null || expectedKey === null || actualKey !== expectedKey)
              throw new ImportVersionUnavailable(
                `Row ${index + 1}: the match key changed. Preview the rows again.`,
              );
          }
          retainBaseline(index, row);
        }
      };
      // The kernel accepts at most 100 IDs per read. Only reads are paged.
      const readVersions = async (rows: typeof pending, field?: DataField) => {
        const pageSize = 100;
        // A sparse row must not require permission to read another row's columns.
        const batches = new Map<string, typeof pending>();
        for (const row of rows) {
          const key = compare
            ? JSON.stringify([row.date, Object.keys(resolvedRows[row.index]!.values).sort()])
            : row.date;
          const group = batches.get(key);
          if (group) group.push(row);
          else batches.set(key, [row]);
        }
        for (const group of batches.values())
          for (let start = 0; start < group.length; start += pageSize)
            await readVersionPage(group[0]!.date, group.slice(start, start + pageSize), field);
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
        for (const item of exactFallback) await readVersionExact(item, matchField);
      } else if (matchField !== undefined) {
        for (const item of matched) await readVersionExact(item, matchField);
      }
    }
    // Only carry earlier proposed values across dates sharing the same published
    // baseline. An intervening published version supplies its own complete image.
    const prior = new Map<string, { index: number; values: Map<string, FieldValue | undefined> }>();
    for (const index of order) {
      const row = resolvedRows[index]!;
      const write = writes[index]!;
      const baseline: ImportBaseline | undefined =
        baselines.get(index) ??
        (row.newRecordGroup ? { record_id: write.new_record_id! } : undefined);
      if (!baseline) continue;
      const key = row.newRecordGroup
        ? "new:" + write.new_record_id
        : (row.beforeFirst ? "before:" : "at:") + row.ifVersion;
      const previous = input.history ? prior.get(key) : undefined;
      if ((row.beforeFirst || row.newRecordGroup) && !previous)
        assertRequiredFieldsForCreate(model, write.values ?? {}, index + 1);
      const preview: ComparedImportRow = options.compareChanges
        ? compareImportRow(row, write, baseline, previous?.values)
        : { ...row };
      if (row.newRecordGroup && previous) preview.continuation = true;
      previewRows[index] = preview;
      if (preview.changedFields?.length === 0) continue;
      if (baseline.effective_end) preview.effectiveEnd = baseline.effective_end;
      if (input.history) {
        if (previous) previewRows[previous.index]!.effectiveEnd = dayBefore(write.effective_start);
        const values = previous?.values ?? new Map<string, FieldValue | undefined>();
        // An explicit clear overrides the published value until a later change.
        for (const field of Object.keys(row.values)) values.set(field, write.values?.[field]);
        prior.set(key, { index, values });
      }
    }
    const { matchBy: _resolvedMatchBy, ...frozenInput } = preparedInput;
    const writeRowNumbers = order.flatMap((i) =>
      previewRows[i]!.changedFields?.length === 0 ? [] : [i + 1],
    );
    const enrichedInput: RecordImport = {
      ...frozenInput,
      rows: writeRowNumbers.map((n) => resolvedRows[n - 1]!),
    };
    // Validate the exact filtered, ordered request Save will replay.
    if (writeRowNumbers.length && (input.history || writeRowNumbers.length !== resolvedRows.length))
      writes = prepareRecordImport(definition, enrichedInput).writes;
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
    let result: { id: number } | undefined;
    if (writeRowNumbers.length) {
      try {
        result = (await db.call(
          options.preview ? "kernel_validate_change_set_dry_run" : "kernel_apply_change_set",
          request,
        )) as { id: number };
      } catch (error) {
        if (options.preview && (input.history || writeRowNumbers.length !== resolvedRows.length))
          throw previewFailure(error, writeRowNumbers);
        throw error;
      }
    }
    return {
      changeSetId: result?.id,
      schemaRevisionId,
      count: writeRowNumbers.length,
      previewRows,
      writeRowNumbers,
      input: enrichedInput,
    };
  });
}
