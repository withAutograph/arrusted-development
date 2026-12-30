import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vite-plus/test";

import type { CanvasClient } from "../client";
import { createMemoryCanvasClient } from "../memory-client";
import { readRecordNames, recordNameKey } from "../record-names";
import { RecordDrawer, RecordPanel } from "../record-panel";
import {
  change,
  gridDefinition,
  gridMemory,
  gridRows,
  personId,
  projectId,
  sessionId,
  stageAs,
  turns,
} from "../stories/fixtures/grid";
import { useCanvasSession } from "../use-canvas-session";
import { text } from "./fixture";

const asOf = "2026-10-01";
const project = gridDefinition.models[0];
const person = gridDefinition.models[1];
const restricted = { ...person, id: "m_restricted", name: "restricted", label: "Restricted" };
const key = (value: string) => ({ type: "record_id" as const, value });
const link = (id: string) => ({ type: "relation" as const, value: key(id) });

function restrictLinkedReads(client: CanvasClient) {
  const list = client.data.list;
  return vi.spyOn(client.data, "list").mockImplementation(async (modelId, query) => {
    if (modelId === restricted.id) throw new Error("authorization_denied");
    if (modelId !== person.id) return list(modelId, query);
    if (
      !query.select?.includes("name") ||
      query.select.some((field) => field !== "id" && field !== "name")
    )
      throw new Error("authorization_denied");
    return (await list(modelId, query)).map(({ id, name }) => ({ id, name }));
  });
}

function mount(client: CanvasClient, surface: "panel" | "drawer" = "panel") {
  function Harness() {
    const session = useCanvasSession(client, sessionId);
    if (session.status !== "ready") return null;
    const source = { client, session, modelId: project.id, recordId: projectId(1) };
    return surface === "drawer" ? (
      <RecordDrawer {...source} onClose={() => {}} />
    ) : (
      <RecordPanel {...source} />
    );
  }
  render(<Harness />);
  return surface === "drawer"
    ? screen.findByRole("dialog", { name: "Billing migration" })
    : screen.findByRole("article");
}

it.each(["panel", "drawer"] as const)(
  "names the %s links for a title-only reader and falls back for denied links",
  async (surface) => {
    const reviewers = {
      id: "f_reviewers",
      name: "reviewers",
      label: "Reviewers",
      type: "relation_list",
      target_model: person.id,
      required: false,
      readOnly: true,
    } as const;
    const restrictedOwner = {
      ...reviewers,
      id: "f_restricted_owner",
      name: "restricted_owner",
      label: "Restricted owner",
      type: "relation",
      target_model: restricted.id,
    } as const;
    const rows = gridRows(1);
    const firstProject = rows[project.id]![0]!;
    const deniedId = personId(7);
    const { client } = createMemoryCanvasClient({
      definition: {
        ...gridDefinition,
        models: [
          { ...project, fields: [...project.fields, reviewers, restrictedOwner] },
          person,
          restricted,
        ],
      },
      rows: {
        ...rows,
        [project.id]: [
          {
            ...firstProject,
            values: {
              ...firstProject.values,
              [reviewers.id]: {
                type: "relation_list",
                value: [key(personId(3)), key(personId(2))],
              },
              [restrictedOwner.id]: link(deniedId),
            },
          },
        ],
        [restricted.id]: [{ id: deniedId, values: { f_person_name: text("Private owner") } }],
      },
      session: { id: sessionId, title: "Q4 planning", as_of: asOf },
    });
    const reads = restrictLinkedReads(client);
    const panel = await mount(client, surface);
    const view = within(panel);

    await view.findByText("Maya Okafor");
    expect(
      Array.from(panel.querySelectorAll("[data-relation-chip]"), (chip) => chip.textContent),
    ).toEqual(["Priya Natarajan", "Daniel Reyes"]);
    expect(view.getByText("Unknown record")).toBeInTheDocument();
    expect(panel).not.toHaveTextContent("Private owner");
    for (const id of [personId(1), personId(2), personId(3), deniedId])
      expect(panel).not.toHaveTextContent(id);
    expect(reads).toHaveBeenCalledWith(
      person.id,
      expect.objectContaining({ asOf, work: { sessionId }, select: ["id", "name"] }),
    );
    expect(reads).toHaveBeenCalledWith(restricted.id, expect.anything());
  },
);

it("names the staged, original, replaced and current owner in the panel", async () => {
  const scenario = gridMemory(1);
  const { client } = scenario;
  await stageAs(client.session, [
    change(1, "f_owner", link(personId(3))),
    {
      model_id: person.id,
      record_id: personId(2),
      field_id: "f_person_name",
      value: text("Daniel in Work"),
    },
  ]);
  await stageAs(scenario.asAgent(turns.first), [change(1, "f_owner", link(personId(2)))]);
  scenario.writeCanonical(project.id, projectId(1), { f_owner: link(personId(4)) });
  restrictLinkedReads(client);
  const panel = await mount(client);

  await waitFor(() => {
    expect(panel).toHaveTextContent("Daniel in Work");
    expect(panel).toHaveTextContent("was Maya Okafor");
    expect(panel).toHaveTextContent("Agent replaced your Priya Natarajan");
    expect(panel).toHaveTextContent("Changed since the edit: now Tomás Lindqvist");
  });
  for (const n of [1, 2, 3, 4]) expect(panel).not.toHaveTextContent(personId(n));
});

it.each([false, true])(
  "shows linked records and respects canDraft=%s for changing them",
  async (canDraft) => {
    const reviewers = {
      id: "f_reviewers",
      name: "reviewers",
      label: "Reviewers",
      type: "relation_list",
      target_model: person.id,
      required: false,
      readOnly: false,
    } as const;
    const rows = gridRows(1);
    const firstProject = rows[project.id]![0]!;
    const { client } = createMemoryCanvasClient({
      definition: {
        ...gridDefinition,
        models: [{ ...project, fields: [...project.fields, reviewers] }, person],
      },
      rows: {
        ...rows,
        [project.id]: [
          {
            ...firstProject,
            values: {
              ...firstProject.values,
              [reviewers.id]: { type: "relation_list", value: [key(personId(3))] },
            },
          },
        ],
      },
      session: { id: sessionId, title: "Q4 planning", as_of: asOf },
      drafts: { canApprove: false },
    });
    client.drafts = { ...client.drafts!, canDraft };
    const drawer = within(await mount(client, "drawer"));
    expect(await drawer.findByText("Priya Natarajan")).toBeInTheDocument();
    const remove = drawer.queryByRole("button", { name: "Remove Priya Natarajan" });
    expect(Boolean(remove)).toBe(canDraft);
    if (remove !== null) {
      fireEvent.click(remove);
      await waitFor(() =>
        expect(
          drawer.queryByRole("button", { name: "Remove Priya Natarajan" }),
        ).not.toBeInTheDocument(),
      );
    } else {
      expect(drawer.queryByRole("combobox", { name: "Add Person" })).not.toBeInTheDocument();
    }
  },
);

it("restores a replaced link even while its title read is pending", async () => {
  const scenario = gridMemory(1);
  const { client } = scenario;
  await stageAs(client.session, [change(1, "f_owner", link(personId(3)))]);
  await stageAs(scenario.asAgent(turns.first), [change(1, "f_owner", link(personId(2)))]);
  const list = client.data.list.bind(client.data);
  const names = Promise.withResolvers<void>();
  const reading = vi.fn();
  vi.spyOn(client.data, "list").mockImplementation(async (modelId, query) => {
    if (modelId === person.id) {
      reading();
      await names.promise;
    }
    return list(modelId, query);
  });
  const panel = await mount(client);
  try {
    await waitFor(() => expect(reading).toHaveBeenCalled());
    expect(panel).not.toHaveTextContent("Agent replaced your Unknown record");
    fireEvent.click(within(panel).getByRole("button", { name: "Restore yours" }));
    await waitFor(() => expect(panel.querySelector("[data-replaced-yours]")).toBeNull());
  } finally {
    names.resolve();
  }
  await within(panel).findByText("Priya Natarajan");
});

it("distinguishes duplicate titles with identifying fields, omits denied fields, and preserves historical labels", async () => {
  const reviewers = {
    id: "f_reviewers",
    name: "reviewers",
    label: "Reviewers",
    type: "relation_list",
    target_model: person.id,
    required: false,
    readOnly: false,
  } as const;
  const location = {
    id: "f_location",
    name: "location",
    label: "Location",
    type: "text",
    required: false,
    readOnly: false,
  } as const;
  const identifiedPerson = {
    ...person,
    display_field_id: "f_person_name",
    identifying_fields: ["f_role", "f_location"],
    fields: [...person.fields, location],
  };
  const identifiedProject = {
    ...project,
    display_field_id: "f_name",
    identifying_fields: ["f_client"],
    fields: [...project.fields, reviewers],
  };
  const rows = gridRows(1);
  const firstProject = rows[project.id]![0]!;
  const { client } = createMemoryCanvasClient({
    definition: {
      ...gridDefinition,
      models: [identifiedProject, identifiedPerson],
    },
    rows: {
      [project.id]: [
        {
          ...firstProject,
          values: {
            ...firstProject.values,
            f_owner: link(personId(1)),
            [reviewers.id]: {
              type: "relation_list",
              value: [key(personId(1)), key(personId(2))],
            },
          },
        },
      ],
      [person.id]: [
        {
          id: personId(1),
          values: {
            f_person_name: text("Alex Chen"),
            f_role: text("Engineering lead"),
            f_location: text("US"),
          },
        },
        {
          id: personId(2),
          values: {
            f_person_name: text("Alex Chen"),
            f_role: text("Product manager"),
            f_location: text("UK"),
          },
        },
        ...Array.from({ length: 100 }, (_, i) => ({
          id: personId(i + 3),
          values: {
            f_person_name: text(`Extra ${String(i).padStart(3, "0")}`),
            f_role: text("Specialist"),
          },
        })),
      ],
    },
    session: { id: sessionId, title: "Q4 planning", as_of: asOf },
  });

  // Panel heading and linked chips distinguish both equal titles.
  const panel = await mount(client);
  await within(panel).findByRole("heading", { name: "Billing migration · Northwind" });
  await waitFor(() =>
    expect(
      Array.from(
        panel.querySelectorAll("[data-relation-chip]"),
        (chip) => chip.querySelector("span")?.textContent,
      ),
    ).toEqual(["Alex Chen · Engineering lead · US", "Alex Chen · Product manager · UK"]),
  );

  fireEvent.click(await within(panel).findByRole("button", { name: "Load more" }));
  await within(panel).findByRole("option", { name: "Extra 099 · Specialist" });

  // Denied identifying field (`role`) is omitted cleanly without failing or exposing its value,
  // while historical `asOf` reads never fall back to current values.
  const historicalDate = "2025-04-01";
  const list = client.data.list.bind(client.data);
  const spy = vi.spyOn(client.data, "list").mockImplementation(async (modelId, query) => {
    if (modelId === person.id && query.select?.includes("role"))
      throw Object.assign(new Error("restricted"), { envelope: { code: "authorization_denied" } });
    const items = await list(modelId, query);
    if (modelId === person.id && query.asOf === historicalDate) {
      return items.map((item) =>
        Object.hasOwn(item, "location") ? { ...item, location: "CA" } : item,
      );
    }
    return items;
  });
  const historicalNames = await readRecordNames(
    client,
    { asOf: historicalDate, work: { sessionId } },
    [
      [person.id, key(personId(1))],
      [person.id, key(personId(2))],
    ],
  );
  expect(historicalNames.get(recordNameKey(person.id, key(personId(1))))).toBe("Alex Chen · CA");
  expect(historicalNames.get(recordNameKey(person.id, key(personId(2))))).toBe("Alex Chen · CA");
  expect([...historicalNames.values()].join(" ")).not.toContain("Engineering lead");
  expect(
    spy.mock.calls
      .filter(([modelId]) => modelId === person.id)
      .every(([, query]) => query.asOf === historicalDate),
  ).toBe(true);

  // A refresh invalidates both the visible options and earlier pages.
  await stageAs(client.session, [change(1, "f_client", text("New client"))]);
  await within(panel).findByRole("option", { name: "Extra 000" });
  expect(panel).not.toHaveTextContent("Specialist");
  fireEvent.click(await within(panel).findByRole("button", { name: "Load more" }));
  await within(panel).findByRole("option", { name: "Extra 099" });
  expect(panel).not.toHaveTextContent("Specialist");
  const search = within(panel).getByRole("searchbox");
  fireEvent.change(search, { target: { value: "Extra 09" } });
  await stageAs(client.session, [change(1, "f_client", text("Another client"))]);
  await waitFor(() => expect(panel).toHaveTextContent("Another client"));
  expect(within(panel).getByRole("searchbox")).toHaveValue("Extra 09");
});
