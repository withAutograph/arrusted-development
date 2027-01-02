// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DataModel } from "../../../generated-app-runtime/data";
import { DataImporter, type DataImporterProps } from "../src/import/ui";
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

  const warehouseModel: DataModel = {
    ...noteModel,
    id: "warehouse",
    name: "Warehouse",
    display_field_id: "title",
  };
  const shipmentModel: DataModel = {
    ...noteModel,
    id: "shipment",
    name: "Shipment",
    fields: [
      ...noteModel.fields,
      {
        id: "warehouse",
        name: "warehouse",
        label: "Warehouse",
        type: "relation",
        target_model: "warehouse",
        required: true,
        readOnly: false,
      },
    ],
  };
  const shipmentMapping = {
    model: "shipment",
    columns: { Title: "title", Warehouse: "warehouse" },
    relationLookup: { warehouse: "title" },
  };

  it.each([true, false])(
    "only offers whole-record exclusions for changelogs (mapped IDs %s)",
    async (byId) => {
      const model = {
        ...shipmentModel,
        fields: shipmentModel.fields.map((f) => (f.id === "title" ? { ...f, is_unique: true } : f)),
      };
      const id = "aaaaaaaa-1111-4111-8111-111111111111";
      const rows = [
        { ID: id, Date: "2022-01-01", Title: "A", Warehouse: "Unknown" },
        { ID: id.toUpperCase(), Date: "2023-01-01", Title: "B", Warehouse: "East" },
        {
          ID: "bbbbbbbb-1111-4111-8111-111111111111",
          Date: "2023-01-01",
          Title: "C",
          Warehouse: "East",
        },
      ];
      const issue = relationIssue(1, "unresolved_relation", "Unknown", "warehouse", "Warehouse");
      render(
        <DataImporter
          asOf="2026-12-17"
          mode="draft"
          model={model}
          models={[model, warehouseModel]}
          initialMapping={{
            ...shipmentMapping,
            history: true,
            effectiveStartColumn: "Date",
            ...(byId ? { recordIdColumn: "ID" } : { matchBy: "title" }),
          }}
          initialSource={{ fileName: "shipments.csv", headers: Object.keys(rows[0]!), rows }}
          onPreview={async () => ({ ok: false, error: issue.message, issues: [issue] })}
          onSave={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
      await screen.findByRole("alert");
      if (byId)
        expect(screen.getByRole("button", { name: "Leave out 2 and preview 1 row" })).toBeTruthy();
      else expect(screen.queryByRole("button", { name: /Leave out/ })).toBeNull();
    },
  );

  it("submits one corrected 92-row proposal, replays it, and keeps only the eight held rows", async () => {
    const heldNumbers = [14, 25, 36, 47, 58, 69, 80, 91];
    const rows = Array.from({ length: 100 }, (_, index) => ({
      Title: `Shipment ${index + 1}`,
      Warehouse:
        index < 12
          ? "East Warehouse"
          : heldNumbers.includes(index + 1)
            ? "West Annex"
            : "North Depot",
    }));
    const warehouses = new Map([
      ["North Depot", "00000000-0000-4000-8000-0000000000a1"],
      ["East Depot", "00000000-0000-4000-8000-0000000000a2"],
      ["West Depot", "00000000-0000-4000-8000-0000000000a3"],
    ]);
    const frozen: unknown[] = [];
    const onPreview = vi.fn<DataImporterProps["onPreview"]>(async ({ rows: proposed }) => {
      const issues = proposed.flatMap(({ Warehouse }, index) =>
        warehouses.has(Warehouse!)
          ? []
          : [relationIssue(index + 1, "unresolved_relation", Warehouse!, "warehouse", "Warehouse")],
      );
      if (issues.length) return { ok: false, error: issues[0]!.message, issues };
      const previewRows = proposed.map(({ Title, Warehouse }) => ({
        values: { title: Title, warehouse: warehouses.get(Warehouse!) },
      }));
      const frozenInput = {
        model: "shipment",
        requestId: `delivery-${frozen.length + 1}`,
        rows: previewRows,
      };
      frozen.push(frozenInput);
      return { ok: true, schemaRevisionId: "9", rows: previewRows, frozenInput };
    });
    const onSave = vi
      .fn<DataImporterProps["onSave"]>()
      .mockRejectedValueOnce(new Error("Delivery reply lost"))
      .mockResolvedValueOnce({ ok: true, count: 92, changeSetId: 105 })
      .mockRejectedValueOnce(new Error("Row 1: Delivery reply lost"))
      .mockResolvedValueOnce({ ok: true, count: 8, changeSetId: 106 });
    render(
      <DataImporter
        asOf="2026-12-17"
        initialMapping={shipmentMapping}
        initialSource={{ fileName: "shipments.csv", headers: ["Title", "Warehouse"], rows }}
        mode="draft"
        model={shipmentModel}
        models={[shipmentModel, warehouseModel]}
        onPreview={onPreview}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await screen.findByRole("button", { name: "Leave out 20 and preview 80 rows" });
    fireEvent.change(screen.getByLabelText("Correct Warehouse value East Warehouse"), {
      target: { value: "East Depot" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply corrections and recheck" }));
    const previewReady = await screen.findByRole("button", {
      name: "Leave out 8 and preview 92 rows",
    });
    const corrected = rows.map((row, index) =>
      index < 12 ? { ...row, Warehouse: "East Depot" } : row,
    );
    expect(onPreview.mock.calls.map(([request]) => request.rows)).toEqual([rows, corrected]);

    fireEvent.click(previewReady);
    const preview = within(await screen.findByTestId("import-preview"));
    expect(
      preview.getByText(new RegExp(`8 rows left out\\. Data rows: ${heldNumbers.join(", ")}`)),
    ).toBeTruthy();
    expect(onPreview.mock.lastCall?.[0].rows).toEqual(
      corrected.filter(({ Warehouse }) => Warehouse !== "West Annex"),
    );
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(preview.getByRole("button", { name: "Save drafts" }));
    const retry = await preview.findByRole("button", { name: "Retry same save" });
    expect(screen.getByRole("alert").textContent).toContain("Delivery reply lost");
    expect(
      (preview.getByRole("button", { name: "Back to corrections" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(retry);
    expect((await screen.findByRole("status")).textContent).toMatch(
      /92 rows saved.*8 rows not submitted/u,
    );
    expect(onPreview).toHaveBeenCalledTimes(3);
    expect(onSave.mock.calls).toEqual([
      [{ input: frozen[0], schemaRevisionId: "9", mode: "draft" }],
      [{ input: frozen[0], schemaRevisionId: "9", mode: "draft" }],
    ]);
    expect(onSave.mock.calls[1]?.[0].input).toBe(onSave.mock.calls[0]?.[0].input);

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    const heldAlert = within(await screen.findByRole("alert"));
    expect(heldAlert.getByText(`Data rows: ${heldNumbers.join(", ")}`)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Correct Warehouse value West Annex"), {
      target: { value: "West Depot" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply corrections and recheck" }));
    const remaining = within(await screen.findByTestId("import-preview"));
    const numberColumn = remaining
      .getAllByRole("columnheader")
      .indexOf(remaining.getByRole("columnheader", { name: "Data row" }));
    const rowNumbers = remaining
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[numberColumn]?.textContent);
    expect(rowNumbers).toEqual(heldNumbers.map(String));
    expect(onPreview.mock.lastCall?.[0]).toEqual({
      mapping: shipmentMapping,
      asOf: "2026-12-17",
      mode: "draft",
      rows: heldNumbers.map((number) => ({ Title: `Shipment ${number}`, Warehouse: "West Depot" })),
    });
    fireEvent.click(remaining.getByRole("button", { name: "Save drafts" }));
    const retryRemaining = await remaining.findByRole("button", { name: "Retry same save" });
    expect(screen.getByRole("alert").textContent).toContain("Row 14: Delivery reply lost");
    fireEvent.click(retryRemaining);
    expect((await screen.findByRole("status")).textContent).toContain("8 rows saved");
    expect(onSave).toHaveBeenCalledTimes(4);
    expect(onSave.mock.lastCall).toEqual(onSave.mock.calls[2]);
    expect(onSave.mock.lastCall?.[0].input).toBe(frozen[1]);
  });

  it("withholds the ready-rows action when a file-wide error accompanies a row issue", async () => {
    const onSave = vi.fn();
    const error = "Warehouse lookup is unavailable for this file.";
    render(
      <DataImporter
        asOf="2026-12-17"
        mode="draft"
        model={shipmentModel}
        models={[shipmentModel, warehouseModel]}
        initialMapping={shipmentMapping}
        initialSource={{
          fileName: "shipments.csv",
          headers: ["Title", "Warehouse"],
          rows: [
            { Title: "Shipment 1", Warehouse: "North Depot" },
            { Title: "Shipment 2", Warehouse: "West Annex" },
          ],
        }}
        onPreview={async () => ({
          ok: false,
          error,
          issues: [
            relationIssue(2, "unresolved_relation", "West Annex", "warehouse", "Warehouse"),
            { code: "invalid_relation_lookup", message: error },
          ],
        })}
        onSave={onSave}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    expect((await screen.findByRole("alert")).textContent).toContain(error);
    expect(screen.queryByRole("button", { name: /leave out|save drafts/iu })).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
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
    const onPreviewSummary = vi.fn();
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
        onPreviewSummary={onPreviewSummary}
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
      expect(onPreviewSummary).toHaveBeenLastCalledWith(null);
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

  it.each([500, 501])(
    "keeps preview available for %i records and warns only above 500",
    async (count) => {
      const rows = Array.from({ length: count }, (_, i) => ({ Title: String(i) }));
      const onPreview = vi.fn().mockResolvedValue({ ok: false, error: "Preview attempted" });
      render(
        <DataImporter
          asOf="2026-12-17"
          initialSource={{ fileName: "notes.csv", headers: ["Title"], rows }}
          mode="draft"
          model={noteModel}
          models={[noteModel]}
          onPreview={onPreview}
          onSave={vi.fn()}
        />,
      );
      expect(Boolean(screen.queryByText(/may take longer or time out/))).toBe(count > 500);
      fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
      await screen.findByText("Preview attempted");
      expect(onPreview).toHaveBeenCalledOnce();
      expect(onPreview.mock.calls[0]![0].rows).toHaveLength(count);
    },
  );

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

  it("opts into blank-date fallback and rechecks a manual date without changing its business field", async () => {
    const employeeModel: DataModel = {
      id: "employee",
      name: "Employee",
      fields: [
        {
          id: "name",
          name: "name",
          label: "Name",
          type: "text",
          required: true,
          readOnly: false,
        },
        {
          id: "hired_on",
          name: "hired_on",
          label: "Hire Date",
          type: "date",
          required: false,
          readOnly: false,
        },
      ],
      relations: [],
    };
    const frozenInput = { model: "employee", requestId: "req-date", rows: [] };
    const editedInput = { ...frozenInput, requestId: "req-edited-date" };
    const onPreview = vi
      .fn<DataImporterProps["onPreview"]>()
      .mockResolvedValueOnce({
        ok: true,
        schemaRevisionId: "12",
        rows: [
          { effectiveStart: "2024-03-15", values: { name: "Ada", hired_on: "2024-03-15" } },
          { values: { name: "Ben" } },
        ],
        frozenInput,
      })
      .mockResolvedValueOnce({
        ok: true,
        schemaRevisionId: "12",
        rows: [
          { effectiveStart: "2024-01-01", values: { name: "Ada", hired_on: "2024-03-15" } },
          { values: { name: "Ben" } },
        ],
        frozenInput: editedInput,
      });
    const onSave = vi.fn<DataImporterProps["onSave"]>().mockResolvedValue({ ok: true, count: 2 });
    const onPreviewSummary = vi.fn();

    render(
      <DataImporter
        asOf="2026-12-25"
        initialMapping={{
          model: "employee",
          effectiveStartColumn: "original_date",
          dateSourceColumn: "Reason",
          useImportDateForBlanks: JSON.parse('"false"'),
          columns: { Name: "name", hire_date: "hired_on" },
        }}
        initialSource={{
          fileName: "employees.csv",
          headers: ["Name", "hire_date", "original_date", "Reason"],
          rows: [
            {
              Name: "Ada",
              hire_date: "2024-03-15",
              original_date: "2024-01-02",
              Reason: "Original date",
            },
            { Name: "Ben", hire_date: "" },
          ],
        }}
        mode="draft"
        model={employeeModel}
        models={[employeeModel]}
        onPreview={onPreview}
        onPreviewSummary={onPreviewSummary}
        onSave={onSave}
      />,
    );

    expect(
      screen.getByRole<HTMLInputElement>("checkbox", { name: /for blank effective dates/u })
        .checked,
    ).toBe(false);
    // Choose `hire_date` as Effective date column while keeping it mapped to `hired_on`.
    fireEvent.change(screen.getByLabelText("Effective date column"), {
      target: { value: "hire_date" },
    });
    expect((screen.getByLabelText("Map column hire_date") as HTMLSelectElement).value).toBe(
      "hired_on",
    );
    expect((screen.getByLabelText("Effective date column") as HTMLSelectElement).value).toBe(
      "hire_date",
    );
    const fallback = screen.getByRole<HTMLInputElement>("checkbox", {
      name: /for blank effective dates/u,
    });
    expect(fallback.checked).toBe(false);
    fireEvent.click(fallback);

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => expect(onPreview).toHaveBeenCalledOnce());
    expect(onPreview.mock.calls[0]?.[0].mapping).toEqual({
      model: "employee",
      columns: { Name: "name", hire_date: "hired_on", original_date: "", Reason: "" },
      effectiveStartColumn: "hire_date",
      useImportDateForBlanks: true,
    });

    expect(onPreview.mock.calls[0]![0].mapping.dateSourceColumn).toBeUndefined();
    const preview = screen.getByTestId("import-preview");
    expect(preview.textContent).toContain("Effective date");
    expect(preview.textContent).toContain("2024-03-15");
    expect(preview.textContent).toContain("2026-12-25");
    expect(within(preview).getByText("Import date (blank fallback)")).toBeTruthy();
    await waitFor(() =>
      expect(onPreviewSummary).toHaveBeenLastCalledWith(
        "2 new, 0 updated, 0 unchanged, 0 left out",
      ),
    );

    fireEvent.click(
      within(preview).getByRole("button", { name: "Edit effective date for data row 1" }),
    );
    const save = within(preview).getByRole<HTMLButtonElement>("button", { name: "Save drafts" });
    expect(save.disabled).toBe(true);
    expect(onPreviewSummary).toHaveBeenLastCalledWith(null);
    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(within(preview).getByLabelText("Effective date for data row 1"), {
      target: { value: "2024-01-01" },
    });
    fireEvent.click(within(preview).getByRole("button", { name: "Recheck date" }));
    expect(screen.queryByRole("button", { name: "Save drafts" })).toBeNull();
    expect(await screen.findByText("Manual override")).toBeTruthy();
    const editedRequest = onPreview.mock.calls[1]![0];
    const overrideColumn = editedRequest.mapping.effectiveStartColumn!;
    expect(overrideColumn).not.toBe("hire_date");
    expect(editedRequest.mapping.columns).toEqual({
      Name: "name",
      hire_date: "hired_on",
      original_date: "",
      Reason: "",
    });
    expect(editedRequest.rows).toEqual([
      {
        Name: "Ada",
        hire_date: "2024-03-15",
        original_date: "2024-01-02",
        Reason: "Original date",
        [overrideColumn]: "2024-01-01",
      },
      { Name: "Ben", hire_date: "", [overrideColumn]: "" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Save drafts" }));
    await screen.findByRole("status");
    expect(onSave.mock.calls[0]?.[0].input).toBe(editedInput);
  });

  it("uses row dates for relation labels when new timeless records display a fixed first date", async () => {
    const deptUuid = "11111111-1111-4111-8111-111111111111";
    const departmentModel: DataModel = {
      id: "department",
      name: "Department",
      display_field_id: "name",
      fields: [
        { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
      ],
      relations: [],
    };
    const employeeModel: DataModel = {
      id: "employee",
      name: "Employee",
      temporal: "timeless",
      fields: [
        { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
        {
          id: "department",
          name: "department",
          label: "Department",
          type: "relation",
          target_model: "department",
          required: false,
          readOnly: false,
        },
      ],
      relations: [
        { id: "department", name: "department", model: "department", through: "department" },
      ],
    };
    const onPreview = vi.fn().mockResolvedValue({
      ok: true,
      schemaRevisionId: "14",
      rows: [
        { effectiveStart: "2024-03-15", values: { name: "Ada", department: deptUuid } },
        { effectiveStart: "2025-07-01", values: { name: "Ben", department: deptUuid } },
      ],
      frozenInput: { model: "employee", requestId: "req-dept-labels", rows: [] },
      resolvedLabels: { department: { [deptUuid]: "Revenue Ops" } },
      resolvedLabelsByDate: {
        "2024-03-15": { department: { [deptUuid]: "Old Sales" } },
        "2025-07-01": { department: { [deptUuid]: "Revenue Ops" } },
      },
    });

    render(
      <DataImporter
        asOf="2026-12-25"
        initialMapping={{
          model: "employee",
          columns: { Name: "name", Department: "department" },
          relationLookup: { department: "name" },
          effectiveStartColumn: "effective_date",
        }}
        initialSource={{
          fileName: "employees.csv",
          headers: ["Name", "Department", "effective_date"],
          rows: [
            { Name: "Ada", Department: "Old Sales", effective_date: "2024-03-15" },
            { Name: "Ben", Department: "Revenue Ops", effective_date: "2025-07-01" },
          ],
        }}
        mode="draft"
        model={employeeModel}
        models={[employeeModel, departmentModel]}
        onPreview={onPreview}
        onSave={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => expect(onPreview).toHaveBeenCalledOnce());

    const rows = screen.getByTestId("import-preview").querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Old Sales");
    expect(rows[0]?.textContent).not.toContain("Revenue Ops");
    expect(rows[1]?.textContent).toContain("Revenue Ops");
    expect(rows[1]?.textContent).not.toContain("Old Sales");
    for (const row of rows) {
      expect(row.textContent).toContain("1900-01-01");
      expect(row.textContent).toContain("Fixed first date");
    }
  });

  it("keeps unresolved_relation issues distinct when the same raw value fails on different effective dates", async () => {
    const departmentModel: DataModel = {
      id: "department",
      name: "Department",
      display_field_id: "name",
      fields: [
        { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
      ],
      relations: [],
    };
    const employeeModel: DataModel = {
      id: "employee",
      name: "Employee",
      fields: [
        { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
        {
          id: "department",
          name: "department",
          label: "Department",
          type: "relation",
          target_model: "department",
          required: false,
          readOnly: false,
        },
      ],
      relations: [
        { id: "department", name: "department", model: "department", through: "department" },
      ],
    };
    const onPreview = vi.fn().mockResolvedValue({
      ok: false,
      error: 'Row 1: Could not find "Sales" in department.name as of 2024-03-15.',
      issues: [
        {
          code: "unresolved_relation",
          row: 1,
          column: "Department",
          fieldId: "department",
          rawValue: "Sales",
          effectiveDate: "2024-03-15",
          message: 'Row 1: Could not find "Sales" in department.name as of 2024-03-15.',
        },
        {
          code: "unresolved_relation",
          row: 2,
          column: "Department",
          fieldId: "department",
          rawValue: "Sales",
          effectiveDate: "2025-07-01",
          message: 'Row 2: Could not find "Sales" in department.name as of 2025-07-01.',
        },
      ],
    });

    render(
      <DataImporter
        asOf="2026-12-25"
        initialMapping={{
          model: "employee",
          columns: { Name: "name", Department: "department" },
          relationLookup: { department: "name" },
          effectiveStartColumn: "effective_date",
        }}
        initialSource={{
          fileName: "employees.csv",
          headers: ["Name", "Department", "effective_date"],
          rows: [
            { Name: "Ada", Department: "Sales", effective_date: "2024-03-15" },
            { Name: "Ben", Department: "Sales", effective_date: "2025-07-01" },
          ],
        }}
        mode="draft"
        model={employeeModel}
        models={[employeeModel, departmentModel]}
        onPreview={onPreview}
        onSave={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());

    const alertText = screen.getByRole("alert").textContent ?? "";
    expect(alertText).toContain(
      'Row 1: Could not find "Sales" in department.name as of 2024-03-15.',
    );
    expect(alertText).toContain(
      'Row 2: Could not find "Sales" in department.name as of 2025-07-01.',
    );
  });

  it("does not borrow a later date's label for a literal UUID row when resolvedLabelsByDate is present", async () => {
    const deptUuid = "11111111-1111-4111-8111-111111111111";
    const departmentModel: DataModel = {
      id: "department",
      name: "Department",
      display_field_id: "name",
      fields: [
        { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
      ],
      relations: [],
    };
    const employeeModel: DataModel = {
      id: "employee",
      name: "Employee",
      fields: [
        { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
        {
          id: "department",
          name: "department",
          label: "Department",
          type: "relation",
          target_model: "department",
          required: false,
          readOnly: false,
        },
      ],
      relations: [
        { id: "department", name: "department", model: "department", through: "department" },
      ],
    };
    const onPreview = vi.fn().mockResolvedValue({
      ok: true,
      schemaRevisionId: "14",
      rows: [
        {
          recordId: "existing",
          effectiveStart: "2024-03-15",
          values: { name: "Ada", department: deptUuid },
          changedFields: ["department"],
          previousValues: {},
        },
        { effectiveStart: "2025-07-01", values: { name: "Ben", department: deptUuid } },
      ],
      frozenInput: { model: "employee", requestId: "req-mixed-labels", rows: [] },
      resolvedLabels: { department: { [deptUuid]: "Revenue Ops" } },
      resolvedLabelsByDate: {
        "2025-07-01": { department: { [deptUuid]: "Revenue Ops" } },
      },
    });

    render(
      <DataImporter
        asOf="2026-12-25"
        initialMapping={{
          model: "employee",
          columns: { Name: "name", Department: "department" },
          relationLookup: { department: "name" },
          effectiveStartColumn: "effective_date",
        }}
        initialSource={{
          fileName: "employees.csv",
          headers: ["Name", "Department", "effective_date"],
          rows: [
            { Name: "Ada", Department: deptUuid, effective_date: "2024-03-15" },
            { Name: "Ben", Department: "Revenue Ops", effective_date: "2025-07-01" },
          ],
        }}
        mode="draft"
        model={employeeModel}
        models={[employeeModel, departmentModel]}
        onPreview={onPreview}
        onSave={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => expect(onPreview).toHaveBeenCalledOnce());

    const rows = screen.getByTestId("import-preview").querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).not.toContain("Before:");
    expect(rows[0]?.textContent).toContain(deptUuid);
    expect(rows[0]?.textContent).not.toContain("Revenue Ops");
    expect(rows[1]?.textContent).toContain("Revenue Ops");
  });

  it("lets a person identify a backfill and confirm a changelog without reordering the file", async () => {
    const id = "22222222-2222-4222-8222-222222222222";
    const onPreview = vi.fn(async () => ({
      ok: true as const,
      schemaRevisionId: "12",
      frozenInput: {},
      writeRowNumbers: [2, 1],
      rows: [
        {
          recordId: id,
          beforeFirst: true,
          values: { title: "Later" },
          effectiveStart: "2023-01-01",
          effectiveEnd: "2024-12-31",
        },
        {
          recordId: id,
          beforeFirst: true,
          values: { title: "Earlier" },
          effectiveStart: "2022-01-01",
          effectiveEnd: "2022-12-31",
        },
      ],
    }));
    render(
      <DataImporter
        asOf="2026-01-01"
        model={noteModel}
        models={[noteModel]}
        mode="draft"
        initialSource={{
          fileName: "notes.csv",
          headers: ["Key", "Date", "Title"],
          rows: [
            { Key: id, Date: "2023-01-01", Title: "Later" },
            { Key: id, Date: "2022-01-01", Title: "Earlier" },
          ],
        }}
        initialMapping={{
          model: "note",
          columns: { Title: "title" },
          effectiveStartColumn: "Date",
        }}
        onPreview={onPreview}
        onSave={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Match existing by"), { target: { value: "id:Key" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Import as a changelog/ }));
    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    const table = await screen.findByTestId("import-preview");
    expect(onPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        mapping: expect.objectContaining({ history: true, recordIdColumn: "Key" }),
      }),
    );
    const rows = table.querySelectorAll("tbody tr");
    expect(rows[0]?.textContent).toContain("Backfill");
    expect(rows[0]?.textContent).toContain("Through 2024-12-31");
    expect(rows[1]?.textContent).toContain("Through 2022-12-31");
  });

  it.each(["removed", "deal_code"])(
    "keeps a stale changelog repairable until the match column is unmapped (%s)",
    (matchBy) => {
      render(
        <DataImporter
          asOf="2026-01-01"
          mode="draft"
          model={dealModel}
          models={[dealModel]}
          initialSource={{
            fileName: "history.csv",
            headers: ["Code", "Title", "Date"],
            rows: [{ Code: "D", Title: "Deal", Date: "2024-01-01" }],
          }}
          initialMapping={{
            model: "deal",
            columns: { Code: "", Title: "title" },
            matchBy,
            effectiveStartColumn: "Date",
            history: true,
          }}
          onPreview={vi.fn()}
          onSave={vi.fn()}
        />,
      );
      const history = () =>
        screen.queryByRole("checkbox", {
          name: /Import as a changelog/,
        }) as HTMLInputElement | null;
      expect(history()?.checked).toBe(true);
      fireEvent.change(screen.getByLabelText("Map column Title"), { target: { value: "" } });
      expect(history()?.checked).toBe(true);
      if (matchBy === "deal_code")
        expect((screen.getByLabelText("Match existing by") as HTMLSelectElement).value).toBe(
          matchBy,
        );
      fireEvent.change(screen.getByLabelText("Map column Code"), {
        target: { value: "deal_code" },
      });
      expect(history()?.checked).toBe(true);
      fireEvent.change(screen.getByLabelText("Match existing by"), {
        target: { value: "deal_code" },
      });
      expect(history()?.checked).toBe(true);
      fireEvent.change(screen.getByLabelText("Map column Code"), { target: { value: "" } });
      expect(history()).toBeNull();
      fireEvent.change(screen.getByLabelText("Map column Code"), {
        target: { value: "deal_code" },
      });
      fireEvent.change(screen.getByLabelText("Match existing by"), {
        target: { value: "deal_code" },
      });
      expect(history()?.checked).toBe(false);
    },
  );

  it("filters unchanged rows and shows authorized differences using the original row numbers", async () => {
    const newWarehouse = "22222222-2222-4222-8222-222222222222";
    const frozenInput = { requestId: "only-one-write" };
    const onSave = vi.fn<DataImporterProps["onSave"]>().mockResolvedValue({
      ok: false,
      error: "Row 1: Permission changed",
    });
    const onPreviewSummary = vi.fn();
    render(
      <DataImporter
        asOf="2026-12-25"
        initialSource={{
          fileName: "shipments.csv",
          headers: ["Title", "Warehouse", "When", "Change label", "Date caption"],
          rows: [
            { Title: "Same", Warehouse: "East", When: "2026-12-01" },
            {
              Title: "Corrected",
              Warehouse: "East",
              When: "2026-12-02",
              "Change label": "Dispatch correction",
              "Date caption": "Dispatch date",
            },
          ],
        }}
        initialMapping={{
          ...shipmentMapping,
          effectiveStartColumn: "When",
          changeLabelColumn: "Change label",
          dateSourceColumn: "Date caption",
        }}
        mode="draft"
        model={shipmentModel}
        models={[shipmentModel, warehouseModel]}
        onPreview={async () => ({
          ok: true,
          schemaRevisionId: "21",
          frozenInput,
          writeRowNumbers: [2],
          rows: [
            { recordId: "same", values: { title: "Same" }, changedFields: [] },
            {
              recordId: "changed",
              effectiveStart: "2026-12-02",
              values: { title: "Corrected", warehouse: newWarehouse },
              changedFields: ["warehouse", "title"],
              // A custom preview host may supply a prior relation ID. Never show it.
              previousValues: {
                title: "Earlier title",
                warehouse: "11111111-1111-4111-8111-111111111111",
              },
            },
          ],
          resolvedLabelsByDate: { "2026-12-02": { warehouse: { [newWarehouse]: "East" } } },
        })}
        onPreviewSummary={onPreviewSummary}
        onSave={onSave}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    const preview = within(await screen.findByTestId("import-preview"));
    expect(
      preview
        .getAllByRole("columnheader")
        .slice(0, 2)
        .map((header) => header.textContent),
    ).toEqual(["Change", "Effective date"]);
    await waitFor(() =>
      expect(onPreviewSummary).toHaveBeenLastCalledWith(
        "0 new, 1 updated, 1 unchanged, 0 left out",
      ),
    );
    expect(preview.getByText("Update")).toBeTruthy();
    expect(preview.getByText("Dispatch correction")).toBeTruthy();
    expect(preview.getByRole("option", { name: "Dispatch correction (1)" })).toBeTruthy();
    expect(preview.getByText("Dispatch date")).toBeTruthy();
    expect(preview.getByText("Before: Earlier title")).toBeTruthy();
    expect(preview.queryByText(/11111111-1111-4111-8111-111111111111/u)).toBeNull();
    expect(preview.getByText("East")).toBeTruthy();
    const filter = preview.getByLabelText("Filter by change");
    fireEvent.change(filter, { target: { value: "label:Dispatch correction" } });
    expect(preview.getByText("Corrected")).toBeTruthy();
    expect(preview.queryByText("Same")).toBeNull();
    fireEvent.change(filter, { target: { value: "unchanged" } });
    expect(preview.getByText("Same")).toBeTruthy();
    expect(preview.queryByText("Corrected")).toBeNull();
    fireEvent.click(preview.getByRole("button", { name: "Save drafts" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Row 2: Permission changed");
    expect(onSave.mock.calls[0]?.[0].input).toBe(frozenInput);
  });

  it("disables Save for an entirely unchanged preview", async () => {
    const onSave = vi.fn();
    render(
      <DataImporter
        asOf="2026-12-25"
        initialSource={{ fileName: "notes.csv", headers: ["Title"], rows: [{ Title: "Old" }] }}
        mode="draft"
        model={noteModel}
        models={[noteModel]}
        onPreview={async () => ({
          ok: true,
          schemaRevisionId: "21",
          frozenInput: { requestId: "no-writes" },
          writeRowNumbers: [],
          rows: [{ recordId: "same", values: { title: "Old" }, changedFields: [] }],
        })}
        onSave={onSave}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    const save = await screen.findByRole<HTMLButtonElement>("button", { name: "Save drafts" });
    expect(save.disabled).toBe(true);
    expect(screen.getByText("No changes to submit.")).toBeTruthy();
    fireEvent.click(save);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps date overrides tied to file rows across partial preview and corrections", async () => {
    const rows = [
      { Title: "Ready", When: "2026-12-01", __arrusted_effective_date: "Unrelated source" },
      { Title: "Held", When: "", __arrusted_effective_date: "Other source" },
    ];
    const onPreview = vi.fn<DataImporterProps["onPreview"]>(async ({ rows, mapping }) => {
      const column = mapping.effectiveStartColumn!;
      const issues = rows.flatMap((row, index): ImportMappingIssue[] =>
        row[column]
          ? []
          : [
              {
                code: "invalid_effective_start",
                column,
                fieldId: "$effectiveStart",
                row: index + 1,
                message: `Row ${index + 1}: fill in "${column}".`,
              },
            ],
      );
      const error = issues[0]?.message;
      if (error) return { ok: false, error, issues };
      return {
        ok: true,
        schemaRevisionId: "21",
        frozenInput: { requestId: "partial-dates", rows },
        rows: rows.map((row) => ({ effectiveStart: row[column], values: { title: row.Title } })),
      };
    });
    const onSave = vi.fn<DataImporterProps["onSave"]>().mockResolvedValue({ ok: true, count: 1 });
    render(
      <DataImporter
        asOf="2026-12-25"
        initialMapping={{
          model: "note",
          columns: { Title: "title" },
          effectiveStartColumn: "When",
        }}
        initialSource={{ fileName: "notes.csv", headers: Object.keys(rows[0]!), rows }}
        mode="draft"
        model={noteModel}
        models={[noteModel]}
        onPreview={onPreview}
        onSave={onSave}
      />,
    );
    const leaveOut = { name: "Leave out 1 and preview 1 row" };
    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    fireEvent.click(await screen.findByRole("button", leaveOut));
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit effective date for data row 1" }),
    );
    fireEvent.change(screen.getByLabelText("Effective date for data row 1"), {
      target: { value: "2026-11-20" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Recheck date" }));
    // A new effective date can change which identity a relation matches.
    // Run duplicate checks against the full source before offering a subset again.
    fireEvent.click(await screen.findByRole("button", leaveOut));
    expect(onPreview.mock.calls[2]![0].rows).toHaveLength(2);
    expect(await screen.findByText("Manual override")).toBeTruthy();
    const partialRequest = onPreview.mock.lastCall![0];
    const overrideColumn = partialRequest.mapping.effectiveStartColumn!;
    expect(overrideColumn).not.toBe("__arrusted_effective_date");
    expect(partialRequest.rows).toEqual([{ ...rows[0], [overrideColumn]: "2026-11-20" }]);
    fireEvent.click(screen.getByRole("button", { name: "Save drafts" }));
    expect((await screen.findByRole("status")).textContent).toContain("1 row not submitted");
    fireEvent.change(screen.getByLabelText("Effective date for data row 2"), {
      target: { value: "2026-11-25" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply corrections and recheck" }));
    expect(await screen.findByText("Manual override")).toBeTruthy();
    expect(onPreview.mock.lastCall![0].rows).toEqual([
      { ...rows[1], [overrideColumn]: "2026-11-25" },
    ]);
    expect(screen.queryByText("Ready")).toBeNull();
  });

  it("preserves a missing initialMapping.effectiveStartColumn and warns until the user replaces or clears it", async () => {
    const onPreview = vi.fn().mockResolvedValue({
      ok: false,
      error: 'Effective date column "renamed_date" is missing from the source data.',
    });

    render(
      <DataImporter
        asOf="2026-12-25"
        initialMapping={{
          model: "deal",
          columns: { Name: "title" },
          effectiveStartColumn: "renamed_date",
        }}
        initialSource={{
          fileName: "deals.csv",
          headers: ["Name"],
          rows: [{ Name: "Renewal" }],
        }}
        mode="mainline"
        model={dealModel}
        models={[dealModel]}
        onPreview={onPreview}
        onSave={vi.fn()}
      />,
    );

    expect(screen.getByRole("alert").textContent).toContain(
      'Saved effective date column "renamed_date" is not present in this file.',
    );
    const select = screen.getByLabelText("Effective date column") as HTMLSelectElement;
    expect(select.value).toBe("renamed_date");
    expect(screen.getByRole("option", { name: "renamed_date (missing)" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => expect(onPreview).toHaveBeenCalledOnce());
    expect(onPreview.mock.calls[0]?.[0].mapping.effectiveStartColumn).toBe("renamed_date");

    await waitFor(() => expect(select.disabled).toBe(false));
    fireEvent.change(select, { target: { value: "" } });
    expect(select.value).toBe("");
  });

  it("scopes interactive relation corrections by effective date when the same value fails differently across dates", async () => {
    const dept2024Uuid = "11111111-1111-4111-8111-111111111111";
    const dept2025Uuid = "22222222-2222-4222-8222-222222222222";
    const departmentModel: DataModel = {
      id: "department",
      name: "Department",
      display_field_id: "name",
      fields: [
        { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
      ],
      relations: [],
    };
    const employeeModel: DataModel = {
      id: "employee",
      name: "Employee",
      fields: [
        { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
        {
          id: "department",
          name: "department",
          label: "Department",
          type: "relation",
          target_model: "department",
          required: false,
          readOnly: false,
        },
      ],
      relations: [
        { id: "department", name: "department", model: "department", through: "department" },
      ],
    };
    const onPreview = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: 'Row 1: Department: no visible record with Name = "Sales" as of 2024-03-15.',
        issues: [
          {
            code: "unresolved_relation",
            row: 1,
            column: "Department",
            fieldId: "department",
            rawValue: "Sales",
            effectiveDate: "2024-03-15",
            message: 'Row 1: Department: no visible record with Name = "Sales" as of 2024-03-15.',
          },
          {
            code: "ambiguous_relation",
            row: 2,
            column: "Department",
            fieldId: "department",
            rawValue: "Sales",
            effectiveDate: "2025-07-01",
            message:
              'Row 2: Department: multiple visible records have Name = "Sales" as of 2025-07-01.',
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        schemaRevisionId: "14",
        rows: [
          { effectiveStart: "2024-03-15", values: { name: "Ada", department: dept2024Uuid } },
          { effectiveStart: "2025-07-01", values: { name: "Ben", department: dept2025Uuid } },
        ],
        frozenInput: { model: "employee", requestId: "req-date-corrections", rows: [] },
      });

    render(
      <DataImporter
        asOf="2026-12-25"
        initialMapping={{
          model: "employee",
          columns: { Name: "name", Department: "department" },
          relationLookup: { department: "name" },
          effectiveStartColumn: "effective_date",
        }}
        initialSource={{
          fileName: "employees.csv",
          headers: ["Name", "Department", "effective_date"],
          rows: [
            { Name: "Ada", Department: "Sales", effective_date: "2024-03-15" },
            { Name: "Ben", Department: "Sales", effective_date: "2025-07-01" },
          ],
        }}
        mode="draft"
        model={employeeModel}
        models={[employeeModel, departmentModel]}
        onPreview={onPreview}
        onSave={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    await waitFor(() => expect(screen.getByTestId("import-corrections")).toBeTruthy());

    const correctionsBox = screen.getByTestId("import-corrections");
    expect(correctionsBox.textContent).toContain("as of 2024-03-15 (no match, 1 row)");
    expect(correctionsBox.textContent).toContain("as of 2025-07-01 (several matches, 1 row)");

    fireEvent.change(screen.getByLabelText("Correct Department value Sales as of 2024-03-15"), {
      target: { value: dept2024Uuid },
    });
    fireEvent.change(screen.getByLabelText("Correct Department value Sales as of 2025-07-01"), {
      target: { value: dept2025Uuid },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply corrections and recheck" }));

    await waitFor(() => expect(onPreview).toHaveBeenCalledTimes(2));
    expect(onPreview.mock.calls[1]?.[0].rows).toEqual([
      { Name: "Ada", Department: dept2024Uuid, effective_date: "2024-03-15" },
      { Name: "Ben", Department: dept2025Uuid, effective_date: "2025-07-01" },
    ]);
  });
});
