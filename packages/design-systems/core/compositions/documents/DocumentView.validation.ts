import type { BadgeTone } from "../../components/Display";
import { optionalString, requireArray, requireEnum, requireObject, requireString } from "../spec";
import { validateDocumentMarkdown } from "./document-safety";

export type DocumentStatusSpec = { label: string; tone: BadgeTone };

export type DocumentMetadataSpec = { id: string; label: string; value: string };

export type DocumentSignatureSpec = {
  id: string;
  role: string;
  name?: string;
  title?: string;
  /** YYYY-MM-DD. The composition formats it with the spec locale. */
  signedOn?: string;
};

/** The title block, metadata and signatures. The generator reuses this shape. */
export type DocumentHeaderSpec = {
  title: string;
  eyebrow?: string;
  subtitle?: string;
  status?: DocumentStatusSpec;
  metadata: DocumentMetadataSpec[];
  signatures: DocumentSignatureSpec[];
};

export type DocumentViewSpec = DocumentHeaderSpec & {
  /** The supported Markdown subset. Links must be relative or https. */
  body: string;
  locale?: string;
};

const badgeTones: readonly BadgeTone[] = ["neutral", "success", "warning", "danger", "info"];
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_SIGNATURES = 6;

export function validateDocumentViewSpec(value: unknown): DocumentViewSpec {
  const object = requireObject(value, "document.config");
  return {
    ...validateDocumentHeaderSpec(object, "document"),
    body: requireSafeDocumentMarkdown(object.body, "document.body"),
    locale: optionalLocale(object.locale, "document.locale"),
  };
}

export function validateDocumentHeaderSpec(
  object: Record<string, unknown>,
  prefix: string,
): DocumentHeaderSpec {
  const metadataIds = new Set<string>();
  const metadata =
    object.metadata === undefined
      ? []
      : requireArray(object.metadata, `${prefix}.metadata`, (item, index) => {
          const name = `${prefix}.metadata[${index}]`;
          const entry = requireObject(item, name);
          const id = requireUniqueId(entry.id, metadataIds, `${prefix}.metadata`, `${name}.id`);
          return {
            id,
            label: requireString(entry.label, `${name}.label`),
            value: requireValueText(entry.value, `${name}.value`),
          };
        });

  const signatureIds = new Set<string>();
  const signatures =
    object.signatures === undefined
      ? []
      : requireArray(object.signatures, `${prefix}.signatures`, (item, index) => {
          const name = `${prefix}.signatures[${index}]`;
          const entry = requireObject(item, name);
          return {
            id: requireUniqueId(entry.id, signatureIds, `${prefix}.signatures`, `${name}.id`),
            role: requireString(entry.role, `${name}.role`),
            name: optionalString(entry.name, `${name}.name`),
            title: optionalString(entry.title, `${name}.title`),
            signedOn: optionalIsoDate(entry.signedOn, `${name}.signedOn`),
          };
        });
  if (signatures.length > MAX_SIGNATURES) {
    throw new Error(`${prefix}.signatures must have at most ${MAX_SIGNATURES} entries`);
  }

  return {
    title: requireString(object.title, `${prefix}.title`),
    eyebrow: optionalString(object.eyebrow, `${prefix}.eyebrow`),
    subtitle: optionalString(object.subtitle, `${prefix}.subtitle`),
    status: optionalStatus(object.status, `${prefix}.status`),
    metadata,
    signatures,
  };
}

/**
 * Accept the Markdown subset without raw HTML. Every link target, inline or
 * reference-style, must be relative (`/`, `#`, `?`, never `//`) or https.
 */
export function requireSafeDocumentMarkdown(value: unknown, name: string): string {
  const markdown = requireString(value, name);
  const report = validateDocumentMarkdown(markdown);
  if (report.issues.some((issue) => issue.code === "raw_html")) {
    throw new Error(`${name} must not contain raw HTML`);
  }
  for (const href of findMarkdownLinkTargets(markdown)) {
    if (!isSafeSpecHref(href)) {
      throw new Error(`${name} links must be relative paths or https URLs: ${href}`);
    }
  }
  return markdown;
}

const INLINE_LINK = /\]\(\s*<?([^)\s>]*)>?(?:\s+["'][^"']*["'])?\s*\)/g;
const REFERENCE_DEFINITION = /^ {0,3}\[[^\]]+\]:\s*<?(\S*?)>?(?:\s|$)/gm;

export function findMarkdownLinkTargets(markdown: string): string[] {
  const targets: string[] = [];
  for (const match of markdown.matchAll(INLINE_LINK)) targets.push(match[1] ?? "");
  for (const match of markdown.matchAll(REFERENCE_DEFINITION)) targets.push(match[1] ?? "");
  return targets;
}

/** A spec link is safe when it is relative (`/`, `#`, `?`, never `//`) or https. */
export function isSafeSpecHref(href: string): boolean {
  if (href.length === 0 || href !== href.trim() || href.includes("\\")) return false;
  for (const character of href) {
    const code = character.charCodeAt(0);
    if (code <= 31 || code === 127) return false;
  }
  if (href.startsWith("/")) return !href.startsWith("//");
  if (href.startsWith("#") || href.startsWith("?")) return true;
  try {
    return new URL(href).protocol === "https:";
  } catch {
    return false;
  }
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

export function optionalIsoDate(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = requireString(value, name);
  if (!isIsoDate(text)) throw new Error(`${name} must be a YYYY-MM-DD date`);
  return text;
}

export function isIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function requireUniqueId(value: unknown, seen: Set<string>, listName: string, name: string) {
  const id = requireString(value, name);
  if (seen.has(id)) throw new Error(`${listName} contains duplicate id: ${id}`);
  seen.add(id);
  return id;
}

function optionalStatus(value: unknown, name: string): DocumentStatusSpec | undefined {
  if (value === undefined || value === null) return undefined;
  const object = requireObject(value, name);
  return {
    label: requireString(object.label, `${name}.label`),
    tone: requireEnum(object.tone ?? "neutral", badgeTones, `${name}.tone`),
  };
}

function requireValueText(value: unknown, name: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  throw new Error(`${name} must be a string or a finite number`);
}
