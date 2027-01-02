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
// Keep words split across inline markup intact. Unknown containers separate
// blocks by default, so adjacent amounts cannot accidentally become one.
const inlineElements = new Set(
  "abbr bdi bdo cite code data dfn font kbd label mark output q ruby rt rp samp small span time tt u var wbr".split(
    " ",
  ),
);

function escapeText(value: string): string {
  return value
    .replace(/&(?=(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);)/gi, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/[\\`*_[\]~]/g, "\\$&")
    .replace(/^([ \t]*)([#>+=-])/gm, "$1\\$2")
    .replace(/^([ \t]*\d{1,9})([.)])(?=\s|$)/gm, "$1\\$2");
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
  // Adjacent Markdown lists can merge and renumber explicit ordinals.
  const literal =
    ordered &&
    (reversed || (start && start.value !== "1") || overrides.some((value) => value !== undefined));
  const count = items.filter(
    (item, i) => item.trim() && node.childNodes[i]?.nodeName === "li",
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

function isHidden(node: HtmlElement): boolean {
  return node.attrs.some(
    ({ name, value }) =>
      name === "hidden" || (name === "style" && /(?:^|;)\s*display\s*:\s*none\b/i.test(value)),
  );
}

function renderElement(node: HtmlElement, parts: string[], pre: boolean): string {
  // Drop HTML whitespace after block boundaries while joining siblings.
  // Indentation inside an already-rendered list belongs to Markdown.
  let content = "";
  for (const part of parts) {
    // A literal exclamation before a generated link would create an image.
    if (content.endsWith("!") && part.startsWith("[")) content += " ";
    content += !pre && content.endsWith("\n") ? part.replace(/^ +/, "") : part;
  }
  const tag = node.tagName;

  if (tag === "sup" || tag === "sub") {
    const value = content.trim();
    return value ? `${tag === "sup" ? "^" : "\\_"}(${value})` : content;
  }
  if (tag === "del" || tag === "s" || tag === "strike" || tag === "ins") {
    if (!content.trim()) return content;
    const label = tag === "ins" ? "Inserted" : "Removed";
    return content
      .trim()
      .split(/\n+/)
      .map((line) => line.trim().replace(/^(?:#{1,3}|-) /, ""))
      .map((line) => ` (${label}: ${line}) `)
      .join("\n\n");
  }
  // Four leading spaces would turn a row into a Markdown code block,
  // which the document viewer omits.
  if (tag === "pre")
    return paragraph(content.replace(/^[ \t]+/gm, (indent) => "\u00a0".repeat(indent.length)));
  if (tag === "img")
    return escapeText(node.attrs.find((attr) => attr.name === "alt")?.value.trim() ?? "");
  if (tag === "br" || tag === "hr") return "\n\n";
  if (tag === "ul" || tag === "ol") return renderList(node, parts);
  if (tag === "tr") {
    const cells = node.childNodes.flatMap((child, index) => {
      return "tagName" in child &&
        (child.tagName === "td" || child.tagName === "th") &&
        !isHidden(child)
        ? [parts[index]!.trim()]
        : [];
    });
    if (!cells.some(Boolean)) return "";
    const parent = node.parentNode;
    const table =
      parent && "tagName" in parent && parent.tagName === "table"
        ? parent
        : parent && "parentNode" in parent
          ? parent.parentNode
          : null;
    if (
      table &&
      "tagName" in table &&
      table.attrs.some(
        (attr) => attr.name === "role" && ["presentation", "none"].includes(attr.value),
      )
    )
      return paragraph(cells.filter(Boolean).join("\n\n"));
    // A single layout cell can contain the entire message. In data rows,
    // keep empty columns and separate lines inside a cell from column breaks.
    if (cells.length === 1) return paragraph(cells[0]!);
    return paragraph(
      cells
        .map((cell) => {
          const line = cell.replace(/\n+/g, " / ");
          return line.includes("|") ? `“${line}”` : line;
        })
        .join(" | "),
    );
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
    // The viewer already escapes ampersands. Encoding them again changes the URL.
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
  return inlineElements.has(tag) ? content : paragraph(content);
}

function renderHtml(html: string): string {
  const document = parse(html);
  // Bound recursive formatting work on machine-generated messages. Never
  // silently drop a subtree when a message exceeds the supported depth.
  function render(node: HtmlNode, depth: number, pre: boolean): string {
    if (depth > 100) throw new RangeError("HTML body exceeds 100 levels of nesting");
    if ("value" in node) {
      if (!/[^\s\p{Cf}]/u.test(node.value) && node.value.trim())
        return /\s/.test(node.value) ? " " : "";
      return pre
        ? escapeText(node.value).replace(/\r?\n/g, "\n\n")
        : escapeText(node.value.replace(/[\t\r\n\f ]+/g, " "));
    }
    if (
      !("tagName" in node) ||
      ignoredElements.has(node.tagName) ||
      isHidden(node) ||
      node.namespaceURI !== "http://www.w3.org/1999/xhtml"
    )
      return "";
    const preserve = pre || node.tagName === "pre";
    const parts = node.childNodes.map((child) => render(child, depth + 1, preserve));
    return renderElement(node, parts, preserve);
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
