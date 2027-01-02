import { KernelFailure } from "arrusted/server";
import { expect, test } from "vitest";
import {
  definition,
  fakeContext,
  recordId,
  otherRecordId,
  versionId,
} from "../../../packages/work-session-tools/__tests__/fixture";
import { calendarDate, exploreUrl, linkedRecords, recordEvents } from "./navigation";

const model = definition.models[0];
const relation = model.fields[3];
const target = { model: model.id, id: recordId };
const denied = new KernelFailure({ code: "authorization_denied", message: "restricted" });
const day = "2026-01-03";

test("date navigation preserves the search and can return to today", () => {
  expect(calendarDate("2026-02-29")).toBeUndefined();
  expect(calendarDate(day)).toBe(day);
  expect(exploreUrl("Elm & Oak", day, target)).toBe(
    "/explore?q=Elm+%26+Oak&date=2026-01-03&model=item&id=" + recordId,
  );
  expect(exploreUrl("Elm", day)).toBe("/explore?q=Elm&date=" + day);
  expect(exploreUrl("", undefined, target)).toBe("/explore?model=item&id=" + recordId);
});

test("a linked name is resolved on the selected date, with no fallback for an inaccessible record", async () => {
  const keys = [otherRecordId, recordId].map((value) => ({ type: "record_id", value }));
  const { context, calls } = fakeContext(({ input }) => [
    {
      record_id: recordId,
      values: { owner: { type: "text", value: input.as_of === day ? "Elm Park" : "Elm Grove" } },
    },
  ]);
  expect(await linkedRecords(definition, context, relation, keys, day)).toEqual([
    null,
    { ...target, label: "Elm Park" },
  ]);
  expect(calls).toHaveLength(1);
  expect(await linkedRecords(definition, context, relation, keys[1], "2026-12-22")).toEqual([
    { ...target, label: "Elm Grove" },
  ]);
  expect(
    await linkedRecords(definition, fakeContext(() => denied).context, relation, keys, day),
  ).toEqual([null, null]);
});

test("history groups fields and distinguishes a hidden value, deletion and restoration", async () => {
  const field = {
    version_id: versionId,
    change_set_id: 4,
    stage: "mainline",
    effective_start: day,
    field_id: "owner",
    value: { type: "text", value: "Elm" },
    withheld: false,
    tombstones_record: false,
    untombstones_record: false,
    source_kind: "human",
  };
  const { context } = fakeContext(() => [
    {
      ...field,
      version_id: "00000000-0000-4000-8000-000000000008",
      effective_start: "2026-01-01",
      value: { type: "text", value: "Oak" },
    },
    {
      ...field,
      version_id: "00000000-0000-4000-8000-000000000008",
      effective_start: "2026-01-01",
      field_id: "score",
      value: { type: "number", value: "2" },
    },
    { ...field, version_id: recordId, effective_start: "2026-01-02" },
    {
      ...field,
      version_id: recordId,
      effective_start: "2026-01-02",
      field_id: "score",
      withheld: true,
      value: null,
    },
    {
      ...field,
      version_id: recordId,
      effective_start: "2026-01-02",
      field_id: "stage",
      value: { type: "enum", value: "draft" },
    },
    { ...field, version_id: otherRecordId, tombstones_record: true, value: null },
    { ...field, untombstones_record: true, value: null },
    { ...field, field_id: "score", untombstones_record: true, value: null },
    { ...field, field_id: "stage", untombstones_record: true, value: null },
    {
      ...field,
      version_id: "00000000-0000-4000-8000-000000000009",
      effective_start: "2026-01-04",
      field_id: "stage",
      value: { type: "enum", value: "done" },
    },
    // The owner is unchanged across the restoration. The score was withheld
    // before deletion, so the new score cannot be labeled a change.
    { ...field, version_id: "00000000-0000-4000-8000-000000000009", effective_start: "2026-01-04" },
    {
      ...field,
      version_id: "00000000-0000-4000-8000-000000000009",
      effective_start: "2026-01-04",
      field_id: "score",
      value: { type: "number", value: "3" },
    },
  ]);
  const events = await recordEvents(definition, context, model, recordId);
  expect(events?.[0]?.changeId).toBe(4);
  expect(events?.map((e) => e.label)).toEqual([
    "Updated Stage",
    "Restored",
    "Deleted",
    "Updated Owner",
    "Record version",
  ]);
  expect(
    await recordEvents(definition, fakeContext(() => denied).context, model, recordId),
  ).toBeNull();
});

test("linkedRecords distinguishes duplicate titles, omits denied identifying fields, and keeps historical labels", async () => {
  const identifiedModel = {
    ...model,
    display_field_id: "owner",
    identifying_fields: ["score", "stage"],
  };
  const schema = { ...definition, models: [identifiedModel] };
  const keys = [recordId, otherRecordId].map((value) => ({ type: "record_id", value }));

  // Duplicate titles distinguished by ordered identifying fields.
  const duplicateContext = fakeContext(({ input }) => [
    {
      record_id: recordId,
      values: {
        owner: { type: "text", value: "Alex Chen" },
        score: { type: "number", value: input.as_of === day ? "10" : "99" },
        stage: { type: "enum", value: input.as_of === day ? "draft" : "done" },
      },
    },
    {
      record_id: otherRecordId,
      values: {
        owner: { type: "text", value: "Alex Chen" },
        score: { type: "number", value: "20" },
        stage: { type: "enum", value: "done" },
      },
    },
  ]);
  expect(await linkedRecords(schema, duplicateContext.context, relation, keys, day)).toEqual([
    { model: model.id, id: recordId, label: "Alex Chen · 10 · Draft" },
    { model: model.id, id: otherRecordId, label: "Alex Chen · 20 · Done" },
  ]);
  expect(duplicateContext.calls.every((entry) => entry.input.as_of === day)).toBe(true);

  // Denied identifying field (`score`) is omitted cleanly without failing or changing date.
  const partialContext = fakeContext(({ input }) => {
    const selected = input.select as string[];
    if (selected.includes("score")) return denied;
    return [
      {
        record_id: recordId,
        values: {
          ...(selected.includes("owner") ? { owner: { type: "text", value: "Alex Chen" } } : {}),
          ...(selected.includes("stage")
            ? { stage: { type: "enum", value: input.as_of === day ? "draft" : "done" } }
            : {}),
        },
      },
    ];
  });
  expect(await linkedRecords(schema, partialContext.context, relation, keys[0], day)).toEqual([
    { model: model.id, id: recordId, label: "Alex Chen · Draft" },
  ]);
  expect(partialContext.calls.every((entry) => entry.input.as_of === day)).toBe(true);
});
