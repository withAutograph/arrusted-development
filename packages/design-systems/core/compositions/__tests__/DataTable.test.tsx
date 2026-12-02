// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  DataTableComposition,
  OperationalDataTable,
  type DataTableFilter,
  type DataTableSort,
  type DataTableSpec,
} from "../DataTable";

afterEach(cleanup);
const config: DataTableSpec = {
  columns: [{ id: "name", label: "Name" }],
  rows: [
    { id: "a", name: "Item Alpha" },
    { id: "b", name: "Item Beta" },
  ],
};

it("keeps selection controlled and supports keyboard navigation without selecting on focus", () => {
  const onRowSelect = vi.fn();
  const { rerender } = render(
    <DataTableComposition
      spec={{ type: "data_table", config }}
      getRowId={(row) => String(row.id)}
      selectedRowId="a"
      onRowSelect={onRowSelect}
    />,
  );
  const first = screen.getByRole("button", { name: "Select record: Item Alpha" });
  const second = screen.getByRole("button", { name: "Select record: Item Beta" });
  expect(first).toHaveAttribute("aria-pressed", "true");
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(second).toHaveFocus();
  expect(onRowSelect).not.toHaveBeenCalled();
  fireEvent.click(second);
  expect(onRowSelect).toHaveBeenCalledWith("b", config.rows[1]);
  expect(first).toHaveAttribute("aria-pressed", "true");
  fireEvent.keyDown(second, { key: "Home" });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first, { key: "End" });
  expect(second).toHaveFocus();
  rerender(
    <DataTableComposition
      spec={{ type: "data_table", config }}
      getRowId={(row) => String(row.id)}
      selectedRowId="b"
      onRowSelect={onRowSelect}
    />,
  );
  expect(second).toHaveFocus();
  expect(second).toHaveAttribute("aria-pressed", "true");
  expect(first).toHaveAttribute("aria-pressed", "false");
});

it("renders an actionable empty-state explanation supplied by the app and a default fallback", () => {
  const { rerender } = render(
    <DataTableComposition spec={{ type: "data_table", config: { ...config, rows: [] } }} />,
  );
  expect(screen.getByText("No rows.")).toBeInTheDocument();
  rerender(
    <DataTableComposition
      spec={{
        type: "data_table",
        config: {
          ...config,
          rows: [],
          emptyLabel: "No matching records. Clear the filter to see all records.",
        },
      }}
    />,
  );
  expect(screen.getByText(/Clear the filter/)).toBeInTheDocument();
});

const operationalRows = [
  { id: "row-a", values: { name: "Alpha", count: -2.5, active: true } },
  { id: "row-b", values: { name: "Beta", count: 1.25, active: false } },
];

function TableHarness(props: {
  onAction?: (id: string) => void;
  initialFilters?: DataTableFilter[];
  filteringMode?: "local" | "manual";
}) {
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [sort, setSort] = useState<DataTableSort | null>(null);
  const [filters, setFilters] = useState<DataTableFilter[]>(props.initialFilters ?? []);
  const [visibleColumnIds, setVisibleColumnIds] = useState(["name", "count", "active"]);
  return (
    <OperationalDataTable
      ariaLabel="Operational records"
      columns={[
        { id: "name", label: "Name", sortable: true, filterType: "text" },
        { id: "count", label: "Count", sortable: true, filterType: "number" },
        {
          id: "active",
          label: "Active",
          filterType: "boolean",
          renderCell: (value) => <strong>{value ? "Enabled" : "Disabled"}</strong>,
        },
      ]}
      rows={operationalRows}
      selectedRowIds={selectedRowIds}
      onSelectedRowIdsChange={setSelectedRowIds}
      sort={sort}
      onSortChange={setSort}
      filters={filters}
      onFiltersChange={setFilters}
      visibleColumnIds={visibleColumnIds}
      onVisibleColumnIdsChange={setVisibleColumnIds}
      filteringMode={props.filteringMode}
      actions={[{ id: "open", label: "Open", onSelect: (row) => props.onAction?.(row.id) }]}
    />
  );
}

async function applyTextFilter(user: ReturnType<typeof userEvent.setup>, value: string) {
  await user.click(screen.getByRole("button", { name: "Add filter" }));
  await user.click(screen.getByRole("button", { name: "Name" }));
  await user.click(screen.getByRole("combobox", { name: "Filter mode" }));
  await user.click(screen.getByRole("option", { name: "Condition" }));
  await user.type(screen.getByLabelText("Name value"), value);
  await user.click(screen.getByRole("button", { name: "Apply" }));
}

describe("OperationalDataTable", () => {
  it("filters, sorts, selects, and hides columns through controlled state", async () => {
    const user = userEvent.setup();
    render(<TableHarness />);
    const countHeader = screen.getByLabelText("Sort by Count").closest("th");
    await user.click(screen.getByLabelText("Sort by Count"));
    expect(countHeader).toHaveAttribute("aria-sort", "ascending");
    await user.click(screen.getByLabelText("Sort by Count"));
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Beta");

    await applyTextFilter(user, "alp");
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Filter Name")).not.toBeInTheDocument();

    await user.click(screen.getByLabelText("Select row row-a"));
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByLabelText("Select all displayed rows")).toHaveAttribute(
      "aria-checked",
      "mixed",
    );
    await user.click(screen.getByText("Columns"));
    await user.click(screen.getByLabelText("Count"));
    expect(screen.queryByRole("columnheader", { name: /Count/ })).not.toBeInTheDocument();
  });

  it("preserves a filter when its column becomes hidden", async () => {
    const user = userEvent.setup();
    render(
      <TableHarness initialFilters={[{ columnId: "count", operator: "greater_than", value: 0 }]} />,
    );
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    await user.click(screen.getByText("Columns"));
    await user.click(screen.getByLabelText("Count"));
    expect(screen.getByRole("button", { name: "Count is greater than 0" })).toBeInTheDocument();
    expect(screen.getByText("Beta")).toBeInTheDocument();
  });

  it("keeps a controlled selection when a filter hides its row", async () => {
    const user = userEvent.setup();
    render(<TableHarness />);
    await user.click(screen.getByLabelText("Select row row-b"));
    await applyTextFilter(user, "alp");
    expect(screen.queryByLabelText("Select row row-b")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByLabelText("Select row row-b")).toBeChecked();
  });

  it("shows a clear action when valid filters have zero matches", async () => {
    const user = userEvent.setup();
    render(<TableHarness />);
    await applyTextFilter(user, "missing");
    expect(screen.getByText("No rows match the active filters.")).toBeInTheDocument();
    expect(screen.getByLabelText("Select all displayed rows")).toBeDisabled();
    await user.click(screen.getAllByRole("button", { name: "Clear filters" }).at(-1)!);
    expect(screen.getByText("Beta")).toBeInTheDocument();
  });

  it("uses trusted renderers and accessible row actions", async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(<TableHarness onAction={onAction} />);
    expect(screen.getByText("Enabled")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open row row-a" }));
    expect(onAction).toHaveBeenCalledWith("row-a");
  });

  it("applies a staged boolean filter", async () => {
    const user = userEvent.setup();
    render(<TableHarness />);
    await user.click(screen.getByRole("button", { name: "Add filter" }));
    await user.click(screen.getByRole("button", { name: "Active" }));
    await user.click(screen.getByRole("combobox", { name: "Filter mode" }));
    await user.click(screen.getByRole("option", { name: "Condition" }));
    await user.click(screen.getByRole("combobox", { name: "Active value" }));
    await user.click(screen.getByRole("option", { name: "Yes" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
  });

  it("bypasses local filtering and sorting in manual mode", async () => {
    const user = userEvent.setup();
    render(
      <TableHarness
        filteringMode="manual"
        initialFilters={[{ columnId: "name", operator: "equals", value: "missing" }]}
      />,
    );
    await user.click(screen.getByLabelText("Sort by Count"));
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Alpha");
    expect(screen.getByText("Beta")).toBeInTheDocument();
    expect(
      screen.getByText(
        "The host supplies filtered and sorted rows when manual filtering is active.",
      ),
    ).toBeInTheDocument();
  });

  it("matches membership values with OR and separate conditions with AND", () => {
    render(
      <TableHarness
        initialFilters={[
          { columnId: "name", operator: "in", value: ["Alpha", "Beta"] },
          { columnId: "active", operator: "in", value: [true] },
        ]}
      />,
    );
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Name is Alpha or Beta" })).toBeInTheDocument();
  });

  it("does not match a missing cell against a membership filter", () => {
    render(
      <OperationalDataTable
        ariaLabel="Sparse records"
        columns={[{ id: "name", label: "Name", filterType: "text" }]}
        rows={[{ id: "sparse", values: {} }]}
        selectedRowIds={[]}
        onSelectedRowIdsChange={() => {}}
        sort={null}
        onSortChange={() => {}}
        filters={[{ columnId: "name", operator: "in", value: ["Alpha"] }]}
        onFiltersChange={() => {}}
        visibleColumnIds={["name"]}
        onVisibleColumnIdsChange={() => {}}
      />,
    );
    expect(screen.getByText("No rows match the active filters.")).toBeInTheDocument();
  });

  it("fails closed and explains a stale restored filter", () => {
    render(
      <TableHarness initialFilters={[{ columnId: "removed", operator: "equals", value: "old" }]} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("unknown filter field: removed");
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    expect(
      screen.getByText("Rows are hidden until the invalid filter is removed."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove invalid filter" })).toBeInTheDocument();
  });

  it("rejects duplicate stable row ids", () => {
    expect(() =>
      render(
        <OperationalDataTable
          ariaLabel="Duplicates"
          columns={[]}
          rows={[operationalRows[0]!, operationalRows[0]!]}
          selectedRowIds={[]}
          onSelectedRowIdsChange={() => {}}
          sort={null}
          onSortChange={() => {}}
          filters={[]}
          onFiltersChange={() => {}}
          visibleColumnIds={[]}
          onVisibleColumnIdsChange={() => {}}
        />,
      ),
    ).toThrow("OperationalDataTable row ids must be unique: row-a");
  });
});
