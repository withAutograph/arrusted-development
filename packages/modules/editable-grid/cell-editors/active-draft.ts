import { useLayoutEffect, useRef, useState } from "react";
import type { CustomCellEditorProps } from "ag-grid-react";

import type { FieldValue, VisibleRecord } from "@contracts";

export type EditorDraft = {
  rowKey: string;
  fieldId: string;
  text: string;
  // The primitive the existing column setter accepts. Undefined indicates a parse error.
  value: string | undefined;
  type: FieldValue["type"];
  editable: () => boolean;
};

export type EditorDraftTracker = {
  start: (owner: object, draft: EditorDraft) => void;
  change: (owner: object, draft: EditorDraft) => void;
  end: (owner: object) => void;
  validate: (draft: EditorDraft) => string | undefined;
};

export type TrackedDraftParams = { draftTracker?: EditorDraftTracker };

export function useTrackedDraft(
  props: CustomCellEditorProps<VisibleRecord, string> & TrackedDraftParams,
  initialText: string,
  type: "number" | "text",
  parse: (text: string) => string | undefined,
) {
  const { draftTracker, node, column, onValueChange } = props;
  const initial = useRef<EditorDraft>({
    rowKey: props.data?.record_id ?? "",
    fieldId: column.getColId(),
    text: initialText,
    value: parse(initialText),
    type,
    editable: () => column.isCellEditable(node),
  });
  const draft = useRef(initial.current);
  const [displayed, setDisplayed] = useState(initial.current);

  useLayoutEffect(() => {
    if (!draftTracker) return;
    draftTracker.start(initial, draft.current);
    return () => draftTracker.end(initial);
  }, [draftTracker]);

  return {
    error: draftTracker?.validate(displayed),
    change(text: string) {
      if (!draftTracker) return;
      draft.current = { ...initial.current, text, value: parse(text) };
      setDisplayed(draft.current);
      draftTracker.change(initial, draft.current);
      // Keep the candidate even when current row context rejects it. The
      // editor's isCancelAfterEnd checks the latest context at commit time.
      onValueChange(draft.current.value);
    },
    invalid: () => draftTracker?.validate(draft.current) !== undefined,
  };
}
