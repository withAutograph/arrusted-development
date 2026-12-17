import {
  inferCsvDelimiter,
  parseCsv,
  type CsvParseResult,
} from "../../../../engines/csv-parser/index";

export const maxImportRows = 100;
export const maxImportBytes = 512 * 1024;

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
