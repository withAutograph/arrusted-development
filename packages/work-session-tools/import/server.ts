import { randomUUID } from "node:crypto";
import type { DataContext, DataDefinition, DataModel } from "@autograph/generated-app-runtime/data";
import {
  applyRecordImport,
  prepareRecordImport,
  type RecordImport,
  type RecordImportRow,
} from "../records";
import { WorkSessionToolInputError } from "../labels";
import { readExactMatches, readTextMatches } from "./matches";
import {
  applyImportMapping,
  editableImportFields,
  isValidIsoDate,
  missingEffectiveStartColumnIssue,
  readRowEffectiveStart,
  uuidPattern,
  validateMappingStructure,
  type ImportMapping,
  type ImportTransformResult,
  type ResolvedRelationMap,
} from "./mapping";

export {
  applyRecordImport,
  prepareRecordImport,
  WorkSessionToolInputError,
  type RecordImport,
  type RecordImportRow,
};

const maxPreviewPayloadBytes = 768 * 1024;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function resolveRelationValues(
  definition: DataDefinition,
  context: DataContext,
  input: {
    model: DataModel;
    mapping: ImportMapping;
    rows: readonly Record<string, unknown>[];
    asOf: string;
  },
): Promise<Map<string, ResolvedRelationMap>> {
  const fieldsById = new Map(editableImportFields(input.model).map((field) => [field.id, field]));
  const queriesByDate = new Map<string, Map<string, Map<string, Set<string>>>>();
  const targetModelIds = new Set<string>();

  for (const [column, fieldId] of Object.entries(input.mapping.columns ?? {})) {
    if (typeof fieldId !== "string" || !fieldId) continue;
    const field = fieldsById.get(fieldId);
    if (!field || field.type !== "relation" || !field.target_model) continue;

    const lookupFieldId =
      input.mapping.relationLookup && Object.hasOwn(input.mapping.relationLookup, field.id)
        ? input.mapping.relationLookup[field.id]
        : undefined;
    if (!lookupFieldId) continue;

    for (const row of input.rows) {
      const { effectiveStart, invalidRaw } = readRowEffectiveStart(
        row,
        input.mapping.effectiveStartColumn,
      );
      if (invalidRaw !== undefined) continue;
      if (!Object.hasOwn(row, column)) continue;
      const rawCell = row[column];
      if (rawCell === undefined || rawCell === null) continue;
      const trimmed = typeof rawCell === "string" ? rawCell.trim() : String(rawCell).trim();
      if (!trimmed || uuidPattern.test(trimmed)) continue;

      const rowDate = effectiveStart ?? input.asOf;
      let queriesByTarget = queriesByDate.get(rowDate);
      if (!queriesByTarget) {
        queriesByTarget = new Map();
        queriesByDate.set(rowDate, queriesByTarget);
      }
      let byField = queriesByTarget.get(field.target_model);
      if (!byField) {
        byField = new Map();
        queriesByTarget.set(field.target_model, byField);
      }
      let values = byField.get(lookupFieldId);
      if (!values) {
        values = new Set();
        byField.set(lookupFieldId, values);
      }
      values.add(trimmed);
      targetModelIds.add(field.target_model);
    }
  }

  if (!queriesByDate.size) return new Map();

  for (const targetModelId of targetModelIds) {
    await context.authorize(`${targetModelId}.list`);
  }

  const resolvedByDate = new Map<string, ResolvedRelationMap>();

  await context.transaction(async (db) => {
    for (const [effectiveDate, queriesByTarget] of queriesByDate) {
      const resolved = new Map<
        string,
        Map<string, Map<string, string | "missing" | "ambiguous">>
      >();
      for (const [targetModelId, byField] of queriesByTarget) {
        const target = definition.models.find((model) => model.id === targetModelId);
        const query = {
          kind: "list",
          schema_version: definition.schemaVersion,
          model_id: targetModelId,
          as_of: effectiveDate,
        };
        const resolvedByField = new Map<string, Map<string, string | "missing" | "ambiguous">>();
        for (const [lookupFieldId, values] of byField) {
          const lookupField = target?.fields.find((field) => field.id === lookupFieldId);
          const textMatches =
            lookupField?.is_unique === true
              ? await readTextMatches(db, query, lookupFieldId, [...values])
              : undefined;
          const valueMap = new Map<string, string | "missing" | "ambiguous">();
          for (const value of values) {
            const matches =
              textMatches?.get(value) ?? (await readExactMatches(db, query, lookupFieldId, value));
            if (matches.length === 0) {
              valueMap.set(value, "missing");
            } else if (matches.length === 1) {
              valueMap.set(value, matches[0]!);
            } else {
              valueMap.set(value, "ambiguous");
            }
          }
          resolvedByField.set(lookupFieldId, valueMap);
        }
        resolved.set(targetModelId, resolvedByField);
      }
      resolvedByDate.set(effectiveDate, resolved);
    }
  });

  return resolvedByDate;
}

/**
 * End-to-end server preview helper: validates request bounds before any DB query,
 * resolves distinct non-UUID text relation keys for each target model and field,
 * transforms rows deterministically, generates the server-owned `requestId`, and
 * runs canonical dry-run validation (`applyRecordImport(..., { preview: true })`).
 */
export async function previewMappedImport(
  definition: DataDefinition,
  context: DataContext,
  input: {
    mapping: ImportMapping;
    rows: readonly Record<string, unknown>[];
    asOf: string;
    mode?: "mainline" | "draft";
    changeTypeId?: string;
    /** Optional delivery UUID. Retry the returned input, without previewing again. */
    requestId?: string;
  },
): Promise<
  | { ok: false; transform: ImportTransformResult }
  | {
      ok: true;
      transform: ImportTransformResult;
      preview: Awaited<ReturnType<typeof applyRecordImport>>;
      /** Display labels for resolved relation record IDs, keyed by `fieldId -> { recordId -> label }`. */
      resolvedLabels?: Record<string, Record<string, string>>;
      /** Date-scoped display labels for historical imports, keyed by `effectiveDate -> fieldId -> { recordId -> label }`. */
      resolvedLabelsByDate?: Record<string, Record<string, Record<string, string>>>;
    }
> {
  if (!input || !isPlainRecord(input.mapping) || typeof input.mapping.model !== "string") {
    throw new WorkSessionToolInputError("Invalid import mapping.");
  }
  if (!isPlainRecord(input.mapping.columns)) {
    throw new WorkSessionToolInputError("Choose a column mapping.");
  }
  if (input.mapping.enumValues !== undefined) {
    if (
      !isPlainRecord(input.mapping.enumValues) ||
      Object.values(input.mapping.enumValues).some((entry) => !isPlainRecord(entry))
    ) {
      throw new WorkSessionToolInputError("Invalid enum mapping.");
    }
  }
  if (input.mapping.relationLookup !== undefined && !isPlainRecord(input.mapping.relationLookup)) {
    throw new WorkSessionToolInputError("Invalid relation lookup mapping.");
  }
  if (input.mapping.matchBy !== undefined && typeof input.mapping.matchBy !== "string") {
    throw new WorkSessionToolInputError("Invalid matchBy field.");
  }
  if (
    input.mapping.effectiveStartColumn !== undefined &&
    typeof input.mapping.effectiveStartColumn !== "string"
  ) {
    throw new WorkSessionToolInputError("Invalid effectiveStartColumn.");
  }
  if (!isValidIsoDate(input.asOf)) {
    throw new WorkSessionToolInputError("Choose a valid effective date (YYYY-MM-DD).");
  }
  if (input.mode !== undefined && input.mode !== "mainline" && input.mode !== "draft") {
    throw new WorkSessionToolInputError("Choose how to save the records.");
  }
  if (input.requestId !== undefined && !uuidPattern.test(input.requestId)) {
    throw new WorkSessionToolInputError("requestId must be a valid UUID.");
  }
  if (
    !Array.isArray(input.rows) ||
    input.rows.length < 1 ||
    input.rows.some((row) => !isPlainRecord(row))
  ) {
    throw new WorkSessionToolInputError("Include at least one valid row.");
  }
  if (new TextEncoder().encode(JSON.stringify(input)).length > maxPreviewPayloadBytes) {
    throw new WorkSessionToolInputError("Import exceeds 768 KiB.");
  }

  const model = definition.models.find((candidate) => candidate.id === input.mapping.model);
  if (!model) {
    throw new WorkSessionToolInputError(`Unknown model "${input.mapping.model}".`);
  }

  // Validate matchBy and mapping structure before issuing any DB query.
  const { fieldsById, issues: structureIssues } = validateMappingStructure(
    model,
    definition.models,
    input.mapping,
  );
  if (input.mapping.matchBy) {
    const matchField = fieldsById.get(input.mapping.matchBy);
    if (!matchField || matchField.is_unique !== true) {
      throw new WorkSessionToolInputError(
        `Match field "${input.mapping.matchBy}" must be a unique editable field on ${model.name}.`,
      );
    }
  }
  if (structureIssues.length > 0) {
    return { ok: false, transform: { rows: [], issues: structureIssues } };
  }

  const missingDateColumn = missingEffectiveStartColumnIssue(
    input.rows,
    input.mapping.effectiveStartColumn,
  );
  if (missingDateColumn) {
    return { ok: false, transform: { rows: [], issues: [missingDateColumn] } };
  }

  const resolvedRelationsByDate = await resolveRelationValues(definition, context, {
    model,
    mapping: input.mapping,
    rows: input.rows,
    asOf: input.asOf,
  });

  const transform = applyImportMapping({
    model,
    models: definition.models,
    rows: input.rows,
    mapping: input.mapping,
    asOf: input.asOf,
    resolvedRelationsByDate,
  });
  const recordImport: RecordImport = {
    model: model.id,
    asOf: input.asOf,
    requestId: input.requestId ?? randomUUID(),
    ...(input.mapping.matchBy ? { matchBy: input.mapping.matchBy } : {}),
    rows: transform.rows,
  };
  if (transform.issues.length > 0) {
    // A ready subset could hide a duplicate split across it and the held rows.
    // Check the full file with the same key encoding as Save, before offering a subset.
    const matchFieldIsRelation =
      recordImport.matchBy !== undefined &&
      fieldsById.get(recordImport.matchBy)?.type === "relation";
    const dateBlocksMatchResolution =
      matchFieldIsRelation &&
      transform.issues.some((issue) => issue.code === "invalid_effective_start");
    if (
      recordImport.matchBy &&
      transform.rows.length > 0 &&
      !transform.issues.some((issue) => issue.fieldId === recordImport.matchBy)
    ) {
      const rowsToCheck = dateBlocksMatchResolution
        ? transform.rows.filter((row) => Object.hasOwn(row.values, recordImport.matchBy!))
        : transform.rows;
      if (rowsToCheck.length > 0) {
        prepareRecordImport(definition, { ...recordImport, rows: rowsToCheck });
      }
    }
    return { ok: false, transform };
  }
  const preview = await applyRecordImport(definition, context, recordImport, {
    preview: true,
    mode: input.mode ?? "mainline",
    ...(input.changeTypeId === undefined ? {} : { changeTypeId: input.changeTypeId }),
  });

  // Collect human-readable labels for resolved relation UUIDs from the already-executed lookup map.
  const resolvedLabels: Record<string, Record<string, string>> = {};
  const resolvedLabelsByDate: Record<string, Record<string, Record<string, string>>> = {};
  for (const fieldId of Object.values(input.mapping.columns)) {
    if (typeof fieldId !== "string" || !fieldId) continue;
    const field = fieldsById.get(fieldId);
    if (!field || field.type !== "relation" || !field.target_model) continue;
    const lookupFieldId =
      input.mapping.relationLookup && Object.hasOwn(input.mapping.relationLookup, field.id)
        ? input.mapping.relationLookup[field.id]
        : undefined;
    if (!lookupFieldId) continue;
    const byId: Record<string, string> = {};
    for (const [effectiveDate, resolvedRelations] of resolvedRelationsByDate) {
      const valueMap = resolvedRelations.get(field.target_model)?.get(lookupFieldId);
      if (!valueMap) continue;
      const dateById: Record<string, string> = {};
      for (const [label, resolved] of valueMap.entries()) {
        if (resolved !== "missing" && resolved !== "ambiguous") {
          Object.defineProperty(byId, resolved, {
            value: label,
            enumerable: true,
            configurable: true,
            writable: true,
          });
          Object.defineProperty(dateById, resolved, {
            value: label,
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
      }
      if (Object.keys(dateById).length > 0) {
        const byFieldForDate = Object.hasOwn(resolvedLabelsByDate, effectiveDate)
          ? resolvedLabelsByDate[effectiveDate]!
          : Object.defineProperty(resolvedLabelsByDate, effectiveDate, {
              value: {} as Record<string, Record<string, string>>,
              enumerable: true,
              configurable: true,
              writable: true,
            })[effectiveDate]!;
        Object.defineProperty(byFieldForDate, field.id, {
          value: dateById,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
    if (Object.keys(byId).length > 0) {
      Object.defineProperty(resolvedLabels, field.id, {
        value: byId,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }

  return {
    ok: true,
    transform,
    preview,
    ...(Object.keys(resolvedLabels).length > 0 ? { resolvedLabels } : {}),
    ...(Object.keys(resolvedLabelsByDate).length > 0 ? { resolvedLabelsByDate } : {}),
  };
}
