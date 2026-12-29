import { StrictMode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import type { Schema, VisibleRecord } from "@contracts";
import type { FieldOverrides } from "../../schema-columns";
import { TieredEditableRowVersionGrid } from "../../TieredEditableRowVersionGrid";
import { bootstrapAdvancedGrid } from "../../grid-advanced";
import { bootstrapBasicGrid } from "../../grid-basic";
import type { HostCellEdit, HostStagedCell, HostStaging } from "../../types";
import { useEditableRowVersionGridPreview } from "../../useEditableRowVersionGrid";

const options = new URLSearchParams(location.search);
const advanced = options.has("advanced");
const pasteEnabled = options.has("paste");
if (advanced) bootstrapAdvancedGrid({ allowMissingLicense: true });
else bootstrapBasicGrid();

const schema: Schema = {
  app_id: "test",
  customer_id: "test",
  version: "1",
  models: [
    {
      id: "stock",
      kind: "entity",
      label: "Stock",
      fields: [
        { id: "name", type: "text", label: "Name", required: true },
        { id: "quantity", type: "number", label: "Quantity", required: true },
        { id: "reserve", type: "number", label: "Reserve", required: false },
        { id: "limit", type: "number", label: "Limit", required: true },
      ],
    },
  ],
  change_types: [],
};
const initialRows: VisibleRecord[] = ["Bravo", "Alpha", "Locked"].map((name, index) => ({
  record_id: name,
  version_id: `${name}-v1`,
  effective_start: "2026-01-01",
  values: {
    name: { type: "text", value: name },
    quantity: { type: "number", value: pasteEnabled ? ["20", "30", "10"][index]! : "10" },
    reserve: { type: "number", value: "5" },
    limit: { type: "number", value: "100" },
  },
  custom_fields: [],
}));
const fieldOverrides: FieldOverrides = {
  name: { editable: false },
  limit: { editable: false },
  quantity: {
    validate(value, { row }) {
      return value?.type === "number" && Number(value.value) <= Number(row?.values.limit?.value)
        ? { ok: true }
        : { ok: false, message: "Quantity exceeds the row limit." };
    },
  },
};
const isLocked = (rowKey: string) => rowKey === "Locked";

function HostToolbar() {
  const pendingRef = useRef<HostStagedCell[]>([]);
  const stageGeneration = useRef(0);
  const stageHold = useRef<{ wait: Promise<void>; release: () => void } | null>(null);
  const [rows, setRows] = useState(initialRows);
  const rowsRef = useRef(rows);
  useLayoutEffect(() => {
    rowsRef.current = rows;
  }, [rows]);
  const [staging, setStaging] = useState(0);
  const [pending, setPending] = useState(pendingRef.current);
  const [saves, setSaves] = useState<HostStagedCell[][]>([]);
  const [pastes, setPastes] = useState<ReadonlyArray<readonly HostCellEdit[]>>([]);
  const [stages, setStages] = useState(0);
  const [reverts, setReverts] = useState(0);
  const [mode, setMode] = useState<"edit" | "read">("edit");
  const [singleClickEdit, setSingleClick] = useState(true);
  const [highlightEditableCells, setHighlight] = useState(true);
  const [saving, setSaving] = useState(false);
  const [conflicts, setConflicts] = useState(0);

  function updatePending(next: HostStagedCell[]) {
    pendingRef.current = next;
    setPending(next);
  }

  const onStage: HostStaging["onStage"] = async (edit) => {
    const generation = stageGeneration.current;
    setStages((count) => count + 1);
    setStaging((count) => count + 1);
    try {
      await (stageHold.current?.wait ?? new Promise((resolve) => setTimeout(resolve, 30)));
      if (generation !== stageGeneration.current) return;
      const prior = rows.find((row) => row.record_id === edit.rowKey)?.values[edit.fieldId] ?? null;
      updatePending([
        ...pendingRef.current.filter(
          (cell) => cell.rowKey !== edit.rowKey || cell.fieldId !== edit.fieldId,
        ),
        { ...edit, prior },
      ]);
    } finally {
      setStaging((count) => count - 1);
    }
  };
  const onRevert: HostStaging["onRevert"] = (edit) => {
    setReverts((count) => count + 1);
    updatePending(
      pendingRef.current.filter(
        (cell) => cell.rowKey !== edit.rowKey || cell.fieldId !== edit.fieldId,
      ),
    );
  };
  const onPaste: NonNullable<HostStaging["onPaste"]> = (edits) => {
    const next = pendingRef.current.filter(
      (cell) => !edits.some((edit) => cell.rowKey === edit.rowKey && cell.fieldId === edit.fieldId),
    );
    for (const edit of edits) {
      const prior = rows.find((row) => row.record_id === edit.rowKey)?.values[edit.fieldId] ?? null;
      next.push({ ...edit, prior });
    }
    updatePending(next);
    setPastes((current) => [...current, edits]);
    return { ok: true };
  };

  function adjustLimit(delta: number) {
    setRows((current) =>
      current.map((row) => {
        if (row.record_id !== "Bravo") return row;
        const limit = String(Number(row.values.limit?.value) + delta);
        return { ...row, values: { ...row.values, limit: { type: "number", value: limit } } };
      }),
    );
  }

  function refreshRow(rowKey: string) {
    setRows((current) =>
      current.map((row) =>
        row.record_id === rowKey
          ? {
              ...row,
              version_id: `${row.version_id}+`,
              values: { ...row.values, quantity: { type: "number", value: "40" } },
            }
          : row,
      ),
    );
  }

  const { controller, surfaceProps } = useEditableRowVersionGridPreview({
    modelId: "stock",
    model: "stock",
    asOf: "2026-01-01",
    scope: { appId: "test", customerId: "test" },
    schema,
    rows,
    mode,
    fieldOverrides,
    rowReadOnly: isLocked,
    hostStaging: {
      pending,
      onStage,
      onRevert,
      trackActiveEdit: true,
      onPaste: pasteEnabled ? onPaste : undefined,
    },
  });
  const columnDefs = useMemo(
    () =>
      surfaceProps.columnDefs.map((col) =>
        pasteEnabled && col.colId === "name" ? { ...col, filter: "agTextColumnFilter" } : col,
      ),
    [surfaceProps.columnDefs],
  );
  const { activeEdit, cancelActiveEdit, commitActiveEdit } = controller;
  const canSave = (pending.length > 0 || activeEdit !== null) && activeEdit?.valid !== false;

  return (
    <>
      <button
        disabled={!canSave || saving}
        onClick={async () => {
          setSaving(true);
          try {
            if ((await commitActiveEdit()) && pendingRef.current.length > 0) {
              const saved = pendingRef.current;
              const isStale = saved.some(
                (edit) =>
                  rowsRef.current.find((row) => row.record_id === edit.rowKey)?.version_id !==
                  edit.baseVersion,
              );
              if (isStale) {
                setConflicts((count) => count + 1);
                return;
              }
              setRows((current) =>
                current.map((row) => {
                  const edits = saved.filter((edit) => edit.rowKey === row.record_id);
                  if (!edits.length) return row;
                  const values = { ...row.values };
                  for (const edit of edits) {
                    if (edit.value === null) delete values[edit.fieldId];
                    else values[edit.fieldId] = edit.value;
                  }
                  return { ...row, version_id: `${row.version_id}+`, values };
                }),
              );
              setSaves((current) => [...current, saved]);
              updatePending([]);
            }
          } finally {
            setSaving(false);
          }
        }}
      >
        Save
      </button>
      <button
        disabled={(!pending.length && !activeEdit && !staging) || saving}
        onClick={() => {
          cancelActiveEdit();
          stageGeneration.current += 1;
          updatePending([]);
        }}
      >
        Discard
      </button>
      <button onClick={() => setMode((current) => (current === "edit" ? "read" : "edit"))}>
        Switch mode
      </button>
      <button onClick={() => setSingleClick((current) => !current)}>Switch click mode</button>
      <button onClick={() => setHighlight((current) => !current)}>Switch highlight</button>
      <button onClick={() => adjustLimit(10)}>Raise limit</button>
      <button onClick={() => adjustLimit(-10)}>Lower limit</button>
      <button onClick={() => refreshRow("Alpha")}>Refresh Alpha</button>
      <button onClick={() => refreshRow("Bravo")}>Refresh Bravo</button>
      <button
        onClick={() => {
          if (stageHold.current) {
            stageHold.current.release();
            stageHold.current = null;
          } else {
            const { promise, resolve } = Promise.withResolvers<void>();
            stageHold.current = { wait: promise, release: resolve };
          }
        }}
      >
        Toggle stage hold
      </button>
      <output aria-label="Stages in flight">{staging}</output>
      <output aria-label="Active draft">{JSON.stringify(activeEdit)}</output>
      <output aria-label="Saves">{JSON.stringify(saves)}</output>
      {pasteEnabled ? <output aria-label="Pastes">{JSON.stringify(pastes)}</output> : null}
      <output aria-label="Stages">{stages}</output>
      <output aria-label="Reverts">{reverts}</output>
      <output aria-label="Version conflicts">{conflicts}</output>
      <div style={{ width: 850, height: 400 }} className="h-full w-full">
        <TieredEditableRowVersionGrid
          {...surfaceProps}
          columnDefs={columnDefs}
          analytics={advanced ? "advanced" : "basic"}
          highlightEditableCells={highlightEditableCells}
          singleClickEdit={singleClickEdit}
        />
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HostToolbar />
  </StrictMode>,
);
