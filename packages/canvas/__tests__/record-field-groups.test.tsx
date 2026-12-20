// The record panel shows a model's authored field groups: in their order, by
// schema field id, without empty groups or hidden fields, with the fields no
// group names still shown, and without any read of its own.
import { render, screen, waitFor, within } from "@testing-library/react";
import type { DataDefinition, DataModel } from "@autograph/generated-app-runtime/data";
import { describe, expect, it } from "vite-plus/test";

import { createMemoryCanvasClient } from "../memory-client";
import { fieldSections, RecordDrawer, RecordPanel } from "../record-panel";
import { useCanvasSession } from "../use-canvas-session";
import { gridDefinition, gridRows, projectId, sessionId } from "../stories/fixtures/grid";

const [project, person] = gridDefinition.models;

/** The grid fixture's project, with a retired column and authored groups. */
function groupedDefinition(groups: DataModel["field_groups"]): DataDefinition {
  return {
    ...gridDefinition,
    models: [
      {
        ...project,
        fields: [
          ...project.fields,
          {
            id: "f_legacy_code",
            name: "legacy_code",
            label: "Legacy code",
            type: "text",
            required: false,
            readOnly: false,
            lifecycle: "retired",
          },
        ],
        ...(groups === undefined ? {} : { field_groups: groups }),
      },
      person,
    ],
  } as DataDefinition;
}

// Field ids, not their generated names (`budget`, `status`, ...), and an order
// unlike the schema's.
const groups = [
  { id: "money", label: "Money", fields: ["f_budget", "f_estimate"] },
  { id: "retired", label: "Retired", fields: ["f_legacy_code"] },
  { id: "progress", label: "Progress", fields: ["f_status", "f_missing"] },
] as const;

function memoryFor(definition: DataDefinition) {
  const memory = createMemoryCanvasClient({
    definition,
    rows: gridRows(3),
    session: { id: sessionId, title: "Q4 planning", as_of: "2026-10-01" },
  });
  const reads: string[] = [];
  const client = {
    ...memory.client,
    data: {
      ...memory.client.data,
      list: async (modelId: string, input: Parameters<typeof memory.client.data.list>[1]) => {
        // The panel's own reads are by key.
        if (input.limit === 1) reads.push(modelId);
        return memory.client.data.list(modelId, input);
      },
    },
  } as typeof memory.client;
  return { client, reads };
}

function mountPanel(definition: DataDefinition, drawer = false) {
  const { client, reads } = memoryFor(definition);
  function Harness() {
    const session = useCanvasSession(client, sessionId);
    if (session.status !== "ready") return null;
    const props = { client, session, modelId: "m_project", recordId: projectId(1) };
    return drawer ? <RecordDrawer {...props} onClose={() => {}} /> : <RecordPanel {...props} />;
  }
  render(<Harness />);
  return { reads };
}

const sectionFields = (heading: HTMLElement) =>
  [...heading.closest("section")!.querySelectorAll("[data-field-id]")].map((node) =>
    node.getAttribute("data-field-id"),
  );

describe("record field groups", () => {
  it("shows authored groups in order, then the ungrouped fields, with their values", async () => {
    const { reads } = mountPanel(groupedDefinition(groups));
    const panel = await screen.findByRole("article");
    await waitFor(() =>
      expect(panel.querySelector("[data-field-id='f_owner']")).toHaveTextContent("Maya Okafor"),
    );
    const headings = within(panel).getAllByRole("heading", { level: 3 });
    expect(headings.map((heading) => heading.textContent)).toEqual([
      "Money",
      "Progress",
      "Other fields",
    ]);
    expect(sectionFields(headings[0]!)).toEqual(["f_budget", "f_estimate"]);
    expect(sectionFields(headings[1]!)).toEqual(["f_status"]);
    expect(sectionFields(headings[2]!)).toEqual(["f_name", "f_client", "f_owner"]);
    expect(panel.querySelector("[data-field-id='f_status']")).toHaveTextContent("Planned");
    expect(panel.querySelector("[data-field-id='f_client']")).toHaveTextContent("Northwind");
    expect(panel.querySelector("[data-field-id='f_legacy_code']")).toBeNull();
    expect(within(panel).queryByText("Retired")).toBeNull();
    expect(within(panel).queryByText("Details")).toBeNull();
    // The same reads as without groups: the record, then its one link.
    expect(reads).toEqual(["m_project", "m_person"]);
  });

  it("keeps one Details section when no groups are authored", async () => {
    const { reads } = mountPanel(groupedDefinition(undefined));
    const panel = await screen.findByRole("article");
    await waitFor(() =>
      expect(panel.querySelector("[data-field-id='f_owner']")).toHaveTextContent("Maya Okafor"),
    );
    const headings = within(panel).getAllByRole("heading", { level: 3 });
    expect(headings.map((heading) => heading.textContent)).toEqual(["Details"]);
    expect(sectionFields(headings[0]!)).toEqual([
      "f_name",
      "f_client",
      "f_status",
      "f_estimate",
      "f_budget",
      "f_owner",
    ]);
    expect(reads).toEqual(["m_project", "m_person"]);
  });

  it("the drawer heads each group and drops one left with only the record's name", async () => {
    mountPanel(
      groupedDefinition([{ id: "identity", label: "Identity", fields: ["f_name"] }, ...groups]),
      true,
    );
    const drawer = await screen.findByRole("dialog", { name: "Billing migration" });
    await waitFor(() =>
      expect(drawer.querySelector("[data-field-id='f_owner']")).toHaveTextContent("Maya Okafor"),
    );
    expect(
      within(drawer)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(["Money", "Progress", "Other fields"]);
    expect(within(drawer).queryByText("Identity")).toBeNull();
    expect(drawer.querySelector("[data-field-id='f_name']")).toBeNull();
  });
});

describe("fieldSections", () => {
  const fields = [
    { id: "f_a", label: "A" },
    { id: "f_b", label: "B" },
  ];

  it("stays flat without groups, or when no group has a shown field", () => {
    for (const authored of [undefined, [], [{ id: "g", label: "G", fields: ["f_hidden"] }]])
      expect(fieldSections(fields, authored)).toEqual({
        grouped: false,
        sections: [{ id: "details", title: "Details", fields }],
      });
  });

  it("places a field once, in the first group that names it", () => {
    expect(
      fieldSections(fields, [
        { id: "one", label: "One", fields: ["f_b"] },
        { id: "two", label: "Two", fields: ["f_b", "f_a"] },
      ]).sections.map((section) => [section.title, section.fields.map((field) => field.id)]),
    ).toEqual([
      ["One", ["f_b"]],
      ["Two", ["f_a"]],
    ]);
  });
});
