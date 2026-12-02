import { optionalString, requireArray, requireObject, requireString } from "../spec";

/** One labelled fact on a record. Values are display-ready text. */
export type RelationFieldSpec = { id: string; label: string; value: string };

/** A named group of links from one record to others, such as "Levels". */
export type RelationGroupSpec = { name: string; recordIds: string[] };

export type RelationRecordSpec = {
  id: string;
  /** A display name for the kind of record, such as "Level" or "Item". */
  type: string;
  title: string;
  subtitle?: string;
  fields: RelationFieldSpec[];
  relations: RelationGroupSpec[];
};

export type RelationNavigatorSpec = {
  records: RelationRecordSpec[];
  rootId: string;
  /** Record ids from the root to the open panel. Each step follows a relation. */
  initialPath?: string[];
};

/*
 * The agent trust tier already caps arrays at 100 items. The validator repeats
 * the record cap so an app-tier caller gets the same answer: a stack of more
 * than 100 records is a data export, not a navigator.
 */
const MAX_RECORDS = 100;

export function validateRelationNavigatorSpec(value: unknown): RelationNavigatorSpec {
  const object = requireObject(value, "relation_navigator.config");
  if (Array.isArray(object.records) && object.records.length > MAX_RECORDS) {
    throw new Error(`relation_navigator.records must have at most ${MAX_RECORDS} records`);
  }
  const recordIds = new Set<string>();
  const records = requireArray(object.records, "relation_navigator.records", (item, index) => {
    const record = validateRecord(item, `relation_navigator.records[${index}]`);
    if (recordIds.has(record.id)) {
      throw new Error(`relation_navigator.records contains duplicate id: ${record.id}`);
    }
    recordIds.add(record.id);
    return record;
  });
  if (records.length === 0) {
    throw new Error("relation_navigator.records must contain at least one record");
  }

  const byId = new Map(records.map((record) => [record.id, record]));
  for (const record of records) {
    for (const group of record.relations) {
      for (const targetId of group.recordIds) {
        if (!byId.has(targetId)) {
          throw new Error(
            `relation_navigator record ${record.id} relation ${group.name} references unknown record: ${targetId}`,
          );
        }
      }
    }
  }

  const rootId = requireString(object.rootId, "relation_navigator.rootId");
  if (!byId.has(rootId)) {
    throw new Error(`relation_navigator.rootId references unknown record: ${rootId}`);
  }

  const initialPath =
    object.initialPath === undefined || object.initialPath === null
      ? undefined
      : validateInitialPath(object.initialPath, rootId, byId);

  return { records, rootId, initialPath };
}

function validateRecord(value: unknown, name: string): RelationRecordSpec {
  const entry = requireObject(value, name);
  const id = requireString(entry.id, `${name}.id`);

  const fieldIds = new Set<string>();
  const fields =
    entry.fields === undefined || entry.fields === null
      ? []
      : requireArray(entry.fields, `${name}.fields`, (item, index) => {
          const fieldName = `${name}.fields[${index}]`;
          const field = requireObject(item, fieldName);
          const fieldId = optionalString(field.id, `${fieldName}.id`) ?? `field-${index}`;
          if (fieldIds.has(fieldId)) {
            throw new Error(`${name}.fields contains duplicate id: ${fieldId}`);
          }
          fieldIds.add(fieldId);
          return {
            id: fieldId,
            label: requireString(field.label, `${fieldName}.label`),
            value: requireValueText(field.value, `${fieldName}.value`),
          };
        });

  const relationNames = new Set<string>();
  const relations =
    entry.relations === undefined || entry.relations === null
      ? []
      : requireArray(entry.relations, `${name}.relations`, (item, index) => {
          const groupName = `${name}.relations[${index}]`;
          const group = requireObject(item, groupName);
          const relationName = requireString(group.name, `${groupName}.name`);
          if (relationNames.has(relationName)) {
            throw new Error(`${name}.relations contains duplicate name: ${relationName}`);
          }
          relationNames.add(relationName);
          const targets = new Set<string>();
          const ids = requireArray(group.recordIds, `${groupName}.recordIds`, (target, at) => {
            const targetId = requireString(target, `${groupName}.recordIds[${at}]`);
            if (targetId === id) {
              throw new Error(`${groupName} must not link record ${id} to itself`);
            }
            if (targets.has(targetId)) {
              throw new Error(`${groupName}.recordIds contains duplicate id: ${targetId}`);
            }
            targets.add(targetId);
            return targetId;
          });
          return { name: relationName, recordIds: ids };
        });

  return {
    id,
    type: requireString(entry.type, `${name}.type`),
    title: requireString(entry.title, `${name}.title`),
    subtitle: optionalString(entry.subtitle, `${name}.subtitle`),
    fields,
    relations,
  };
}

/*
 * The initial path must be a walk the user could have made: it starts at the
 * root, each step follows a relation of the step before, and no record repeats.
 * A path that fails is an authoring error, so it throws instead of truncating.
 */
function validateInitialPath(
  value: unknown,
  rootId: string,
  byId: Map<string, RelationRecordSpec>,
): string[] {
  const path = requireArray(value, "relation_navigator.initialPath", (item, index) =>
    requireString(item, `relation_navigator.initialPath[${index}]`),
  );
  if (path.length === 0) return [rootId];
  if (path[0] !== rootId) {
    throw new Error("relation_navigator.initialPath must start with rootId");
  }
  const seen = new Set<string>();
  path.forEach((id, index) => {
    if (seen.has(id)) {
      throw new Error(`relation_navigator.initialPath repeats record: ${id}`);
    }
    seen.add(id);
    if (!byId.has(id)) {
      throw new Error(`relation_navigator.initialPath references unknown record: ${id}`);
    }
    if (index === 0) return;
    const previous = byId.get(path[index - 1] as string);
    const linked = previous?.relations.some((group) => group.recordIds.includes(id));
    if (!linked) {
      throw new Error(
        `relation_navigator.initialPath step ${id} is not related to ${path[index - 1]}`,
      );
    }
  });
  return path;
}

/** Numbers and booleans render as text; null renders the empty-value label. */
function requireValueText(value: unknown, name: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  throw new Error(`${name} must be a string, number, or boolean`);
}
