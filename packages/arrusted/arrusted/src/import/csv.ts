import {
  inferCsvDelimiter,
  parseCsv,
  profileCsvParseResult,
  type CsvParseResult,
  type CsvProfile,
} from "../../../../engines/csv-parser/index";

/** Deterministic CSV entry, shared by the browser, server, CLI, and MCP. Empty cells are omitted. */
export type MappedImportRow = { values: Record<string, unknown> };

export const maxImportRows = 100;
export const maxImportBytes = 512 * 1024;

export function normalizeImportToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Deterministic, order-independent header fingerprint used to recall saved
 * `ImportMapping` records on repeat uploads from the same source.
 */
export function fingerprintHeaders(headers: readonly string[]): string {
  const normalized = headers
    .map((header) => header.trim().toLowerCase().replace(/\s+/gu, " "))
    .filter((header) => header.length > 0)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return `v1:${normalized.join("|")}`;
}

export function readImportCsv(csv: string): CsvParseResult {
  if (typeof csv !== "string" || new TextEncoder().encode(csv).length > maxImportBytes) {
    throw new Error("Choose a CSV file no larger than 512 KiB.");
  }
  const parsed = parseCsv(csv, {
    delimiter: inferCsvDelimiter(csv, { maxRows: 25 }),
    maxRows: maxImportRows + 1,
  });
  if (parsed.errors.length) {
    throw new Error(parsed.errors.map((error) => error.message).join("; "));
  }
  if (!parsed.rows.length || parsed.rows.length > maxImportRows) {
    throw new Error(`Import between 1 and ${maxImportRows} rows at a time.`);
  }
  if (parsed.renamedHeaders.length) {
    throw new Error("CSV column headings must be unique. Rename duplicate headings first.");
  }
  return parsed;
}

export function profileImportCsv(
  csv: string,
  options: { sampleRowLimit?: number; sampleValueLimit?: number } = {},
): { parsed: CsvParseResult; profile: CsvProfile; headerFingerprint: string } {
  const parsed = readImportCsv(csv);
  const profile = profileCsvParseResult(parsed, {
    sampleRowLimit: options.sampleRowLimit ?? 5,
    sampleValueLimit: options.sampleValueLimit ?? 3,
  });
  return {
    parsed,
    profile,
    headerFingerprint: fingerprintHeaders(parsed.headers),
  };
}

/** Simple 1:1 source column -> public field name or id mapper. */
export function mapImportCsv(csv: string, mapping: Record<string, string>): MappedImportRow[] {
  const parsed = readImportCsv(csv);
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
    throw new Error("Choose a column mapping.");
  }
  const targets = Object.entries(mapping).filter(([, target]) => target !== "");
  if (!targets.length) {
    throw new Error("Map at least one column.");
  }
  if (
    targets.some(
      ([source, target]) => !parsed.headers.includes(source) || typeof target !== "string",
    )
  ) {
    throw new Error("Unknown CSV column mapping.");
  }
  if (new Set(targets.map(([, target]) => target)).size !== targets.length) {
    throw new Error("Map each destination field only once.");
  }
  return parsed.rows.map((source) => {
    const row: MappedImportRow = { values: {} };
    for (const [column, target] of targets) {
      const value = source[column] ?? "";
      if (value !== "") {
        Object.defineProperty(row.values, target, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
    return row;
  });
}
