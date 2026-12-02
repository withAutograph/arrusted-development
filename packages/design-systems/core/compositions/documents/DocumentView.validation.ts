import type { BadgeTone } from "../../components/Display";
import { optionalString, requireArray, requireEnum, requireObject, requireString } from "../spec";
import {
  BADGE_TONES,
  isIsoDate,
  isSafeSpecHref,
  optionalIsoDate,
  optionalLocale,
  requireScalarText,
  requireUniqueId,
} from "../validation-helpers";
import { validateDocumentMarkdown } from "./document-safety";

export { isIsoDate, isSafeSpecHref, optionalIsoDate, optionalLocale };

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
          return {
            id: requireUniqueId(entry.id, metadataIds, `${prefix}.metadata`, `${name}.id`),
            label: requireString(entry.label, `${name}.label`),
            value: requireScalarText(entry.value, `${name}.value`),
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

function optionalStatus(value: unknown, name: string): DocumentStatusSpec | undefined {
  if (value === undefined || value === null) return undefined;
  const object = requireObject(value, name);
  return {
    label: requireString(object.label, `${name}.label`),
    tone: requireEnum(object.tone ?? "neutral", BADGE_TONES, `${name}.tone`),
  };
}
