import type { DataSession } from "@autograph/generated-app-runtime/data";
import type { FieldValue } from "../../contracts/index";

// Leave room for a sentinel match below the kernel's 100-row query limit.
const matchBatchSize = 50;

/**
 * Canonicalizes a plain finite decimal string (`[+-]?digits(.digits)?`) so
 * equivalent PostgreSQL `numeric` spellings (`"12"`, `"+012.00"`, `"-0.0"`)
 * map to one key (`"12"`, `"0"`). Exotic forms (exponents, underscores,
 * non-numeric strings) return `null` so callers fall back to exact SQL `eq`.
 */
export function normalizePlainDecimal(value: string): string | null {
  if (!/^[+-]?\d+(?:\.\d+)?$/u.test(value)) return null;
  const negative = value.startsWith("-");
  const unsigned = value[0] === "+" || value[0] === "-" ? value.slice(1) : value;
  const [rawInt = "0", rawFrac = ""] = unsigned.split(".");
  let intStart = 0;
  while (intStart < rawInt.length - 1 && rawInt.charCodeAt(intStart) === 48) intStart++;
  let fracEnd = rawFrac.length;
  while (fracEnd > 0 && rawFrac.charCodeAt(fracEnd - 1) === 48) fracEnd--;
  const intPart = rawInt.slice(intStart);
  const fracPart = rawFrac.slice(0, fracEnd);
  if (intPart === "0" && fracPart === "") return "0";
  const sign = negative ? "-" : "";
  return fracPart === "" ? `${sign}${intPart}` : `${sign}${intPart}.${fracPart}`;
}

export function batchMatchKey(fieldType: string, value: string | boolean): string | null {
  if (typeof value !== "string") return null;
  if (fieldType === "text") return value;
  if (fieldType === "number") return normalizePlainDecimal(value);
  return null;
}

export async function readExactMatches(
  db: DataSession,
  query: Record<string, unknown>,
  fieldId: string,
  value: string | boolean,
): Promise<string[]> {
  const rows = (await db.call("kernel_data_query", {
    ...query,
    where: [{ field: fieldId, op: "eq", value }],
    select: ["$id"],
    limit: 2,
  })) as { record_id: string }[];
  return rows.map(({ record_id }) => record_id);
}

/**
 * A missing map entry means to use the exact lookup. An empty array means no matches.
 * Keys in the returned map are normalized via `batchMatchKey(fieldType, key)`.
 */
export async function readUniqueMatches(
  db: DataSession,
  query: Record<string, unknown>,
  fieldId: string,
  keys: readonly string[],
  fieldType: "text" | "number" = "text",
): Promise<Map<string, string[]>> {
  const uniqueNormalized = new Map<string, string>();
  for (const raw of keys) {
    const canonical = batchMatchKey(fieldType, raw);
    if (canonical !== null && !uniqueNormalized.has(canonical)) {
      uniqueNormalized.set(canonical, raw);
    }
  }
  const canonicalKeys = [...uniqueNormalized.keys()];
  const matches = new Map<string, string[]>();
  for (let start = 0; start < canonicalKeys.length; start += matchBatchSize) {
    const batch = canonicalKeys.slice(start, start + matchBatchSize);
    const limit = batch.length + 1;
    const rows = (await db.call("kernel_data_query", {
      ...query,
      where: [{ field: fieldId, op: "in", value: batch }],
      select: ["$id", fieldId],
      limit,
    })) as { record_id: string; values?: Record<string, FieldValue> }[];
    // A historical key can have several matches. Never treat a truncated result as a miss.
    if (rows.length >= limit) continue;

    // Group returned values using the same canonical equality as PostgreSQL (`text` exact
    // collation or `numeric` plain-decimal equivalence). Any exotic cell falls back to `eq`.
    const group = new Map(batch.map((key) => [key, [] as string[]]));
    for (const row of rows) {
      const cell = row.values?.[fieldId];
      const cellKey =
        cell?.type === fieldType && typeof cell.value === "string"
          ? batchMatchKey(fieldType, cell.value)
          : null;
      const ids = cellKey !== null ? group.get(cellKey) : undefined;
      if (!ids) {
        group.clear();
        break;
      }
      ids.push(row.record_id);
    }
    for (const [key, ids] of group) matches.set(key, ids);
  }
  return matches;
}

/** A missing map entry means to use the exact lookup. An empty array means no matches. */
export async function readTextMatches(
  db: DataSession,
  query: Record<string, unknown>,
  fieldId: string,
  keys: readonly string[],
): Promise<Map<string, string[]>> {
  return readUniqueMatches(db, query, fieldId, keys, "text");
}
