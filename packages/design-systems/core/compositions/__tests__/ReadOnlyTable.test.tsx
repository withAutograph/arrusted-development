import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { ReadOnlyTable, ReadOnlyTableComposition } from "../ReadOnlyTable";
import { validateReadOnlyTableSpec } from "../ReadOnlyTable.validation";
import { CompositionRegistry, type CompositionSpec } from "../spec";

const baseConfig = {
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
      values: {
        item: "Item Alpha",
        status: "Active",
        units: 1240,
        amount: 18250.5,
        change: 0.124,
        updated: "2026-09-12",
        record: { label: "ACM-1001", href: "/records/1001" },
      },
    },
    {
      id: "beta",
      values: {
        item: "Item Beta",
        status: "Paused",
        units: 86,
        amount: -940,
        change: -0.031,
        updated: "2026-08-30",
        record: { label: "ACM-1002", href: "https://example.com/1002" },
      },
    },
    {
      id: "gamma",
      values: {
        item: "Item Gamma",
        status: null,
        units: null,
        amount: null,
        change: null,
        updated: null,
        record: null,
      },
    },
  ],
};

function withColumns(columns: unknown[]) {
  return { ...baseConfig, columns, rows: [] };
}

function renderSpec(config: unknown = baseConfig) {
  const spec: CompositionSpec<"read_only_table", ReturnType<typeof validateReadOnlyTableSpec>> = {
    type: "read_only_table",
    config: validateReadOnlyTableSpec(config),
  };
  return render(<ReadOnlyTableComposition spec={spec} />);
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

describe("validateReadOnlyTableSpec", () => {
  it("fills defaults for a valid spec", () => {
    const spec = validateReadOnlyTableSpec(baseConfig);
    expect(spec).toMatchObject({
      density: "regular",
      stickyHeader: false,
      stickyFirstColumn: false,
      nullLabel: "Not set",
    });
    expect(spec.rows[2]!.values.status).toBeNull();
  });

  it("requires a caption or an aria label", () => {
    const { caption: _caption, ...rest } = baseConfig;
    expect(() => validateReadOnlyTableSpec(rest)).toThrow("needs a caption or an ariaLabel");
    expect(validateReadOnlyTableSpec({ ...rest, ariaLabel: "Items" }).ariaLabel).toBe("Items");
  });

  it("rejects duplicate column ids and duplicate row ids", () => {
    expect(() =>
      validateReadOnlyTableSpec(
        withColumns([
          { id: "a", label: "A", format: "text" },
          { id: "a", label: "B", format: "number" },
        ]),
      ),
    ).toThrow("columns contains duplicate id: a");
    expect(() =>
      validateReadOnlyTableSpec({
        ...baseConfig,
        rows: [
          { id: "x", values: {} },
          { id: "x", values: {} },
        ],
      }),
    ).toThrow("rows contains duplicate id: x");
  });

  it("rejects an unknown format", () => {
    expect(() =>
      validateReadOnlyTableSpec(withColumns([{ id: "a", label: "A", format: "sparkline" }])),
    ).toThrow("columns[0].format must be one of");
  });

  it("rejects unsafe links", () => {
    for (const href of [
      "javascript:alert(1)",
      "//evil.example",
      "/\\evil.example",
      "\\evil.example",
      " /records/1",
      "/records/1 ",
      "/records/1\nnext",
      "https://example.com\\evil",
      "http://example.com",
      "data:x",
    ]) {
      expect(() =>
        validateReadOnlyTableSpec({
          ...baseConfig,
          rows: [{ id: "r", values: { record: { label: "Go", href } } }],
        }),
      ).toThrow("relative path or an https URL");
    }
    for (const href of ["/a", "#b", "?c=1", "https://example.com"]) {
      expect(
        validateReadOnlyTableSpec({
          ...baseConfig,
          rows: [{ id: "r", values: { record: { label: "Go", href } } }],
        }).rows[0]!.values.record,
      ).toEqual({ label: "Go", href });
    }
  });

  it("rejects a missing or unknown currency code", () => {
    expect(() =>
      validateReadOnlyTableSpec(withColumns([{ id: "a", label: "A", format: "currency" }])),
    ).toThrow("ISO 4217");
    for (const currency of ["usd", "US", "ZZZ", "DOLLARS"]) {
      expect(() =>
        validateReadOnlyTableSpec(
          withColumns([{ id: "a", label: "A", format: "currency", currency }]),
        ),
      ).toThrow("ISO 4217");
    }
    expect(() =>
      validateReadOnlyTableSpec(
        withColumns([{ id: "a", label: "A", format: "number", currency: "USD" }]),
      ),
    ).toThrow("applies only to currency columns");
  });

  it("rejects cells that do not match the column format", () => {
    expect(() =>
      validateReadOnlyTableSpec({ ...baseConfig, rows: [{ id: "r", values: { units: "12" } }] }),
    ).toThrow("rows[0].values.units must be a finite number or null");
    expect(() =>
      validateReadOnlyTableSpec({
        ...baseConfig,
        rows: [{ id: "r", values: { updated: "next week" } }],
      }),
    ).toThrow("ISO date string");
    for (const badDate of ["2026-02-31", "2026-02-29", "2026-04-31", "2026-02-31T10:00:00Z"]) {
      expect(() =>
        validateReadOnlyTableSpec({
          ...baseConfig,
          rows: [{ id: "r", values: { updated: badDate } }],
        }),
      ).toThrow("ISO date string");
    }
    expect(
      validateReadOnlyTableSpec({
        ...baseConfig,
        rows: [{ id: "r", values: { updated: "2028-02-29" } }],
      }).rows[0]!.values.updated,
    ).toBe("2028-02-29");
    expect(() =>
      validateReadOnlyTableSpec({ ...baseConfig, rows: [{ id: "r", values: { nope: 1 } }] }),
    ).toThrow("unknown column: nope");
  });

  it("checks footer cells and the default sort", () => {
    expect(() =>
      validateReadOnlyTableSpec({
        ...baseConfig,
        footer: [{ id: "t", cells: { item: { aggregate: "sum" } } }],
      }),
    ).toThrow("needs a number, currency or percent column");
    expect(() =>
      validateReadOnlyTableSpec({
        ...baseConfig,
        defaultSort: { columnId: "amount", direction: "ascending" },
      }),
    ).toThrow("not sortable: amount");
  });
});

describe("read_only_table trust limits", () => {
  const registry = new CompositionRegistry();
  registry.register({
    type: "read_only_table",
    description: "test",
    validate: validateReadOnlyTableSpec,
    render: ({ spec }) => (
      <ReadOnlyTableComposition
        spec={
          spec as CompositionSpec<"read_only_table", ReturnType<typeof validateReadOnlyTableSpec>>
        }
      />
    ),
  });

  it("accepts a spec inside the agent limits", () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({
      id: `r${index}`,
      values: { item: `Item ${index}` },
    }));
    expect(() =>
      registry.render({ type: "read_only_table", config: { ...baseConfig, rows } }, "agent"),
    ).not.toThrow();
  });

  it("allows an outer spec title to name the table and rejects specs with no name at all", () => {
    const { caption: _caption, ...unnamedConfig } = baseConfig;
    const node = registry.render(
      { type: "read_only_table", title: "Outer report title", config: unnamedConfig },
      "agent",
    );
    render(<>{node}</>);
    expect(screen.getByRole("table", { name: "Outer report title" })).toBeTruthy();

    expect(() =>
      registry.render({ type: "read_only_table", config: unnamedConfig }, "agent"),
    ).toThrow("needs a caption or an ariaLabel");
  });

  it("rejects too many rows, long strings and deep values for agent specs", () => {
    const rows = Array.from({ length: 101 }, (_, index) => ({ id: `r${index}`, values: {} }));
    expect(() =>
      registry.render({ type: "read_only_table", config: { ...baseConfig, rows } }, "agent"),
    ).toThrow("maximum array length");
    expect(() =>
      registry.render(
        { type: "read_only_table", config: { ...baseConfig, caption: "x".repeat(10_001) } },
        "agent",
      ),
    ).toThrow("maximum string length");
    const deep = { a: { b: { c: { d: { e: { f: { g: {} } } } } } } };
    expect(() =>
      registry.render(
        { type: "read_only_table", config: { ...baseConfig, rows: [{ id: "r", values: deep }] } },
        "agent",
      ),
    ).toThrow("maximum composition depth");
  });
});

describe("ReadOnlyTable rendering", () => {
  it("names the table by its caption", () => {
    renderSpec();
    expect(screen.getByRole("table", { name: "Acme items" })).toBeTruthy();
  });

  it("formats each column type", () => {
    renderSpec();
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

    const beta = within(screen.getByRole("row", { name: /Item Beta/ })).getAllByRole("cell");
    expect(within(beta[0]!).getByText("Paused").className).toContain("color-text-secondary");
    expect(beta[2]!.textContent).toBe("−$940.00");
    expect(beta[3]!.textContent).toBe("−3.1%");
  });

  it("right-aligns numbers with tabular figures", () => {
    renderSpec();
    const amount = screen.getByText("$18,250.50");
    expect(amount.className).toContain("text-right");
    expect(amount.className).toContain("tabular-nums");
    expect(screen.getByRole("columnheader", { name: "Amount" }).className).toContain("text-right");
  });

  it("shows the null placeholder and never leaves a blank cell", () => {
    renderSpec();
    const gamma = screen.getByRole("row", { name: /Item Gamma/ });
    const cells = within(gamma).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual(Array(6).fill("Not set"));
  });

  it("uses a custom null label per table and per column", () => {
    render(
      <ReadOnlyTable
        ariaLabel="Items"
        nullLabel="None"
        columns={[
          { id: "a", label: "A", format: "text" },
          { id: "b", label: "B", format: "number", nullLabel: "Pending" },
        ]}
        rows={[
          { id: "r", values: { a: "Item Alpha", b: null } },
          { id: "s", values: {} },
        ]}
      />,
    );
    expect(screen.getAllByText("Pending")).toHaveLength(2);
    expect(screen.getAllByText("None")).toHaveLength(1);
  });

  it("renders footer labels, fixed values and totals", () => {
    renderSpec({
      ...baseConfig,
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

  it("sorts marked columns and reports it with aria-sort", () => {
    renderSpec();
    const units = screen.getByRole("columnheader", { name: "Units" });
    expect(units.getAttribute("aria-sort")).toBe("none");
    expect(screen.getByRole("columnheader", { name: "Amount" }).hasAttribute("aria-sort")).toBe(
      false,
    );
    expect(
      within(screen.getByRole("columnheader", { name: "Amount" })).queryByRole("button"),
    ).toBeNull();

    fireEvent.click(within(units).getByRole("button", { name: "Units" }));
    expect(units.getAttribute("aria-sort")).toBe("ascending");
    expect(bodyRowTexts()).toEqual(["Item Beta", "Item Alpha", "Item Gamma"]);
    expect(screen.getByRole("status").textContent).toBe("Sorted by Units, ascending");

    fireEvent.click(within(units).getByRole("button", { name: "Units" }));
    expect(units.getAttribute("aria-sort")).toBe("descending");
    // Empty values stay last in both directions.
    expect(bodyRowTexts()).toEqual(["Item Alpha", "Item Beta", "Item Gamma"]);

    fireEvent.click(within(units).getByRole("button", { name: "Units" }));
    expect(units.getAttribute("aria-sort")).toBe("none");
    expect(bodyRowTexts()).toEqual(["Item Alpha", "Item Beta", "Item Gamma"]);
  });

  it("sorts dates by time and honours a default sort", () => {
    renderSpec({ ...baseConfig, defaultSort: { columnId: "updated", direction: "ascending" } });
    expect(screen.getByRole("columnheader", { name: "Updated" }).getAttribute("aria-sort")).toBe(
      "ascending",
    );
    expect(bodyRowTexts()).toEqual(["Item Beta", "Item Alpha", "Item Gamma"]);
  });

  it("supports a controlled sort", () => {
    const onSortChange = vi.fn();
    render(
      <ReadOnlyTable
        ariaLabel="Items"
        sort={null}
        onSortChange={onSortChange}
        columns={[{ id: "a", label: "Name", format: "text", sortable: true }]}
        rows={[
          { id: "1", values: { a: "Item Beta" } },
          { id: "2", values: { a: "Item Alpha" } },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(onSortChange).toHaveBeenCalledWith({ columnId: "a", direction: "ascending" });
    expect(bodyRowTexts()).toEqual(["Item Beta", "Item Alpha"]);
  });

  it("shows the empty state under the headers", () => {
    renderSpec({ ...baseConfig, rows: [], emptyTitle: "No items yet" });
    expect(screen.getByRole("heading", { name: "No items yet" })).toBeTruthy();
    expect(screen.getAllByRole("columnheader")).toHaveLength(7);
  });

  it("marks density and sticky options", () => {
    const { container } = renderSpec({
      ...baseConfig,
      density: "compact",
      stickyHeader: true,
      stickyFirstColumn: true,
    });
    expect(container.querySelector("[data-density='compact']")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Item" }).className).toContain("sticky");
    expect(screen.getByRole("rowheader", { name: "Item Alpha" }).className).toContain("left-0");
  });
});
