import { parse, type DefaultTreeAdapterTypes } from "parse5";

import { isSafeDocumentUrl } from "../../../design-systems/core/compositions/documents/document-safety";

type HtmlNode = DefaultTreeAdapterTypes.ChildNode;
type HtmlElement = DefaultTreeAdapterTypes.Element;

const ignoredElements = new Set([
  "head",
  "iframe",
  "noscript",
  "script",
  "style",
  "template",
  "title",
]);
const paragraphElements = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "caption",
  "center",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "hgroup",
  "legend",
  "nav",
  "header",
  "main",
  "p",
  "pre",
  "section",
  "summary",
  "table",
]);

function escapeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/[\\`*_{}[\]()#+\-.!|~>=]/g, (character) => `\\${character}`);
}

function paragraph(value: string): string {
  const content = value.trim();
  return content ? `\n\n${content}\n\n` : "";
}

function renderList(node: HtmlElement, items: string[]): string {
  const ordered = node.tagName === "ol";
  const reversed = node.attrs.some((attr) => attr.name === "reversed");
  const start = node.attrs.find((attr) => attr.name === "start");
  const overrides = node.childNodes.map((child) =>
    "tagName" in child && child.tagName === "li"
      ? child.attrs.find((attr) => attr.name === "value")?.value
      : undefined,
  );
  // Markdown readers renumber lists. Keep custom ordinals as literal text.
  const literal = ordered && (reversed || start || overrides.some((value) => value !== undefined));
  const count = node.childNodes.filter(
    (child) => "tagName" in child && child.tagName === "li",
  ).length;
  let ordinal = Number.parseInt(start?.value ?? "", 10);
  if (!Number.isFinite(ordinal)) ordinal = reversed ? count : 1;
  const lines: string[] = [];
  for (const [index, item] of items.entries()) {
    const content = item.trim();
    if (!content) continue;
    if (literal && node.childNodes[index]?.nodeName === "li") {
      const override = Number.parseInt(overrides[index] ?? "", 10);
      if (Number.isFinite(override)) ordinal = override;
      lines.push(paragraph(`${ordinal}\\. ${content}`));
      ordinal += reversed ? -1 : 1;
      continue;
    }
    const marker = ordered ? `${lines.length + 1}. ` : "- ";
    const indent = " ".repeat(marker.length);
    lines.push(marker + content.replace(/\n(?=.)/g, `\n${indent}`));
  }
  return paragraph(lines.join("\n"));
}

function renderElement(node: HtmlElement, parts: string[]): string {
  const content = parts.join("");
  const tag = node.tagName;

  if (tag === "img")
    return escapeText(node.attrs.find((attr) => attr.name === "alt")?.value.trim() ?? "");
  if (tag === "br" || tag === "hr") return "\n\n";
  if (tag === "ul" || tag === "ol") return renderList(node, parts);
  if (tag === "tr") {
    const cells = node.childNodes.flatMap((child, index) => {
      return "tagName" in child && (child.tagName === "td" || child.tagName === "th")
        ? [parts[index]!.trim()]
        : [];
    });
    if (!cells.some(Boolean)) return "";
    // Layout tables can hold the entire email, including its original paragraphs and lists.
    const separator = cells.some((cell) => cell.includes("\n")) ? "\n\n" : " | ";
    return paragraph(cells.join(separator));
  }
  if (/^h[1-6]$/.test(tag)) {
    const heading = content.trim().replace(/\s+/g, " ");
    return heading ? paragraph(`${"#".repeat(Math.min(Number(tag[1]), 3))} ${heading}`) : "";
  }
  if (tag === "b" || tag === "strong" || tag === "i" || tag === "em") {
    // A formatting wrapper around a block must not swallow Markdown syntax.
    if (content.includes("\n")) return content;
    const marker = tag === "b" || tag === "strong" ? "**" : "*";
    return content.replace(/\S(?:[^\n]*\S)?/g, (line) => `${marker}${line}${marker}`);
  }
  if (tag === "a") {
    const href = node.attrs.find((attribute) => attribute.name === "href")?.value;
    if (!href || !isSafeDocumentUrl(href)) return content;
    // Keep spaces and delimiters inside a single Markdown link destination.
    const target = href.replace(
      /[ ()<>]/g,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    // Email templates often wrap multiple paragraphs in one link.
    // Emit its destination once and preserve the remaining text.
    return content.replace(
      /^(\s*(?:(?:#{1,3}|-|\d+\.) )?)(\S[^\n]*)/,
      (_, prefix, line) =>
        `${prefix}[${line.trimEnd()}](${target})${line.slice(line.trimEnd().length)}`,
    );
  }
  return paragraphElements.has(tag) ? paragraph(content) : content;
}

function renderHtml(html: string): string {
  const document = parse(html);
  // Bound recursive formatting work on machine-generated messages. Never
  // silently drop a subtree when a message exceeds the supported depth.
  function render(node: HtmlNode, depth: number, pre: boolean): string {
    if (depth > 100) throw new RangeError("HTML body exceeds 100 levels of nesting");
    if ("value" in node) {
      if (!/[^\s\p{Cf}]/u.test(node.value) && node.value.trim()) return "";
      return pre
        ? escapeText(node.value).replace(/\r?\n/g, "\n\n")
        : escapeText(node.value.replace(/[\t\r\n\f ]+/g, " "));
    }
    if (
      !("tagName" in node) ||
      ignoredElements.has(node.tagName) ||
      node.attrs.some(
        ({ name, value }) =>
          name === "hidden" || (name === "style" && /(?:^|;)\s*display\s*:\s*none\b/i.test(value)),
      ) ||
      node.namespaceURI !== "http://www.w3.org/1999/xhtml"
    )
      return "";
    const parts = node.childNodes.map((child) =>
      render(child, depth + 1, pre || node.tagName === "pre"),
    );
    return renderElement(node, parts);
  }
  return document.childNodes
    .map((node) => render(node, 0, false))
    .join("")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Convert an incoming message body to the Arrusted document Markdown subset. */
export function toMarkdown({ html, text }: { html?: string; text?: string }): string {
  const markdown = html ? renderHtml(html) : "";
  if (markdown) return markdown;
  return (text ?? "")
    .split(/\r\n?|\n/)
    .map((line) => escapeText(line.trim()))
    .filter(Boolean)
    .join("\n\n");
}
