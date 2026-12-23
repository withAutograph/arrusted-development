import { useRef, useState, type KeyboardEvent } from "react";
import type { FieldValue } from "@contracts";

import { TextArea, TextField } from "../../FormControls";
import type { EditorContext, EditorProps, FieldEditor } from "../protocol";

export type TextCellEditorValue = string;

function TextCellEditorComponent(props: EditorProps<TextCellEditorValue>) {
  const { initialValue, onCancel, onCommit, onDraftChange, onNavigate } = props;
  const multiline = /[\r\n]/u.test(initialValue);
  const [value, setValue] = useState(initialValue);
  const finishedRef = useRef(false);

  function commit() {
    if (finishedRef.current) {
      return;
    }
    finishedRef.current = true;
    onCommit(value);
  }

  function cancel() {
    if (finishedRef.current) {
      return;
    }
    finishedRef.current = true;
    onCancel();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (event.key === "Enter" && !(multiline && event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      commit();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
    if (event.key === "Tab" && onNavigate) {
      event.preventDefault();
      event.stopPropagation();
      commit();
      onNavigate(event.shiftKey ? "previous" : "next");
    }
  }

  const controlProps = {
    "aria-label": props.context.fieldType.label ?? props.context.fieldId,
    autoFocus: true,
    value,
    onBlur: commit,
    onKeyDown: handleKeyDown,
    onValueChange: (next: string) => {
      setValue(next);
      onDraftChange?.(next);
    },
  };

  return multiline ? <TextArea {...controlProps} /> : <TextField {...controlProps} size="sm" />;
}

export const TextCellEditor: FieldEditor<
  TextCellEditorValue,
  Extract<FieldValue, { type: "text" }>
> = {
  Component: TextCellEditorComponent,
  mode: "inline",
  parse: (fieldValue) => fieldValue?.value ?? "",
  serialize: (uiValue, _ctx: EditorContext) => ({ type: "text", value: uiValue }),
};
