import type { SchemaAuthorizationGrant } from "arrusted";
import type { DataContext, DataDefinition, DataModel } from "arrusted/data";
import { linkedRecords } from "./navigation";
import { exploreReader, resultLimit } from "./records";

export function tablePreview(
  schema: DataDefinition,
  context: DataContext,
  model: DataModel,
  asOf: string,
  grants?: readonly SchemaAuthorizationGrant[],
) {
  const read = exploreReader(schema, context, grants);
  return (context.readSnapshot ?? context.transaction)(async () => {
    const results = await read(model, asOf, { preview: true });
    const rows = results.slice(0, resultLimit);
    const fields = model.fields.filter(
      (field) =>
        !field.aliasOf &&
        field.lifecycle !== "retired" &&
        rows.some((row) => Object.hasOwn(row.values, field.name)),
    );
    for (const field of fields) {
      if (field.type !== "relation" && field.type !== "relation_list") continue;
      // Resolve a column together, preserving duplicates and order across rows.
      const keys = rows.map(({ values }) => {
        const value = values[field.name];
        return value == null ? [] : Array.isArray(value) ? value : [value];
      });
      const links = await linkedRecords(schema, context, field, keys.flat(), asOf);
      let index = 0;
      rows.forEach((row, i) => {
        if (keys[i]!.length)
          row.values[field.name] = keys[i]!.map(
            () => links[index++]?.label ?? "Linked record unavailable",
          );
      });
    }
    return { fields, rows, more: results.length > resultLimit };
  });
}
