// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { FilterSuggestionInput, RecordEntryInput } from "../SuggestionInputs";
import { OperationalDataTable } from "../OperationalDataTable";
import { validateTableViewState } from "../TableView";

const fields = [{ id: "pages", type: "number" as const, label: "Pages" }];
const template = { fields: [{ id: "title", control: "text" as const, label: "Title" }] };
const filters = [
  { columnId: "pages", operator: "greater_than" as const, value: 200 },
  { columnId: "pages", operator: "less_than" as const, value: 400 },
];
const type = (value: string) =>
  fireEvent.change(screen.getByRole("textbox"), { target: { value } });
const tick = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("previews the newest response, lets the user edit it and applies only on request", async () => {
  const first = Promise.withResolvers<unknown>();
  const suggest = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ filters });
  const onApply = vi.fn();
  render(
    <FilterSuggestionInput
      label="Find books"
      fields={fields}
      suggest={suggest}
      onApply={onApply}
    />,
  );
  type("novels");
  await tick();
  type("books");
  type("200 to 400");
  await tick();
  expect(suggest).toHaveBeenCalledTimes(2);
  expect(suggest.mock.calls[0]![1].aborted).toBe(true);
  await act(async () => first.resolve({ filters: [] }));
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Match conditions"), { target: { value: "any" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(onApply).toHaveBeenCalledWith({ filters, filterMatch: "any" });
  expect(screen.getByRole("textbox")).toHaveValue("");
});

it("rejects unsupported groups and partial filters, and forgets a preview on a view switch", async () => {
  const suggest = vi
    .fn()
    .mockResolvedValueOnce({ filters, or: [] })
    .mockResolvedValueOnce({
      filters: [...filters, { columnId: "other", operator: "equals", value: 1 }],
    })
    .mockResolvedValue({ filters, filterMatch: "any" });
  const props = { label: "Find books", fields, suggest, onApply: vi.fn() };
  const page = render(<FilterSuggestionInput key="a" {...props} />);
  for (const text of ["nested", "hidden field"]) {
    type(text);
    await tick();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("Apply")).toBeNull();
  }
  type("valid");
  await tick();
  expect(screen.getByLabelText("Match conditions")).toHaveValue("any");
  page.rerender(<FilterSuggestionInput key="b" {...props} />);
  expect(screen.queryByText("Apply")).toBeNull();
  expect(props.onApply).not.toHaveBeenCalled();
});

it("keeps old saved views conjunctive, persists any and intersects text search with the group", () => {
  const view = { filters, visibleColumnIds: ["pages"], sort: null };
  const props = {
    ariaLabel: "Books",
    columns: [{ id: "pages", label: "Pages", filterType: "number" as const }],
    rows: [100, 300, 500].map((pages) => ({ id: String(pages), values: { pages } })),
    onVisibleColumnIdsChange: vi.fn(),
    onSortChange: vi.fn(),
    onFiltersChange: vi.fn(),
  };
  const page = render(<OperationalDataTable {...props} {...validateTableViewState(view)} />);
  expect(screen.getByText("300")).toBeInTheDocument();
  expect(screen.queryByText("100")).toBeNull();
  const any = validateTableViewState({ ...view, filterMatch: "any" });
  page.rerender(<OperationalDataTable {...props} {...any} />);
  expect(screen.getByText("100")).toBeInTheDocument();
  expect(screen.getByText("500")).toBeInTheDocument();
  page.rerender(
    <OperationalDataTable
      {...props}
      {...any}
      searchableColumnIds={["pages"]}
      search={{ value: "500", onChange: vi.fn() }}
    />,
  );
  expect(screen.queryByText("100")).toBeNull();
  expect(screen.getByText("500")).toBeInTheDocument();
  page.rerender(<OperationalDataTable {...props} {...any} filters={[]} />);
  expect(screen.getByText("100")).toBeInTheDocument();
  expect(() => validateTableViewState({ ...view, filterMatch: "xor" })).toThrow();
});

it("stages a complete batch only on submit and keeps invalid input for correction", async () => {
  const onStage = vi.fn();
  const suggest = vi
    .fn()
    .mockResolvedValueOnce([{ title: "First" }, { hidden: "bad" }])
    .mockResolvedValueOnce([{ title: "First" }, { title: "Second" }]);
  render(
    <RecordEntryInput template={template} label="Add books" suggest={suggest} onStage={onStage} />,
  );
  type("Two books");
  await tick();
  expect(suggest).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  await tick();
  expect(onStage).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox")).toHaveValue("Two books");
  expect(screen.getByRole("alert")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Stage"));
  await tick();
  expect(onStage).toHaveBeenCalledTimes(1);
  expect(onStage.mock.calls[0]![0]).toEqual(
    ["First", "Second"].map((value) => ({ fields: [{ ...template.fields[0], value }] })),
  );
  expect(screen.getByRole("textbox")).toHaveValue("");
});

it("ignores pending results after editing or changing the destination even if abort is ignored", async () => {
  const pending = Promise.withResolvers<unknown>();
  const props = {
    label: "Add books",
    template,
    suggest: vi.fn(() => pending.promise),
    onStage: vi.fn(),
  };
  const page = render(<RecordEntryInput key="a" {...props} />);
  for (const text of ["One", "Two"]) {
    type(text);
    fireEvent.click(screen.getByText("Stage"));
    await tick();
  }
  page.rerender(<RecordEntryInput key="b" {...props} />);
  await act(async () => pending.resolve([{ title: "Old" }]));
  expect(props.suggest).toHaveBeenCalledTimes(2);
  expect(props.onStage).not.toHaveBeenCalled();
});

it("lets a person replace a suggested one-of value with another authorized choice", async () => {
  const onApply = vi.fn();
  render(
    <FilterSuggestionInput
      label="Find books"
      fields={fields}
      valueOptions={{
        pages: [
          { value: 200, label: "Two hundred" },
          { value: 300, label: "Three hundred" },
        ],
      }}
      suggest={async () => ({ filters: [{ columnId: "pages", operator: "in", value: [200] }] })}
      onApply={onApply}
    />,
  );
  type("200 pages");
  await tick();
  fireEvent.click(screen.getByRole("button", { name: "Pages is 200" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Two hundred" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Three hundred" }));
  fireEvent.submit(screen.getByRole("checkbox", { name: "Three hundred" }).closest("form")!);
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(onApply).toHaveBeenCalledWith({
    filters: [{ columnId: "pages", operator: "in", value: [300] }],
    filterMatch: "all",
  });
});

it("formats a suggested price without changing the applied number", async () => {
  const onApply = vi.fn();
  const proposal = {
    filters: [{ columnId: "price", operator: "less_than", value: 1250 }],
    filterMatch: "all",
  };
  render(
    <FilterSuggestionInput
      label="Find books"
      fields={[{ id: "price", type: "number", label: "Price" }]}
      valueFormatters={new Map([["price", (cents) => `$${(Number(cents) / 100).toFixed(2)}`]])}
      suggest={async () => proposal}
      onApply={onApply}
    />,
  );
  type("under $12.50");
  await tick();
  expect(screen.getByRole("button", { name: /^Price .*\$12\.50$/ })).toBeInTheDocument();
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(onApply).toHaveBeenCalledWith(proposal);
});
