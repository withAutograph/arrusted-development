import type { DataContext, DataDefinition } from "@autograph/generated-app-runtime/data";
import { WorkSessionToolInputError } from "../labels";
import { applyRecordImport } from "../records";
import { maxImportRows } from "./csv";
import { uuidPattern, type ImportMapping, type ImportMappingIssue } from "./mapping";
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
      const raw = record[key];
      if (raw === undefined || raw === null) continue;
      const text =
        typeof raw === "string"
          ? raw.trim()
          : typeof raw === "object"
            ? JSON.stringify(raw).trim()
            : String(raw).trim();
      if (text !== "") {
        unmapped.add(key);
        rowIndices.add(idx);
      }
    }
  }
  return { unmappedColumns: [...unmapped], rowIndices };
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
  if (!definition.models.some((candidate) => candidate.id === input.table)) {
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
  if (
    new TextEncoder().encode(
      JSON.stringify({ mapping: input.mapping, rows: input.records, asOf, mode }),
    ).length > maxImportPayloadBytes
  ) {
    throw new WorkSessionToolInputError("Import exceeds 768 KiB.");
  }
  const strictHeaders = input.strictHeaders ?? true;

  // Check for unmapped new columns BEFORE previewMappedImport so a renamed required/matchBy
  // column surfaces cleanly as needs_mapping rather than throwing a validation error.
  const unmappedCheck = strictHeaders
    ? findUnmappedColumns(input.records, input.mapping)
    : { unmappedColumns: [] as string[], rowIndices: new Set<number>() };

  if (unmappedCheck.unmappedColumns.length > 0) {
    const { headers, sampleRows } = toSampleStringRows(input.records, unmappedCheck.rowIndices);
    return {
      status: "needs_mapping",
      table: input.table,
      source: input.source,
      reasons: [
        `New unmapped source columns detected: ${unmappedCheck.unmappedColumns.join(", ")}.`,
      ],
      issues: [],
      unmappedColumns: unmappedCheck.unmappedColumns,
      sampleRows,
      headers,
      mapping: input.mapping,
    };
  }

  const previewResult = await previewMappedImport(definition, context, {
    mapping: input.mapping,
    rows: input.records,
    asOf,
    mode,
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
  });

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
