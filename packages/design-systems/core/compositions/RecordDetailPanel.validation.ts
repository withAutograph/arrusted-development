import { validateDataTableSpec } from "./DataTable.validation";
import { optionalString, requireArray, requireObject, requireString } from "./spec";
import type {
  RecordDetailFieldSpec,
  RecordDetailItemSpec,
  RecordDetailMetadataSpec,
  RecordDetailNoteSpec,
  RecordDetailOptionSpec,
  RecordDetailSectionSpec,
  RecordDetailSpec,
  RecordDetailTabSpec,
  RecordDetailTabSectionSpec,
  RecordDetailValue,
} from "./RecordDetailPanel";
import type { StatusPillTone } from "../components/StatusPill";

export function validateRecordDetailSpec(value: unknown): RecordDetailSpec {
  const object = requireObject(value, "record_detail.config");
  rejectUnknownKeys(
    object,
    new Set([
      "title",
      "subtitle",
      "status",
      "metadata",
      "sections",
      "emptyValueLabel",
      "tabs",
      "tabSections",
      "activeTabId",
    ]),
    "record_detail.config",
  );
  const metadata =
    object.metadata === undefined
      ? undefined
      : requireArray(object.metadata, "record_detail.metadata", validateMetadata);
  if (object.sections !== undefined && object.tabs !== undefined) {
    throw new Error("record_detail.config must define sections or tabs, not both");
  }
  if (object.sections === undefined && object.tabs === undefined) {
    throw new Error("record_detail.config must define sections or tabs");
  }
  if (object.tabs === undefined && object.activeTabId !== undefined) {
    throw new Error("record_detail.activeTabId requires tabs");
  }
  if (object.tabs === undefined && object.tabSections !== undefined) {
    throw new Error("record_detail.tabSections requires tabs");
  }
  if (object.tabs !== undefined && object.tabSections === undefined) {
    throw new Error("record_detail.tabs requires tabSections");
  }
  const sections =
    object.sections === undefined
      ? undefined
      : requireArray(object.sections, "record_detail.sections", (section, index) =>
          validateSection(section, `record_detail.sections[${index}]`),
        );
  const tabs =
    object.tabs === undefined
      ? undefined
      : requireArray(object.tabs, "record_detail.tabs", validateTab);
  const tabSections =
    object.tabSections === undefined
      ? undefined
      : requireArray(object.tabSections, "record_detail.tabSections", validateTabSection);
  if (tabs?.length === 0) throw new Error("record_detail.tabs must not be empty");
  if (tabs && tabs.length > 8) {
    throw new Error("record_detail.tabs must contain at most 8 tabs");
  }
  assertUniqueIds(metadata ?? [], "record_detail.metadata");
  assertUniqueIds(sections ?? [], "record_detail.sections");
  assertUniqueIds(tabs ?? [], "record_detail.tabs");
  for (const section of tabSections ?? []) {
    if (!tabs?.some((tab) => tab.id === section.tabId)) {
      throw new Error("record_detail.tabSections[].tabId must match a configured tab");
    }
  }
  for (const tab of tabs ?? []) {
    assertUniqueIds(
      (tabSections ?? []).filter((section) => section.tabId === tab.id),
      `record_detail.tabSections for tab ${tab.id}`,
    );
  }
  const allSections = sections ?? tabSections ?? [];
  if (allSections.length > 32) {
    throw new Error("record_detail must contain at most 32 sections in aggregate");
  }
  const allItems = allSections.flatMap((section) => section.items);
  if (allItems.length > 200) {
    throw new Error("record_detail must contain at most 200 section items in aggregate");
  }
  const tableCellCount = allItems.reduce(
    (total, item) =>
      item.type === "table" ? total + item.rows.length * Math.max(1, item.columns.length) : total,
    0,
  );
  if (tableCellCount > 10_000) {
    throw new Error("record_detail tables must contain at most 10000 cells in aggregate");
  }
  assertUniqueIds(allItems, "record_detail section items");
  const base = {
    title: requireString(object.title, "record_detail.title"),
    subtitle: optionalString(object.subtitle, "record_detail.subtitle"),
    status: validateStatus(object.status),
    metadata,
    emptyValueLabel:
      object.emptyValueLabel === undefined
        ? "Not provided"
        : requireString(object.emptyValueLabel, "record_detail.emptyValueLabel"),
  };
  if (tabs) {
    return {
      ...base,
      tabs,
      tabSections: tabSections ?? [],
      activeTabId: validateActiveTabId(object.activeTabId, tabs),
    };
  }
  return { ...base, sections: sections ?? [] };
}

function validateTab(value: unknown, index: number): RecordDetailTabSpec {
  const path = `record_detail.tabs[${index}]`;
  const object = requireObject(value, path);
  rejectUnknownKeys(object, new Set(["id", "label"]), path);
  return {
    id: requireString(object.id, `${path}.id`),
    label: requireString(object.label, `${path}.label`),
  };
}

function validateTabSection(value: unknown, index: number): RecordDetailTabSectionSpec {
  const path = `record_detail.tabSections[${index}]`;
  const object = requireObject(value, path);
  const tabId = requireString(object.tabId, `${path}.tabId`);
  const { tabId: _tabId, ...section } = object;
  return { ...validateSection(section, path), tabId };
}

function validateActiveTabId(
  value: unknown,
  tabs: RecordDetailTabSpec[] | undefined,
): string | undefined {
  if (value === undefined) return tabs?.[0]?.id;
  const activeTabId = requireString(value, "record_detail.activeTabId");
  if (!tabs?.some((tab) => tab.id === activeTabId)) {
    throw new Error("record_detail.activeTabId must match a configured tab");
  }
  return activeTabId;
}

function validateStatus(value: unknown): RecordDetailSpec["status"] {
  if (value === undefined) return undefined;
  const object = requireObject(value, "record_detail.status");
  rejectUnknownKeys(object, new Set(["label", "tone", "detail"]), "record_detail.status");
  return {
    label: requireString(object.label, "record_detail.status.label"),
    tone: validateTone(object.tone, "record_detail.status.tone"),
    detail: optionalString(object.detail, "record_detail.status.detail"),
  };
}

function validateMetadata(value: unknown, index: number): RecordDetailMetadataSpec {
  const object = requireObject(value, `record_detail.metadata[${index}]`);
  rejectUnknownKeys(object, new Set(["id", "label", "value"]), `record_detail.metadata[${index}]`);
  return {
    id: requireString(object.id, `record_detail.metadata[${index}].id`),
    label: optionalString(object.label, `record_detail.metadata[${index}].label`),
    value: requireString(object.value, `record_detail.metadata[${index}].value`),
  };
}

function validateSection(value: unknown, path: string): RecordDetailSectionSpec {
  const object = requireObject(value, path);
  rejectUnknownKeys(object, new Set(["id", "title", "collapsible", "defaultOpen", "items"]), path);
  return {
    id: requireString(object.id, `${path}.id`),
    title: requireString(object.title, `${path}.title`),
    collapsible: optionalBoolean(object.collapsible, `${path}.collapsible`, true),
    defaultOpen: optionalBoolean(object.defaultOpen, `${path}.defaultOpen`, true),
    items: requireArray(object.items, `${path}.items`, (item, itemIndex) =>
      validateItem(item, `${path}.items[${itemIndex}]`),
    ),
  };
}

function validateItem(value: unknown, path: string): RecordDetailItemSpec {
  const object = requireObject(value, path);
  if (object.type === "field") return validateField(object, path);
  if (object.type === "table") {
    rejectUnknownKeys(
      object,
      new Set(["type", "id", "columns", "rows", "ariaLabel", "emptyLabel", "density", "frame"]),
      path,
    );
    const table = validateDataTableSpec(object);
    return {
      ...table,
      type: "table",
      id: requireString(object.id, `${path}.id`),
    };
  }
  if (object.type === "note") return validateNote(object, path);
  throw new Error(`${path}.type must be field, table, or note`);
}

function validateField(object: Record<string, unknown>, path: string): RecordDetailFieldSpec {
  rejectUnknownKeys(
    object,
    new Set([
      "type",
      "id",
      "label",
      "value",
      "helper",
      "emptyLabel",
      "layout",
      "control",
      "placeholder",
      "required",
      "disabled",
      "options",
    ]),
    path,
  );
  const control = validateControl(object.control, `${path}.control`);
  const options = validateOptions(object.options, control, path);
  const value = validateValue(object.value, `${path}.value`);
  const layout = validateLayout(object.layout, `${path}.layout`);
  validateControlValue(value, control, options, `${path}.value`);
  return {
    type: "field",
    id: requireString(object.id, `${path}.id`),
    label: requireString(object.label, `${path}.label`),
    value,
    helper: optionalString(object.helper, `${path}.helper`),
    emptyLabel: optionalString(object.emptyLabel, `${path}.emptyLabel`),
    ...(layout === undefined ? {} : { layout }),
    control,
    placeholder: optionalString(object.placeholder, `${path}.placeholder`),
    required: optionalBoolean(object.required, `${path}.required`, false),
    disabled: optionalBoolean(object.disabled, `${path}.disabled`, false),
    options,
  };
}

function validateLayout(value: unknown, path: string): RecordDetailFieldSpec["layout"] {
  if (value === undefined || value === "inline" || value === "stacked") return value;
  throw new Error(`${path} must be inline or stacked`);
}

function validateControlValue(
  value: RecordDetailValue | undefined,
  control: RecordDetailFieldSpec["control"],
  options: RecordDetailOptionSpec[] | undefined,
  path: string,
) {
  if (value === undefined || value === null || control === undefined) return;
  if (control === "checkbox" && typeof value !== "boolean") {
    throw new Error(`${path} must be a boolean for a checkbox control`);
  }
  if (control === "number" && typeof value !== "number") {
    throw new Error(`${path} must be a number for a number control`);
  }
  if (
    (control === "text" || control === "textarea" || control === "date" || control === "select") &&
    typeof value !== "string"
  ) {
    throw new Error(`${path} must be a string for a ${control} control`);
  }
  if (control === "select" && !options?.some((option) => option.value === value)) {
    throw new Error(`${path} must match an option for a select control`);
  }
}

function validateNote(object: Record<string, unknown>, path: string): RecordDetailNoteSpec {
  rejectUnknownKeys(object, new Set(["type", "id", "title", "body", "tone"]), path);
  const tone = object.tone;
  if (
    tone !== undefined &&
    tone !== "neutral" &&
    tone !== "info" &&
    tone !== "warning" &&
    tone !== "danger"
  ) {
    throw new Error(`${path}.tone must be neutral, info, warning, or danger`);
  }
  return {
    type: "note",
    id: requireString(object.id, `${path}.id`),
    title: optionalString(object.title, `${path}.title`),
    body: requireString(object.body, `${path}.body`),
    tone,
  };
}

function validateControl(value: unknown, path: string): RecordDetailFieldSpec["control"] {
  if (value === undefined) return undefined;
  if (
    value === "text" ||
    value === "textarea" ||
    value === "number" ||
    value === "date" ||
    value === "select" ||
    value === "checkbox"
  ) {
    return value;
  }
  throw new Error(`${path} must be a supported control`);
}

function validateOptions(
  value: unknown,
  control: RecordDetailFieldSpec["control"],
  path: string,
): RecordDetailOptionSpec[] | undefined {
  if (control !== "select") {
    if (value !== undefined) throw new Error(`${path}.options is only valid for select controls`);
    return undefined;
  }
  const options = requireArray(value, `${path}.options`, (item, index) => {
    const object = requireObject(item, `${path}.options[${index}]`);
    rejectUnknownKeys(object, new Set(["value", "label", "disabled"]), `${path}.options[${index}]`);
    return {
      value: requireString(object.value, `${path}.options[${index}].value`),
      label: requireString(object.label, `${path}.options[${index}].label`),
      disabled: optionalBoolean(object.disabled, `${path}.options[${index}].disabled`, false),
    };
  });
  if (options.length === 0) throw new Error(`${path}.options must not be empty`);
  const optionValues = new Set<string>();
  for (const option of options) {
    if (optionValues.has(option.value)) {
      throw new Error(`${path}.options values must be unique: ${option.value}`);
    }
    optionValues.add(option.value);
  }
  return options;
}

function validateValue(value: unknown, path: string): RecordDetailValue | undefined {
  if (
    value === undefined ||
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new Error(`${path} must be a finite serializable value`);
}

function validateTone(value: unknown, path: string): StatusPillTone | undefined {
  if (value === undefined) return undefined;
  if (
    value === "neutral" ||
    value === "success" ||
    value === "warning" ||
    value === "danger" ||
    value === "info"
  ) {
    return value;
  }
  throw new Error(`${path} must be a supported status tone`);
}

function optionalBoolean(value: unknown, path: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  throw new Error(`${path} must be a boolean`);
}

function assertUniqueIds(items: Array<{ id: string }>, path: string) {
  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) throw new Error(`${path} ids must be unique: ${item.id}`);
    ids.add(item.id);
  }
}

function rejectUnknownKeys(object: Record<string, unknown>, allowed: Set<string>, path: string) {
  const unknown = Object.keys(object).find((key) => !allowed.has(key));
  if (unknown) throw new Error(`${path}.${unknown} is not supported`);
}
