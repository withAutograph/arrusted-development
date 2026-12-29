import { describe, expect, it } from "vite-plus/test";

import {
  aggregateNumber,
  buildGroupedGridAutoGroupColumnDef,
  buildGroupedGridColumnDefs,
  columnFractionDigits,
  countTopLevelGroups,
  createGroupedGridFormatter,
  GROUPED_GRID_EMPTY_VALUE,
} from "../grouped-grid-columns";
import { groupedGridRowClass } from "../GroupedGrid";
import { validateGroupedGridSpec } from "../grouped-grid.validation";

const spec = validateGroupedGridSpec({
  columns: [
    { id: "region", label: "Region", format: "text" },
    { id: "group", label: "Group", format: "text" },
    { id: "amount", label: "Amount", format: "currency", aggregate: "sum" },
    { id: "score", label: "Score", format: "number", aggregate: "average" },
    { id: "share", label: "Share", format: "percent", aggregate: "max" },
    { id: "entries", label: "Entries", format: "number", aggregate: "count" },
    { id: "start", label: "Start", format: "date" },
  ],
  rows: [
    {
      region: "North",
      group: "Group A",
      amount: 1200,
      score: 3.5,
      share: 0.125,
      entries: 2,
      start: "2026-01-31",
    },
    { region: "North", group: "Group B", amount: 800, score: 4.25, share: 0.2, entries: 3 },
    { region: "South", group: "Group A", amount: 950, score: null, share: 0.05, entries: 1 },
  ],
  groupBy: ["region", "group"],
});

type FormatterFn = (params: {
  value: unknown;
  node?: { group?: boolean; footer?: boolean };
}) => string;

function def(id: string) {
  const found = buildGroupedGridColumnDefs(spec).find((column) => column.colId === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
}

describe("buildGroupedGridColumnDefs", () => {
  it("hands AG Grid just the selected pivot dimension and preserves the aggregate", () => {
    const pivot = buildGroupedGridColumnDefs({ ...spec, groupBy: ["region"], pivotBy: "group" });
    expect(pivot.filter((column) => column.pivot).map((column) => column.field)).toEqual(["group"]);
    expect(pivot.find((column) => column.field === "amount")?.aggFunc).toBe("sum");
    expect(buildGroupedGridColumnDefs(spec).some((column) => column.pivot)).toBe(false);
  });

  it("marks groupBy columns as hidden row groups in groupBy order", () => {
    const defs = buildGroupedGridColumnDefs({ ...spec, groupBy: ["group", "region"] });
    const region = defs.find((column) => column.colId === "region");
    const group = defs.find((column) => column.colId === "group");
    expect(group).toMatchObject({ rowGroup: true, rowGroupIndex: 0, hide: true });
    expect(region).toMatchObject({ rowGroup: true, rowGroupIndex: 1, hide: true });
    expect(defs.find((column) => column.colId === "amount")?.rowGroup).toBeUndefined();
  });

  it("maps each aggregate to an AG Grid aggFunc and names non-sum aggregates in the header", () => {
    expect(def("amount")).toMatchObject({ aggFunc: "sum", headerName: "Amount" });
    expect(def("score")).toMatchObject({ aggFunc: "avg", headerName: "Score (avg)" });
    expect(def("share")).toMatchObject({ aggFunc: "max", headerName: "Share (max)" });
    expect(def("entries")).toMatchObject({ aggFunc: "count", headerName: "Entries (count)" });
    expect(def("region").aggFunc).toBeUndefined();
    expect(def("score").headerTooltip).toMatch(/average/);
  });

  it("right-aligns numeric columns with tabular figures and disables AG Grid type inference on text columns", () => {
    expect(def("amount").cellClass).toEqual(["ag-right-aligned-cell", "grouped-grid-number"]);
    expect(def("amount").headerClass).toEqual(["ag-right-aligned-header", "grouped-grid-number"]);
    expect(def("region").cellClass).toBeUndefined();
    expect(def("region").cellDataType).toBe(false);
  });

  it("formats leaf values, aggregate objects and blanks", () => {
    const amount = def("amount").valueFormatter as FormatterFn;
    expect(amount({ value: 1200, node: {} })).toBe("$1,200");
    expect(amount({ value: 2000, node: { group: true } })).toBe("$2,000");
    expect(amount({ value: null, node: {} })).toBe(GROUPED_GRID_EMPTY_VALUE);
    expect(amount({ value: null, node: { group: true } })).toBe("");

    const score = def("score").valueFormatter as FormatterFn;
    expect(score({ value: { value: 3.875, count: 2 }, node: { group: true } })).toBe("3.88");
    expect(score({ value: 3.5, node: {} })).toBe("3.50");

    const share = def("share").valueFormatter as FormatterFn;
    expect(share({ value: 0.125, node: {} })).toBe("12.5%");

    const entries = def("entries").valueFormatter as FormatterFn;
    expect(entries({ value: { value: 3 }, node: { group: true } })).toBe("3");

    const start = def("start").valueFormatter as FormatterFn;
    expect(start({ value: "2026-01-31", node: {} })).toBe("Jan 31, 2026");
    expect(start({ value: "2026-01-31T23:30:00Z", node: {} })).toBe("Jan 31, 2026");
    expect(start({ value: null, node: {} })).toBe(GROUPED_GRID_EMPTY_VALUE);
  });

  it("marks empty leaf cells for muted styling, not empty group cells", () => {
    const rule = def("score").cellClassRules?.["grouped-grid-empty"] as (
      params: unknown,
    ) => boolean;
    expect(rule({ value: null, node: { group: false } })).toBe(true);
    expect(rule({ value: null, node: { group: true } })).toBe(false);
    expect(rule({ value: 3, node: { group: false } })).toBe(false);
  });
});

describe("group column and helpers", () => {
  it("labels the group column from the groupBy labels unless the spec names it", () => {
    expect(buildGroupedGridAutoGroupColumnDef(spec).headerName).toBe("Region / Group");
    expect(
      buildGroupedGridAutoGroupColumnDef({ ...spec, groupColumnLabel: "Hierarchy" }).headerName,
    ).toBe("Hierarchy");
    expect(buildGroupedGridAutoGroupColumnDef(spec)).toMatchObject({
      pinned: "left",
      cellRendererParams: { suppressCount: true },
    });
  });

  it("picks one fraction scale per column, capped at two", () => {
    const column = spec.columns.find((c) => c.id === "amount")!;
    expect(columnFractionDigits(column, [{ amount: 1 }, { amount: 2 }])).toBe(0);
    expect(columnFractionDigits(column, [{ amount: 1.5 }, { amount: 2 }])).toBe(1);
    expect(columnFractionDigits(column, [{ amount: 1.23456 }])).toBe(2);
    expect(columnFractionDigits({ id: "p", label: "P", format: "percent" }, [])).toBe(1);
  });

  it("reads numbers out of AG Grid aggregate objects", () => {
    expect(aggregateNumber(4)).toBe(4);
    expect(aggregateNumber({ value: 2.5, count: 2 })).toBe(2.5);
    expect(aggregateNumber({ value: null })).toBeNull();
    expect(aggregateNumber("4")).toBeNull();
  });

  it("formats currency in the column currency", () => {
    const format = createGroupedGridFormatter(
      { id: "c", label: "C", format: "currency", currency: "EUR" },
      [],
    );
    expect(format(1500)).toBe("€1,500");
  });

  it("preserves fractional precision for averages of whole-number inputs", () => {
    const numberFormat = createGroupedGridFormatter(
      { id: "n", label: "N", format: "number", aggregate: "average" },
      [{ n: 1 }, { n: 2 }],
    );
    expect(numberFormat(1, false)).toBe("1");
    expect(numberFormat(-1, false)).toBe("−1");
    expect(numberFormat({ value: 1.5, count: 2 }, true)).toBe("1.5");
    expect(numberFormat({ value: 2, count: 2 }, true)).toBe("2");

    const currencyFormat = createGroupedGridFormatter(
      { id: "c", label: "C", format: "currency", currency: "USD", aggregate: "average" },
      [{ c: 1 }, { c: 2 }],
    );
    expect(currencyFormat(1, false)).toBe("$1");
    expect(currencyFormat(-940, false)).toBe("−$940");
    expect(currencyFormat({ value: 1.5, count: 2 }, true)).toBe("$1.50");
  });

  it("counts first-level groups", () => {
    expect(countTopLevelGroups(spec)).toBe(2);
    expect(countTopLevelGroups({ rows: [], groupBy: ["region"] })).toBe(0);
    expect(
      countTopLevelGroups({
        rows: [{ region: null }, { region: "" }, {}],
        groupBy: ["region"],
      }),
    ).toBe(1);
  });

  it("classes group, leaf and grand total rows", () => {
    const row = (node: Record<string, unknown>) => groupedGridRowClass({ node } as never);
    expect(row({ group: true, level: 0 })).toBe("grouped-grid-group grouped-grid-level-0");
    expect(row({ group: true, level: 2 })).toBe("grouped-grid-group grouped-grid-level-2");
    expect(row({ group: false, level: 2 })).toBe("grouped-grid-leaf");
    expect(row({ footer: true, group: true, level: -1 })).toBe("grouped-grid-total");
  });
});
