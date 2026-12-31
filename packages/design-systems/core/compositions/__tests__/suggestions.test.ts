import { expect, it } from "vite-plus/test";
import { getFilterOperators, validateFiltersForFields } from "../filters/filter-contract";
import { prefillSchemaForm, validateSchemaFormSpec } from "../SchemaForm.validation";

it("validates complete replacements against the same fields as the table", () => {
  const fields = [{ id: "cost", label: "Cost", type: "number" as const }];
  const view = {
    filters: [],
    sort: { columnId: "cost", direction: "ascending" },
    visibleColumnIds: ["cost"],
  };
  const replace = (proposal: unknown) => ({
    ...view,
    filters: validateFiltersForFields(proposal, fields),
  });
  const condition = { columnId: "cost", operator: "greater_than", value: 25 };
  expect(getFilterOperators(fields[0]!)).toContain(condition.operator);
  expect(replace([condition])).toEqual({ ...view, filters: [condition] });
  expect(replace([])).toEqual(view);
  for (const bad of [{ columnId: "hidden" }, { operator: "contains" }, { value: "25" }]) {
    expect(() => replace([condition, { ...condition, ...bad }])).toThrow();
  }
  expect(view.filters).toEqual([]);
});

it("prefills only visible editable fields and leaves incomplete drafts for review", () => {
  const form = validateSchemaFormSpec({
    fields: [
      { id: "name", label: "Name", control: "text", required: true },
      { id: "quantity", label: "Quantity", control: "number", min: 0, value: 1 },
      { id: "date", label: "Date", control: "date" },
      { id: "memo", label: "Memo", control: "textarea" },
      { id: "code", label: "Code", control: "text", hidden: true },
      { id: "owner", label: "Owner", control: "text", disabled: true },
      {
        id: "kind",
        label: "Kind",
        control: "select",
        options: [
          { value: "old", label: "Old", disabled: true },
          { value: "new", label: "New" },
        ],
      },
    ],
  });
  const next = prefillSchemaForm(form, {
    quantity: 0,
    kind: "new",
    memo: "One\nTwo",
    date: "2028-02-29",
  });
  expect(next.fields.map((f) => f.value)).toEqual([
    undefined,
    0,
    "2028-02-29",
    "One\nTwo",
    undefined,
    undefined,
    "new",
  ]);
  expect(next.fields[0]!.required).toBe(true);
  for (const bad of [
    { name: "One\nTwo" },
    { name: "One\rTwo" },
    { code: "x" },
    { owner: "x" },
    { other: "x" },
    { quantity: -1 },
    { quantity: "2" },
    { kind: "old" },
    { kind: "other" },
    { date: "2026-02-29" },
  ]) {
    expect(() => prefillSchemaForm(form, { quantity: 5, ...bad })).toThrow();
  }
  expect(form.fields[1]!.value).toBe(1);
});
