// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DataModel } from "../../../generated-app-runtime/data";
import { DataImporter } from "../src/import/ui";
import { fingerprintHeaders, type ImportMapping } from "../src/import/index";

afterEach(() => {
  cleanup();
});

const dealModel: DataModel = {
  id: "deal",
  name: "Deal",
  display_field_id: "title",
  fields: [
    {
      id: "deal_code",
      name: "deal_code",
      label: "Deal Code",
      type: "text",
      is_unique: true,
      required: true,
      readOnly: false,
    },
    { id: "title", name: "title", label: "Title", type: "text", required: true, readOnly: false },
    {
      id: "stage",
      name: "stage",
      label: "Stage",
      type: "enum",
      required: true,
      readOnly: false,
      option_set: [
        { id: "negotiation", label: "Negotiation" },
        { id: "closed_won", label: "Closed Won" },
      ],
    },
  ],
  relations: [],
};

describe("DataImporter UI", () => {
  it("guides paste CSV -> auto-map -> enum remap -> preview (creates + updates) -> save", async () => {
    const onPreview = vi.fn(async () => ({
      ok: true as const,
      schemaRevisionId: "5",
      frozenInput: { model: "deal" },
      rows: [
        {
          recordId: "11111111-1111-4111-8111-111111111111",
          values: { deal_code: "DL-1", title: "Acme", stage: "closed_won" },
        },
        { values: { deal_code: "DL-2", title: "Beta", stage: "negotiation" } },
      ],
    }));
    const onSave = vi.fn(async () => ({ ok: true as const, count: 2, changeSetId: 88 }));

    render(
      <DataImporter
        initialDate="2026-12-17"
        models={[dealModel]}
        onPreview={onPreview}
        onSave={onSave}
      />,
    );

    // Switch to paste CSV mode and load a CSV with an unrecognized enum value ("In Progress").
    fireEvent.click(screen.getByRole("button", { name: "Paste CSV text" }));
    fireEvent.change(screen.getByLabelText("Paste CSV"), {
      target: {
        value: "Deal Code,Title,Stage\nDL-1,Acme,Closed Won\nDL-2,Beta,In Progress",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Load pasted CSV" }));

    // Conditional enum mapper appears for "In Progress".
    expect(screen.getByText("Map unrecognized enum values")).toBeTruthy();
    const enumSelect = screen.getByLabelText("Map Stage value In Progress");
    fireEvent.change(enumSelect, { target: { value: "negotiation" } });

    // Preview import.
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
    await waitFor(() => {
      expect(screen.getByTestId("import-preview")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Confirm and save" })).toBeTruthy();
    });
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(screen.getByText("1 new")).toBeTruthy();
    expect(screen.getByText("1 update")).toBeTruthy();

    // Confirm and save.
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("2 rows saved");
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("recalls a saved mapping by header fingerprint and displays the matched badge", () => {
    const saved: ImportMapping = {
      version: 1,
      model: "deal",
      name: "HubSpot Deals",
      headerFingerprint: fingerprintHeaders(["Deal Code", "Title", "Stage"]),
      columns: { "Deal Code": "deal_code", Title: "title", Stage: "stage" },
      enumValues: { stage: { "In Progress": "negotiation" } },
      matchBy: "deal_code",
    };

    render(
      <DataImporter
        initialDate="2026-12-17"
        models={[dealModel]}
        onPreview={vi.fn()}
        onSave={vi.fn()}
        savedMappings={[saved]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Paste CSV text" }));
    fireEvent.change(screen.getByLabelText("Paste CSV"), {
      target: {
        value: "Deal Code,Title,Stage\nDL-2,Beta,In Progress",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Load pasted CSV" }));

    expect(screen.getByText("Matched saved mapping: HubSpot Deals")).toBeTruthy();
    // Because saved mapping already maps "In Progress" -> "negotiation", no warning banner appears.
    expect(screen.queryByText("Map unrecognized enum values")).toBeNull();
  });

  it("preserves explicit 'Always create new records' matchBy selection across column mapping changes", () => {
    render(
      <DataImporter
        initialDate="2026-12-17"
        models={[dealModel]}
        onPreview={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Paste CSV text" }));
    fireEvent.change(screen.getByLabelText("Paste CSV"), {
      target: {
        value: "Deal Code,Title,Stage\nDL-1,Acme,Closed Won",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Load pasted CSV" }));

    const matchSelect = screen.getByLabelText("Match existing records by") as HTMLSelectElement;
    expect(matchSelect.value).toBe("deal_code");
    fireEvent.change(matchSelect, { target: { value: "" } });
    expect(matchSelect.value).toBe("");

    // Changing an unrelated column mapping must not silently re-enable matchBy.
    fireEvent.change(screen.getByLabelText("Map column Title"), { target: { value: "" } });
    expect(matchSelect.value).toBe("");
  });

  it("invalidates loaded mapping when pasted CSV is edited (F8) and reports busy lock during preview/save (F9)", async () => {
    const busyStates: boolean[] = [];
    let resolveSave!: (value: { ok: true; count: number; changeSetId: number }) => void;
    const onPreview = vi.fn(async () => ({
      ok: true as const,
      schemaRevisionId: "5",
      frozenInput: { model: "deal" },
      rows: [{ values: { deal_code: "DL-1", title: "Updated", stage: "closed_won" } }],
    }));
    const onSave = vi.fn(
      () =>
        new Promise<{ ok: true; count: number; changeSetId: number }>((resolve) => {
          resolveSave = resolve;
        }),
    );

    render(
      <DataImporter
        initialDate="2026-12-17"
        models={[dealModel]}
        onBusyChange={(busy) => busyStates.push(busy)}
        onPreview={onPreview}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Paste CSV text" }));
    fireEvent.change(screen.getByLabelText("Paste CSV"), {
      target: { value: "Deal Code,Title,Stage\nDL-1,Old,Closed Won" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Load pasted CSV" }));
    expect(screen.getByRole("button", { name: "Preview import" })).toBeTruthy();

    // Editing pasted CSV must clear the stale mapping so Preview cannot submit old rows.
    fireEvent.change(screen.getByLabelText("Paste CSV"), {
      target: { value: "Deal Code,Title,Stage\nDL-1,Updated,Closed Won" },
    });
    expect(screen.queryByRole("button", { name: "Preview import" })).toBeNull();

    // Reloading with the edited CSV restores mapping and sends the updated value to onPreview.
    fireEvent.click(screen.getByRole("button", { name: "Load pasted CSV" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
    await waitFor(() => {
      expect(screen.getByTestId("import-preview")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Confirm and save" })).toBeTruthy();
    });
    expect(onPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        rows: [{ "Deal Code": "DL-1", Title: "Updated", Stage: "Closed Won" }],
      }),
    );
    expect(busyStates.at(-1)).toBe(true);

    // Start deferred Save: busy lock stays true until Save settles.
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    expect(busyStates.at(-1)).toBe(true);
    resolveSave({ ok: true, count: 1, changeSetId: 99 });
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("1 row saved");
      expect(busyStates.at(-1)).toBe(false);
    });
  });

  it("retains frozenInput and disables Edit mapping after uncertain Save transport error so retry replays the exact request (F10)", async () => {
    const frozenPayload = { model: "deal", requestId: "req-idempotent-1234" };
    const onPreview = vi.fn(async () => ({
      ok: true as const,
      schemaRevisionId: "5",
      frozenInput: frozenPayload,
      rows: [{ values: { deal_code: "DL-1", title: "Acme", stage: "closed_won" } }],
    }));
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network timeout"))
      .mockResolvedValueOnce({ ok: true as const, count: 1, changeSetId: 105 });

    render(
      <DataImporter
        initialDate="2026-12-17"
        models={[dealModel]}
        onPreview={onPreview}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Paste CSV text" }));
    fireEvent.change(screen.getByLabelText("Paste CSV"), {
      target: { value: "Deal Code,Title,Stage\nDL-1,Acme,Closed Won" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Load pasted CSV" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview import" }));
    await waitFor(() => {
      expect(screen.getByTestId("import-preview")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Confirm and save" })).toBeTruthy();
    });

    // First Save throws (response lost) -> Edit mapping must be disabled and button switches to Retry same save.
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Network timeout");
      expect(screen.getByRole("button", { name: "Retry same save" })).toBeTruthy();
    });
    expect(
      (screen.getByRole("button", { name: "Edit mapping" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    // Retry replays the exact same frozenPayload (same requestId).
    fireEvent.click(screen.getByRole("button", { name: "Retry same save" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("1 row saved");
    });
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave.mock.calls[0]?.[0].frozenInput).toBe(frozenPayload);
    expect(onSave.mock.calls[1]?.[0].frozenInput).toBe(frozenPayload);
  });
});
