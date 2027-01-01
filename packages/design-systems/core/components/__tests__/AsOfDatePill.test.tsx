// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AsOfDatePill,
  periodEnd,
  periodLabel,
  stepPeriod,
  type AsOfDatePillProps,
} from "../as-of-date-pill";

afterEach(cleanup);

const TODAY = "2025-11-10";

function Harness({
  initial,
  onDate,
  ...props
}: Partial<AsOfDatePillProps> & { initial: string; onDate?: (value: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <AsOfDatePill
      today={() => TODAY}
      {...props}
      value={value}
      onValueChange={(next) => {
        onDate?.(next);
        setValue(next);
      }}
    />
  );
}

describe("period math", () => {
  it.each([
    ["2024-02-10", "month", "2024-02-29"],
    ["2025-02-10", "month", "2025-02-28"],
    ["1900-02-10", "month", "1900-02-28"],
    ["2025-08-01", "quarter", "2025-09-30"],
    ["2025-12-31", "quarter", "2025-12-31"],
    ["2025-01-01", "year", "2025-12-31"],
    ["2025-08-01", "day", "2025-08-01"],
  ] as const)("finds the end of the period holding %s by %s", (date, granularity, end) => {
    expect(periodEnd(date, granularity)).toBe(end);
  });

  it.each([
    ["2025-01-31", "month", -1, "2024-12-31"],
    ["2024-01-31", "month", 1, "2024-02-29"],
    ["2024-02-29", "month", 1, "2024-03-31"],
    ["2025-03-30", "month", 1, "2025-03-31"],
    ["2025-11-10", "quarter", -1, "2025-09-30"],
    ["2025-12-31", "quarter", 1, "2026-03-31"],
    ["2025-03-31", "quarter", -1, "2024-12-31"],
    ["2025-11-10", "year", -1, "2024-12-31"],
    ["2025-12-31", "year", 1, "2026-12-31"],
    ["2025-01-01", "day", -1, "2024-12-31"],
    ["2024-02-28", "day", 1, "2024-02-29"],
  ] as const)("steps %s by %s (%i) to %s", (date, granularity, direction, expected) => {
    expect(stepPeriod(date, granularity, direction)).toBe(expected);
  });

  it("labels period ends and leaves other dates exact", () => {
    expect(periodLabel("2025-09-30", "month")).toBe("Sep 2025");
    expect(periodLabel("2025-09-30", "quarter")).toBe("Q3 2025");
    expect(periodLabel("2025-12-31", "year")).toBe("FY 2025");
    expect(periodLabel("2025-09-30", "day")).toBe("Sep 30, 2025");
    expect(periodLabel("2025-09-30", "year")).toBe("Sep 30, 2025");
    expect(periodLabel("2025-09-29", "quarter")).toBe("Sep 29, 2025");
  });

  it("supports a fiscal year end, named for the year it ends in", () => {
    const june = { fiscalYearEndMonth: 6 };
    expect(periodEnd("2025-07-01", "year", june)).toBe("2026-06-30");
    expect(stepPeriod("2025-11-10", "year", -1, june)).toBe("2025-06-30");
    expect(periodLabel("2025-06-30", "year", june)).toBe("FY 2025");
    expect(periodLabel("2025-09-30", "quarter", june)).toBe("Q1 FY 2026");
    // A January year end moves the quarters off the calendar quarters.
    const january = { fiscalYearEndMonth: 1 };
    expect(periodEnd("2025-11-10", "quarter", january)).toBe("2026-01-31");
    expect(stepPeriod("2025-05-01", "quarter", -1, january)).toBe("2025-04-30");
    expect(periodLabel("2026-01-31", "quarter", january)).toBe("Q4 FY 2026");
    expect(stepPeriod("2024-06-01", "year", -1, { fiscalYearEndMonth: 2 })).toBe("2024-02-29");
  });

  it("returns no date for invalid input or past the supported years", () => {
    expect(periodEnd("2025-02-30", "month")).toBe("");
    expect(stepPeriod("", "quarter", 1)).toBe("");
    expect(stepPeriod("9999-12-31", "year", 1)).toBe("");
    expect(stepPeriod("0001-01-01", "day", -1)).toBe("");
    expect(periodLabel("", "quarter")).toBe("");
    expect(() => periodEnd("2025-01-01", "year", { fiscalYearEndMonth: 13 })).toThrow(RangeError);
  });
});

describe("AsOfDatePill", () => {
  it("keeps the exact date, one Today pick and focus on the pill without period props", async () => {
    const user = userEvent.setup();
    render(<Harness initial="2025-09-30" />);
    const pill = screen.getByRole("button", { name: "As of: Sep 30, 2025" });
    expect(screen.getAllByRole("button")).toEqual([pill]);
    await user.click(pill);
    expect(pill).toHaveFocus();
    expect(screen.getByRole("button", { name: "Today" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Last/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });

  it.each([
    ["day", "2025-11-09", "Nov 09, 2025"],
    ["month", "2025-10-31", "Oct 2025"],
    ["quarter", "2025-09-30", "Q3 2025"],
    ["year", "2024-12-31", "FY 2024"],
  ] as const)("steps by %s and stops at today", async (granularity, previous, label) => {
    const user = userEvent.setup();
    const onDate = vi.fn();
    render(<Harness initial={TODAY} granularity={granularity} stepping onDate={onDate} />);
    const back = screen.getByRole("button", { name: `Previous ${granularity}` });
    const forward = screen.getByRole("button", { name: `Next ${granularity}` });
    expect(forward).toHaveAttribute("aria-disabled", "true");
    await user.click(forward);
    expect(onDate).not.toHaveBeenCalled();

    back.focus();
    await user.keyboard("{Enter}");
    expect(onDate).toHaveBeenLastCalledWith(previous);
    expect(screen.getByRole("button", { name: `As of: ${label}` })).toBeVisible();

    forward.focus();
    await user.keyboard("{Enter}");
    expect(onDate).toHaveBeenLastCalledWith(TODAY);
    expect(forward).toHaveFocus();
    expect(forward).toHaveAttribute("aria-disabled", "true");
  });

  it("lets Next pass today with allowFuture and respects explicit bounds", async () => {
    const user = userEvent.setup();
    const onDate = vi.fn();
    render(
      <Harness
        initial={TODAY}
        granularity="quarter"
        stepping
        allowFuture
        minDate="2025-10-15"
        maxDate="2026-02-15"
        onDate={onDate}
      />,
    );
    const forward = screen.getByRole("button", { name: "Next quarter" });
    await user.click(forward);
    await user.click(forward);
    await user.click(forward);
    expect(onDate.mock.calls).toEqual([["2025-12-31"], ["2026-02-15"]]);
    const back = screen.getByRole("button", { name: "Previous quarter" });
    await user.click(back);
    await user.click(back);
    expect(onDate).toHaveBeenLastCalledWith("2025-10-15");
    expect(back).toHaveAttribute("aria-disabled", "true");
  });

  it("visits future quarter ends going back and stops at today going forward", async () => {
    const user = userEvent.setup();
    const onDate = vi.fn();
    render(
      <Harness
        initial="2027-09-30"
        today={() => "2027-01-01"}
        granularity="quarter"
        stepping
        onDate={onDate}
      />,
    );
    const back = screen.getByRole("button", { name: "Previous quarter" });
    const forward = screen.getByRole("button", { name: "Next quarter" });
    expect(forward).toHaveAttribute("aria-disabled", "true");
    await user.click(forward);
    await user.click(back);
    await user.click(back);
    await user.click(back);
    await user.click(forward);
    expect(onDate.mock.calls).toEqual([
      ["2027-06-30"],
      ["2027-03-31"],
      ["2026-12-31"],
      ["2027-01-01"],
    ]);
    expect(forward).toHaveAttribute("aria-disabled", "true");
  });

  it("resolves today again on click", () => {
    let today = "2025-09-29";
    const onDate = vi.fn();
    render(
      <AsOfDatePill
        value="2025-09-29"
        onValueChange={onDate}
        today={() => today}
        granularity="quarter"
        stepping
      />,
    );
    today = "2025-09-30";
    fireEvent.click(screen.getByRole("button", { name: "Next quarter" }));
    expect(onDate).toHaveBeenCalledWith("2025-09-30");
  });

  it("chooses a period by keyboard without changing the date", async () => {
    const user = userEvent.setup();
    const onDate = vi.fn();
    const onGranularityChange = vi.fn();
    render(
      <Harness
        initial="2025-09-30"
        defaultGranularity="month"
        onGranularityChange={onGranularityChange}
        onDate={onDate}
      />,
    );
    const pill = screen.getByRole("button", { name: "As of: Sep 2025" });
    pill.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "As of date" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("radio", { name: "Month" })).toHaveFocus();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(onGranularityChange).toHaveBeenCalledWith("quarter");
    expect(pill).toHaveAccessibleName("As of: Q3 2025");
    expect(onDate).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(pill).toHaveFocus();
  });

  it("leaves a controlled period to the app", async () => {
    const user = userEvent.setup();
    const onGranularityChange = vi.fn();
    render(
      <Harness
        initial="2025-09-30"
        granularity="month"
        onGranularityChange={onGranularityChange}
      />,
    );
    await user.click(screen.getByRole("button", { name: "As of: Sep 2025" }));
    await user.click(screen.getByRole("radio", { name: "Quarter" }));
    expect(onGranularityChange).toHaveBeenCalledWith("quarter");
    expect(screen.getByRole("button", { name: "As of: Sep 2025" })).toBeVisible();
  });

  it.each([
    ["Today", TODAY],
    ["Last month end", "2025-10-31"],
    ["Last quarter end", "2025-09-30"],
    ["Last year end", "2025-06-30"],
  ])("offers %s from the app's today", async (name, expected) => {
    const user = userEvent.setup();
    const onDate = vi.fn();
    render(
      <Harness initial="2020-01-01" granularity="quarter" fiscalYearEndMonth={6} onDate={onDate} />,
    );
    await user.click(screen.getByRole("button", { name: /^As of/ }));
    await user.click(screen.getByRole("button", { name }));
    expect(onDate).toHaveBeenCalledExactlyOnceWith(expected);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not step outside an entirely future date range", async () => {
    const user = userEvent.setup();
    const onDate = vi.fn();
    render(
      <Harness
        initial="2026-01-31"
        minDate="2025-12-01"
        granularity="month"
        stepping
        onDate={onDate}
      />,
    );
    const back = screen.getByRole("button", { name: "Previous month" });
    await user.click(back);
    await user.click(back);
    for (const name of ["Previous month", "Next month"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveAttribute("aria-disabled", "true");
      await user.click(button);
    }
    expect(onDate.mock.calls).toEqual([["2025-12-31"], ["2025-12-01"]]);
  });

  it("replaces the presets and disables one outside the bounds", async () => {
    const user = userEvent.setup();
    const onDate = vi.fn();
    render(
      <Harness
        initial={TODAY}
        minDate="2025-02-01"
        presets={[
          { id: "launch", label: "Launch", value: () => "2025/03/04" },
          { id: "old", label: "Before launch", value: () => "2025/01/01" },
        ]}
        onDate={onDate}
      />,
    );
    await user.click(screen.getByRole("button", { name: /^As of/ }));
    expect(screen.queryByRole("button", { name: "Today" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Before launch" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Launch" }));
    expect(onDate).toHaveBeenCalledExactlyOnceWith("2025-03-04");
  });
});
