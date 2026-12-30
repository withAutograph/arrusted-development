// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Button } from "../../components/Button";
import { SchemaFormComposition } from "../SchemaForm";
import { validateSchemaFormSpec } from "../SchemaForm.validation";

afterEach(cleanup);

it("submits once from a sheet footer only when native constraints pass", async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn();
  const onFieldChange = vi.fn();
  const form = (value: number | null) => (
    <>
      <SchemaFormComposition
        formId="progress"
        spec={{
          type: "schema_form",
          config: validateSchemaFormSpec({
            fields: [
              {
                id: "percent",
                label: "Progress",
                control: "number",
                value,
                min: 0,
                max: 100,
                step: 1,
                required: true,
              },
            ],
          }),
        }}
        onSubmit={onSubmit}
        onFieldChange={onFieldChange}
      />
      <Button type="submit" form="progress">
        Save
      </Button>
    </>
  );
  const { rerender } = render(form(null));
  const input = screen.getByRole("spinbutton");
  expect(input).toHaveAttribute("name", "percent");
  expect(input).toBeRequired();
  const submit = screen.getByRole("button");
  for (const value of [null, 120, 1.5, -1, 0, 100]) {
    rerender(form(value));
    onSubmit.mockClear();
    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledTimes(value === 0 || value === 100 ? 1 : 0);
  }
  await user.clear(input);
  expect(onFieldChange).toHaveBeenCalledWith("percent", null);
});

it("passes names and required through to the other native controls", () => {
  const config = validateSchemaFormSpec({
    fields: [
      { id: "title", name: "headline", control: "text" },
      { id: "notes", control: "textarea" },
      { id: "due", control: "date" },
      { id: "status", control: "select", options: [{ label: "Done", value: "done" }] },
      { id: "agree", control: "checkbox" },
    ].map((field) => ({ ...field, label: field.id, required: true })),
  });
  const { container } = render(<SchemaFormComposition spec={{ type: "schema_form", config }} />);
  for (const name of ["headline", "notes", "due", "status", "agree"]) {
    expect(container.querySelector(`[name="${name}"]`)).toBeRequired();
  }
});
