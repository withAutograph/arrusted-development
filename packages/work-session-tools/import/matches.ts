import type { DataSession } from "@autograph/generated-app-runtime/data";
import type { FieldValue } from "../../contracts/index";

// Leave room for a sentinel match below the kernel's 100-row query limit.
const matchBatchSize = 50;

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

/** A missing map entry means to use the exact lookup. An empty array means no matches. */
export async function readTextMatches(
  db: DataSession,
  query: Record<string, unknown>,
  fieldId: string,
  keys: readonly string[],
): Promise<Map<string, string[]>> {
  const matches = new Map<string, string[]>();
  for (let start = 0; start < keys.length; start += matchBatchSize) {
    const batch = keys.slice(start, start + matchBatchSize);
    const limit = batch.length + 1;
    const rows = (await db.call("kernel_data_query", {
      ...query,
      where: [{ field: fieldId, op: "in", value: batch }],
      select: ["$id", fieldId],
      limit,
    })) as { record_id: string; values?: Record<string, FieldValue> }[];
    // A historical key can have several matches. Never treat a truncated result as a miss.
    if (rows.length >= limit) continue;

    // The kernel compares JSONB-extracted text using PostgreSQL's deterministic
    // default collation. Its exact matches can be grouped by the returned string.
    const group = new Map(batch.map((key) => [key, [] as string[]]));
    for (const row of rows) {
      const cell = row.values?.[fieldId];
      const ids = cell?.type === "text" ? group.get(cell.value) : undefined;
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
