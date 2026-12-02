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
 * Accept links that cannot execute script in a browser navigation context.
 * Relative URLs remain useful inside a route-owned application.
 */
export function isSafeDocumentUrl(value: string): boolean {
  if (hasUnsafeUrlCharacters(value)) return false;
  if (/^(?:https?:|mailto:|tel:)/i.test(value)) return true;
  return isSafeRelativeUrl(value);
}

export function isSafePdfUrl(value: string): boolean {
  if (hasUnsafeUrlCharacters(value)) return false;
  return /^(?:https?:\/\/|blob:https?:\/\/)/i.test(value) || isSafeRelativeUrl(value);
}

function isSafeRelativeUrl(value: string): boolean {
  return /^(?:#|\/(?!\/)|\.\.?\/)/.test(value);
}

function hasUnsafeUrlCharacters(value: string): boolean {
  if (value !== value.trim()) return true;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 31 || code === 127 || character === "\\") return true;
  }
  return false;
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
