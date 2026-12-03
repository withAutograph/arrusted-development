"use client";

import { useEffect, useId, useMemo, useReducer, useRef, useState, type RefObject } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";

import { Button } from "../../components/Button";
import { NativeSelect } from "../../components/Listbox";
import { cx, focusRing } from "../../components/utils";
import {
  isSafeDocumentUrl,
  normalizeDocumentMarkdown,
  validateDocumentMarkdown,
  type DocumentValidation,
} from "./document-safety";

export type RichTextEditorProps = {
  value: string;
  /** Compare edits with this saved value. The first value is the default baseline. */
  baselineValue?: string;
  readOnly?: boolean;
  ariaLabel?: string;
  onChange?: (markdown: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onValidationChange?: (validation: DocumentValidation) => void;
  className?: string;
};

function documentExtensions(openLinks: boolean) {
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
    Markdown.configure({
      indentation: { style: "space", size: 2 },
      // GFM tables are outside this kit. Disabling GFM preserves their source
      // as ordinary text instead of parsing a node the editor cannot represent.
      markedOptions: { gfm: false, breaks: false },
    }),
  ];
}

function canonicalizeWithEditor(editor: Editor, markdown: string): string {
  if (!editor.markdown) return markdown;
  try {
    const parsed = editor.markdown.parse(markdown);
    const docJson = parsed.content?.length
      ? editor.schema.nodeFromJSON(parsed).toJSON()
      : { type: "doc", content: [{ type: "paragraph" }] };
    return editor.markdown.serialize(docJson);
  } catch {
    return markdown;
  }
}

export function RichTextEditor(props: RichTextEditorProps) {
  const {
    value,
    baselineValue,
    readOnly = false,
    ariaLabel = "Document content",
    onChange,
    onDirtyChange,
    onValidationChange,
    className,
  } = props;
  const normalizedValue = normalizeDocumentMarkdown(value);
  const [initialBaseline] = useState(normalizedValue);
  const normalizedBaseline =
    baselineValue === undefined ? initialBaseline : normalizeDocumentMarkdown(baselineValue);
  const rawBaselineRef = useRef(normalizedBaseline);
  const baselineCacheRef = useRef<{ raw: string; canonical: string } | null>(null);
  const lastSyncedRef = useRef<{ editor: Editor; value: string } | null>(null);
  const lastValidatedMarkdownRef = useRef<string | null>(null);
  const callbacksRef = useRef({ onChange, onDirtyChange, onValidationChange });
  const [linkEditorOpen, setLinkEditorOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [, renderToolbar] = useReducer((count: number) => count + 1, 0);
  const linkInputId = useId();
  const linkButtonRef = useRef<HTMLButtonElement>(null);
  const extensions = useMemo(() => documentExtensions(readOnly), [readOnly]);

  function getCanonicalBaseline(currentEditor: Editor): string {
    const raw = rawBaselineRef.current;
    if (baselineCacheRef.current?.raw !== raw) {
      baselineCacheRef.current = {
        raw,
        canonical: canonicalizeWithEditor(currentEditor, raw),
      };
    }
    return baselineCacheRef.current.canonical;
  }

  useEffect(() => {
    callbacksRef.current = { onChange, onDirtyChange, onValidationChange };
    rawBaselineRef.current = normalizedBaseline;
  });

  const editor = useEditor(
    {
      extensions,
      content: normalizedValue,
      contentType: "markdown",
      editable: !readOnly,
      immediatelyRender: false,
      editorProps: {
        attributes: {
          "aria-label": ariaLabel,
          ...(readOnly ? { role: "document" } : { role: "textbox", "aria-multiline": "true" }),
          class:
            "min-h-[180px] px-[var(--space-4)] py-[var(--space-3)] text-[length:var(--text-body)] leading-[var(--leading-prose)] text-[var(--color-text-primary)] outline-none [&_a]:text-[var(--color-action-primary-ink)] [&_a]:underline [&_h1]:mb-[var(--space-4)] [&_h1]:text-[length:var(--text-page-title)] [&_h1]:font-[var(--font-weight-semibold)] [&_h2]:mb-[var(--space-3)] [&_h2]:text-[length:var(--text-section-title)] [&_h2]:font-[var(--font-weight-semibold)] [&_h3]:mb-[var(--space-2)] [&_h3]:text-[length:var(--text-title)] [&_h3]:font-[var(--font-weight-semibold)] [&_ol]:list-decimal [&_ol]:pl-[var(--space-6)] [&_p]:mb-[var(--space-3)] [&_ul]:list-disc [&_ul]:pl-[var(--space-6)]",
        },
        handlePaste(view, event) {
          const text = event.clipboardData?.getData("text/plain");
          if (text === undefined) return false;
          event.preventDefault();
          view.dispatch(view.state.tr.insertText(text));
          return true;
        },
      },
      onUpdate({ editor: currentEditor }) {
        const markdown = currentEditor.getMarkdown();
        lastSyncedRef.current = {
          editor: currentEditor,
          value: normalizeDocumentMarkdown(markdown),
        };
        callbacksRef.current.onChange?.(markdown);
        callbacksRef.current.onDirtyChange?.(markdown !== getCanonicalBaseline(currentEditor));
        if (lastValidatedMarkdownRef.current !== markdown) {
          lastValidatedMarkdownRef.current = markdown;
          callbacksRef.current.onValidationChange?.(validateDocumentMarkdown(markdown));
        }
      },
      onSelectionUpdate() {
        renderToolbar();
      },
      onTransaction() {
        renderToolbar();
      },
    },
    [readOnly],
  );

  useEffect(() => {
    editor?.setEditable(!readOnly);
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor) return;
    rawBaselineRef.current = normalizedBaseline;
    callbacksRef.current.onDirtyChange?.(editor.getMarkdown() !== getCanonicalBaseline(editor));
  }, [editor, normalizedBaseline]);

  useEffect(() => {
    if (
      !editor ||
      (lastSyncedRef.current?.editor === editor && lastSyncedRef.current.value === normalizedValue)
    ) {
      return;
    }
    lastSyncedRef.current = { editor, value: normalizedValue };
    const canonicalValue = canonicalizeWithEditor(editor, normalizedValue);
    if (editor.getMarkdown() === canonicalValue) return;
    editor.commands.setContent(normalizedValue, {
      contentType: "markdown",
      emitUpdate: false,
    });
    callbacksRef.current.onDirtyChange?.(editor.getMarkdown() !== getCanonicalBaseline(editor));
  }, [editor, normalizedValue]);

  useEffect(() => {
    if (lastValidatedMarkdownRef.current === value) return;
    lastValidatedMarkdownRef.current = value;
    callbacksRef.current.onValidationChange?.(validateDocumentMarkdown(value));
  }, [value]);

  if (!editor) {
    return (
      <div
        aria-label={ariaLabel}
        className={cx(
          "min-h-[180px] rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]",
          className,
        )}
      />
    );
  }

  function openLinkEditor() {
    setLinkValue(String(editor?.getAttributes("link").href ?? ""));
    setLinkError(null);
    setLinkEditorOpen(true);
  }

  function emitCurrentValidation() {
    const markdown = editor?.getMarkdown() ?? normalizedValue;
    lastValidatedMarkdownRef.current = markdown;
    callbacksRef.current.onValidationChange?.(validateDocumentMarkdown(markdown));
  }

  function closeLinkEditor() {
    setLinkEditorOpen(false);
    emitCurrentValidation();
    window.requestAnimationFrame(() => linkButtonRef.current?.focus());
  }

  function applyLink() {
    if (!editor) return;
    const href = linkValue.trim();
    if (!isSafeDocumentUrl(href)) {
      const validation: DocumentValidation = {
        valid: false,
        issues: [
          { code: "unsafe_link", message: "Enter a safe web, email, phone, or relative URL." },
        ],
      };
      setLinkError(validation.issues[0]!.message);
      callbacksRef.current.onValidationChange?.(validation);
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    setLinkError(null);
    setLinkEditorOpen(false);
    emitCurrentValidation();
  }

  return (
    <div
      className={cx(
        "overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)]",
        className,
      )}
      onKeyDown={(event) => {
        if (!readOnly && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
          event.preventDefault();
          openLinkEditor();
        }
      }}
    >
      {!readOnly ? (
        <>
          <EditorToolbar
            editor={editor}
            onEditLink={openLinkEditor}
            linkButtonRef={linkButtonRef}
          />
          {linkEditorOpen ? (
            <div
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.defaultPrevented) {
                  event.preventDefault();
                  event.stopPropagation();
                  closeLinkEditor();
                }
              }}
              className="flex flex-wrap items-end gap-[var(--space-2)] border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] px-[var(--space-3)] py-[var(--space-2)]"
            >
              <div className="grid min-w-[240px] flex-1 gap-[var(--space-1)]">
                <label
                  htmlFor={linkInputId}
                  className="text-[length:var(--text-caption)] font-[var(--font-weight-medium)] text-[var(--color-text-secondary)]"
                >
                  Link URL
                </label>
                <input
                  id={linkInputId}
                  value={linkValue}
                  onChange={(event) => {
                    setLinkValue(event.target.value);
                    setLinkError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.stopPropagation();
                      applyLink();
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      closeLinkEditor();
                    }
                  }}
                  aria-invalid={linkError ? true : undefined}
                  aria-describedby={linkError ? `${linkInputId}-error` : undefined}
                  autoFocus
                  className={cx(
                    "h-[var(--size-control-sm)] rounded-[var(--radius-control)] border border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] px-[var(--space-2)] text-[length:var(--text-control-sm)]",
                    focusRing,
                  )}
                />
                {linkError ? (
                  <span
                    id={`${linkInputId}-error`}
                    role="alert"
                    className="text-[length:var(--text-caption)] text-[var(--color-status-danger)]"
                  >
                    {linkError}
                  </span>
                ) : null}
              </div>
              <Button size="sm" intent="primary" onClick={applyLink}>
                Apply link
              </Button>
              {editor.isActive("link") ? (
                <Button
                  size="sm"
                  onClick={() => {
                    editor.chain().focus().unsetLink().run();
                    setLinkEditorOpen(false);
                  }}
                >
                  Remove link
                </Button>
              ) : null}
              <Button size="sm" intent="ghost" onClick={closeLinkEditor}>
                Cancel
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
      <EditorContent editor={editor} />
    </div>
  );
}

function EditorToolbar(props: {
  editor: Editor;
  onEditLink: () => void;
  linkButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  const { editor, onEditLink, linkButtonRef } = props;
  const blockStyleId = useId();

  return (
    <div
      role="toolbar"
      aria-label="Text formatting"
      className="flex flex-wrap items-center gap-[var(--space-1)] border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-subtle)] p-[var(--space-2)]"
    >
      <label className="sr-only" htmlFor={blockStyleId}>
        Block style
      </label>
      <NativeSelect
        id={blockStyleId}
        ariaLabel="Block style"
        value={activeBlock(editor)}
        options={[
          { value: "0", label: "Paragraph" },
          { value: "1", label: "Heading 1" },
          { value: "2", label: "Heading 2" },
          { value: "3", label: "Heading 3" },
        ]}
        onValueChange={(value) => {
          const level = Number(value);
          if (level === 0) editor.chain().focus().setParagraph().run();
          else
            editor
              .chain()
              .focus()
              .toggleHeading({ level: level as 1 | 2 | 3 })
              .run();
        }}
        className="w-[140px]"
      />
      <ToolbarButton
        label="Bold"
        active={editor.isActive("bold")}
        onClick={() => editor.chain().focus().toggleBold().run()}
      />
      <ToolbarButton
        label="Italic"
        active={editor.isActive("italic")}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      />
      <ToolbarButton
        label="Bulleted list"
        active={editor.isActive("bulletList")}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      />
      <ToolbarButton
        label="Numbered list"
        active={editor.isActive("orderedList")}
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
      />
      <ToolbarButton
        label="Link"
        active={editor.isActive("link")}
        onClick={onEditLink}
        buttonRef={linkButtonRef}
      />
    </div>
  );
}

function ToolbarButton(props: {
  label: string;
  active: boolean;
  onClick: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <button
      type="button"
      ref={props.buttonRef}
      aria-label={props.label}
      aria-pressed={props.active}
      onClick={props.onClick}
      className={cx(
        "h-[var(--size-control-sm)] rounded-[var(--radius-control)] border px-[var(--space-2)] text-[length:var(--text-control-sm)] font-[var(--font-weight-medium)]",
        props.active
          ? "border-[var(--color-action-primary)] bg-[var(--color-bg-selected)] text-[var(--color-action-primary-ink)]"
          : "border-[var(--color-border-strong)] bg-[var(--color-bg-surface)] text-[var(--color-text-secondary)]",
        focusRing,
      )}
    >
      {props.label}
    </button>
  );
}

function activeBlock(editor: Editor): string {
  if (editor.isActive("heading", { level: 1 })) return "1";
  if (editor.isActive("heading", { level: 2 })) return "2";
  if (editor.isActive("heading", { level: 3 })) return "3";
  return "0";
}
