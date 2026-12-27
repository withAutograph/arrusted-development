import {
  createDataClient,
  type DataContext,
  type DataDefinition,
  type DataModel,
  type DataField,
} from "arrusted/data";
import { KernelFailure } from "arrusted/server";
import { recordName, titleField } from "./records";

export function calendarDate(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith("0000") ||
    !Number.isFinite(Date.parse(value))
  )
    return undefined;
  return new Date(value).toISOString().slice(0, 10) === value ? value : undefined;
}

export function exploreUrl(query: string, date?: string, target?: { model: string; id: string }) {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (date) params.set("date", date);
  if (target) {
    params.set("model", target.model);
    params.set("id", target.id);
  }
  return params.size ? "/explore?" + params : "/explore";
}

function denied(error: unknown) {
  return error instanceof KernelFailure && error.envelope.code === "authorization_denied";
}

// Resolve a list together and keep its authored order. An inaccessible or
// deleted target gets neither a label from another date nor a link.
export async function linkedRecords(
  definition: DataDefinition,
  context: DataContext,
  field: DataField,
  value: unknown,
  asOf: string,
) {
  const target = definition.models.find((model) => model.id === field.target_model);
  const keys = (Array.isArray(value) ? value : [value]) as { type: string; value: string }[];
  const labels = new Map<string, string>();
  if (!target) return keys.map(() => null);
  const title = titleField(target);
  const ids = [...new Set(keys.filter((k) => k.type === "record_id").map((k) => k.value))];
  const ops: { list(input: unknown): Promise<Record<string, unknown>[]> } = createDataClient(
    definition,
    context,
  )[target.name]!;
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    try {
      const rows = await ops.list({
        asOf,
        where: [{ field: "id", op: "in", value: batch }],
        select: title ? ["id", title.name] : ["id"],
        limit: batch.length,
      });
      for (const row of rows)
        if (typeof row.id === "string")
          labels.set(row.id, recordName(target, { id: row.id, values: row }));
    } catch (error) {
      if (!denied(error)) throw error;
    }
  }
  return keys.map((key) =>
    key.type === "record_id" && labels.has(key.value)
      ? { id: key.value, model: target.id, label: labels.get(key.value)! }
      : null,
  );
}

export async function recordEvents(
  definition: DataDefinition,
  context: DataContext,
  model: DataModel,
  id: string,
) {
  const ops = createDataClient(definition, context)[model.name]!;
  // Keep the timeline navigable in both directions. The selected day scopes
  // the state shown above it, never which events the person may read.
  const entries = await ops.history({ id, limit: 50 }).catch((error) => {
    if (denied(error)) return null;
    throw error;
  });
  if (!entries) return null;
  const snapshots = new Map<string, typeof entries>();
  for (const entry of entries) {
    const snapshot = snapshots.get(entry.version_id) ?? [];
    snapshot.push(entry);
    snapshots.set(entry.version_id, snapshot);
  }
  // History arrives oldest first. Reverse whole versions, preserving their field order.
  const versions = [...snapshots.values()].reverse();
  return versions.map((snapshot, index) => {
    const event = snapshot[0]!;
    // Deletion and restoration are markers with empty business fields.
    // Compare against the last populated version that still applies.
    const previous = versions
      .slice(index + 1)
      .find(
        ([row]) =>
          row && row.stage !== "reverted" && !row.tombstones_record && !row.untombstones_record,
      );
    const before = new Map(previous?.map((row) => [row.field_id, row]));
    const changed = snapshot.flatMap((row) => {
      const prior = before.get(row.field_id);
      if (
        row.withheld ||
        !prior ||
        prior.withheld ||
        JSON.stringify(row.value) === JSON.stringify(prior.value)
      )
        return [];
      const field = model.fields.find((field) => field.id === row.field_id);
      return field ? [String(field.label ?? field.name)] : [];
    });
    const action = event.tombstones_record
      ? "Deleted"
      : event.untombstones_record
        ? "Restored"
        : changed.length
          ? "Updated " + changed.join(", ")
          : "Record version";
    return {
      version: event.version_id,
      date: event.effective_start,
      available: event.stage !== "reverted" && !event.tombstones_record,
      label: event.stage === "reverted" ? action + " (reverted)" : action,
    };
  });
}
