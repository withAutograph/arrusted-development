import type { DataField, DataModel } from "../../../../generated-app-runtime/data";
import { fingerprintHeaders, normalizeImportToken, type MappedImportRow } from "./csv";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * First-class saved Mapping artifact shared across one-off CSV uploads (#31)
 * and recurring connector syncs (#32).
 */
export type ImportMapping = {
  version: 1;
  /** Target model id (e.g. "deal", "contact"). */
  model: string;
  /** Optional human-friendly label (e.g. "Stripe Customers CSV"). */
  name?: string;
  /** Header fingerprint for automatic recall on repeat uploads. */
  headerFingerprint?: string;
  /** Source column name -> target field id (empty string or omitted = ignored). */
  columns: Record<string, string>;
  /** Optional per-field enum value remapping: fieldId -> { rawSourceValue -> optionId }. */
  enumValues?: Record<string, Record<string, string>>;
  /**
   * Optional per-relation lookup field: fieldId -> target model field id (e.g. "name", "email")
   * used to resolve human-readable cell values into record UUIDs.
   */
  relationLookup?: Record<string, string>;
  /** Optional `is_unique: true` field id on `model` used to match existing records for upsert. */
  matchBy?: string;
};

export type ImportMappingIssue = {
  code:
    | "unknown_column"
    | "unknown_field"
    | "duplicate_target"
    | "invalid_match_by"
    | "invalid_enum_option"
    | "unresolved_enum"
    | "invalid_relation_lookup"
    | "unresolved_relation"
    | "ambiguous_relation"
    | "invalid_boolean"
    | "empty_mapping"
    | "missing_required";
  message: string;
  row?: number;
  column?: string;
  fieldId?: string;
  rawValue?: string;
};

/**
 * In-memory lookup index built from target model records so `applyImportMapping`
 * can resolve relation labels/unique values to UUIDs deterministically.
 *
 * Shape: targetModelId -> lookupFieldId -> normalizedValue -> recordId | "ambiguous"
 */
export type RelationLookupIndex = ReadonlyMap<
  string,
  ReadonlyMap<string, ReadonlyMap<string, string | "ambiguous">>
>;

export type SuggestMappingResult = {
  mapping: ImportMapping;
  /** Non-null when an existing saved mapping matched the incoming headers. */
  matchedSavedMapping: ImportMapping | null;
  /** Per enum field id: distinct raw values in the sample that did not match any schema option. */
  unresolvedEnums: Record<string, string[]>;
  /** Per relation field id: true when sample values are non-UUIDs and need relation lookup. */
  relationFieldsNeedingLookup: string[];
};

export type ImportTransformResult = {
  rows: MappedImportRow[];
  issues: ImportMappingIssue[];
  unresolvedEnums: Record<string, string[]>;
  unresolvedRelations: Record<string, string[]>;
  skippedColumns: string[];
};

export function editableImportFields(model: DataModel): DataField[] {
  return model.fields.filter(
    (field) =>
      !field.aliasOf &&
      !field.readOnly &&
      field.lifecycle !== "retired" &&
      field.storage !== "custom",
  );
}

export function uniqueMatchFields(model: DataModel): DataField[] {
  return editableImportFields(model).filter((field) => field.is_unique === true);
}

export function fieldDisplayLabel(field: DataField): string {
  return typeof field.label === "string" && field.label.trim().length > 0
    ? field.label.trim()
    : field.name;
}

export function relationLookupCandidates(
  field: DataField,
  models: readonly DataModel[],
): DataField[] {
  if (field.type !== "relation" || !field.target_model) return [];
  const target = models.find((candidate) => candidate.id === field.target_model);
  if (!target) return [];
  const candidates = target.fields.filter(
    (candidate) =>
      !candidate.aliasOf &&
      candidate.lifecycle !== "retired" &&
      candidate.storage !== "custom" &&
      ["text", "email", "url", "phone", "int", "number", "enum"].includes(candidate.type),
  );
  // Put display_field_id first, then is_unique fields, then remaining scalar fields.
  return [...candidates].sort((left, right) => {
    const leftDisplay = left.id === target.display_field_id ? 0 : left.is_unique ? 1 : 2;
    const rightDisplay = right.id === target.display_field_id ? 0 : right.is_unique ? 1 : 2;
    if (leftDisplay !== rightDisplay) return leftDisplay - rightDisplay;
    return left.id.localeCompare(right.id);
  });
}

export function normalizeHeaderKey(header: string): string {
  return header.trim().toLowerCase().replace(/\s+/gu, " ");
}

/**
 * Field-aware identity normalization for relation lookup keys.
 * Preserves signs, decimal points, and punctuation so distinct numeric values
 * (`-12` vs `12`) and distinct emails (`a.b@x.com` vs `ab@x.com`) never collide.
 */
export function normalizeRelationLookupKey(fieldType: string, raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (fieldType === "int" || fieldType === "number" || fieldType === "url") {
    return trimmed;
  }
  if (fieldType === "email" || fieldType === "phone") {
    return trimmed.toLowerCase();
  }
  return trimmed.toLowerCase().replace(/\s+/gu, " ");
}

function matchFieldByHeader(header: string, fields: readonly DataField[]): DataField | undefined {
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  // Pass 1: exact unambiguous match against id, name, or label (case-insensitive).
  const lower = trimmed.toLowerCase();
  const exactMatches = fields.filter((field) =>
    [field.id, field.name, fieldDisplayLabel(field)].some(
      (candidate) => candidate.trim().toLowerCase() === lower,
    ),
  );
  if (exactMatches.length === 1) return exactMatches[0];
  if (exactMatches.length > 1) return undefined;

  // Pass 2: unambiguous punctuation-stripped match against id, name, or label.
  const normHeader = normalizeImportToken(header);
  if (!normHeader) return undefined;
  const normMatches = fields.filter((field) =>
    [field.id, field.name, fieldDisplayLabel(field)].some(
      (candidate) => normalizeImportToken(candidate) === normHeader,
    ),
  );
  if (normMatches.length === 1) return normMatches[0];
  if (normMatches.length > 1) return undefined;

  // Pass 3: unambiguous suffix match like "email address" -> "email" or "company name" -> "company".
  const suffixMatches = fields.filter((field) => {
    const normId = normalizeImportToken(field.id);
    const normLabel = normalizeImportToken(fieldDisplayLabel(field));
    return (
      (normId.length >= 4 &&
        (normHeader === `${normId}name` ||
          normHeader === `${normId}address` ||
          normHeader === `${normId}id`)) ||
      (normLabel.length >= 4 &&
        (normHeader === `${normLabel}name` || normHeader === `${normLabel}address`))
    );
  });
  return suffixMatches.length === 1 ? suffixMatches[0] : undefined;
}

function matchEnumOption(field: DataField, rawValue: string): string | undefined {
  const options = field.option_set ?? [];
  if (!options.length) return undefined;
  const trimmed = rawValue.trim();
  // 1. Exact id match first.
  const exactId = options.find((opt) => opt.id === trimmed);
  if (exactId) return exactId.id;
  // 2. Exact unambiguous label match (preserves punctuation like "C++" vs "C#").
  const exactLabelMatches = options.filter(
    (opt) => typeof opt.label === "string" && opt.label.trim() === trimmed,
  );
  if (exactLabelMatches.length === 1) return exactLabelMatches[0]!.id;
  if (exactLabelMatches.length > 1) return undefined;
  // 3. Case & punctuation-insensitive match ONLY when it resolves to a single option unambiguously.
  const normRaw = normalizeImportToken(trimmed);
  if (!normRaw) return undefined;
  const fuzzyMatches = options.filter((opt) => {
    const normId = normalizeImportToken(opt.id);
    const label = typeof opt.label === "string" ? opt.label : "";
    const normLabel = normalizeImportToken(label);
    return (normId !== "" && normId === normRaw) || (normLabel !== "" && normLabel === normRaw);
  });
  return fuzzyMatches.length === 1 ? fuzzyMatches[0]!.id : undefined;
}

export function autoSuggestImportMapping(input: {
  model: DataModel;
  models?: readonly DataModel[];
  headers: readonly string[];
  sampleRows: readonly Record<string, string>[];
  savedMappings?: readonly ImportMapping[];
}): SuggestMappingResult {
  const fields = editableImportFields(input.model);
  const fieldsById = new Map(fields.map((field) => [field.id, field]));
  const models = input.models ?? [input.model];
  const headerFingerprint = fingerprintHeaders(input.headers);

  // 1. Recall saved mapping if header fingerprint matches this model.
  const savedMatch =
    (input.savedMappings ?? []).find(
      (candidate) =>
        candidate.model === input.model.id && candidate.headerFingerprint === headerFingerprint,
    ) ?? null;

  const columns: Record<string, string> = {};
  const usedFields = new Set<string>();

  if (savedMatch) {
    // Build a case/whitespace-normalized column map matching `fingerprintHeaders`
    // so minor header casing/spacing drift ("Notes" vs "NOTES") still restores cleanly.
    const savedByNormalized = new Map<string, string | null>();
    for (const [savedHeader, savedTarget] of Object.entries(savedMatch.columns ?? {})) {
      const key = normalizeHeaderKey(savedHeader);
      if (!key) continue;
      if (savedByNormalized.has(key) && savedByNormalized.get(key) !== savedTarget) {
        savedByNormalized.set(key, null);
      } else {
        savedByNormalized.set(key, savedTarget);
      }
    }
    for (const header of input.headers) {
      const exact = Object.hasOwn(savedMatch.columns, header)
        ? savedMatch.columns[header]
        : undefined;
      const normalized = savedByNormalized.get(normalizeHeaderKey(header));
      const savedTarget = exact ?? (typeof normalized === "string" ? normalized : "");
      if (savedTarget && fieldsById.has(savedTarget) && !usedFields.has(savedTarget)) {
        columns[header] = savedTarget;
        usedFields.add(savedTarget);
      } else {
        columns[header] = "";
      }
    }
  } else {
    for (const header of input.headers) {
      const matched = matchFieldByHeader(header, fields);
      if (matched && !usedFields.has(matched.id)) {
        columns[header] = matched.id;
        usedFields.add(matched.id);
      } else {
        columns[header] = "";
      }
    }
  }

  // 2. Inspect enum values and relation values across sampleRows.
  const enumValues: Record<string, Record<string, string>> = {};
  const unresolvedEnums: Record<string, string[]> = {};
  const relationLookup: Record<string, string> = {};
  const relationFieldsNeedingLookup: string[] = [];

  for (const [header, fieldId] of Object.entries(columns)) {
    if (!fieldId) continue;
    const field = fieldsById.get(fieldId);
    if (!field) continue;

    const distinctValues = [
      ...new Set(
        input.sampleRows
          .map((row) => (row[header] ?? "").trim())
          .filter((value) => value.length > 0),
      ),
    ];

    if (field.type === "enum" && (field.option_set?.length ?? 0) > 0) {
      const savedEnumMap = savedMatch?.enumValues?.[field.id] ?? {};
      const validOptionIds = new Set((field.option_set ?? []).map((opt) => opt.id));
      const resolvedMap: Record<string, string> = {};
      const unresolved: string[] = [];

      for (const raw of distinctValues) {
        const fromSaved = Object.hasOwn(savedEnumMap, raw) ? savedEnumMap[raw] : undefined;
        if (fromSaved && validOptionIds.has(fromSaved)) {
          if (fromSaved !== raw) resolvedMap[raw] = fromSaved;
          continue;
        }
        const matched = matchEnumOption(field, raw);
        if (matched) {
          if (matched !== raw) resolvedMap[raw] = matched;
        } else {
          unresolved.push(raw);
        }
      }
      if (Object.keys(resolvedMap).length > 0) {
        enumValues[field.id] = resolvedMap;
      }
      if (unresolved.length > 0) {
        unresolvedEnums[field.id] = unresolved;
      }
    }

    if (field.type === "relation" && field.target_model) {
      const hasNonUuid = distinctValues.some((value) => !uuidPattern.test(value));
      const savedLookup = savedMatch?.relationLookup?.[field.id];
      const candidates = relationLookupCandidates(field, models);
      if (savedLookup && candidates.some((candidate) => candidate.id === savedLookup)) {
        relationLookup[field.id] = savedLookup;
        if (hasNonUuid) relationFieldsNeedingLookup.push(field.id);
      } else if (hasNonUuid && candidates.length > 0) {
        relationLookup[field.id] = candidates[0]!.id;
        relationFieldsNeedingLookup.push(field.id);
      }
    }
  }

  // 3. Preserve saved mapping's explicit matchBy choice (including undefined = "Always create"),
  // or auto-suggest the first mapped is_unique field on fresh uploads.
  let matchBy: string | undefined;
  if (savedMatch) {
    if (
      savedMatch.matchBy &&
      usedFields.has(savedMatch.matchBy) &&
      fieldsById.get(savedMatch.matchBy)?.is_unique === true
    ) {
      matchBy = savedMatch.matchBy;
    }
  } else {
    const firstUnique = uniqueMatchFields(input.model).find((field) => usedFields.has(field.id));
    if (firstUnique) matchBy = firstUnique.id;
  }

  const mapping: ImportMapping = {
    version: 1,
    model: input.model.id,
    ...(savedMatch?.name ? { name: savedMatch.name } : {}),
    headerFingerprint,
    columns,
    ...(Object.keys(enumValues).length > 0 ? { enumValues } : {}),
    ...(Object.keys(relationLookup).length > 0 ? { relationLookup } : {}),
    ...(matchBy ? { matchBy } : {}),
  };

  return {
    mapping,
    matchedSavedMapping: savedMatch,
    unresolvedEnums,
    relationFieldsNeedingLookup,
  };
}

export function validateImportMapping(
  model: DataModel,
  mapping: ImportMapping,
  options: { headers?: readonly string[]; models?: readonly DataModel[] } = {},
): ImportMappingIssue[] {
  const issues: ImportMappingIssue[] = [];
  const fields = editableImportFields(model);
  const fieldsById = new Map(fields.map((field) => [field.id, field]));
  const models = options.models ?? [model];
  const headerSet = options.headers ? new Set(options.headers) : null;

  const activePairs = Object.entries(mapping.columns ?? {}).filter(([, target]) => target !== "");
  if (!activePairs.length) {
    issues.push({ code: "empty_mapping", message: "Map at least one column to a target field." });
    return issues;
  }

  const seenTargets = new Set<string>();
  for (const [column, fieldId] of activePairs) {
    if (headerSet && !headerSet.has(column)) {
      issues.push({
        code: "unknown_column",
        column,
        message: `Column "${column}" is not present in the source file.`,
      });
    }
    if (!fieldsById.has(fieldId)) {
      issues.push({
        code: "unknown_field",
        column,
        fieldId,
        message: `Target field "${fieldId}" is not an editable field on ${model.name}.`,
      });
      continue;
    }
    if (seenTargets.has(fieldId)) {
      issues.push({
        code: "duplicate_target",
        column,
        fieldId,
        message: `Field "${fieldDisplayLabel(fieldsById.get(fieldId)!)}" is mapped more than once.`,
      });
    }
    seenTargets.add(fieldId);
  }

  if (mapping.matchBy) {
    const matchField = fieldsById.get(mapping.matchBy);
    if (!matchField || matchField.is_unique !== true) {
      issues.push({
        code: "invalid_match_by",
        fieldId: mapping.matchBy,
        message: `Match field "${mapping.matchBy}" must be an editable is_unique field.`,
      });
    } else if (!seenTargets.has(matchField.id)) {
      issues.push({
        code: "invalid_match_by",
        fieldId: mapping.matchBy,
        message: `Map a source column to "${fieldDisplayLabel(matchField)}" to match existing records by it.`,
      });
    }
  }

  for (const [fieldId, valueMap] of Object.entries(mapping.enumValues ?? {})) {
    const field = fieldsById.get(fieldId);
    if (!field || field.type !== "enum") continue;
    const validOptions = new Set((field.option_set ?? []).map((opt) => opt.id));
    for (const [rawValue, targetOption] of Object.entries(valueMap)) {
      if (targetOption && !validOptions.has(targetOption)) {
        issues.push({
          code: "invalid_enum_option",
          fieldId,
          rawValue,
          message: `Mapped option "${targetOption}" is not valid for ${fieldDisplayLabel(field)}.`,
        });
      }
    }
  }

  for (const [fieldId, lookupFieldId] of Object.entries(mapping.relationLookup ?? {})) {
    const field = fieldsById.get(fieldId);
    if (!field || field.type !== "relation" || !field.target_model) continue;
    const candidates = relationLookupCandidates(field, models);
    if (!candidates.some((candidate) => candidate.id === lookupFieldId)) {
      issues.push({
        code: "invalid_relation_lookup",
        fieldId,
        message: `Lookup field "${lookupFieldId}" is not valid on target table "${field.target_model}".`,
      });
    }
  }

  return issues;
}

function coerceBooleanString(raw: string): boolean | undefined {
  const lower = raw.trim().toLowerCase();
  if (lower === "true" || lower === "yes" || lower === "1") return true;
  if (lower === "false" || lower === "no" || lower === "0") return false;
  return undefined;
}

/**
 * Deterministically transform raw source rows (from CSV or connector records)
 * into `MappedImportRow[]` using `mapping` and an optional `relationIndex`.
 */
export function applyImportMapping(input: {
  model: DataModel;
  rows: readonly Record<string, unknown>[];
  mapping: ImportMapping;
  models?: readonly DataModel[];
  relationIndex?: RelationLookupIndex;
  /**
   * When true (used by client-side pre-validation before server relation lookup),
   * non-UUID relation strings pass through without an index. Default is false so
   * direct callers fail closed rather than emitting raw names as relation IDs.
   */
  allowUnresolvedRelations?: boolean;
}): ImportTransformResult {
  const fields = editableImportFields(input.model);
  const fieldsById = new Map(fields.map((field) => [field.id, field]));
  const issues = validateImportMapping(input.model, input.mapping, { models: input.models });
  const unresolvedEnumsMap = new Map<string, Set<string>>();
  const unresolvedRelationsMap = new Map<string, Set<string>>();

  const activePairs = Object.entries(input.mapping.columns ?? {}).filter(
    ([, target]) => target !== "" && fieldsById.has(target),
  );
  const skippedColumns = Object.entries(input.mapping.columns ?? {})
    .filter(([, target]) => target === "")
    .map(([column]) => column);

  if (issues.length > 0) {
    return {
      rows: [],
      issues,
      unresolvedEnums: {},
      unresolvedRelations: {},
      skippedColumns,
    };
  }

  const transformedRows: MappedImportRow[] = [];

  for (let index = 0; index < input.rows.length; index++) {
    const sourceRow = input.rows[index]!;
    const rowNumber = index + 1;
    const values: Record<string, unknown> = {};

    for (const [column, fieldId] of activePairs) {
      const field = fieldsById.get(fieldId)!;
      if (!Object.hasOwn(sourceRow, column)) continue;
      const rawCell = sourceRow[column];
      if (rawCell === undefined || rawCell === null) continue;
      const rawText = typeof rawCell === "string" ? rawCell.trim() : String(rawCell).trim();
      if (rawText === "") continue;

      let finalValue: unknown = typeof rawCell === "string" ? rawText : rawCell;

      if (field.type === "bool" && typeof rawCell === "string") {
        const coerced = coerceBooleanString(rawText);
        if (coerced === undefined) {
          issues.push({
            code: "invalid_boolean",
            row: rowNumber,
            column,
            fieldId,
            rawValue: rawText,
            message: `Row ${rowNumber}: "${rawText}" is not a valid boolean for ${fieldDisplayLabel(field)} (use true/false or yes/no).`,
          });
          continue;
        }
        finalValue = coerced;
      } else if (field.type === "enum" && (field.option_set?.length ?? 0) > 0) {
        const fieldEnumMap = input.mapping.enumValues?.[field.id];
        const explicit =
          fieldEnumMap && Object.hasOwn(fieldEnumMap, rawText) ? fieldEnumMap[rawText] : undefined;
        if (explicit) {
          finalValue = explicit;
        } else {
          const matched = matchEnumOption(field, rawText);
          if (matched) {
            finalValue = matched;
          } else {
            if (!unresolvedEnumsMap.has(field.id)) unresolvedEnumsMap.set(field.id, new Set());
            unresolvedEnumsMap.get(field.id)!.add(rawText);
            issues.push({
              code: "unresolved_enum",
              row: rowNumber,
              column,
              fieldId,
              rawValue: rawText,
              message: `Row ${rowNumber}: "${rawText}" is not a valid option for ${fieldDisplayLabel(field)}. Map it to a schema option.`,
            });
            continue;
          }
        }
      } else if (field.type === "relation" && field.target_model && !uuidPattern.test(rawText)) {
        const lookupFieldId = input.mapping.relationLookup?.[field.id];
        if (lookupFieldId && input.relationIndex) {
          const targetModel = (input.models ?? [input.model]).find(
            (candidate) => candidate.id === field.target_model,
          );
          const lookupFieldType =
            targetModel?.fields.find((candidate) => candidate.id === lookupFieldId)?.type ?? "text";
          const byField = input.relationIndex.get(field.target_model)?.get(lookupFieldId);
          const lookupHit = byField?.get(normalizeRelationLookupKey(lookupFieldType, rawText));
          if (!lookupHit) {
            if (!unresolvedRelationsMap.has(field.id)) {
              unresolvedRelationsMap.set(field.id, new Set());
            }
            unresolvedRelationsMap.get(field.id)!.add(rawText);
            issues.push({
              code: "unresolved_relation",
              row: rowNumber,
              column,
              fieldId,
              rawValue: rawText,
              message: `Row ${rowNumber}: could not find ${field.target_model} matching "${rawText}".`,
            });
            continue;
          }
          if (lookupHit === "ambiguous") {
            if (!unresolvedRelationsMap.has(field.id)) {
              unresolvedRelationsMap.set(field.id, new Set());
            }
            unresolvedRelationsMap.get(field.id)!.add(rawText);
            issues.push({
              code: "ambiguous_relation",
              row: rowNumber,
              column,
              fieldId,
              rawValue: rawText,
              message: `Row ${rowNumber}: multiple ${field.target_model} records match "${rawText}".`,
            });
            continue;
          }
          finalValue = lookupHit;
        } else if (!input.allowUnresolvedRelations) {
          if (!unresolvedRelationsMap.has(field.id)) {
            unresolvedRelationsMap.set(field.id, new Set());
          }
          unresolvedRelationsMap.get(field.id)!.add(rawText);
          issues.push({
            code: "unresolved_relation",
            row: rowNumber,
            column,
            fieldId,
            rawValue: rawText,
            message: `Row ${rowNumber}: relation value "${rawText}" for ${fieldDisplayLabel(field)} requires a UUID or relation lookup index.`,
          });
          continue;
        }
      }

      Object.defineProperty(values, field.id, {
        value: finalValue,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }

    transformedRows.push({ values });
  }

  return {
    rows: transformedRows,
    issues,
    unresolvedEnums: Object.fromEntries(
      [...unresolvedEnumsMap.entries()].map(([fieldId, vals]) => [fieldId, [...vals]]),
    ),
    unresolvedRelations: Object.fromEntries(
      [...unresolvedRelationsMap.entries()].map(([fieldId, vals]) => [fieldId, [...vals]]),
    ),
    skippedColumns,
  };
}

/**
 * Generates a concise, host-agnostic handoff prompt for complex/pivoted/multi-sheet files
 * that are better prepared by the user's external AI agent (Claude / Codex / Cursor).
 */
export function formatAgentImportHandoff(input: {
  model: DataModel;
  fileName?: string;
  headers: readonly string[];
  sampleRows?: readonly Record<string, string>[];
}): string {
  const fields = editableImportFields(input.model).map((field) => {
    const tags: string[] = [field.type];
    if (field.required) tags.push("required");
    if (field.is_unique) tags.push("is_unique");
    if (field.type === "enum" && field.option_set?.length) {
      tags.push(`options: ${field.option_set.map((o) => o.id).join("|")}`);
    }
    return `  - ${field.id} (${tags.join(", ")})`;
  });
  const samplePreview = (input.sampleRows ?? [])
    .slice(0, 3)
    .map((row) => JSON.stringify(row))
    .join("\n");

  return [
    `Help me prepare and import ${input.fileName ? `"${input.fileName}"` : "this data file"} into the "${input.model.id}" (${input.model.name}) table.`,
    "",
    `Target fields for ${input.model.id}:`,
    ...fields,
    ...(input.headers.length ? ["", `Detected CSV columns: ${input.headers.join(", ")}`] : []),
    ...(samplePreview ? ["", "Sample rows:", samplePreview] : []),
    "",
    "Please inspect the full file, normalize/unpivot any complex columns, resolve any references or enum values, and stage the records as a draft for my review.",
  ].join("\n");
}
