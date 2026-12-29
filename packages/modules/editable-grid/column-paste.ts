import type { CellPosition, GridApi } from "ag-grid-community";
import type { ClipboardEvent } from "react";

import type { VisibleRecord } from "@contracts";
import { NumberCellEditorAdapter } from "./cell-editors/number-cell-editor";
import { TextCellEditorAdapter } from "./cell-editors/text-cell-editor";
import type { MetaRowMarker } from "./row-meta-row";

export function columnPasteAnchor(
  event: ClipboardEvent<HTMLDivElement>,
  api: GridApi<VisibleRecord | MetaRowMarker>,
): { position: CellPosition; editing: boolean } | undefined {
  const target = event.target;
  if (
    !(target instanceof Element) ||
    target.closest('[data-grid="editable-row-version"]') !== event.currentTarget
  )
    return undefined;

  // A filter or picker search can take focus while the grid still remembers a cell.
  if (target.closest(".ag-cell-inline-editing, .ag-popup-editor")) {
    const position = api.getEditingCells()[0];
    const editor = position?.column.getColDef().cellEditor;
    if (
      position &&
      target.matches("input, textarea") &&
      (editor === TextCellEditorAdapter || editor === NumberCellEditorAdapter)
    )
      return { position, editing: true };
    return undefined;
  }

  if (target.closest("input, textarea, select, button, a, [contenteditable]")) return undefined;
  const position = api.getFocusedCell();
  const cell = target.closest(".ag-cell");
  if (
    position &&
    cell &&
    cell.getAttribute("col-id") === position.column.getColId() &&
    cell.closest(".ag-row")?.getAttribute("row-index") === String(position.rowIndex)
  )
    return { position, editing: false };
  return undefined;
}
