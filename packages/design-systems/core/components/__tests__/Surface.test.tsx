// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { Card } from "../Display";
import { Surface } from "../Surface";
import { KpiCard } from "../KpiCard";

afterEach(cleanup);

describe("shared surface styling", () => {
  it.each(["outlined", "raised"] as const)(
    "uses the panel radius and stroke for %s",
    (appearance) => {
      render(
        <Surface as="section" aria-label="Panel" appearance={appearance}>
          Content
        </Surface>,
      );
      const panel = screen.getByRole("region", { name: "Panel" });
      expect(panel).toHaveClass(
        "rounded-[var(--radius-panel)]",
        "border-[length:var(--border-width-default)]",
        "border-[var(--color-border-subtle)]",
      );
      expect(panel).not.toHaveClass("border-0", "rounded-[var(--radius-record-detail-panel)]");
      expect(panel.classList.contains("shadow-[var(--shadow-card-soft)]")).toBe(
        appearance === "raised",
      );
    },
  );

  it("uses the same surface contract for KPI cards", () => {
    const { container } = render(<KpiCard title="Items" value="12" />);
    expect(container.querySelector("[data-kpi-card]")).toHaveClass(
      "rounded-[var(--radius-panel)]",
      "border-[length:var(--border-width-default)]",
      "border-[var(--color-border-subtle)]",
    );
  });

  it("builds Card on the shared Surface primitive", () => {
    const { container } = render(
      <Card title="Summary" appearance="raised">
        Body
      </Card>,
    );
    expect(container.querySelector("section")).toHaveClass(
      "rounded-[var(--radius-panel)]",
      "border-[length:var(--border-width-default)]",
      "border-[var(--color-border-subtle)]",
      "shadow-[var(--shadow-card-soft)]",
    );
  });
});
