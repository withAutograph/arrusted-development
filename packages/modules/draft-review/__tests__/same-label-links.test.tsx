// The stock Review diff cell when two different linked records read the same.
import { render } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";

import type { FieldDiff, FieldValue } from "@contracts";

import { DiffCell } from "../components/diff-cell";
import type { ColumnSpec, RelationLabelLookup } from "../helpers/cards";

const column: ColumnSpec = { field_id: "owner", label: "Owner", type: "relation" };
const listColumn: ColumnSpec = { field_id: "reviewers", label: "Reviewers", type: "relation" };

// Two people share a name; a third has their own; a fourth is out of view.
const names: Record<string, string> = {
  "person-a": "Sam Lee",
  "person-b": "Sam Lee",
  "person-c": "Ada Park",
};
const relationLabel: RelationLabelLookup = (_field, key) => names[key.value] ?? "a Person record";

const link = (id: string): FieldValue => ({
  type: "relation",
  value: { type: "record_id", value: id },
});
const links = (...ids: string[]): FieldValue => ({
  type: "relation_list",
  value: ids.map((value) => ({ type: "record_id" as const, value })),
});

function renderDiff(diff: FieldDiff, spec: ColumnSpec = column) {
  return render(<DiffCell diff={diff} column={spec} relationLabel={relationLabel} />).container;
}

function note(container: HTMLElement): string | null {
  return container.querySelector("[data-same-label-change]")?.textContent ?? null;
}

describe("DiffCell: links between records with identical labels", () => {
  it("says a same-name link moved to a different record", () => {
    const view = renderDiff({
      field_id: "owner",
      before: link("person-a"),
      after: link("person-b"),
    });
    expect(view.querySelector("s")?.textContent).toBe("Sam Lee");
    expect(note(view)).toBe("Linked record changed");
  });

  it("adds nothing when the link is unchanged", () => {
    const view = renderDiff({
      field_id: "owner",
      before: link("person-a"),
      after: link("person-a"),
    });
    expect(note(view)).toBeNull();
  });

  it("adds nothing to a normal name change", () => {
    const view = renderDiff({
      field_id: "owner",
      before: link("person-a"),
      after: link("person-c"),
    });
    expect(view.textContent).toBe("Sam Lee→Ada Park");
    expect(note(view)).toBeNull();
  });

  it("explains two records the app cannot name, without their IDs", () => {
    const view = renderDiff({
      field_id: "owner",
      before: link("hidden-1"),
      after: link("hidden-2"),
    });
    expect(note(view)).toBe("Linked record changed");
    expect(view.textContent).not.toContain("hidden-1");
    expect(view.textContent).not.toContain("hidden-2");
  });

  it("covers link lists, including a reorder of same-name records", () => {
    const swapped = renderDiff(
      {
        field_id: "reviewers",
        before: links("person-a", "person-c"),
        after: links("person-b", "person-c"),
      },
      listColumn,
    );
    expect(note(swapped)).toBe("Linked records changed");

    const reordered = renderDiff(
      {
        field_id: "reviewers",
        before: links("person-a", "person-b"),
        after: links("person-b", "person-a"),
      },
      listColumn,
    );
    expect(note(reordered)).toBe("Same records in a different order");

    const same = renderDiff(
      {
        field_id: "reviewers",
        before: links("person-a", "person-b"),
        after: links("person-a", "person-b"),
      },
      listColumn,
    );
    expect(note(same)).toBeNull();
  });

  it("leaves scalar changes and deletions alone", () => {
    const text = renderDiff(
      {
        field_id: "title",
        before: { type: "text", value: "Lead" },
        after: { type: "text", value: "Lead" },
      },
      { field_id: "title", label: "Title", type: "text" },
    );
    expect(note(text)).toBeNull();

    const deleted = render(
      <DiffCell
        diff={{ field_id: "owner", before: link("person-a"), after: link("person-b") }}
        column={column}
        relationLabel={relationLabel}
        previousOnly
      />,
    ).container;
    expect(note(deleted)).toBeNull();
  });

  it("does not guess when a side names its record by lookup", () => {
    const view = renderDiff({
      field_id: "owner",
      before: link("person-a"),
      after: {
        type: "relation",
        value: { type: "lookup_or_create", value: { label: "Sam Lee" } },
      },
    });
    expect(note(view)).toBeNull();
  });
});
