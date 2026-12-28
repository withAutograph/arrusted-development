"use client";

import type { ReactNode } from "react";
import { getSchema, type JSONContent } from "@tiptap/react";
import { MarkdownManager } from "@tiptap/markdown";

import { cx } from "../../components/utils";
import { isSafeDocumentUrl, normalizeDocumentMarkdown } from "./document-safety";
import {
  DOCUMENT_MARKDOWN_OPTIONS,
  DOCUMENT_PROSE_CLASS,
  DOCUMENT_PROSE_CONTENT_CLASS,
  documentExtensions,
} from "./document-schema";

export type MarkdownDocumentProps = {
  value: string;
  frame?: "outlined" | "flat";
  ariaLabel?: string;
  className?: string;
};

type ActiveMark =
  | { kind: "link"; key: string; href: string }
  | { kind: "bold"; key: "bold" }
  | { kind: "italic"; key: "italic" };

type InlineRun = {
  text: string;
  marks: readonly ActiveMark[];
};

let cachedParser: {
  schema: ReturnType<typeof getSchema>;
  markdown: MarkdownManager;
} | null = null;

function getDocumentParser() {
  if (!cachedParser) {
    const extensions = documentExtensions(true);
    cachedParser = {
      schema: getSchema(extensions),
      markdown: new MarkdownManager({
        extensions,
        ...DOCUMENT_MARKDOWN_OPTIONS,
      }),
    };
  }
  return cachedParser;
}

function parseDocumentMarkdown(value: string): JSONContent {
  const normalized = normalizeDocumentMarkdown(value);
  if (normalized.trim() === "") {
    return { type: "doc", content: [] };
  }
  const { schema, markdown } = getDocumentParser();
  try {
    const parsed = markdown.parse(normalized);
    return parsed.content?.length
      ? schema.nodeFromJSON(parsed).toJSON()
      : { type: "doc", content: [] };
  } catch {
    return {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
    };
  }
}

function resolveMarks(marks: JSONContent["marks"]): ActiveMark[] {
  if (!marks?.length) return [];
  const resolved: ActiveMark[] = [];
  // `schema.nodeFromJSON` already orders marks by ProseMirror `type.rank`.
  for (const mark of marks) {
    if (mark.type === "link") {
      const href = typeof mark.attrs?.href === "string" ? mark.attrs.href.trim() : "";
      if (href && isSafeDocumentUrl(href)) {
        resolved.push({ kind: "link", key: `link:${href}`, href });
      }
    } else if (mark.type === "bold") {
      resolved.push({ kind: "bold", key: "bold" });
    } else if (mark.type === "italic") {
      resolved.push({ kind: "italic", key: "italic" });
    }
  }
  return resolved;
}

function collectInlineRuns(
  nodes: readonly JSONContent[] | undefined,
  into: InlineRun[] = [],
): InlineRun[] {
  if (!nodes?.length) return into;
  for (const node of nodes) {
    if (node.type === "text") {
      if (node.text) {
        into.push({ text: node.text, marks: resolveMarks(node.marks) });
      }
    } else if (node.content?.length) {
      collectInlineRuns(node.content, into);
    }
  }
  return into;
}

function renderInlineRuns(runs: readonly InlineRun[], depth = 0): ReactNode[] {
  const elements: ReactNode[] = [];
  let index = 0;
  while (index < runs.length) {
    const mark = runs[index]!.marks[depth];
    if (!mark) {
      elements.push(runs[index]!.text);
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < runs.length && runs[end]!.marks[depth]?.key === mark.key) {
      end += 1;
    }
    const children = renderInlineRuns(runs.slice(index, end), depth + 1);
    if (mark.kind === "link") {
      elements.push(
        <a key={index} target="_blank" rel="noopener noreferrer" href={mark.href}>
          {children}
        </a>,
      );
    } else if (mark.kind === "bold") {
      elements.push(<strong key={index}>{children}</strong>);
    } else {
      elements.push(<em key={index}>{children}</em>);
    }
    index = end;
  }
  return elements;
}

function renderInlineNodes(nodes: readonly JSONContent[] | undefined): ReactNode {
  const runs = collectInlineRuns(nodes);
  return runs.length > 0 ? renderInlineRuns(runs) : null;
}

function renderDocumentBlocks(nodes: readonly JSONContent[] | undefined): ReactNode[] {
  if (!nodes?.length) return [];
  return nodes.map((node, index) => {
    switch (node.type) {
      case "heading": {
        const level = node.attrs?.level === 1 ? 1 : node.attrs?.level === 3 ? 3 : 2;
        const HeadingTag = level === 1 ? "h1" : level === 2 ? "h2" : "h3";
        return <HeadingTag key={index}>{renderInlineNodes(node.content)}</HeadingTag>;
      }
      case "paragraph":
        return <p key={index}>{renderInlineNodes(node.content)}</p>;
      case "bulletList":
        return <ul key={index}>{renderDocumentBlocks(node.content)}</ul>;
      case "orderedList": {
        const start =
          typeof node.attrs?.start === "number" && node.attrs.start !== 1
            ? node.attrs.start
            : undefined;
        return (
          <ol key={index} start={start}>
            {renderDocumentBlocks(node.content)}
          </ol>
        );
      }
      case "listItem":
        return <li key={index}>{renderDocumentBlocks(node.content)}</li>;
      default:
        return null;
    }
  });
}

/**
 * Render the supported Markdown subset statically through the same TipTap
 * schema and link policy as `RichTextEditor`, supporting SSR without a DOM.
 */
export function MarkdownDocument(props: MarkdownDocumentProps) {
  const { ariaLabel, className, frame = "outlined", value } = props;
  const doc = parseDocumentMarkdown(value);
  return (
    <article aria-label={ariaLabel}>
      <div
        className={cx(
          frame === "outlined" &&
            "overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]",
          className,
        )}
      >
        <div
          role="document"
          aria-label={ariaLabel ?? "Markdown document"}
          className={cx(
            "ProseMirror",
            frame === "flat" ? DOCUMENT_PROSE_CONTENT_CLASS : DOCUMENT_PROSE_CLASS,
          )}
        >
          {renderDocumentBlocks(doc.content)}
        </div>
      </div>
    </article>
  );
}
