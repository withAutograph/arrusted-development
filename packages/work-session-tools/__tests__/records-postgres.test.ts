// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createDataClient, type DataContext } from "@autograph/generated-app-runtime/data";
import { createPostgresDataContext } from "@autograph/generated-app-runtime/postgres";
import { mapImportCsv } from "../import/csv";
import { applyRecordImport, prepareRecordImport, type RecordImportRow } from "../records";
import {
  agent,
  human,
  install,
  startPostgres,
  stopPostgres,
  type InstalledApp,
} from "./postgres-fixture";

let app: InstalledApp;
beforeAll(async () => {
  await startPostgres();
  app = await install("record-import", false);
}, 240_000);
afterAll(stopPostgres, 30_000);
test("member create, CSV preview, apply, dedup/replay, drafts and agent canonical refusal", async () => {
  const context = human(app);
  const data = createDataClient(app.definition, context) as unknown as {
    item: { list(input: unknown): Promise<Record<string, unknown>[]> };
  };
  const list = (includePendingDrafts = false) =>
    data.item.list({ asOf: "2026-11-19", select: ["id", "owner", "score"], includePendingDrafts });
  const input = {
    model: "Item",
    asOf: "2026-11-19",
    requestId: randomUUID(),
    rows: [{ values: { Owner: "Jane", Score: "1" } }],
  };
  const preview = await applyRecordImport(app.definition, context, input, { preview: true });
  expect(await list()).toHaveLength(0);
  const saved = await applyRecordImport(app.definition, context, input, {
    schemaRevisionId: preview.schemaRevisionId,
  });
  expect(await list()).toHaveLength(1);
  expect(
    await applyRecordImport(app.definition, context, input, {
      schemaRevisionId: preview.schemaRevisionId,
    }),
  ).toEqual(saved);

  // Older imports omitted a human session's source reference from the receipt.
  const withSource: DataContext = {
    ...context,
    transaction: (run) =>
      context.transaction((session) => run({ ...session, sourceRef: "original-upload" })),
  };
  expect(
    await applyRecordImport(app.definition, withSource, input, {
      schemaRevisionId: preview.schemaRevisionId,
    }),
  ).toEqual(saved);

  const mapped = {
    ...input,
    requestId: randomUUID(),
    matchBy: "code",
    rows: mapImportCsv("key,person,points\nimport-1,Alex,3\nimport-2,Chris,4", {
      key: "code",
      person: "owner",
      points: "score",
    }),
  };
  const firstPreview = await applyRecordImport(app.definition, context, mapped, { preview: true });
  const firstMatched = await applyRecordImport(app.definition, context, firstPreview.input, {
    schemaRevisionId: firstPreview.schemaRevisionId,
  });
  expect(await list()).toHaveLength(3);
  // Exact idempotent replay of the resolved create payload preserves the request fingerprint.
  expect(
    await applyRecordImport(app.definition, context, firstPreview.input, {
      schemaRevisionId: firstPreview.schemaRevisionId,
    }),
  ).toEqual(firstMatched);
  expect(await list()).toHaveLength(3);
  const updatePreview = await applyRecordImport(
    app.definition,
    context,
    {
      ...mapped,
      requestId: randomUUID(),
      rows: mapImportCsv("key,person,points\nimport-1,Alex,5\nimport-2,Chris,6", {
        key: "code",
        person: "owner",
        points: "score",
      }),
    },
    { preview: true },
  );
  const updateSaved = await applyRecordImport(app.definition, context, updatePreview.input);
  expect(await list()).toHaveLength(3);
  expect((await list()).find((row) => row.owner === "Alex")?.score).toBe("5");
  // Rename the matched unique field after apply, then retry the exact resolved payload:
  // idempotency recovery must succeed without re-querying the mutated match field.
  await applyRecordImport(app.definition, context, {
    ...input,
    requestId: randomUUID(),
    rows: [
      { recordId: updatePreview.input.rows[0]!.recordId, values: { code: "import-1-renamed" } },
    ],
  });
  expect(await applyRecordImport(app.definition, context, updatePreview.input)).toEqual(
    updateSaved,
  );
  await expect(
    applyRecordImport(app.definition, context, {
      ...input,
      requestId: randomUUID(),
      rows: [{ values: { Owner: "Okay" } }, { values: { Score: "7" } }],
    }),
  ).rejects.toThrow();
  expect(await list()).toHaveLength(3);

  await applyRecordImport(
    app.definition,
    context,
    { ...input, requestId: randomUUID(), rows: [{ values: { Owner: "Draft" } }] },
    { mode: "draft" },
  );
  expect(await list()).toHaveLength(3);
  expect(await list(true)).toHaveLength(4);
  const handle = await agent(app);
  try {
    // Exercise the kernel boundary directly, not only the narrower tool capability list.
    const agentContext = handle.contextForTurn(randomUUID());
    const writes = prepareRecordImport(app.definition, {
      ...input,
      requestId: randomUUID(),
    }).writes;
    for (const mode of ["mainline", "draft"])
      await expect(
        agentContext.transaction((db) =>
          db.call("kernel_apply_change_set", {
            schema_revision_id: preview.schemaRevisionId,
            actor_id: db.actorId,
            source_kind: db.sourceKind,
            mode,
            idempotency_key: randomUUID(),
            writes,
          }),
        ),
      ).rejects.toThrow(/agent|canonical/i);
  } finally {
    await handle.close();
  }
}, 60_000);

test("batches unique text matches with the same temporal and policy results as scalar queries", async () => {
  const scopedApp = await install(
    "record-import-policy",
    `
 authorization: {
  roles:[{id:"editor",label:"Editor"}]
  grants:[
    {role:"editor",model:"item",operations:["read"],read_fields:["$id","code","owner","score"],record:{kind:"actor_equals_field",field:"owner"}},
    {role:"editor",model:"item",operations:["create","update"],write_fields:["owner","code","score"],record:{kind:"all"}},
  ]
 }`,
  );
  const context = human(scopedApp);
  const queries: { field: string; op: string; value: string | string[] }[] = [];
  const observed: DataContext = {
    ...context,
    transaction: (run) =>
      context.transaction((db) =>
        run({
          ...db,
          call: (operation, request) => {
            if (operation === "kernel_data_query") {
              queries.push(...(request.where as typeof queries));
            }
            return db.call(operation, request);
          },
        }),
      ),
  };

  const asOf = "2026-11-19";
  const later = "2026-11-20";
  const keys = [
    "Mixed Case",
    "mixed case",
    "Cafe\u0301",
    "Café",
    "🦋  doubled  spacing",
    "O'Reilly",
  ];
  while (keys.length < 100) keys.push(`existing-${keys.length}`);
  const seed = {
    model: "item",
    asOf,
    requestId: randomUUID(),
    rows: keys.map((code) => ({ values: { code, owner: "person" } })),
  };
  const save = (rows: RecordImportRow[], date = asOf, actorContext = context) =>
    applyRecordImport(scopedApp.definition, actorContext, {
      ...seed,
      asOf: date,
      requestId: randomUUID(),
      rows,
    });
  await applyRecordImport(scopedApp.definition, context, seed);
  const expectedIds = prepareRecordImport(scopedApp.definition, seed).writes.map(
    (write) => write.new_record_id,
  );
  await save([{ recordId: expectedIds[0]!, values: { code: "renamed" } }], later);
  const otherActor = "somebody-else";
  const binding = await scopedApp.owner.query(
    "select kernel_bind_actor_membership($1::jsonb) result",
    [
      JSON.stringify({
        principal_name: scopedApp.runtimeRole,
        app_id: scopedApp.app,
        customer_id: "tenant",
        actor_id: otherActor,
        actor_kind: "human",
        role: "editor",
        fence_generation: 1,
      }),
    ],
  );
  expect(binding.rows[0]?.result.ok).toBe(true);
  await save(
    [{ values: { code: "hidden", owner: otherActor } }],
    asOf,
    createPostgresDataContext({
      pool: scopedApp.runtime,
      appId: scopedApp.app,
      customerId: "tenant",
      actorId: otherActor,
      actorBinding: { role: "editor", fenceGeneration: 1 },
      sourceKind: "user",
      authorize: async () => {},
      verifyRelease: () => {},
    }),
  );

  const scalarMatch = (code: string, date = asOf) =>
    context.transaction((db) =>
      db.call("kernel_data_query", {
        kind: "list",
        schema_version: scopedApp.definition.schemaVersion,
        model_id: seed.model,
        as_of: date,
        where: [{ field: "code", op: "eq", value: code }],
        select: ["$id"],
        limit: 2,
      }),
    );
  for (const [index, key] of keys.slice(0, 6).entries())
    expect(await scalarMatch(key)).toEqual([{ record_id: expectedIds[index] }]);
  expect(await scalarMatch(keys[0]!, later)).toEqual([]);
  expect(await scalarMatch("hidden")).toEqual([]);

  const match = { model: seed.model, asOf, matchBy: "code" };
  const preview = (rows: { values: { code: string; owner?: string; score?: string } }[]) =>
    applyRecordImport(
      scopedApp.definition,
      observed,
      { ...match, requestId: randomUUID(), rows },
      { preview: true },
    );

  const updates = await preview(keys.map((code) => ({ values: { code, score: "4" } })));
  expect(updates.input.rows.map((row) => row.recordId)).toEqual(expectedIds);
  expect(queries.splice(0)).toEqual([
    { field: "code", op: "in", value: keys.slice(0, 50) },
    { field: "code", op: "in", value: keys.slice(50) },
  ]);

  const mixedRows = [
    ...keys.slice(0, 75).map((code) => ({ values: { code, score: "5" } })),
    ...Array.from({ length: 25 }, (_, index) => ({
      values: { code: `new-${index}`, owner: "person" },
    })),
  ];
  const mixed = await preview(mixedRows);
  expect(mixed.input.rows.map((row) => row.recordId)).toEqual([
    ...expectedIds.slice(0, 75),
    ...Array(25).fill(undefined),
  ]);
  expect(queries.splice(0)).toHaveLength(2);

  const replayOptions = { schemaRevisionId: mixed.schemaRevisionId };
  const applied = await applyRecordImport(
    scopedApp.definition,
    observed,
    mixed.input,
    replayOptions,
  );
  expect(
    await applyRecordImport(scopedApp.definition, observed, mixed.input, replayOptions),
  ).toEqual(applied);
  expect(queries).toHaveLength(0);
  const originalInput = { ...mixed.input, matchBy: "code", rows: mixedRows };
  expect(
    (await applyRecordImport(scopedApp.definition, observed, originalInput, { preview: true }))
      .input,
  ).toEqual(mixed.input);
  expect(queries.splice(0)).toHaveLength(2);

  await expect(
    preview([{ values: { code: keys[0]! } }, { values: { code: "hidden" } }]),
  ).rejects.toThrow(/Row 2: Owner is required for a new record/);
  expect(queries.splice(0)).toHaveLength(1);

  // Reuse the renamed key on a new record with an overlapping effective date.
  // The live values remain unique, but at the earlier date both records match.
  await save([{ values: { code: keys[0]!, owner: "person" } }]);
  await expect(
    preview([
      { values: { code: "new-0" } },
      { values: { code: keys[0]! } },
      { values: { code: "absent" } },
    ]),
  ).rejects.toThrow(/Row 2: multiple records match Code/);
  expect(queries.splice(0)).toHaveLength(1);
}, 90_000);
