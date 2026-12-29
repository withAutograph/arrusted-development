import { describe, expect, it } from "vite-plus/test";

import { compositionRegistry, CompositionRegistry } from "@autograph/compositions";

import { validateGroupedGridSpec } from "../grouped-grid.validation";
import {
  groupedGridCompositionDefinition,
  registerGroupedGridComposition,
} from "../grouped-grid.registry";

function baseSpec(): Record<string, unknown> {
  return {
    columns: [
      { id: "region", label: "Region", format: "text" },
      { id: "group", label: "Group", format: "text" },
      { id: "amount", label: "Amount", format: "currency", aggregate: "sum", currency: "EUR" },
      { id: "score", label: "Score", format: "number", aggregate: "average" },
      { id: "start", label: "Start", format: "date" },
    ],
    rows: [
      { region: "North", group: "Group A", amount: 100, score: 3.5, start: "2026-01-31" },
      { region: "North", group: "Group B", amount: null, score: 4, start: null },
      { region: "South", group: "Group A", amount: 250.5 },
    ],
    groupBy: ["region", "group"],
  };
}

describe("validateGroupedGridSpec", () => {
  it("accepts a valid spec and keeps optional fields only when set", () => {
    const spec = validateGroupedGridSpec({
      ...baseSpec(),
      defaultExpanded: -1,
      showGrandTotal: true,
    });
    expect(spec.groupBy).toEqual(["region", "group"]);
    expect(spec.columns[2]).toEqual({
      id: "amount",
      label: "Amount",
      format: "currency",
      aggregate: "sum",
      currency: "EUR",
    });
    expect(spec.defaultExpanded).toBe(-1);
    expect(spec.showGrandTotal).toBe(true);
    expect("label" in spec).toBe(false);
  });

  it("allows a pivot only on a separate dimension with a measure", () => {
    const spec = { ...baseSpec(), groupBy: ["region"], pivotBy: "group" };
    expect(() =>
      validateGroupedGridSpec({
        ...spec,
        rows: [
          { region: "North", group: "constructor", amount: 1 },
          { region: "South", group: "retail", amount: 2 },
        ],
      }),
    ).toThrow(/reserved key/);
    const validated = validateGroupedGridSpec(spec);
    expect(validated.pivotBy).toBe("group");
    for (const pivotBy of ["missing", "region", "amount", null]) {
      expect(() => validateGroupedGridSpec({ ...spec, pivotBy })).toThrow(/pivotBy/);
    }
    expect(() =>
      validateGroupedGridSpec({
        ...spec,
        columns: validated.columns.slice(0, 2),
        rows: [],
      }),
    ).toThrow(/aggregate/);
  });

  it("rejects a groupBy id that names no column", () => {
    expect(() => validateGroupedGridSpec({ ...baseSpec(), groupBy: ["region", "team"] })).toThrow(
      /unknown column "team"/,
    );
  });

  it("rejects a repeated groupBy id", () => {
    expect(() => validateGroupedGridSpec({ ...baseSpec(), groupBy: ["region", "region"] })).toThrow(
      /repeats column "region"/,
    );
  });

  it("rejects an empty groupBy", () => {
    expect(() => validateGroupedGridSpec({ ...baseSpec(), groupBy: [] })).toThrow(
      /at least one column/,
    );
  });

  it("rejects duplicate column ids", () => {
    const spec = baseSpec();
    spec.columns = [
      ...(spec.columns as unknown[]),
      { id: "region", label: "Again", format: "text" },
    ];
    expect(() => validateGroupedGridSpec(spec)).toThrow(/"region" is duplicated/);
  });

  it("rejects an aggregate on a text or date column", () => {
    for (const format of ["text", "date"]) {
      const spec = baseSpec();
      spec.columns = [
        ...(spec.columns as unknown[]),
        { id: "extra", label: "Extra", format, aggregate: "count" },
      ];
      expect(() => validateGroupedGridSpec(spec)).toThrow(/aggregate needs a number/);
    }
  });

  it("rejects an unknown aggregate and an unknown column format", () => {
    const badAggregate = baseSpec();
    badAggregate.columns = [
      { id: "n", label: "N", format: "number", aggregate: "median" },
      { id: "g", label: "G", format: "text" },
    ];
    badAggregate.groupBy = ["g"];
    badAggregate.rows = [];
    expect(() => validateGroupedGridSpec(badAggregate)).toThrow(/aggregate must be one of/);

    const badFormat = { ...badAggregate, columns: [{ id: "g", label: "G", format: "badge" }] };
    expect(() => validateGroupedGridSpec(badFormat)).toThrow(/format must be one of/);
  });

  it("rejects a column that both groups and aggregates", () => {
    const spec = baseSpec();
    spec.groupBy = ["amount"];
    expect(() => validateGroupedGridSpec(spec)).toThrow(/cannot both group rows and aggregate/);
  });

  it("rejects a spec where every column is a group column", () => {
    expect(() =>
      validateGroupedGridSpec({
        columns: [{ id: "region", label: "Region", format: "text" }],
        rows: [],
        groupBy: ["region"],
      }),
    ).toThrow(/at least one column that is not in groupBy/);
  });

  it("rejects ids that AG Grid would read as a nested path or that are unsafe keys", () => {
    for (const id of ["a.b", "__proto__", "1st", ""]) {
      const spec = baseSpec();
      spec.columns = [...(spec.columns as unknown[]), { id, label: "X", format: "text" }];
      expect(() => validateGroupedGridSpec(spec)).toThrow();
    }
  });

  it("rejects row keys that name no column", () => {
    const spec = baseSpec();
    spec.rows = [{ region: "North", group: "Group A", secret: "x" }];
    expect(() => validateGroupedGridSpec(spec)).toThrow(/unknown column "secret"/);
  });

  it("rejects values of the wrong type", () => {
    const cases: Array<Record<string, unknown>> = [
      { amount: "100" },
      { amount: Number.NaN },
      { start: "31/01/2026" },
      { start: "2026-02-31" },
      { start: "2026-02-29" },
      { start: "2026-04-31" },
      { start: "2026-02-31T10:00:00Z" },
      { start: 20260131 },
      { region: { nested: true } },
      { region: ["North"] },
    ];
    for (const row of cases) {
      expect(() => validateGroupedGridSpec({ ...baseSpec(), rows: [row] })).toThrow();
    }
    expect(
      validateGroupedGridSpec({ ...baseSpec(), rows: [{ start: "2028-02-29" }] }).rows[0]!.start,
    ).toBe("2028-02-29");
  });

  it("rejects a currency code on a non-currency column and a malformed code", () => {
    const onNumber = baseSpec();
    onNumber.columns = [
      { id: "g", label: "G", format: "text" },
      { id: "n", label: "N", format: "number", currency: "USD" },
    ];
    onNumber.groupBy = ["g"];
    onNumber.rows = [];
    expect(() => validateGroupedGridSpec(onNumber)).toThrow(/only to a currency column/);

    const lower = {
      ...onNumber,
      columns: [
        { id: "g", label: "G", format: "text" },
        { id: "n", label: "N", format: "currency", currency: "usd" },
      ],
    };
    expect(() => validateGroupedGridSpec(lower)).toThrow(/ISO 4217/);
  });

  it("enforces the agent tier limits", () => {
    const rows = Array.from({ length: 101 }, () => ({ region: "North", group: "Group A" }));
    expect(() => validateGroupedGridSpec({ ...baseSpec(), rows })).toThrow(/exceeds 100 items/);

    const longText = "x".repeat(10_001);
    expect(() =>
      validateGroupedGridSpec({ ...baseSpec(), rows: [{ region: longText, group: "Group A" }] }),
    ).toThrow(/10000 characters/);

    expect(() => validateGroupedGridSpec({ ...baseSpec(), defaultExpanded: 9 })).toThrow(
      /defaultExpanded/,
    );
    expect(() => validateGroupedGridSpec({ ...baseSpec(), defaultExpanded: 1.5 })).toThrow(
      /defaultExpanded/,
    );
  });

  it("rejects unknown top-level and column keys", () => {
    expect(() => validateGroupedGridSpec({ ...baseSpec(), onRowClick: "alert(1)" })).toThrow(
      /unknown key "onRowClick"/,
    );
    const spec = baseSpec();
    spec.columns = [
      { id: "region", label: "Region", format: "text", cellRenderer: "x" },
      { id: "amount", label: "Amount", format: "number" },
    ];
    spec.groupBy = ["region"];
    spec.rows = [];
    expect(() => validateGroupedGridSpec(spec)).toThrow(/unknown key "cellRenderer"/);
  });
});

describe("grouped_grid registry adapter", () => {
  it("validates its own example through a registry at the agent tier", () => {
    const registry = new CompositionRegistry();
    registerGroupedGridComposition(registry);
    registerGroupedGridComposition(registry);
    expect(registry.list().filter((entry) => entry.type === "grouped_grid")).toHaveLength(1);
    const example = groupedGridCompositionDefinition.capabilities?.example;
    expect(example).toBeDefined();
    expect(registry.validate(example!).config).toMatchObject({ groupBy: ["region"] });
    expect(registry.catalog()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "grouped_grid",
          importName: "GroupedGridComposition",
          importPath: "arrusted/ui/grid-advanced",
        }),
      ]),
    );
    expect(() =>
      registry.validate({
        type: "grouped_grid",
        config: { ...example!.config, groupBy: ["missing"] },
      }),
    ).toThrow();
  });

  it("is not registered in the core registry by default", () => {
    expect(compositionRegistry.list().some((entry) => entry.type === "grouped_grid")).toBe(false);
  });
});
