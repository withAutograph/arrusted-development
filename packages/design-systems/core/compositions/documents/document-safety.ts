import { hasUnsafeUrlCharacters } from "../validation-helpers";

export type DocumentValidationIssue = {
  code: "raw_html" | "unsafe_link";
  message: string;
};

export type DocumentValidation = {
  valid: boolean;
  issues: DocumentValidationIssue[];
};

const RAW_HTML_TAG = /<(?=\/?[A-Za-z][^>]*>)/g;
const MARKDOWN_LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;

/**
 * Shared URL safety check for interactive document editing and embedded PDF
 * previews: rejects backslashes, control characters, and executable schemes
 * while permitting route-relative paths and allowed browser protocols.
 */
export function isSafeDocumentUrl(value: string, options?: { pdfPreview?: boolean }): boolean {
  if (hasUnsafeUrlCharacters(value)) return false;
  if (/^(?:[?#]|\/(?!\/)|\.\.?\/)/.test(value)) return true;
  if (options?.pdfPreview) {
    return /^(?:https?:\/\/|blob:https?:\/\/)/i.test(value);
  }
  return /^(?:https?:|mailto:|tel:)/i.test(value);
}

export function isSafePdfUrl(value: string): boolean {
  return isSafeDocumentUrl(value, { pdfPreview: true });
}

/** Escape raw HTML while preserving the assigned Markdown subset. */
export function normalizeDocumentMarkdown(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(RAW_HTML_TAG, "&lt;");
}

export function validateDocumentMarkdown(value: string): DocumentValidation {
  const issues: DocumentValidationIssue[] = [];

  if (RAW_HTML_TAG.test(value)) {
    issues.push({
      code: "raw_html",
      message: "Raw HTML is displayed as text.",
    });
  }
  RAW_HTML_TAG.lastIndex = 0;

  for (const match of value.matchAll(MARKDOWN_LINK)) {
    const href = match[1];
    if (href && !isSafeDocumentUrl(href)) {
      issues.push({
        code: "unsafe_link",
        message: `The link protocol is not allowed: ${href}`,
      });
    }
  }

  return { valid: issues.length === 0, issues };
}
