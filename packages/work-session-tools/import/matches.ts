import type { DataSession } from "@autograph/generated-app-runtime/data";
import type { FieldValue } from "../../contracts/index";
import { isValidIsoDate, uuidPattern } from "./mapping";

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

function stripNumericUnderscores(raw: string): string | null {
  if (!raw.length) return null;
  if (raw.charCodeAt(0) === 95 || raw.charCodeAt(raw.length - 1) === 95) return null;
  let out = "";
  let prevUnderscore = false;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 95) {
      if (prevUnderscore) return null;
      prevUnderscore = true;
    } else if (code >= 48 && code <= 57) {
      out += raw[i]!;
      prevUnderscore = false;
    } else {
      return null;
    }
  }
  return out;
}

/**
 * Linear-time, O(1)-exponent canonicalizer for `matchBy` numeric duplicate detection
 * covering plain decimals, scientific notation, PG16 digit-separator underscores,
 * ASCII whitespace, and case-insensitive `NaN`. Returns `null` for unsupported
 * spellings (such as `0x`/`0o`/`0b`, `Infinity`, or malformed strings) so
 * `prepareRecordImport` rejects them before lookup.
 */
export function canonicalNumericKey(value: string): string | null {
  let start = 0;
  let end = value.length;
  while (start < end) {
    const c = value.charCodeAt(start);
    if (c === 32 || c === 9 || c === 10 || c === 11 || c === 12 || c === 13) start++;
    else break;
  }
  while (end > start) {
    const c = value.charCodeAt(end - 1);
    if (c === 32 || c === 9 || c === 10 || c === 11 || c === 12 || c === 13) end--;
    else break;
  }
  if (start >= end) return null;
  const trimmed = value.slice(start, end);
  const lower = trimmed.toLowerCase();
  if (lower === "nan" || lower === "+nan" || lower === "-nan") return "NaN";
  if (
    lower === "inf" ||
    lower === "+inf" ||
    lower === "-inf" ||
    lower === "infinity" ||
    lower === "+infinity" ||
    lower === "-infinity"
  ) {
    return null;
  }

  let idx = 0;
  let negative = false;
  if (trimmed[0] === "+" || trimmed[0] === "-") {
    negative = trimmed[0] === "-";
    idx = 1;
  }

  let expIndex = -1;
  for (let i = idx; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c === 101 || c === 69) {
      expIndex = i;
      break;
    }
  }
  const mantissa = expIndex === -1 ? trimmed.slice(idx) : trimmed.slice(idx, expIndex);
  let dotIndex = -1;
  for (let i = 0; i < mantissa.length; i++) {
    if (mantissa.charCodeAt(i) === 46) {
      if (dotIndex !== -1) return null;
      dotIndex = i;
    }
  }

  let intDigits = "";
  let fracDigits = "";
  if (dotIndex === -1) {
    const parsedInt = stripNumericUnderscores(mantissa);
    if (parsedInt === null) return null;
    intDigits = parsedInt;
  } else {
    const rawInt = mantissa.slice(0, dotIndex);
    const rawFrac = mantissa.slice(dotIndex + 1);
    if (!rawInt.length && !rawFrac.length) return null;
    if (rawInt.length > 0) {
      const parsedInt = stripNumericUnderscores(rawInt);
      if (parsedInt === null) return null;
      intDigits = parsedInt;
    }
    if (rawFrac.length > 0) {
      const parsedFrac = stripNumericUnderscores(rawFrac);
      if (parsedFrac === null) return null;
      fracDigits = parsedFrac;
    }
  }

  let parsedExp = 0n;
  if (expIndex !== -1) {
    let expStart = expIndex + 1;
    let expNegative = false;
    if (trimmed[expStart] === "+" || trimmed[expStart] === "-") {
      expNegative = trimmed[expStart] === "-";
      expStart++;
    }
    const expDigits = stripNumericUnderscores(trimmed.slice(expStart));
    if (expDigits === null || expDigits.length > 7) return null;
    parsedExp = BigInt(expDigits) * (expNegative ? -1n : 1n);
  }

  const combined = intDigits + fracDigits;
  let firstNonZero = -1;
  let lastNonZero = -1;
  for (let i = 0; i < combined.length; i++) {
    if (combined.charCodeAt(i) !== 48) {
      if (firstNonZero === -1) firstNonZero = i;
      lastNonZero = i;
    }
  }
  if (firstNonZero === -1) return "0";
  const sig = combined.slice(firstNonZero, lastNonZero + 1);
  const exp = BigInt(intDigits.length - 1 - firstNonZero) + parsedExp;
  return `${negative ? "-" : "+"}${sig}e${exp.toString()}`;
}

const isoDatetimePattern =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/u;

/**
 * Canonicalizes an explicit-offset ISO-8601 datetime matching `kernel_unique_key('datetime', ...)`
 * at PostgreSQL `timestamptz` microsecond precision (rejecting >6 significant fractional digits).
 */
export function canonicalDatetimeKey(value: string): string | null {
  const match = isoDatetimePattern.exec(value);
  if (!match) return null;
  const [
    ,
    datePart = "",
    hh = "",
    mm = "",
    ss = "",
    frac = "",
    tz = "",
    sign = "+",
    oh = "0",
    om = "0",
  ] = match;
  if (!isValidIsoDate(datePart)) return null;
  const hour = Number(hh);
  const minute = Number(mm);
  const second = Number(ss);
  let fracEnd = frac.length;
  while (fracEnd > 0 && frac.charCodeAt(fracEnd - 1) === 48) fracEnd--;
  const sigFrac = frac.slice(0, fracEnd);
  if (sigFrac.length > 6) return null;
  const allFracZero = sigFrac.length === 0;
  const valid24 = hour === 24 && minute === 0 && second === 0 && allFracZero;
  const validStandard =
    hour <= 23 && minute <= 59 && (second <= 59 || (second === 60 && allFracZero));
  if (!valid24 && !validStandard) return null;

  let offsetSeconds = 0n;
  if (tz !== "Z") {
    const offH = Number(oh);
    const offM = Number(om);
    if (offH > 15 || offM > 59) return null;
    const total = BigInt(offH * 3600 + offM * 60);
    offsetSeconds = sign === "-" ? -total : total;
  }

  const micros = Number(sigFrac.padEnd(6, "0"));

  const baseDayMs = BigInt(Date.parse(`${datePart}T00:00:00Z`));
  const timeSeconds = BigInt(hour * 3600 + minute * 60 + second);
  const utcMicros = baseDayMs * 1000n + (timeSeconds - offsetSeconds) * 1_000_000n + BigInt(micros);
  return `${utcMicros.toString()}us`;
}

export function duplicateMatchKey(fieldType: string, value: string | boolean): string | null {
  if (typeof value !== "string") return null;
  if (fieldType === "text") return value;
  if (fieldType === "number") return canonicalNumericKey(value);
  if (fieldType === "datetime") return canonicalDatetimeKey(value);
  if (fieldType === "relation") return uuidPattern.test(value) ? value.toLowerCase() : null;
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
