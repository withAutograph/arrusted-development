"use client";

import { RichTextEditor } from "./RichTextEditor";

export type MarkdownDocumentProps = {
  value: string;
  ariaLabel?: string;
  className?: string;
};

/** Render the supported Markdown subset through the same safe schema as the editor. */
export function MarkdownDocument(props: MarkdownDocumentProps) {
  return (
    <article aria-label={props.ariaLabel}>
      <RichTextEditor
        value={props.value}
        baselineValue={props.value}
        readOnly
        ariaLabel={props.ariaLabel ?? "Markdown document"}
        className={props.className}
      />
    </article>
  );
}
