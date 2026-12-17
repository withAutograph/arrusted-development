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
});
