// The text leaf uses an inline input for ordinary values and a popup textarea
// for stored multiline text. Tab uses AG Grid's editor value and navigation.
// Enter/blur commit directly, and Escape cancels even when a draft is mirrored.

import { useRef, type ReactElement } from "react";
import { useGridCellEditor, type CustomCellEditorProps } from "ag-grid-react";

import { TextCellEditor as TextCellEditorLeaf } from "@autograph/components";
import type { EditorContext, FieldTypeMeta } from "@autograph/components";
import type { VisibleRecord } from "@contracts";

import { useTrackedDraft, type TrackedDraftParams } from "./active-draft";
import { fieldTypeMetaFromParams, rowKeyFromParams } from "./shared";

export type TextCellEditorAdapterParams = {
  fieldType?: FieldTypeMeta;
  revalidateCell?: (row: VisibleRecord, fieldId: string) => void;
};

export function TextCellEditorAdapter(
  props: CustomCellEditorProps<VisibleRecord, string> &
    TextCellEditorAdapterParams &
    TrackedDraftParams,
): ReactElement {
  const startingValue = useRef(props.value).current;
  const draftChanged = useRef(false);
  const fieldId = String(props.column.getColId());
  const revalidate = () => {
    if (props.data) props.revalidateCell?.(props.data, fieldId);
  };
  const originalText = startingValue == null ? "" : String(startingValue);
  const multiline = isMultilineText(originalText);
  // The grid can finish an edit before the input's blur handler runs.
  const tracked = useTrackedDraft(props, originalText, "text", (value) => value);
  useGridCellEditor({
    isCancelAfterEnd: () => {
      if (tracked.invalid()) return true;
      if (draftChanged.current) return false;
      revalidate();
      return true;
    },
  });
  // The textarea uses LF internally. Keep the original value if the draft
  // returns to the initial text, including stored CRLF and unset values.
  const initialValue = multiline ? originalText.replace(/\r\n?/gu, "\n") : originalText;
  const context: EditorContext = {
    rowKey: rowKeyFromParams(props),
    fieldId,
    fieldType: fieldTypeMetaFromParams(props, "text"),
  };

  const editor = (
    <TextCellEditorLeaf.Component
      initialValue={initialValue}
      context={context}
      commitOnBlur={!props.draftTracker}
      draftError={tracked.error}
      onDraftChange={(next) => {
        if (next !== null && next !== initialValue) draftChanged.current = true;
        if (props.draftTracker) tracked.change(next === initialValue ? originalText : (next ?? ""));
        else props.onValueChange(next === null || next === initialValue ? startingValue : next);
      }}
      onCommit={(next) => {
        const unchanged = next === initialValue;
        const storedBlank = typeof startingValue === "string" && startingValue.trim() === "";
        // A deliberate restore can clear an invalid mark. Blank text would clear the cell.
        if (!draftChanged.current || (unchanged && storedBlank)) {
          revalidate();
        } else {
          props.node.setDataValue(props.column, unchanged ? startingValue : next, "edit");
        }
        props.api.stopEditing(true);
      }}
      onCancel={() => {
        props.api.stopEditing(true);
      }}
    />
  );

  return multiline ? (
    <div className="min-w-[var(--size-editor-popover-sm)] rounded-[var(--radius-panel)] bg-[var(--color-bg-surface)] shadow-[var(--shadow-raised)]">
      {editor}
    </div>
  ) : (
    editor
  );
}

export function isMultilineText(value: unknown): boolean {
  return typeof value === "string" && /[\r\n]/u.test(value);
}
