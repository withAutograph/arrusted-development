import { describe, expect, it } from "vite-plus/test";

import {
  deriveFilterFields,
  deriveFilterValueOptions,
  formatFilterSummary,
  getFilterOperators,
  validateFilterFields,
  validateFiltersForFields,
} from "../filters/filter-contract";

const fields = validateFilterFields([
  { id: "owner", label: "Owner", type: "text" },
  { id: "status", label: "Status", type: "text", options: [{ value: "open", label: "Open" }] },
  { id: "value", label: "Value", type: "number" },
  { id: "active", label: "Active", type: "boolean", priority: 1 },
]);

describe("filter field contract", () => {
  it("derives fields only from columns with declared filter types", () => {
    expect(
      deriveFilterFields([
        { id: "name", label: "Name", filterType: "text" },
        { id: "internal", label: "Internal" },
        { id: "score", label: "Score", filterType: "number" },
      ]),
    ).toEqual([
      { id: "name", label: "Name", type: "text" },
      { id: "score", label: "Score", type: "number" },
    ]);
  });

  it("accepts independent field descriptors and survives a JSON round trip", () => {
    const metadata = [
      {
        id: "hidden-owner",
        label: "Owner",
        type: "text",
        operators: ["equals"],
        options: [{ value: "morgan", label: "Morgan" }],
        priority: 10,
      },
    ];
    expect(validateFilterFields(JSON.parse(JSON.stringify(metadata)))).toEqual(metadata);
  });

  it.each([
    [
      [
        { id: "duplicate", label: "One", type: "text" },
        { id: "duplicate", label: "Two", type: "text" },
      ],
      "filter_fields ids must be unique",
    ],
    [
      [{ id: "bad", label: "Bad", type: "boolean", operators: ["contains"] }],
      "unsupported for a boolean filter",
    ],
    [
      [{ id: "bad", label: "Bad", type: "number", options: [{ value: "1", label: "One" }] }],
      "supported only for text fields",
    ],
    [
      [
        {
          id: "bad",
          label: "Bad",
          type: "text",
          options: [{ value: "a", label: "A" }],
          operators: ["contains"],
        },
      ],
      "must contain only equals or in",
    ],
    [
      [{ id: "bad", label: "Bad", type: "text", callback: () => true }],
      "callback is not supported",
    ],
    [[{ id: "   ", label: "Bad", type: "text" }], "id must be non-empty"],
    [
      [
        {
          id: "bad",
          label: "Bad",
          type: "text",
          operators: ["equals", "contains", "equals", "contains"],
        },
      ],
      "operators must be unique",
    ],
  ])("rejects invalid metadata", (metadata, message) => {
    expect(() => validateFilterFields(metadata)).toThrow(message as string);
  });

  it("rejects metadata objects that cannot come from parsed JSON", () => {
    const field = Object.create({ inherited: true }) as Record<string, unknown>;
    Object.assign(field, { id: "owner", label: "Owner", type: "text" });
    expect(() => validateFilterFields([field])).toThrow("filter_fields[0] must be a plain object");
  });

  it("returns type-compatible default operators", () => {
    expect(getFilterOperators(fields[0]!)).toEqual(["contains", "equals", "in"]);
    expect(getFilterOperators(fields[1]!)).toEqual(["equals", "in"]);
    expect(getFilterOperators(fields[2]!)).toEqual(["equals", "greater_than", "less_than", "in"]);
    expect(getFilterOperators(fields[3]!)).toEqual(["equals", "in"]);
  });

  it("keeps an explicit operator list authoritative", () => {
    const [field] = validateFilterFields([
      { id: "owner", label: "Owner", type: "text", operators: ["equals"] },
    ]);
    expect(getFilterOperators(field!)).toEqual(["equals"]);
  });

  it("derives complete typed options from unfiltered rows", () => {
    expect(
      deriveFilterValueOptions(fields, [
        { values: { owner: "Casey", status: "open", value: 2, active: true } },
        { values: { owner: "Morgan", status: "closed", value: 2, active: false } },
        { values: { owner: "Casey", value: "2", active: null } },
      ]),
    ).toEqual({
      owner: [
        { value: "Casey", label: "Casey" },
        { value: "Morgan", label: "Morgan" },
      ],
      value: [{ value: 2, label: "2" }],
      active: [
        { value: true, label: "Yes" },
        { value: false, label: "No" },
      ],
    });
  });

  it("omits text values that the filter contract rejects", () => {
    expect(
      deriveFilterValueOptions(
        [fields[0]!],
        [
          { values: { owner: "" } },
          { values: { owner: "   " } },
          { values: { owner: "x".repeat(1_001) } },
          { values: { owner: "Casey" } },
        ],
      ),
    ).toEqual({ owner: [{ value: "Casey", label: "Casey" }] });
  });

  it("returns prototype-named field ids as ordinary own properties", () => {
    const result = deriveFilterValueOptions(
      [{ id: "__proto__", label: "Prototype", type: "text" }],
      [{ values: { ["__proto__"]: "Casey" } }],
    );
    expect(Object.hasOwn(result, "__proto__")).toBe(true);
    expect(result.__proto__).toEqual([{ value: "Casey", label: "Casey" }]);
  });

  it("omits a derived field when it exceeds the complete-list cap", () => {
    const result = deriveFilterValueOptions(
      [{ id: "owner", label: "Owner", type: "text" }],
      Array.from({ length: 501 }, (_, index) => ({ values: { owner: `Owner ${index}` } })),
    );
    expect(result).toEqual({});
  });
});

describe("filter state contract", () => {
  it("validates the unchanged saved filter shape through a JSON round trip", () => {
    const filters = [
      { columnId: "owner", operator: "contains", value: "Mor" },
      { columnId: "value", operator: "greater_than", value: 10 },
      { columnId: "active", operator: "equals", value: true },
    ];
    expect(validateFiltersForFields(JSON.parse(JSON.stringify(filters)), fields)).toEqual(filters);
  });

  it.each([
    [[{ columnId: "removed", operator: "equals", value: "old" }], "unknown filter field: removed"],
    [
      [{ columnId: "active", operator: "contains", value: true }],
      "unsupported for a boolean filter",
    ],
    [[{ columnId: "value", operator: "equals", value: "10" }], "must be a finite number"],
    [
      [{ columnId: "status", operator: "contains", value: "open" }],
      "not allowed for filter field status",
    ],
    [
      [{ columnId: "status", operator: "equals", value: "closed" }],
      "not an option for filter field status",
    ],
    [[{ columnId: "owner", operator: "contains", value: "   " }], "value must be non-empty"],
  ])("rejects an invalid or stale saved condition", (filtersValue, message) => {
    expect(() => validateFiltersForFields(filtersValue, fields)).toThrow(message as string);
  });

  it("retains ordered conditions on one field without replacing either bound", () => {
    const range = [
      { columnId: "value", operator: "greater_than", value: 10 },
      { columnId: "value", operator: "less_than", value: 100 },
    ];
    expect(validateFiltersForFields(JSON.parse(JSON.stringify(range)), fields)).toEqual(range);
    expect(() =>
      validateFiltersForFields(
        Array.from({ length: 51 }, () => range[0]),
        fields,
      ),
    ).toThrow(/at most 50/);
  });

  it("validates bounded membership filters against the declared field type", () => {
    const filters = [
      { columnId: "owner", operator: "in", value: ["Casey", "Morgan"] },
      { columnId: "value", operator: "in", value: [10, 20] },
      { columnId: "active", operator: "in", value: [true, false] },
    ];
    expect(validateFiltersForFields(JSON.parse(JSON.stringify(filters)), fields)).toEqual(filters);
    expect(() =>
      validateFiltersForFields([{ columnId: "owner", operator: "in", value: [] }], fields),
    ).toThrow("must contain at least one item");
    expect(() =>
      validateFiltersForFields(
        [{ columnId: "owner", operator: "in", value: ["Casey", "Casey"] }],
        fields,
      ),
    ).toThrow("must be unique: Casey");
    expect(() =>
      validateFiltersForFields([{ columnId: "value", operator: "in", value: [10, "20"] }], fields),
    ).toThrow("must be a finite number");
    expect(() =>
      validateFiltersForFields([{ columnId: "owner", operator: "in", value: Array(1) }], fields),
    ).toThrow("filters[0].value[0] must be a string");
  });

  it("formats readable summaries with option and boolean labels", () => {
    expect(
      formatFilterSummary({ columnId: "status", operator: "equals", value: "open" }, fields[1]!),
    ).toBe("Status is Open");
    expect(
      formatFilterSummary({ columnId: "value", operator: "greater_than", value: 10 }, fields[2]!),
    ).toBe("Value is greater than 10");
    expect(
      formatFilterSummary({ columnId: "active", operator: "equals", value: false }, fields[3]!),
    ).toBe("Active is No");
    expect(
      formatFilterSummary(
        { columnId: "owner", operator: "in", value: ["Casey", "Morgan"] },
        fields[0]!,
      ),
    ).toBe("Owner is Casey or Morgan");
    expect(
      formatFilterSummary({ columnId: "status", operator: "in", value: ["open"] }, fields[1]!),
    ).toBe("Status is Open");
  });
});
