// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";

import { KpiCard, KpiCardGrid } from "../KpiCard";

describe("KpiCardGrid", () => {
  it("allocates one quarter of the desktop grid to each card", () => {
    render(
      <KpiCardGrid>
        <KpiCard title="Spend" value="$1,000" />
        <KpiCard title="Vendors" value="12" />
      </KpiCardGrid>,
    );
    const grid = screen.getByText("Spend").closest("[class*='grid-cols-1']");
    expect(grid).toHaveClass("lg:grid-cols-4");
    expect(grid?.querySelectorAll("[data-kpi-card]")).toHaveLength(2);
  });
});
