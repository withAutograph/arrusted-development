// @vitest-environment jsdom

import type { ChangeEvent } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Select, TextArea, TextField } from "../FormControls";

afterEach(cleanup);

it("delivers both the native event from a spread and the value for native fields", () => {
  const onValueChange = vi.fn();
  const onNativeChange = vi.fn();
  const registration = {
    name: "category",
    onChange(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) {
      onNativeChange(event.type, event.target, event.currentTarget, event.currentTarget.value);
    },
  };
  render(
    <>
      <TextField {...registration} aria-label="Name" onValueChange={onValueChange} />
      <TextArea {...registration} aria-label="Notes" onValueChange={onValueChange} />
      <Select
        {...registration}
        aria-label="Category"
        options={[
          { value: "group-a", label: "Group A" },
          { value: "group-b", label: "Group B" },
        ]}
        onValueChange={onValueChange}
      />
    </>,
  );

  const input = screen.getByRole("textbox", { name: "Name" });
  const textarea = screen.getByRole("textbox", { name: "Notes" });
  const select = screen.getByRole("combobox", { name: "Category" });
  fireEvent.change(input, { target: { value: "Acme" } });
  fireEvent.change(textarea, { target: { value: "New notes" } });
  fireEvent.change(select, { target: { value: "group-b" } });

  expect(onNativeChange.mock.calls).toEqual([
    ["change", input, input, "Acme"],
    ["change", textarea, textarea, "New notes"],
    ["change", select, select, "group-b"],
  ]);
  expect(onValueChange.mock.calls).toEqual([["Acme"], ["New notes"], ["group-b"]]);
});

describe("Select", () => {
  it("uses the shared inset caret instead of native browser chrome", () => {
    const { container } = render(
      <Select
        aria-label="Category"
        value="group-a"
        options={[{ value: "group-a", label: "Group A" }]}
      />,
    );

    expect(screen.getByRole("combobox", { name: "Category" })).toHaveClass(
      "appearance-none",
      "pr-[var(--space-8)]",
    );
    expect(container.querySelector("svg")).toHaveClass(
      "right-[var(--space-3)]",
      "size-[var(--size-icon-sm)]",
      "text-[var(--color-text-muted)]",
    );
  });

  it("preserves the intrinsic-width contract for compact toolbar selects", () => {
    const { container } = render(
      <Select
        aria-label="Category"
        className="w-auto"
        size="sm"
        value="all"
        options={[{ value: "all", label: "All" }]}
      />,
    );

    expect(container.firstElementChild).toHaveClass("inline-block", "w-auto");
    expect(screen.getByRole("combobox", { name: "Category" })).toHaveClass("w-auto");
  });

  it("preserves max-width constraints on the select root wrapper", () => {
    const { container } = render(
      <Select
        aria-label="Status"
        className="max-w-[var(--size-editor-value-select-min)]"
        value="all"
        options={[{ value: "all", label: "All statuses" }]}
      />,
    );

    expect(container.firstElementChild).toHaveClass(
      "inline-block",
      "max-w-[var(--size-editor-value-select-min)]",
    );
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveClass(
      "max-w-[var(--size-editor-value-select-min)]",
    );
  });
});
