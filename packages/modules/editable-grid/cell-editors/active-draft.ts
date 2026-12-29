import { useLayoutEffect, useRef, useState } from "react";
import type { CustomCellEditorProps } from "ag-grid-react";

import type { FieldValue, VisibleRecord } from "@contracts";

export type EditorDraft = {
  rowKey: string;
  fieldId: string;
  versionId: VisibleRecord["version_id"];
  text: string;
  // The primitive the existing column setter accepts. Undefined indicates a parse error.
  value: string | undefined;
  type: FieldValue["type"];
  editable: () => boolean;
};

export type EditorDraftTracker = {
  start: (
    owner: object,
    draft: EditorDraft,
    reportError: (error: string | undefined) => void,
  ) => void;
  change: (owner: object, draft: EditorDraft) => void;
  end: (owner: object) => void;
  hasError: (owner: object) => boolean;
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
    versionId: props.data?.version_id,
    text: initialText,
    value: parse(initialText),
    type,
    editable: () => column.isCellEditable(node),
  });
  const [error, setError] = useState<string>();

  useLayoutEffect(() => {
    if (!draftTracker) return;
    draftTracker.start(initial, initial.current, setError);
    return () => draftTracker.end(initial);
  }, [draftTracker]);

  return {
    error,
    change(text: string) {
      if (!draftTracker) return;
      const draft = { ...initial.current, text, value: parse(text) };
      draftTracker.change(initial, draft);
      // Keep the candidate even when current row context rejects it. The
      // editor's isCancelAfterEnd checks the latest context at commit time.
      onValueChange(draft.value);
    },
    invalid: () => draftTracker?.hasError(initial) ?? false,
  };
}
