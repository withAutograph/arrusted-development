import { todayEffectiveDate } from "@autograph/generated-app-runtime/calendar";
import type { DataContext, DataDefinition } from "@autograph/generated-app-runtime/data";
import { WorkSessionToolInputError } from "../labels";
import { applyRecordImport, ImportVersionUnavailable } from "../records";
import {
  editableImportFields,
  ImportRowError,
  isValidIsoDate,
  uuidPattern,
  validateImportMappingDateOptions,
  type ImportMapping,
  type ImportMappingIssue,
} from "./mapping";
import { previewMappedImport } from "./server";

export type ImportRecordsInput = {
  /** Target model id in the compiled schema (e.g. `"contact"`). */
  table: string;
  /** Logical source identifier (e.g. `"stripe_customers"`, `"monthly_payroll_csv"`). */
  source: string;
  /** Raw source records. Larger submissions may take longer or time out. */
  records: readonly Record<string, unknown>[];
  /** Saved or proposed `ImportMapping` for `table`. */
  mapping: ImportMapping;
  /** Effective date (`YYYY-MM-DD`). Defaults to the workspace day, or UTC if unconfigured. */
  asOf?: string;
  /** Commit mode. Defaults to `"mainline"` for automated syncs. */
  mode?: "mainline" | "draft";
  /** App-configured change type for the kernel's agent_writes.allow_mainline policy. */
  changeTypeId?: string;
  /** Optional delivery UUID. Retrying this helper repeats preview and can change the request. */
  requestId?: string;
  /**
   * When `true` (default), incoming non-empty keys must be listed in `mapping.columns`
   * or configured as date or description headers. New keys trigger `status: "needs_mapping"`.
   * Explicitly ignored columns should be listed with `""` in `mapping.columns`.
   */
  strictHeaders?: boolean;
};

export type ImportRecordsNeedsMapping = {
  status: "needs_mapping";
  table: string;
  source: string;
  /** Human-readable summary of why the sync paused for mapping review. */
  reasons: string[];
  issues: Pick<ImportMappingIssue, "code" | "row" | "column" | "fieldId">[];
  /** Newly observed source keys absent from `mapping.columns`. */
  unmappedColumns: string[];
  /** One-based source rows, empty for batch-level issues. */
  rowNumbers: number[];
};

export type ImportRecordsImported = {
  status: "imported";
  /** Original destination, even if a draft is later approved. */
  mode: "draft" | "mainline";
  table: string;
  source: string;
  count: number;
  changeSetId: number | string;
  requestId: string;
  schemaRevisionId: string;
};

export type ImportRecordsResult =
  | ImportRecordsImported
  | ImportRecordsNeedsMapping
  | { status: "unchanged"; table: string; source: string; count: 0 };

const maxImportPayloadBytes = 768 * 1024;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cellToTrimmedString(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw === "string") return raw.trim();
  if (typeof raw === "object") return JSON.stringify(raw).trim();
  return String(raw).trim();
}

function findUnmappedColumns(
  records: readonly Record<string, unknown>[],
  mapping: ImportMapping,
): { unmappedColumns: string[]; rowNumbers: Set<number> } {
  const unmapped = new Set<string>();
  const rowNumbers = new Set<number>();
  const knownColumns = mapping.columns ?? {};
  const additionalHeaders = new Set(
    [
      mapping.recordIdColumn,
      mapping.effectiveStartColumn,
      mapping.changeLabelColumn,
      mapping.dateSourceColumn,
    ].filter(Boolean),
  );
  for (let idx = 0; idx < records.length; idx++) {
    const record = records[idx]!;
    for (const key of Object.keys(record)) {
      if (Object.hasOwn(knownColumns, key) || additionalHeaders.has(key)) continue;
      if (cellToTrimmedString(record[key]) !== "") {
        unmapped.add(key);
        rowNumbers.add(idx + 1);
      }
    }
  }
  return { unmappedColumns: [...unmapped], rowNumbers };
}

function findMissingColumnAndMatchDrift(
  model: DataDefinition["models"][number],
  records: readonly Record<string, unknown>[],
  mapping: ImportMapping,
): { reasons: string[]; rowNumbers: number[] } {
  const reasons: string[] = [];
  const rowNumbers: number[] = [];
  const fieldsById = new Map(editableImportFields(model).map((field) => [field.id, field]));
  const presentHeaders = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(record)) presentHeaders.add(key);
  }

  const columnsByFieldId = new Map<string, string>();
  for (const [col, fieldId] of Object.entries(mapping.columns ?? {})) {
    if (typeof fieldId === "string" && fieldId && !columnsByFieldId.has(fieldId)) {
      columnsByFieldId.set(fieldId, col);
    }
  }

  if (mapping.effectiveStartColumn && !presentHeaders.has(mapping.effectiveStartColumn)) {
    reasons.push(
      `Mapped effective date column "${mapping.effectiveStartColumn}" is missing from the incoming batch.`,
    );
  }

  if (mapping.matchBy) {
    const matchField = fieldsById.get(mapping.matchBy);
    if (!matchField || matchField.is_unique !== true) {
      reasons.push(
        matchField
          ? `Match field "${matchField.id}" is no longer unique on ${model.name}.`
          : `Choose a unique editable match field on ${model.name}.`,
      );
    } else {
      const matchColumn = columnsByFieldId.get(mapping.matchBy);
      if (!matchColumn) {
        reasons.push(`Match field "${matchField.name}" is not mapped to any source column.`);
      } else if (!presentHeaders.has(matchColumn)) {
        reasons.push(
          `Mapped match column "${matchColumn}" (${matchField.name}) is missing from the incoming batch.`,
        );
      } else {
        for (let idx = 0; idx < records.length; idx++) {
          const record = records[idx]!;
          const raw = Object.hasOwn(record, matchColumn) ? record[matchColumn] : undefined;
          if (cellToTrimmedString(raw) === "") {
            rowNumbers.push(idx + 1);
          }
        }
        if (rowNumbers.length > 0) {
          const previewList = rowNumbers.slice(0, 5).join(", ");
          const suffix = rowNumbers.length > 5 ? ` (+${rowNumbers.length - 5} more)` : "";
          reasons.push(
            `Mapped match column "${matchColumn}" (${matchField.name}) is blank on row(s) ${previewList}${suffix}.`,
          );
        }
      }
    }
  }

  if (!mapping.matchBy && !mapping.recordIdColumn) {
    for (const [col, fieldId] of Object.entries(mapping.columns ?? {})) {
      if (typeof fieldId !== "string" || !fieldId) continue;
      const field = fieldsById.get(fieldId);
      if (field?.required === true && !presentHeaders.has(col)) {
        reasons.push(
          `Mapped required column "${col}" (${field.name}) is missing from the incoming batch.`,
        );
      }
    }
  }

  return { reasons, rowNumbers };
}

/**
 * One-shot import. For retryable jobs, persist previewMappedImport's resolved
 * input, revision and save options before dispatch and replay with applyRecordImport.
 *
 * Reuses the exact same `ImportMapping` and `previewMappedImport` pipeline as CSV uploads:
 * - Valid mappings commit automatically via `applyRecordImport`.
 * - Unmapped new fields, unknown enum values, missing/ambiguous relations, or schema drift
 *   return diagnostics without copying source cells or the saved mapping.
 */
export async function importRecords(
  definition: DataDefinition,
  context: DataContext,
  input: ImportRecordsInput,
): Promise<ImportRecordsResult> {
  if (!input || typeof input.table !== "string" || !input.table.trim()) {
    throw new WorkSessionToolInputError("Specify a target table.");
  }
  if (typeof input.source !== "string" || !input.source.trim()) {
    throw new WorkSessionToolInputError("Specify an import source identifier.");
  }
  if (!isPlainRecord(input.mapping) || input.mapping.model !== input.table) {
    throw new WorkSessionToolInputError(
      `Mapping model "${input.mapping?.model ?? ""}" does not match target table "${input.table}".`,
    );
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
  validateImportMappingDateOptions(input.mapping);
  const model = definition.models.find((candidate) => candidate.id === input.table);
  if (!model) {
    throw new WorkSessionToolInputError(`Unknown model "${input.table}".`);
  }
  if (input.requestId !== undefined && !uuidPattern.test(input.requestId)) {
    throw new WorkSessionToolInputError("requestId must be a valid UUID.");
  }
  if (
    !Array.isArray(input.records) ||
    input.records.length < 1 ||
    input.records.some((row) => !isPlainRecord(row))
  ) {
    throw new WorkSessionToolInputError("Include at least one valid row.");
  }

  const asOf = input.asOf ?? todayEffectiveDate(definition.defaultTimeZone ?? "UTC");
  if (!isValidIsoDate(asOf)) {
    throw new WorkSessionToolInputError("Choose a valid effective date (YYYY-MM-DD).");
  }
  const mode = input.mode ?? "mainline";
  if (mode !== "mainline" && mode !== "draft") {
    throw new WorkSessionToolInputError("Choose how to save the records.");
  }
  const changeTypeId = input.changeTypeId;
  if (changeTypeId !== undefined && (typeof changeTypeId !== "string" || !changeTypeId.trim())) {
    throw new WorkSessionToolInputError("changeTypeId must be a non-empty string.");
  }
  const previewPayload = {
    mapping: input.mapping,
    rows: input.records,
    ...(changeTypeId === undefined ? {} : { changeTypeId }),
    asOf,
    mode,
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
  };
  let serializedPayload: string;
  try {
    serializedPayload = JSON.stringify(previewPayload);
  } catch {
    throw new WorkSessionToolInputError("Import records must be JSON-serializable.");
  }
  if (new TextEncoder().encode(serializedPayload).length > maxImportPayloadBytes) {
    throw new WorkSessionToolInputError("Import exceeds 768 KiB.");
  }
  const strictHeaders = input.strictHeaders ?? true;

  // Check for unmapped new columns and disappeared/blank required or matchBy columns
  // BEFORE previewMappedImport so schema/source drift surfaces cleanly as needs_mapping.
  const unmappedCheck = strictHeaders
    ? findUnmappedColumns(input.records, input.mapping)
    : { unmappedColumns: [] as string[], rowNumbers: new Set<number>() };
  const driftCheck = findMissingColumnAndMatchDrift(model, input.records, input.mapping);

  if (unmappedCheck.unmappedColumns.length > 0 || driftCheck.reasons.length > 0) {
    const reasons: string[] = [];
    if (unmappedCheck.unmappedColumns.length > 0) {
      reasons.push(
        `New unmapped source columns detected: ${unmappedCheck.unmappedColumns.join(", ")}.`,
      );
    }
    reasons.push(...driftCheck.reasons);
    return {
      status: "needs_mapping",
      table: input.table,
      source: input.source,
      reasons,
      issues: [],
      unmappedColumns: unmappedCheck.unmappedColumns,
      rowNumbers: [...new Set([...unmappedCheck.rowNumbers, ...driftCheck.rowNumbers])].sort(
        (a, b) => a - b,
      ),
    };
  }

  let previewResult: Awaited<ReturnType<typeof previewMappedImport>>;
  try {
    previewResult = await previewMappedImport(definition, context, previewPayload);
  } catch (error) {
    if (error instanceof ImportVersionUnavailable) throw error;
    if (error instanceof WorkSessionToolInputError) {
      // Only structured row errors are safe to include in connector logs.
      const issue = error instanceof ImportRowError ? error : undefined;
      return {
        status: "needs_mapping",
        table: input.table,
        source: input.source,
        reasons: [
          issue?.message ??
            "Open the original batch in the mapper to check field types, required fields and matching rules.",
        ],
        issues: [],
        unmappedColumns: [],
        rowNumbers: issue ? [issue.row] : [],
      };
    }
    throw error;
  }

  if (!previewResult.ok) {
    // Interactive mapping issues include raw cells in both rawValue and message.
    const issues = previewResult.transform.issues.map(({ code, row, column, fieldId }) => ({
      code,
      row,
      column,
      // An unknown target is arbitrary mapping input, not a schema identifier.
      fieldId: code === "unknown_field" ? undefined : fieldId,
    }));
    return {
      status: "needs_mapping",
      table: input.table,
      source: input.source,
      reasons: [...new Set(issues.map(({ code }) => code.replaceAll("_", " ")))],
      issues,
      unmappedColumns: [],
      rowNumbers: [...new Set(issues.flatMap(({ row }) => (row === undefined ? [] : [row])))],
    };
  }

  if (!previewResult.preview.count)
    return { status: "unchanged", table: input.table, source: input.source, count: 0 };
  const receipt = await applyRecordImport(definition, context, previewResult.preview.input, {
    mode,
    schemaRevisionId: previewResult.preview.schemaRevisionId,
    ...(changeTypeId === undefined ? {} : { changeTypeId }),
  });

  return {
    status: "imported",
    mode,
    table: input.table,
    source: input.source,
    count: receipt.count,
    changeSetId: receipt.changeSetId,
    requestId: previewResult.preview.input.requestId,
    schemaRevisionId: previewResult.preview.schemaRevisionId,
  };
}
