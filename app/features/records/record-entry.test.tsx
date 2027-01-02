import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { RecordEntry } from "./record-entry";
import { definition } from "../../../packages/work-session-tools/__tests__/fixture";
const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  previewMapped: vi.fn(),
  save: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("./actions", () => ({
  previewRecords: mocks.preview,
  previewMappedCsvRecords: mocks.previewMapped,
  saveRecords: mocks.save,
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function open() {
  render(<RecordEntry canApplyDirectly models={definition.models} initialDate="2026-11-19" />);
  fireEvent.click(screen.getByText("Add records or import CSV"));
  mocks.preview.mockImplementation(async (input) => ({ input, schemaRevisionId: "12" }));
}

async function backToEditing() {
  const button = await waitFor(() => {
    const control = screen.getByRole<HTMLButtonElement>("button", { name: "Back to editing" });
    expect(control.disabled).toBe(false);
    return control;
  });
  fireEvent.click(button);
}

test("human previews create values and retries the exact save payload after an uncertain result", async () => {
  open();
  fireEvent.change(screen.getByLabelText("Owner (required for new records)"), {
    target: { value: "Jane" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
  await screen.findByRole("heading", { name: /Review 1 row/ });
  expect(mocks.save).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Effective date").closest("fieldset")?.disabled).toBe(true);
  mocks.save.mockRejectedValueOnce(new Error("Connection lost"));
  mocks.save.mockResolvedValueOnce({ count: 1, changeSetId: 42 });
  fireEvent.click(await screen.findByRole("button", { name: "Apply records" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("may already have been saved");
  expect(alert.textContent).toContain(
    "Check the destination table at the previewed effective date",
  );
  expect(
    (screen.getByRole("button", { name: "Back to editing" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(screen.getByLabelText("Effective date").closest("fieldset")?.disabled).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "Retry same save" }));
  await screen.findByText("1 row saved. Change 42.");
  expect(mocks.save.mock.calls[0]).toEqual(mocks.save.mock.calls[1]);
  expect(mocks.preview).toHaveBeenCalledOnce();
  expect(mocks.refresh).toHaveBeenCalledOnce();
  await waitFor(() => {
    expect(screen.getByLabelText("Effective date").closest("fieldset")?.disabled).toBe(false);
  });
});
test("CSV column mapping previews mapped fields and optional is_unique matchBy without external key", async () => {
  const modelsWithUnique = [
    {
      ...definition.models[0],
      fields: [
        ...definition.models[0].fields,
        {
          id: "code",
          name: "code",
          label: "Code",
          type: "text" as const,
          required: false,
          readOnly: false,
          is_unique: true,
        },
      ],
    },
  ];
  render(<RecordEntry canApplyDirectly models={modelsWithUnique} initialDate="2026-11-19" />);
  fireEvent.click(screen.getByText("Add records or import CSV"));
  mocks.previewMapped.mockImplementation(async (input) => {
    const rows = [{ values: { owner: "Jane", code: "person-1" } }];
    return {
      ok: true,
      schemaRevisionId: "12",
      rows,
      frozenInput: {
        model: input.mapping.model,
        asOf: input.asOf,
        requestId: "01234567-0123-4012-8012-012345678901",
        matchBy: input.mapping.matchBy,
        rows,
      },
    };
  });
  expect(screen.queryByLabelText(/External key/i)).toBeNull();
  fireEvent.change(screen.getByLabelText("Entry method"), { target: { value: "csv" } });
  const file = new File(["person,code\nJane,person-1"], "people.csv", { type: "text/csv" });
  Object.defineProperty(file, "text", { value: async () => "person,code\nJane,person-1" });
  fireEvent.change(screen.getByLabelText("CSV file"), { target: { files: [file] } });
  fireEvent.change(await screen.findByLabelText("Map column person"), {
    target: { value: "owner" },
  });
  fireEvent.change(screen.getByLabelText("Match existing by"), {
    target: { value: "code" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
  await screen.findByText(/3\. Review 1 row/);
  expect(screen.getByLabelText("Effective date").closest("fieldset")?.disabled).toBe(true);
  expect(
    (screen.getByRole("button", { name: "Apply records" }) as HTMLButtonElement).disabled,
  ).toBe(false);
  expect(mocks.previewMapped.mock.calls[0]?.[0]).toMatchObject({
    asOf: "2026-11-19",
    mode: "mainline",
    mapping: {
      model: "item",
      columns: { person: "owner", code: "code" },
      matchBy: "code",
    },
    rows: [{ person: "Jane", code: "person-1" }],
  });
  expect(mocks.save).not.toHaveBeenCalled();
});
test("pasted proposal preview shows the effective date of each row when a row overrides it", async () => {
  open();
  fireEvent.change(screen.getByLabelText("Entry method"), { target: { value: "proposal" } });
  fireEvent.change(screen.getByLabelText("Proposal JSON from Claude"), {
    target: {
      value: JSON.stringify({
        model: "item",
        asOf: "2026-10-01",
        requestId: "01234567-0123-4012-8012-012345678901",
        rows: [
          { values: { owner: "Jane" }, effectiveStart: "2026-10-03" },
          { values: { owner: "Alex" } },
        ],
      }),
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));

  const preview = within(await screen.findByRole("region", { name: "Import preview" }));
  expect(preview.getByRole("heading").textContent).toBe("Review 2 rows");
  expect(preview.getByRole("columnheader", { name: "Effective date" })).toBeTruthy();
  const jane = within(preview.getByRole("row", { name: /Jane/ }));
  const alex = within(preview.getByRole("row", { name: /Alex/ }));
  expect(jane.getByRole("cell", { name: "2026-10-03" })).toBeTruthy();
  expect(alex.getByRole("cell", { name: "2026-10-01" })).toBeTruthy();
});

test("a rejected retry keeps the Claude proposal locked until the same draft save succeeds", async () => {
  open();
  fireEvent.change(screen.getByLabelText("Entry method"), { target: { value: "proposal" } });
  const proposal = {
    model: "item",
    asOf: "2026-10-01",
    requestId: "01234567-0123-4012-8012-012345678901",
    rows: [{ values: { owner: "Claude proposal" } }],
  };
  fireEvent.change(screen.getByLabelText("Proposal JSON from Claude"), {
    target: { value: JSON.stringify(proposal) },
  });
  fireEvent.change(screen.getByLabelText("Save as"), { target: { value: "draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
  await screen.findByRole("heading", { name: /2026-10-01/ });
  mocks.save
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce({ error: "The schema changed" })
    .mockResolvedValueOnce({ count: 1, changeSetId: 43 });
  fireEvent.click(await screen.findByRole("button", { name: "Save drafts" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Check Canvas for the drafts");
  fireEvent.click(await screen.findByRole("button", { name: "Retry same save" }));
  await waitFor(() => {
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("The schema changed");
    expect(alert.textContent).toContain("may already have been saved");
  });
  expect(
    (screen.getByRole("button", { name: "Back to editing" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(screen.getByLabelText("Save as").closest("fieldset")?.disabled).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "Retry same save" }));
  await screen.findByText("1 row saved as drafts for review. Change 43.");
  expect(mocks.save.mock.calls).toEqual(Array(3).fill([proposal, "draft", "12"]));
  expect(mocks.preview).toHaveBeenCalledOnce();
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

test("a stale retry settles a lost reply and allows a new preview", async () => {
  open();
  fireEvent.change(screen.getByLabelText("Owner (required for new records)"), {
    target: { value: "Jane" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
  mocks.save
    .mockRejectedValueOnce(new Error("Lost reply"))
    .mockResolvedValueOnce({ stale: true, error: "Preview again" });
  fireEvent.click(await screen.findByRole("button", { name: "Apply records" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry same save" }));
  await screen.findByText("Preview again");
  expect(mocks.save.mock.calls[0]).toEqual(mocks.save.mock.calls[1]);
  await backToEditing();
  expect(screen.getByRole("button", { name: "Preview changes" })).toBeTruthy();
});

test("a definitive rejection on the first save allows correcting the record", async () => {
  open();
  const owner = screen.getByLabelText("Owner (required for new records)");
  fireEvent.change(owner, { target: { value: "Jane" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
  mocks.save.mockResolvedValueOnce({ error: "Owner is unavailable" });
  fireEvent.click(await screen.findByRole("button", { name: "Apply records" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Owner is unavailable");
  expect(screen.queryByRole("button", { name: "Retry same save" })).toBeNull();
  await backToEditing();
  expect(owner.closest("fieldset")?.disabled).toBe(false);
  expect((owner as HTMLInputElement).value).toBe("Jane");
});

test("validation errors are displayed without enabling Save", async () => {
  open();
  mocks.preview.mockResolvedValueOnce({ error: "Title is required" });
  fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Title is required");
  expect(screen.queryByRole("button", { name: "Apply records" })).toBeNull();
});

test("multiline Markdown reaches the record preview intact", async () => {
  const model = definition.models[0];
  const body = {
    id: "body",
    name: "body",
    label: "Body",
    type: "markdown" as const,
    required: false,
    readOnly: false,
  };
  render(
    <RecordEntry
      canApplyDirectly
      models={[{ ...model, fields: [...model.fields, body] }]}
      initialDate="2026-11-19"
    />,
  );
  fireEvent.click(screen.getByText("Add records or import CSV"));
  mocks.preview.mockImplementation(async (input) => ({ input, schemaRevisionId: "12" }));
  const value = "Summary\n\n- First\n- Second";
  fireEvent.change(screen.getByLabelText("Body"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
  await screen.findByRole("heading", { name: /Review 1 row/ });
  expect(mocks.preview.mock.calls[0][0].rows[0].values.body).toBe(value);
});
