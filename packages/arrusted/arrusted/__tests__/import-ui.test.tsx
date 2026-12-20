// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DataModel } from "../../../generated-app-runtime/data";
import { DataImporter } from "../src/import/ui";
import type { ImportMappingIssue } from "../src/import/index";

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

const noteModel: DataModel = {
  id: "note",
  name: "Note",
  fields: [
    { id: "title", name: "title", label: "Title", type: "text", required: true, readOnly: false },
  ],
  relations: [],
};

function makeCsvFile(name: string, content: string): File {
  const file = new File([content], name, { type: "text/csv" });
  // jsdom File.prototype.text may not be implemented in older versions; ensure it resolves cleanly.
  if (typeof file.text !== "function") {
    Object.defineProperty(file, "text", { value: async () => content });
  }
  return file;
}

const relationIssue = (
  row: number,
  code: "ambiguous_relation" | "unresolved_relation",
  rawValue: string,
  fieldId = "region",
  column = "Region",
): ImportMappingIssue => ({
  code,
  row,
  fieldId,
  column,
  rawValue,
  message: `Row ${row}: ${column}: ${code} "${rawValue}".`,
});

async function showImportIssues(issues: ImportMappingIssue[], error = issues[0]!.message) {
  const onSave = vi.fn();
  render(
    <DataImporter
      asOf="2026-12-17"
      initialSource={{ fileName: "issues.csv", headers: ["Title"], rows: [{ Title: "Test" }] }}
      mode="draft"
      model={noteModel}
      models={[noteModel]}
      onPreview={async () => ({ ok: false, error, issues })}
      onSave={onSave}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
  const alert = within(await screen.findByRole("alert"));
  expect(screen.queryByRole("button", { name: "Save drafts" })).toBeNull();
  expect(onSave).not.toHaveBeenCalled();
  return alert;
}

describe("DataImporter UI", () => {
  it("shows the missing name after 99 ambiguous rows and lets the operator find all affected rows", async () => {
    const ambiguous = Array.from({ length: 99 }, (_, i) =>
      relationIssue(i + 1, "ambiguous_relation", "Central"),
    );
    const missing = relationIssue(100, "unresolved_relation", "South");
    const alert = await showImportIssues([...ambiguous, missing]);

    expect(alert.getByText(ambiguous[0]!.message)).toBeTruthy();
    expect(alert.queryByText(ambiguous[1]!.message)).toBeNull();
    expect(alert.getByText("99 affected rows")).toBeTruthy();
    expect(
      alert.getByText(`Data rows: ${ambiguous.map((issue) => issue.row).join(", ")}`),
    ).toBeTruthy();
    expect(alert.getByText(missing.message)).toBeTruthy();
    expect(alert.queryByText(/more issues/)).toBeNull();
  });

  it("preserves custom summaries, first occurrence order, and independently fixable issues", async () => {
    const first = relationIssue(2, "unresolved_relation", "Central");
    const anotherField = relationIssue(3, "unresolved_relation", "Central", "other_region");
    const anotherColumn = relationIssue(4, "unresolved_relation", "Central", "region", "Area");
    const anotherCode = relationIssue(5, "ambiguous_relation", "Central");
    const anotherValue = relationIssue(6, "unresolved_relation", "central");
    const unrelated = { code: "unresolved_enum" as const, message: "Choose an option for Status." };
    const extra = relationIssue(9, "unresolved_relation", "South");
    const alert = await showImportIssues(
      [
        first,
        anotherField,
        anotherColumn,
        anotherCode,
        anotherValue,
        unrelated,
        relationIssue(8, "unresolved_relation", "Central"),
        extra,
      ],
      "Check the import mapping",
    );

    expect(alert.getByText("Check the import mapping")).toBeTruthy();
    expect(alert.getByText("Data rows: 2, 8")).toBeTruthy();
    expect(alert.queryByText(/^Row 8:/)).toBeNull();
    const visible = alert.getAllByRole("listitem").map((item) => item.textContent);
    [first, anotherField, anotherColumn, anotherCode, anotherValue, unrelated].forEach(
      (issue, index) => {
        expect(visible[index]).toContain(issue.message);
      },
    );
    const more = alert.getByText("Show more issues").closest("details")!;
    expect(within(more).getByText(extra.message)).toBeTruthy();
  });

  it("guides file upload -> enum remap -> preview (creates + updates) -> save with host lock lifecycle", async () => {
    const lockEvents: boolean[] = [];
    const frozenInput = { model: "deal", requestId: "srv-req-1" };
    const onPreview = vi.fn(async () => ({
      ok: true as const,
      schemaRevisionId: "5",
      frozenInput,
      rows: [
        {
          recordId: "11111111-1111-4111-8111-111111111111",
          values: { deal_code: "DL-1", title: "Acme", stage: "closed_won" },
        },
        { values: { deal_code: "DL-2", title: "Beta", stage: "negotiation" } },
      ],
    }));
    const onSave = vi.fn(async () => ({ ok: true as const, count: 2, changeSetId: 88 }));
    const onComplete = vi.fn();

    render(
      <DataImporter
        asOf="2026-12-17"
        mode="mainline"
        model={dealModel}
        models={[dealModel]}
        onComplete={onComplete}
        onLockChange={(locked) => lockEvents.push(locked)}
        onPreview={onPreview}
        onSave={onSave}
      />,
    );

    const fileInput = screen.getByLabelText("CSV file");
    fireEvent.change(fileInput, {
      target: {
        files: [
          makeCsvFile(
            "deals.csv",
            "Deal Code,Title,Stage\nDL-1,Acme,Closed Won\nDL-2,Beta,In Progress",
          ),
        ],
      },
    });

    await waitFor(() => {
      expect(screen.getByText("Map unrecognized enum values")).toBeTruthy();
    });
    // Fresh upload defaults to create-only (matchBy = "").
    expect((screen.getByLabelText("Match existing by") as HTMLSelectElement).value).toBe("");

    // Map "In Progress" -> "negotiation" (control stays visible so mis-clicks can be corrected).
    const enumSelect = screen.getByLabelText("Map Stage value In Progress") as HTMLSelectElement;
    fireEvent.change(enumSelect, { target: { value: "negotiation" } });
    expect((screen.getByLabelText("Map Stage value In Progress") as HTMLSelectElement).value).toBe(
      "negotiation",
    );
    fireEvent.change(screen.getByLabelText("Match existing by"), {
      target: { value: "deal_code" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => {
      expect(screen.getByTestId("import-preview")).toBeTruthy();
      expect(lockEvents.at(-1)).toBe(true);
    });
    expect(screen.getByText("1 new")).toBeTruthy();
    expect(screen.getByText("1 update")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Apply records" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("2 rows saved");
      expect(lockEvents.at(-1)).toBe(false);
    });
    expect(onSave).toHaveBeenCalledWith({
      input: frozenInput,
      schemaRevisionId: "5",
      mode: "mainline",
    });
    expect(onComplete).toHaveBeenCalledWith({ count: 2, changeSetId: 88 });
  });

  const modes = ["draft", "mainline"] as const;
  it.each(modes)("retries %s after uncertain Save", async (mode) => {
    const saveLabel = mode === "draft" ? "Save drafts" : "Apply records";
    const destination =
      mode === "draft"
        ? "Check Review for the draft"
        : "Check the target table at the previewed effective date";
    const frozenInput = { model: "deal", requestId: "srv-req-idempotent" };
    const onPreview = vi.fn(async () => ({
      ok: true as const,
      schemaRevisionId: "9",
      frozenInput,
      rows: [{ values: { deal_code: "DL-1", title: "Acme", stage: "closed_won" } }],
    }));
    const onSave = vi
      .fn()
      .mockResolvedValueOnce({ ok: false as const, error: "Date is no longer valid" })
      .mockRejectedValueOnce(new Error("Network timeout"))
      .mockResolvedValueOnce({ ok: false as const, error: "Temporary auth check failed" })
      .mockResolvedValueOnce({ ok: true as const, count: 1, changeSetId: 105 });

    render(
      <DataImporter
        asOf="2026-12-17"
        mode={mode}
        model={dealModel}
        models={[dealModel]}
        onPreview={onPreview}
        onSave={onSave}
      />,
    );

    fireEvent.change(screen.getByLabelText("CSV file"), {
      target: {
        files: [makeCsvFile("deals.csv", "Deal Code,Title,Stage\nDL-1,Acme,Closed Won")],
      },
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Preview changes" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: saveLabel })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: saveLabel }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("Date is no longer valid");
    });
    expect(
      (screen.getByRole("button", { name: "Edit mapping" }) as HTMLButtonElement).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: saveLabel }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Retry same save" })).toBeTruthy();
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Network timeout");
    expect(alert.textContent).toContain("The import may already have saved.");
    expect(alert.textContent).toContain("Retry the same save here");
    expect(alert.textContent).toContain(destination);
    expect(
      (screen.getByRole("button", { name: "Edit mapping" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Retry same save" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Temporary auth check failed");
      expect(screen.getByRole("alert").textContent).toContain("The import may already have saved.");
      expect(screen.getByRole("alert").textContent).toContain(destination);
    });
    expect(
      (screen.getByRole("button", { name: "Edit mapping" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Retry same save" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("1 row saved");
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onSave).toHaveBeenCalledTimes(4);
    for (const [request] of onSave.mock.calls) {
      expect(request.input).toBe(frozenInput);
      expect(request.schemaRevisionId).toBe("9");
      expect(request.mode).toBe(mode);
    }
  });

  it("discards stale async file.text() completion when host switches target table mid-read", async () => {
    let resolveFileText!: (value: string) => void;
    const slowFile = new File(["Title\nHello"], "notes.csv", { type: "text/csv" });
    Object.defineProperty(slowFile, "text", {
      value: () =>
        new Promise<string>((resolve) => {
          resolveFileText = resolve;
        }),
    });

    const { rerender } = render(
      <DataImporter
        asOf="2026-12-17"
        mode="mainline"
        model={dealModel}
        models={[dealModel, noteModel]}
        onPreview={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("CSV file"), {
      target: { files: [slowFile] },
    });

    // Host switches table while file.text() is still pending.
    rerender(
      <DataImporter
        asOf="2026-12-17"
        mode="mainline"
        model={noteModel}
        models={[dealModel, noteModel]}
        onPreview={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    resolveFileText("Title\nHello");
    await new Promise((r) => setTimeout(r, 20));
    // Stale read must be ignored — no mapping table rendered for noteModel.
    expect(screen.queryByRole("button", { name: "Preview changes" })).toBeNull();
  });

  it("supports preloaded initialSource/initialMapping and renders resolvedLabels in preview", async () => {
    const companyUuid = "00000000-0000-4000-8000-0000000000c1";
    const onPreview = vi.fn().mockResolvedValue({
      ok: true,
      schemaRevisionId: "9",
      rows: [{ values: { title: "Enterprise Renewal", stage: companyUuid } }],
      frozenInput: { model: "deal", requestId: "req-2", rows: [] },
      resolvedLabels: { stage: { [companyUuid]: "Acme Corp" } },
    });

    render(
      <DataImporter
        asOf="2026-12-17"
        initialMapping={{
          model: "deal",
          columns: { Name: "title", Status: "stage" },
        }}
        initialSource={{
          fileName: "agent-batch.csv",
          headers: ["Name", "Status"],
          rows: [{ Name: "Enterprise Renewal", Status: "won" }],
        }}
        mode="draft"
        model={dealModel}
        models={[dealModel]}
        onPreview={onPreview}
        onSave={vi.fn()}
      />,
    );

    // Preloaded source renders mapping table immediately without file upload.
    expect(screen.getByText(/agent-batch\.csv \(1 row\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => {
      expect(screen.getByTestId("import-preview")).toBeTruthy();
    });
    expect(screen.getByText("Acme Corp")).toBeTruthy();
    expect(screen.queryByText(companyUuid)).toBeNull();
  });

  it("backfills default relationLookup when initialMapping omits it for non-UUID relation values", async () => {
    const companyModel: DataModel = {
      id: "company",
      name: "Company",
      display_field_id: "name",
      fields: [
        { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
      ],
      relations: [],
    };
    const dealWithCompany: DataModel = {
      ...dealModel,
      fields: [
        ...dealModel.fields,
        {
          id: "company",
          name: "company",
          label: "Company",
          type: "relation",
          target_model: "company",
          required: false,
          readOnly: false,
        },
      ],
    };
    const onPreview = vi.fn().mockResolvedValue({
      ok: true,
      schemaRevisionId: "9",
      rows: [{ values: { title: "Deal 1" } }],
      frozenInput: { model: "deal", requestId: "req-3", rows: [] },
    });

    render(
      <DataImporter
        asOf="2026-12-17"
        initialMapping={{ model: "deal", columns: { Name: "title", Account: "company" } }}
        initialSource={{
          fileName: "agent-batch.csv",
          headers: ["Name", "Account"],
          rows: [{ Name: "Deal 1", Account: "Acme Corp" }],
        }}
        mode="draft"
        model={dealWithCompany}
        models={[dealWithCompany, companyModel]}
        onPreview={onPreview}
        onSave={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => expect(onPreview).toHaveBeenCalledOnce());
    expect(onPreview.mock.calls[0]?.[0].mapping.relationLookup).toEqual({ company: "name" });
  });

  it("renders saved-mapping picker and Save mapping controls only when wired by host", async () => {
    const onSaveMapping = vi.fn().mockResolvedValue({
      ok: true,
      saved: {
        id: "map-2",
        name: "Monthly Deals",
        mapping: { model: "deal", columns: { Name: "title", Status: "stage" } },
      },
    });

    render(
      <DataImporter
        asOf="2026-12-17"
        initialSource={{
          fileName: "deals.csv",
          headers: ["Name", "Status", "ExtraDriftCol"],
          rows: [{ Name: "Renewal", Status: "won", ExtraDriftCol: "ignored-val" }],
        }}
        mode="mainline"
        model={dealModel}
        models={[dealModel]}
        onPreview={vi.fn()}
        onSave={vi.fn()}
        onSaveMapping={onSaveMapping}
        savedMappings={[
          {
            id: "map-1",
            name: "CRM Export",
            mapping: {
              model: "deal",
              columns: { OldRenamedCol: "title", Name: "title", Status: "stage" },
            },
          },
        ]}
      />,
    );

    fireEvent.change(screen.getByLabelText("Saved mapping"), { target: { value: "map-1" } });
    expect((screen.getByLabelText("Mapping name") as HTMLInputElement).value).toBe("CRM Export");

    fireEvent.change(screen.getByLabelText("Mapping name"), { target: { value: "Monthly Deals" } });
    fireEvent.click(screen.getByRole("button", { name: "Save mapping" }));
    await waitFor(() => {
      expect(onSaveMapping).toHaveBeenCalledOnce();
      expect(screen.getByRole("status").textContent).toContain('Saved mapping "Monthly Deals"');
    });
    expect(onSaveMapping.mock.calls[0]?.[0].mapping.columns).toEqual({
      Name: "title",
      Status: "stage",
      ExtraDriftCol: "",
    });
    // Newly saved mapping is immediately selectable in the picker even before host updates savedMappings prop.
    expect((screen.getByLabelText("Saved mapping") as HTMLSelectElement).value).toBe("map-2");
    expect(screen.getByRole("option", { name: "Monthly Deals" })).toBeTruthy();
  });

  it("warns explicitly when a saved mapping's matchBy field is no longer unique", () => {
    render(
      <DataImporter
        asOf="2026-12-17"
        initialMapping={{
          model: "deal",
          columns: { Name: "title" },
          matchBy: "retired_unique_field",
        }}
        initialSource={{
          fileName: "deals.csv",
          headers: ["Name"],
          rows: [{ Name: "Renewal" }],
        }}
        mode="mainline"
        model={dealModel}
        models={[dealModel]}
        onPreview={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    expect(screen.getByRole("alert").textContent).toContain(
      'Saved match field "retired_unique_field" is no longer a unique field',
    );
  });
});
