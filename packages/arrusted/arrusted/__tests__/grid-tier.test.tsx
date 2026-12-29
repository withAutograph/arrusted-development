// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { resetGridBootstrapForTesting } from "../../../modules/editable-grid/grid-state";
import { bootstrapAdvancedGrid, GroupedGrid, type GroupedGridProps } from "../src/ui/grid-advanced";
import {
  bootstrapBasicGrid,
  EditableRowVersionGrid,
  type EditableRowVersionGridProps,
} from "../src/ui/index";

function minimalSurfaceProps(): Omit<EditableRowVersionGridProps, "analytics"> {
  return {
    mode: "edit",
    rows: [],
    columnDefs: [],
    onGridReady: () => {},
    isFullWidthRow: () => false,
    fullWidthCellRendererParams: {
      onDiscardRow: () => {},
      setRowEffectiveDate: () => {},
      setRowChangeType: () => {},
      onClickBulkLink: () => {},
      bulkGroupLabel: () => "",
      changeTypeLabel: () => "",
      changeTypeOptions: [],
      bulkFilterActive: false,
    },
    getRowHeight: () => undefined,
    externalFilterPresent: false,
    externalFilterPass: () => true,
    filterVersion: 0,
  };
}

afterEach(() => {
  cleanup();
  resetGridBootstrapForTesting();
  vi.unstubAllEnvs();
});

describe("arrusted/ui analytics tier enforcement", () => {
  test("throws when analytics prop is omitted or not bootstrapped", () => {
    expect(() =>
      render(
        <EditableRowVersionGrid
          {...(minimalSurfaceProps() as unknown as EditableRowVersionGridProps)}
        />,
      ),
    ).toThrow(/requires an explicit analytics='basic' \| 'advanced' prop/);

    expect(() =>
      render(<EditableRowVersionGrid analytics="basic" {...minimalSurfaceProps()} />),
    ).toThrow(/requires bootstrapBasicGrid/);

    bootstrapBasicGrid();
    expect(() =>
      render(<EditableRowVersionGrid analytics="advanced" {...minimalSurfaceProps()} />),
    ).toThrow(/requires bootstrapAdvancedGrid/);
  });

  test("renders Community grid cleanly under analytics='basic' after bootstrapBasicGrid()", () => {
    bootstrapBasicGrid();
    const { container } = render(
      <EditableRowVersionGrid analytics="basic" {...minimalSurfaceProps()} />,
    );
    const root = container.querySelector('[data-grid="editable-row-version"]');
    expect(root).not.toBeNull();
    expect(root?.getAttribute("data-grid-analytics")).toBe("basic");
  });

  test("bootstrapAdvancedGrid fails closed in production without NEXT_PUBLIC_AG_GRID_LICENSE_KEY", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_AG_GRID_LICENSE_KEY", "");
    expect(() => bootstrapAdvancedGrid()).toThrow(
      /AG Grid Enterprise license key is required for analytics='advanced' in production/,
    );
  });

  test("bootstrapAdvancedGrid allows local trial mode and unlocks analytics='advanced'", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_AG_GRID_LICENSE_KEY", "");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    bootstrapAdvancedGrid();
    expect(warnSpy).toHaveBeenCalledOnce();
    warnSpy.mockRestore();

    const { container } = render(
      <EditableRowVersionGrid analytics="advanced" {...minimalSurfaceProps()} />,
    );
    expect(container.querySelector('[data-grid="editable-row-version"]')).not.toBeNull();
  });

  test("GroupedGrid requires bootstrapAdvancedGrid() and renders cleanly once unlocked", () => {
    const groupedProps: GroupedGridProps = {
      columns: [
        { id: "region", label: "Region", format: "text" },
        { id: "amount", label: "Amount", format: "currency", aggregate: "sum" },
      ],
      rows: [
        { region: "North", amount: 1200 },
        { region: "South", amount: 800 },
      ],
      groupBy: ["region"],
      defaultExpanded: 1,
      showGrandTotal: false,
    };

    expect(() => render(<GroupedGrid {...groupedProps} />)).toThrow(
      /GroupedGrid requires bootstrapAdvancedGrid/,
    );

    bootstrapBasicGrid();
    expect(() => render(<GroupedGrid {...groupedProps} />)).toThrow(
      /GroupedGrid requires bootstrapAdvancedGrid/,
    );

    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_AG_GRID_LICENSE_KEY", "");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    bootstrapAdvancedGrid();
    warnSpy.mockRestore();

    const { container } = render(<GroupedGrid {...groupedProps} />);
    expect(container.querySelector('[data-grid="grouped"]')).not.toBeNull();
  });
});

test("pivots keep separate measures, empty intersections and grand totals", async () => {
  bootstrapAdvancedGrid({ allowMissingLicense: true });
  // US + net_sales and US_net + sales collide if keys are joined with underscores.
  const { container } = render(
    <GroupedGrid
      columns={[
        { id: "region", label: "Region", format: "text" },
        { id: "channel", label: "Channel", format: "text" },
        { id: "net_sales", label: "Net", format: "number", aggregate: "sum" },
        { id: "sales", label: "Gross", format: "number", aggregate: "average" },
      ]}
      rows={[
        { region: "North", channel: "US", net_sales: 8, sales: 10 },
        { region: "North", channel: "US", net_sales: 12, sales: 16 },
        { region: "North", channel: "US_net", net_sales: 2, sales: 3 },
        { region: "South", channel: "US_net", net_sales: 4, sales: 7 },
      ]}
      groupBy={["region"]}
      pivotBy="channel"
      showGrandTotal
    />,
  );
  await waitFor(() => {
    const values = Array.from(
      container.querySelectorAll(
        ".ag-center-cols-container .ag-row, .ag-sticky-bottom-container .ag-row",
      ),
      (row) => Array.from(row.querySelectorAll(".ag-cell"), (cell) => cell.textContent),
    );
    expect(values).toEqual([
      ["20", "13", "2", "3"],
      ["", "", "4", "7"],
      ["20", "13", "6", "5"],
    ]);
  });
});

test("pivot amounts retain updated precision when only the rows change", async () => {
  bootstrapAdvancedGrid({ allowMissingLicense: true });
  const props: GroupedGridProps = {
    columns: [
      { id: "region", label: "Region", format: "text" },
      { id: "stage", label: "Stage", format: "text" },
      { id: "amount", label: "Amount", format: "number", aggregate: "sum" },
      { id: "units", label: "Units", format: "number", aggregate: "sum" },
    ],
    rows: [{ region: "North", stage: "Sold", units: 9, amount: 1 }],
    groupBy: ["region"],
    pivotBy: "stage",
  };
  const { container, rerender } = render(<GroupedGrid {...props} />);
  const amount = () => container.querySelector(".ag-center-cols-container .ag-cell")?.textContent;
  await waitFor(() => expect(amount()).toBe("1"));
  rerender(
    <GroupedGrid {...props} rows={[{ region: "North", stage: "Sold", units: 9, amount: 1.25 }]} />,
  );
  await waitFor(() => expect(amount()).toBe("1.25"));
});
