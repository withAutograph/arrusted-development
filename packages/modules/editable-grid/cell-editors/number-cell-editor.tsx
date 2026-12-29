// AG Grid cellEditor adapter wrapping the design-system NumberCellEditor leaf.
//
// Mode: INLINE. The leaf renders a single `<TextField>` with inline validation
// hint; it fits the cell row. Same lifecycle bridge as the text adapter.
//
// FieldValue type emitted: "number" (decimal string).

import { useRef, type ReactElement } from "react";
import { useGridCellEditor, type CustomCellEditorProps } from "ag-grid-react";

import { NumberCellEditor as NumberCellEditorLeaf } from "@autograph/components";
import type { VisibleRecord } from "@contracts";
import type { EditorContext } from "@autograph/components";

import { normalizeDecimalInput } from "../../../design-systems/core/components/editors/decimal";
import { useTrackedDraft, type TrackedDraftParams } from "./active-draft";
import { fieldTypeMetaFromParams, rowKeyFromParams, type LeafCellEditorParams } from "./shared";

export function NumberCellEditorAdapter(
  props: CustomCellEditorProps<VisibleRecord, string> & LeafCellEditorParams & TrackedDraftParams,
): ReactElement {
  const initialValue = useRef(props.value == null ? "" : String(props.value)).current;
  const fieldId = String(props.column.getColId());
  const context: EditorContext = {
    rowKey: rowKeyFromParams(props),
    fieldId,
    fieldType: fieldTypeMetaFromParams(props, "number"),
  };

  const tracked = useTrackedDraft(props, initialValue, "number", parseDraft);
  useGridCellEditor({ isCancelAfterEnd: tracked.invalid });

  return (
    <NumberCellEditorLeaf.Component
      initialValue={initialValue}
      context={context}
      commitOnBlur={!props.draftTracker}
      draftError={tracked.error}
      onDraftChange={(next) => tracked.change(next ?? "")}
      onCommit={(next) => {
        // See text-cell-editor.tsx for the rationale on direct setDataValue.
        props.node.setDataValue(props.column, next, "edit");
        props.api.stopEditing(true);
      }}
      onCancel={() => {
        props.api.stopEditing(true);
      }}
    />
  );
}

function parseDraft(text: string): string | undefined {
  return text.trim() === "" ? "" : (normalizeDecimalInput(text) ?? undefined);
}
