import type { BadgeTone } from "../components/Display";
import { requireEnum, requireString } from "./spec";

export const BADGE_TONES: readonly BadgeTone[] = [
  "neutral",
  "info",
  "success",
  "warning",
  "danger",
];

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Reject empty values, surrounding whitespace, backslashes, and ASCII control
 * characters before checking URL protocols or relative path prefixes.
 */
export function hasUnsafeUrlCharacters(value: string): boolean {
  if (value.length === 0 || value !== value.trim()) return true;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 31 || code === 127 || character === "\\") return true;
  }
  return false;
}

/**
 * Shared safe-link check for serializable composition specs: accepts only
 * relative targets (`/`, `#`, `?`, never `//`) and `https:` URLs.
 */
export function isSafeSpecHref(href: string): boolean {
  if (hasUnsafeUrlCharacters(href)) return false;
  if (href.startsWith("/")) return !href.startsWith("//");
  if (href.startsWith("#") || href.startsWith("?")) return true;
  try {
    return new URL(href).protocol === "https:";
  } catch {
    return false;
  }
}

export function optionalEnum<const T extends string | number>(
  value: unknown,
  allowed: readonly T[],
  name: string,
): T | undefined {
  if (value === undefined || value === null) return undefined;
  return requireEnum(value, allowed, name);
}

export function optionalTone(value: unknown, name: string): BadgeTone | undefined {
  return optionalEnum(value, BADGE_TONES, name);
}

export function requireUniqueId(
  value: unknown,
  seen: Set<string>,
  listName: string,
  name: string,
  duplicateLabel = "id",
): string {
  const id = requireString(value, name);
  if (seen.has(id)) throw new Error(`${listName} contains duplicate ${duplicateLabel}: ${id}`);
  seen.add(id);
  return id;
}

export function assertUniqueIds(items: ReadonlyArray<{ id: string }>, path: string): void {
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    const id = requireString(item.id, `${path}[${index}].id`);
    if (seen.has(id)) throw new Error(`${path} ids must be unique: ${id}`);
    seen.add(id);
  }
}

export function rejectUnknownKeys(
  object: Record<string, unknown>,
  allowed: ReadonlySet<string> | readonly string[],
  path: string,
): void {
  const allowedSet = allowed instanceof Set ? allowed : new Set(allowed);
  const unknown = Object.keys(object).find((key) => !allowedSet.has(key));
  if (unknown) throw new Error(`${path}.${unknown} is not supported`);
}

export function requireScalarText(
  value: unknown,
  name: string,
  options?: { allowBoolean?: boolean },
): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (options?.allowBoolean && typeof value === "boolean") return value ? "Yes" : "No";
  throw new Error(
    options?.allowBoolean
      ? `${name} must be a string, number, or boolean`
      : `${name} must be a string or a finite number`,
  );
}

export function parseIsoDateUtc(value: string): Date | null {
  const match = ISO_DATE.exec(value);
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
  return date;
}

export function isIsoDate(value: string): boolean {
  return parseIsoDateUtc(value) !== null;
}

export function optionalIsoDate(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = requireString(value, name);
  if (!isIsoDate(text)) throw new Error(`${name} must be a YYYY-MM-DD date`);
  return text;
}

export function optionalLocale(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  const locale = requireString(value, name);
  try {
    const [canonical] = Intl.getCanonicalLocales(locale);
    if (canonical) return canonical;
  } catch {
    // Fall through to the error below.
  }
  throw new Error(`${name} must be a BCP 47 locale such as en-US`);
}
