import { inferCsvDelimiter, parseCsv, type CsvParseResult } from "../../engines/csv-parser/index";

/** Deterministic CSV entry, shared by the browser and MCP. Empty cells are omitted. */
export type MappedImportRow = { values: Record<string, unknown> };
/** CSV parser resource guard, independent of the recommended submission size. */
export const maxImportRows = 10_000;
export const recommendedImportRows = 500;
export const largeImportWarning = `Imports over ${recommendedImportRows} records may take longer or time out. You can still submit everything together.`;
export const maxImportBytes = 512 * 1024;

export function readImportCsv(csv: string): CsvParseResult {
  if (typeof csv !== "string" || new TextEncoder().encode(csv).length > maxImportBytes) {
    throw new Error("Choose a CSV file no larger than 512 KiB.");
  }
  const parsed = parseCsv(csv, {
    delimiter: inferCsvDelimiter(csv, { maxRows: 25 }),
    maxRows: maxImportRows,
  });
  if (parsed.errors.length) {
    throw new Error(parsed.errors.map((error) => error.message).join("; "));
  }
  if (!parsed.rows.length) {
    throw new Error("Include at least one data row.");
  }
  if (parsed.renamedHeaders.length) {
    throw new Error("CSV column headings must be unique. Rename duplicate headings first.");
  }
  return parsed;
}

/** A source column maps to a public field name or id. */
export function mapImportCsv(csv: string, mapping: Record<string, string>): MappedImportRow[] {
  const parsed = readImportCsv(csv);
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
    throw new Error("Choose a column mapping.");
  }
  const targets = Object.entries(mapping).filter(([, target]) => target !== "");
  if (!targets.length) throw new Error("Map at least one column.");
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
