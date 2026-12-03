// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { DataTableFilter } from "../DataTable";
import { FilterToolbar } from "../filters/FilterToolbar";
import type { FilterField } from "../filters/filter-contract";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const fields: FilterField[] = [
  { id: "name", label: "Name", type: "text", priority: 10 },
  { id: "count", label: "Count", type: "number" },
  {
    id: "owner",
    label: "Owner",
    type: "text",
    options: [
      { value: "morgan", label: "Morgan" },
      { value: "riley", label: "Riley" },
    ],
  },
  { id: "active", label: "Active", type: "boolean" },
];

function Harness(props: {
  initialFilters?: DataTableFilter[];
  filterFields?: FilterField[];
  valueOptions?: Readonly<
    Record<string, readonly { value: string | number | boolean; label: string }[]>
  >;
}) {
  const [filters, setFilters] = useState<DataTableFilter[]>(props.initialFilters ?? []);
  return (
    <FilterToolbar
      fields={props.filterFields ?? fields}
      filters={filters}
      onFiltersChange={setFilters}
      valueOptions={props.valueOptions}
    />
  );
}

async function openAdd(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Add filter" }));
  return screen.getByRole("dialog", { name: "Filter" });
}

async function chooseProperty(user: ReturnType<typeof userEvent.setup>, property: string) {
  const label = fields.find((field) => field.id === property)?.label ?? property;
  await user.click(screen.getByRole("button", { name: label }));
}

async function chooseListboxOption(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  option: string,
) {
  const control = screen.getByRole("combobox", { name: label });
  if (control instanceof HTMLSelectElement) {
    await user.selectOptions(control, option);
    return;
  }
  await user.click(control);
  await user.click(screen.getByRole("option", { name: option }));
}

describe("FilterToolbar", () => {
  it("opens the first priority property and focuses its editor", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);

    const categories = screen.getByRole("group", { name: "Filter properties" });
    expect(categories).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Name" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Count" })).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(screen.getByLabelText("Name value")).toHaveFocus());
    expect(screen.getByLabelText("Name value")).toHaveValue("");
  });

  it("switches categories and restores each property draft", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "name");
    await user.type(screen.getByLabelText("Name value"), "discarded");

    await chooseProperty(user, "count");

    expect(screen.getByRole("button", { name: "Name" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Count" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(screen.getByLabelText("Count value")).toHaveFocus());
    expect(screen.queryByLabelText("Name value")).not.toBeInTheDocument();
    await chooseProperty(user, "name");
    expect(screen.getByLabelText("Name value")).toHaveValue("discarded");
  });

  it("keeps applied filters across category switches, Apply, and reopen", async () => {
    const user = userEvent.setup();
    const onFiltersChange = vi.fn();
    function RecordedHarness() {
      const [filters, setFilters] = useState<DataTableFilter[]>([]);
      return (
        <FilterToolbar
          fields={fields}
          filters={filters}
          onFiltersChange={(next) => {
            onFiltersChange(next);
            setFilters(next);
          }}
        />
      );
    }
    render(<RecordedHarness />);

    await openAdd(user);
    await user.type(screen.getByLabelText("Name value"), "Alpha");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(onFiltersChange).toHaveBeenLastCalledWith([
      { columnId: "name", operator: "contains", value: "Alpha" },
    ]);

    await openAdd(user);
    expect(screen.getByRole("button", { name: "Name contains Alpha" })).toBeInTheDocument();
    await chooseProperty(user, "owner");
    await user.click(screen.getByRole("checkbox", { name: "Morgan" }));
    await chooseProperty(user, "count");
    await chooseProperty(user, "owner");
    expect(screen.getByRole("checkbox", { name: "Morgan" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Name contains Alpha" })).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Riley" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(onFiltersChange).toHaveBeenLastCalledWith([
      { columnId: "name", operator: "contains", value: "Alpha" },
      { columnId: "owner", operator: "in", value: ["morgan", "riley"] },
    ]);
    expect(screen.getByText("Match all")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Name contains Alpha" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Owner is Morgan or Riley" })).toBeInTheDocument();

    await openAdd(user);
    await waitFor(() => expect(screen.getByLabelText("Name value")).toHaveFocus());
    expect(screen.getByLabelText("Name value")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Owner is Morgan or Riley" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onFiltersChange).toHaveBeenCalledTimes(2);
  });

  it("applies pending filters from two categories and cancels them together", async () => {
    const user = userEvent.setup();
    const onFiltersChange = vi.fn();
    function RecordedHarness() {
      const [filters, setFilters] = useState<DataTableFilter[]>([]);
      return (
        <FilterToolbar
          fields={fields}
          filters={filters}
          onFiltersChange={(next) => {
            onFiltersChange(next);
            setFilters(next);
          }}
        />
      );
    }
    render(<RecordedHarness />);

    await openAdd(user);
    await chooseProperty(user, "owner");
    await user.click(screen.getByRole("checkbox", { name: "Morgan" }));
    expect(screen.getByTestId("pending-owner")).toBeInTheDocument();
    await chooseProperty(user, "active");
    await chooseListboxOption(user, "Active value", "No");
    await chooseProperty(user, "owner");
    expect(screen.getByRole("checkbox", { name: "Morgan" })).toBeChecked();
    expect(screen.getByTestId("pending-active")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onFiltersChange).not.toHaveBeenCalled();

    await openAdd(user);
    await chooseProperty(user, "owner");
    expect(screen.getByRole("checkbox", { name: "Morgan" })).not.toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Morgan" }));
    await chooseProperty(user, "active");
    await chooseListboxOption(user, "Active value", "No");
    await chooseProperty(user, "owner");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(onFiltersChange).toHaveBeenCalledExactlyOnceWith([
      { columnId: "owner", operator: "in", value: ["morgan"] },
      { columnId: "active", operator: "equals", value: false },
    ]);
    expect(screen.getByRole("button", { name: "Owner is Morgan" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Active is No" })).toBeInTheDocument();
  });

  it("requires an explicit choice for a default boolean category", async () => {
    const user = userEvent.setup();
    const onFiltersChange = vi.fn();
    render(
      <FilterToolbar
        fields={[{ id: "ready", label: "Ready", type: "boolean" }]}
        filters={[]}
        onFiltersChange={onFiltersChange}
      />,
    );
    await openAdd(user);
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(onFiltersChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Ready" }));
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(onFiltersChange).toHaveBeenCalledExactlyOnceWith([
      { columnId: "ready", operator: "equals", value: true },
    ]);
  });

  it("applies a complete category while another category has an empty draft", async () => {
    const user = userEvent.setup();
    const onFiltersChange = vi.fn();
    render(<FilterToolbar fields={fields} filters={[]} onFiltersChange={onFiltersChange} />);
    await openAdd(user);
    await chooseProperty(user, "owner");
    await user.click(screen.getByRole("checkbox", { name: "Morgan" }));
    await chooseProperty(user, "count");
    expect(screen.getByLabelText("Count value")).toHaveValue(null);
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(onFiltersChange).toHaveBeenCalledExactlyOnceWith([
      { columnId: "owner", operator: "in", value: ["morgan"] },
    ]);
  });

  it("keeps the property draft when the selected category is clicked again", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "name");
    await user.type(screen.getByLabelText("Name value"), "Alpha");

    await chooseProperty(user, "name");

    expect(screen.getByLabelText("Name value")).toHaveValue("Alpha");
    expect(screen.getByRole("button", { name: "Name" })).toHaveAttribute("aria-pressed", "true");
  });

  it("adds two conditions for the same property and removes only the selected condition", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await openAdd(user);
    await chooseProperty(user, "name");
    await user.type(screen.getByLabelText("Name value"), "Alpha");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await openAdd(user);
    await chooseProperty(user, "name");
    await chooseListboxOption(user, "Name operator", "is");
    await user.type(screen.getByLabelText("Name value"), "Beta");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByText("Match all")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Name contains Alpha" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Name is Beta" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove Name contains Alpha" }));
    expect(screen.queryByRole("button", { name: "Name contains Alpha" })).not.toBeInTheDocument();
    const remainingChip = screen.getByRole("button", { name: "Name is Beta" });
    expect(remainingChip).toBeInTheDocument();
    await waitFor(() => expect(remainingChip).toHaveFocus());
  });

  it("edits the exact condition that opened the panel", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initialFilters={[
          { columnId: "name", operator: "contains", value: "Alpha" },
          { columnId: "name", operator: "equals", value: "Beta" },
        ]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Name is Beta" }));
    expect(screen.getByRole("button", { name: "Name" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Name operator")).toHaveValue("equals");
    await user.clear(screen.getByLabelText("Name value"));
    await user.type(screen.getByLabelText("Name value"), "Gamma");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByRole("button", { name: "Name contains Alpha" })).toBeInTheDocument();
    const editedChip = screen.getByRole("button", { name: "Name is Gamma" });
    expect(editedChip).toBeInTheDocument();
    await waitFor(() => expect(editedChip).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Name is Beta" })).not.toBeInTheDocument();
  });

  it("loads the selected draft when the user switches directly between same-property chips", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initialFilters={[
          { columnId: "name", operator: "contains", value: "Alpha" },
          { columnId: "name", operator: "equals", value: "Beta" },
        ]}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Name contains Alpha" }));
    expect(screen.getByLabelText("Name value")).toHaveValue("Alpha");
    await user.click(screen.getByRole("button", { name: "Name is Beta" }));
    expect(screen.getByLabelText("Name value")).toHaveValue("Beta");
    expect(screen.getByLabelText("Name operator")).toHaveValue("equals");
  });

  it("keeps a checklist choice in the draft until Apply", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "owner");
    await user.click(screen.getByRole("checkbox", { name: "Morgan" }));

    expect(screen.getByRole("dialog", { name: "Filter" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Owner is Morgan" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("button", { name: "Owner is Morgan" })).toBeInTheDocument();
  });

  it("searches values, selects multiple values, and preserves hidden selections", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "owner");

    await user.click(screen.getByRole("checkbox", { name: "Morgan" }));
    await user.type(screen.getByRole("searchbox", { name: "Search values" }), "ril");
    expect(screen.queryByRole("checkbox", { name: "Morgan" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Riley" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByRole("button", { name: "Owner is Morgan or Riley" })).toBeInTheDocument();
  });

  it("selects and clears only the values shown by the search", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "owner");
    await user.click(screen.getByRole("checkbox", { name: "Morgan" }));
    await user.type(screen.getByRole("searchbox", { name: "Search values" }), "ril");
    await user.click(screen.getByRole("button", { name: "Select shown" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear shown" }));
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox", { name: "Search values" }));
    expect(screen.getByRole("checkbox", { name: "Morgan" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Riley" })).not.toBeChecked();
  });

  it("cancels a value draft and does not commit an empty set", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "owner");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Morgan" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Owner is Morgan" })).not.toBeInTheDocument();
  });

  it("clears checklist search and draft when switching same-field chips", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initialFilters={[
          { columnId: "owner", operator: "in", value: ["morgan"] },
          { columnId: "owner", operator: "in", value: ["riley"] },
        ]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Owner is Morgan" }));
    await user.type(screen.getByRole("searchbox", { name: "Search values" }), "mor");
    await user.click(screen.getByRole("button", { name: "Owner is Riley" }));
    expect(screen.getByRole("searchbox", { name: "Search values" })).toHaveValue("");
    expect(screen.getByRole("checkbox", { name: "Morgan" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Riley" })).toBeChecked();
  });

  it("shows an empty search result without losing the selection", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "owner");
    await user.click(screen.getByRole("checkbox", { name: "Morgan" }));
    await user.type(screen.getByRole("searchbox", { name: "Search values" }), "missing");
    expect(screen.getByText("No values match your search.")).toBeInTheDocument();
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Select shown" })).toBeDisabled();
  });

  it("keeps numeric option values as numbers", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        valueOptions={{
          count: [
            { value: 1, label: "One" },
            { value: 2, label: "Two" },
          ],
        }}
      />,
    );
    await openAdd(user);
    await chooseProperty(user, "count");
    await user.click(screen.getByRole("checkbox", { name: "Two" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("button", { name: "Count is 2" })).toBeInTheDocument();
  });

  it("maps a scalar equality into the checklist when the user changes mode", async () => {
    const user = userEvent.setup();
    render(
      <Harness initialFilters={[{ columnId: "owner", operator: "equals", value: "morgan" }]} />,
    );
    await user.click(screen.getByRole("button", { name: "Owner is Morgan" }));
    expect(screen.getByLabelText("Filter mode")).toHaveValue("condition");
    await chooseListboxOption(user, "Filter mode", "Values");
    expect(screen.getByRole("checkbox", { name: "Morgan" })).toBeChecked();
  });

  it("maps a selected numeric value into the condition editor", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initialFilters={[{ columnId: "count", operator: "in", value: [2] }]}
        valueOptions={{ count: [{ value: 2, label: "Two" }] }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Count is 2" }));
    await chooseListboxOption(user, "Filter mode", "Condition");
    expect(screen.getByLabelText("Count value")).toHaveValue(2);
  });

  it("keeps a membership-only field in value mode", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        filterFields={[
          {
            id: "owner",
            label: "Owner",
            type: "text",
            operators: ["in"],
            options: [{ value: "morgan", label: "Morgan" }],
          },
        ]}
      />,
    );
    await openAdd(user);
    await chooseProperty(user, "owner");
    expect(screen.queryByLabelText("Filter mode")).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Morgan" })).toBeInTheDocument();
  });

  it("keeps a membership-only field without values in an empty value editor", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        filterFields={[
          {
            id: "owner",
            label: "Owner",
            type: "text",
            operators: ["in"],
          },
        ]}
      />,
    );
    await openAdd(user);
    await chooseProperty(user, "owner");
    expect(screen.queryByLabelText("Filter mode")).not.toBeInTheDocument();
    expect(screen.getByText("No values are available.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  });

  it("shows and removes a selected value that is no longer available", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initialFilters={[{ columnId: "owner", operator: "in", value: ["riley"] }]}
        filterFields={[
          {
            id: "owner",
            label: "Owner",
            type: "text",
            options: [{ value: "morgan", label: "Morgan" }],
          },
        ]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Owner is riley" }));
    const unavailable = screen.getByRole("checkbox", { name: "riley (unavailable)" });
    expect(unavailable).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Morgan" }));
    await user.click(unavailable);
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("button", { name: "Owner is Morgan" })).toBeInTheDocument();
  });

  it("does not offer value mode when the field excludes membership", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        filterFields={[
          {
            id: "owner",
            label: "Owner",
            type: "text",
            operators: ["equals"],
            options: [{ value: "morgan", label: "Morgan" }],
          },
        ]}
      />,
    );
    await openAdd(user);
    await chooseProperty(user, "owner");
    expect(screen.queryByLabelText("Filter mode")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Owner value")).toBeInTheDocument();
  });

  it("uses the same explicit Apply flow for boolean values", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "active");
    await chooseListboxOption(user, "Active value", "No");
    expect(screen.queryByRole("button", { name: "Active is No" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("button", { name: "Active is No" })).toBeInTheDocument();
  });

  it("selects a fixed condition value without closing the filter panel", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "owner");
    await chooseListboxOption(user, "Filter mode", "Condition");
    await chooseListboxOption(user, "Owner value", "Riley");

    expect(screen.getByRole("dialog", { name: "Filter" })).toBeInTheDocument();
    expect(screen.getByLabelText("Owner value")).toHaveValue("Riley");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("button", { name: "Owner is Riley" })).toBeInTheDocument();
  });

  it("selects an operator with the native Select control", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "count");
    await user.type(screen.getByLabelText("Count value"), "3");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Count operator" }),
      "is greater than",
    );

    expect(screen.getByLabelText("Count operator")).toHaveValue("greater_than");
    expect(screen.getByRole("dialog", { name: "Filter" })).toBeInTheDocument();
  });

  it("closes a nested listbox before it closes the filter panel with Escape", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "owner");
    await chooseListboxOption(user, "Filter mode", "Condition");
    await user.click(screen.getByRole("combobox", { name: "Owner value" }));
    expect(screen.getByRole("listbox", { name: "Owner value options" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox", { name: "Owner value options" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Filter" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Filter" })).not.toBeInTheDocument();
  });

  it("preserves a decimal value when the numeric operator changes", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "count");
    await user.type(screen.getByLabelText("Count value"), "1.25");
    await chooseListboxOption(user, "Count operator", "is greater than");
    expect(screen.getByLabelText("Count value")).toHaveValue(1.25);
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("button", { name: "Count is greater than 1.25" })).toBeInTheDocument();
  });

  it("preserves text when the operator changes", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "name");
    await user.type(screen.getByLabelText("Name value"), "Alpha");
    await chooseListboxOption(user, "Name operator", "is");
    expect(screen.getByLabelText("Name value")).toHaveValue("Alpha");
  });

  it("disables Apply for empty text and shows contract errors for oversized values", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "name");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Name value"), { target: { value: "a".repeat(1001) } });
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("alert")).toHaveTextContent("at most 1000 characters");
  });

  it("treats a cleared number as missing instead of zero", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "count");
    await user.type(screen.getByLabelText("Count value"), "12");
    await user.clear(screen.getByLabelText("Count value"));
    expect(screen.getByLabelText("Count value")).toHaveValue(null);
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Count is 0" })).not.toBeInTheDocument();
  });

  it("cancels a keyboard draft and restores trigger focus", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Add filter" });
    await user.click(trigger);
    await waitFor(() => expect(screen.getByLabelText("Name value")).toHaveFocus());
    await chooseProperty(user, "name");
    await user.type(screen.getByLabelText("Name value"), "draft");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Filter" })).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Name contains draft" })).not.toBeInTheDocument();
  });

  it("cancels an outside-click draft", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openAdd(user);
    await chooseProperty(user, "name");
    await user.type(screen.getByLabelText("Name value"), "draft");
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog", { name: "Filter" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Name contains draft" })).not.toBeInTheDocument();
  });

  it("does not overwrite a condition that external props changed during an edit", async () => {
    const user = userEvent.setup();
    function ExternalHarness() {
      const [filters, setFilters] = useState<DataTableFilter[]>([
        { columnId: "name", operator: "contains", value: "Alpha" },
      ]);
      return (
        <>
          <button
            type="button"
            onClick={() => setFilters([{ columnId: "name", operator: "equals", value: "Server" }])}
          >
            External update
          </button>
          <FilterToolbar fields={fields} filters={filters} onFiltersChange={setFilters} />
        </>
      );
    }
    render(<ExternalHarness />);
    await user.click(screen.getByRole("button", { name: "Name contains Alpha" }));
    await user.clear(screen.getByLabelText("Name value"));
    await user.type(screen.getByLabelText("Name value"), "Draft");
    fireEvent.click(screen.getByRole("button", { name: "External update" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByRole("alert")).toHaveTextContent("changed while you edited it");
    expect(screen.getByRole("button", { name: "Name is Server" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Name contains Draft" })).not.toBeInTheDocument();
  });

  it("does not overwrite a membership filter whose array changed during an edit", async () => {
    const user = userEvent.setup();
    function ExternalHarness() {
      const [filters, setFilters] = useState<DataTableFilter[]>([
        { columnId: "owner", operator: "in", value: ["morgan"] },
      ]);
      return (
        <>
          <button
            type="button"
            onClick={() => setFilters([{ columnId: "owner", operator: "in", value: ["riley"] }])}
          >
            External membership update
          </button>
          <FilterToolbar fields={fields} filters={filters} onFiltersChange={setFilters} />
        </>
      );
    }
    render(<ExternalHarness />);
    await user.click(screen.getByRole("button", { name: "Owner is Morgan" }));
    await user.click(screen.getByRole("checkbox", { name: "Riley" }));
    fireEvent.click(screen.getByRole("button", { name: "External membership update" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByRole("alert")).toHaveTextContent("changed while you edited it");
    expect(screen.getByRole("button", { name: "Owner is Riley" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Owner is Morgan or Riley" }),
    ).not.toBeInTheDocument();
  });

  it("ignores inherited option dictionary keys", async () => {
    const user = userEvent.setup();
    render(
      <FilterToolbar
        fields={[{ id: "constructor", label: "Constructor", type: "text" }]}
        filters={[]}
        valueOptions={{}}
        onFiltersChange={() => {}}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Add filter" }));
    await user.click(screen.getByRole("button", { name: "Constructor" }));
    expect(screen.getByRole("textbox", { name: "Constructor value" })).toBeVisible();
    expect(screen.queryByRole("searchbox", { name: "Search values" })).not.toBeInTheDocument();
  });

  it("reveals overflow chips and disables Add filter without fields", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initialFilters={[
          { columnId: "name", operator: "contains", value: "a" },
          { columnId: "count", operator: "greater_than", value: 0 },
          { columnId: "owner", operator: "equals", value: "morgan" },
          { columnId: "active", operator: "equals", value: true },
        ]}
      />,
    );
    expect(screen.queryByRole("button", { name: "Active is Yes" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show 1 additional filters" }));
    expect(screen.getByRole("button", { name: "Active is Yes" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove Active is Yes" }));
    expect(screen.queryByRole("button", { name: "Active is Yes" })).not.toBeInTheDocument();

    cleanup();
    render(<Harness filterFields={[]} />);
    expect(screen.getByRole("button", { name: "Add filter" })).toBeDisabled();
    expect(screen.getByText("No filter properties are available.")).toBeInTheDocument();
  });
});
