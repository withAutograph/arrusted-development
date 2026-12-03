import { describe, expect, it } from "vite-plus/test";

import { validateDataTableSpec } from "../DataTable.validation";
import { CompositionRegistry } from "../spec";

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

function withColumns(columns: unknown[]) {
  return { ...reportConfig, columns, rows: [] };
}

describe("validateDataTableSpec", () => {
  it("accepts unique column identities", () => {
    expect(
      validateDataTableSpec({
        columns: [
          { id: "name", label: "Name" },
          { id: "status", label: "Status" },
        ],
        rows: [],
      }).columns,
    ).toHaveLength(2);
  });

  it("rejects duplicate column identities", () => {
    expect(() =>
      validateDataTableSpec({
        columns: [
          { id: "duplicate", label: "One" },
          { id: "duplicate", label: "Two" },
        ],
        rows: [],
      }),
    ).toThrow("data_table.columns ids must be unique: duplicate");
  });

  it("validates the optional flat frame treatment", () => {
    expect(validateDataTableSpec({ columns: [], rows: [], frame: "flat" }).frame).toBe("flat");
    expect(validateDataTableSpec({ columns: [], rows: [], frame: "unknown" }).frame).toBe(
      "outlined",
    );
  });

  it("rejects callbacks in serializable columns and rows", () => {
    expect(() =>
      validateDataTableSpec({
        columns: [{ id: "name", label: "Name", renderCell: () => "unsafe" }],
        rows: [],
      }),
    ).toThrow("data_table.columns[0].renderCell is not supported");
    expect(() =>
      validateDataTableSpec({
        columns: [{ id: "name", label: "Name" }],
        rows: [{ name: () => "unsafe" }],
      }),
    ).toThrow("data_table.rows[0].name must be serializable");
  });

  it("fills report defaults for a typed spec", () => {
    const spec = validateDataTableSpec(reportConfig);
    expect(spec).toMatchObject({
      density: "regular",
      frame: "outlined",
      caption: "Acme items",
    });
    expect(spec.rows[1]!.status).toBeNull();
  });

  it("rejects an unknown format", () => {
    expect(() =>
      validateDataTableSpec(withColumns([{ id: "a", label: "A", format: "sparkline" }])),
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
        validateDataTableSpec({
          ...reportConfig,
          rows: [{ id: "r", record: { label: "Go", href } }],
        }),
      ).toThrow("relative path or an https URL");
    }
    for (const href of ["/a", "#b", "?c=1", "https://example.com"]) {
      expect(
        validateDataTableSpec({
          ...reportConfig,
          rows: [{ id: "r", record: { label: "Go", href } }],
        }).rows[0]!.record,
      ).toEqual({ label: "Go", href });
    }
  });

  it("rejects a missing or unknown currency code", () => {
    expect(() =>
      validateDataTableSpec(withColumns([{ id: "a", label: "A", format: "currency" }])),
    ).toThrow("ISO 4217");
    for (const currency of ["usd", "US", "ZZZ", "DOLLARS"]) {
      expect(() =>
        validateDataTableSpec(withColumns([{ id: "a", label: "A", format: "currency", currency }])),
      ).toThrow("ISO 4217");
    }
    expect(() =>
      validateDataTableSpec(
        withColumns([{ id: "a", label: "A", format: "number", currency: "USD" }]),
      ),
    ).toThrow("applies only to currency columns");
  });

  it("rejects cells that do not match the column format and validates calendar dates", () => {
    expect(() =>
      validateDataTableSpec({ ...reportConfig, rows: [{ id: "r", units: "12" }] }),
    ).toThrow("rows[0].units must be a finite number or null");
    expect(() =>
      validateDataTableSpec({
        ...reportConfig,
        rows: [{ id: "r", updated: "next week" }],
      }),
    ).toThrow("ISO date string");
    for (const badDate of ["2026-02-31", "2026-02-29", "2026-04-31", "2026-02-31T10:00:00Z"]) {
      expect(() =>
        validateDataTableSpec({
          ...reportConfig,
          rows: [{ id: "r", updated: badDate }],
        }),
      ).toThrow("ISO date string");
    }
    expect(
      validateDataTableSpec({
        ...reportConfig,
        rows: [{ id: "r", updated: "2028-02-29" }],
      }).rows[0]!.updated,
    ).toBe("2028-02-29");
    expect(
      validateDataTableSpec({
        ...reportConfig,
        rows: [{ id: "r", updated: "0099-01-01" }],
      }).rows[0]!.updated,
    ).toBe("0099-01-01");
  });

  it("checks footer cells and the default sort", () => {
    expect(() =>
      validateDataTableSpec({
        ...reportConfig,
        footer: [{ id: "t", cells: { item: { aggregate: "sum" } } }],
      }),
    ).toThrow("needs a number, currency or percent column");
    expect(() =>
      validateDataTableSpec({
        ...reportConfig,
        defaultSort: { columnId: "amount", direction: "ascending" },
      }),
    ).toThrow("not sortable: amount");
  });

  it("enforces agent trust limits via CompositionRegistry", () => {
    const registry = new CompositionRegistry();
    registry.register({
      type: "data_table",
      description: "test",
      validate: validateDataTableSpec,
      render: () => null,
    });
    const okRows = Array.from({ length: 100 }, (_, index) => ({
      id: `r${index}`,
      item: `Item ${index}`,
    }));
    expect(() =>
      registry.render({ type: "data_table", config: { ...reportConfig, rows: okRows } }, "agent"),
    ).not.toThrow();

    const tooManyRows = Array.from({ length: 101 }, (_, index) => ({ id: `r${index}` }));
    expect(() =>
      registry.render(
        { type: "data_table", config: { ...reportConfig, rows: tooManyRows } },
        "agent",
      ),
    ).toThrow("maximum array length");
    expect(() =>
      registry.render(
        { type: "data_table", config: { ...reportConfig, caption: "x".repeat(10_001) } },
        "agent",
      ),
    ).toThrow("maximum string length");
    const deep = { a: { b: { c: { d: { e: { f: { g: {} } } } } } } };
    expect(() =>
      registry.render(
        { type: "data_table", config: { ...reportConfig, rows: [{ id: "r", item: deep }] } },
        "agent",
      ),
    ).toThrow("maximum composition depth");
  });
});
