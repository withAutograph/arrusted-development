import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";

import { withPendingDrafts, type CanvasRecord } from "../client";
import { createMemoryCanvasClient } from "../memory-client";
import { readRecordNames, recordNameKey, useRecordNames, type RecordRef } from "../record-names";
import { useRecordNames as useStagedNames } from "../review-labels";
import { definition, edit, ids, memory, text } from "./fixture";

const asOf = "2026-10-01";
const person = definition.models[0];
const group = { ...person, id: "m_group", name: "group", label: "Group" };
const unavailable = { ...person, id: "m_unavailable", name: "unavailable", label: "Unavailable" };
const recordId = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const ref = (modelId: string, value: string): RecordRef => [modelId, { type: "record_id", value }];

test("names over 100 records in bounded lists by model and settles every reference", async () => {
  const people = Array.from({ length: 101 }, (_, index) => ({
    id: recordId(index),
    values: { f_name: text(index === 99 ? " " : `Person ${index}`) },
  }));
  const missing = recordId(101);
  const { client } = createMemoryCanvasClient({
    definition: { ...definition, models: [person, group, unavailable] },
    rows: {
      [person.id]: [...people, { id: recordId(102), values: { f_name: text("Unreferenced") } }],
      [group.id]: [{ id: people[0]!.id, values: { f_name: text("Design") } }],
    },
    session: { id: ids.session, title: "Review", as_of: asOf },
  });
  const session = await client.session.request({ operation: "get", ...edit(), overlay: false });
  const list = client.data.list;
  const read = vi
    .spyOn(client.data, "list")
    .mockImplementation((modelId, query) =>
      modelId === unavailable.id
        ? Promise.reject(new Error("authorization_denied"))
        : list(modelId, query),
    );
  const refs = [
    ...people.map(({ id }) => ref(person.id, id)),
    ref(person.id, missing),
    ref(person.id, people[0]!.id),
    ref(group.id, people[0]!.id),
    ref(unavailable.id, people[0]!.id),
    ref("unknown_model", people[0]!.id),
  ];
  const { result } = renderHook(() =>
    useRecordNames(client, { session, generation: 1 }, refs, { overlay: false }),
  );

  expect(result.current.settled(person.id, missing)).toBe(false);
  await waitFor(() => expect(result.current.settled(person.id, missing)).toBe(true));

  expect(read).toHaveBeenCalledTimes(4);
  expect(read).toHaveBeenCalledWith(person.id, {
    asOf,
    select: ["id", "name"],
    where: [{ field: "id", op: "in", value: people.slice(0, 100).map(({ id }) => id) }],
    limit: 100,
  });
  expect(read).toHaveBeenCalledWith(person.id, {
    asOf,
    select: ["id", "name"],
    where: [{ field: "id", op: "in", value: [people[100]!.id, missing] }],
    limit: 2,
  });
  for (const [index, { id }] of people.entries())
    expect(result.current(person.id, id)).toBe(
      index === 99 ? "Untitled Person" : `Person ${index}`,
    );
  expect(result.current(group.id, people[0]!.id)).toBe("Design");
  expect(result.current(person.id, recordId(102))).toBeUndefined();
  for (const [modelId, id] of [
    [person.id, missing],
    [unavailable.id, people[0]!.id],
    ["unknown_model", people[0]!.id],
  ] as const) {
    expect(result.current(modelId, id)).toBeUndefined();
    expect(result.current.settled(modelId, id)).toBe(true);
  }
});

test("uses published titles in Review and effective pending and staged titles in Work", async () => {
  const scenario = memory({ drafts: true });
  const { client } = scenario;
  const name = (record_id: string, title: string) => ({
    model_id: person.id,
    record_id,
    field_id: "f_name",
    value: text(title),
  });
  scenario.seedDraft({
    actorId: "author",
    as_of: asOf,
    changes: [name(ids.ada, "Pending Ada"), name(ids.bo, "Pending Bo")],
    creates: [{ model_id: person.id, record_id: recordId(0), values: { f_name: text("New") } }],
  });
  await client.session.request({
    operation: "stage",
    ...edit(),
    changes: [name(ids.ada, "Staged Ada")],
  });
  const session = await client.session.request({ operation: "get", ...edit(), overlay: false });
  const work = withPendingDrafts(client, true);
  const refs = [ref(person.id, ids.ada), ref(person.id, ids.bo), ref(person.id, recordId(0))];
  const { result } = renderHook(() => ({
    published: useRecordNames(work, { session, generation: 1 }, refs, { overlay: false }),
    working: useRecordNames(work, { session, generation: 1 }, refs),
  }));

  await waitFor(() => {
    expect(result.current.published(person.id, ids.ada)).toBe("Ada");
    expect(result.current.published(person.id, ids.bo)).toBe("Bo");
    expect(result.current.published(person.id, recordId(0))).toBeUndefined();
    expect(result.current.working(person.id, ids.ada)).toBe("Staged Ada");
    expect(result.current.working(person.id, ids.bo)).toBe("Pending Bo");
    expect(result.current.working(person.id, recordId(0))).toBe("New");
  });
});

test.each(["client", "session", "date", "overlay"] as const)(
  "waits for authorized names when the %s changes",
  async (changed) => {
    const { client } = memory();
    const session = await client.session.request({ operation: "get", ...edit(), overlay: false });
    const refs = [ref(person.id, ids.ada)];
    const generation = 1;
    const initialProps = { client, session, overlay: false };
    const { result, rerender } = renderHook(
      (props) => useRecordNames(props.client, { session: props.session, generation }, refs, props),
      { initialProps },
    );
    await waitFor(() => expect(result.current(person.id, ids.ada)).toBe("Ada"));
    expect(result.current.settled(person.id, ids.ada)).toBe(true);

    const pending = Promise.withResolvers<CanvasRecord[]>();
    const read = vi.spyOn(client.data, "list").mockReturnValue(pending.promise);
    const next = {
      client: changed === "client" ? { ...client } : client,
      session: {
        ...session,
        id: changed === "session" ? recordId(0) : session.id,
        as_of: changed === "date" ? "2026-10-02" : asOf,
      },
      overlay: changed === "overlay",
    };
    rerender(next);

    expect(read).toHaveBeenCalledTimes(1);
    expect(result.current(person.id, ids.ada)).toBeUndefined();
    expect(result.current.settled(person.id, ids.ada)).toBe(false);

    await act(async () => pending.resolve([]));
    expect(result.current(person.id, ids.ada)).toBeUndefined();
    expect(result.current.settled(person.id, ids.ada)).toBe(true);
  },
);

test("a private sibling field does not hide a readable title in Review or staged changes", async () => {
  const { client } = memory();
  const change = {
    model_id: person.id,
    record_id: ids.ada,
    field_id: "f_name",
    value: text("Ada II"),
  };
  await client.session.request({ operation: "stage", ...edit(), changes: [change] });
  const session = await client.session.request({ operation: "get", ...edit(), overlay: false });
  const { entries } = await client.session.request({
    operation: "entries",
    session_id: session.id,
  });
  const list = client.data.list;
  const read = vi.spyOn(client.data, "list").mockImplementation((modelId, query) => {
    if (!query.select || query.select.some((field) => field !== "id" && field !== "name")) {
      return Promise.reject(new Error("authorization_denied"));
    }
    return list(modelId, query);
  });
  const refs = [ref(person.id, ids.ada)];
  const { result } = renderHook(() => ({
    review: useRecordNames(client, { session, generation: 1 }, refs, { overlay: false }),
    staged: useStagedNames(client, { sessionId: session.id, asOf, generation: 1, entries }),
  }));
  await waitFor(() => {
    expect(result.current.review(person.id, ids.ada)).toBe("Ada");
    expect(result.current.staged.recordName(change)).toBe("Ada II");
  });
  expect(read).toHaveBeenCalledTimes(2);
  for (const [, query] of read.mock.calls) expect(query.select).toEqual(["id", "name"]);
});

test("a model with no title checks only for the record ID", async () => {
  const model = { ...person, fields: person.fields.filter((field) => field.type !== "text") };
  const { client } = createMemoryCanvasClient({
    definition: { ...definition, models: [model] },
    rows: { [model.id]: [{ id: ids.ada, values: {} }] },
    session: { id: ids.session, title: "Review", as_of: asOf },
  });
  const session = await client.session.request({ operation: "get", ...edit(), overlay: false });
  const read = vi.spyOn(client.data, "list");
  const refs = [ref(model.id, ids.ada)];
  const { result } = renderHook(() => useRecordNames(client, { session, generation: 1 }, refs));
  await waitFor(() => expect(result.current(model.id, ids.ada)).toBe("Untitled Person"));
  expect(read.mock.calls[0]?.[1].select).toEqual(["id"]);
});

test("isolates malformed keys so readable canonical neighbors still resolve", async () => {
  const { client } = memory();
  const list = client.data.list;
  const read = vi.spyOn(client.data, "list").mockImplementation((modelId, query) => {
    const eq = query.where?.find((filter) => filter.op === "eq");
    if (eq?.value === "not-a-uuid") return Promise.reject(new Error("contract_validation_failed"));
    return list(modelId, query);
  });
  const missing = recordId(99);
  const names = await readRecordNames(client, { asOf, work: { sessionId: ids.session } }, [
    ref(person.id, ids.ada),
    ref(person.id, "not-a-uuid"),
    ref(person.id, missing),
    ref(person.id, ids.bo),
    ref(person.id, ids.ada),
  ]);
  expect(names.get(recordNameKey(person.id, { type: "record_id", value: ids.ada }))).toBe("Ada");
  expect(names.get(recordNameKey(person.id, { type: "record_id", value: ids.bo }))).toBe("Bo");
  expect(
    names.get(recordNameKey(person.id, { type: "record_id", value: missing })),
  ).toBeUndefined();
  expect(
    names.get(recordNameKey(person.id, { type: "record_id", value: "not-a-uuid" })),
  ).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledWith(person.id, {
    asOf,
    select: ["id", "name"],
    work: { sessionId: ids.session },
    where: [{ field: "id", op: "in", value: [ids.ada, missing, ids.bo] }],
    limit: 3,
  });
  expect(read).toHaveBeenCalledWith(person.id, {
    asOf,
    select: ["id", "name"],
    work: { sessionId: ids.session },
    where: [{ field: "id", op: "eq", value: "not-a-uuid" }],
    limit: 1,
  });
});

test("a fresh read removes revoked identifying context and names from staged work", async () => {
  const { client } = memory();
  const change = {
    model_id: person.id,
    record_id: ids.ada,
    field_id: "f_name",
    value: text("Ada II"),
  };
  await client.session.request({ operation: "stage", ...edit(), changes: [change] });
  const session = await client.session.request({ operation: "get", ...edit(), overlay: false });
  const { entries } = await client.session.request({
    operation: "entries",
    session_id: session.id,
  });
  const source = {
    ...client,
    definition: { ...client.definition, models: [{ ...person, identifying_fields: ["f_team"] }] },
  };
  let denied: string | undefined;
  vi.spyOn(source.data, "list").mockImplementation(async (_, query) => {
    if (denied && query.select?.includes(denied))
      throw Object.assign(new Error("restricted"), { envelope: { code: "authorization_denied" } });
    return [{ id: ids.ada, name: "Ada II", team: "eng" }];
  });
  const { result, rerender } = renderHook(
    (generation: number) =>
      useStagedNames(source, { sessionId: session.id, asOf, generation, entries }),
    { initialProps: 1 },
  );
  await waitFor(() => expect(result.current.recordName(change)).toBe("Ada II · Engineering"));
  denied = "team";
  rerender(2);
  await waitFor(() => expect(result.current.recordName(change)).toBe("Ada II"));
  denied = "name";
  rerender(3);
  await waitFor(() => expect(result.current.recordName(change)).toBe("Person"));
});
