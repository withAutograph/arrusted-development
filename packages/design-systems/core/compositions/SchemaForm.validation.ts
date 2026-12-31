import {
  assertUniqueValues,
  rejectUnknownKeys,
  requirePlainObject,
} from "../../../engines/format/spec-primitives";
import { parseIsoCalendarDate } from "../../../engines/format/table";
import { optionalString, requireArray, requireObject, requireString } from "./spec";
import type {
  SchemaFormFieldSpec,
  SchemaFormOptionSpec,
  SchemaFormSpec,
  SchemaFormValue,
} from "./SchemaForm";

export function validateSchemaFormSpec(value: unknown): SchemaFormSpec {
  const object = requireObject(value, "schema_form.config");
  const fields = requireArray(object.fields, "schema_form.fields", (item, index) => {
    const field = requireObject(item, `schema_form.fields[${index}]`);
    const control = requireSchemaFormControl(field.control, `schema_form.fields[${index}].control`);
    const options = validateSchemaFormOptions(field.options, control, index);
    const bound = (key: "min" | "max" | "step") => {
      const value = field[key];
      if (value === undefined) return undefined;
      if (
        control !== "number" ||
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        (key === "step" && value <= 0)
      ) {
        throw new Error(
          `schema_form.fields[${index}].${key} must be a valid numeric control constraint`,
        );
      }
      return value;
    };
    return {
      id: requireString(field.id, `schema_form.fields[${index}].id`),
      label: requireString(field.label, `schema_form.fields[${index}].label`),
      control,
      value: validateSchemaFormFieldValue(
        control,
        field.value,
        options,
        `schema_form.fields[${index}].value`,
      ),
      previousValue: validateSchemaFormFieldValue(
        control,
        field.previousValue,
        options,
        `schema_form.fields[${index}].previousValue`,
      ),
      name: optionalString(field.name, `schema_form.fields[${index}].name`),
      required: field.required === true,
      min: bound("min"),
      max: bound("max"),
      step: control === "number" && field.step === "any" ? ("any" as const) : bound("step"),
      placeholder: optionalString(field.placeholder, `schema_form.fields[${index}].placeholder`),
      helper: optionalString(field.helper, `schema_form.fields[${index}].helper`),
      error: optionalString(field.error, `schema_form.fields[${index}].error`),
      previousValueLabel: optionalString(
        field.previousValueLabel,
        `schema_form.fields[${index}].previousValueLabel`,
      ),
      disabled: field.disabled === true,
      hidden: field.hidden === true,
      options,
    };
  });

  return {
    fields,
    submitLabel: optionalString(object.submitLabel, "schema_form.submitLabel"),
    resetLabel: optionalString(object.resetLabel, "schema_form.resetLabel"),
    layout: object.layout === "grid" ? "grid" : "stack",
    emptyLabel: typeof object.emptyLabel === "string" ? object.emptyLabel : "No fields.",
    previousLabel: optionalString(object.previousLabel, "schema_form.previousLabel"),
    revertLabel: optionalString(object.revertLabel, "schema_form.revertLabel"),
    emptyValueLabel: optionalString(object.emptyValueLabel, "schema_form.emptyValueLabel"),
    trueValueLabel: optionalString(object.trueValueLabel, "schema_form.trueValueLabel"),
    falseValueLabel: optionalString(object.falseValueLabel, "schema_form.falseValueLabel"),
  };
}

function validateSchemaFormOptions(
  value: unknown,
  control: SchemaFormFieldSpec["control"],
  fieldIndex: number,
): SchemaFormOptionSpec[] | undefined {
  if (control !== "select") {
    if (value !== undefined) {
      throw new Error(
        `schema_form.fields[${fieldIndex}].options is only valid for select controls`,
      );
    }
    return undefined;
  }
  const options = requireArray(
    value,
    `schema_form.fields[${fieldIndex}].options`,
    (option, optionIndex) => {
      const optionObject = requireObject(
        option,
        `schema_form.fields[${fieldIndex}].options[${optionIndex}]`,
      );
      return {
        value: requireString(
          optionObject.value,
          `schema_form.fields[${fieldIndex}].options[${optionIndex}].value`,
        ),
        label: requireString(
          optionObject.label,
          `schema_form.fields[${fieldIndex}].options[${optionIndex}].label`,
        ),
        disabled: optionObject.disabled === true,
      };
    },
  );
  if (options.length === 0) {
    throw new Error(`schema_form.fields[${fieldIndex}].options must not be empty`);
  }
  return options;
}

function requireSchemaFormControl(value: unknown, name: string): SchemaFormFieldSpec["control"] {
  if (
    value === "text" ||
    value === "textarea" ||
    value === "select" ||
    value === "checkbox" ||
    value === "date" ||
    value === "number"
  ) {
    return value;
  }
  throw new Error(`${name} must be a supported schema form control`);
}

function validateSchemaFormFieldValue(
  control: SchemaFormFieldSpec["control"],
  value: unknown,
  options: SchemaFormOptionSpec[] | undefined,
  name: string,
): SchemaFormValue | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return value;
  }
  if (control === "text" || control === "textarea") {
    if (typeof value !== "string") {
      throw new Error(`${name} must be a string for ${control} controls`);
    }
    return value;
  }
  if (control === "select") {
    if (typeof value !== "string") {
      throw new Error(`${name} must be a string for select controls`);
    }
    if (!options?.some((option) => option.value === value)) {
      throw new Error(`${name} must match one of the configured select options`);
    }
    return value;
  }
  if (control === "checkbox") {
    if (typeof value !== "boolean") {
      throw new Error(`${name} must be a boolean for checkbox controls`);
    }
    return value;
  }
  if (control === "date") {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(`${name} must be a YYYY-MM-DD string for date controls`);
    }
    return value;
  }
  if (control === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`${name} must be a finite number for number controls`);
    }
    return value;
  }
  throw new Error(`${name} uses an unsupported schema form control`);
}

/** Validate a partial suggestion against the host's current form. Required
 * fields may still need input. Native validation and submission stay separate. */
export function prefillSchemaForm(form: SchemaFormSpec, suggestion: unknown): SchemaFormSpec {
  const patch = requirePlainObject(suggestion, "prefill");
  assertUniqueValues(
    form.fields.map((field) => field.id),
    "schema_form field ids",
  );
  const editable = form.fields.filter((field) => !field.hidden && !field.disabled);
  rejectUnknownKeys(
    patch,
    editable.map((field) => field.id),
    "prefill",
  );
  const fields = form.fields.map((field) => {
    if (!Object.hasOwn(patch, field.id)) return field;
    const name = `prefill.${field.id}`;
    const value = validateSchemaFormFieldValue(field.control, patch[field.id], field.options, name);
    if (value === undefined) throw new Error(`${name} needs a value or null`);
    if (field.control === "text" && typeof value === "string" && /[\r\n]/.test(value)) {
      throw new Error(`${name} must fit on one line`);
    }
    if (
      typeof value === "number" &&
      ((field.min !== undefined && value < field.min) ||
        (field.max !== undefined && value > field.max))
    )
      throw new Error(`${name} is outside the allowed range`);
    if (
      field.control === "date" &&
      typeof value === "string" &&
      (!parseIsoCalendarDate(value) || value.startsWith("0000-"))
    )
      throw new Error(`${name} needs a valid calendar date`);
    if (
      field.control === "select" &&
      field.options?.some((option) => option.value === value && option.disabled)
    )
      throw new Error(`${name} cannot use a disabled option`);
    return { ...field, value };
  });
  return { ...form, fields };
}
