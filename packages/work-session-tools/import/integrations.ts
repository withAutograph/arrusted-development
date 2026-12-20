import type { DataContext, DataDefinition } from "@autograph/generated-app-runtime/data";
import { WorkSessionToolInputError } from "../labels";
import { applyRecordImport } from "../records";
import { maxImportRows } from "./csv";
import {
  editableImportFields,
  uuidPattern,
  type ImportMapping,
  type ImportMappingIssue,
} from "./mapping";
import { previewMappedImport } from "./server";

export type ImportRecordsInput = {
  /** Target model id in the compiled schema (e.g. `"contact"`). */
  table: string;
  /** Logical source identifier (e.g. `"stripe_customers"`, `"monthly_payroll_csv"`). */
  source: string;
  /** Raw source records (1..100 per batch). */
  records: readonly Record<string, unknown>[];
  /** Saved or proposed `ImportMapping` for `table`. */
  mapping: ImportMapping;
  /** Effective date (`YYYY-MM-DD`). Defaults to today UTC. */
  asOf?: string;
  /** Commit mode. Defaults to `"mainline"` for automated syncs. */
  mode?: "mainline" | "draft";
  /** App-configured change type for the kernel's agent_writes.allow_mainline policy. */
  changeTypeId?: string;
  /** Optional deterministic UUID for idempotent webhook/cron retries. */
  requestId?: string;
  /**
   * When `true` (default), incoming non-empty keys absent from `mapping.columns`
   * trigger `status: "needs_mapping"` drift instead of being silently ignored.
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
  issues: ImportMappingIssue[];
  /** Newly observed source keys absent from `mapping.columns`. */
  unmappedColumns: string[];
  /** Up to 10 sample rows (stringified, prioritizing drifted rows) ready for `<DataImporter initialSource={...} />`. */
  sampleRows: Record<string, string>[];
  headers: string[];
  mapping: ImportMapping;
};

export type ImportRecordsImported = {
  status: "imported";
  table: string;
  source: string;
  count: number;
  changeSetId: number | string;
  requestId: string;
  schemaRevisionId: string;
};

export type ImportRecordsResult = ImportRecordsImported | ImportRecordsNeedsMapping;

const maxImportPayloadBytes = 768 * 1024;

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function toSampleStringRows(
  records: readonly Record<string, unknown>[],
  priorityIndices: ReadonlySet<number>,
): {
  headers: string[];
  sampleRows: Record<string, string>[];
} {
  // Scan all records (bounded by maxImportRows = 100) so headers from row 11+ are never omitted.
  const headerSet = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(record)) headerSet.add(key);
  }
  const headers = [...headerSet];

  // Prioritize rows carrying drift issues or unmapped columns so the user can always resolve them.
  const chosenIndices: number[] = [];
  const chosenSet = new Set<number>();
  for (const idx of priorityIndices) {
    if (idx >= 0 && idx < records.length && !chosenSet.has(idx)) {
      chosenIndices.push(idx);
      chosenSet.add(idx);
      if (chosenIndices.length === 10) break;
    }
  }
  for (let idx = 0; idx < records.length && chosenIndices.length < 10; idx++) {
    if (!chosenSet.has(idx)) {
      chosenIndices.push(idx);
      chosenSet.add(idx);
    }
  }

  const sampleRows = chosenIndices.map((idx) => {
    const record = records[idx]!;
    const out: Record<string, string> = {};
    for (const header of headers) {
      const raw = Object.hasOwn(record, header) ? record[header] : undefined;
      const value =
        raw === undefined || raw === null
          ? ""
          : typeof raw === "string"
            ? raw
            : typeof raw === "object"
              ? JSON.stringify(raw)
              : String(raw);
      Object.defineProperty(out, header, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return out;
  });
  return { headers, sampleRows };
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
): { unmappedColumns: string[]; rowIndices: Set<number> } {
  const unmapped = new Set<string>();
  const rowIndices = new Set<number>();
  const knownColumns = mapping.columns ?? {};
  for (let idx = 0; idx < records.length; idx++) {
    const record = records[idx]!;
    for (const key of Object.keys(record)) {
      if (Object.hasOwn(knownColumns, key)) continue;
      if (cellToTrimmedString(record[key]) !== "") {
        unmapped.add(key);
        rowIndices.add(idx);
      }
    }
  }
  return { unmappedColumns: [...unmapped], rowIndices };
}

function findMissingColumnAndMatchDrift(
  model: DataDefinition["models"][number],
  records: readonly Record<string, unknown>[],
  mapping: ImportMapping,
): { reasons: string[]; rowIndices: Set<number> } {
  const reasons: string[] = [];
  const rowIndices = new Set<number>();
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

  if (mapping.matchBy) {
    const matchField = fieldsById.get(mapping.matchBy);
    if (!matchField || matchField.is_unique !== true) {
      reasons.push(
        `Match field "${mapping.matchBy}" is no longer a unique editable field on ${model.name}.`,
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
        const blankRows: number[] = [];
        for (let idx = 0; idx < records.length; idx++) {
          const record = records[idx]!;
          const raw = Object.hasOwn(record, matchColumn) ? record[matchColumn] : undefined;
          if (cellToTrimmedString(raw) === "") {
            rowIndices.add(idx);
            blankRows.push(idx + 1);
          }
        }
        if (blankRows.length > 0) {
          const previewList = blankRows.slice(0, 5).join(", ");
          const suffix = blankRows.length > 5 ? ` (+${blankRows.length - 5} more)` : "";
          reasons.push(
            `Mapped match column "${matchColumn}" (${matchField.name}) is blank on row(s) ${previewList}${suffix}.`,
          );
        }
      }
    }
  }

  if (!mapping.matchBy) {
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

  return { reasons, rowIndices };
}

/**
 * Provider-neutral server helper for recurring syncs, webhooks, and cron jobs.
 *
 * Reuses the exact same `ImportMapping` and `previewMappedImport` pipeline as CSV uploads:
 * - Valid mappings commit automatically via `applyRecordImport` (idempotent on `requestId`).
 * - Unmapped new fields, unknown enum values, missing/ambiguous relations, or schema drift
 *   return `{ status: "needs_mapping", ... }` with `sampleRows` ready to open in `<DataImporter />`
 *   instead of failing silently.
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
    input.records.length > maxImportRows ||
    input.records.some((row) => !isPlainRecord(row))
  ) {
    throw new WorkSessionToolInputError(`Import between 1 and ${maxImportRows} valid rows.`);
  }

  const asOf = input.asOf ?? new Date().toISOString().slice(0, 10);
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
    : { unmappedColumns: [] as string[], rowIndices: new Set<number>() };
  const driftCheck = findMissingColumnAndMatchDrift(model, input.records, input.mapping);

  if (unmappedCheck.unmappedColumns.length > 0 || driftCheck.reasons.length > 0) {
    const priorityIndices = new Set<number>([
      ...unmappedCheck.rowIndices,
      ...driftCheck.rowIndices,
    ]);
    const reasons: string[] = [];
    if (unmappedCheck.unmappedColumns.length > 0) {
      reasons.push(
        `New unmapped source columns detected: ${unmappedCheck.unmappedColumns.join(", ")}.`,
      );
    }
    reasons.push(...driftCheck.reasons);
    const { headers, sampleRows } = toSampleStringRows(input.records, priorityIndices);
    return {
      status: "needs_mapping",
      table: input.table,
      source: input.source,
      reasons,
      issues: [],
      unmappedColumns: unmappedCheck.unmappedColumns,
      sampleRows,
      headers,
      mapping: input.mapping,
    };
  }

  let previewResult: Awaited<ReturnType<typeof previewMappedImport>>;
  try {
    previewResult = await previewMappedImport(definition, context, previewPayload);
  } catch (error) {
    // Caller/shape errors were validated above, so any WorkSessionToolInputError from
    // previewMappedImport represents row/mapping drift (e.g. blank required cell on create).
    if (error instanceof WorkSessionToolInputError) {
      const priorityIndices = new Set<number>();
      for (const match of error.message.matchAll(/\b[Rr]ow\s+(\d+)\b/gu)) {
        const rowNum = Number(match[1]);
        if (Number.isInteger(rowNum) && rowNum >= 1) {
          priorityIndices.add(rowNum - 1);
        }
      }
      const { headers, sampleRows } = toSampleStringRows(input.records, priorityIndices);
      return {
        status: "needs_mapping",
        table: input.table,
        source: input.source,
        reasons: [error.message],
        issues: [],
        unmappedColumns: [],
        sampleRows,
        headers,
        mapping: input.mapping,
      };
    }
    throw error;
  }

  if (!previewResult.ok) {
    const issues = previewResult.transform.issues;
    const priorityIndices = new Set<number>();
    for (const issue of issues) {
      if (typeof issue.row === "number" && issue.row >= 1) {
        priorityIndices.add(issue.row - 1);
      }
    }
    const { headers, sampleRows } = toSampleStringRows(input.records, priorityIndices);
    return {
      status: "needs_mapping",
      table: input.table,
      source: input.source,
      reasons: issues.map((issue) => issue.message),
      issues,
      unmappedColumns: [],
      sampleRows,
      headers,
      mapping: input.mapping,
    };
  }

  const receipt = await applyRecordImport(definition, context, previewResult.preview.input, {
    mode,
    schemaRevisionId: previewResult.preview.schemaRevisionId,
    ...(changeTypeId === undefined ? {} : { changeTypeId }),
  });

  return {
    status: "imported",
    table: input.table,
    source: input.source,
    count: receipt.count,
    changeSetId: receipt.changeSetId,
    requestId: previewResult.preview.input.requestId,
    schemaRevisionId: previewResult.preview.schemaRevisionId,
  };
}
