import { randomUUID } from "node:crypto";
import type {
  DataContext,
  DataDefinition,
  DataModel,
} from "../../../../generated-app-runtime/data";
import {
  applyRecordImport,
  prepareRecordImport,
  type RecordImport,
  type RecordImportRow,
} from "../../../../work-session-tools/records";
import { WorkSessionToolInputError } from "../../../../work-session-tools/labels";
import { maxImportRows } from "./csv";
import { IMPORT_MAPPING_MODEL_ID, scopedMappingKey } from "./cue-template";
import {
  applyImportMapping,
  editableImportFields,
  normalizeRelationLookupKey,
  relationLookupCandidates,
  validateImportMapping,
  type ImportMapping,
  type ImportTransformResult,
  type RelationLookupIndex,
} from "./mapping";

export {
  applyRecordImport,
  prepareRecordImport,
  WorkSessionToolInputError,
  type RecordImport,
  type RecordImportRow,
};

function unwrapFieldScalar(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object" && "value" in value) {
    const inner = (value as { value?: unknown }).value;
    if (typeof inner === "string") return inner;
    if (typeof inner === "number" || typeof inner === "boolean") return String(inner);
  }
  return null;
}

/**
 * Query target models referenced by `mapping.relationLookup` via `DataContext`
 * so human-readable values (e.g. company name or email) resolve to `record_id`s
 * without bypassing row-level read authorization. Only mapped relation fields
 * with validated candidate lookup fields on `target_model` are queried.
 */
export async function buildRelationLookupIndex(
  definition: DataDefinition,
  context: DataContext,
  input: {
    model: DataModel;
    mapping: ImportMapping;
    asOf: string;
    limitPerTarget?: number;
  },
): Promise<RelationLookupIndex> {
  const mappedFieldIds = new Set(Object.values(input.mapping.columns ?? {}).filter(Boolean));
  const lookupEntries = Object.entries(input.mapping.relationLookup ?? {}).filter(
    ([fieldId, lookupFieldId]) => mappedFieldIds.has(fieldId) && Boolean(lookupFieldId),
  );
  if (!lookupEntries.length) return new Map();

  const fieldsById = new Map(editableImportFields(input.model).map((field) => [field.id, field]));
  const targetFields = new Map<string, Set<string>>();

  for (const [fieldId, lookupFieldId] of lookupEntries) {
    const field = fieldsById.get(fieldId);
    if (!field || field.type !== "relation" || !field.target_model) continue;
    const validCandidates = relationLookupCandidates(field, definition.models);
    if (!validCandidates.some((candidate) => candidate.id === lookupFieldId)) {
      throw new WorkSessionToolInputError(
        `Lookup field "${lookupFieldId}" is not valid on target table "${field.target_model}".`,
      );
    }
    if (!targetFields.has(field.target_model)) {
      targetFields.set(field.target_model, new Set());
    }
    targetFields.get(field.target_model)!.add(lookupFieldId);
  }

  if (!targetFields.size) return new Map();

  for (const targetModelId of targetFields.keys()) {
    await context.authorize(`${targetModelId}.read`);
  }

  const maxRowsPerTarget = Math.min(Math.max(1, input.limitPerTarget ?? 1000), 10_000);
  const kernelMaxPageSize = 100;
  const result = new Map<string, Map<string, Map<string, string | "ambiguous">>>();

  await context.transaction(async (db) => {
    for (const [targetModelId, fieldSet] of targetFields.entries()) {
      const targetModel = definition.models.find((candidate) => candidate.id === targetModelId);
      const selectFields = [...fieldSet];
      const rows: { record_id: string; values?: Record<string, unknown> }[] = [];
      let offset = 0;
      let hitCap = false;
      while (rows.length < maxRowsPerTarget) {
        const pageSize = Math.min(kernelMaxPageSize, maxRowsPerTarget - rows.length);
        const page = (await db.call("kernel_data_query", {
          kind: "list",
          schema_version: definition.schemaVersion,
          model_id: targetModelId,
          as_of: input.asOf,
          select: ["$id", ...selectFields],
          limit: pageSize,
          offset,
        })) as { record_id: string; values?: Record<string, unknown> }[];
        rows.push(...page);
        if (page.length < pageSize) break;
        offset += page.length;
        if (rows.length >= maxRowsPerTarget) {
          hitCap = true;
        }
      }
      // Fail closed if the target table has records beyond the lookup cap so a partial
      // window can never mask an ambiguous match and link rows to the wrong record.
      if (hitCap) {
        const overflowProbe = (await db.call("kernel_data_query", {
          kind: "list",
          schema_version: definition.schemaVersion,
          model_id: targetModelId,
          as_of: input.asOf,
          select: ["$id"],
          limit: 1,
          offset: rows.length,
        })) as { record_id: string }[];
        if (overflowProbe.length > 0) {
          throw new WorkSessionToolInputError(
            `Target table "${targetModelId}" has more than ${maxRowsPerTarget} records; use record UUIDs instead of name lookup.`,
          );
        }
      }

      const byField = new Map<string, Map<string, string | "ambiguous">>();
      for (const lookupFieldId of selectFields) {
        const lookupFieldType =
          targetModel?.fields.find((candidate) => candidate.id === lookupFieldId)?.type ?? "text";
        const lookupMap = new Map<string, string | "ambiguous">();
        for (const record of rows) {
          const scalar = unwrapFieldScalar(record.values?.[lookupFieldId]);
          if (!scalar) continue;
          const token = normalizeRelationLookupKey(lookupFieldType, scalar);
          if (!token) continue;
          const existing = lookupMap.get(token);
          if (existing === undefined) {
            lookupMap.set(token, record.record_id);
          } else if (existing !== record.record_id) {
            lookupMap.set(token, "ambiguous");
          }
        }
        byField.set(lookupFieldId, lookupMap);
      }
      result.set(targetModelId, byField);
    }
  });

  return result;
}

/**
 * Load saved `ImportMapping` records for `modelId` when the app's schema declares
 * the `import_mapping` table. Returns `[]` gracefully if the table is absent.
 */
export async function loadSavedImportMappings(
  definition: DataDefinition,
  context: DataContext,
  input: { modelId: string; asOf: string; mappingModelId?: string },
): Promise<ImportMapping[]> {
  const mappingModelId = input.mappingModelId ?? IMPORT_MAPPING_MODEL_ID;
  const hasModel = definition.models.some((candidate) => candidate.id === mappingModelId);
  if (!hasModel) return [];

  await context.authorize(`${mappingModelId}.read`);
  return context.transaction(async (db) => {
    const records: { record_id: string; values?: Record<string, unknown> }[] = [];
    const maxMappings = 1000;
    let offset = 0;
    while (records.length < maxMappings) {
      const pageSize = Math.min(100, maxMappings - records.length);
      const page = (await db.call("kernel_data_query", {
        kind: "list",
        schema_version: definition.schemaVersion,
        model_id: mappingModelId,
        as_of: input.asOf,
        where: [{ field: "target_model", op: "eq", value: input.modelId }],
        select: ["$id", "name", "target_model", "mapping_key", "mapping_json"],
        limit: pageSize,
        offset,
      })) as { record_id: string; values?: Record<string, unknown> }[];
      records.push(...page);
      if (page.length < pageSize) break;
      offset += page.length;
    }

    const out: ImportMapping[] = [];
    for (const record of records) {
      const rawJson = record.values?.mapping_json;
      const unwrapped =
        rawJson && typeof rawJson === "object" && "value" in rawJson
          ? (rawJson as { value: unknown }).value
          : rawJson;
      if (!unwrapped || typeof unwrapped !== "object" || Array.isArray(unwrapped)) continue;
      const parsed = unwrapped as Partial<ImportMapping>;
      if (parsed.version !== 1 || typeof parsed.model !== "string" || !parsed.columns) continue;
      out.push({
        version: 1,
        model: parsed.model,
        ...(typeof parsed.name === "string" ? { name: parsed.name } : {}),
        ...(typeof parsed.headerFingerprint === "string"
          ? { headerFingerprint: parsed.headerFingerprint }
          : {}),
        columns: parsed.columns,
        ...(parsed.enumValues ? { enumValues: parsed.enumValues } : {}),
        ...(parsed.relationLookup ? { relationLookup: parsed.relationLookup } : {}),
        ...(typeof parsed.matchBy === "string" ? { matchBy: parsed.matchBy } : {}),
      });
    }
    return out;
  });
}

/**
 * Save or update an `ImportMapping` record in the app's `import_mapping` table
 * (upserting by model-scoped `mapping_key = "<model>:<headerFingerprint>"`).
 */
export async function saveImportMapping(
  definition: DataDefinition,
  context: DataContext,
  input: {
    mapping: ImportMapping;
    asOf: string;
    requestId?: string;
    mappingModelId?: string;
  },
) {
  const mappingModelId = input.mappingModelId ?? IMPORT_MAPPING_MODEL_ID;
  const hasModel = definition.models.some((candidate) => candidate.id === mappingModelId);
  if (!hasModel) {
    throw new WorkSessionToolInputError(
      `Schema does not declare "${mappingModelId}". Add IMPORT_MAPPING_CUE_MODEL to schema/app.cue to save reusable mappings.`,
    );
  }
  if (!input.mapping.headerFingerprint) {
    throw new WorkSessionToolInputError("Import mapping requires headerFingerprint before saving.");
  }
  const importInput: RecordImport = {
    model: mappingModelId,
    asOf: input.asOf,
    requestId: input.requestId ?? randomUUID(),
    matchBy: "mapping_key",
    rows: [
      {
        values: {
          name: input.mapping.name?.trim() || `${input.mapping.model} import`,
          target_model: input.mapping.model,
          mapping_key: scopedMappingKey(input.mapping.model, input.mapping.headerFingerprint),
          mapping_json: input.mapping,
        },
      },
    ],
  };
  const preview = await applyRecordImport(definition, context, importInput, { preview: true });
  return applyRecordImport(definition, context, preview.input, {
    schemaRevisionId: preview.schemaRevisionId,
  });
}

/**
 * End-to-end server preview helper: validates `mapping` first, resolves any
 * `relationLookup` fields, applies `mapping` deterministically, and runs
 * canonical dry-run validation (including `matchBy` upsert resolution).
 */
export async function previewMappedImport(
  definition: DataDefinition,
  context: DataContext,
  input: {
    mapping: ImportMapping;
    rows: readonly Record<string, unknown>[];
    asOf: string;
    requestId: string;
    mode?: "mainline" | "draft";
  },
): Promise<
  | { ok: false; transform: ImportTransformResult }
  | {
      ok: true;
      transform: ImportTransformResult;
      preview: Awaited<ReturnType<typeof applyRecordImport>>;
    }
> {
  if (
    !input.mapping ||
    typeof input.mapping !== "object" ||
    typeof input.mapping.model !== "string"
  ) {
    throw new WorkSessionToolInputError("Invalid import mapping.");
  }
  const model = definition.models.find((candidate) => candidate.id === input.mapping.model);
  if (!model) {
    throw new WorkSessionToolInputError(`Unknown model "${input.mapping.model}".`);
  }
  if (
    typeof input.asOf !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(input.asOf) ||
    !Number.isFinite(Date.parse(input.asOf)) ||
    new Date(input.asOf).toISOString().slice(0, 10) !== input.asOf
  ) {
    throw new WorkSessionToolInputError("Choose a valid effective date (YYYY-MM-DD).");
  }
  if (typeof input.requestId !== "string" || !/^[a-zA-Z0-9-]{16,128}$/u.test(input.requestId)) {
    throw new WorkSessionToolInputError("Invalid import requestId.");
  }
  if (!Array.isArray(input.rows) || input.rows.length < 1 || input.rows.length > maxImportRows) {
    throw new WorkSessionToolInputError(`Import between 1 and ${maxImportRows} rows at a time.`);
  }

  // Validate mapping before touching any target tables or kernel queries.
  const preIssues = validateImportMapping(model, input.mapping, { models: definition.models });
  if (preIssues.length > 0) {
    return {
      ok: false,
      transform: {
        rows: [],
        issues: preIssues,
        unresolvedEnums: {},
        unresolvedRelations: {},
        skippedColumns: [],
      },
    };
  }

  const relationIndex = await buildRelationLookupIndex(definition, context, {
    model,
    mapping: input.mapping,
    asOf: input.asOf,
  });
  const transform = applyImportMapping({
    model,
    rows: input.rows,
    mapping: input.mapping,
    models: definition.models,
    relationIndex,
  });
  if (transform.issues.length > 0) {
    return { ok: false, transform };
  }

  const recordImport: RecordImport = {
    model: model.id,
    asOf: input.asOf,
    requestId: input.requestId,
    ...(input.mapping.matchBy ? { matchBy: input.mapping.matchBy } : {}),
    rows: transform.rows,
  };
  // Validate prepared input up front so user-data errors (duplicate matchBy values,
  // missing required fields, malformed JSON cells) surface as WorkSessionToolInputError.
  let prepared;
  try {
    prepared = prepareRecordImport(definition, recordImport);
  } catch (error) {
    if (error instanceof WorkSessionToolInputError) throw error;
    throw new WorkSessionToolInputError(
      error instanceof Error ? error.message : "Check the record values.",
    );
  }
  const preview = await applyRecordImport(definition, context, prepared.input, {
    preview: true,
    mode: input.mode ?? "mainline",
  });
  return { ok: true, transform, preview };
}
