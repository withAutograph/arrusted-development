import type { DataTableFilter } from "../DataTable";

export type FilterField = {
  id: string;
  label: string;
  type: "text" | "number" | "boolean";
  operators?: DataTableFilter["operator"][];
  options?: { value: string; label: string }[];
  /** Lower values appear first. Fields without a priority follow prioritized fields. */
  priority?: number;
};

export type FilterValueOption = {
  value: string | number | boolean;
  label: string;
};

type FilterColumn = Pick<FilterField, "id" | "label"> & {
  filterType?: FilterField["type"];
};

const MAX_FIELDS = 200;
const MAX_FILTERS = 50;
const MAX_OPTIONS = 500;
const MAX_OPERATORS = 4;
const MAX_ID_LENGTH = 200;
const MAX_LABEL_LENGTH = 200;
const MAX_FILTER_TEXT_LENGTH = 1_000;
const MAX_PRIORITY = 1_000_000;

const DEFAULT_OPERATORS = {
  text: ["contains", "equals", "in"],
  number: ["equals", "greater_than", "less_than", "in"],
  boolean: ["equals", "in"],
} as const satisfies Record<FilterField["type"], readonly DataTableFilter["operator"][]>;

export function deriveFilterFields(columns: readonly FilterColumn[]): FilterField[] {
  return columns.flatMap((column) =>
    column.filterType ? [{ id: column.id, label: column.label, type: column.filterType }] : [],
  );
}

export function deriveFilterValueOptions(
  fields: readonly FilterField[],
  rows: readonly { values: Readonly<Record<string, unknown>> }[],
): Readonly<Record<string, readonly FilterValueOption[]>> {
  const validatedFields = validateFilterFields(fields);
  const entries: [string, FilterValueOption[]][] = [];
  for (const field of validatedFields) {
    if (field.options) continue;
    const values = new Set<string | number | boolean>();
    let exceededMaximum = false;
    for (const row of rows) {
      const value = row.values[field.id];
      if (!matchesFieldType(value, field.type)) continue;
      values.add(value);
      if (values.size > MAX_OPTIONS) {
        exceededMaximum = true;
        break;
      }
    }
    if (exceededMaximum) continue;
    entries.push([
      field.id,
      Array.from(values, (value) => ({
        value,
        label: typeof value === "boolean" ? (value ? "Yes" : "No") : String(value),
      })),
    ]);
  }
  return Object.fromEntries(entries);
}

export function validateFilterFields(value: unknown): FilterField[] {
  if (!Array.isArray(value)) throw new Error("filter_fields must be an array");
  requireMaximumLength(value, MAX_FIELDS, "filter_fields");

  const fields = Array.from(value, (item, index) => validateFilterField(item, index));
  assertUnique(
    fields.map((field) => field.id),
    "filter_fields ids",
  );
  return fields;
}

export function validateFiltersForFields(
  value: unknown,
  fields: readonly FilterField[],
): DataTableFilter[] {
  if (!Array.isArray(value)) throw new Error("filters must be an array");
  requireMaximumLength(value, MAX_FILTERS, "filters");

  const validatedFields = validateFilterFields(fields);
  const fieldById = new Map(validatedFields.map((field) => [field.id, field]));
  const filters = Array.from(value, (item, index) => {
    const path = `filters[${index}]`;
    const object = requireExactObject(item, path, ["columnId", "operator", "value"]);
    const columnId = requireBoundedString(object.columnId, `${path}.columnId`, MAX_ID_LENGTH, true);
    const field = fieldById.get(columnId);
    if (!field) throw new Error(`${path}.columnId references an unknown filter field: ${columnId}`);

    const operator = validateOperator(object.operator, field, `${path}.operator`);
    return validateFilterValue(object.value, columnId, operator, field, `${path}.value`);
  });

  // Every condition is combined with AND. Repeated fields allow numeric ranges.
  return filters;
}

/**
 * Validates serialized filter conditions without a live field schema (for saved views).
 * Shares the same bounds, operator compatibility, non-blank text, and membership
 * uniqueness rules as `validateFiltersForFields`.
 */
export function validateStandaloneFilters(value: unknown, path = "filters"): DataTableFilter[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  requireMaximumLength(value, MAX_FILTERS, path);
  return Array.from(value, (item, index) => validateStandaloneFilter(item, `${path}[${index}]`));
}

function validateStandaloneFilter(value: unknown, path: string): DataTableFilter {
  const object = requireExactObject(value, path, ["columnId", "operator", "value"]);
  const columnId = requireBoundedString(object.columnId, `${path}.columnId`, MAX_ID_LENGTH, true);
  if (object.operator === "in") {
    if (!Array.isArray(object.value)) throw new Error(`${path}.value must be an array`);
    requireMaximumLength(object.value, MAX_OPTIONS, `${path}.value`);
    if (object.value.length === 0) throw new Error(`${path}.value must contain at least one item`);
    const values = Array.from(object.value, (item, valueIndex) =>
      validateUnboundMembershipValue(item, `${path}.value[${valueIndex}]`),
    );
    const valueType = typeof values[0];
    if (values.some((item) => typeof item !== valueType)) {
      throw new Error(`${path}.value must contain one primitive type`);
    }
    assertUniquePrimitive(values, `${path}.value`);
    return { columnId, operator: "in", value: values };
  }
  if (typeof object.value === "string") {
    const text = requireBoundedString(object.value, `${path}.value`, MAX_FILTER_TEXT_LENGTH, true);
    const operator = requireCompatibleOperator(object.operator, "text", `${path}.operator`);
    return { columnId, operator: operator as "contains" | "equals", value: text };
  }
  if (typeof object.value === "number" && Number.isFinite(object.value)) {
    const operator = requireCompatibleOperator(object.operator, "number", `${path}.operator`);
    return {
      columnId,
      operator: operator as "equals" | "greater_than" | "less_than",
      value: object.value,
    };
  }
  if (typeof object.value === "boolean") {
    requireCompatibleOperator(object.operator, "boolean", `${path}.operator`);
    return { columnId, operator: "equals", value: object.value };
  }
  throw new Error(`${path}.value must be a string, finite number, or boolean`);
}

function validateUnboundMembershipValue(value: unknown, path: string): string | number | boolean {
  if (typeof value === "string") {
    return requireBoundedString(value, path, MAX_FILTER_TEXT_LENGTH, true);
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  throw new Error(`${path} must be a string, finite number, or boolean`);
}

export function getFilterOperators(field: FilterField): DataTableFilter["operator"][] {
  if (field.operators) return [...field.operators];
  if (field.options) return ["equals", "in"];
  return [...DEFAULT_OPERATORS[field.type]];
}

export function formatFilterSummary(filter: DataTableFilter, field: FilterField): string {
  if (filter.operator === "in") {
    return `${field.label} is ${formatMembershipValues(filter.value, field)}`;
  }
  const displayValue =
    typeof filter.value === "boolean"
      ? filter.value
        ? "Yes"
        : "No"
      : typeof filter.value === "string"
        ? (field.options?.find((option) => option.value === filter.value)?.label ?? filter.value)
        : String(filter.value);
  const relation =
    filter.operator === "contains"
      ? "contains"
      : filter.operator === "greater_than"
        ? "is greater than"
        : filter.operator === "less_than"
          ? "is less than"
          : "is";
  return `${field.label} ${relation} ${displayValue}`;
}

function validateFilterField(value: unknown, index: number): FilterField {
  const path = `filter_fields[${index}]`;
  const object = requireExactObject(value, path, [
    "id",
    "label",
    "type",
    "operators",
    "options",
    "priority",
  ]);
  const id = requireBoundedString(object.id, `${path}.id`, MAX_ID_LENGTH, true);
  const label = requireBoundedString(object.label, `${path}.label`, MAX_LABEL_LENGTH, true);
  const type = requireFieldType(object.type, `${path}.type`);
  const field: FilterField = { id, label, type };

  if (Object.hasOwn(object, "operators")) {
    if (!Array.isArray(object.operators)) throw new Error(`${path}.operators must be an array`);
    requireMaximumLength(object.operators, MAX_OPERATORS, `${path}.operators`);
    if (object.operators.length === 0) {
      throw new Error(`${path}.operators must contain at least one item`);
    }
    const operators = Array.from(object.operators, (operator, operatorIndex) =>
      requireCompatibleOperator(operator, type, `${path}.operators[${operatorIndex}]`),
    );
    assertUnique(operators, `${path}.operators`);
    field.operators = operators;
  }

  if (Object.hasOwn(object, "options")) {
    if (type !== "text") throw new Error(`${path}.options are supported only for text fields`);
    if (!Array.isArray(object.options)) throw new Error(`${path}.options must be an array`);
    requireMaximumLength(object.options, MAX_OPTIONS, `${path}.options`);
    if (object.options.length === 0) {
      throw new Error(`${path}.options must contain at least one item`);
    }
    const options = Array.from(object.options, (option, optionIndex) => {
      const optionPath = `${path}.options[${optionIndex}]`;
      const optionObject = requireExactObject(option, optionPath, ["value", "label"]);
      return {
        value: requireBoundedString(
          optionObject.value,
          `${optionPath}.value`,
          MAX_FILTER_TEXT_LENGTH,
          true,
        ),
        label: requireBoundedString(
          optionObject.label,
          `${optionPath}.label`,
          MAX_LABEL_LENGTH,
          true,
        ),
      };
    });
    assertUnique(
      options.map((option) => option.value),
      `${path}.options values`,
    );
    if (field.operators?.some((operator) => operator !== "equals" && operator !== "in")) {
      throw new Error(`${path}.operators must contain only equals or in when options are supplied`);
    }
    field.options = options;
  }

  if (Object.hasOwn(object, "priority")) {
    if (
      typeof object.priority !== "number" ||
      !Number.isInteger(object.priority) ||
      object.priority < 0 ||
      object.priority > MAX_PRIORITY
    ) {
      throw new Error(`${path}.priority must be an integer from 0 through ${MAX_PRIORITY}`);
    }
    field.priority = object.priority;
  }

  return field;
}

function validateOperator(value: unknown, field: FilterField, path: string) {
  const operator = requireCompatibleOperator(value, field.type, path);
  if (!getFilterOperators(field).includes(operator)) {
    throw new Error(`${path} is not allowed for filter field ${field.id}`);
  }
  return operator;
}

function requireCompatibleOperator(
  value: unknown,
  type: FilterField["type"],
  path: string,
): DataTableFilter["operator"] {
  if (typeof value !== "string" || !DEFAULT_OPERATORS[type].includes(value as never)) {
    throw new Error(`${path} is unsupported for a ${type} filter`);
  }
  return value as DataTableFilter["operator"];
}

function validateFilterValue(
  value: unknown,
  columnId: string,
  operator: DataTableFilter["operator"],
  field: FilterField,
  path: string,
): DataTableFilter {
  if (operator === "in") {
    if (!Array.isArray(value)) throw new Error(`${path} must be an array for an in filter`);
    requireMaximumLength(value, MAX_OPTIONS, path);
    if (value.length === 0) throw new Error(`${path} must contain at least one item`);
    const values = Array.from(value, (item, index) =>
      validateMembershipValue(item, field, `${path}[${index}]`),
    );
    assertUniquePrimitive(values, path);
    return { columnId, operator: "in", value: values };
  }
  if (field.type === "text") {
    const text = requireBoundedString(value, path, MAX_FILTER_TEXT_LENGTH, true);
    if (field.options && !field.options.some((option) => option.value === text)) {
      throw new Error(`${path} is not an option for filter field ${field.id}`);
    }
    return { columnId, operator: operator as "contains" | "equals", value: text };
  }
  if (field.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`${path} must be a finite number`);
    }
    return {
      columnId,
      operator: operator as "equals" | "greater_than" | "less_than",
      value,
    };
  }
  if (typeof value !== "boolean") throw new Error(`${path} must be a boolean`);
  return { columnId, operator: "equals", value };
}

function validateMembershipValue(
  value: unknown,
  field: FilterField,
  path: string,
): string | number | boolean {
  if (field.type === "text") {
    const text = requireBoundedString(value, path, MAX_FILTER_TEXT_LENGTH, true);
    if (field.options && !field.options.some((option) => option.value === text)) {
      throw new Error(`${path} is not an option for filter field ${field.id}`);
    }
    return text;
  }
  if (field.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`${path} must be a finite number`);
    }
    return value;
  }
  if (typeof value !== "boolean") throw new Error(`${path} must be a boolean`);
  return value;
}

function formatMembershipValues(
  values: readonly (string | number | boolean)[],
  field: FilterField,
) {
  const labels = values.map((value) => formatDisplayValue(value, field));
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} or ${labels[1]}`;
  if (labels.length === 3) return `${labels[0]}, ${labels[1]}, or ${labels[2]}`;
  return `${labels[0]}, ${labels[1]}, or ${labels.length - 2} more`;
}

function formatDisplayValue(value: string | number | boolean, field: FilterField) {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") {
    return field.options?.find((option) => option.value === value)?.label ?? value;
  }
  return String(value);
}

function matchesFieldType(
  value: unknown,
  type: FilterField["type"],
): value is string | number | boolean {
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "text") {
    return (
      typeof value === "string" && value.trim().length > 0 && value.length <= MAX_FILTER_TEXT_LENGTH
    );
  }
  return typeof value === "boolean";
}

function requireFieldType(value: unknown, path: string): FilterField["type"] {
  if (value !== "text" && value !== "number" && value !== "boolean") {
    throw new Error(`${path} must be text, number, or boolean`);
  }
  return value;
}

function requireExactObject(value: unknown, path: string, keys: readonly string[]) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error(`${path} must be a plain object`);
  }
  const object = value as Record<string, unknown>;
  const allowed = new Set(keys);
  const unknown = Reflect.ownKeys(object).find(
    (key) => typeof key !== "string" || !allowed.has(key),
  );
  if (unknown !== undefined) throw new Error(`${path}.${String(unknown)} is not supported`);
  return object;
}

function requireBoundedString(
  value: unknown,
  path: string,
  maximumLength: number,
  requireNonEmpty: boolean,
) {
  if (typeof value !== "string") throw new Error(`${path} must be a string`);
  if (requireNonEmpty && value.trim().length === 0) throw new Error(`${path} must be non-empty`);
  if (value.length > maximumLength) {
    throw new Error(`${path} must contain at most ${maximumLength} characters`);
  }
  return value;
}

function requireMaximumLength(value: readonly unknown[], maximumLength: number, path: string) {
  if (value.length > maximumLength) {
    throw new Error(`${path} must contain at most ${maximumLength} items`);
  }
}

function assertUnique(values: readonly string[], path: string) {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`${path} must be unique: ${value}`);
    seen.add(value);
  }
}

function assertUniquePrimitive(values: readonly (string | number | boolean)[], path: string) {
  const seen = new Set<string | number | boolean>();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`${path} must be unique: ${String(value)}`);
    seen.add(value);
  }
}
