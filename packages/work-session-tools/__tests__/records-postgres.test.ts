// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createDataClient, type DataContext } from "@autograph/generated-app-runtime/data";
import { createPostgresDataContext } from "@autograph/generated-app-runtime/postgres";
import { mapImportCsv } from "../import/csv";
import { importRecords } from "../import/integrations";
import { previewMappedImport } from "../import/server";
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
  const rename = await applyRecordImport(
    app.definition,
    context,
    {
      ...input,
      requestId: randomUUID(),
      rows: [
        { recordId: updatePreview.input.rows[0]!.recordId, values: { code: "import-1-renamed" } },
      ],
    },
    { preview: true },
  );
  await applyRecordImport(app.definition, context, rename.input);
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
    {role:"editor",model:"item",operations:["read"],read_fields:["$id","$version","code","owner","score"],record:{kind:"actor_equals_field",field:"owner"}},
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
  const rename = await applyRecordImport(
    scopedApp.definition,
    context,
    {
      ...seed,
      requestId: randomUUID(),
      asOf: later,
      rows: [{ recordId: expectedIds[0]!, values: { code: "renamed" } }],
    },
    { preview: true },
  );
  await applyRecordImport(scopedApp.definition, context, rename.input);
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
    { field: "$id", op: "in", value: expectedIds },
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
  expect(queries.splice(0)).toHaveLength(3);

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
  // A new preview sees the versions just written. Only the original input is an exact retry.
  const fresh = await preview(mixedRows);
  expect(fresh.input.rows[0]?.recordId).toBe(mixed.input.rows[0]?.recordId);
  expect(fresh.input.rows[0]?.ifVersion).not.toBe(mixed.input.rows[0]?.ifVersion);
  expect(queries.splice(0)).toHaveLength(3);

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

test("imports 501 updates atomically with a single retryable receipt", async () => {
  const context = human(app);
  const versionReadSizes: number[] = [];
  const expectedPageSizes = [100, 100, 100, 100, 100, 1];
  const observed: DataContext = {
    ...context,
    transaction: (run) =>
      context.transaction((db) =>
        run({
          ...db,
          call: (operation, request) => {
            if (
              operation === "kernel_data_query" &&
              Array.isArray(request.select) &&
              request.select.includes("$version")
            ) {
              versionReadSizes.push(Number(request.limit));
            }
            return db.call(operation, request);
          },
        }),
      ),
  };
  const prefix = randomUUID();
  const codes = Array.from({ length: 501 }, (_, index) => `${prefix}-${index}`);
  const seed = {
    model: "item",
    asOf: "2026-12-01",
    requestId: randomUUID(),
    rows: codes.map((code) => ({ values: { code, owner: prefix, score: "1" } })),
  };
  await applyRecordImport(app.definition, context, seed);
  const recordIds = prepareRecordImport(app.definition, seed).writes.map(
    (write) => write.new_record_id!,
  );

  const preview = (rows: RecordImportRow[], matchBy?: string) =>
    applyRecordImport(
      app.definition,
      observed,
      { ...seed, requestId: randomUUID(), rows, matchBy },
      { preview: true },
    );
  const matched = await preview(
    codes.map((code) => ({ values: { code, score: "2" } })),
    "code",
  );
  expect(matched.input.rows.map((row) => row.recordId)).toEqual(recordIds);
  expect(versionReadSizes.splice(0)).toEqual(expectedPageSizes);

  const last = matched.input.rows.at(-1)!;
  await applyRecordImport(app.definition, context, {
    ...seed,
    requestId: randomUUID(),
    rows: [{ recordId: last.recordId, ifVersion: last.ifVersion, values: { score: "3" } }],
  });
  const save = ({ input, schemaRevisionId }: typeof matched) =>
    applyRecordImport(app.definition, context, input, { schemaRevisionId });
  await expect(save(matched)).rejects.toMatchObject({ envelope: { code: "version_conflict" } });

  const fresh = await preview(recordIds.map((recordId) => ({ recordId, values: { score: "2" } })));
  expect(versionReadSizes).toEqual(expectedPageSizes);
  expect(fresh.input.rows.slice(0, -1).map((row) => row.ifVersion)).toEqual(
    matched.input.rows.slice(0, -1).map((row) => row.ifVersion),
  );
  expect(fresh.input.rows.at(-1)?.ifVersion).not.toBe(last.ifVersion);
  const saved = await save(fresh);
  expect(saved.count).toBe(501);
  expect(await save(fresh)).toEqual(saved);
  const data = createDataClient(app.definition, context) as unknown as {
    item: { count(input: unknown): Promise<string> };
  };
  expect(
    await data.item.count({
      asOf: seed.asOf,
      where: [
        { field: "owner", op: "eq", value: prefix },
        { field: "score", op: "eq", value: "2" },
      ],
    }),
  ).toBe("501");
  const receipts = await app.owner.query<{ idempotency_key: string }>(
    "select idempotency_key from change_set where idempotency_key = any($1::text[])",
    [[matched.input.requestId, fresh.input.requestId]],
  );
  expect(receipts.rows).toEqual([{ idempotency_key: fresh.input.requestId }]);
}, 90_000);

test.each(["mainline", "draft"] as const)(
  "%s refuses the whole import if a matched or explicit update changed since preview",
  async (mode) => {
    const context = human(app);
    const asOf = "2026-12-01";
    const code = randomUUID();
    const seed = {
      model: "item",
      asOf,
      requestId: randomUUID(),
      rows: [{ values: { code, owner: "Original", score: "1" } }],
    };
    await applyRecordImport(app.definition, context, seed);
    const recordId = prepareRecordImport(app.definition, seed).writes[0]!.new_record_id!;
    const preview = (match: boolean) =>
      applyRecordImport(
        app.definition,
        context,
        {
          ...seed,
          requestId: randomUUID(),
          ...(match ? { matchBy: "code" } : {}),
          rows: [
            { values: { code: randomUUID(), owner: "Would be created" } },
            match ? { values: { code, score: "2" } } : { recordId, values: { score: "2" } },
          ],
        },
        { preview: true, mode },
      );
    const matched = await preview(true);
    const explicit = await preview(false);
    const correction = await applyRecordImport(
      app.definition,
      context,
      {
        ...seed,
        requestId: randomUUID(),
        rows: [{ recordId, values: { owner: "Corrected" } }],
      },
      { preview: true },
    );
    await applyRecordImport(app.definition, context, correction.input);
    for (const frozen of [matched, explicit]) {
      await expect(
        applyRecordImport(app.definition, context, frozen.input, {
          mode,
          schemaRevisionId: frozen.schemaRevisionId,
        }),
      ).rejects.toMatchObject({ envelope: { code: "version_conflict" } });
    }
    const beforeRename = await preview(true);
    const replacement = randomUUID();
    await applyRecordImport(app.definition, context, {
      ...seed,
      requestId: randomUUID(),
      rows: [
        {
          recordId,
          ifVersion: beforeRename.input.rows[1]!.ifVersion,
          values: { code: replacement },
        },
      ],
    });
    await expect(
      applyRecordImport(app.definition, context, beforeRename.input, { mode }),
    ).rejects.toMatchObject({ envelope: { code: "version_conflict" } });
    // Deleting the same subject invalidates a fresh preview too.
    const doomed = await preview(false);
    const data = createDataClient(app.definition, context) as unknown as {
      item: { delete(id: string, options: unknown): Promise<unknown> };
    };
    await data.item.delete(recordId, {
      effectiveStart: asOf,
      idempotencyKey: randomUUID(),
      ifVersion: doomed.input.rows[1]!.ifVersion,
    });
    await expect(
      applyRecordImport(app.definition, context, doomed.input, { mode }),
    ).rejects.toMatchObject({ envelope: { code: "version_conflict" } });
    const refused = [matched, explicit, beforeRename, doomed].map(({ input }) => input.requestId);
    const receipts = await app.owner.query(
      "select id from change_set where idempotency_key = any($1::text[])",
      [refused],
    );
    expect(receipts.rows).toEqual([]);
  },
  60_000,
);

test("a readable match with a hidden version is never reclassified as a create", async () => {
  const scoped = await install(
    "restricted-import",
    `
 authorization: {
  roles:[{id:"editor",label:"Editor"}]
  grants:[
    {role:"editor",model:"item",operations:["read"],read_fields:["$id","code","owner"],record:{kind:"all"}},
    {role:"editor",model:"item",operations:["read"],read_fields:["$id","$version"],record:{kind:"actor_equals_field",field:"owner"}},
    {role:"editor",model:"item",operations:["create","update"],write_fields:["owner","code"],record:{kind:"all"}},
  ]
 }`,
  );
  const context = human(scoped);
  const input = {
    model: "item",
    asOf: "2026-12-01",
    requestId: randomUUID(),
    rows: [{ values: { owner: "a colleague", code: "unique" } }],
  };
  await applyRecordImport(scoped.definition, context, input);
  const recordId = prepareRecordImport(scoped.definition, input).writes[0]!.new_record_id!;
  for (const match of [true, false]) {
    await expect(
      applyRecordImport(
        scoped.definition,
        context,
        {
          ...input,
          requestId: randomUUID(),
          ...(match ? { matchBy: "code" } : {}),
          rows: [{ ...(!match ? { recordId } : {}), values: { owner: "person", code: "unique" } }],
        },
        { preview: true },
      ),
    ).rejects.toThrow(/Check access/);
  }
}, 60_000);

test("batches 500 numeric is_unique matchBy updates, enforces SQL guards, and preserves historical effectiveStartColumn dates", async () => {
  const numericApp = await install(
    "numeric-historical-import",
    false,
    `{id:"department",label:"Department",kind:"lookup",fields:[
      {id:"code",label:"Code",type:"text",required:true,is_unique:true},
      {id:"name",label:"Name",type:"text",required:true}
    ]},
    {id:"worker",label:"Worker",kind:"entity",fields:[
      {id:"serial",label:"Serial",type:"number",required:true,is_unique:true},
      {id:"stamped_at",label:"Stamped At",type:"datetime",is_unique:true},
      {id:"owner",label:"Owner",type:"text",required:true},
      {id:"score",label:"Score",type:"number"},
      {id:"hired_on",label:"Hire Date",type:"date"},
      {id:"department",label:"Department",type:"relation",target_model:"department"}
    ]}`,
  );
  const context = human(numericApp);
  let queryCount = 0;
  const observed: DataContext = {
    ...context,
    transaction: (run) =>
      context.transaction((db) =>
        run({
          ...db,
          call: (operation, request) => {
            if (operation === "kernel_data_query") queryCount += 1;
            return db.call(operation, request);
          },
        }),
      ),
  };

  // Seed 500 worker records (including serial "12.00" to test Postgres numeric equality against "12").
  const seedRows: RecordImportRow[] = Array.from({ length: 500 }, (_, index) => ({
    values: {
      serial: index === 11 ? "12.00" : String(index + 1),
      owner: `Worker ${index + 1}`,
      score: "1",
    },
  }));
  const seedInput = {
    model: "worker",
    asOf: "2026-12-01",
    requestId: randomUUID(),
    rows: seedRows,
  };
  await applyRecordImport(numericApp.definition, context, seedInput);

  // 500-row numeric matchBy preview must use 10 match batches (50) + 5 version pages (100) = 15 queries.
  queryCount = 0;
  const updatePreview = await applyRecordImport(
    numericApp.definition,
    observed,
    {
      model: "worker",
      asOf: "2026-12-01",
      requestId: randomUUID(),
      matchBy: "serial",
      rows: Array.from({ length: 500 }, (_, index) => ({
        values: {
          serial: String(index + 1),
          score: "2",
        },
      })),
    },
    { preview: true },
  );
  expect(queryCount).toBe(15);
  expect(updatePreview.input.rows.every((row) => Boolean(row.recordId && row.ifVersion))).toBe(
    true,
  );
  await applyRecordImport(numericApp.definition, context, updatePreview.input, {
    schemaRevisionId: updatePreview.schemaRevisionId,
  });

  // SQL guards: reject op: "in" on non-unique number field `score` and reject ["NaN"] on unique `serial`.
  await expect(
    context.transaction((db) =>
      db.call("kernel_data_query", {
        kind: "list",
        schema_version: numericApp.definition.schemaVersion,
        model_id: "worker",
        as_of: "2026-12-01",
        where: [{ field: "score", op: "in", value: ["1", "2"] }],
        select: ["$id"],
        limit: 10,
      }),
    ),
  ).rejects.toThrow(/unsupported query operator or value/);
  await expect(
    context.transaction((db) =>
      db.call("kernel_data_query", {
        kind: "list",
        schema_version: numericApp.definition.schemaVersion,
        model_id: "worker",
        as_of: "2026-12-01",
        where: [{ field: "serial", op: "in", value: ["NaN"] }],
        select: ["$id"],
        limit: 10,
      }),
    ),
  ).rejects.toThrow(/expected 1 to 100 unique number field values/);

  // Exotic numeric spelling ("1e2" -> 100) falls back to exact eq, and duplicate resolved recordId
  // across dates fails during preview with the chronological-batches hint.
  const exoticPreview = await applyRecordImport(
    numericApp.definition,
    context,
    {
      model: "worker",
      asOf: "2026-12-01",
      requestId: randomUUID(),
      matchBy: "serial",
      rows: [{ values: { serial: "1e2", score: "3" } }],
    },
    { preview: true },
  );
  expect(exoticPreview.input.rows[0]?.recordId).toBe(updatePreview.input.rows[99]?.recordId);

  await expect(
    applyRecordImport(
      numericApp.definition,
      context,
      {
        model: "worker",
        asOf: "2026-12-01",
        requestId: randomUUID(),
        matchBy: "serial",
        rows: [
          { effectiveStart: "2026-12-01", values: { serial: "1e2", score: "4" } },
          { effectiveStart: "2026-12-02", values: { serial: "100", score: "5" } },
        ],
      },
      { preview: true },
    ),
  ).rejects.toThrow(
    /Import multiple dates for the same record in separate chronological batches\./,
  );

  // Even when a record's unique numeric value changed between two dates (700 in 2024 -> 701 in 2025),
  // mixing scientific notation (`7e2`) with plain decimal (`700`) across those dates is rejected
  // before lookup so the batch cannot plan an update + create.
  const shiftedCreate = await applyRecordImport(numericApp.definition, context, {
    model: "worker",
    asOf: "2024-01-01",
    requestId: randomUUID(),
    rows: [{ values: { serial: "700", owner: "Shift", score: "1" } }],
  });
  const shiftedId = shiftedCreate.input.rows[0]?.recordId ?? "";
  const createdLookup = await previewMappedImport(numericApp.definition, context, {
    asOf: "2024-01-01",
    mapping: { model: "worker", columns: { serial: "serial", score: "score" }, matchBy: "serial" },
    rows: [{ serial: "700", score: "1" }],
  });
  expect(createdLookup.ok).toBe(true);
  if (!createdLookup.ok) throw new Error("expected ok");
  const existingShiftId = createdLookup.preview.input.rows[0]?.recordId ?? shiftedId;
  const shiftPreview = await applyRecordImport(
    numericApp.definition,
    context,
    {
      model: "worker",
      asOf: "2025-01-01",
      requestId: randomUUID(),
      rows: [{ recordId: existingShiftId, values: { serial: "701", score: "2" } }],
    },
    { preview: true },
  );
  await applyRecordImport(numericApp.definition, context, shiftPreview.input, {
    schemaRevisionId: shiftPreview.schemaRevisionId,
  });
  await expect(
    applyRecordImport(
      numericApp.definition,
      context,
      {
        model: "worker",
        asOf: "2026-12-01",
        requestId: randomUUID(),
        matchBy: "serial",
        rows: [
          { effectiveStart: "2024-01-01", values: { serial: "7e2", score: "3" } },
          { effectiveStart: "2025-01-01", values: { serial: "700", score: "4" } },
        ],
      },
      { preview: true },
    ),
  ).rejects.toThrow(
    /duplicate Serial value in this file\. Import multiple dates for the same record in separate chronological batches\./,
  );
  // Mixed explicit recordId update supplying serial 700 on 2024-01-01 + matchBy lookup on 2025-01-01
  // is also rejected before lookup.
  await expect(
    applyRecordImport(
      numericApp.definition,
      context,
      {
        model: "worker",
        asOf: "2026-12-01",
        requestId: randomUUID(),
        matchBy: "serial",
        rows: [
          {
            effectiveStart: "2024-01-01",
            recordId: existingShiftId,
            values: { serial: "700", score: "3" },
          },
          { effectiveStart: "2025-01-01", values: { serial: "700", score: "4" } },
        ],
      },
      { preview: true },
    ),
  ).rejects.toThrow(
    /duplicate Serial value in this file\. Import multiple dates for the same record in separate chronological batches\./,
  );
  // Unsupported non-decimal numeric matchBy spellings (e.g. PG16 hex `0x2bc`) are rejected before lookup.
  await expect(
    applyRecordImport(
      numericApp.definition,
      context,
      {
        model: "worker",
        asOf: "2026-12-01",
        requestId: randomUUID(),
        matchBy: "serial",
        rows: [
          { effectiveStart: "2024-01-01", values: { serial: "0x2bc", score: "3" } },
          { effectiveStart: "2025-01-01", values: { serial: "700", score: "4" } },
        ],
      },
      { preview: true },
    ),
  ).rejects.toThrow(/supported decimal number/);

  // Equivalent datetime matchBy spellings across dates (even when the record's unique timestamp
  // shifted on the later date) are rejected before lookup so the batch cannot plan update + create.
  await applyRecordImport(numericApp.definition, context, {
    model: "worker",
    asOf: "2024-01-01",
    requestId: randomUUID(),
    rows: [
      {
        values: {
          serial: "800",
          stamped_at: "2024-01-01T12:00:00Z",
          owner: "DtShift",
          score: "1",
        },
      },
    ],
  });
  const dtLookup = await previewMappedImport(numericApp.definition, context, {
    asOf: "2024-01-01",
    mapping: {
      model: "worker",
      columns: { serial: "serial", stamped_at: "stamped_at", score: "score" },
      matchBy: "stamped_at",
    },
    rows: [{ serial: "800", stamped_at: "2024-01-01T12:00:00Z", score: "1" }],
  });
  expect(dtLookup.ok).toBe(true);
  if (!dtLookup.ok) throw new Error("expected ok");
  const dtShiftId = dtLookup.preview.input.rows[0]?.recordId ?? "";
  const dtShiftPreview = await applyRecordImport(
    numericApp.definition,
    context,
    {
      model: "worker",
      asOf: "2025-01-01",
      requestId: randomUUID(),
      rows: [{ recordId: dtShiftId, values: { stamped_at: "2025-06-01T00:00:00Z" } }],
    },
    { preview: true },
  );
  await applyRecordImport(numericApp.definition, context, dtShiftPreview.input, {
    schemaRevisionId: dtShiftPreview.schemaRevisionId,
  });
  await expect(
    applyRecordImport(
      numericApp.definition,
      context,
      {
        model: "worker",
        asOf: "2026-12-01",
        requestId: randomUUID(),
        matchBy: "stamped_at",
        rows: [
          {
            effectiveStart: "2024-01-01",
            values: { stamped_at: "2024-01-01T12:00:00Z", score: "2" },
          },
          {
            effectiveStart: "2025-01-01",
            values: { stamped_at: "2024-01-01T07:00:00-05:00", score: "3" },
          },
        ],
      },
      { preview: true },
    ),
  ).rejects.toThrow(
    /duplicate Stamped At value in this file\. Import multiple dates for the same record in separate chronological batches\./,
  );

  // Dual-use effectiveStartColumn (`hired_on` populates both the field and `$effectiveStart`)
  // and date-grouped relation visibility across 2024 vs 2025 vs blank fallback.
  await applyRecordImport(numericApp.definition, context, {
    model: "department",
    asOf: "2025-01-01",
    requestId: randomUUID(),
    rows: [{ values: { code: "ENG", name: "Engineering" } }],
  });

  const histPreview = await previewMappedImport(numericApp.definition, context, {
    mapping: {
      model: "worker",
      columns: { serial: "serial", owner: "owner", hired_on: "hired_on", dept: "department" },
      effectiveStartColumn: "hired_on",
      relationLookup: { department: "code" },
    },
    asOf: "2026-12-25",
    rows: [
      { serial: "901", owner: "Alice", hired_on: "2024-03-15", dept: "" },
      { serial: "902", owner: "Bob", hired_on: "2025-07-01", dept: "ENG" },
      { serial: "903", owner: "Cara", hired_on: "", dept: "ENG" },
    ],
  });
  expect(histPreview.ok).toBe(true);
  if (!histPreview.ok) throw new Error("expected ok");
  await applyRecordImport(numericApp.definition, context, histPreview.preview.input, {
    schemaRevisionId: histPreview.preview.schemaRevisionId,
  });

  const data = createDataClient(numericApp.definition, context) as unknown as {
    worker: { list(input: unknown): Promise<{ serial: string; hiredOn?: string | null }[]> };
  };
  const at2024 = await data.worker.list({
    asOf: "2024-06-01",
    select: ["serial", "hiredOn"],
    where: [{ field: "serial", op: "gte", value: "900" }],
  });
  expect(at2024).toEqual([{ serial: "901", hiredOn: "2024-03-15" }]);
  const at2025 = await data.worker.list({
    asOf: "2025-08-01",
    select: ["serial", "hiredOn"],
    where: [{ field: "serial", op: "gte", value: "900" }],
    orderBy: [{ field: "serial", direction: "asc" }],
  });
  expect(at2025).toEqual([
    { serial: "901", hiredOn: "2024-03-15" },
    { serial: "902", hiredOn: "2025-07-01" },
  ]);

  // Relation ENG did not exist on 2024-03-15, so referencing it on that date must fail with date context.
  const invisibleRel = await previewMappedImport(numericApp.definition, context, {
    mapping: {
      model: "worker",
      columns: { serial: "serial", owner: "owner", hired_on: "hired_on", dept: "department" },
      effectiveStartColumn: "hired_on",
      relationLookup: { department: "code" },
    },
    asOf: "2026-12-25",
    rows: [{ serial: "904", owner: "Dan", hired_on: "2024-03-15", dept: "ENG" }],
  });
  expect(invisibleRel.ok).toBe(false);
  if (!invisibleRel.ok) {
    expect(invisibleRel.transform.issues[0]?.message).toContain("as of 2024-03-15");
  }

  // Standalone effectiveStartColumn works with strictHeaders: true in importRecords and flags malformed dates.
  const imported = await importRecords(numericApp.definition, context, {
    table: "worker",
    source: "hr_csv",
    asOf: "2026-12-25",
    strictHeaders: true,
    records: [{ serial: "905", owner: "Eve", effective_date: "2024-09-01" }],
    mapping: {
      model: "worker",
      columns: { serial: "serial", owner: "owner" },
      effectiveStartColumn: "effective_date",
    },
  });
  expect(imported).toMatchObject({ status: "imported", count: 1 });
  const bad = await importRecords(numericApp.definition, context, {
    table: "worker",
    source: "hr_csv",
    asOf: "2026-12-25",
    records: [{ serial: "906", owner: "Fay", effective_date: "2024-02-30" }],
    mapping: {
      model: "worker",
      columns: { serial: "serial", owner: "owner" },
      effectiveStartColumn: "effective_date",
    },
  });
  expect(bad).toMatchObject({
    status: "needs_mapping",
    rowNumbers: [1],
    issues: [{ code: "invalid_effective_start", row: 1, column: "effective_date" }],
  });
}, 90_000);
