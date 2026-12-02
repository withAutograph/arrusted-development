// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  FilterSpecAdapter,
  FilterSpecComposition,
  validateFilterSpec,
  type FilterSpec,
} from "../FilterSpecAdapter";

const filterSpec: FilterSpec = {
  ariaLabel: "Plan filters",
  fields: [
    {
      id: "owner",
      label: "Owner",
      type: "text",
      operators: ["equals"],
      options: [
        { value: "morgan", label: "Morgan" },
        { value: "casey", label: "Casey" },
      ],
      priority: 1,
    },
  ],
  filters: [{ columnId: "owner", operator: "equals", value: "casey" }],
};

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
});

describe("filter spec adapter", () => {
  it("round-trips a membership condition through the agent spec", () => {
    const validated = validateFilterSpec(
      JSON.parse(
        JSON.stringify({
          fields: [{ ...filterSpec.fields[0], operators: ["equals", "in"] }],
          filters: [{ columnId: "owner", operator: "in", value: ["casey", "morgan"] }],
        }),
      ),
    );
    render(<FilterSpecComposition spec={{ type: "filter_toolbar", config: validated }} />);
    expect(screen.getByText("Owner is Casey or Morgan")).toBeVisible();
  });

  it("renders both conditions for a repeated property in a serialized snapshot", () => {
    const validated = validateFilterSpec(
      JSON.parse(
        JSON.stringify({
          fields: [{ id: "amount", label: "Amount", type: "number" }],
          filters: [
            { columnId: "amount", operator: "greater_than", value: 100 },
            { columnId: "amount", operator: "less_than", value: 500 },
          ],
        }),
      ),
    );
    render(<FilterSpecComposition spec={{ type: "filter_toolbar", config: validated }} />);
    expect(screen.getByText("Amount is greater than 100")).toBeVisible();
    expect(screen.getByText("Amount is less than 500")).toBeVisible();
  });

  it("validates a JSON round trip and renders a read-only agent summary", () => {
    const roundTrip = JSON.parse(JSON.stringify(filterSpec));
    const validated = validateFilterSpec(roundTrip);

    render(<FilterSpecComposition spec={{ type: "filter_toolbar", config: validated }} />);

    expect(validated).toEqual(filterSpec);
    expect(screen.getByRole("region", { name: "Plan filters" })).toHaveTextContent(
      "Owner is Casey",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("rejects fields, operators, and values outside the declared schema", () => {
    expect(() =>
      validateFilterSpec({
        ...filterSpec,
        filters: [{ columnId: "owner", operator: "contains", value: "Casey" }],
      }),
    ).toThrow(/operator/);
    expect(() =>
      validateFilterSpec({
        ...filterSpec,
        filters: [{ columnId: "missing", operator: "equals", value: "Casey" }],
      }),
    ).toThrow(/missing/);
  });

  it("keeps callbacks in the trusted host adapter", () => {
    const onFiltersChange = vi.fn();
    render(<FilterSpecAdapter spec={filterSpec} onFiltersChange={onFiltersChange} />);
    expect(screen.getByRole("button", { name: /Add filter/ })).toBeVisible();
    expect(onFiltersChange).not.toHaveBeenCalled();
  });
});
