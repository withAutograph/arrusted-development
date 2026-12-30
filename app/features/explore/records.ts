import type { SchemaAuthorizationGrant } from "arrusted";
import {
  createDataClient,
  formatRecordLabel,
  labelFieldsOf,
  titleFieldOf,
  type DataContext,
  type DataDefinition,
  type DataField,
  type DataModel,
} from "arrusted/data";
import { KernelFailure } from "arrusted/server";

export type RecordView = { id: string; values: Record<string, unknown> };
export const resultLimit = 8;

const activeFields = (model: DataModel) =>
  model.fields.filter((field) => !field.aliasOf && field.lifecycle !== "retired");

// Keep each projection separate. Asking for the union of fields from two
// different row predicates can hide rows that are readable under just one.
// These are query shapes only. Every read uses the signed-in person's permissions.
function projections(
  model: DataModel,
  grants: readonly SchemaAuthorizationGrant[] | undefined,
  detail: boolean,
) {
  const fields = activeFields(model);
  if (!grants) return [fields];
  const selections = new Map<string, DataField[]>();
  for (const grant of grants) {
    if (grant.model !== model.id || !grant.operations.includes("read")) continue;
    const selected = fields.filter((field) => grant.read_fields?.includes(field.id));
    if (selected.length || grant.read_fields?.includes("$id"))
      selections.set(JSON.stringify(selected.map((field) => field.id)), selected);
  }
  if (!detail || !selections.size) return [...selections.values()];
  // Derived IDs cannot appear in read_fields. Let the kernel check each
  // expression's inputs without hiding stored fields when one is restricted.
  const derived = fields.filter((field) => field.storage === "custom" && field.expression != null);
  return [...selections.values(), ...derived.map((field) => [field])];
}

export function exploreReader(
  definition: DataDefinition,
  context: DataContext,
  grants?: readonly SchemaAuthorizationGrant[],
) {
  const data = createDataClient(definition, context);
  return async (
    model: DataModel,
    asOf: string,
    filter: { query: string } | { id: string } | { preview: true },
  ) => {
    const records = new Map<string, RecordView>();
    const query = "query" in filter ? filter.query : "";
    // Unlike generated, model-specific callers, this page discovers the field
    // names at runtime. The SDK validates them against the same definition.
    const ops: { list(input: unknown): Promise<Record<string, unknown>[]> } = data[model.name]!;
    const title = titleField(model);
    async function collect(input: unknown) {
      try {
        const rows = await ops.list(input);
        for (const row of rows) {
          if (typeof row.id !== "string") continue;
          const existing = records.get(row.id);
          records.set(row.id, { id: row.id, values: { ...existing?.values, ...row } });
        }
      } catch (error) {
        if (!(error instanceof KernelFailure && error.envelope.code === "authorization_denied"))
          throw error;
      }
    }
    const selections = projections(model, grants, !("query" in filter));
    if ("preview" in filter) {
      // Different grants may cover different rows. Pick one page, then read
      // every allowed column set for those same IDs within the snapshot.
      let ids: string[] | undefined;
      if (selections.length > 1) {
        await collect({ asOf, select: ["id"], limit: resultLimit + 1 });
        ids = [...records.keys()].slice(0, resultLimit);
        if (!ids.length) return [];
      }
      for (const fields of selections) {
        await collect({
          asOf,
          select: ["id", ...fields.map((field) => field.name)],
          limit: ids?.length ?? resultLimit + 1,
          ...(ids ? { where: [{ field: "id", op: "in", value: ids }] } : {}),
        });
      }
      return [...records.values()];
    }
    search: for (const fields of selections) {
      const searchable = fields.filter(
        (field) =>
          field.storage !== "custom" && ["text", "text_list", "known_aliases"].includes(field.type),
      );
      // The generated search accepts ten columns per call.
      for (let offset = 0; offset < (query ? searchable.length : 1); offset += 10) {
        const names = searchable.slice(offset, offset + 10).map((field) => field.name);
        await collect({
          asOf,
          select: [
            "id",
            ...fields
              .filter((field) => "id" in filter || field === title)
              .map((field) => field.name),
          ],
          limit: "id" in filter ? 1 : resultLimit + 1,
          ...("id" in filter
            ? { where: [{ field: "id", op: "eq" as const, value: filter.id }] }
            : {}),
          ...(query ? { search: { query, fields: names } } : {}),
        });
        if (records.size > resultLimit) break search;
      }
    }
    // Compute labels only for this page. A restricted field must never
    // change which records matched the search, even with disjoint grants.
    if ("query" in filter) {
      const page = [...records.values()].slice(0, resultLimit);
      for (const field of labelFieldsOf(model)) {
        if (!selections.some((fields) => fields.includes(field))) continue;
        const ids = page
          .filter((row) => !Object.hasOwn(row.values, field.name))
          .map((row) => row.id);
        if (ids.length)
          await collect({
            asOf,
            select: ["id", field.name],
            where: [{ field: "id", op: "in", value: ids }],
            limit: ids.length,
          });
      }
    }
    return [...records.values()];
  };
}

export function titleField(model: DataModel) {
  return titleFieldOf(model);
}

export function recordName(model: DataModel, row: RecordView) {
  const modelLabel = typeof model.label === "string" ? model.label : model.name;
  return formatRecordLabel(model, row.values, {
    fallback: "Untitled " + modelLabel,
    unavailableTitle: "Name unavailable",
  });
}

export function detailGroups(model: DataModel, record: RecordView) {
  const remaining = new Map(
    activeFields(model)
      .filter((field) => Object.hasOwn(record.values, field.name))
      .map((field) => [field.id, field]),
  );
  const groups = (model.field_groups ?? []).flatMap((group) => {
    const fields = group.fields.flatMap((id) => {
      const field = remaining.get(id);
      remaining.delete(id);
      return field ? [field] : [];
    });
    return fields.length ? [{ id: group.id, label: group.label, fields }] : [];
  });
  if (remaining.size)
    groups.push({
      id: "",
      label: groups.length ? "Other fields" : "Details",
      fields: [...remaining.values()],
    });
  return groups;
}
