// @vitest-environment jsdom

// Host-owned staging: a host that keeps pending edits itself (e.g. in a
// session) mounts the real grid over its baseline rows. Edits and reverts go
// to the host instead of the grid's buffer, the host's pending set renders as
// dirty cells with their prior value and who staged them, and no row meta
// strip appears.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import type { GridApi } from "ag-grid-community";

import type { Schema, VisibleRecord } from "@contracts";

import { bootstrapAdvancedGrid } from "../grid-advanced";
import type { FieldOverrides } from "../schema-columns";
import {
  EditableRowVersionGrid,
  useEditableRowVersionGridPreview,
  type CellNote,
  type HostStagedCell,
  type HostStaging,
} from "../index";

bootstrapAdvancedGrid({ allowMissingLicense: true });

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
        { id: "name", label: "Name", type: "text", required: true },
        { id: "label", label: "Label", type: "text", required: false },
        { id: "quantity", label: "Quantity", type: "number", required: false },
        { id: "owner", label: "Owner", type: "relation", required: false, target_model: "person" },
      ],
    },
    { id: "person", kind: "entity", label: "Person", fields: [] },
  ],
  change_types: [],
};

const text = (value: string) => ({ type: "text" as const, value });
const ROWS: [VisibleRecord, VisibleRecord] = [
  {
    record_id: "w-1",
    effective_start: "2026-01-01",
    values: {
      name: text("North"),
      label: text("Alpha"),
      quantity: { type: "number", value: "10" },
    },
    custom_fields: [],
  },
  {
    record_id: "w-2",
    effective_start: "2026-01-01",
    values: { name: text("South"), label: text("Beta") },
    custom_fields: [],
  },
];
const OPTIONS = {
  person: [
    { key: { type: "record_id" as const, value: "p-1" }, label: "Alice Bluth" },
    { key: { type: "record_id" as const, value: "p-2" }, label: "Bob Loblaw" },
  ],
};

type Sinks = Pick<HostStaging, "onStage" | "onRevert" | "onPaste">;

function mount(options: {
  rows?: VisibleRecord[];
  schema?: Schema;
  pending: HostStagedCell[];
  sinks: Sinks;
  fieldOverrides?: FieldOverrides;
  trackActiveEdit?: boolean;
  cellNote?: (rowKey: string, fieldId: string) => CellNote | undefined;
  rowReadOnly?: (rowKey: string) => boolean;
}) {
  let api: GridApi | null = null;
  let controller: ReturnType<typeof useEditableRowVersionGridPreview>["controller"] | null = null;
  let setPending: (next: HostStagedCell[]) => void = () => {};
  let setRows: (next: VisibleRecord[]) => void = () => {};
  let setModelId: (next: string) => void = () => {};
  type NoteGetter = (rowKey: string, fieldId: string) => CellNote | undefined;
  let setCellNote: (next: NoteGetter | undefined) => void = () => {};
  let columnDefs: unknown = null;

  const onCellClicked = vi.fn();
  function Harness() {
    const [rows, updateRows] = useState(options.rows ?? ROWS);
    setRows = updateRows;
    const [modelId, updateModelId] = useState("widget");
    setModelId = updateModelId;
    const [pending, update] = useState(options.pending);
    setPending = update;
    const [cellNote, updateNote] = useState(() => options.cellNote);
    setCellNote = (next) => updateNote(() => next);
    const grid = useEditableRowVersionGridPreview({
      modelId,
      asOf: "2026-10-19",
      scope: { appId: "demo", customerId: "demo" },
      rows,
      schema: options.schema ?? SCHEMA,
      model: modelId,
      fieldOverrides: options.fieldOverrides,
      relationOptionsByModel: OPTIONS,
      hostStaging: { pending, ...options.sinks, trackActiveEdit: options.trackActiveEdit },
      cellNote,
      ...(options.rowReadOnly ? { rowReadOnly: options.rowReadOnly } : {}),
    });
    controller = grid.controller;
    columnDefs = grid.surfaceProps.columnDefs;
    return (
      <div style={{ width: 1200, height: 600 }}>
        <EditableRowVersionGrid
          {...grid.surfaceProps}
          onCellClicked={onCellClicked}
          onGridReady={(event) => {
            api = event.api as unknown as GridApi;
            grid.surfaceProps.onGridReady(event);
          }}
        />
      </div>
    );
  }
  render(<Harness />);
  return {
    api: () => api!,
    controller: () => controller!,
    columnDefs: () => columnDefs,
    onCellClicked,
    setRows: (next: VisibleRecord[]) => act(() => setRows(next)),
    setModelId: (next: string) => act(() => setModelId(next)),
    setPending: (next: HostStagedCell[]) => act(() => setPending(next)),
    setCellNote: (next: NoteGetter | undefined) => act(() => setCellNote(next)),
  };
}

const cell = (rowId: string, colId: string) =>
  document.querySelector<HTMLElement>(`[row-id="${rowId}"] [col-id="${colId}"]`)!;

function pasteInto(target: HTMLElement, content: string) {
  return fireEvent.paste(target, {
    clipboardData: { types: ["text/plain"], getData: () => content },
  });
}

describe("host-owned staging", () => {
  it("validates the first paste on mount and after a model change with stable options", async () => {
    const onPaste = vi.fn(() => ({ ok: true as const }));
    const validate = vi.fn(() => ({ ok: false as const, message: "Reserved label." }));
    const grid = mount({
      schema: {
        ...SCHEMA,
        models: [...SCHEMA.models, { ...SCHEMA.models[0]!, id: "other_widget" }],
      },
      pending: [],
      fieldOverrides: { label: { validate } },
      sinks: { onStage: vi.fn(), onRevert: vi.fn(), onPaste },
    });

    const expectRejectedPaste = async () => {
      await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Alpha"));
      act(() => grid.api().setFocusedCell(0, "label"));
      expect(pasteInto(cell("w-1", "label"), "Reserved")).toBe(false);
      expect(validate).toHaveBeenCalledExactlyOnceWith(
        text("Reserved"),
        expect.objectContaining({ fieldId: "label" }),
      );
      expect(screen.getByRole("alert")).toHaveTextContent("Paste row 1: Reserved label.");
      expect(onPaste).not.toHaveBeenCalled();
    };

    await expectRejectedPaste();
    validate.mockClear();
    grid.setModelId("other_widget");
    await expectRejectedPaste();
  });

  it("treats a parser's blank text as a clear before validating required paste destinations", async () => {
    const onPaste = vi.fn(() => ({ ok: true as const }));
    const grid = mount({
      rows: [...ROWS, { ...ROWS[0], record_id: "w-3", values: { name: text("East") } }],
      pending: [],
      fieldOverrides: { name: { parsePaste: text } },
      sinks: { onStage: vi.fn(), onRevert: vi.fn(), onPaste },
    });
    await waitFor(() => expect(cell("w-3", "name")).toHaveTextContent("East"));
    act(() => grid.api().setFocusedCell(0, "name"));

    expect(pasteInto(cell("w-1", "name"), "West\n   \nEast")).toBe(false);
    expect(onPaste).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Paste row 2: This field can't be cleared.",
    );
  });

  it.each([
    { fieldId: "label", label: "Label", draft: text("typed"), pasted: text("Pasted") },
    {
      fieldId: "quantity",
      label: "Quantity",
      draft: { type: "number" as const, value: "23" },
      pasted: { type: "number" as const, value: "42" },
    },
  ])(
    "commits ordinary blur and keeps accepted paste as the sole handoff for $label",
    async ({ fieldId, label, draft, pasted }) => {
      const onStage = vi.fn();
      const onPaste = vi
        .fn<NonNullable<HostStaging["onPaste"]>>()
        .mockReturnValueOnce({ ok: false, message: "Paste refused." })
        .mockReturnValue({ ok: true });
      const grid = mount({ pending: [], sinks: { onStage, onRevert: vi.fn(), onPaste } });
      const user = userEvent.setup();
      await waitFor(() => expect(cell("w-1", fieldId)).toBeInTheDocument());

      async function openWithDraft() {
        act(() => {
          grid.api().setFocusedCell(0, fieldId);
          grid.api().startEditingCell({ rowIndex: 0, colKey: fieldId });
        });
        const editor = await screen.findByRole("textbox", { name: label });
        await user.clear(editor);
        await user.type(editor, draft.value);
        return editor;
      }

      let editor = await openWithDraft();
      expect(pasteInto(editor, pasted.value)).toBe(false);
      expect(editor).toHaveValue(draft.value);
      expect(onStage).not.toHaveBeenCalled();
      fireEvent.blur(editor);
      expect(onStage).toHaveBeenCalledExactlyOnceWith({ rowKey: "w-1", fieldId, value: draft });

      onStage.mockClear();
      onPaste.mockClear();
      editor = await openWithDraft();
      expect(pasteInto(editor, pasted.value)).toBe(false);
      expect(onPaste).toHaveBeenCalledExactlyOnceWith([{ rowKey: "w-1", fieldId, value: pasted }]);
      expect(onStage).not.toHaveBeenCalled();
      expect(editor).not.toBeInTheDocument();
    },
  );

  it("pastes a parsed column as one versioned host batch", async () => {
    const onPaste = vi.fn(() => ({ ok: true as const }));
    const onStage = vi.fn();
    const grid = mount({
      rows: [
        { ...ROWS[0], version_id: "north-v2" },
        { ...ROWS[1], version_id: "south-v1" },
      ],
      pending: [
        {
          rowKey: "w-1",
          fieldId: "name",
          value: text("West"),
          prior: text("North"),
          baseVersion: "north-v1",
        },
      ],
      sinks: { onStage, onRevert: vi.fn(), onPaste },
      fieldOverrides: {
        label: {
          parsePaste(value, { row }) {
            const name = row.values.name;
            return name?.type === "text" ? text(`${name.value} ${value.trim()}`) : undefined;
          },
        },
      },
    });
    await waitFor(() => expect(screen.getByText("Alpha")).toBeInTheDocument());
    act(() => grid.api().setFocusedCell(0, "label"));

    expect(pasteInto(cell("w-1", "label"), " 1\r\n2\r\n")).toBe(false);
    expect(onPaste).toHaveBeenCalledExactlyOnceWith([
      { rowKey: "w-1", fieldId: "label", value: text("West 1"), baseVersion: "north-v1" },
      { rowKey: "w-2", fieldId: "label", value: text("South 2"), baseVersion: "south-v1" },
    ]);
    expect(onStage).not.toHaveBeenCalled();
    expect(cell("w-1", "label")).toHaveTextContent("Alpha");
  });

  it.each([
    ["two columns", "First\tSecond", "Paste one plain-text column."],
    ["overflow", "First\nSecond\nThird", "Paste row 3: There is no displayed destination row."],
    ["a locked row", "First\nSecond", "Paste row 2: This cell is read-only."],
    [
      "a rejected parser value",
      "First\nInvalid",
      "Paste row 2: Enter a valid value for this column.",
    ],
  ])("rejects %s before any host stage", async (kind, content, message) => {
    const onPaste = vi.fn(() => ({ ok: true as const }));
    const onStage = vi.fn();
    const grid = mount({
      pending: [{ rowKey: "w-1", fieldId: "label", value: text("Delta"), prior: text("Alpha") }],
      sinks: { onStage, onRevert: vi.fn(), onPaste },
      rowReadOnly: (rowKey) => kind === "a locked row" && rowKey === "w-2",
      fieldOverrides: {
        label: { parsePaste: (value) => (value === "Invalid" ? undefined : text(value)) },
      },
    });
    await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Delta"));
    act(() => grid.api().setFocusedCell(0, "label"));

    expect(pasteInto(cell("w-1", "label"), content)).toBe(false);
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(onPaste).not.toHaveBeenCalled();
    expect(onStage).not.toHaveBeenCalled();
    expect(cell("w-1", "label")).toHaveTextContent("Delta");
  });

  it("leaves paste alone when the host has not opted in", async () => {
    const onStage = vi.fn();
    const grid = mount({ pending: [], sinks: { onStage, onRevert: vi.fn() } });
    await waitFor(() => expect(screen.getByText("Alpha")).toBeInTheDocument());
    act(() => grid.api().setFocusedCell(0, "label"));

    expect(pasteInto(cell("w-1", "label"), "First\nSecond")).toBe(true);
    expect(onStage).not.toHaveBeenCalled();
  });

  it("requires a paste parser for a relation even when the entry would clear it", async () => {
    const onPaste = vi.fn(() => ({ ok: true as const }));
    const grid = mount({ pending: [], sinks: { onStage: vi.fn(), onRevert: vi.fn(), onPaste } });
    await waitFor(() => expect(screen.getByText("North")).toBeInTheDocument());
    act(() => grid.api().setFocusedCell(0, "owner"));

    expect(pasteInto(cell("w-1", "owner"), "\n")).toBe(false);
    expect(screen.getByRole("alert")).toHaveTextContent("Paste row 1: Enter a valid value");
    expect(onPaste).not.toHaveBeenCalled();
  });

  it("hands a cell edit to the host and buffers nothing itself", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const grid = mount({ pending: [], sinks });
    await waitFor(() => expect(screen.getByText("North")).toBeInTheDocument());

    act(() => {
      grid.api().getRowNode("w-1")!.setDataValue("label", "Gamma", "edit");
    });

    expect(sinks.onStage).toHaveBeenCalledWith({
      rowKey: "w-1",
      fieldId: "label",
      value: text("Gamma"),
    });
    // The host has not staged it yet: nothing is dirty, but the cell shows the
    // edit rather than flicking back to the baseline while the host stages it.
    expect(grid.controller().dirtyCount).toBe(0);
    expect(cell("w-1", "label")).toHaveTextContent("Gamma");
  });

  it("hands off each bulk target's original version, including a refreshed pending row", async () => {
    const onStage = vi.fn();
    const grid = mount({
      rows: [
        { ...ROWS[0], version_id: "north-v1" },
        { ...ROWS[1], version_id: "south-v2" },
      ],
      pending: [
        {
          rowKey: "w-2",
          fieldId: "label",
          value: text("Delta"),
          prior: text("Beta"),
          baseVersion: "south-v1",
        },
      ],
      sinks: { onStage, onRevert: vi.fn() },
    });
    await waitFor(() => expect(screen.getByText("North")).toBeInTheDocument());

    await act(async () => {
      expect(
        grid.controller().stageBulkUpdate({
          rows: [{ rowKey: "w-1" }, { rowKey: "w-2" }],
          fieldId: "name",
          value: text("Updated"),
          bulkGroupId: "rename",
        }),
      ).toEqual({ ok: true });
    });
    expect(onStage.mock.calls).toEqual([
      [{ rowKey: "w-1", fieldId: "name", value: text("Updated"), baseVersion: "north-v1" }],
      [{ rowKey: "w-2", fieldId: "name", value: text("Updated"), baseVersion: "south-v1" }],
    ]);
  });

  it.each([true, false])(
    "preserves the original version with trackActiveEdit=%s",
    async (trackActiveEdit) => {
      const first = Promise.withResolvers<void>();
      const onStage = vi.fn().mockReturnValueOnce(first.promise);
      const row = { ...ROWS[0], version_id: "version-1" };
      const grid = mount({
        rows: [row, ROWS[1]],
        pending: [],
        sinks: { onStage, onRevert: vi.fn() },
        trackActiveEdit,
      });
      await waitFor(() => expect(screen.getByText("North")).toBeInTheDocument());
      act(() => {
        grid.api().setFocusedCell(0, "name");
        grid.api().startEditingCell({ rowIndex: 0, colKey: "name" });
      });
      const editor = await screen.findByRole("textbox", { name: "Name" });
      fireEvent.change(editor, { target: { value: "West" } });
      const refreshed = { ...row, version_id: "version-2" };
      grid.setRows([refreshed, ROWS[1]]);
      if (trackActiveEdit) {
        expect(grid.controller().activeEdit).toMatchObject({
          draft: "West",
          baseVersion: "version-1",
        });
      }
      await userEvent.setup().keyboard("{Enter}");
      const nameEdit = {
        rowKey: "w-1",
        fieldId: "name",
        value: text("West"),
        baseVersion: "version-1",
      };
      expect(onStage).toHaveBeenNthCalledWith(1, nameEdit);

      const editLabel = (value: string) =>
        act(() => {
          grid.api().getRowNode("w-1")!.setDataValue("label", value, "edit");
        });
      editLabel("Gamma");
      expect(onStage).toHaveBeenNthCalledWith(2, {
        rowKey: "w-1",
        fieldId: "label",
        value: text("Gamma"),
        baseVersion: "version-1",
      });

      const pending = { ...nameEdit, prior: text("North") };
      grid.setPending([pending]);
      await act(async () => first.resolve());
      editLabel("Delta");
      expect(onStage).toHaveBeenNthCalledWith(3, {
        rowKey: "w-1",
        fieldId: "label",
        value: text("Delta"),
        baseVersion: "version-1",
      });
      await act(async () => {});

      grid.setPending([{ ...pending, settling: true }]);
      editLabel("Epsilon");
      expect(onStage).toHaveBeenNthCalledWith(4, {
        rowKey: "w-1",
        fieldId: "label",
        value: text("Epsilon"),
        baseVersion: "version-2",
      });
    },
  );

  it("stops Save when another cell stages while the first stage is pending", async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const onStage = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const grid = mount({
      pending: [],
      sinks: { onStage, onRevert: vi.fn() },
      trackActiveEdit: true,
    });
    await waitFor(() => expect(screen.getByText("North")).toBeInTheDocument());

    act(() => {
      grid.api().getRowNode("w-1")!.setDataValue("label", "Gamma", "edit");
    });
    const save = grid.controller().commitActiveEdit();
    act(() => {
      grid.api().getRowNode("w-2")!.setDataValue("label", "Delta", "edit");
    });
    expect(onStage).toHaveBeenCalledTimes(2);
    await act(async () => {
      first.resolve();
      await expect(save).resolves.toBe(false);
    });

    const retry = grid.controller().commitActiveEdit();
    await act(async () => {
      second.resolve();
      await expect(retry).resolves.toBe(true);
    });
  });

  it("routes a picked link option to the host", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const grid = mount({ pending: [], sinks });
    await waitFor(() => expect(screen.getByText("North")).toBeInTheDocument());
    act(() => {
      grid.api().setGridOption("popupParent", document.body);
      grid.api().startEditingCell({ rowIndex: 0, colKey: "owner" });
    });
    await userEvent.setup().click(await screen.findByRole("option", { name: "Bob Loblaw" }));
    await waitFor(() =>
      expect(sinks.onStage).toHaveBeenCalledWith({
        rowKey: "w-1",
        fieldId: "owner",
        value: { type: "relation", value: { type: "record_id", value: "p-2" } },
      }),
    );
  });

  it.each([
    { commit: "Enter", refused: false },
    { commit: "blur", refused: false },
    { commit: "Enter", refused: true },
  ])(
    "keeps an outstanding host edit on untouched $commit (refused=$refused)",
    async ({ commit, refused }) => {
      let settle = () => {};
      const staged = new Promise<void>((resolve) => (settle = resolve));
      const sinks = { onStage: vi.fn(() => staged), onRevert: vi.fn() };
      const grid = mount({ pending: [], sinks });
      await waitFor(() => expect(cell("w-1", "name")).toHaveTextContent("North"));
      act(() => {
        grid.api().setFocusedCell(0, "name");
        grid.api().startEditingCell({ rowIndex: 0, colKey: "name" });
      });
      const editor = await screen.findByRole("textbox", { name: "Name" });
      act(() => {
        const row = grid.api().getRowNode("w-1")!;
        row.setDataValue("name", "East", "edit");
        if (refused) row.setDataValue("name", "", "edit");
      });
      expect(editor).toHaveValue("North");
      expect(grid.controller().invalidCellCount).toBe(refused ? 1 : 0);

      if (commit === "Enter") await userEvent.setup().keyboard("{Enter}");
      else fireEvent.blur(editor);

      expect(sinks.onStage.mock.calls).toEqual([
        [{ rowKey: "w-1", fieldId: "name", value: text("East") }],
      ]);
      expect(grid.controller().invalidCellCount).toBe(0);
      await act(async () => settle());
    },
  );

  it("shows the host's pending set with its prior value and agent marker, and no meta strip", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const grid = mount({
      pending: [
        {
          rowKey: "w-1",
          fieldId: "label",
          value: text("Gamma"),
          prior: text("Draft"),
          source: "agent",
        },
        // A user edit on the same row as the agent's keeps its own (unmarked) source.
        { rowKey: "w-1", fieldId: "name", value: text("North 2"), prior: text("North") },
        { rowKey: "w-2", fieldId: "label", value: text("Delta"), prior: text("Beta") },
      ],
      sinks,
    });
    await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Gamma"));

    // The prior is the host's (not the row's "Alpha"), and the agent's edit is marked.
    expect(cell("w-1", "label")).toHaveTextContent("Gammaagent was Draft");
    expect(cell("w-1", "label").querySelector("[data-edit-source='agent']")).not.toBeNull();
    expect(cell("w-2", "label")).toHaveTextContent("Deltawas Beta");
    expect(cell("w-2", "label").querySelector("[data-agent-marker]")).toBeNull();
    expect(cell("w-1", "name")).toHaveTextContent("North 2was North");
    expect(cell("w-1", "name").querySelector("[data-agent-marker]")).toBeNull();
    expect(grid.controller().dirtyCount).toBe(3);
    expect(grid.controller().pendingChangesByRow.get("w-1")?.fieldChanges).toEqual([
      { fieldId: "label", prior: text("Draft"), next: text("Gamma") },
      { fieldId: "name", prior: text("North"), next: text("North 2") },
    ]);
    // Effective date and change type belong to the host: no full-width meta rows.
    expect(document.querySelector(".ag-full-width-row")).toBeNull();

    // Reverting asks the host; the cell stays until the host's set changes.
    await userEvent
      .setup()
      .click(within(cell("w-2", "label")).getByRole("button", { name: "Revert", hidden: true }));
    expect(sinks.onRevert).toHaveBeenCalledWith({ rowKey: "w-2", fieldId: "label" });
    expect(cell("w-2", "label")).toHaveTextContent("Delta");

    grid.setPending([]);
    await waitFor(() => expect(cell("w-2", "label")).toHaveTextContent("Beta"));
    expect(grid.controller().dirtyCount).toBe(0);
  });

  it("shows a refused edit's cell at the host's value again once the stage settles", async () => {
    let refuse = () => {};
    const sinks = {
      onStage: vi.fn(() => new Promise<void>((resolve) => (refuse = resolve))),
      onRevert: vi.fn(),
    };
    const grid = mount({ pending: [], sinks });
    await waitFor(() => expect(screen.getByText("North")).toBeInTheDocument());
    act(() => {
      grid.api().getRowNode("w-1")!.setDataValue("label", "Gamma", "edit");
    });
    expect(cell("w-1", "label")).toHaveTextContent("Gamma");
    // The host refuses it: its pending set and rows stay as they were.
    await act(async () => refuse());
    await waitFor(() => expect(cell("w-1", "label").textContent).toMatch(/^Alpha$/u));
  });

  it("keeps a settling cell's staged value with a spinner instead of its revert button", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const grid = mount({
      pending: [{ rowKey: "w-2", fieldId: "label", value: text("Delta"), prior: text("Beta") }],
      sinks,
    });
    await waitFor(() => expect(cell("w-2", "label")).toHaveTextContent("Deltawas Beta"));
    expect(cell("w-2", "label").querySelector("[data-settling]")).toBeNull();

    grid.setPending([
      {
        rowKey: "w-2",
        fieldId: "label",
        value: text("Delta"),
        prior: text("Beta"),
        settling: true,
      },
    ]);
    await waitFor(() =>
      expect(
        within(cell("w-2", "label")).getByRole("status", { name: "Updating" }),
      ).toBeInTheDocument(),
    );
    expect(cell("w-2", "label")).toHaveTextContent("Deltawas Beta");
    expect(
      within(cell("w-2", "label")).queryByRole("button", { name: "Revert", hidden: true }),
    ).toBeNull();

    grid.setPending([]);
    await waitFor(() => expect(cell("w-2", "label").textContent).toMatch(/^Beta$/u));
  });

  it("stages an edit back to the host's prior: the host decides, only Restore unstages", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const grid = mount({
      pending: [{ rowKey: "w-1", fieldId: "label", value: text("Gamma"), prior: text("Draft") }],
      sinks,
    });
    await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Gamma"));
    act(() => {
      grid.api().getRowNode("w-1")!.setDataValue("label", "Draft", "edit");
    });
    expect(sinks.onStage).toHaveBeenCalledWith({
      rowKey: "w-1",
      fieldId: "label",
      value: text("Draft"),
    });
    expect(sinks.onRevert).not.toHaveBeenCalled();
  });

  it("hands over an edit back to the shown value while the host is still staging the first", async () => {
    // The host stages asynchronously; its pending set catches up as each stage settles.
    const settles: (() => void)[] = [];
    const sinks = {
      onStage: vi.fn(
        (_edit: Parameters<HostStaging["onStage"]>[0]) =>
          new Promise<void>((resolve) => settles.push(resolve)),
      ),
      onRevert: vi.fn(),
    };
    const grid = mount({ pending: [], sinks });
    await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Alpha"));
    act(() => {
      grid.api().getRowNode("w-1")!.setDataValue("label", "Gamma", "edit");
      grid.api().getRowNode("w-1")!.setDataValue("label", "Alpha", "edit");
    });
    expect(sinks.onStage.mock.calls.map(([edit]) => edit)).toEqual([
      { rowKey: "w-1", fieldId: "label", value: text("Gamma") },
      { rowKey: "w-1", fieldId: "label", value: text("Alpha") },
    ]);

    // An empty link set and cleared before the host shows it: the clear is handed over too.
    const link = { type: "relation" as const, value: { type: "record_id" as const, value: "p-1" } };
    act(() => {
      grid.api().getRowNode("w-2")!.setDataValue("owner", link, "edit");
      grid.api().getRowNode("w-2")!.setDataValue("owner", null, "edit");
    });
    expect(sinks.onStage.mock.calls.slice(2).map(([edit]) => edit)).toEqual([
      { rowKey: "w-2", fieldId: "owner", value: link },
      { rowKey: "w-2", fieldId: "owner", value: null },
    ]);

    // Once every stage settles, an edit to the shown value is a no-op again.
    await act(async () => {
      for (const settle of settles) settle();
    });
    act(() => {
      grid.api().getRowNode("w-1")!.setDataValue("label", "Alpha", "edit");
    });
    expect(sinks.onStage).toHaveBeenCalledTimes(4);
  });

  it("keeps the same columns while the host's pending set changes, and repaints its cells", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const pending: HostStagedCell[] = [
      { rowKey: "w-1", fieldId: "label", value: text("Gamma"), prior: text("Alpha") },
    ];
    const grid = mount({ pending, sinks });
    await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Gamma"));
    const before = grid.columnDefs();
    grid.setPending(pending.map((entry) => ({ ...entry })));
    expect(grid.columnDefs()).toBe(before);
    // A changed set keeps them too (a rebuild would close an open editor).
    grid.setPending([
      { ...pending[0]!, value: text("Omega") },
      {
        rowKey: "w-2",
        fieldId: "label",
        value: text("Delta"),
        prior: text("Beta"),
        source: "agent",
      },
    ]);
    expect(grid.columnDefs()).toBe(before);
    await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Omegawas Alpha"));
    await waitFor(() =>
      expect(cell("w-2", "label").textContent).toMatch(/Delta.*agent.*was Beta/u),
    );
  });

  it("shows a host note under a clean cell, as an alert when it is an error", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    mount({
      pending: [],
      sinks,
      cellNote: (rowKey, fieldId) =>
        rowKey === "w-1" && fieldId === "label"
          ? { text: "in draft #4" }
          : rowKey === "w-2" && fieldId === "label"
            ? { text: "Not staged", tone: "danger" }
            : undefined,
    });
    await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Alphain draft #4"));
    expect(within(cell("w-2", "label")).getByRole("alert")).toHaveTextContent("Not staged");
  });

  it("repaints a new host note without rebuilding the columns", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const grid = mount({ pending: [], sinks, cellNote: () => undefined });
    await waitFor(() => expect(cell("w-1", "label").textContent).toMatch(/^Alpha$/u));
    const before = grid.columnDefs();
    grid.setCellNote((rowKey, fieldId) =>
      rowKey === "w-1" && fieldId === "label" ? { text: "in draft #4" } : undefined,
    );
    await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Alphain draft #4"));
    expect(grid.columnDefs()).toBe(before);
  });

  it("shows why a re-edit of an already-staged cell was rejected, under its was line", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    let rejected = false;
    const grid = mount({
      pending: [{ rowKey: "w-1", fieldId: "label", value: text("Gamma"), prior: text("Alpha") }],
      sinks,
      cellNote: (rowKey, fieldId) =>
        rejected && rowKey === "w-1" && fieldId === "label"
          ? { text: "Not staged: Omega. The value was rejected.", tone: "danger" }
          : undefined,
    });
    await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Gammawas Alpha"));
    expect(within(cell("w-1", "label")).queryByRole("alert")).toBeNull();

    // The second edit reaches the host, which rejects it and keeps the staged value.
    act(() => {
      grid.api().getRowNode("w-1")!.setDataValue("label", "Omega", "edit");
    });
    expect(sinks.onStage).toHaveBeenCalledWith(
      expect.objectContaining({ rowKey: "w-1", fieldId: "label" }),
    );
    rejected = true;
    grid.setPending([
      {
        rowKey: "w-1",
        fieldId: "label",
        value: text("Gamma"),
        prior: text("Alpha"),
        source: "user",
      },
    ]);
    act(() => grid.api().refreshCells({ force: true }));
    await waitFor(() =>
      expect(within(cell("w-1", "label")).getByRole("alert")).toHaveTextContent(
        "Not staged: Omega. The value was rejected.",
      ),
    );
    // Still the staged value with what it replaced.
    expect(cell("w-1", "label")).toHaveTextContent("Gammawas Alpha");
  });

  it("reports a click on a data cell by row and field", async () => {
    const grid = mount({ pending: [], sinks: { onStage: vi.fn(), onRevert: vi.fn() } });
    await waitFor(() => expect(screen.getByText("South")).toBeInTheDocument());
    await userEvent.setup().click(cell("w-2", "name"));
    expect(grid.onCellClicked).toHaveBeenCalledWith({ rowKey: "w-2", fieldId: "name" });
  });

  it("does not report a click on row grouping's own column as a field", async () => {
    const grid = mount({ pending: [], sinks: { onStage: vi.fn(), onRevert: vi.fn() } });
    await waitFor(() => expect(screen.getByText("South")).toBeInTheDocument());
    act(() => {
      grid.api().setRowGroupColumns(["name"]);
      grid.api().expandAll();
    });
    const auto = await waitFor(() => {
      const found = cell("w-2", "ag-Grid-AutoColumn");
      expect(found).not.toBeNull();
      return found;
    });
    await userEvent.setup().click(auto);
    expect(grid.onCellClicked).not.toHaveBeenCalled();
  });
});

describe("grids without host staging", () => {
  it("render agent-staged edits as before: no agent marker and no source attribute", async () => {
    let api: GridApi | null = null;
    let controller: ReturnType<typeof useEditableRowVersionGridPreview>["controller"] | null = null;
    function Plain() {
      const grid = useEditableRowVersionGridPreview({
        modelId: "widget",
        asOf: "2026-10-19",
        scope: { appId: "demo", customerId: "demo" },
        rows: ROWS,
        schema: SCHEMA,
        model: "widget",
        relationOptionsByModel: OPTIONS,
      });
      controller = grid.controller;
      return (
        <div style={{ width: 1200, height: 600 }}>
          <EditableRowVersionGrid
            {...grid.surfaceProps}
            onGridReady={(event) => {
              api = event.api as unknown as GridApi;
              grid.surfaceProps.onGridReady(event);
            }}
          />
        </div>
      );
    }
    render(<Plain />);
    await waitFor(() => expect(screen.getByText("North")).toBeInTheDocument());
    // An agent stages a label on w-1, then a user edits the same row's name.
    act(() => {
      controller!.stageBulkUpdate({
        rows: [{ rowKey: "w-1" }],
        fieldId: "label",
        value: text("Gamma"),
        bulkGroupId: "agent-run-1",
        sourceKind: "agent",
      });
    });
    act(() => {
      api!.getRowNode("w-1")!.setDataValue("name", "North 2", "edit");
    });
    await waitFor(() => expect(cell("w-1", "label")).toHaveTextContent("Gammawas Alpha"));
    expect(cell("w-1", "name")).toHaveTextContent("North 2was North");
    expect(document.querySelector("[data-agent-marker]")).toBeNull();
    expect(document.querySelector("[data-edit-source]")).toBeNull();
    // No `cellNote`: dirty cells carry no note line either.
    expect(document.querySelector("[data-cell-note]")).toBeNull();
  });
});

describe("rows the host keeps read-only", () => {
  // w-2 is read-only (e.g. a record only a pending draft creates); w-1 is not.
  const readOnly = (rowKey: string) => rowKey === "w-2";

  it("never opens an editor on a read-only row", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const grid = mount({ pending: [], sinks, rowReadOnly: readOnly });
    await waitFor(() => expect(screen.getByText("South")).toBeInTheDocument());
    act(() => grid.api().startEditingCell({ rowIndex: 1, colKey: "label" }));
    expect(grid.api().getEditingCells()).toEqual([]);
    act(() => grid.api().startEditingCell({ rowIndex: 0, colKey: "label" }));
    expect(grid.api().getEditingCells()).toHaveLength(1);
  });

  // Paste, Delete over a range and fill all write only cells AG Grid reports
  // editable (`isCellEditable`), so a read-only row takes none of them. jsdom
  // cannot drive AG Grid's range gestures beyond the focused cell, so this
  // asserts the editability they consult; the gestures are proven in a browser.
  it("reports a read-only row's cells as not editable, and others as editable", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const grid = mount({ pending: [], sinks, rowReadOnly: readOnly });
    await waitFor(() => expect(screen.getByText("South")).toBeInTheDocument());
    for (const field of ["name", "label"]) {
      const column = grid.api().getColumn(field)!;
      expect(column.isCellEditable(grid.api().getRowNode("w-1")!)).toBe(true);
      expect(column.isCellEditable(grid.api().getRowNode("w-2")!)).toBe(false);
    }
    expect(sinks.onStage).not.toHaveBeenCalled();
  });

  it("refuses a value written to a row after it turned read-only", async () => {
    // e.g. an editor opened before the row turned read-only commits late.
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const grid = mount({ pending: [], sinks, rowReadOnly: readOnly });
    await waitFor(() => expect(screen.getByText("South")).toBeInTheDocument());
    act(() => {
      grid.api().getRowNode("w-2")!.setDataValue("label", "Late", "edit");
      grid.api().getRowNode("w-1")!.setDataValue("label", "Kept", "edit");
    });
    expect(sinks.onStage.mock.calls.map(([edit]) => (edit as { rowKey: string }).rowKey)).toEqual([
      "w-1",
    ]);
  });

  it("without read-only rows every row stays editable (no-op case)", async () => {
    const sinks = { onStage: vi.fn(), onRevert: vi.fn() };
    const grid = mount({ pending: [], sinks });
    await waitFor(() => expect(screen.getByText("South")).toBeInTheDocument());
    const column = grid.api().getColumn("label")!;
    expect(column.isCellEditable(grid.api().getRowNode("w-2")!)).toBe(true);
    act(() => grid.api().getRowNode("w-2")!.setDataValue("label", "Late", "edit"));
    expect(sinks.onStage).toHaveBeenCalledWith(expect.objectContaining({ rowKey: "w-2" }));
  });
});
