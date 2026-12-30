import { tablePreview } from "./preview";
import { KernelFailure } from "arrusted/server";
import { expect, test } from "vitest";
import {
  definition,
  fakeContext,
  recordId,
  otherRecordId,
} from "../../../packages/work-session-tools/__tests__/fixture";
import { detailGroups, exploreReader, recordName, resultLimit } from "./records";

const asOf = "2026-12-22";
const model = definition.models[0];
const viewer = {
  role: "viewer",
  model: "item",
  operations: ["read"],
  read_fields: ["$id", "owner"],
};
const editor = { ...viewer, role: "editor", read_fields: ["$id", "owner", "score"] };
const row = { record_id: recordId, values: { owner: { type: "text", value: "Elm" } } };

test("search uses published text and only requests titles, including without a policy", async () => {
  const { context, calls } = fakeContext(() => [row]);
  const result = await exploreReader(definition, context)(model, asOf, { query: "Elm" });
  expect(recordName(model, result[0]!)).toBe("Elm");
  expect(calls).toEqual([
    {
      operation: "kernel_data_query",
      input: expect.objectContaining({
        as_of: asOf,
        search: { query: "Elm", fields: ["owner"] },
        select: ["$id", "owner"],
        limit: resultLimit + 1,
      }),
    },
  ]);
  expect(calls[0]!.input).not.toHaveProperty("work");
});

test("a denied projection still allows narrower access and a missing record stays unavailable", async () => {
  const { context, calls } = fakeContext(({ input }) =>
    (input.select as string[]).includes("score")
      ? new KernelFailure({ code: "authorization_denied", message: "restricted" })
      : [row],
  );
  const read = exploreReader(definition, context, [editor, viewer]);
  const [record] = await read(model, asOf, { id: recordId });
  expect(calls).toHaveLength(2);
  expect(calls[1]!.input).toMatchObject({
    where: [{ field: "$id", op: "eq", value: recordId }],
    limit: 1,
  });
  expect(detailGroups(model, record!)).toEqual([
    { id: "", label: "Details", fields: [model.fields[0]] },
  ]);
  expect(await exploreReader(definition, context, [editor])(model, asOf, { id: recordId })).toEqual(
    [],
  );
  expect(
    await exploreReader(definition, fakeContext(() => []).context)(model, asOf, { id: recordId }),
  ).toEqual([]);
});

test("readable projections combine for the same record, with authored order and ungrouped fields", async () => {
  const { context } = fakeContext(({ input }) =>
    (input.select as string[]).includes("score")
      ? [{ ...row, values: { score: { type: "number", value: "12" } } }]
      : [row],
  );
  const [record] = await exploreReader(definition, context, [
    viewer,
    { ...editor, read_fields: ["$id", "score"] },
  ])(model, asOf, { id: recordId });
  const grouped = {
    ...model,
    field_groups: [
      { id: "a", label: "Metrics", fields: ["stage", "score"] },
      { id: "b", label: "Hidden", fields: ["notes"] },
    ],
  };
  expect(
    detailGroups(grouped, record!).map((group) => [
      group.label,
      group.fields.map((field) => field.id),
    ]),
  ).toEqual([
    ["Metrics", ["score"]],
    ["Other fields", ["owner"]],
  ]);
});

test("operational failures are not empty results", async () => {
  const { context } = fakeContext(() => new Error("database unavailable"));
  await expect(exploreReader(definition, context)(model, asOf, { query: "" })).rejects.toThrow(
    "database unavailable",
  );
});

test("a full page from a narrower grant still shows names readable through another grant", async () => {
  const rows = Array.from({ length: resultLimit + 1 }, (_, i) => ({
    record_id: recordId.slice(0, -1) + i,
  }));
  const { context, calls } = fakeContext(({ input }) =>
    input.where
      ? rows.slice(0, resultLimit).map((item) => ({ ...item, values: row.values }))
      : rows.map((item) => ({ ...item, values: {} })),
  );
  const records = await exploreReader(definition, context, [
    { ...editor, read_fields: ["$id", "score"] },
    viewer,
  ])(model, asOf, { query: "" });
  expect(calls[1]!.input).toMatchObject({
    as_of: asOf,
    select: ["$id", "owner"],
    where: [
      { field: "$id", op: "in", value: rows.slice(0, resultLimit).map((row) => row.record_id) },
    ],
  });
  expect(records.slice(0, resultLimit).map((row) => recordName(model, row))).toEqual(
    Array(resultLimit).fill("Elm"),
  );
});

test("computed fields use kernel authorization independently of the stored fields", async () => {
  const derived = {
    ...model.fields[0],
    id: "summary",
    name: "customSummary",
    storage: "custom",
    readOnly: true,
    expression: { type: "field", field: "owner" },
  };
  const extended = {
    ...model,
    fields: [
      ...model.fields,
      derived,
      {
        ...derived,
        id: "internal",
        name: "customInternal",
        expression: { type: "field", field: "notes" },
      },
    ],
  };
  const { context, calls } = fakeContext(({ input }) => {
    const fields = input.select as string[];
    if (fields.includes("internal"))
      return new KernelFailure({ code: "authorization_denied", message: "restricted input" });
    if (fields.includes("summary"))
      return [
        {
          record_id: recordId,
          values: {},
          custom_fields: [{ field_id: "summary", type: "text", value: "Elm" }],
        },
      ];
    return [row];
  });
  const schema = { ...definition, models: [extended] };
  const read = exploreReader(schema, context, [viewer]);
  const [record] = await read(extended, asOf, { id: recordId });
  expect(record?.values).toEqual({ id: recordId, owner: "Elm", customSummary: "Elm" });
  expect(calls).toHaveLength(3);
  await read(extended, asOf, { query: "" });
  expect(calls).toHaveLength(4);
  const preview = await tablePreview(schema, context, extended, asOf, [viewer]);
  expect(preview.fields.map((field) => field.name)).toEqual(["owner", "customSummary"]);
  expect(preview.rows[0]?.values).toEqual(record?.values);
  const denied = await tablePreview(schema, context, extended, asOf, []);
  expect(denied.rows).toEqual([]);
});

test("a record visible by ID alone stays available when opened without showing protected fields", async () => {
  const { context } = fakeContext(({ input }) =>
    (input.select as string[]).length === 1
      ? [{ record_id: recordId, values: {} }]
      : new KernelFailure({ code: "authorization_denied", message: "restricted" }),
  );
  const read = exploreReader(definition, context, [editor, { ...viewer, read_fields: ["$id"] }]);
  const [found] = await read(model, asOf, { query: "" });
  expect(found?.id).toBe(recordId);
  const [detail] = await read(model, asOf, { id: recordId });
  expect(detail).toEqual(found);
  expect(recordName(model, detail!)).toBe("Name unavailable");
  expect(detailGroups(model, detail!)).toEqual([]);
});

test("a table preview batches linked names at the same date and omits denied fields", async () => {
  const parent = { type: "relation", value: { type: "record_id", value: recordId } };
  const { context, calls, transactions } = fakeContext(({ input }) => {
    if (!input.where)
      return [recordId, otherRecordId].map((record_id) => ({ record_id, values: {} }));
    if ((input.select as string[]).length === 2 && (input.select as string[]).includes("owner"))
      return [row];
    if ((input.select as string[]).includes("score"))
      return new KernelFailure({ code: "authorization_denied", message: "restricted" });
    return [recordId, otherRecordId].map((record_id) => ({ record_id, values: { parent } }));
  });
  const preview = await tablePreview(definition, context, model, asOf, [
    editor,
    { ...viewer, read_fields: ["$id", "parent"] },
  ]);
  expect(preview.fields.map((field) => field.name)).toEqual(["parent"]);
  expect(preview.rows.map((row) => row.values.parent)).toEqual([["Elm"], ["Elm"]]);
  expect(transactions()).toBe(1);
  expect(calls).toHaveLength(4);
  expect(calls[3]!.input).toMatchObject({
    as_of: asOf,
    where: [{ field: "$id", op: "in", value: [recordId] }],
  });
});

test("a table preview bounds results and keeps unavailable relation labels private", async () => {
  const { context } = fakeContext(({ input }) =>
    input.where
      ? []
      : Array.from({ length: resultLimit + 1 }, (_, i) => ({
          record_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          values: {
            ...row.values,
            related: { type: "relation_list", value: [{ type: "record_id", value: recordId }] },
          },
        })),
  );
  const preview = await tablePreview(definition, context, model, asOf);
  expect(preview.more).toBe(true);
  expect(preview.rows).toHaveLength(resultLimit);
  expect(preview.rows[0]!.values.related).toEqual(["Linked record unavailable"]);
});

test("complementary grants read the same preview IDs even when their first pages differ", async () => {
  const { context } = fakeContext(({ input }) => {
    if (!input.where)
      return [recordId, otherRecordId].map((record_id) => ({ record_id, values: {} }));
    if ((input.select as string[]).includes("score"))
      return [{ record_id: otherRecordId, values: { score: { type: "number", value: "7" } } }];
    return [row, { ...row, record_id: otherRecordId }];
  });
  const { rows } = await tablePreview(definition, context, model, asOf, [
    viewer,
    { ...editor, read_fields: ["$id", "score"] },
  ]);
  expect(rows[0]!.values).not.toHaveProperty("score");
  expect(rows[1]!.values).toMatchObject({ owner: "Elm", score: "7" });
});

test("identifying fields distinguish duplicate titles in Explore search, detail, and preview", async () => {
  const identifiedModel = {
    ...model,
    display_field_id: "owner",
    identifying_fields: ["stage", "score"],
  };
  const schema = { ...definition, models: [identifiedModel] };
  const first = {
    record_id: recordId,
    values: {
      owner: { type: "text", value: "Alex Chen" },
      stage: { type: "enum", value: "draft" },
      score: { type: "number", value: "42" },
    },
  };
  const second = {
    record_id: otherRecordId,
    values: {
      owner: { type: "text", value: "Alex Chen" },
      stage: { type: "enum", value: "done" },
      score: { type: "number", value: "17" },
    },
  };
  const { context, calls } = fakeContext(() => [first, second]);
  const results = await exploreReader(schema, context)(identifiedModel, asOf, { query: "Alex" });
  expect(results.map((item) => recordName(identifiedModel, item))).toEqual([
    "Alex Chen · Draft · 42",
    "Alex Chen · Done · 17",
  ]);
  expect(calls[0]!.input.select).toEqual(["$id", "owner"]);
});

test("Explore omits denied identifying fields and keeps historical identifying labels on the selected date", async () => {
  const identifiedModel = {
    ...model,
    display_field_id: "owner",
    identifying_fields: ["score", "stage"],
  };
  const schema = { ...definition, models: [identifiedModel] };
  const historicalDay = "2026-01-03";
  const deniedScoreGrant = {
    ...viewer,
    read_fields: ["$id", "owner", "stage"],
  };
  const { context, calls } = fakeContext(({ input }) => {
    const selected = input.select as string[];
    if (selected.includes("score"))
      return new KernelFailure({ code: "authorization_denied", message: "restricted" });
    return [
      {
        record_id: recordId,
        values: {
          ...(selected.includes("owner") ? { owner: { type: "text", value: "Alex Chen" } } : {}),
          ...(selected.includes("stage")
            ? { stage: { type: "enum", value: input.as_of === historicalDay ? "draft" : "done" } }
            : {}),
        },
      },
    ];
  });

  // With grants: only permitted identifying fields are selected, at the historical date.
  const grantedResults = await exploreReader(schema, context, [deniedScoreGrant])(
    identifiedModel,
    historicalDay,
    { query: "Alex" },
  );
  expect(recordName(identifiedModel, grantedResults[0]!)).toBe("Alex Chen · Draft");

  // Without grants: a denied identifying field falls back without hiding matches or leaking values.
  const fallbackResults = await exploreReader(schema, context)(identifiedModel, historicalDay, {
    query: "Alex",
  });
  expect(recordName(identifiedModel, fallbackResults[0]!)).toBe("Alex Chen · Draft");
  expect(fallbackResults[0]!.values).not.toHaveProperty("score");
  expect(calls.every((entry) => entry.input.as_of === historicalDay)).toBe(true);
});
