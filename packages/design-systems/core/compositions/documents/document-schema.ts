import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";

import { isSafeDocumentUrl } from "./document-safety";

export const DOCUMENT_MARKDOWN_OPTIONS = {
  indentation: { style: "space", size: 2 },
  // GFM tables are outside this kit. Disabling GFM preserves their source
  // as ordinary text instead of parsing a node the editor cannot represent.
  markedOptions: { gfm: false, breaks: false },
} as const;

export const DOCUMENT_PROSE_CONTENT_CLASS =
  "text-[length:var(--text-body)] leading-[var(--leading-prose)] text-[var(--color-text-primary)] outline-none [&_a]:text-[var(--color-link)] [&_a:hover]:text-[var(--color-link-hover)] [&_a]:underline [&_h1]:mb-[var(--space-4)] [&_h1]:text-[length:var(--text-page-title)] [&_h1]:font-[var(--font-weight-semibold)] [&_h2]:mb-[var(--space-3)] [&_h2]:text-[length:var(--text-section-title)] [&_h2]:font-[var(--font-weight-semibold)] [&_h3]:mb-[var(--space-2)] [&_h3]:text-[length:var(--text-title)] [&_h3]:font-[var(--font-weight-semibold)] [&_ol]:list-decimal [&_ol]:pl-[var(--space-6)] [&_p]:mb-[var(--space-3)] [&_ul]:list-disc [&_ul]:pl-[var(--space-6)]";

export const DOCUMENT_PROSE_CLASS = `min-h-[180px] px-[var(--space-4)] py-[var(--space-3)] ${DOCUMENT_PROSE_CONTENT_CLASS}`;

export function documentExtensions(openLinks: boolean) {
  return [
    StarterKit.configure({
      blockquote: false,
      code: false,
      codeBlock: false,
      hardBreak: false,
      horizontalRule: false,
      strike: false,
      trailingNode: false,
      underline: false,
      heading: { levels: [1, 2, 3] },
      link: {
        autolink: false,
        linkOnPaste: false,
        openOnClick: openLinks,
        defaultProtocol: "https",
        isAllowedUri: (url) => isSafeDocumentUrl(url),
        HTMLAttributes: {
          rel: "noopener noreferrer",
          target: "_blank",
        },
      },
    }),
    Markdown.configure(DOCUMENT_MARKDOWN_OPTIONS),
  ];
}
