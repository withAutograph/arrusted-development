import type { DataField, DataModel } from "@autograph/generated-app-runtime/data";
import { WorkSessionToolInputError } from "../labels";

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export type ImportMapping = {
  model: string;
  /** Source CSV header -> target field id ("" or omitted = ignored). */
  columns: Record<string, string>;
  /**
   * Optional source CSV header supplying per-row `$effectiveStart` (`YYYY-MM-DD`);
   * blank cells require an explicit fallback. Can reference a column also mapped in
   * `columns` (e.g. `hire_date`) or an unmapped date column.
   */
  effectiveStartColumn?: string;
  /** Existing Arrusted UUID. Never interpreted as a new record. */
  recordIdColumn?: string;
  /** Confirmed changelog with distinct dates per record. */
  history?: boolean;
  /** Use the batch `asOf` for blank cells in `effectiveStartColumn`. */
  useImportDateForBlanks?: boolean;
  /** Optional source CSV header supplying descriptive change labels for preview. */
  changeLabelColumn?: string;
  /** Optional source CSV header supplying descriptions of the effective date's origin. */
  dateSourceColumn?: string;
  /** User-chosen enum overrides only: fieldId -> { rawSourceValue -> optionId }. */
  enumValues?: Record<string, Record<string, string>>;
  /** Per-relation lookup field: scalar relation fieldId -> target model `text` field id. */
  relationLookup?: Record<string, string>;
  /** Optional `is_unique: true` field id for upsert matching. Defaults to undefined (create-only). */
  matchBy?: string;
};

export function isValidIsoDate(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(value) ||
    value.startsWith("0000-")
  ) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function missingEffectiveStartColumnIssue(
  rows: readonly Record<string, unknown>[],
  effectiveStartColumn: string | undefined,
): ImportMappingIssue | undefined {
  if (
    effectiveStartColumn &&
    rows.length > 0 &&
    !rows.some((row) => Object.hasOwn(row, effectiveStartColumn))
  ) {
    return {
      code: "invalid_effective_start",
      column: effectiveStartColumn,
      fieldId: "$effectiveStart",
      message: `Effective date column "${effectiveStartColumn}" is missing from the source data.`,
    };
  }
  return undefined;
}

export function readRowEffectiveStart(
  sourceRow: Record<string, unknown>,
  mapping: Pick<ImportMapping, "effectiveStartColumn" | "useImportDateForBlanks">,
): { effectiveStart?: string; invalid?: "blank" | "malformed" } {
  const { effectiveStartColumn, useImportDateForBlanks } = mapping;
  if (!effectiveStartColumn) return {};
  const value = Object.hasOwn(sourceRow, effectiveStartColumn)
    ? sourceRow[effectiveStartColumn]
    : undefined;
  const date = typeof value === "string" ? value.trim() : value;
  if (date === undefined || date === null || date === "") {
    return useImportDateForBlanks === true ? {} : { invalid: "blank" };
  }
  return isValidIsoDate(date) ? { effectiveStart: date } : { invalid: "malformed" };
}

export function validateImportMappingDateOptions(mapping: ImportMapping): void {
  if (mapping.history !== undefined && typeof mapping.history !== "boolean")
    throw new WorkSessionToolInputError("Invalid history option.");
  if (
    mapping.recordIdColumn !== undefined &&
    (!mapping.recordIdColumn || mapping.matchBy !== undefined)
  )
    throw new WorkSessionToolInputError(
      "Choose either a record ID column or a unique match field.",
    );
  if (
    mapping.history &&
    (!(mapping.recordIdColumn || mapping.matchBy) || !mapping.effectiveStartColumn)
  )
    throw new WorkSessionToolInputError(
      "Choose a stable key and an effective date column for history.",
    );
  for (const header of [
    "recordIdColumn",
    "effectiveStartColumn",
    "changeLabelColumn",
    "dateSourceColumn",
  ] as const) {
    if (mapping[header] !== undefined && typeof mapping[header] !== "string") {
      throw new WorkSessionToolInputError(`Invalid ${header}.`);
    }
  }
  if (
    mapping.useImportDateForBlanks !== undefined &&
    typeof mapping.useImportDateForBlanks !== "boolean"
  ) {
    throw new WorkSessionToolInputError("Invalid useImportDateForBlanks.");
  }
}

/** Connector-safe validation. Use field names and rules here, never cell values. */
export class ImportRowError extends WorkSessionToolInputError {
  constructor(
    readonly row: number,
    rule: string,
  ) {
    super(`Row ${row}: ${rule}`);
  }
}

export type ImportMappingIssue = {
  code:
    | "empty_mapping"
    | "unknown_field"
    | "duplicate_target"
    | "unresolved_enum"
    | "invalid_relation_lookup"
    | "unresolved_relation"
    | "ambiguous_relation"
    | "invalid_effective_start";
  message: string;
  row?: number;
  column?: string;
  fieldId?: string;
  rawValue?: string;
  effectiveDate?: string;
};

/**
 * Targeted relation resolution results keyed by `(targetModelId, lookupFieldId, exactTrimmedValue)`.
 * Values are a unique `record_id`, `"missing"`, or `"ambiguous"`.
 */
export type ResolvedRelationMap = ReadonlyMap<
  string,
  ReadonlyMap<string, ReadonlyMap<string, string | "missing" | "ambiguous">>
>;

export type ImportTransformResult = {
  rows: { values: Record<string, unknown>; effectiveStart?: string; recordId?: string }[];
  issues: ImportMappingIssue[];
};

export type MappingDiagnostics = {
  unresolvedEnums: Record<string, string[]>;
  relationFieldsNeedingLookup: string[];
};

function setOwnProperty<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function getOwnString(record: Record<string, string> | undefined, key: string): string | undefined {
  if (!record || !Object.hasOwn(record, key)) return undefined;
  const val = record[key];
  return typeof val === "string" ? val : undefined;
}

function normalizeToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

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

/**
 * Eligible `text` lookup fields on a scalar relation's target model.
 * Restricted to `text` in PR 1 so exact `eq` queries in `kernel_data_query`
 * never fail with Postgres type-cast errors on non-numeric/non-date CSV text.
 */
export function eligibleRelationLookupFields(
  field: DataField,
  models: readonly DataModel[],
): DataField[] {
  if (field.type !== "relation" || !field.target_model) return [];
  const target = models.find((candidate) => candidate.id === field.target_model);
  if (!target) return [];
  const textFields = target.fields.filter(
    (candidate) =>
      !candidate.aliasOf &&
      candidate.lifecycle !== "retired" &&
      candidate.storage !== "custom" &&
      candidate.type === "text",
  );
  return [...textFields].sort((left, right) => {
    const leftRank = left.id === target.display_field_id ? 0 : left.is_unique ? 1 : 2;
    const rightRank = right.id === target.display_field_id ? 0 : right.is_unique ? 1 : 2;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
}

/** Active (non-retired) enum options for a field. */
export function activeEnumOptions(field: DataField) {
  return (field.option_set ?? []).filter((opt) => opt.lifecycle !== "retired");
}

/**
 * Single source of truth for implicit enum cell resolution, shared by
 * live UI diagnostics and `applyImportMapping`.
 */
export function resolveEnumCell(
  field: DataField,
  rawValue: string,
  userOverrides?: Record<string, string>,
): string | undefined {
  const options = activeEnumOptions(field);
  if (!options.length) return undefined;
  const trimmed = rawValue.trim();
  if (!trimmed) return undefined;

  const override = getOwnString(userOverrides, trimmed);
  if (override) {
    return options.some((opt) => opt.id === override) ? override : undefined;
  }

  const optionAliases = (opt: { id: string; [key: string]: unknown }): string[] =>
    Array.isArray(opt.aliases)
      ? opt.aliases.filter((alias): alias is string => typeof alias === "string")
      : [];

  // 1. Exact option id match.
  const exactId = options.find((opt) => opt.id === trimmed);
  if (exactId) return exactId.id;

  // 2. Exact unambiguous label or alias match (preserves punctuation like "C++" vs "C#").
  const exactLabelOrAliasMatches = options.filter(
    (opt) =>
      (typeof opt.label === "string" && opt.label.trim() === trimmed) ||
      optionAliases(opt).some((alias) => alias.trim() === trimmed),
  );
  if (exactLabelOrAliasMatches.length === 1) return exactLabelOrAliasMatches[0]!.id;
  if (exactLabelOrAliasMatches.length > 1) return undefined;

  // 3. Unambiguous normalized token match across id, label, and aliases.
  const normRaw = normalizeToken(trimmed);
  if (!normRaw) return undefined;
  const fuzzyMatches = options.filter((opt) => {
    const normId = normalizeToken(opt.id);
    const label = typeof opt.label === "string" ? opt.label : "";
    const normLabel = normalizeToken(label);
    const aliasMatch = optionAliases(opt).some((alias) => {
      const normAlias = normalizeToken(alias);
      return normAlias !== "" && normAlias === normRaw;
    });
    return (
      (normId !== "" && normId === normRaw) ||
      (normLabel !== "" && normLabel === normRaw) ||
      aliasMatch
    );
  });
  return fuzzyMatches.length === 1 ? fuzzyMatches[0]!.id : undefined;
}

/**
 * Suggest an initial `ImportMapping` for a freshly uploaded CSV.
 * - 2-pass bidirectional unambiguous column auto-match (exact case-insensitive, then normalized token).
 * - Never writes `enumValues` (reserved for user overrides).
 * - Defaults `matchBy` to `undefined` ("Always create new records").
 */
export function suggestImportMapping(input: {
  model: DataModel;
  models?: readonly DataModel[];
  headers: readonly string[];
  rows: readonly Record<string, string>[];
}): ImportMapping {
  const fields = editableImportFields(input.model);
  const models = input.models ?? [input.model];
  const columns: Record<string, string> = {};
  for (const header of input.headers) {
    setOwnProperty(columns, header, "");
  }

  const assignedHeaders = new Set<string>();
  const assignedFields = new Set<string>();

  const runPass = (matchFn: (header: string, field: DataField) => boolean) => {
    const headerToFields = new Map<string, DataField[]>();
    const fieldToHeaders = new Map<string, string[]>();

    for (const header of input.headers) {
      if (assignedHeaders.has(header)) continue;
      const matches = fields.filter(
        (field) => !assignedFields.has(field.id) && matchFn(header, field),
      );
      if (matches.length === 1) {
        const field = matches[0]!;
        headerToFields.set(header, matches);
        const list = fieldToHeaders.get(field.id) ?? [];
        list.push(header);
        fieldToHeaders.set(field.id, list);
      }
    }

    // Assign only pairs that are unambiguous in BOTH directions (1 header <-> 1 field).
    for (const [header, matches] of headerToFields.entries()) {
      const field = matches[0]!;
      if ((fieldToHeaders.get(field.id)?.length ?? 0) === 1) {
        setOwnProperty(columns, header, field.id);
        assignedHeaders.add(header);
        assignedFields.add(field.id);
      }
    }
  };

  // Pass 1: exact case-insensitive match against id, name, or label.
  runPass((header, field) => {
    const lower = header.trim().toLowerCase();
    if (!lower) return false;
    return [field.id, field.name, fieldDisplayLabel(field)].some(
      (candidate) => candidate.trim().toLowerCase() === lower,
    );
  });

  // Pass 2: punctuation-stripped normalized token match.
  runPass((header, field) => {
    const norm = normalizeToken(header);
    if (!norm) return false;
    return [field.id, field.name, fieldDisplayLabel(field)].some(
      (candidate) => normalizeToken(candidate) === norm,
    );
  });

  // Default relationLookup for mapped scalar relation columns with non-UUID values.
  const fieldsById = new Map(fields.map((field) => [field.id, field]));
  const relationLookup: Record<string, string> = {};
  for (const header of input.headers) {
    const fieldId = getOwnString(columns, header);
    if (!fieldId) continue;
    const field = fieldsById.get(fieldId);
    if (!field || field.type !== "relation" || !field.target_model) continue;
    const hasNonUuid = input.rows.some((row) => {
      const raw = Object.hasOwn(row, header) ? (row[header] ?? "").trim() : "";
      return raw.length > 0 && !uuidPattern.test(raw);
    });
    if (!hasNonUuid) continue;
    const candidates = eligibleRelationLookupFields(field, models);
    if (candidates.length > 0) {
      setOwnProperty(relationLookup, field.id, candidates[0]!.id);
    }
  }

  return {
    model: input.model.id,
    columns,
    ...(Object.keys(relationLookup).length > 0 ? { relationLookup } : {}),
  };
}

/**
 * Pure live diagnostics derived from `(model, models, mapping, rows)` for `<DataImporter />`.
 */
export function inspectMappingDiagnostics(input: {
  model: DataModel;
  models?: readonly DataModel[];
  mapping: ImportMapping;
  rows: readonly Record<string, string>[];
}): MappingDiagnostics {
  const fields = editableImportFields(input.model);
  const fieldsById = new Map(fields.map((field) => [field.id, field]));
  const models = input.models ?? [input.model];
  const unresolvedEnums: Record<string, string[]> = {};
  const relationFieldsSet = new Set<string>();

  for (const [header, fieldId] of Object.entries(input.mapping.columns ?? {})) {
    if (!fieldId) continue;
    const field = fieldsById.get(fieldId);
    if (!field) continue;

    const distinctValues = [
      ...new Set(
        input.rows
          .map((row) => (Object.hasOwn(row, header) ? (row[header] ?? "").trim() : ""))
          .filter((value) => value.length > 0),
      ),
    ];

    if (field.type === "enum" && activeEnumOptions(field).length > 0) {
      // Surface both values that cannot resolve implicitly (so user picks stay visible
      // for correction) AND values whose explicit override points to an invalid/retired option.
      const fieldOverrides =
        input.mapping.enumValues && Object.hasOwn(input.mapping.enumValues, field.id)
          ? input.mapping.enumValues[field.id]
          : undefined;
      const needingOverride = distinctValues.filter(
        (raw) =>
          resolveEnumCell(field, raw) === undefined ||
          resolveEnumCell(field, raw, fieldOverrides) === undefined,
      );
      if (needingOverride.length > 0) {
        const existing = Object.hasOwn(unresolvedEnums, field.id) ? unresolvedEnums[field.id]! : [];
        setOwnProperty(unresolvedEnums, field.id, [...new Set([...existing, ...needingOverride])]);
      }
    }

    if (field.type === "relation" && field.target_model) {
      const hasNonUuid = distinctValues.some((value) => !uuidPattern.test(value));
      if (hasNonUuid && eligibleRelationLookupFields(field, models).length > 0) {
        relationFieldsSet.add(field.id);
      }
    }
  }

  return { unresolvedEnums, relationFieldsNeedingLookup: [...relationFieldsSet] };
}

/**
 * Validate mapping structure (non-empty columns, editable target fields, no duplicate
 * target mappings, eligible text relation lookup fields). Shared by `previewMappedImport`
 * (before any DB query) and `applyImportMapping`.
 */
export function validateMappingStructure(
  model: DataModel,
  models: readonly DataModel[],
  mapping: ImportMapping,
): {
  fieldsById: Map<string, DataField>;
  activePairs: [string, string][];
  issues: ImportMappingIssue[];
} {
  const fieldsById = new Map(editableImportFields(model).map((field) => [field.id, field]));
  const issues: ImportMappingIssue[] = [];
  const activePairs = Object.entries(mapping.columns ?? {}).filter(
    ([, target]) => typeof target === "string" && target !== "",
  );
  if (!activePairs.length) {
    issues.push({ code: "empty_mapping", message: "Map at least one column to a target field." });
    return { fieldsById, activePairs, issues };
  }

  const seenTargets = new Set<string>();
  for (const [column, fieldId] of activePairs) {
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

  for (const [fieldId, lookupFieldId] of Object.entries(mapping.relationLookup ?? {})) {
    if (!lookupFieldId) continue;
    const field = fieldsById.get(fieldId);
    if (!field || field.type !== "relation" || !field.target_model) continue;
    const eligible = eligibleRelationLookupFields(field, models);
    if (!eligible.some((candidate) => candidate.id === lookupFieldId)) {
      issues.push({
        code: "invalid_relation_lookup",
        fieldId,
        message: `Lookup field "${lookupFieldId}" is not an eligible text field on "${field.target_model}".`,
      });
    }
  }

  return { fieldsById, activePairs, issues };
}

/**
 * Thin deterministic row transformer. Applies column mapping, explicit enum overrides
 * + `resolveEnumCell`, and `resolvedRelations` substitution, omitting empty cells
 * while preserving non-empty text values verbatim.
 * Canonical validation (`asOf`, `requestId`, required fields, `matchBy` uniqueness,
 * cell encoding) stays in `prepareRecordImport`.
 */
export function applyImportMapping(input: {
  model: DataModel;
  models?: readonly DataModel[];
  rows: readonly Record<string, unknown>[];
  mapping: ImportMapping;
  asOf?: string;
  resolvedRelations?: ResolvedRelationMap;
  resolvedRelationsByDate?: ReadonlyMap<string, ResolvedRelationMap>;
}): ImportTransformResult {
  const models = input.models ?? [input.model];
  const { fieldsById, activePairs, issues } = validateMappingStructure(
    input.model,
    models,
    input.mapping,
  );
  if (issues.length > 0) {
    return { rows: [], issues };
  }
  const missingDateColumn = missingEffectiveStartColumnIssue(
    input.rows,
    input.mapping.effectiveStartColumn,
  );
  if (missingDateColumn) {
    return { rows: [], issues: [missingDateColumn] };
  }

  const transformedRows: ImportTransformResult["rows"] = [];

  for (let index = 0; index < input.rows.length; index++) {
    const sourceRow = input.rows[index]!;
    const rowNumber = index + 1;
    const values: Record<string, unknown> = {};
    const { effectiveStart: rowEffectiveStart, invalid } = readRowEffectiveStart(
      sourceRow,
      input.mapping,
    );
    if (invalid) {
      const column = input.mapping.effectiveStartColumn!;
      issues.push({
        code: "invalid_effective_start",
        row: rowNumber,
        column,
        fieldId: "$effectiveStart",
        message:
          invalid === "blank"
            ? `Row ${rowNumber}: fill in the effective date in "${column}" or choose to use the import date for blanks.`
            : `Row ${rowNumber}: use YYYY-MM-DD for the effective date in "${column}".`,
      });
    }
    const rowDate = invalid ? undefined : (rowEffectiveStart ?? input.asOf);
    const relationMapForRow = input.resolvedRelationsByDate
      ? rowDate !== undefined
        ? input.resolvedRelationsByDate.get(rowDate)
        : undefined
      : input.resolvedRelations;

    for (const [column, fieldId] of activePairs) {
      const field = fieldsById.get(fieldId)!;
      if (!Object.hasOwn(sourceRow, column)) continue;
      const rawCell = sourceRow[column];
      if (rawCell === undefined || rawCell === null) continue;
      const rawText = typeof rawCell === "string" ? rawCell.trim() : String(rawCell).trim();
      if (rawText === "") continue;

      let finalValue: unknown =
        typeof rawCell === "string" && field.type !== "text" && field.type !== "markdown"
          ? rawText
          : rawCell;

      if (field.type === "enum" && (field.option_set?.length ?? 0) > 0) {
        const resolved = resolveEnumCell(field, rawText, input.mapping.enumValues?.[field.id]);
        if (!resolved) {
          issues.push({
            code: "unresolved_enum",
            row: rowNumber,
            column,
            fieldId,
            rawValue: rawText,
            message: `Row ${rowNumber}: "${rawText}" is not a valid option for ${fieldDisplayLabel(field)}.`,
          });
          continue;
        }
        finalValue = resolved;
      } else if (field.type === "relation" && field.target_model && !uuidPattern.test(rawText)) {
        if (invalid) {
          continue;
        }
        const lookupFieldId = getOwnString(input.mapping.relationLookup, field.id);
        const lookupTarget = models.find((candidate) => candidate.id === field.target_model);
        const lookupField = lookupTarget?.fields.find(
          (candidate) => candidate.id === lookupFieldId,
        );
        const lookupLabel = lookupField ? fieldDisplayLabel(lookupField) : (lookupFieldId ?? "ID");
        const hit =
          lookupFieldId && relationMapForRow
            ? relationMapForRow.get(field.target_model)?.get(lookupFieldId)?.get(rawText)
            : undefined;

        const issueEffectiveDate = input.mapping.effectiveStartColumn ? rowDate : undefined;
        const dateSuffix = issueEffectiveDate ? ` as of ${issueEffectiveDate}` : "";
        if (!hit || hit === "missing") {
          issues.push({
            code: "unresolved_relation",
            row: rowNumber,
            column,
            fieldId,
            rawValue: rawText,
            ...(issueEffectiveDate ? { effectiveDate: issueEffectiveDate } : {}),
            message: `Row ${rowNumber}: ${fieldDisplayLabel(field)}: no visible record with ${lookupLabel} = "${rawText}"${dateSuffix}.`,
          });
          continue;
        }
        if (hit === "ambiguous") {
          issues.push({
            code: "ambiguous_relation",
            row: rowNumber,
            column,
            fieldId,
            rawValue: rawText,
            ...(issueEffectiveDate ? { effectiveDate: issueEffectiveDate } : {}),
            message: `Row ${rowNumber}: ${fieldDisplayLabel(field)}: multiple visible records have ${lookupLabel} = "${rawText}"${dateSuffix}.`,
          });
          continue;
        }
        finalValue = hit;
      }

      setOwnProperty(values, field.id, finalValue);
    }

    const idColumn = input.mapping.recordIdColumn;
    const id = idColumn && Object.hasOwn(sourceRow, idColumn) ? sourceRow[idColumn] : undefined;
    if (idColumn && (typeof id !== "string" || !uuidPattern.test(id.trim())))
      throw new ImportRowError(rowNumber, "choose an existing Arrusted record ID.");
    transformedRows.push({
      ...(typeof id === "string" ? { recordId: id.trim() } : {}),
      values,
      ...(rowEffectiveStart !== undefined || (input.mapping.history && rowDate)
        ? { effectiveStart: rowDate }
        : {}),
    });
  }

  return { rows: transformedRows, issues };
}
