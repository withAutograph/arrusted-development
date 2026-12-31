import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { GridApi } from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import type { KernelClient, Schema, VisibleRecord } from "@contracts";

import { bootstrapBasicGrid } from "../grid-basic";
import { useEditableRowVersionGrid } from "../index";
import type { MetaRowMarker } from "../row-meta-row";

const SCHEMA: Schema = {
  app_id: "demo",
  customer_id: "demo",
  version: "1",
  models: [
    {
      id: "widget",
      kind: "entity",
      label: "Widget",
      fields: [
        { id: "notes", label: "Notes", type: "text", required: false },
        { id: "name", label: "Name", type: "text", required: true },
        { id: "active", label: "Active", type: "bool", required: false },
      ],
    },
  ],
  change_types: [
    { id: "widget_update", label: "Update", target_model: "widget", touches: [], required: [] },
  ],
};

const ROW: VisibleRecord = {
  record_id: "w-1",
  effective_start: "2026-01-01",
  values: {
    notes: { type: "text", value: "First note\r\nSecond note" },
    name: { type: "text", value: "North" },
    active: { type: "bool", value: true },
  },
  custom_fields: [],
};

const ROWS = [ROW];

beforeAll(bootstrapBasicGrid);

async function mountGrid(rows = ROWS) {
  const client = {
    postJson: vi.fn(async () => ({ id: 7, schema_revision_id: "1" })),
    getJson: vi.fn(async () => []),
  } as unknown as KernelClient;
  let api: GridApi<VisibleRecord | MetaRowMarker> | undefined;
  let controller: ReturnType<typeof useEditableRowVersionGrid>["controller"];

  function Grid() {
    const { surfaceProps, controller: current } = useEditableRowVersionGrid({
      modelId: "widget",
      asOf: "2026-10-17",
      scope: { appId: "demo", customerId: "demo" },
      rows,
      client,
      schema: SCHEMA,
      model: "widget",
      changeTypeId: "widget_update",
    });
    controller = current;
    return (
      <AgGridReact<VisibleRecord | MetaRowMarker>
        rowData={surfaceProps.rows}
        getRowId={({ data }) => data.record_id}
        columnDefs={surfaceProps.columnDefs}
        animateRows={false}
        suppressColumnVirtualisation
        stopEditingWhenCellsLoseFocus
        onGridReady={(event) => {
          api = event.api;
          surfaceProps.onGridReady(event);
        }}
      />
    );
  }

  const { container } = render(<Grid />);
  container.querySelector<HTMLElement>(".ag-root-wrapper")!.style.position = "relative";
  await waitFor(() => expect(api?.getDisplayedRowAtIndex(0)).toBeDefined());
  const gridApi = api!;
  return {
    async edit(fieldId: string, label: string) {
      act(() => {
        gridApi.setFocusedCell(0, fieldId);
        gridApi.startEditingCell({ rowIndex: 0, colKey: fieldId });
      });
      return screen.findByRole("textbox", { name: label });
    },
    flagName() {
      act(() => {
        controller.stageBulkUpdate({
          rows: [{ rowKey: "w-1" }],
          values: {},
          bulkGroupId: "preview-1",
          initialInvalidCells: { name: "Confirm the imported name" },
        });
      });
    },
    pasteBoolean(value: string) {
      act(() => {
        gridApi.getDisplayedRowAtIndex(0)!.setDataValue("active", value, "paste");
      });
    },
    pending(fieldId: string) {
      return controller.pendingChangesByRow
        .get("w-1")
        ?.fieldChanges.find((change) => change.fieldId === fieldId)?.next;
    },
    get focusedCell() {
      return gridApi.getFocusedCell()?.column.getColId();
    },
    get dirtyCount() {
      return controller.dirtyCount;
    },
    get invalidCellCount() {
      return controller.invalidCellCount;
    },
    save() {
      return controller.save();
    },
  };
}

describe("editable grid values", () => {
  it("keeps both lines during a small edit and commits on Enter", async () => {
    const grid = await mountGrid();
    const notes = await grid.edit("notes", "Notes");
    const user = userEvent.setup();
    await user.type(notes, "!", { initialSelectionStart: 10, initialSelectionEnd: 10 });
    await user.keyboard("{Enter}");

    expect(grid.pending("notes")).toEqual({
      type: "text",
      value: "First note!\nSecond note",
    });
  });

  it("commits on Tab and opens the next ordinary text editor", async () => {
    const grid = await mountGrid();
    const notes = await grid.edit("notes", "Notes");
    fireEvent.change(notes, { target: { value: "First note\nUpdated second note" } });
    await userEvent.setup().keyboard("{Tab}");

    expect(grid.pending("notes")).toEqual({
      type: "text",
      value: "First note\nUpdated second note",
    });
    expect(grid.focusedCell).toBe("name");
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
  });

  it("stages nothing when restoring or cancelling a multiline edit", async () => {
    const grid = await mountGrid();
    const restored = await grid.edit("notes", "Notes");
    fireEvent.change(restored, { target: { value: "Temporary\ntext" } });
    fireEvent.change(restored, { target: { value: "First note\nSecond note" } });
    await userEvent.setup().keyboard("{Enter}");
    expect(grid.dirtyCount).toBe(0);

    const notes = await grid.edit("notes", "Notes");
    fireEvent.change(notes, { target: { value: "Discard\nthis" } });
    await userEvent.setup().keyboard("{Escape}");
    expect(grid.dirtyCount).toBe(0);
  });

  it("clears a refused text edit when the original value is committed again", async () => {
    const grid = await mountGrid();
    const user = userEvent.setup();
    const name = await grid.edit("name", "Name");
    await user.clear(name);
    await user.keyboard("{Enter}");
    expect(grid.invalidCellCount).toBe(1);

    const cancelled = await grid.edit("name", "Name");
    await user.clear(cancelled);
    await user.type(cancelled, "East");
    await user.keyboard("{Escape}");
    expect(grid.invalidCellCount).toBe(1);
    expect(grid.dirtyCount).toBe(0);

    const restored = await grid.edit("name", "Name");
    await user.clear(restored);
    await user.type(restored, "North");
    await user.keyboard("{Enter}");
    expect(grid.invalidCellCount).toBe(0);
    expect(grid.dirtyCount).toBe(0);

    grid.pasteBoolean("false");
    await act(async () => {
      expect(await grid.save()).toMatchObject({ savedStageCount: 1 });
    });
  });

  it("clears the refusal and navigates when Tab restores the original text", async () => {
    const grid = await mountGrid();
    const user = userEvent.setup();
    await user.clear(await grid.edit("name", "Name"));
    await user.keyboard("{Enter}");
    expect(grid.invalidCellCount).toBe(1);

    const name = await grid.edit("name", "Name");
    fireEvent.change(name, { target: { value: "Elsewhere" } });
    fireEvent.change(name, { target: { value: "North" } });
    await user.keyboard("{Tab}");
    expect(grid.invalidCellCount).toBe(0);
    expect(grid.dirtyCount).toBe(0);
    expect(grid.focusedCell).not.toBe("name");
  });

  it.each(["Enter", "blur"])("keeps an import confirmation on untouched %s", async (commit) => {
    const grid = await mountGrid();
    grid.flagName();
    expect(grid.invalidCellCount).toBe(1);
    const editor = await grid.edit("name", "Name");
    if (commit === "Enter") await userEvent.setup().keyboard("{Enter}");
    else fireEvent.blur(editor);
    expect(grid.invalidCellCount).toBe(1);
    expect(grid.dirtyCount).toBe(0);
  });

  it.each(["Enter", "blur"])("revalidates the displayed text on untouched %s", async (commit) => {
    const grid = await mountGrid();
    const user = userEvent.setup();
    await user.clear(await grid.edit("name", "Name"));
    await user.keyboard("{Enter}");
    expect(grid.invalidCellCount).toBe(1);

    const restored = await grid.edit("name", "Name");
    expect((restored as HTMLInputElement).value).toBe("North");
    if (commit === "Enter") await user.keyboard("{Enter}");
    else fireEvent.blur(restored);

    expect(grid.invalidCellCount).toBe(0);
    expect(grid.dirtyCount).toBe(0);
  });

  it.each([
    ["notes", "Notes", ""],
    ["name", "Name", " \t "],
  ])(
    "keeps unchanged blank text in %s when committing the editor",
    async (fieldId, label, value) => {
      const grid = await mountGrid([
        { ...ROW, values: { ...ROW.values, [fieldId]: { type: "text", value } } },
      ]);
      const editor = await grid.edit(fieldId, label);
      fireEvent.change(editor, { target: { value: "Temporary text" } });
      fireEvent.change(editor, { target: { value } });
      await userEvent.setup().keyboard("{Enter}");

      expect(grid.dirtyCount).toBe(0);
      expect(grid.invalidCellCount).toBe(0);
    },
  );

  it("stages false when false is pasted and ignores unrecognized boolean text", async () => {
    const grid = await mountGrid();
    grid.pasteBoolean("unknown");
    expect(grid.dirtyCount).toBe(0);

    grid.pasteBoolean(" No ");
    expect(grid.pending("active")).toEqual({ type: "bool", value: false });
    grid.pasteBoolean("YES");
    expect(grid.dirtyCount).toBe(0);
    grid.pasteBoolean("false");
    expect(grid.pending("active")).toEqual({ type: "bool", value: false });

    grid.pasteBoolean("unknown");
    expect(grid.pending("active")).toEqual({ type: "bool", value: false });
  });
});
