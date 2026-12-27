import { fireEvent, render, screen } from "@testing-library/react";
import { expect, expectTypeOf, it, vi } from "vite-plus/test";

import { DateField, type DateFieldProps } from "../DateField";
import type { PageTabsProps } from "../PageTabs";
import { SegmentedControl, type SegmentedControlProps } from "../SegmentedControl";

const options = [
  { label: "Draft", value: "draft" },
  { label: "Published", value: "published" },
] as const;

it("keeps the value callback required on dates, segments, and tabs", () => {
  type DateDefaults = { value: string; ariaLabel: string };
  type SegmentDefaults = { value: "draft"; options: typeof options };
  type TabDefaults = { value: string; options: PageTabsProps["options"] };
  expectTypeOf<DateDefaults extends DateFieldProps ? true : false>().toEqualTypeOf<false>();
  expectTypeOf<
    SegmentDefaults extends SegmentedControlProps<"draft" | "published"> ? true : false
  >().toEqualTypeOf<false>();
  expectTypeOf<TabDefaults extends PageTabsProps ? true : false>().toEqualTypeOf<false>();
});

it("prefers the typed segment callback and infers option literals", () => {
  const onChange = vi.fn();
  const onValueChange = vi.fn();
  render(
    <SegmentedControl
      value="draft"
      options={options}
      onChange={(value) => {
        expectTypeOf(value).toEqualTypeOf<"draft" | "published">();
        onChange(value);
      }}
      onValueChange={(value) => {
        expectTypeOf(value).toEqualTypeOf<"draft" | "published">();
        onValueChange(value);
      }}
    />,
  );

  fireEvent.click(screen.getByRole("radio", { name: "Published" }));
  expect(onValueChange.mock.calls).toEqual([["published"]]);
  expect(onChange).not.toHaveBeenCalled();
});

it("delivers a segment value through the legacy callback alone", () => {
  const onChange = vi.fn();
  render(<SegmentedControl value="draft" options={options} onChange={onChange} />);

  fireEvent.click(screen.getByRole("radio", { name: "Published" }));
  expect(onChange.mock.calls).toEqual([["published"]]);
});

it.each(["legacy", "preferred"] as const)("delivers the date through the %s callback", (mode) => {
  const onChange = vi.fn();
  const onValueChange = vi.fn();
  render(
    <DateField
      ariaLabel="Due date"
      value="2026-05-15"
      onChange={onChange}
      onValueChange={mode === "preferred" ? onValueChange : undefined}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Due date" }));
  fireEvent.click(screen.getByRole("button", { name: /May 16.*2026/ }));

  expect(onChange.mock.calls).toEqual(mode === "legacy" ? [["2026-05-16"]] : []);
  expect(onValueChange.mock.calls).toEqual(mode === "preferred" ? [["2026-05-16"]] : []);
});
