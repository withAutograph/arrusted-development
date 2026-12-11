// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";

import { KpiCard, KpiCardGrid } from "../KpiCard";

describe("KpiCardGrid", () => {
  it("auto-fits cards cleanly across desktop columns without orphan slots", () => {
    render(
      <KpiCardGrid>
        <KpiCard title="Spend" value="$1,000" />
        <KpiCard title="Vendors" value="12" />
      </KpiCardGrid>,
    );
    const grid = screen.getByText("Spend").closest("[class*='grid-cols-1']");
    expect(grid).toHaveClass("sm:grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]");
    expect(grid?.querySelectorAll("[data-kpi-card]")).toHaveLength(2);
  });
});
