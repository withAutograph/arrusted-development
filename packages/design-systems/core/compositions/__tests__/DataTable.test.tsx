// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { createRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  DataTable,
  DataTableComposition,
  OperationalDataTable,
  type DataTableColumn,
  type DataTableFilter,
  type DataTableGroupActions,
  type DataTableProps,
  type DataTableSort,
  type DataTableSpec,
} from "../DataTable";
import { validateDataTableSpec } from "../DataTable.validation";
import type { CompositionSpec } from "../spec";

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

it("renders interface rows, typed renderers, row classes, and screen reader column labels", () => {
  interface Order {
    id: number;
    name: string;
    tags: string[];
  }
  const orders: Order[] = [{ id: 0, name: "Item Alpha", tags: ["New", "Priority"] }];
  const columns: DataTableColumn<Order>[] = [
    { id: "name", label: "Name" },
    {
      id: "tags",
      label: "Tags",
      renderCell: (_, order) => order.tags.join(", "),
    },
  ];
  render(
    <DataTable
      rows={orders}
      columns={[...columns, { id: "actions", label: "Actions", headerSrOnly: true }]}
      rowClassName={(order) => (order.tags.includes("Priority") ? "priority-row" : undefined)}
    />,
  );
  expect(screen.getByRole("row", { name: /Item Alpha/ })).toHaveClass("priority-row");
  expect(screen.getByRole("cell", { name: "New, Priority" })).toBeInTheDocument();
  expect(
    within(screen.getByRole("columnheader", { name: "Actions" })).getByText("Actions"),
  ).toHaveClass("sr-only");
});

it("selects by default row ID from ordinary cells and leaves nested controls to their own actions", () => {
  const rows = [
    { id: 0, name: "Item Alpha" },
    { name: "Subtotal" },
    { id: "b", name: "Item Beta" },
  ];
  const onRowSelect = vi.fn();
  const onAction = vi.fn();
  const { getByRole } = render(
    <div tabIndex={0}>
      <DataTable
        rows={rows}
        columns={[
          { id: "name", label: "Name" },
          { id: "actions", label: "Actions" },
        ]}
        cells={{
          "0": {
            actions: (
              <>
                <button type="button" onClick={onAction}>
                  <span>Open</span>
                </button>
                <a href="#item">
                  <span>Details</span>
                </a>
                <label>
                  <span>Include</span>
                  <input type="checkbox" />
                </label>
              </>
            ),
          },
        }}
        selectedRowId="0"
        onRowSelect={onRowSelect}
      />
    </div>,
  );
  const selectFirst = getByRole("button", { name: "Select record: Item Alpha" });
  expect(selectFirst).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByText("Open"));
  fireEvent.click(screen.getByText("Details"));
  fireEvent.click(screen.getByText("Include"));
  fireEvent.click(screen.getByText("Subtotal"));
  expect(onAction).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("checkbox")).toBeChecked();
  expect(onRowSelect).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText("Item Alpha"));
  fireEvent.click(selectFirst);
  expect(onRowSelect.mock.calls).toEqual([
    ["0", rows[0]],
    ["0", rows[0]],
  ]);
  selectFirst.focus();
  fireEvent.keyDown(selectFirst, { key: "ArrowDown" });
  expect(getByRole("button", { name: "Select record: Item Beta" })).toHaveFocus();
});

it("keeps keyed nodes attached through sorting and aggregates the underlying detail values", () => {
  const rows = [
    { id: "low", amount: 5 },
    { id: "high", amount: 9 },
    { id: "subtotal", amount: 14 },
  ];
  render(
    <DataTable
      rows={rows}
      columns={[{ id: "amount", label: "Amount", format: "number", sortable: true }]}
      cells={{ low: { amount: <strong>Zebra</strong> }, high: { amount: <strong>Apple</strong> } }}
      isGroupRow={(row) => row.id === "subtotal"}
      footer={[{ id: "total", cells: { amount: { aggregate: "sum" } } }]}
    />,
  );
  const [, body, footer] = screen.getAllByRole("rowgroup");
  expect(within(footer!).getByRole("rowheader")).toHaveTextContent("14");
  const sort = screen.getByRole("button", { name: "Amount" });
  fireEvent.click(sort);
  expect(
    within(body!)
      .getAllByRole("row")
      .map((row) => row.textContent),
  ).toEqual(["Zebra", "Apple", "14"]);
  fireEvent.click(sort);
  expect(
    within(body!)
      .getAllByRole("row")
      .map((row) => row.textContent),
  ).toEqual(["14", "Apple", "Zebra"]);
});

it("sorts only within groups and preserves detail totals when one or all groups collapse", async () => {
  const user = userEvent.setup();
  const rows = [
    { id: "a", item: "Apples", category: "Fruit", amount: 9 },
    { id: "b", item: "Carrots", category: "Vegetables", amount: 1 },
    { id: "c", item: "Pears", category: "Fruit", amount: 2 },
    { id: "d", item: "Leeks", category: "Vegetables", amount: 20 },
    { id: "subtotal", item: "Legacy subtotal", category: "Fruit", amount: 11 },
  ];
  const props = {
    rows,
    columns: [
      { id: "item", label: "Item" },
      { id: "amount", label: "Amount", format: "currency", currency: "USD", sortable: true },
    ],
    groupAggregates: { amount: { aggregate: "sum" } },
    footer: [{ id: "total", cells: { item: "Total", amount: { aggregate: "sum" } } }],
    isGroupRow: (row: (typeof rows)[number]) => row.id === "subtotal",
    stickyFirstColumn: true,
  } satisfies DataTableProps<(typeof rows)[number]>;
  const { rerender } = render(<DataTable {...props} groupBy="category" />);
  const fruit = screen.getByRole("button", { name: "Fruit (2 rows)" });
  const vegetables = screen.getByRole("button", { name: "Vegetables (2 rows)" });
  const fruitHeading = screen.getByRole("rowheader", { name: "Fruit (2 rows)" });
  expect(fruitHeading).toHaveAttribute("scope", "rowgroup");
  expect(fruitHeading).toHaveClass("sticky");
  expect(fruit).toHaveAttribute("aria-expanded", "true");
  const expectTotals = () => {
    expect(within(screen.getByRole("row", { name: /Fruit/ })).getByText("$11.00")).toBeVisible();
    expect(
      within(screen.getByRole("row", { name: /Vegetables/ })).getByText("$21.00"),
    ).toBeVisible();
    expect(within(screen.getByRole("row", { name: /Total/ })).getByText("$32.00")).toBeVisible();
  };
  expectTotals();

  await user.click(screen.getByRole("button", { name: "Amount" }));
  expect(screen.getAllByRole("rowheader").map((header) => header.textContent)).toEqual([
    "Fruit (2 rows)",
    "Pears",
    "Apples",
    "Legacy subtotal",
    "Vegetables (2 rows)",
    "Carrots",
    "Leeks",
    "Total",
  ]);
  await user.click(screen.getByRole("button", { name: "Amount" }));
  expect(screen.getAllByRole("rowheader").map((header) => header.textContent)).toEqual([
    "Fruit (2 rows)",
    "Legacy subtotal",
    "Apples",
    "Pears",
    "Vegetables (2 rows)",
    "Leeks",
    "Carrots",
    "Total",
  ]);

  fruit.focus();
  await user.keyboard("{Enter}");
  expect(fruit).toHaveFocus();
  expect(fruit).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText("Apples")).toBeNull();
  expect(screen.getByText("Carrots")).toBeVisible();
  expectTotals();
  await user.click(vegetables);
  expect(screen.queryByText("Carrots")).toBeNull();
  expectTotals();

  rerender(<DataTable {...props} />);
  expect(screen.queryByRole("button", { name: "Fruit (2 rows)" })).toBeNull();
  expect(screen.getByText("Apples")).toBeVisible();
  expect(screen.getByText("Carrots")).toBeVisible();
  expect(screen.getByText("$32.00")).toBeVisible();
});

it.each(["column", "callback"])(
  "controls current %s groups without resetting sort",
  async (mode) => {
    const user = userEvent.setup();
    const actions = createRef<DataTableGroupActions>();
    const rows = [
      { id: "a", item: "Apples", category: "Fruit", count: 9 },
      { id: "b", item: "Carrots", category: "Vegetables", count: 3 },
      { id: "c", item: "Pears", category: "Fruit", count: 2 },
    ];
    const table = (items: typeof rows) => (
      <DataTable
        rows={items}
        columns={[
          { id: "item", label: "Item" },
          { id: "count", label: "Count", format: "number", sortable: true },
        ]}
        groupBy={
          mode === "column"
            ? "category"
            : (row) => ({ id: `group-${row.category}`, label: row.category })
        }
        groupAggregates={{ count: { aggregate: "sum" } }}
        groupActionsRef={actions}
      />
    );
    const { rerender } = render(table(rows));
    await user.click(screen.getByRole("button", { name: "Count" }));
    const fruit = screen.getByRole("button", { name: "Fruit (2 rows)" });
    const vegetables = screen.getByRole("button", { name: "Vegetables (1 row)" });
    await user.click(vegetables);
    act(() => actions.current!.collapseAll());
    expect(fruit).toHaveAttribute("aria-expanded", "false");
    expect(vegetables).toHaveAttribute("aria-expanded", "false");
    expect(screen.getAllByRole("rowheader")).toHaveLength(2);
    expect(screen.getByText("11")).toBeVisible();

    fruit.focus();
    await user.keyboard("{Enter}");
    expect(fruit).toHaveAttribute("aria-expanded", "true");
    expect(vegetables).toHaveAttribute("aria-expanded", "false");
    act(() => actions.current!.expandAll());
    expect(screen.getAllByRole("rowheader").map((header) => header.textContent)).toEqual([
      "Fruit (2 rows)",
      "Pears",
      "Apples",
      "Vegetables (1 row)",
      "Carrots",
    ]);
    await user.keyboard(" ");
    expect(fruit).toHaveAttribute("aria-expanded", "false");

    rerender(table([rows[1]!]));
    act(() => actions.current!.expandAll());
    rerender(table(rows));
    expect(screen.queryByText("Pears")).toBeNull();
    expect(screen.getByText("Carrots")).toBeVisible();
  },
);

it("keeps a toolbar's actions stable as the displayed groups change", () => {
  function Report({ category }: { category: string }) {
    const [actions, setActions] = useState<DataTableGroupActions | null>(null);
    return (
      <>
        <button type="button" onClick={() => actions?.collapseAll()}>
          Collapse all
        </button>
        <DataTable
          columns={[{ id: "item", label: "Item" }]}
          rows={[{ id: "a", item: "Apples", category }]}
          groupBy="category"
          groupActionsRef={setActions}
        />
      </>
    );
  }
  const { rerender } = render(<Report category="Fruit" />);
  rerender(<Report category="Produce" />);
  fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
  expect(screen.getByRole("button", { name: "Produce (1 row)" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

it("keeps controlled selection and visible-row keyboard navigation across group collapse", async () => {
  const user = userEvent.setup();
  const rows = [
    { id: "a", name: "Apples", category: "fruit" },
    { id: "b", name: "Carrots", category: "vegetables" },
    { id: "c", name: "Rice", category: "grain" },
  ];
  const onRowSelect = vi.fn();
  render(
    <DataTable
      rows={rows}
      columns={[{ id: "name", label: "Item" }]}
      groupBy={(row) => ({ id: row.category, label: row.category.toUpperCase() })}
      selectedRowId="b"
      onRowSelect={onRowSelect}
    />,
  );

  const vegetables = screen.getByRole("button", { name: "VEGETABLES (1 row)" });
  const apples = screen.getByRole("button", { name: "Select record: Apples" });
  const carrotButton = () => screen.getByRole("button", { name: "Select record: Carrots" });
  expect(carrotButton()).toHaveAttribute("aria-pressed", "true");

  await user.click(vegetables);
  expect(screen.queryByRole("button", { name: "Select record: Carrots" })).toBeNull();
  apples.focus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("button", { name: "Select record: Rice" })).toHaveFocus();
  expect(onRowSelect).not.toHaveBeenCalled();

  vegetables.focus();
  await user.keyboard(" ");
  expect(vegetables).toHaveAttribute("aria-expanded", "true");
  expect(carrotButton()).toHaveAttribute("aria-pressed", "true");
  apples.focus();
  await user.keyboard("{ArrowDown}");
  expect(carrotButton()).toHaveFocus();
  await user.click(screen.getByRole("cell", { name: "Carrots" }));
  expect(onRowSelect).toHaveBeenCalledExactlyOnceWith("b", rows[1]);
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

const reportConfig = {
  caption: "Acme items",
  columns: [
    { id: "item", label: "Item", format: "text", sortable: true },
    { id: "status", label: "Status", format: "badge", badgeTones: { Active: "success" } },
    { id: "units", label: "Units", format: "number", sortable: true },
    { id: "amount", label: "Amount", format: "currency", currency: "USD" },
    { id: "change", label: "Change", format: "percent", signed: true },
    { id: "updated", label: "Updated", format: "date", sortable: true },
    { id: "record", label: "Record", format: "link" },
  ],
  rows: [
    {
      id: "alpha",
      item: "Item Alpha",
      status: "Active",
      units: 1240,
      amount: 18250.5,
      change: 0.124,
      updated: "2026-09-12",
      record: { label: "ACM-1001", href: "/records/1001" },
    },
    {
      id: "beta",
      item: "Item Beta",
      status: "Paused",
      units: 86,
      amount: -940,
      change: -0.031,
      updated: "2026-08-30",
      record: { label: "ACM-1002", href: "https://example.com/1002" },
    },
    {
      id: "gamma",
      item: "Item Gamma",
      status: null,
      units: null,
      amount: null,
      change: null,
      updated: null,
      record: null,
    },
  ],
};

function renderReportSpec(configInput: unknown = reportConfig, title?: string) {
  const spec: CompositionSpec<"data_table", DataTableSpec> = {
    type: "data_table",
    ...(title ? { title } : {}),
    config: validateDataTableSpec(configInput),
  };
  return render(<DataTableComposition spec={spec} />);
}

function cellsOf(row: HTMLElement) {
  return Array.from(row.querySelectorAll<HTMLElement>("th, td"));
}

function bodyRowTexts() {
  const [, body] = screen.getAllByRole("rowgroup");
  return within(body!)
    .getAllByRole("row")
    .map((row) => cellsOf(row)[0]!.textContent);
}

describe("DataTable report features", () => {
  it("names the table by its caption or outer spec title", () => {
    renderReportSpec();
    expect(screen.getByRole("table", { name: "Acme items" })).toBeTruthy();

    cleanup();
    const { caption: _caption, ...unnamed } = reportConfig;
    renderReportSpec(unnamed, "Outer report title");
    expect(screen.getByRole("table", { name: "Outer report title" })).toBeTruthy();
  });

  it("formats each column type with tabular figures and Unicode minus", () => {
    renderReportSpec();
    const alpha = screen.getByRole("row", { name: /Item Alpha/ });
    const cells = cellsOf(alpha);
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "Item Alpha",
      "Active",
      "1,240",
      "$18,250.50",
      "+12.4%",
      "Sep 12, 2026",
      "ACM-1001",
    ]);
    expect(within(cells[1]!).getByText("Active").className).toContain("color-status-success");
    expect(within(cells[5]!).getByText("Sep 12, 2026").getAttribute("dateTime")).toBe("2026-09-12");
    expect(within(cells[6]!).getByRole("link", { name: "ACM-1001" }).getAttribute("href")).toBe(
      "/records/1001",
    );

    const amount = screen.getByText("$18,250.50");
    expect(amount.className).toContain("text-right");
    expect(amount.className).toContain("tabular-nums");
    expect(screen.getByRole("columnheader", { name: "Amount" }).className).toContain("text-right");

    const beta = within(screen.getByRole("row", { name: /Item Beta/ })).getAllByRole("cell");
    expect(within(beta[0]!).getByText("Paused").className).toContain("color-text-secondary");
    expect(beta[2]!.textContent).toBe("−$940.00");
    expect(beta[3]!.textContent).toBe("−3.1%");
  });

  it("shows the null placeholder and supports table and per-column custom null labels", () => {
    renderReportSpec();
    const gamma = screen.getByRole("row", { name: /Item Gamma/ });
    expect(
      within(gamma)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(Array(6).fill("Not set"));

    cleanup();
    render(
      <DataTable
        ariaLabel="Items"
        nullLabel="None"
        columns={[
          { id: "a", label: "A", format: "text" },
          { id: "b", label: "B", format: "number", nullLabel: "Pending" },
        ]}
        rows={[{ id: "r", a: "Item Alpha", b: null }, { id: "s" }]}
      />,
    );
    expect(screen.getAllByText("Pending")).toHaveLength(2);
    expect(screen.getAllByText("None")).toHaveLength(1);
  });

  it("renders footer labels, fixed values and totals", () => {
    renderReportSpec({
      ...reportConfig,
      footer: [
        {
          id: "total",
          cells: {
            item: "Total",
            units: { aggregate: "sum" },
            amount: { aggregate: "sum" },
            change: { aggregate: "average" },
            record: { aggregate: "count" },
          },
        },
        { id: "target", cells: { item: "Target", amount: 20000 } },
      ],
    });
    const [, , foot] = screen.getAllByRole("rowgroup");
    const [total, target] = within(foot!).getAllByRole("row");
    expect(cellsOf(total!).map((cell) => cell.textContent)).toEqual([
      "Total",
      "",
      "1,326",
      "$17,310.50",
      "+4.7%",
      "",
      "2",
    ]);
    expect(within(target!).getByText("$20,000.00")).toBeTruthy();
  });

  it("sorts marked columns, reports aria-sort, sorts dates, and supports controlled sort", () => {
    renderReportSpec();
    const units = screen.getByRole("columnheader", { name: "Units" });
    expect(units.getAttribute("aria-sort")).toBe("none");
    expect(screen.getByRole("columnheader", { name: "Amount" }).hasAttribute("aria-sort")).toBe(
      false,
    );

    fireEvent.click(within(units).getByRole("button", { name: "Units" }));
    expect(units.getAttribute("aria-sort")).toBe("ascending");
    expect(bodyRowTexts()).toEqual(["Item Beta", "Item Alpha", "Item Gamma"]);
    expect(screen.getByRole("status").textContent).toBe("Sorted by Units, ascending");

    fireEvent.click(within(units).getByRole("button", { name: "Units" }));
    expect(units.getAttribute("aria-sort")).toBe("descending");
    expect(bodyRowTexts()).toEqual(["Item Alpha", "Item Beta", "Item Gamma"]);

    fireEvent.click(within(units).getByRole("button", { name: "Units" }));
    expect(units.getAttribute("aria-sort")).toBe("none");

    cleanup();
    renderReportSpec({
      ...reportConfig,
      defaultSort: { columnId: "updated", direction: "ascending" },
    });
    expect(screen.getByRole("columnheader", { name: "Updated" }).getAttribute("aria-sort")).toBe(
      "ascending",
    );
    expect(bodyRowTexts()).toEqual(["Item Beta", "Item Alpha", "Item Gamma"]);

    cleanup();
    const onSortChange = vi.fn();
    render(
      <DataTable
        ariaLabel="Items"
        sort={null}
        onSortChange={onSortChange}
        columns={[{ id: "a", label: "Name", format: "text", sortable: true }]}
        rows={[
          { id: "1", a: "Item Beta" },
          { id: "2", a: "Item Alpha" },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(onSortChange).toHaveBeenCalledWith({ columnId: "a", direction: "ascending" });
    expect(bodyRowTexts()).toEqual(["Item Beta", "Item Alpha"]);
  });

  it("shows rich empty state under headers and marks density and sticky options", () => {
    renderReportSpec({ ...reportConfig, rows: [], emptyTitle: "No items yet" });
    expect(screen.getByRole("heading", { name: "No items yet" })).toBeTruthy();
    expect(screen.getAllByRole("columnheader")).toHaveLength(7);

    cleanup();
    const { container } = renderReportSpec({
      ...reportConfig,
      density: "compact",
      stickyHeader: true,
      stickyFirstColumn: true,
    });
    expect(container.querySelector("[data-density='compact']")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Item" }).className).toContain("sticky");
    expect(screen.getByRole("rowheader", { name: "Item Alpha" }).className).toContain("left-0");
  });

  it("rebinds overflow measurement across empty -> populated -> empty -> populated transitions", () => {
    const observed: Element[] = [];
    const disconnected = vi.fn();
    let triggerResize: (() => void) | undefined;
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        triggerResize = () => this.callback([], this as unknown as ResizeObserver);
      }
      observe(target: Element) {
        observed.push(target);
      }
      unobserve() {}
      disconnect() {
        disconnected();
      }
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    try {
      const { rerender } = render(
        <DataTable ariaLabel="Wide" columns={[{ id: "name", label: "Name" }]} rows={[]} />,
      );
      expect(observed).toHaveLength(0);

      rerender(
        <DataTable
          ariaLabel="Wide"
          columns={[{ id: "name", label: "Name" }]}
          rows={[{ id: "a", name: "Item Alpha" }]}
        />,
      );
      const scrollBox = screen.getByRole("table", { name: "Wide" }).parentElement!;
      expect(observed).toContain(scrollBox);
      Object.defineProperty(scrollBox, "scrollWidth", { configurable: true, value: 800 });
      Object.defineProperty(scrollBox, "clientWidth", { configurable: true, value: 300 });
      act(() => {
        triggerResize?.();
      });
      expect(screen.getByRole("region", { name: "Wide" })).toHaveAttribute("tabindex", "0");

      rerender(<DataTable ariaLabel="Wide" columns={[{ id: "name", label: "Name" }]} rows={[]} />);
      expect(disconnected).toHaveBeenCalledTimes(1);

      observed.length = 0;
      rerender(
        <DataTable
          ariaLabel="Wide"
          columns={[{ id: "name", label: "Name" }]}
          rows={[{ id: "b", name: "Item Beta" }]}
        />,
      );
      const nextScrollBox = screen.getByRole("table", { name: "Wide" }).parentElement!;
      expect(observed).toContain(nextScrollBox);
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });

  it("keeps row keys unambiguous and preserves cell state when duplicate ids are sorted", () => {
    function StatefulCell(props: { label: string }) {
      const [tagged, setTagged] = useState(false);
      return (
        <button type="button" onClick={() => setTagged(true)}>
          {props.label}
          {tagged ? " (tagged)" : ""}
        </button>
      );
    }

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <DataTable
          ariaLabel="Ambiguous ids"
          columns={[
            {
              id: "item",
              label: "Item",
              format: "text",
              sortable: true,
              renderCell: (value) => <StatefulCell label={String(value)} />,
            },
            { id: "units", label: "Units", format: "number", sortable: true },
          ]}
          rows={[
            { id: "a", item: "First", units: 2 },
            { id: "a", item: "Second", units: 1 },
            { id: "a:1", item: "Third", units: 3 },
          ]}
        />,
      );
      expect(bodyRowTexts()).toEqual(["First", "Second", "Third"]);
      fireEvent.click(screen.getByRole("button", { name: "First" }));
      expect(bodyRowTexts()).toEqual(["First (tagged)", "Second", "Third"]);
      fireEvent.click(screen.getByRole("button", { name: "Units" }));
      expect(bodyRowTexts()).toEqual(["Second", "First (tagged)", "Third"]);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});

const operationalRows = [
  { id: "row-a", values: { name: "Alpha", count: -2.5, active: true } },
  { id: "row-b", values: { name: "Beta", count: 1.25, active: false } },
];

function TableHarness(props: {
  onAction?: (id: string) => void;
  initialFilters?: DataTableFilter[];
  filteringMode?: "local" | "manual";
  selectionDisabled?: boolean;
  searchableColumnIds?: readonly string[];
}) {
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);
  const [sort, setSort] = useState<DataTableSort | null>(null);
  const [filters, setFilters] = useState<DataTableFilter[]>(props.initialFilters ?? []);
  const [visibleColumnIds, setVisibleColumnIds] = useState(["name", "count", "active"]);
  const [query, setQuery] = useState("");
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
      {...(props.selectionDisabled
        ? { selectedRowIds: undefined, onSelectedRowIdsChange: undefined }
        : { selectedRowIds, onSelectedRowIdsChange: setSelectedRowIds })}
      sort={sort}
      onSortChange={setSort}
      filters={filters}
      onFiltersChange={setFilters}
      visibleColumnIds={visibleColumnIds}
      onVisibleColumnIdsChange={setVisibleColumnIds}
      filteringMode={props.filteringMode}
      search={{ value: query, onChange: setQuery }}
      searchableColumnIds={props.searchableColumnIds}
      actions={[{ id: "open", label: "Open", onSelect: (row) => props.onAction?.(row.id) }]}
    />
  );
}

async function applyTextFilter(user: ReturnType<typeof userEvent.setup>, value: string) {
  await user.click(screen.getByRole("button", { name: "Add filter" }));
  await user.click(screen.getByRole("button", { name: "Name" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Filter mode" }), "Condition");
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

  it("omits the selection column while keeping table controls and row actions", async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(<TableHarness selectionDisabled onAction={onAction} />);
    const table = screen.getByRole("table");
    expect(within(table).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(table).getAllByRole("columnheader")).toHaveLength(4);
    expect(within(table).getAllByRole("cell")).toHaveLength(8);

    await user.click(screen.getByLabelText("Sort by Count"));
    await user.click(screen.getByLabelText("Sort by Count"));
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Beta");
    await applyTextFilter(user, "alp");
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
    await user.click(screen.getByText("Columns"));
    await user.click(screen.getByLabelText("Count"));
    expect(screen.queryByRole("columnheader", { name: /Count/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open row row-a" }));
    expect(onAction).toHaveBeenCalledWith("row-a");
  });

  it("searches only named columns, combines conditions, and selects only displayed rows", async () => {
    const user = userEvent.setup();
    render(<TableHarness searchableColumnIds={["name", "active"]} />);
    const search = screen.getByRole("searchbox", { name: "Search table" });
    await user.click(screen.getByLabelText("Select row row-b"));
    await user.type(search, "  ALp  ");
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
    const selectAll = screen.getByLabelText("Select all displayed rows");
    await user.click(selectAll);
    expect(screen.getByLabelText("Select row row-a")).toBeChecked();
    await user.click(selectAll);
    expect(screen.getByLabelText("Select row row-a")).not.toBeChecked();
    await user.clear(search);
    expect(screen.getByLabelText("Select row row-b")).toBeChecked();
    await user.type(search, "false");
    expect(screen.getByText("Beta")).toBeInTheDocument();
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "a");
    await user.click(screen.getByLabelText("Sort by Count"));
    await user.click(screen.getByLabelText("Sort by Count"));
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Beta");
    await user.clear(search);

    await applyTextFilter(user, "alp");
    await user.type(search, "2.5");
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    await user.clear(search);
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
  });

  it("leaves search to the host unless local searchable columns are provided", async () => {
    const user = userEvent.setup();
    render(<TableHarness />);
    await user.type(screen.getByRole("searchbox", { name: "Search table" }), "missing");
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Beta")).toBeInTheDocument();
  });

  it("applies a staged boolean filter", async () => {
    const user = userEvent.setup();
    render(<TableHarness />);
    await user.click(screen.getByRole("button", { name: "Add filter" }));
    await user.click(screen.getByRole("button", { name: "Active" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Filter mode" }), "Condition");
    await user.selectOptions(screen.getByRole("combobox", { name: "Active value" }), "Yes");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
  });

  it("bypasses local filtering, sorting, and search in manual mode", async () => {
    const user = userEvent.setup();
    render(
      <TableHarness
        filteringMode="manual"
        searchableColumnIds={["name"]}
        initialFilters={[{ columnId: "name", operator: "equals", value: "missing" }]}
      />,
    );
    await user.type(screen.getByRole("searchbox", { name: "Search table" }), "missing");
    await user.click(screen.getByLabelText("Sort by Count"));
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("Alpha");
    expect(screen.getByText("Beta")).toBeInTheDocument();
    expect(
      screen.getByText(
        "The host supplies filtered and sorted rows when manual filtering is active.",
      ),
    ).toBeInTheDocument();
  });

  it("sorts and filters decimal strings exactly while formatting only their labels", async () => {
    const user = userEvent.setup();
    const onFiltersChange = vi.fn();
    const amount = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 3,
    });
    const rows = [
      { id: "high", values: { code: "001", amount: "9007199254740992.002" } },
      { id: "low", values: { code: "1", amount: "900000" } },
      { id: "mid", values: { code: "010", amount: "10000000" } },
      { id: "neighbor", values: { code: "002", amount: "9007199254740992.001" } },
    ];
    function DecimalTable(props: { initialFilters?: DataTableFilter[] }) {
      const [filters, setFilters] = useState(props.initialFilters ?? []);
      const [sort, setSort] = useState<DataTableSort | null>(null);
      return (
        <OperationalDataTable
          ariaLabel="Inventory"
          columns={[
            { id: "code", label: "Code", filterType: "text", sortable: true },
            {
              id: "amount",
              label: "Amount",
              filterType: "decimal",
              sortable: true,
              formatFilterValue: amount.format,
            },
          ]}
          rows={rows}
          visibleColumnIds={["code", "amount"]}
          onVisibleColumnIdsChange={() => {}}
          sort={sort}
          onSortChange={setSort}
          filters={filters}
          onFiltersChange={(next) => {
            onFiltersChange(next);
            setFilters(next);
          }}
        />
      );
    }
    const { rerender } = render(<DecimalTable />);
    await user.click(screen.getByLabelText("Sort by Amount"));
    expect(
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => within(row).getAllByRole("cell")[1]?.textContent),
    ).toEqual(["900000", "10000000", "9007199254740992.001", "9007199254740992.002"]);

    await user.click(screen.getByRole("button", { name: "Add filter" }));
    await user.click(screen.getByRole("button", { name: "Amount" }));
    await user.click(screen.getByRole("checkbox", { name: "$900,000.00" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(onFiltersChange).toHaveBeenLastCalledWith([
      { columnId: "amount", operator: "in", value: ["900000"] },
    ]);
    expect(screen.getByRole("button", { name: "Amount is $900,000.00" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Amount is $900,000.00" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Filter mode" }), "Condition");
    await user.selectOptions(screen.getByLabelText("Amount operator"), "greater_than");
    const threshold = screen.getByLabelText("Amount value");
    await user.clear(threshold);
    await user.type(threshold, "9007199254740992.001");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(onFiltersChange).toHaveBeenLastCalledWith([
      { columnId: "amount", operator: "greater_than", value: "9007199254740992.001" },
    ]);
    expect(screen.getByRole("cell", { name: "9007199254740992.002" })).toBeInTheDocument();
    expect(screen.queryByRole("cell", { name: "9007199254740992.001" })).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Amount is greater than $9,007,199,254,740,992.001" }),
    ).toBeInTheDocument();

    rerender(
      <DecimalTable
        key="text"
        initialFilters={[{ columnId: "code", operator: "equals", value: "001" }]}
      />,
    );
    expect(screen.getByRole("cell", { name: "001" })).toBeInTheDocument();
    expect(screen.queryByRole("cell", { name: "1" })).not.toBeInTheDocument();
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

it("uses the same empty label for overrides and renderers without losing deliberate blanks", () => {
  const cells = {
    missing: null,
    absent: undefined,
    empty: "",
    zero: 0,
    link: <a href="/detail">Detail</a>,
    blank: <></>,
  };
  const rows = [...Object.keys(cells), "default"].map((id) => ({
    id,
    supplied: "Original",
    rendered: "Original",
  }));
  render(
    <DataTable
      rows={rows}
      nullLabel="Unknown"
      columns={[
        { id: "supplied", label: "Supplied" },
        {
          id: "rendered",
          label: "Rendered",
          renderCell: (value, row) =>
            row.id === "default" ? String(value) : cells[row.id as keyof typeof cells],
        },
      ]}
      cells={Object.fromEntries(Object.entries(cells).map(([id, supplied]) => [id, { supplied }]))}
    />,
  );
  const expected = ["Unknown", "Unknown", "Unknown", "0", "Detail", "", "Original"];
  expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(
    expected.flatMap((text) => [text, text]),
  );
  expect(screen.getAllByRole("link", { name: "Detail" })).toHaveLength(2);
});

it("reports the whole keyed row without enabling selection or losing keyboard focus", () => {
  const hover = vi.fn();
  const rows = [
    { code: "a", name: "Alpha" },
    { code: "b", name: "Beta" },
  ];
  const table = (data: typeof rows) => (
    <DataTable
      ariaLabel="Topics"
      rows={data}
      getRowId={(row) => row.code}
      onRowHover={hover}
      columns={[
        { id: "name", label: "Name", renderCell: (_, row) => <a href="#detail">{row.name}</a> },
        { id: "code", label: "Code", renderCell: (_, row) => <button>{row.code}</button> },
      ]}
    />
  );
  const { rerender } = render(table(rows));
  expect(screen.queryByRole("button", { name: /Select record/ })).toBeNull();
  const link = screen.getByText("Alpha");
  const button = screen.getByText("a");
  const other = screen.getByText("Beta");
  act(() => link.focus());
  act(() => button.focus());
  expect(hover.mock.calls).toEqual([["a", rows[0]]]);
  fireEvent.pointerOver(other.closest("td")!);
  const refreshed = { code: "a", name: "New Alpha" };
  rerender(table([refreshed, rows[1]!]));
  fireEvent.pointerOut(other.closest("td")!);
  expect(hover.mock.calls.slice(1)).toEqual([
    ["b", rows[1]],
    ["a", refreshed],
  ]);
  const cell = button.closest("td")!;
  rerender(
    <DataTable
      ariaLabel="Topics"
      rows={[refreshed]}
      getRowId={(row) => row.code}
      columns={[
        { id: "name", label: "Name" },
        { id: "code", label: "Code" },
      ]}
      onRowHover={hover}
    />,
  );
  expect(cell).toBeInTheDocument();
  expect(hover).toHaveBeenLastCalledWith(null, null);
  fireEvent.pointerOver(cell);
  expect(hover).toHaveBeenLastCalledWith("a", refreshed);
  rerender(
    <DataTable
      ariaLabel="Topics"
      rows={[refreshed]}
      getRowId={(row) => row.code}
      columns={config.columns}
      isGroupRow={() => true}
      onRowHover={hover}
    />,
  );
  expect(hover).toHaveBeenLastCalledWith(null, null);
});

it("highlights only detail rows and clears on group collapse", () => {
  const onRowHover = vi.fn();
  const onRowSelect = vi.fn();
  render(
    <DataTable
      ariaLabel="Topics"
      columns={config.columns}
      rows={config.rows}
      groupBy={() => ({ id: "all", label: "Everyone" })}
      onRowHover={onRowHover}
      onRowSelect={onRowSelect}
    />,
  );
  const group = screen.getByRole("button", { name: /Everyone/ });
  fireEvent.pointerOver(group);
  expect(onRowHover).not.toHaveBeenCalled();
  fireEvent.pointerOver(screen.getByText("Item Beta"));
  expect(onRowHover).toHaveBeenCalledWith("b", config.rows[1]);
  expect(onRowSelect).not.toHaveBeenCalled();
  fireEvent.click(group);
  expect(onRowHover).toHaveBeenLastCalledWith(null, null);
});

it("clears a linked chart when the highlighted table unmounts", () => {
  const initial = vi.fn();
  const latest = vi.fn();
  const { rerender, unmount } = render(<DataTable {...config} onRowHover={initial} />);
  fireEvent.pointerOver(screen.getByText("Item Alpha"));
  rerender(<DataTable {...config} onRowHover={latest} />);
  expect(initial.mock.calls).toEqual([["a", config.rows[0]]]);
  expect(latest).not.toHaveBeenCalled();
  unmount();
  expect(latest.mock.calls).toEqual([[null, null]]);
});

it("sorts groups by calculated ratios or standard totals while keeping missing values last", () => {
  const rows = [
    { id: "0", team: "Empty", won: 0, total: 0, rate: null },
    { id: "1", team: "Small", won: 1, total: 1, rate: 1 },
    { id: "2", team: "Large", won: 5, total: 10, rate: 0.5 },
    { id: "3", team: "Large", won: 1, total: 2, rate: 0.5 },
    { id: "4", team: "Large", won: 1, total: 1, rate: 1 },
    { id: "5", team: "Large", won: 7, total: 13, rate: 7 / 13 },
  ];
  render(
    <DataTable
      columns={[
        { id: "team", label: "Team", sortable: true },
        { id: "won", label: "Wins", sortable: true },
        { id: "rate", label: "Rate", format: "percent", decimals: 1, sortable: true },
      ]}
      rows={rows}
      groupBy="team"
      isGroupRow={(row) => row.id === "5"}
      sortGroupsBySubtotal
      groupAggregates={(details) => {
        const total = details.reduce((n, r) => n + r.total, 0);
        return {
          won: { aggregate: "sum" },
          rate: total ? details.reduce((n, r) => n + r.won, 0) / total : null,
        };
      }}
    />,
  );
  const order = () =>
    screen
      .getAllByRole("button", { name: /rows?\)/ })
      .map((cell) => cell.textContent?.split(" ")[0]);
  const large = screen.getByRole("button", { name: "Large (3 rows)" });
  expect(large.closest("tr")).toHaveTextContent("53.8%");
  expect(order()).toEqual(["Empty", "Small", "Large"]);
  fireEvent.click(large);
  const rate = screen.getByRole("button", { name: "Rate" });
  fireEvent.click(rate);
  expect(order()).toEqual(["Large", "Small", "Empty"]);
  fireEvent.click(rate);
  expect(order()).toEqual(["Small", "Large", "Empty"]);
  expect(large).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(screen.getByRole("button", { name: "Wins" }));
  expect(order()).toEqual(["Empty", "Small", "Large"]);
  expect(screen.getByText("Sorted groups and rows by Wins, ascending")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Team" }));
  expect(order()).toEqual(["Empty", "Small", "Large"]);
  expect(screen.getByText("Sorted within groups by Team, ascending")).toBeInTheDocument();
  expect(large.closest("tr")).toHaveTextContent("53.8%");
});

it("sorts numeric subtotals before labels and undefined ratios in either direction", () => {
  const rows = ["Label", "Loss", "Zero visits", "Gain"].map((team, i) => ({
    id: team,
    team,
    result: ["N/A", -2, NaN, 1][i]!,
  }));
  render(
    <DataTable
      columns={[
        { id: "team", label: "Team" },
        { id: "rate", label: "Rate", sortable: true },
      ]}
      rows={rows}
      groupBy="team"
      sortGroupsBySubtotal
      groupAggregates={([row]) => ({ rate: row!.result })}
    />,
  );
  const order = () =>
    screen.getAllByRole("button", { name: /\(1 row\)/ }).map((b) => b.textContent);
  const sort = screen.getByRole("button", { name: "Rate" });
  fireEvent.click(sort);
  expect(order()).toEqual(["Loss (1 row)", "Gain (1 row)", "Label (1 row)", "Zero visits (1 row)"]);
  fireEvent.click(sort);
  expect(order()).toEqual(["Gain (1 row)", "Loss (1 row)", "Label (1 row)", "Zero visits (1 row)"]);
  expect(screen.queryByText("NaN")).not.toBeInTheDocument();
});
