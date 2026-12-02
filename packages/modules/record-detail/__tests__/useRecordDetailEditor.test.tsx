// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  useRecordDetailEditor,
  type RecordDetailSaveResult,
  type RecordDetailValues,
} from "../useRecordDetailEditor";

const INITIAL_VALUES: RecordDetailValues = {
  active: true,
  count: 2,
  name: "Item Alpha",
  optional: null,
};

describe("useRecordDetailEditor", () => {
  it("enters edit mode and tracks only changed primitive fields", () => {
    const { result } = renderEditor();

    act(() => result.current.beginEdit());
    act(() => result.current.setValue("name", "Item Alpha"));
    expect(result.current.isDirty).toBe(false);

    act(() => result.current.setValue("count", 3));
    act(() => result.current.setValue("name", "Item Beta"));
    expect(result.current.mode).toBe("edit");
    expect(result.current.values).toMatchObject({ count: 3, name: "Item Beta" });
    expect(result.current.dirtyFieldIds).toEqual(["count", "name"]);
  });

  it("reverts one field, all fields, and cancel returns to read mode", () => {
    const { result } = renderEditor();
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
      result.current.setValue("new-field", "New");
    });

    act(() => result.current.revertField("new-field"));
    expect(result.current.values).not.toHaveProperty("new-field");
    expect(result.current.dirtyFieldIds).toEqual(["name"]);

    act(() => result.current.revertAll());
    expect(result.current.values).toEqual(INITIAL_VALUES);
    expect(result.current.isDirty).toBe(false);

    act(() => {
      result.current.setValue("name", "Item Gamma");
      result.current.cancel();
    });
    expect(result.current.mode).toBe("read");
    expect(result.current.values).toEqual(INITIAL_VALUES);
  });

  it("keeps invalid drafts and clears only the edited field error", async () => {
    const onSave = vi.fn(async (): Promise<RecordDetailSaveResult> => ({
      status: "invalid",
      fieldErrors: { count: "Count is invalid", name: "Name is required" },
      message: "Check the highlighted fields.",
    }));
    const { result } = renderEditor({ onSave });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "");
    });

    await act(() => result.current.save());
    expect(result.current.status).toBe("invalid");
    expect(result.current.mode).toBe("edit");
    expect(result.current.fieldErrors).toEqual({
      count: "Count is invalid",
      name: "Name is required",
    });

    act(() => result.current.setValue("name", "Item Beta"));
    expect(result.current.status).toBe("idle");
    expect(result.current.fieldErrors).toEqual({ count: "Count is invalid" });
    expect(result.current.message).toBeUndefined();
  });

  it.each([
    { status: "conflict" as const, message: "The record changed." },
    { status: "error" as const, message: "Save failed." },
  ])("preserves a dirty draft after a $status result", async (saveResult) => {
    const { result } = renderEditor({ onSave: async () => saveResult });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });

    await act(() => result.current.save());
    expect(result.current.status).toBe(saveResult.status);
    expect(result.current.message).toBe(saveResult.message);
    expect(result.current.mode).toBe("edit");
    expect(result.current.values.name).toBe("Item Beta");
    expect(result.current.isDirty).toBe(true);
  });

  it("adopts host-supplied canonical values after a successful save", async () => {
    const onSave = vi.fn(async (values: RecordDetailValues): Promise<RecordDetailSaveResult> => ({
      status: "saved",
      values: { ...values, name: "ITEM BETA" },
    }));
    const { result } = renderEditor({ onSave });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });

    await act(() => result.current.save());
    expect(onSave).toHaveBeenCalledWith({ ...INITIAL_VALUES, name: "Item Beta" });
    expect(result.current.mode).toBe("read");
    expect(result.current.status).toBe("idle");
    expect(result.current.values.name).toBe("ITEM BETA");
    expect(result.current.originalValues.name).toBe("ITEM BETA");
    expect(result.current.isDirty).toBe(false);
  });

  it("preserves a saved canonical result until controlled values acknowledge it", async () => {
    const onSave = vi.fn(async (values: RecordDetailValues): Promise<RecordDetailSaveResult> => ({
      status: "saved",
      values: { ...values, name: "ITEM BETA" },
    }));
    const { result, rerender } = renderEditor({ onSave });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });
    await act(() => result.current.save());

    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES } });
    await act(async () => undefined);
    expect(result.current.values.name).toBe("ITEM BETA");

    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "ITEM BETA" } });
    await act(async () => undefined);
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "Server update" } });
    await waitFor(() => expect(result.current.values.name).toBe("Server update"));
  });

  it("keeps rejecting stale pre-save snapshots when beginEdit runs before acknowledgement", async () => {
    const onSave = vi.fn(async (values: RecordDetailValues): Promise<RecordDetailSaveResult> => ({
      status: "saved",
      values: { ...values, name: "ITEM BETA" },
    }));
    const { result, rerender } = renderEditor({ onSave });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });
    await act(() => result.current.save());

    // Start a new edit session before the host publishes the canonical snapshot,
    // then rerender with a fresh copy of the stale pre-save controlled values.
    act(() => {
      result.current.beginEdit();
      result.current.setValue("count", 5);
    });
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES } });
    await act(async () => undefined);
    expect(result.current.originalValues.name).toBe("ITEM BETA");
    expect(result.current.values).toMatchObject({ count: 5, name: "ITEM BETA" });

    // Once the host acknowledges the canonical snapshot, dirty edits stay intact
    // and subsequent genuinely different server updates are observed.
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "ITEM BETA" } });
    await act(async () => undefined);
    expect(result.current.values).toMatchObject({ count: 5, name: "ITEM BETA" });

    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "Server update" } });
    await act(async () => undefined);
    expect(result.current.values).toMatchObject({ count: 5, name: "ITEM BETA" });
    act(() => result.current.cancel());
    expect(result.current.values.name).toBe("Server update");
  });

  it("preserves protection against stale pre-save snapshots across consecutive saves before acknowledgement", async () => {
    const onSave = vi.fn(async (values: RecordDetailValues): Promise<RecordDetailSaveResult> => ({
      status: "saved",
      values: { ...values, name: String(values.name).toUpperCase() },
    }));
    const { result, rerender } = renderEditor({ onSave });

    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });
    await act(() => result.current.save());
    expect(result.current.values.name).toBe("ITEM BETA");

    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Gamma");
    });
    await act(() => result.current.save());
    expect(result.current.values.name).toBe("ITEM GAMMA");

    // Stale pre-first-save snapshot A and intermediate snapshot B must both be ignored.
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES } });
    await act(async () => undefined);
    expect(result.current.values.name).toBe("ITEM GAMMA");
    expect(result.current.originalValues.name).toBe("ITEM GAMMA");

    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "ITEM BETA" } });
    await act(async () => undefined);
    expect(result.current.values.name).toBe("ITEM GAMMA");

    // Canonical C acknowledges and unlocks subsequent server updates.
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "ITEM GAMMA" } });
    await act(async () => undefined);
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "Server update" } });
    await waitFor(() => expect(result.current.values.name).toBe("Server update"));
  });

  it("accepts an authoritative revert to pre-save values when controlled values already published canonical values while saving", async () => {
    let resolveSave!: (result: RecordDetailSaveResult) => void;
    const onSave = vi.fn(
      () =>
        new Promise<RecordDetailSaveResult>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const { result, rerender } = renderEditor({ onSave });

    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });

    let savePromise!: Promise<RecordDetailSaveResult>;
    act(() => {
      savePromise = result.current.save();
    });

    // Host publishes canonical saved values before save() settles.
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "ITEM BETA" } });
    await act(async () => undefined);

    await act(async () => {
      resolveSave({
        status: "saved",
        values: { ...INITIAL_VALUES, name: "ITEM BETA" },
      });
      await savePromise;
    });
    expect(result.current.values.name).toBe("ITEM BETA");

    // Subsequent authoritative server revert back to pre-save A must be applied.
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES } });
    await waitFor(() => expect(result.current.values.name).toBe("Item Alpha"));
    expect(result.current.originalValues.name).toBe("Item Alpha");
  });

  it("preserves newer controlled updates published after in-flight canonical acknowledgement before save settles", async () => {
    let resolveSave!: (result: RecordDetailSaveResult) => void;
    const onSave = vi.fn(
      () =>
        new Promise<RecordDetailSaveResult>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const { result, rerender } = renderEditor({ onSave });

    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });

    let savePromise!: Promise<RecordDetailSaveResult>;
    act(() => {
      savePromise = result.current.save();
    });

    // Host acknowledges saved B, then publishes newer authoritative C while save() is still pending.
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "ITEM BETA" } });
    await act(async () => undefined);
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "Item Gamma" } });
    await act(async () => undefined);

    await act(async () => {
      resolveSave({
        status: "saved",
        values: { ...INITIAL_VALUES, name: "ITEM BETA" },
      });
      await savePromise;
    });

    expect(result.current.mode).toBe("read");
    expect(result.current.status).toBe("idle");
    expect(result.current.values.name).toBe("Item Gamma");
    expect(result.current.originalValues.name).toBe("Item Gamma");

    // Re-entering edit or reverting afterward uses C, and subsequent publications of C/D still work.
    act(() => result.current.beginEdit());
    expect(result.current.values.name).toBe("Item Gamma");
    act(() => result.current.cancel());
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "Item Gamma" } });
    await act(async () => undefined);
    expect(result.current.values.name).toBe("Item Gamma");
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "Item Delta" } });
    await waitFor(() => expect(result.current.values.name).toBe("Item Delta"));
  });

  it("preserves an in-flight revert to pre-save values when controlled values acknowledged canonical values first", async () => {
    let resolveSave!: (result: RecordDetailSaveResult) => void;
    const onSave = vi.fn(
      () =>
        new Promise<RecordDetailSaveResult>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const { result, rerender } = renderEditor({ onSave });

    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });

    let savePromise!: Promise<RecordDetailSaveResult>;
    act(() => {
      savePromise = result.current.save();
    });

    // Host publishes B (acking the save), then reverts to pre-save A before save() settles.
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "ITEM BETA" } });
    await act(async () => undefined);
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES } });
    await act(async () => undefined);

    await act(async () => {
      resolveSave({
        status: "saved",
        values: { ...INITIAL_VALUES, name: "ITEM BETA" },
      });
      await savePromise;
    });

    expect(result.current.values.name).toBe("Item Alpha");
    expect(result.current.originalValues.name).toBe("Item Alpha");
  });

  it("accepts a transformed host update without an exact save acknowledgement", async () => {
    const onSave = vi.fn(async (values: RecordDetailValues): Promise<RecordDetailSaveResult> => ({
      status: "saved",
      values: { ...values, name: "ITEM BETA" },
    }));
    const { result, rerender } = renderEditor({ onSave });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });
    await act(() => result.current.save());

    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "Server transform" } });
    await waitFor(() => expect(result.current.values.name).toBe("Server transform"));
  });

  it("accepts later updates when a saved result matches the controlled snapshot", async () => {
    const { result, rerender } = renderEditor();
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });
    await act(() => result.current.save());

    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, name: "Server update" } });
    await waitFor(() => expect(result.current.values.name).toBe("Server update"));
  });

  it("shares one in-flight save and locks draft mutations until it settles", async () => {
    let resolveSave!: (result: RecordDetailSaveResult) => void;
    const onSave = vi.fn(
      () =>
        new Promise<RecordDetailSaveResult>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const { result } = renderEditor({ onSave });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });

    let first!: Promise<RecordDetailSaveResult>;
    let second!: Promise<RecordDetailSaveResult>;
    act(() => {
      first = result.current.save();
      second = result.current.save();
    });
    expect(first).toBe(second);
    expect(result.current.status).toBe("saving");
    act(() => {
      result.current.setValue("name", "Item Gamma");
      result.current.revertAll();
      result.current.cancel();
    });
    expect(result.current.values.name).toBe("Item Beta");
    expect(result.current.mode).toBe("edit");

    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    resolveSave({ status: "saved", values: { ...INITIAL_VALUES, name: "Item Beta" } });
    await act(() => first);
    expect(result.current.mode).toBe("read");
  });

  it("resets for a new record key", () => {
    const { result, rerender } = renderEditor();
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Dirty value");
    });

    rerender({ recordKey: "record-b", values: { name: "Item Beta" } });
    expect(result.current.values).toEqual({ name: "Item Beta" });
    expect(result.current.mode).toBe("read");
    expect(result.current.isDirty).toBe(false);
  });

  it("refreshes clean same-record values but preserves dirty edits", async () => {
    const { result, rerender } = renderEditor();
    act(() => result.current.beginEdit());
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, count: 3 } });
    await waitFor(() => expect(result.current.values.count).toBe(3));
    expect(result.current.mode).toBe("edit");

    act(() => {
      result.current.setValue("name", "Dirty value");
    });
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, count: 4 } });
    await act(async () => undefined);
    expect(result.current.values).toMatchObject({ count: 3, name: "Dirty value" });
    expect(result.current.originalValues.count).toBe(3);
  });

  it("cancel reconciles a dirty session to the latest same-record canonical values", async () => {
    const { result, rerender } = renderEditor();
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Dirty value");
    });
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, count: 4 } });
    await act(async () => undefined);
    expect(result.current.values).toMatchObject({ count: 2, name: "Dirty value" });

    act(() => result.current.cancel());
    expect(result.current.mode).toBe("read");
    expect(result.current.values).toEqual({ ...INITIAL_VALUES, count: 4 });
    expect(result.current.originalValues).toEqual({ ...INITIAL_VALUES, count: 4 });
  });

  it("revert-all reconciles a dirty session to the latest same-record canonical values", async () => {
    const { result, rerender } = renderEditor();
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Dirty value");
    });
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, count: 4 } });
    await act(async () => undefined);

    act(() => result.current.revertAll());
    expect(result.current.mode).toBe("edit");
    expect(result.current.values).toEqual({ ...INITIAL_VALUES, count: 4 });
    expect(result.current.isDirty).toBe(false);
  });

  it("reconciles to latest canonical values when editing returns the old draft to clean", async () => {
    const { result, rerender } = renderEditor();
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Dirty value");
    });
    rerender({ recordKey: "record-a", values: { ...INITIAL_VALUES, count: 4 } });
    await act(async () => undefined);

    act(() => result.current.setValue("name", "Item Alpha"));
    expect(result.current.values).toEqual({ ...INITIAL_VALUES, count: 4 });
    expect(result.current.originalValues).toEqual({ ...INITIAL_VALUES, count: 4 });
    expect(result.current.isDirty).toBe(false);
  });

  it("isolates in-flight saves by record key", async () => {
    const pending = new Map<string, (result: RecordDetailSaveResult) => void>();
    const onSave = vi.fn(
      (values: RecordDetailValues) =>
        new Promise<RecordDetailSaveResult>((resolve) => {
          pending.set(String(values.name), resolve);
        }),
    );
    const { result, rerender } = renderEditor({ onSave });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Record A draft");
    });
    let first!: Promise<RecordDetailSaveResult>;
    act(() => {
      first = result.current.save();
    });
    await waitFor(() => expect(pending.has("Record A draft")).toBe(true));

    rerender({ recordKey: "record-b", values: { name: "Record B" } });
    expect(result.current.values).toEqual({ name: "Record B" });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Record B draft");
    });
    let second!: Promise<RecordDetailSaveResult>;
    act(() => {
      second = result.current.save();
    });
    expect(second).not.toBe(first);
    await waitFor(() => expect(pending.has("Record B draft")).toBe(true));

    pending.get("Record A draft")!({
      status: "saved",
      values: { name: "Record A canonical" },
    });
    await act(() => first);
    expect(result.current.status).toBe("saving");
    expect(result.current.values).toEqual({ name: "Record B draft" });

    pending.get("Record B draft")!({
      status: "saved",
      values: { name: "Record B canonical" },
    });
    await act(() => second);
    expect(result.current.status).toBe("idle");
    expect(result.current.values).toEqual({ name: "Record B canonical" });
  });

  it("isolates saves across A to B to A sessions and ignores the stale A result", async () => {
    const pending = new Map<string, (result: RecordDetailSaveResult) => void>();
    const onSave = vi.fn(
      (values: RecordDetailValues) =>
        new Promise<RecordDetailSaveResult>((resolve) => {
          pending.set(String(values.name), resolve);
        }),
    );
    const { result, rerender } = renderEditor({ onSave });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Old A draft");
    });
    let oldASave!: Promise<RecordDetailSaveResult>;
    act(() => {
      oldASave = result.current.save();
    });
    await waitFor(() => expect(pending.has("Old A draft")).toBe(true));

    rerender({ recordKey: "record-b", values: { name: "Record B" } });
    rerender({ recordKey: "record-a", values: { name: "Fresh A" } });
    expect(result.current.values).toEqual({ name: "Fresh A" });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "New A draft");
    });

    let newASave!: Promise<RecordDetailSaveResult>;
    act(() => {
      newASave = result.current.save();
    });
    expect(newASave).not.toBe(oldASave);
    await waitFor(() => expect(pending.has("New A draft")).toBe(true));
    expect(onSave).toHaveBeenCalledTimes(2);

    pending.get("Old A draft")!({ status: "saved", values: { name: "Stale A canonical" } });
    await act(() => oldASave);
    expect(result.current.status).toBe("saving");
    expect(result.current.mode).toBe("edit");
    expect(result.current.values).toEqual({ name: "New A draft" });

    pending.get("New A draft")!({ status: "saved", values: { name: "Fresh A canonical" } });
    await act(() => newASave);
    expect(result.current.status).toBe("idle");
    expect(result.current.mode).toBe("read");
    expect(result.current.values).toEqual({ name: "Fresh A canonical" });
  });

  it("contains thrown save callbacks as a neutral error outcome", async () => {
    const { result } = renderEditor({
      onSave: async () => {
        throw new Error("Connection unavailable");
      },
    });
    act(() => {
      result.current.beginEdit();
      result.current.setValue("name", "Item Beta");
    });

    const outcome = await act(() => result.current.save());
    expect(outcome).toEqual({ status: "error", message: "Connection unavailable" });
    expect(result.current.status).toBe("error");
    expect(result.current.mode).toBe("edit");
    expect(result.current.isDirty).toBe(true);
  });
});

function renderEditor(overrides?: {
  onSave?: (values: RecordDetailValues) => RecordDetailSaveResult | Promise<RecordDetailSaveResult>;
}) {
  const onSave =
    overrides?.onSave ?? vi.fn(async () => ({ status: "saved", values: INITIAL_VALUES }) as const);
  return renderHook(
    ({ recordKey, values }: { recordKey: string; values: RecordDetailValues }) =>
      useRecordDetailEditor({ recordKey, values, onSave }),
    { initialProps: { recordKey: "record-a", values: INITIAL_VALUES } },
  );
}
