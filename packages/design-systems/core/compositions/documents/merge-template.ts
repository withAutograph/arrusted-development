/**
 * Fill a Markdown template with typed values.
 *
 * A template is the Markdown subset that `MarkdownDocument` renders, plus
 * `{{field_id}}` merge tokens. The merge treats every value as plain text:
 * it collapses line breaks, escapes Markdown punctuation and encodes `&` and
 * `<`, so a value cannot add a link, a heading, a list, emphasis or HTML.
 */

export type MergeFieldType =
  | "text"
  | "textarea"
  | "number"
  | "currency"
  | "percent"
  | "date"
  | "select";

export type MergeFieldOption = { value: string; label: string };

export type MergeFieldSpec = {
  /** Letters, digits and underscores. The first character is a letter. */
  id: string;
  label: string;
  type: MergeFieldType;
  required?: boolean;
  /** ISO 4217 code for a currency field. Defaults to USD. */
  currency?: string;
  /** Fixed fraction digits for number, currency and percent fields. */
  fractionDigits?: number;
  /** Choices for a select field. The merge writes the option label. */
  options?: MergeFieldOption[];
  helper?: string;
  placeholder?: string;
};

/** A percent value is the percent itself: 5 means 5%. A date value is YYYY-MM-DD. */
export type MergeValue = string | number | null;
export type MergeValues = Readonly<Record<string, MergeValue | undefined>>;

export type MergePlaceholderMode = "text" | "link";

export type MergeTemplateOptions = {
  /** Defaults to en-US so server and client output match. */
  locale?: string;
  /**
   * `text` writes an unfilled field as escaped `[Label]` text. `link` writes
   * it as a fragment link to `#merge-field-<id>`, which the preview styles as
   * a highlighted placeholder.
   */
  placeholders?: MergePlaceholderMode;
};

export type MergeTemplateResult = {
  markdown: string;
  /** Declared field ids that the template uses, in first-use order. */
  used: string[];
  /** Token ids that no declared field matches, in first-use order. */
  unknown: string[];
  /** Used or required fields without a usable value, in field order. */
  missing: string[];
  /** Required fields without a usable value, in field order. */
  missingRequired: string[];
  /** Fields whose value does not match the field type, in field order. */
  invalid: string[];
  /** True when no required field is missing and no value is invalid. */
  complete: boolean;
};

export const MERGE_FIELD_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
export const MERGE_PLACEHOLDER_PREFIX = "#merge-field-";

const MERGE_TOKEN = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;
const DATE_VALUE = /^(\d{4})-(\d{2})-(\d{2})$/;
// CommonMark lets a backslash escape any ASCII punctuation. These characters
// can start or close a Markdown construct in inline or line-start position.
const MARKDOWN_PUNCTUATION = /[\\`*_{}[\]()#+\-.!|~>=]/g;

/** Return every token id in the template, in first-use order, without duplicates. */
export function findMergeTokens(template: string): string[] {
  const ids: string[] = [];
  for (const match of template.matchAll(MERGE_TOKEN)) {
    const id = match[1]!;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Make a value safe to place inside a Markdown paragraph as literal text. */
export function escapeMarkdownText(value: string): string {
  return (
    value
      // Line and paragraph breaks would let a value start a new block.
      .replace(/[\r\n\u2028\u2029\t\v\f]+/g, " ")
      // Drop the remaining control characters instead of rendering them.
      // oxlint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/ {2,}/g, " ")
      .trim()
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(MARKDOWN_PUNCTUATION, (character) => `\\${character}`)
  );
}

export function isMergeValueEmpty(value: MergeValue | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "number") return Number.isNaN(value);
  return value.trim() === "";
}

/**
 * Format one typed value as display text. It returns null when the value does
 * not fit the field type, such as text in a currency field.
 */
export function formatMergeValue(
  field: MergeFieldSpec,
  value: MergeValue | undefined,
  locale = "en-US",
): string | null {
  if (isMergeValueEmpty(value)) return null;
  const raw = value as string | number;

  switch (field.type) {
    case "text":
    case "textarea":
      return String(raw);
    case "select": {
      const option = field.options?.find((item) => item.value === String(raw));
      return option ? option.label : null;
    }
    case "number":
    case "currency":
    case "percent": {
      const number = typeof raw === "number" ? raw : Number(raw.trim());
      if (!Number.isFinite(number)) return null;
      return formatNumber(field, number, locale);
    }
    case "date":
      return formatDate(String(raw), locale);
  }
}

function formatNumber(field: MergeFieldSpec, value: number, locale: string): string {
  const digits =
    field.fractionDigits === undefined
      ? undefined
      : {
          minimumFractionDigits: field.fractionDigits,
          maximumFractionDigits: field.fractionDigits,
        };
  if (field.type === "currency") {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: field.currency ?? "USD",
      ...digits,
    }).format(value);
  }
  if (field.type === "percent") {
    return new Intl.NumberFormat(locale, {
      style: "percent",
      maximumFractionDigits: 2,
      ...digits,
    }).format(value / 100);
  }
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2, ...digits }).format(value);
}

function formatDate(value: string, locale: string): string | null {
  const match = DATE_VALUE.exec(value.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(date);
}

/** Fill every `{{field_id}}` token and report unknown, missing and invalid fields. */
export function mergeTemplate(
  template: string,
  fields: readonly MergeFieldSpec[],
  values: MergeValues,
  options: MergeTemplateOptions = {},
): MergeTemplateResult {
  const locale = options.locale ?? "en-US";
  const placeholders = options.placeholders ?? "text";
  const byId = new Map(fields.map((field) => [field.id, field]));
  const tokens = findMergeTokens(template);
  const used = tokens.filter((id) => byId.has(id));
  const unknown = tokens.filter((id) => !byId.has(id));

  const formatted = new Map<string, string | null>();
  const missing: string[] = [];
  const missingRequired: string[] = [];
  const invalid: string[] = [];
  for (const field of fields) {
    const value = Object.hasOwn(values, field.id) ? values[field.id] : undefined;
    const text = formatMergeValue(field, value, locale);
    formatted.set(field.id, text);
    const empty = isMergeValueEmpty(value);
    if (!empty && text === null) invalid.push(field.id);
    if (text !== null) continue;
    if (field.required) missingRequired.push(field.id);
    if (field.required || used.includes(field.id)) missing.push(field.id);
  }

  const markdown = template.replace(MERGE_TOKEN, (token, id: string) => {
    const field = byId.get(id);
    // An unknown token stays visible as literal text, never as a live token.
    if (!field) return escapeMarkdownText(token);
    const text = formatted.get(id);
    if (text !== null && text !== undefined && text.trim() !== "") {
      return escapeMarkdownText(text);
    }
    const label = `\\[${escapeMarkdownText(field.label)}\\]`;
    return placeholders === "link" ? `[${label}](${MERGE_PLACEHOLDER_PREFIX}${id})` : label;
  });

  return {
    markdown,
    used,
    unknown,
    missing,
    missingRequired,
    invalid,
    complete: missingRequired.length === 0 && invalid.length === 0,
  };
}

/** Read the field id from a placeholder link href, or null for any other href. */
export function mergeFieldIdFromHref(href: string | null | undefined): string | null {
  if (!href?.startsWith(MERGE_PLACEHOLDER_PREFIX)) return null;
  const id = href.slice(MERGE_PLACEHOLDER_PREFIX.length);
  return MERGE_FIELD_ID_PATTERN.test(id) ? id : null;
}
