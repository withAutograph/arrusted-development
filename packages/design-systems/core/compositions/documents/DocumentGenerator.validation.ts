import { optionalString, requireArray, requireEnum, requireObject, requireString } from "../spec";
import {
  isIsoDate,
  optionalLocale,
  requireSafeDocumentMarkdown,
  validateDocumentHeaderSpec,
  type DocumentHeaderSpec,
} from "./DocumentView.validation";
import {
  findMergeTokens,
  MERGE_FIELD_ID_PATTERN,
  type MergeFieldOption,
  type MergeFieldSpec,
  type MergeFieldType,
  type MergeValue,
} from "./merge-template";

export type DocumentGeneratorFieldSpec = MergeFieldSpec & { value?: MergeValue };

export type DocumentGeneratorActionSpec = {
  id: string;
  label: string;
  intent: "primary" | "secondary";
  /** Disable the action until every required field has a valid value. */
  requiresComplete: boolean;
};

export type DocumentGeneratorSpec = {
  /** Markdown subset with `{{field_id}}` tokens. Every token names a field. */
  template: string;
  fields: DocumentGeneratorFieldSpec[];
  document: DocumentHeaderSpec;
  actions: DocumentGeneratorActionSpec[];
  formTitle?: string;
  locale?: string;
};

const fieldTypes: readonly MergeFieldType[] = [
  "text",
  "textarea",
  "number",
  "currency",
  "percent",
  "date",
  "select",
];
const NUMERIC_TYPES: readonly MergeFieldType[] = ["number", "currency", "percent"];
const MAX_ACTIONS = 4;
// A whole inline link, so a token inside its text or its target is caught.
const INLINE_LINK_SOURCE = /!?\[[^\]\n]*\]\([^)\n]*\)/g;
const REFERENCE_DEFINITION = /^ {0,3}\[[^\]]+\]:.*$/gm;

export function validateDocumentGeneratorSpec(value: unknown): DocumentGeneratorSpec {
  const object = requireObject(value, "document_generator.config");
  const template = requireSafeDocumentMarkdown(object.template, "document_generator.template");
  for (const pattern of [INLINE_LINK_SOURCE, REFERENCE_DEFINITION]) {
    for (const match of template.matchAll(pattern)) {
      if (findMergeTokens(match[0]).length > 0) {
        throw new Error("document_generator.template must not put merge tokens inside a link");
      }
    }
  }

  const ids = new Set<string>();
  const fields = requireArray(object.fields, "document_generator.fields", (item, index) =>
    validateField(item, index, ids),
  );
  if (fields.length === 0) throw new Error("document_generator.fields must not be empty");

  const unknown = findMergeTokens(template).filter((id) => !ids.has(id));
  if (unknown.length > 0) {
    throw new Error(`document_generator.template uses undeclared fields: ${unknown.join(", ")}`);
  }

  const actionIds = new Set<string>();
  const actions =
    object.actions === undefined
      ? []
      : requireArray(object.actions, "document_generator.actions", (item, index) => {
          const name = `document_generator.actions[${index}]`;
          const entry = requireObject(item, name);
          const id = requireString(entry.id, `${name}.id`);
          if (actionIds.has(id)) {
            throw new Error(`document_generator.actions contains duplicate id: ${id}`);
          }
          actionIds.add(id);
          return {
            id,
            label: requireString(entry.label, `${name}.label`),
            intent: requireEnum(
              entry.intent ?? "secondary",
              ["primary", "secondary"] as const,
              `${name}.intent`,
            ),
            requiresComplete: entry.requiresComplete !== false,
          };
        });
  if (actions.length > MAX_ACTIONS) {
    throw new Error(`document_generator.actions must have at most ${MAX_ACTIONS} entries`);
  }
  if (actions.filter((action) => action.intent === "primary").length > 1) {
    throw new Error("document_generator.actions must have at most one primary action");
  }

  return {
    template,
    fields,
    document: validateDocumentHeaderSpec(
      requireObject(object.document, "document_generator.document"),
      "document_generator.document",
    ),
    actions,
    formTitle: optionalString(object.formTitle, "document_generator.formTitle"),
    locale: optionalLocale(object.locale, "document_generator.locale"),
  };
}

function validateField(item: unknown, index: number, ids: Set<string>): DocumentGeneratorFieldSpec {
  const name = `document_generator.fields[${index}]`;
  const entry = requireObject(item, name);
  const id = requireString(entry.id, `${name}.id`);
  if (!MERGE_FIELD_ID_PATTERN.test(id)) {
    throw new Error(`${name}.id must start with a letter and use letters, digits or underscores`);
  }
  if (ids.has(id)) throw new Error(`document_generator.fields contains duplicate id: ${id}`);
  ids.add(id);

  const type = requireEnum(entry.type, fieldTypes, `${name}.type`);
  const currency = validateCurrency(entry.currency, type, name);
  const fractionDigits = validateFractionDigits(entry.fractionDigits, type, name);
  const options = validateOptions(entry.options, type, name);

  return {
    id,
    label: requireString(entry.label, `${name}.label`),
    type,
    required: entry.required === true,
    currency,
    fractionDigits,
    options,
    helper: optionalString(entry.helper, `${name}.helper`),
    placeholder: optionalString(entry.placeholder, `${name}.placeholder`),
    value: validateValue(entry.value, type, options, `${name}.value`),
  };
}

function validateCurrency(value: unknown, type: MergeFieldType, name: string) {
  if (value === undefined || value === null) return undefined;
  if (type !== "currency") throw new Error(`${name}.currency is only valid for currency fields`);
  const code = requireString(value, `${name}.currency`);
  if (!/^[A-Z]{3}$/.test(code)) {
    throw new Error(`${name}.currency must be an ISO 4217 code such as USD`);
  }
  try {
    new Intl.NumberFormat("en-US", { style: "currency", currency: code });
  } catch {
    throw new Error(`${name}.currency must be an ISO 4217 code such as USD`);
  }
  return code;
}

function validateFractionDigits(value: unknown, type: MergeFieldType, name: string) {
  if (value === undefined || value === null) return undefined;
  if (!NUMERIC_TYPES.includes(type)) {
    throw new Error(`${name}.fractionDigits is only valid for number, currency and percent fields`);
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 6) {
    throw new Error(`${name}.fractionDigits must be an integer from 0 to 6`);
  }
  return value;
}

function validateOptions(
  value: unknown,
  type: MergeFieldType,
  name: string,
): MergeFieldOption[] | undefined {
  if (type !== "select") {
    if (value !== undefined) throw new Error(`${name}.options is only valid for select fields`);
    return undefined;
  }
  const seen = new Set<string>();
  const options = requireArray(value, `${name}.options`, (option, optionIndex) => {
    const optionName = `${name}.options[${optionIndex}]`;
    const entry = requireObject(option, optionName);
    const optionValue = requireString(entry.value, `${optionName}.value`);
    if (seen.has(optionValue)) {
      throw new Error(`${name}.options contains duplicate value: ${optionValue}`);
    }
    seen.add(optionValue);
    return { value: optionValue, label: requireString(entry.label, `${optionName}.label`) };
  });
  if (options.length === 0) throw new Error(`${name}.options must not be empty`);
  return options;
}

function validateValue(
  value: unknown,
  type: MergeFieldType,
  options: MergeFieldOption[] | undefined,
  name: string,
): MergeValue | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (NUMERIC_TYPES.includes(type)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`${name} must be a finite number for ${type} fields`);
    }
    return value;
  }
  if (typeof value !== "string") throw new Error(`${name} must be a string for ${type} fields`);
  if (type === "date" && !isIsoDate(value)) {
    throw new Error(`${name} must be a YYYY-MM-DD date for date fields`);
  }
  if (type === "select" && !options?.some((option) => option.value === value)) {
    throw new Error(`${name} must match one of the configured select options`);
  }
  return value;
}
