import { expect, expectTypeOf, test, vi } from "vitest";
import {
  createWorkSessionClient,
  type WorkCreation,
  type WorkDeletion,
  type WorkReference,
  type WorkSession,
  type WorkSessionRequest,
  type WorkSessionResult,
} from "../work-sessions";
import { createArtifactHelpers } from "../artifact-helpers";
import {
  createDataClient,
  readWorkCreations,
  readWorkDeletions,
  type DataContext,
  type PendingDraft,
} from "../data";

vi.mock("../../schema-compiler/src/sql_runtime/app_base_activation.sql", () => ({ default: "" }));
vi.mock("../../schema-compiler/src/sql_runtime/app_base_continuation.sql", () => ({ default: "" }));

const sessionId = "00000000-0000-4000-8000-000000000001";
const state = {
  id: sessionId,
  owner_id: "person",
  title: "Plan",
  as_of: "2026-10-24",
  scope: {},
  layout: {},
  pinned: false,
  status: "open",
  revision: 1,
  overlay: [],
  rules: {},
  threads: {},
};
function harness(response: unknown = state) {
  const calls: { operation: string; input: Record<string, unknown> }[] = [];
  const capabilities: string[] = [];
  const context: DataContext = {
    scope: { appId: "test-owned", customerId: "tenant" },
    authorize: async (capability) => {
      capabilities.push(capability);
    },
    transaction: async (run) =>
      run({
        actorId: "person",
        sourceKind: "human",
        call: async (operation, input) => {
          calls.push({ operation, input });
          return typeof response === "function" ? response(input) : response;
        },
      }),
  };
  return { calls, capabilities, context, client: createWorkSessionClient(context, "test-v1") };
}

test("session mutation preserves revision and request identity through the context-owned entrypoint", async () => {
  const h = harness({ revision: 1 });
  const input = {
    operation: "pin",
    session_id: sessionId,
    expected_revision: 0,
    request_id: "pin-1",
    pinned: true,
  } as const;
  expect(await h.client.request(input)).toEqual({ revision: 1 });
  expect(h.calls).toEqual([
    { operation: "kernel_work_session", input: { ...input, schema_version: "test-v1" } },
  ]);
  expect(h.capabilities).toEqual(["work_session.pin"]);
  await h.client.request(input);
  expect(h.calls[1]?.input).toEqual(h.calls[0]?.input);
});

test("scope forgery and absent mutation guards fail before transport", async () => {
  const h = harness();
  await expect(
    h.client.request({
      operation: "get",
      session_id: sessionId,
      actor_id: "other",
    } as WorkSessionRequest),
  ).rejects.toThrow("context-owned");
  await expect(
    h.client.request({
      operation: "archive",
      session_id: sessionId,
      expected_revision: -1,
      request_id: "",
    }),
  ).rejects.toThrow("revision and request identity");
  expect(h.calls).toEqual([]);
});

test("malformed session responses fail without supplying a typed state", async () => {
  await expect(
    harness({ id: sessionId }).client.request({ operation: "get", session_id: sessionId }),
  ).rejects.toThrow();
  expect(await harness([state]).client.request({ operation: "list" })).toEqual([state]);
});

test("generated list and aggregate retain the optional work selector in the existing query path", async () => {
  const h = harness((input: Record<string, unknown>) =>
    input.kind === "aggregate"
      ? { as_of: input.as_of, units: [null], groups: [], total: { metrics: ["0"] } }
      : [],
  );
  const data = createDataClient(
    {
      formatVersion: 1,
      schemaVersion: "test-v1",
      models: [
        {
          id: "asset",
          name: "assets",
          fields: [{ id: "score", name: "score", type: "number", required: true, readOnly: false }],
          relations: [],
        },
      ],
    } as const,
    h.context,
  );
  await data.assets.list({ asOf: "2026-10-24", work: { sessionId } });
  expect(h.calls[0]).toMatchObject({
    operation: "kernel_data_query",
    input: { kind: "list", work: { session_id: sessionId } },
  });
  await data.assets.aggregate({
    asOf: "2026-10-24",
    work: { sessionId },
    metrics: [{ fn: "sum", field: "score" }],
  });
  expect(h.calls[1]).toMatchObject({
    operation: "kernel_data_query",
    input: { kind: "aggregate", work: { session_id: sessionId } },
  });
  // Pending drafts are read only when asked for, by every kind of read.
  expect(h.calls[0]?.input).not.toHaveProperty("include_pending_drafts");
  await data.assets.list({ asOf: "2026-10-24", work: { sessionId }, includePendingDrafts: true });
  await data.assets.count({ asOf: "2026-10-24", includePendingDrafts: true });
  await data.assets.list({
    asOf: "2026-10-24",
    includePendingDrafts: { changeTypes: ["agent_proposal", "manual_review"] },
  });
  expect(h.calls[2]).toMatchObject({ input: { include_pending_drafts: true } });
  expect(h.calls[3]).toMatchObject({ input: { kind: "aggregate", include_pending_drafts: true } });
  expect(h.calls[4]).toMatchObject({
    input: {
      include_pending_drafts: true,
      pending_draft_change_types: ["agent_proposal", "manual_review"],
    },
  });
  await expect(
    data.assets.list({
      asOf: "2026-10-24",
      includePendingDrafts: "yes" as unknown as boolean,
    }),
  ).rejects.toThrow("includePendingDrafts");
  await expect(
    data.assets.list({
      asOf: "2026-10-24",
      includePendingDrafts: { changeTypes: [] },
    }),
  ).rejects.toThrow("includePendingDrafts.changeTypes");
  await expect(
    data.assets.list({
      asOf: "2026-10-24",
      includePendingDrafts: { changeTypes: [""] },
    }),
  ).rejects.toThrow("includePendingDrafts.changeTypes");
  await expect(
    data.assets.list({
      asOf: "2026-10-24",
      work: { sessionId, forkId: "main" } as unknown as { sessionId: string },
    }),
  ).rejects.toThrow();
  expect(data.workSessions).toBeDefined();
  const helpers = createArtifactHelpers({
    appId: "test-owned",
    schemaVersion: "test-v1",
    staticIds: {
      models: ["asset"],
      fields: { asset: ["score"] },
      enumOptions: {},
      changeTypes: [],
      constraints: [],
    },
    models: [{ id: "asset", fields: [{ id: "score", type: "number" }] }],
  } as const);
  expect(
    helpers.dataQuery({
      kind: "aggregate",
      model_id: "asset",
      customer_id: "tenant",
      as_of: "2026-10-24",
      metrics: [{ fn: "sum", field: "score" }],
      work: { session_id: sessionId },
    }).work?.session_id,
  ).toBe(sessionId);
  expect(
    helpers.workSession({ operation: "get", session_id: sessionId, customer_id: "tenant" }),
  ).toMatchObject({
    function: "kernel_work_session",
    request: { app_id: "test-owned", schema_version: "test-v1" },
  });
});

test("a read with pending drafts decodes what came from them by field name", async () => {
  const recordId = "00000000-0000-4000-8000-000000000001";
  const row = {
    record_id: recordId,
    values: { score: { type: "number", value: "5" } },
  };
  const h = harness((input: Record<string, unknown>) =>
    input.include_pending_drafts === true
      ? [{ ...row, pending_draft: { created: 12, fields: { score: 14 } } }]
      : [row],
  );
  const data = createDataClient(
    {
      formatVersion: 1,
      schemaVersion: "test-v1",
      models: [
        {
          id: "asset",
          name: "assets",
          fields: [
            { id: "score", name: "points", type: "number", required: true, readOnly: false },
          ],
          relations: [],
        },
      ],
    } as const,
    h.context,
  );
  const select = ["id", "points"] as const;
  const [on] = await data.assets.list({ asOf: "2026-10-24", includePendingDrafts: true, select });
  expect(on).toMatchObject({ points: "5", pendingDraft: { created: 12, fields: { points: 14 } } });
  const [off] = await data.assets.list({ asOf: "2026-10-24", select });
  expect(off).not.toHaveProperty("pendingDraft");
  // A selected read's declared type reaches it too, as a full record's does.
  expectTypeOf(on!.pendingDraft).toEqualTypeOf<PendingDraft | undefined>();
  type FullRecord = Awaited<ReturnType<typeof data.assets.list<undefined>>>[number];
  expectTypeOf<FullRecord["pendingDraft"]>().toEqualTypeOf<PendingDraft | undefined>();
});

const workingReadDefinition = {
  formatVersion: 1,
  schemaVersion: "test-v1",
  capabilities: { versionPreconditions: true, authorization: true, workSessions: true },
  models: [
    {
      id: "asset",
      name: "assets",
      fields: [
        { id: "parent", name: "parent", type: "relation", required: false, readOnly: false },
      ],
      relations: [{ id: "children", name: "children", model: "asset", through: "parent" }],
    },
  ],
} as const;
const privateId = "00000000-0000-4000-8000-000000000002";
const publishedId = "00000000-0000-4000-8000-000000000003";
const publishedVersion = "00000000-0000-4000-8000-000000000004";
const workQuery = { asOf: state.as_of, work: { sessionId } };
const workingRow = {
  record_id: privateId,
  effective_start: state.as_of,
  effective_end: null,
  values: {},
  custom_fields: [],
  metadata: {},
  many_relations: {},
};

test("working model and relation lists return unpublished and published versions together", async () => {
  const publishedRow = { ...workingRow, record_id: publishedId, version_id: publishedVersion };
  const h = harness((input: Record<string, unknown>) =>
    input.work ? [{ ...workingRow, version_id: null }, publishedRow] : [publishedRow],
  );
  const data = createDataClient(workingReadDefinition, h.context);
  const [privateRecord, publishedRecord] = await data.assets.list(workQuery);
  expect(privateRecord).toMatchObject({ id: privateId, $version: null, effectiveEnd: null });
  expect(publishedRecord).toMatchObject({ id: publishedId, $version: publishedVersion });

  const selection = { ...workQuery, select: ["id", "$version"] } as const;
  const expected = [
    { id: privateId, $version: null },
    { id: publishedId, $version: publishedVersion },
  ];
  expect(await data.assets.list(selection)).toEqual(expected);
  expect(await data.assets.relations.children.list({ ...selection, id: publishedId })).toEqual(
    expected,
  );
  expect(h.calls.at(-1)?.input).toMatchObject({
    work: { session_id: sessionId },
    relation_source: { model_id: "asset", relation_id: "children", record_id: publishedId },
  });

  const [published] = await data.assets.list({ asOf: state.as_of });
  if (!published || !privateRecord) throw new Error("Expected both record versions");
  expect(published.$version).toBe(publishedVersion);
  expect(() => data.assets.writes.delete(published)).not.toThrow();
  expect(() => data.assets.writes.delete(privateRecord as typeof published)).toThrow(
    "reference must come from the matching app, tenant, schema and model",
  );
  expect(() =>
    // @ts-expect-error Deliberately exercise runtime validation of an invalid write token.
    data.assets.writes.delete(publishedId, { ifVersion: null }),
  ).toThrow("ifVersion");
});

test.each([
  { label: "missing", token: {}, input: workQuery },
  { label: "undefined", token: { version_id: undefined }, input: workQuery },
  { label: "malformed", token: { version_id: "not-a-uuid" }, input: workQuery },
  { label: "null outside work", token: { version_id: null }, input: { asOf: state.as_of } },
])("$label versions fail when the list requires a version", async ({ token, input }) => {
  const { context } = harness([{ ...workingRow, ...token }]);
  const data = createDataClient(workingReadDefinition, context);
  await expect(data.assets.list(input)).rejects.toThrow("kernel_data_query response.version_id");
  await expect(
    data.assets.relations.children.list({ ...input, id: publishedId, select: ["$version"] }),
  ).rejects.toThrow("kernel_data_query response.version_id");
});

test("decoding follows the work reference sent even if the caller reuses its input", async () => {
  const input: { asOf: string; work?: WorkReference } = { ...workQuery };
  const h = harness(() => {
    if (input.work) delete input.work;
    else input.work = workQuery.work;
    return [{ ...workingRow, version_id: null }];
  });
  const data = createDataClient(workingReadDefinition, h.context);
  await expect(data.assets.list(input)).resolves.toMatchObject([{ $version: null }]);
  await expect(data.assets.list(input)).rejects.toThrow("kernel_data_query response.version_id");
});

test("list types preserve narrow selections and reflect optional work", () => {
  const data = createDataClient(workingReadDefinition, harness().context);
  const proveTypes = async (query: { asOf: string; work?: WorkReference }) => {
    const [published] = await data.assets.list({ asOf: state.as_of });
    expectTypeOf(published!.$version).toEqualTypeOf<string>();
    const get = await data.assets.get({
      key: { type: "record_id", value: publishedId },
      asOf: state.as_of,
    });
    expectTypeOf(get!.$version).toEqualTypeOf<string>();
    const [related] = await data.assets.relations.children.list({
      asOf: state.as_of,
      id: publishedId,
      select: ["$version"],
    });
    expectTypeOf(related!.$version).toEqualTypeOf<string>();

    const [working] = await data.assets.list(workQuery);
    expectTypeOf(working!.$version).toEqualTypeOf<string | null>();
    if (working && working.$version === null) {
      // @ts-expect-error A private record has no published write provenance.
      data.assets.writes.delete(working);
    }
    const [selected] = await data.assets.list({ ...query, select: ["id", "$version"] });
    expectTypeOf(selected!.$version).toEqualTypeOf<string | null>();
    expectTypeOf(selected!).not.toHaveProperty("parent");
    // @ts-expect-error Version tokens are readonly in a working selection.
    selected!.$version = publishedVersion;

    const fields: readonly ("id" | "$version")[] = ["id", "$version"];
    const [partial] = await data.assets.relations.children.list({
      ...query,
      id: publishedId,
      select: fields,
    });
    expectTypeOf(partial!.$version).toEqualTypeOf<string | null | undefined>();
    const [withoutVersion] = await data.assets.list({ ...workQuery, select: ["id"] });
    expectTypeOf(withoutVersion!).not.toHaveProperty("$version");
  };
  void proveTypes;
});

test("session read validates tagged staged values rather than trusting the transport", async () => {
  const bad = {
    ...state,
    overlay: [
      {
        model_id: "asset",
        record_id: sessionId,
        field_id: "score",
        value: { type: "number", value: "invalid" },
        baseline: null,
        base_version: sessionId,
        source: "user",
        actor_id: "person",
        author_principal: "human-principal",
        author_kind: "human",
        created_at: "now",
        updated_at: "now",
      },
    ],
  };
  await expect(
    harness(bad).client.request({ operation: "get", session_id: sessionId }),
  ).rejects.toThrow("expected decimal");
});

test("Save validates the complete canonical change set receipt", async () => {
  const input = {
    operation: "save",
    session_id: sessionId,
    expected_revision: 1,
    request_id: "save-1",
  } as const;
  const change_set = { id: 1, schema_revision_id: "42" };
  // Save names no mode (it always drafts): the decoded answer drops one.
  const saved = { revision: 2, change_set, cleared: true };
  expect(await harness({ ...saved, mode: "draft" }).client.request(input)).toEqual(saved);
  for (const malformed of [
    { id: 1 },
    { id: 1, schema_revision_id: 42 },
    { id: 1, schema_revision_id: "0" },
    { id: Number.MAX_SAFE_INTEGER + 1, schema_revision_id: "42" },
  ]) {
    await expect(
      harness({ revision: 2, change_set: malformed, cleared: true }).client.request(input),
    ).rejects.toThrow("Generated data response contract violation: kernel_work_session");
  }
});

test("Save requires a boolean deletion opt-in at the inspected revision", async () => {
  const h = harness({ revision: 2, change_set: null, cleared: true });
  const save = {
    operation: "save",
    session_id: sessionId,
    expected_revision: 1,
    request_id: "save-reviewed",
    include_deletions: true,
  } as const;
  await expect(
    h.client.request({ ...save, include_deletions: "true" } as unknown as WorkSessionRequest),
  ).rejects.toThrow("include_deletions must be boolean");
  expect(h.capabilities).toEqual([]);
  expect(h.calls).toEqual([]);
  await h.client.request(save);
  expect(h.capabilities).toEqual(["work_session.save"]);
  expect(h.calls).toEqual([
    { operation: "kernel_work_session", input: { ...save, schema_version: "test-v1" } },
  ]);
});

test("Save accepts an all-gone result without a canonical change set", async () => {
  const response = { revision: 2, change_set: null, cleared: true };
  const h = harness({ ...response, mode: null });
  expect(
    await h.client.request({
      operation: "save",
      session_id: sessionId,
      expected_revision: 1,
      request_id: "gone-save",
      confirmed_stale: [
        {
          model_id: "asset",
          record_id: sessionId,
          field_id: "score",
          current_version: sessionId,
          gone: "record_gone",
        },
      ],
    }),
  ).toEqual(response);
  expect(h.calls[0]?.input.confirmed_stale).toEqual([
    {
      model_id: "asset",
      record_id: sessionId,
      field_id: "score",
      current_version: sessionId,
      gone: "record_gone",
    },
  ]);
});

test("session create decodes the generated response including PostgreSQL UUIDs", async () => {
  // PostgreSQL accepts UUIDs without RFC version/variant restrictions, as canonical reads do.
  const id = "01234567-89ab-cdef-0123-456789abcdef";
  const response = { revision: 1, session_id: id };
  const h = harness(response);
  expect(
    await h.client.request({
      operation: "create",
      expected_revision: 0,
      request_id: "create-session",
      session_id: id,
      title: "Plan",
      as_of: "2026-10-24",
    }),
  ).toEqual(response);
  await expect(
    harness({ ...state, id: "invalid" }).client.request({
      operation: "get",
      session_id: id,
    }),
  ).rejects.toThrow("UUID");
});

test("duplicate and derived-expression rules use the context-owned entrypoint", async () => {
  const h = harness((input: Record<string, unknown>) =>
    input.operation === "duplicate"
      ? { revision: 1, session_id: sessionId }
      : {
          revision: 2,
          entries: [],
          removed: [],
          rule: {},
          overlaps: [{ rule_id: "a", records: 3 }],
        },
  );
  const duplicate = {
    operation: "duplicate",
    session_id: sessionId,
    source_session_id: "00000000-0000-4000-8000-000000000002",
    expected_revision: 0,
    request_id: "copy-1",
    title: "Scenario",
  } as const;
  expect(await h.client.request(duplicate)).toEqual({ revision: 1, session_id: sessionId });
  const ruled = await h.client.request({
    operation: "rule_create",
    session_id: sessionId,
    expected_revision: 1,
    request_id: "rule-1",
    rule_id: "raise",
    rule: {
      model_id: "asset",
      field_id: "score",
      condition: {
        type: "compare",
        op: "lt",
        left: { type: "field", field: "score" },
        right: { type: "literal", value: { type: "number", value: "20" } },
      },
      value: {
        type: "multiply",
        left: { type: "field", field: "score" },
        right: { type: "parameter", parameter: "factor" },
      },
      parameters: { factor: { type: "number", value: "1.1" } },
    },
  });
  expect(ruled.overlaps).toEqual([{ rule_id: "a", records: 3 }]);
  expect(h.capabilities).toEqual(["work_session.duplicate", "work_session.rule_create"]);
  expect(h.calls[0]?.input).toEqual({ ...duplicate, schema_version: "test-v1" });
});

test("mutation responses are validated against the touched-entries contract", async () => {
  const stage = {
    operation: "stage",
    session_id: sessionId,
    changes: [],
  } as const;
  const touched = { revision: 2, entries: [], removed: [] };
  expect(await harness(touched).client.request(stage)).toEqual(touched);
  await expect(harness(state).client.request(stage)).rejects.toThrow();
  await expect(
    harness({ revision: 2, entries: [], removed: [{ model_id: "asset" }] }).client.request(stage),
  ).rejects.toThrow();
});

test("replayed mutations decode in each operation's shape", async () => {
  // A replay answers from current state: touched collections may be empty and
  // a rule replay reports no overlaps, but every key of the live shape is present.
  const touched = { revision: 4, entries: [], removed: [] };
  const base = { session_id: sessionId, expected_revision: 3, request_id: "replayed" } as const;
  const edit = { session_id: sessionId } as const;
  const replays: [WorkSessionRequest, unknown][] = [
    [{ ...edit, operation: "stage", changes: [] }, touched],
    [
      { ...edit, operation: "unstage", model_id: "asset", record_id: sessionId, field_id: "score" },
      touched,
    ],
    [{ ...base, operation: "pull", thread_id: "t" }, touched],
    [{ ...edit, operation: "discard_source", source: "agent" }, touched],
    [{ ...base, operation: "rule_remove", rule_id: "r" }, touched],
    [
      { ...base, operation: "rule_parameters", rule_id: "r", parameters: {} },
      { ...touched, rule: {}, overlaps: [] },
    ],
    [
      { ...base, operation: "thread_open", thread_id: "t", anchor: {} },
      { revision: 4, thread: {} },
    ],
    [
      { ...base, operation: "propose", thread_id: "t", changes: [] },
      { revision: 4, proposal: {} },
    ],
    // A superseded proposal replays as null rather than as the newer one.
    [
      { ...base, operation: "propose", thread_id: "t", changes: [] },
      { revision: 4, proposal: null },
    ],
  ];
  for (const [request, response] of replays)
    expect(await harness(response).client.request(request)).toEqual(response);
  // The shapes replays used to answer with are rejected.
  await expect(
    harness({ revision: 4 }).client.request({ ...base, operation: "pull", thread_id: "t" }),
  ).rejects.toThrow();
  await expect(
    harness({ ...touched, rule: {} }).client.request({
      ...base,
      operation: "rule_parameters",
      rule_id: "r",
      parameters: {},
    }),
  ).rejects.toThrow();
  await expect(
    harness({ revision: 4 }).client.request({
      ...base,
      operation: "propose",
      thread_id: "t",
      changes: [],
    }),
  ).rejects.toThrow();
});

test("replaying a rule create after the rule was removed decodes a null rule", async () => {
  const rule = {
    model_id: "asset",
    field_id: "score",
    value: { type: "literal", value: { type: "number", value: "1" } },
  } as const;
  const create = {
    operation: "rule_create",
    session_id: sessionId,
    expected_revision: 1,
    request_id: "rule-1",
    rule_id: "r",
    rule,
  } as const;
  const remove = {
    operation: "rule_remove",
    session_id: sessionId,
    expected_revision: 2,
    request_id: "remove-1",
    rule_id: "r",
  } as const;
  let removed = false;
  const h = harness((input: Record<string, unknown>) => {
    if (input.operation === "rule_remove") {
      removed = true;
      return { revision: 3, entries: [], removed: [] };
    }
    return removed
      ? { revision: 3, entries: [], removed: [], rule: null, overlaps: [] }
      : {
          revision: 2,
          entries: [],
          removed: [],
          rule: { ...rule, id: "r", author_principal: "p", author_kind: "human" },
          overlaps: [],
        };
  });
  expect((await h.client.request(create)).rule?.field_id).toBe("score");
  expect(await h.client.request(remove)).toEqual({ revision: 3, entries: [], removed: [] });
  const replayed = await h.client.request(create);
  expect(replayed.rule).toBeNull();
  expect(replayed.overlaps).toEqual([]);
});

const turnId = "00000000-0000-4000-8000-0000000000a1";
const entry = {
  model_id: "asset",
  record_id: "00000000-0000-4000-8000-000000000002",
  field_id: "score",
  value: { type: "number", value: "2" },
  baseline: { type: "number", value: "1" },
  base_version: "00000000-0000-4000-8000-000000000003",
  source: "agent",
  actor_id: "person",
  author_principal: "agent",
  author_kind: "agent",
  turn_id: turnId,
  created_at: "2026-10-28T00:00:00Z",
  updated_at: "2026-10-28T00:00:00Z",
  stale: false,
  current_version: "00000000-0000-4000-8000-000000000003",
  current_value: { type: "number", value: "1" },
};

test("entries pages are reads that decode entries, has_more and the next key", async () => {
  const page = {
    revision: 3,
    entries: [entry],
    has_more: true,
    next: { model_id: "asset", record_id: entry.record_id, field_id: "score" },
  };
  const h = harness(page);
  const request = {
    operation: "entries",
    session_id: sessionId,
    turn_id: turnId,
    source: "agent",
    limit: 1,
  } as const;
  const result = await h.client.request(request);
  expect(result).toEqual(page);
  expect(result.entries[0]?.turn_id).toBe(turnId);
  expect(h.capabilities).toEqual(["work_session.entries"]);
  expect(h.calls[0]?.input).toEqual({ ...request, schema_version: "test-v1" });
  await expect(harness({ ...page, has_more: "yes" }).client.request(request)).rejects.toThrow();
});

test("full and paginated reads preserve private fields without a published predecessor", async () => {
  const privateEntry = {
    ...entry,
    record_id: "00000000-0000-4000-8000-000000000004",
    baseline: null,
    base_version: null,
    current_version: null,
    current_value: null,
  };
  const entries = [entry, privateEntry];
  const full = { ...state, overlay: entries };
  const page = { revision: state.revision, entries, has_more: false, next: null };
  const session = await harness(full).client.request({ operation: "get", session_id: sessionId });
  const result = await harness(page).client.request({
    operation: "entries",
    session_id: sessionId,
  });
  expect(session).toEqual(full);
  expect(result).toEqual(page);
  expectTypeOf(result.entries[1]!.base_version).toEqualTypeOf<string | null>();
});

test("entry responses require an explicit valid base version or null", async () => {
  const full = { operation: "get", session_id: sessionId } as const;
  const page = { operation: "entries", session_id: sessionId } as const;
  const stage = { operation: "stage", session_id: sessionId, changes: [] } as const;
  const touched = { revision: 2, entries: [entry], removed: [] };
  expect(await harness(touched).client.request(stage)).toEqual(touched);

  const { base_version: _baseVersion, ...unversioned } = entry;
  for (const bad of [
    unversioned,
    { ...entry, base_version: "bad" },
    { ...entry, base_version: 1 },
  ]) {
    await expect(harness({ ...state, overlay: [bad] }).client.request(full)).rejects.toThrow();
    await expect(
      harness({ revision: 1, entries: [bad], has_more: false, next: null }).client.request(page),
    ).rejects.toThrow();
    await expect(harness({ ...touched, entries: [bad] }).client.request(stage)).rejects.toThrow();
  }
});

test("get without the overlay is its own capability and decodes no entries", async () => {
  const { overlay: _overlay, ...header } = state;
  const h = harness(header);
  const result = await h.client.request({
    operation: "get",
    session_id: sessionId,
    overlay: false,
  });
  expect(result).toEqual(header);
  expect(h.capabilities).toEqual(["work_session.get_without_overlay"]);
  await h.client.request({
    operation: "get",
    session_id: sessionId,
    overlay: false,
    include_deletions: false,
  });
  expect(h.capabilities[1]).toBe("work_session.get_without_overlay");
  await expect(
    harness(header).client.request({ operation: "get", session_id: sessionId }),
  ).rejects.toThrow();
});

const deletion = {
  model_id: entry.model_id,
  record_id: entry.record_id,
  base_version: entry.base_version,
  as_of: state.as_of,
  source: "agent",
  actor_id: "person",
  author_principal: "agent",
  author_kind: "agent",
  turn_id: turnId,
  note: "Obsolete asset",
  created_at: entry.created_at,
  updated_at: entry.updated_at,
  stale: true,
  current_version: null,
  gone: "record_gone",
} satisfies WorkDeletion;

const getPendingDeletions = {
  operation: "get",
  session_id: sessionId,
  overlay: false,
  include_deletions: true,
} as const;

test("a deletion projection shares the header revision and requires full get authorization", async () => {
  const { overlay: _overlay, ...header } = state;
  const response = { ...header, deletions: [deletion] };
  const h = harness(response);
  const result = await h.client.request(getPendingDeletions);
  expect(result).toEqual(response);
  expectTypeOf(result.deletions).toEqualTypeOf<WorkDeletion[] | undefined>();
  expect(h.capabilities).toEqual(["work_session.get"]);
  expect(h.calls[0]?.input).toEqual({ ...getPendingDeletions, schema_version: "test-v1" });
  expect(await harness(header).client.request(getPendingDeletions)).toEqual(header);

  const denied = createWorkSessionClient(
    {
      ...h.context,
      authorize: async (capability) => {
        if (capability !== "work_session.get_without_overlay") throw new Error("denied");
      },
    },
    "test-v1",
  );
  await expect(denied.request(getPendingDeletions)).rejects.toThrow("denied");
  expect(h.calls).toHaveLength(1);
});

test("the narrow deletion read authorizes only its own capability and returns no other session data", async () => {
  const { overlay: _overlay, ...header } = state;
  const h = harness({ ...header, deletions: [deletion], threads: { private: {} } });
  const context = {
    ...h.context,
    authorize: async (capability: string) => {
      await h.context.authorize(capability);
      if (capability !== "work_session.read_deletions") throw new Error("denied");
    },
  };
  expect(await readWorkDeletions(context, "test-v1", sessionId)).toEqual({
    revision: header.revision,
    deletions: [
      {
        model_id: deletion.model_id,
        record_id: deletion.record_id,
        as_of: deletion.as_of,
        source: deletion.source,
        turn_id: deletion.turn_id,
        note: deletion.note,
        stale: deletion.stale,
        gone: deletion.gone,
      },
    ],
  });
  const client = createWorkSessionClient(context, "test-v1");
  await expect(client.request({ operation: "get", session_id: sessionId })).rejects.toThrow(
    "denied",
  );
  await expect(client.request(getPendingDeletions)).rejects.toThrow("denied");
  expect(h.capabilities).toEqual([
    "work_session.read_deletions",
    "work_session.get",
    "work_session.get",
  ]);
  expect(h.calls).toEqual([
    {
      operation: "kernel_work_session",
      input: { ...getPendingDeletions, schema_version: "test-v1" },
    },
  ]);
});

test("the narrow deletion read returns an empty list and validates its own response", async () => {
  const { overlay: _overlay, ...header } = state;
  await expect(readWorkDeletions(harness(header).context, "test-v1", sessionId)).resolves.toEqual({
    revision: header.revision,
    deletions: [],
  });
  for (const response of [
    { ...header, deletions: [{ ...deletion, as_of: "yesterday" }] },
    { ...header, deletions: [{ ...deletion, stale: "true" }] },
    { ...header, deletions: [{ ...deletion, gone: "field_archived" }] },
    state,
  ])
    await expect(
      readWorkDeletions(harness(response).context, "test-v1", sessionId),
    ).rejects.toThrow();

  const h = harness(header);
  const recoveryOnly = {
    ...h.context,
    authorize: async (capability: string) => {
      if (capability !== "work_session.get_without_overlay") throw new Error("denied");
    },
  };
  await expect(readWorkDeletions(recoveryOnly, "test-v1", sessionId)).rejects.toThrow("denied");
  expect(h.calls).toEqual([]);
});

test("malformed projection flags cannot use the header capability", async () => {
  const h = harness();
  for (const flags of [
    { overlay: "false" },
    { overlay: false, include_deletions: "true" },
    { overlay: false, include_deletions: null },
  ])
    await expect(
      h.client.request({
        operation: "get",
        session_id: sessionId,
        ...flags,
      } as unknown as WorkSessionRequest),
    ).rejects.toThrow("must be boolean");

  expect(h.capabilities).toEqual([]);
  expect(h.calls).toEqual([]);
});

test("full reads and deletion projections validate deletions separately from field edits", async () => {
  const { overlay: _overlay, ...header } = state;
  const fullRequest = { operation: "get", session_id: sessionId } as const;
  const full = { ...state, overlay: [entry], deletions: [deletion] };
  expect(await harness(full).client.request(fullRequest)).toEqual(full);
  for (const bad of [
    entry,
    { ...deletion, base_version: null },
    { ...deletion, stale: "yes" },
    { ...deletion, current_version: "bad" },
    { ...deletion, gone: "field_archived" },
  ]) {
    await expect(
      harness({ ...full, deletions: [bad] }).client.request(fullRequest),
    ).rejects.toThrow();
    await expect(
      harness({ ...header, deletions: [bad] }).client.request(getPendingDeletions),
    ).rejects.toThrow();
  }
  await expect(harness(full).client.request(getPendingDeletions)).rejects.toThrow();
  await expect(
    harness({ ...header, deletions: [deletion] }).client.request({
      ...getPendingDeletions,
      include_deletions: false,
    }),
  ).rejects.toThrow();
});

test("undo sends one deletion target with its revision and decodes record targets", async () => {
  const target = { model_id: deletion.model_id, record_id: deletion.record_id };
  const undo = {
    operation: "unstage_delete",
    session_id: sessionId,
    expected_revision: 1,
    request_id: "undo-deletion",
    ...target,
  } as const;
  const response = { revision: 2, removed: [target] };
  const h = harness(response);
  const result = await h.client.request(undo);
  expect(result).toEqual(response);
  expectTypeOf(result.removed).toEqualTypeOf<{ model_id: string; record_id: string }[]>();
  expect(h.capabilities).toEqual(["work_session.unstage_delete"]);
  expect(h.calls).toEqual([
    { operation: "kernel_work_session", input: { ...undo, schema_version: "test-v1" } },
  ]);

  // A replay can return no removed target if that deletion has since been staged again.
  const replay = { revision: 3, removed: [] };
  await expect(harness(replay).client.request(undo)).resolves.toEqual(replay);
  await expect(
    harness({ revision: 2, removed: [{ ...target, record_id: "invalid" }] }).client.request(undo),
  ).rejects.toThrow("UUID");
});

test("stage sends one guarded deletion and decodes its current disposition", async () => {
  const target = { model_id: deletion.model_id, record_id: deletion.record_id };
  const request = {
    operation: "stage_delete",
    session_id: sessionId,
    expected_revision: 1,
    request_id: "stage-deletion",
    note: deletion.note,
    ...target,
  } as const;
  const { stale: _stale, current_version: _currentVersion, gone: _gone, ...stored } = deletion;
  const h = harness({ revision: 2, deletion: stored });
  await expect(
    h.client.request({ ...request, expected_revision: undefined } as unknown as WorkSessionRequest),
  ).rejects.toThrow("revision and request identity");
  expect(h.calls).toEqual([]);

  const result = await h.client.request(request);
  expect(result).toEqual({ revision: 2, deletion: target });
  expectTypeOf(result.deletion).toEqualTypeOf<{ model_id: string; record_id: string } | null>();
  expect(h.capabilities).toEqual(["work_session.stage_delete"]);
  expect(h.calls).toEqual([
    { operation: "kernel_work_session", input: { ...request, schema_version: "test-v1" } },
  ]);

  // A replay after Undo reports the current revision with no pending deletion.
  const replay = { revision: 3, deletion: null };
  await expect(harness(replay).client.request(request)).resolves.toEqual(replay);
  await expect(
    harness({ revision: 2, deletion: { ...stored, record_id: "invalid" } }).client.request(request),
  ).rejects.toThrow("UUID");
  await expect(harness({ revision: 2 }).client.request(request)).rejects.toThrow();
});

test("discard_turn is a last-write-wins edit answering with touched targets", async () => {
  const h = harness({ revision: 5, entries: [], removed: [] });
  const request = {
    operation: "discard_turn",
    session_id: sessionId,
    turn_id: turnId,
  } as const;
  expect(await h.client.request(request)).toEqual({ revision: 5, entries: [], removed: [] });
  expect(h.capabilities).toEqual(["work_session.discard_turn"]);
});

test("edits carry no revision or request id; other mutations need both", async () => {
  const h = harness({ revision: 2, entries: [], removed: [] });
  for (const extra of [{ expected_revision: 1 }, { request_id: "stage-1" }])
    await expect(
      h.client.request({
        operation: "stage",
        session_id: sessionId,
        changes: [],
        ...extra,
      } as unknown as WorkSessionRequest),
    ).rejects.toThrow("last-write-wins");
  await expect(
    h.client.request({
      operation: "pin",
      session_id: sessionId,
      pinned: true,
    } as unknown as WorkSessionRequest),
  ).rejects.toThrow("revision and request identity");
  expect(h.calls).toEqual([]);
});

test("responses are the decoded values, not the raw transport JSON", async () => {
  const raw = { revision: 1, session_id: sessionId, unexpected: true };
  const decoded = await harness(raw).client.request({
    operation: "create",
    session_id: sessionId,
    expected_revision: 0,
    request_id: "create",
    title: "Plan",
    as_of: "2026-10-24",
  });
  expect(decoded).toEqual({ revision: 1, session_id: sessionId });
});

test("get results are a union whenever the request's overlay may be false", () => {
  type Full = WorkSessionResult<{ operation: "get"; session_id: string }>;
  type Header = WorkSessionResult<{ operation: "get"; session_id: string; overlay: false }>;
  type Either = WorkSessionResult<{ operation: "get"; session_id: string; overlay: boolean }>;
  type Optional = WorkSessionResult<{ operation: "get"; session_id: string; overlay?: boolean }>;
  type WithDeletions = WorkSessionResult<typeof getPendingDeletions>;
  type OptionalDeletions = WorkSessionResult<{
    operation: "get";
    session_id: string;
    overlay: false;
    include_deletions?: boolean;
  }>;
  type WithoutEdits = Omit<
    WorkSession,
    "overlay" | "deletions" | "creations" | "has_unavailable_creations"
  >;
  expectTypeOf<Full>().toEqualTypeOf<WorkSession>();
  expectTypeOf<Header>().toEqualTypeOf<WithoutEdits>();
  expectTypeOf<Either>().toEqualTypeOf<WorkSession | WithoutEdits>();
  expectTypeOf<Optional>().toEqualTypeOf<WorkSession | WithoutEdits>();
  expectTypeOf<WithDeletions>().toEqualTypeOf<
    Omit<WorkSession, "overlay" | "creations" | "has_unavailable_creations">
  >();
  expectTypeOf<OptionalDeletions>().toEqualTypeOf<
    Omit<WorkSession, "overlay" | "creations" | "has_unavailable_creations">
  >();
});

const creation = {
  model_id: entry.model_id,
  record_id: entry.record_id,
  as_of: state.as_of,
  source: "agent",
  actor_id: "person",
  author_principal: "agent",
  author_kind: "agent",
  turn_id: turnId,
  created_at: entry.created_at,
} satisfies WorkCreation;

const getPendingCreations = {
  operation: "get",
  session_id: sessionId,
  overlay: false,
  include_creations: true,
} as const;

test("creation projections keep the header revision and return markers without values", async () => {
  const { overlay: _overlay, ...header } = state;
  const blocked = { ...header, has_unavailable_creations: true };
  expect(await harness(blocked).client.request(getPendingCreations)).toEqual(blocked);
  await expect(
    harness(blocked).client.request({ ...getPendingCreations, include_creations: false }),
  ).rejects.toThrow();
  const rawCreation = { ...creation, base_version: null, values: {} };
  const h = harness({ ...header, creations: [rawCreation] });
  const projected = await h.client.request(getPendingCreations);
  expectTypeOf(projected.creations).toEqualTypeOf<WorkCreation[] | undefined>();
  expectTypeOf<typeof projected>().toEqualTypeOf<Omit<WorkSession, "overlay" | "deletions">>();
  expect(projected).toEqual({ ...header, creations: [creation] });
  expect(h.capabilities).toEqual(["work_session.get"]);
  expect(h.calls[0]?.input).toEqual({ ...getPendingCreations, schema_version: "test-v1" });

  const combined = { ...header, creations: [creation], deletions: [deletion] };
  const both = await harness(combined).client.request({
    ...getPendingCreations,
    include_deletions: true,
  });
  expectTypeOf<typeof both>().toEqualTypeOf<Omit<WorkSession, "overlay">>();
  expect(both).toEqual(combined);

  const full = await harness({ ...state, creations: [rawCreation] }).client.request({
    operation: "get",
    session_id: sessionId,
  });
  expect(full.creations).toEqual([creation]);
  await expect(
    harness({ ...header, creations: [creation] }).client.request({
      ...getPendingCreations,
      include_creations: false,
    }),
  ).rejects.toThrow();

  await expect(
    harness({ ...header, creations: [{ ...creation, as_of: "yesterday" }] }).client.request(
      getPendingCreations,
    ),
  ).rejects.toThrow();
});

test("the narrow creation read uses its own capability and returns only markers and revision", async () => {
  const { overlay: _overlay, ...header } = state;
  const h = harness({ ...header, creations: [creation] });
  const context: DataContext = {
    ...h.context,
    authorize: async (capability) => {
      await h.context.authorize(capability);
      if (capability !== "work_session.read_creations") throw new Error("denied");
    },
  };
  await expect(readWorkCreations(context, "test-v1", sessionId)).resolves.toEqual({
    revision: state.revision,
    creations: [creation],
  });
  expect(h.capabilities).toEqual(["work_session.read_creations"]);
  expect(h.calls).toEqual([
    {
      operation: "kernel_work_session",
      input: { ...getPendingCreations, schema_version: "test-v1" },
    },
  ]);
  await expect(readWorkCreations(harness(header).context, "test-v1", sessionId)).resolves.toEqual({
    revision: state.revision,
    creations: [],
  });
});

test("creation and undo forward guarded targets and decode revision-only results", async () => {
  const target = {
    session_id: sessionId,
    model_id: creation.model_id,
    record_id: creation.record_id,
    expected_revision: 1,
    request_id: "create-record",
  };
  const stage = {
    ...target,
    operation: "stage_create",
    values: { score: { type: "number", value: "7" } },
    as_of: state.as_of,
    note: "New record",
  } as const;
  const undo = {
    ...target,
    operation: "unstage_create",
    expected_revision: 2,
    request_id: "undo-create",
  } as const;
  const h = harness({ revision: 2, unexpected: true });
  const staged = await h.client.request(stage);
  const undone = await h.client.request(undo);
  expectTypeOf<typeof staged>().toEqualTypeOf<{ revision: number }>();
  expectTypeOf<typeof undone>().toEqualTypeOf<{ revision: number }>();
  expect(staged).toEqual({ revision: 2 });
  expect(undone).toEqual({ revision: 2 });
  expect(h.capabilities).toEqual(["work_session.stage_create", "work_session.unstage_create"]);
  expect(h.calls.map(({ input }) => input)).toEqual([
    { ...stage, schema_version: "test-v1" },
    { ...undo, schema_version: "test-v1" },
  ]);
  await expect(h.client.request({ ...stage, values: {} })).resolves.toEqual({ revision: 2 });
  for (const invalid of [
    { ...stage, expected_revision: -1 },
    { ...stage, values: [] },
    { ...stage, values: null },
    { ...stage, as_of: "yesterday" },
    { ...stage, note: " ".repeat(201) },
    { ...undo, record_id: "invalid" },
  ]) {
    await expect(h.client.request(invalid as unknown as WorkSessionRequest)).rejects.toThrow();
  }
  expect(h.calls).toHaveLength(3);
});

test("creation include flags on get and Save must be booleans", async () => {
  const h = harness({ revision: 2, cleared: true, change_set: null });
  const save = {
    operation: "save",
    session_id: sessionId,
    expected_revision: 1,
    request_id: "save-record",
    include_creations: true,
  } as const;
  for (const request of [save, getPendingCreations]) {
    await expect(
      h.client.request({ ...request, include_creations: "true" } as unknown as WorkSessionRequest),
    ).rejects.toThrow("include_creations must be boolean");
  }
  expect(h.calls).toEqual([]);
  await h.client.request(save);
  expect(h.calls[0]?.input).toEqual({ ...save, schema_version: "test-v1" });
});

test("submission retry and outcome lookup share a request id but have separate capabilities", async () => {
  const receipt = { submitted_revision: 4, change_set_id: 19 };
  const request = { session_id: sessionId, request_id: "same-key" };
  const state = {
    ...receipt,
    current_change_set_id: 23,
    status: "mainline",
    decision_outcome: "approved",
    decided_at: "2026-01-03T12:00:00Z",
  };
  const h = harness({ ...state, revision: 8, internal: "hidden" });
  const submission = { ...request, operation: "submit_draft", expected_revision: 3 } as const;
  const lookup = { ...request, operation: "submission_outcome" } as const;
  expect(await h.client.request(submission)).toEqual({ ...receipt, revision: 8 });
  expect(await h.client.request(lookup)).toEqual(state);
  expect(h.capabilities).toEqual(["work_session.submit_draft", "work_session.submission_outcome"]);
  expect(h.calls.map(({ input }) => input)).toEqual([
    { ...submission, schema_version: "test-v1" },
    { ...lookup, schema_version: "test-v1" },
  ]);
  await expect(h.client.request({ ...lookup, request_id: " " })).rejects.toThrow(
    "request identity",
  );
  await expect(
    harness({ ...state, decision_outcome: "unrecognized" }).client.request(lookup),
  ).rejects.toThrow();
});

test("publication replays the guarded request and returns a mainline receipt", async () => {
  const request = {
    operation: "publish_staged",
    session_id: sessionId,
    expected_revision: 3,
    request_id: "publish-1",
  } as const;
  const receipt = { revision: 4, submitted_revision: 4, change_set_id: 19, status: "mainline" };
  const h = harness({ ...receipt, internal: "hidden" });
  const result = await h.client.request(request);
  expectTypeOf(result).toEqualTypeOf<{
    revision: number;
    submitted_revision: number;
    change_set_id: number;
    status: "mainline";
  }>();
  expect(result).toEqual(receipt);
  expect(await h.client.request(request)).toEqual(receipt);
  const dispatch = {
    operation: "kernel_work_session",
    input: { ...request, schema_version: "test-v1" },
  };
  expect(h.calls).toEqual([dispatch, dispatch]);
  expect(h.capabilities).toEqual(["work_session.publish_staged", "work_session.publish_staged"]);
  await expect(harness({ ...receipt, status: "draft" }).client.request(request)).rejects.toThrow();
});

test("publication requires revision and request identity and refuses whole-session scope", async () => {
  const request = {
    operation: "publish_staged",
    session_id: sessionId,
    expected_revision: 3,
    request_id: "publish-1",
  } as const;
  const h = harness();
  for (const input of [
    { ...request, expected_revision: undefined },
    { ...request, request_id: " " },
    { ...request, whole_session: true },
  ]) {
    await expect(h.client.request(input as WorkSessionRequest)).rejects.toThrow(
      "contract_validation_failed",
    );
  }
  expect(h.capabilities).toEqual([]);
  expect(h.calls).toEqual([]);
});
