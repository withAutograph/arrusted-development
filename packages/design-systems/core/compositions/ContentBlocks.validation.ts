import type { InlineBannerTone } from "../components/InlineBanner";
import type { DescriptionListItem } from "../components/DescriptionList";
import { optionalString, requireArray, requireEnum, requireObject, requireString } from "./spec";

/** A link an agent may attach to a block. Only relative and https targets pass. */
export type ContentBlockLink = { label: string; href: string };

export type BannerSpec = {
  tone: InlineBannerTone;
  title: string;
  description?: string;
  link?: ContentBlockLink;
};

export type DescriptionListSpec = {
  layout: "stacked" | "inline";
  columns: 1 | 2 | 3;
  items: Array<Pick<DescriptionListItem, "id"> & { label: string; value: string; hint?: string }>;
};

export type EmptyStateSpec = {
  tone: "neutral" | "danger";
  title: string;
  description?: string;
  link?: ContentBlockLink;
};

const bannerTones: readonly InlineBannerTone[] = [
  "info",
  "success",
  "warning",
  "danger",
  "neutral",
];

export function validateBannerSpec(value: unknown): BannerSpec {
  const object = requireObject(value, "banner.config");
  return {
    tone: requireEnum(object.tone ?? "info", bannerTones, "banner.tone"),
    title: requireString(object.title, "banner.title"),
    description: optionalString(object.description, "banner.description"),
    link: optionalLink(object.link, "banner.link"),
  };
}

export function validateDescriptionListSpec(value: unknown): DescriptionListSpec {
  const object = requireObject(value, "description_list.config");
  const ids = new Set<string>();
  const items = requireArray(object.items, "description_list.items", (item, index) => {
    const name = `description_list.items[${index}]`;
    const entry = requireObject(item, name);
    const id = requireString(entry.id, `${name}.id`);
    if (ids.has(id)) throw new Error(`description_list.items contains duplicate id: ${id}`);
    ids.add(id);
    return {
      id,
      label: requireString(entry.label, `${name}.label`),
      value: requireValueText(entry.value, `${name}.value`),
      hint: optionalString(entry.hint, `${name}.hint`),
    };
  });
  return {
    layout: requireEnum(
      object.layout ?? "stacked",
      ["stacked", "inline"] as const,
      "description_list.layout",
    ),
    columns: requireEnum(object.columns ?? 2, [1, 2, 3] as const, "description_list.columns"),
    items,
  };
}

export function validateEmptyStateSpec(value: unknown): EmptyStateSpec {
  const object = requireObject(value, "empty_state.config");
  return {
    tone: requireEnum(object.tone ?? "neutral", ["neutral", "danger"] as const, "empty_state.tone"),
    title: requireString(object.title, "empty_state.title"),
    description: optionalString(object.description, "empty_state.description"),
    link: optionalLink(object.link, "empty_state.link"),
  };
}

/** Numbers and booleans render as text; an empty string renders the empty-value label. */
function requireValueText(value: unknown, name: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  throw new Error(`${name} must be a string, number, or boolean`);
}

function optionalLink(value: unknown, name: string): ContentBlockLink | undefined {
  if (value === undefined || value === null) return undefined;
  const object = requireObject(value, name);
  const href = requireString(object.href, `${name}.href`);
  if (!isSafeHref(href)) {
    throw new Error(`${name}.href must be a relative path or an https URL`);
  }
  return { label: requireString(object.label, `${name}.label`), href };
}

/**
 * Shared safe-link check for serializable composition specs: rejects
 * backslashes, ASCII control characters, and surrounding whitespace before
 * accepting relative paths (`/`, `#`, `?`, never `//`) or `https:` URLs.
 */
export function isSafeHref(href: string): boolean {
  if (href !== href.trim()) return false;
  for (const character of href) {
    const code = character.charCodeAt(0);
    if (code <= 31 || code === 127 || character === "\\") return false;
  }
  if (href.startsWith("/") && !href.startsWith("//")) return true;
  if (href.startsWith("#") || href.startsWith("?")) return true;
  try {
    return new URL(href).protocol === "https:";
  } catch {
    return false;
  }
}
