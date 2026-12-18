import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { DecisionCard } from "../DecisionCard";

describe("DecisionCard", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders ask, provenance, figure, stakes, and stepper controls", () => {
    const onPrev = vi.fn();
    const onNext = vi.fn();

    render(
      <DecisionCard
        ask="Publish L6 Engineering comp band"
        provenance="Comp agent · Pave Q4 · 12m ago"
        stakes="Applies to 6 active roles."
        figure={{ eyebrow: "Annual impact / yr", value: "$71,000", caption: "13 of 38 lifted" }}
        stepper={{ current: 1, total: 6, onPrev, onNext }}
      >
        <div>Body controls</div>
      </DecisionCard>,
    );

    expect(screen.getByRole("heading", { name: "Publish L6 Engineering comp band" })).toBeTruthy();
    expect(screen.getByText("Comp agent · Pave Q4 · 12m ago")).toBeTruthy();
    expect(screen.getByText("Applies to 6 active roles.")).toBeTruthy();
    expect(screen.getByText("$71,000")).toBeTruthy();
    expect(screen.getByText("1 / 6")).toBeTruthy();
    expect(screen.getByText("Body controls")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Previous decision" }));
    fireEvent.click(screen.getByRole("button", { name: "Next decision" }));
    expect(onPrev).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("expands and collapses the structured checks strip", () => {
    render(
      <DecisionCard
        ask="Telemetry Cloud renewal"
        checks={{
          label: "2 of 2 checks",
          tone: "success",
          details: ["DPA approved by Legal", "Auto-renewal removed"],
        }}
      />,
    );

    const toggle = screen.getByRole("button", { name: /2 of 2 checks/i });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("DPA approved by Legal")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("DPA approved by Legal")).toBeTruthy();
    expect(screen.getByText("Auto-renewal removed")).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("DPA approved by Legal")).toBeNull();
  });

  it("submits trimmed inline steer instructions and triggers primary/secondary actions", () => {
    const onSteer = vi.fn();
    const onPrimary = vi.fn();
    const onSecondary = vi.fn();

    render(
      <DecisionCard
        ask="Merge duplicate vendor records"
        onSteer={onSteer}
        steerAgentTag="@dataops"
        steerPlaceholder="Steer agent..."
        secondaryAction={{ label: "Keep separate", onClick: onSecondary }}
        primaryAction={{ label: "Merge records", shortcut: "⌘↵", onClick: onPrimary }}
      />,
    );

    expect(screen.getByText("@dataops")).toBeTruthy();
    const input = screen.getByPlaceholderText("Steer agent...");

    // Blank submission should not invoke onSteer
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.submit(input.closest("form")!);
    expect(onSteer).not.toHaveBeenCalled();

    // Non-empty submission invokes onSteer with trimmed text and clears input
    fireEvent.change(input, { target: { value: "  keep LLC as alias  " } });
    fireEvent.submit(input.closest("form")!);
    expect(onSteer).toHaveBeenCalledWith("keep LLC as alias");
    expect((input as HTMLInputElement).value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Keep separate" }));
    fireEvent.click(screen.getByRole("button", { name: /Merge records/i }));
    expect(onSecondary).toHaveBeenCalledTimes(1);
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it("toggles More/Less on long reasoning copy", () => {
    const longReasoning =
      "Pave Q4 market median for Staff Engineers in San Francisco rose 5.2% quarter-over-quarter, so adjusting the L6 base range keeps 3 active finalist offers competitive without equity exceptions.";

    render(<DecisionCard ask="Publish band" reasoning={longReasoning} />);

    const moreBtn = screen.getByRole("button", { name: "More" });
    fireEvent.click(moreBtn);
    expect(screen.getByRole("button", { name: "Less" })).toBeTruthy();
  });

  it("renders a warning indicator instead of a check glyph for warning check details", () => {
    render(
      <DecisionCard
        ask="Approve exception"
        checks={{
          label: "1 policy exception",
          tone: "warning",
          details: [
            { label: "Exceeds L7 ceiling", status: "warning" },
            { label: "Headcount slot approved", status: "pass" },
          ],
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /1 policy exception/i }));
    const warnRow = screen.getByText("Exceeds L7 ceiling").parentElement!;
    expect(warnRow.textContent).toContain("!");
    expect(warnRow.querySelector("svg")).toBeNull();

    const passRow = screen.getByText("Headcount slot approved").parentElement!;
    expect(passRow.querySelector("svg")).not.toBeNull();
  });
});
