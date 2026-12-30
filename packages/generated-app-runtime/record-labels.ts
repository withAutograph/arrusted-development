import type { DataField, DataModel, QueryInput } from "./data";

/** Canonical separator between a record's title and its permitted identifying fields. */
const RECORD_LABEL_SEPARATOR = " · ";

const isActiveField = (field: DataField) => field.lifecycle !== "retired" && !field.aliasOf;

/**
 * A model's title column, by which people name its records: its `display_field_id`
 * when declared, else its first active text column that is not unique, else its first
 * active text column.
 */
export function titleFieldOf(model: DataModel | undefined): DataField | undefined {
  if (model === undefined) return undefined;
  const active = model.fields.filter(isActiveField);
  const display = model.display_field_id;
  if (typeof display === "string") {
    const declared = active.find((field) => field.id === display);
    if (declared !== undefined) return declared;
  }
  const text = active.filter((field) => field.type === "text");
  return text.find((field) => field.is_unique !== true) ?? text[0];
}

/**
 * A model's declared identifying fields in authored order, excluding retired fields,
 * aliases, duplicates, and the model's title column.
 */
export function identifyingFieldsOf(model: DataModel | undefined): DataField[] {
  if (
    model === undefined ||
    !Array.isArray(model.identifying_fields) ||
    model.identifying_fields.length === 0
  )
    return [];
  const titleId = titleFieldOf(model)?.id;
  const seen = new Set<string>();
  const fields: DataField[] = [];
  for (const id of model.identifying_fields) {
    if (typeof id !== "string" || id === titleId || seen.has(id)) continue;
    const field = model.fields.find((candidate) => candidate.id === id && isActiveField(candidate));
    if (field === undefined) continue;
    seen.add(id);
    fields.push(field);
  }
  return fields;
}

/** The columns used to present a record's label: its title column followed by identifying fields. */
export function labelFieldsOf(model: DataModel | undefined): DataField[] {
  const title = titleFieldOf(model);
  const identifying = identifyingFieldsOf(model);
  return title === undefined ? identifying : [title, ...identifying];
}

/**
 * Formats one permitted identifying field value for compact inline display beside a
 * record's title. Empty, absent, or non-scalar values return `null` and are omitted.
 */
function formatIdentifyingValue(field: DataField, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  switch (field.type) {
    case "enum": {
      if (typeof value !== "string") return null;
      const id = value;
      const option = Array.isArray(field.option_set)
        ? field.option_set.find((item) => item.id === id)
        : undefined;
      const label = typeof option?.label === "string" ? option.label.trim() : "";
      if (label !== "") return label;
      const fallback = id.trim();
      return fallback === "" ? null : fallback;
    }
    case "bool":
      return typeof value === "boolean" ? (value ? "Yes" : "No") : null;
    default:
      if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed === "" ? null : trimmed;
      }
      if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
      return null;
  }
}

/**
 * Ordered non-empty identifying values present on `values`. Absent, restricted, null,
 * or blank fields are silently omitted.
 */
function identifyingContext(
  model: DataModel,
  values: Record<string, unknown> | undefined,
): string[] {
  if (values === undefined) return [];
  const parts: string[] = [];
  for (const field of identifyingFieldsOf(model)) {
    if (!Object.hasOwn(values, field.name)) continue;
    const formatted = formatIdentifyingValue(field, values[field.name]);
    if (formatted !== null) parts.push(formatted);
  }
  return parts;
}

export type RecordLabelOptions = {
  /** Shown when the title column is blank or absent on a model without `unavailableTitle`. */
  fallback?: string;
  /** Shown when the model has a title column that is absent from `values` (e.g. denied). */
  unavailableTitle?: string;
};

/** A visible title and the identifying fields the caller could read. */
export function visibleRecordLabel(
  model: DataModel,
  values: Record<string, unknown> | undefined,
): string | null {
  const field = titleFieldOf(model);
  if (!field || !values || !Object.hasOwn(values, field.name)) return null;
  const raw = values[field.name];
  const title =
    typeof raw === "number" && Number.isFinite(raw)
      ? String(raw)
      : typeof raw === "string" && raw.trim() !== ""
        ? raw
        : null;
  return title === null
    ? null
    : [title, ...identifyingContext(model, values)].join(RECORD_LABEL_SEPARATOR);
}

export function formatRecordLabel(
  model: DataModel,
  values: Record<string, unknown> | undefined,
  options?: RecordLabelOptions,
): string {
  const label = visibleRecordLabel(model, values);
  if (label !== null) return label;
  const title = titleFieldOf(model);
  if (options?.unavailableTitle && title && (!values || !Object.hasOwn(values, title.name)))
    return options.unavailableTitle;
  return (
    options?.fallback ?? `Untitled ${typeof model.label === "string" ? model.label : model.name}`
  );
}

/**
 * Keep the title query authoritative for membership, order and paging. Asking
 * for all identifying columns at once can silently hide rows covered by a
 * narrower grant. Enrich just this page, one authorized projection per field.
 */
export async function readLabelRows(
  model: DataModel,
  query: Omit<QueryInput, "select">,
  list: (input: QueryInput) => Promise<Record<string, unknown>[]>,
  denied: (error: unknown) => boolean,
) {
  const title = titleFieldOf(model);
  const fields = identifyingFieldsOf(model);
  const selected = title ? ["id", title.name] : ["id"];
  const base = await list({ ...query, select: selected });
  const rows: { id: string; [name: string]: unknown }[] = [];
  for (const row of base) {
    if (typeof row.id !== "string") continue;
    const value: { id: string; [name: string]: unknown } = { id: row.id };
    if (title && Object.hasOwn(row, title.name)) value[title.name] = row[title.name];
    rows.push(value);
  }
  if (!fields.length || !rows.length) return rows;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ids = [...byId.keys()];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    for (const field of fields) {
      try {
        const values = await list({
          asOf: query.asOf,
          ...(query.work && { work: query.work }),
          ...(query.includePendingDrafts !== undefined && {
            includePendingDrafts: query.includePendingDrafts,
          }),
          select: ["id", field.name],
          where: [{ field: "id", op: "in", value: batch }],
          limit: batch.length,
        });
        for (const value of values) {
          const row = typeof value.id === "string" ? byId.get(value.id) : undefined;
          if (row && Object.hasOwn(value, field.name)) row[field.name] = value[field.name];
        }
      } catch (error) {
        if (!denied(error)) throw error;
      }
    }
  }
  return rows;
}
