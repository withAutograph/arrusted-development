import { parseDecimal } from "../../../../engines/decimal";
import {
  assertUniqueValues,
  rejectUnknownKeys,
  requirePlainObject,
} from "../../../../engines/format/spec-primitives";
import type { DataTableFilter } from "../DataTable";

export type FilterMatch = "all" | "any";

export function validateFilterMatch(value: unknown): FilterMatch {
  if (value !== "all" && value !== "any") throw new Error("filterMatch must be all or any");
  return value;
}

export type FilterField = {
  id: string;
  label: string;
  type: "text" | "number" | "decimal" | "boolean";
  operators?: DataTableFilter["operator"][];
  options?: { value: string; label: string }[];
  /** Lower values appear first. Fields without a priority follow prioritized fields. */
  priority?: number;
};

export type FilterValueOption = {
  value: string | number | boolean;
  label: string;
};

export type NumericFilterFormatter = (value: number | `${number}`) => string;

type FilterColumn = Pick<FilterField, "id" | "label"> & {
  filterType?: FilterField["type"];
};

const MAX_FILTERS = 50;
const MAX_OPTIONS = 500;
const MAX_FILTER_TEXT_LENGTH = 1_000;
const PLAIN_DECIMAL = /^[+-]?\d+(?:\.\d+)?$/u;

const DEFAULT_OPERATORS = {
  text: ["contains", "equals", "in"],
  number: ["equals", "greater_than", "less_than", "in"],
  decimal: ["equals", "greater_than", "less_than", "in"],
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

export function parseFilterDecimal(value: unknown) {
  return isPlainFilterDecimal(value) ? parseDecimal(value) : null;
}

function isPlainFilterDecimal(value: unknown): value is `${number}` {
  return (
    typeof value === "string" && value.length <= MAX_FILTER_TEXT_LENGTH && PLAIN_DECIMAL.test(value)
  );
}

export function validateFilterFields(value: unknown): FilterField[] {
  if (!Array.isArray(value)) throw new Error("filter_fields must be an array");
  const fields = Array.from(value, (item, index) => validateFilterField(item, index));
  assertUniqueValues(
    fields.map((field) => field.id),
    "filter_fields ids",
  );
  return fields;
}

export function validateFiltersForFields(
  value: unknown,
  fields: readonly FilterField[],
): DataTableFilter[] {
  const validatedFields = validateFilterFields(fields);
  const fieldById = new Map(validatedFields.map((field) => [field.id, field]));
  return validateFilterList(value, "filters", fieldById);
}

/**
 * Validates serialized filter conditions without a live field schema (for saved views).
 * Uses the same filter-entry, operator, value, and membership rules as
 * `validateFiltersForFields`.
 */
export function validateStandaloneFilters(value: unknown, path = "filters"): DataTableFilter[] {
  return validateFilterList(value, path, undefined);
}

function validateFilterList(
  value: unknown,
  path: string,
  fieldById: ReadonlyMap<string, FilterField> | undefined,
): DataTableFilter[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  requireMaximumLength(value, MAX_FILTERS, path);
  // Preserve repeated fields, including both ends of a numeric range.
  return Array.from(value, (item, index) =>
    validateFilterEntry(item, `${path}[${index}]`, fieldById),
  );
}

function validateFilterEntry(
  value: unknown,
  path: string,
  fieldById: ReadonlyMap<string, FilterField> | undefined,
): DataTableFilter {
  const object = requireExactObject(value, path, ["columnId", "operator", "value"]);
  const columnId = requireNonBlankString(object.columnId, `${path}.columnId`);

  const field = fieldById?.get(columnId);
  if (fieldById && !field) {
    throw new Error(`${path}.columnId references an unknown filter field: ${columnId}`);
  }

  if (object.operator === "in") {
    if (field) validateOperator(object.operator, field, `${path}.operator`);
    return validateMembershipFilter(object.value, columnId, field, `${path}.value`);
  }

  const fieldType =
    field?.type ??
    (typeof object.value === "string" &&
    (object.operator === "greater_than" || object.operator === "less_than")
      ? "decimal"
      : inferScalarFieldType(object.value, `${path}.value`));
  const operator = field
    ? validateOperator(object.operator, field, `${path}.operator`)
    : requireCompatibleOperator(object.operator, fieldType, `${path}.operator`);

  const scalar = validateScalarValue(object.value, fieldType, field, `${path}.value`);
  return { columnId, operator, value: scalar } as DataTableFilter;
}

function validateMembershipFilter(
  value: unknown,
  columnId: string,
  field: FilterField | undefined,
  path: string,
): DataTableFilter {
  if (!Array.isArray(value)) {
    throw new Error(
      field ? `${path} must be an array for an in filter` : `${path} must be an array`,
    );
  }
  requireMaximumLength(value, MAX_OPTIONS, path);
  if (value.length === 0) throw new Error(`${path} must contain at least one item`);

  if (field) {
    const values = Array.from(value, (item, index) =>
      validateScalarValue(item, field.type, field, `${path}[${index}]`),
    );
    assertUniqueValues(values, path);
    return { columnId, operator: "in", value: values };
  }

  const values = Array.from(value, (item, index) => {
    const itemPath = `${path}[${index}]`;
    const itemType = inferScalarFieldType(item, itemPath);
    return validateScalarValue(item, itemType, undefined, itemPath);
  });
  const firstType = typeof values[0];
  if (values.some((item) => typeof item !== firstType)) {
    throw new Error(`${path} must contain one primitive type`);
  }
  assertUniqueValues(values, path);
  return { columnId, operator: "in", value: values };
}

function inferScalarFieldType(value: unknown, path: string): FilterField["type"] {
  if (typeof value === "string") return "text";
  if (typeof value === "number" && Number.isFinite(value)) return "number";
  if (typeof value === "boolean") return "boolean";
  throw new Error(`${path} must be a string, finite number, or boolean`);
}

function validateScalarValue(
  value: unknown,
  type: FilterField["type"],
  field: FilterField | undefined,
  path: string,
): string | number | boolean {
  if (type === "text") {
    const text = requireNonBlankString(value, path, MAX_FILTER_TEXT_LENGTH);
    if (field?.options && !field.options.some((option) => option.value === text)) {
      throw new Error(`${path} is not an option for filter field ${field.id}`);
    }
    return text;
  }
  if (type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`${path} must be a finite number`);
    }
    return value;
  }
  if (type === "decimal") {
    if (!isPlainFilterDecimal(value)) {
      throw new Error(`${path} must be a decimal string`);
    }
    return value;
  }
  if (typeof value !== "boolean") throw new Error(`${path} must be a boolean`);
  return value;
}

export function getFilterOperators(field: FilterField): DataTableFilter["operator"][] {
  if (field.operators) return [...field.operators];
  if (field.options) return ["equals", "in"];
  return [...DEFAULT_OPERATORS[field.type]];
}

export function formatFilterSummary(
  filter: DataTableFilter,
  field: FilterField,
  formatter?: NumericFilterFormatter,
): string {
  if (filter.operator === "in") {
    return `${field.label} is ${formatMembershipValues(filter.value, field, formatter)}`;
  }
  const displayValue = formatFilterValue(filter.value, field, formatter);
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
  const id = requireNonBlankString(object.id, `${path}.id`);
  const label = requireNonBlankString(object.label, `${path}.label`);
  const type = requireFieldType(object.type, `${path}.type`);
  const field: FilterField = { id, label, type };

  if (Object.hasOwn(object, "operators")) {
    if (!Array.isArray(object.operators)) throw new Error(`${path}.operators must be an array`);
    if (object.operators.length === 0) {
      throw new Error(`${path}.operators must contain at least one item`);
    }
    const operators = Array.from(object.operators, (operator, operatorIndex) =>
      requireCompatibleOperator(operator, type, `${path}.operators[${operatorIndex}]`),
    );
    assertUniqueValues(operators, `${path}.operators`);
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
        value: requireNonBlankString(
          optionObject.value,
          `${optionPath}.value`,
          MAX_FILTER_TEXT_LENGTH,
        ),
        label: requireNonBlankString(optionObject.label, `${optionPath}.label`),
      };
    });
    assertUniqueValues(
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
      object.priority < 0
    ) {
      throw new Error(`${path}.priority must be a non-negative integer`);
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

function formatMembershipValues(
  values: readonly (string | number | boolean)[],
  field: FilterField,
  formatter?: NumericFilterFormatter,
) {
  const labels = values.map((value) => formatFilterValue(value, field, formatter));
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} or ${labels[1]}`;
  if (labels.length === 3) return `${labels[0]}, ${labels[1]}, or ${labels[2]}`;
  return `${labels[0]}, ${labels[1]}, or ${labels.length - 2} more`;
}

export function formatFilterValue(
  value: string | number | boolean,
  field: FilterField,
  formatter?: NumericFilterFormatter,
) {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (
    formatter &&
    ((field.type === "number" && typeof value === "number" && Number.isFinite(value)) ||
      (field.type === "decimal" && isPlainFilterDecimal(value)))
  ) {
    return formatter(value);
  }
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
  if (type === "decimal") return isPlainFilterDecimal(value);
  if (type === "text") {
    return (
      typeof value === "string" && value.trim().length > 0 && value.length <= MAX_FILTER_TEXT_LENGTH
    );
  }
  return typeof value === "boolean";
}

function requireFieldType(value: unknown, path: string): FilterField["type"] {
  if (value !== "text" && value !== "number" && value !== "decimal" && value !== "boolean") {
    throw new Error(`${path} must be text, number, decimal, or boolean`);
  }
  return value;
}

function requireExactObject(value: unknown, path: string, keys: readonly string[]) {
  const object = requirePlainObject(value, path);
  rejectUnknownKeys(object, keys, path);
  return object;
}

function requireNonBlankString(value: unknown, path: string, maximumLength?: number) {
  if (typeof value !== "string") throw new Error(`${path} must be a string`);
  if (value.trim().length === 0) throw new Error(`${path} must be non-empty`);
  if (maximumLength !== undefined && value.length > maximumLength) {
    throw new Error(`${path} must contain at most ${maximumLength} characters`);
  }
  return value;
}

function requireMaximumLength(value: readonly unknown[], maximumLength: number, path: string) {
  if (value.length > maximumLength) {
    throw new Error(`${path} must contain at most ${maximumLength} items`);
  }
}
