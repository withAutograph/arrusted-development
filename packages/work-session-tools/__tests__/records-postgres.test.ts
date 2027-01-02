// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  createDataClient,
  getDraftCorrectionConflicts,
  type DataContext,
} from "@autograph/generated-app-runtime/data";
import { createPostgresDataContext } from "@autograph/generated-app-runtime/postgres";
import { mapImportCsv } from "../import/csv";
import { previewMappedImport } from "../import/server";
import {
  applyRecordImport,
  prepareRecordImport,
  previewComparedImport,
  type RecordImportRow,
} from "../records";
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
  await expect(
    previewMappedImport(scoped.definition, context, {
      mapping: { model: "item", columns: { Code: "code", Owner: "owner" }, matchBy: "code" },
      rows: [{ Code: "unique", Owner: "a colleague" }],
      asOf: input.asOf,
    }),
  ).rejects.toThrow(/access|authorized|authorization/i);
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

test("batches 500 numeric is_unique matchBy updates and enforces SQL guards", async () => {
  const numericApp = await install(
    "numeric-batch-import",
    false,
    `{id:"worker",label:"Worker",kind:"entity",fields:[
      {id:"serial",label:"Serial",type:"number",required:true,is_unique:true},
      {id:"owner",label:"Owner",type:"text",required:true},
      {id:"score",label:"Score",type:"number"}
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
  await applyRecordImport(numericApp.definition, context, {
    model: "worker",
    asOf: "2026-12-01",
    requestId: randomUUID(),
    rows: seedRows,
  });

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

  // SQL guards: reject op: "in" on non-unique number field `score` and reject ["NaN"] / ["Infinity"] on unique `serial`.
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
  for (const invalid of ["NaN", "Infinity"]) {
    await expect(
      context.transaction((db) =>
        db.call("kernel_data_query", {
          kind: "list",
          schema_version: numericApp.definition.schemaVersion,
          model_id: "worker",
          as_of: "2026-12-01",
          where: [{ field: "serial", op: "in", value: [invalid] }],
          select: ["$id"],
          limit: 10,
        }),
      ),
    ).rejects.toThrow(/expected 1 to 100 unique number field values/);
  }

  // Exotic numeric spelling ("1e2" -> 100) falls back to exact eq, and duplicate resolved recordId fails preview.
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
          { values: { serial: "1e2", score: "4" } },
          { values: { serial: "100", score: "5" } },
        ],
      },
      { preview: true },
    ),
  ).rejects.toThrow(/duplicate Serial value in this file\./);
}, 120_000);

test("a mapped mixed-date import resolves historical keys and commits atomically with a frozen retry", async () => {
  const context = human(app);
  const historicalDate = "2027-02-01";
  const asOf = "2027-04-01";
  const originalCode = randomUUID();
  const currentCode = randomUUID();
  const newCode = randomUUID();
  const seed = {
    model: "item",
    asOf: "2027-01-01",
    requestId: randomUUID(),
    rows: [{ values: { code: originalCode, owner: "Historical", score: "1" } }],
  };
  await applyRecordImport(app.definition, context, seed);
  const recordId = prepareRecordImport(app.definition, seed).writes[0]!.new_record_id!;
  const update = async (date: string, values: Record<string, string>) => {
    const preview = await applyRecordImport(
      app.definition,
      context,
      {
        ...seed,
        asOf: date,
        requestId: randomUUID(),
        rows: [{ recordId, values }],
      },
      { preview: true },
    );
    await applyRecordImport(app.definition, context, preview.input);
  };
  await update("2027-03-01", { code: currentCode, score: "3" });

  const previewMapped = async (code: string) => {
    const result = await previewMappedImport(app.definition, context, {
      mapping: {
        model: "item",
        columns: { Code: "code", Owner: "owner", Score: "score" },
        matchBy: "code",
        effectiveStartColumn: "Event date",
        useImportDateForBlanks: true,
      },
      asOf,
      rows: [
        { Code: code, Owner: "New", Score: "4", "Event date": "" },
        { Code: originalCode, Score: "2", "Event date": historicalDate },
      ],
    });
    if (!result.ok) throw new Error(JSON.stringify(result.transform.issues));
    return result.preview;
  };
  await expect(previewMapped(currentCode)).rejects.toThrow(/duplicate Code.*separate batches/);
  const stale = await previewMapped(newCode);
  expect(stale.input.rows[1]).toMatchObject({ recordId, effectiveStart: historicalDate });
  const save = ({ input, schemaRevisionId }: typeof stale) =>
    applyRecordImport(app.definition, context, input, { schemaRevisionId });

  await update(historicalDate, { score: "5" });
  await expect(save(stale)).rejects.toMatchObject({ envelope: { code: "version_conflict" } });
  const data = createDataClient(app.definition, context) as unknown as {
    item: { list(input: unknown): Promise<Record<string, unknown>[]> };
  };
  const list = (date: string, code: string) =>
    data.item.list({
      asOf: date,
      select: ["score"],
      where: [{ field: "code", op: "eq", value: code }],
    });
  expect(await list(asOf, newCode)).toEqual([]);
  const fresh = await previewMapped(newCode);
  const saved = await save(fresh);
  expect(await save(fresh)).toEqual(saved);
  expect(await list(historicalDate, originalCode)).toMatchObject([{ score: "2" }]);
  expect(await list(asOf, currentCode)).toMatchObject([{ score: "3" }]);
  expect(await list(historicalDate, newCode)).toEqual([]);
  expect(await list(asOf, newCode)).toMatchObject([{ score: "4" }]);
});

test("mapped preview compares at each row date, omits no-ops and saves exactly the remaining rows", async () => {
  const context = human(app);
  const asOf = "2027-04-10";
  const a = randomUUID(),
    b = randomUUID(),
    c = randomUUID();
  await applyRecordImport(app.definition, context, {
    model: "item",
    asOf: "2027-02-01",
    requestId: randomUUID(),
    rows: [a, b].map((code) => ({ values: { code, owner: "Lee", score: "10" } })),
  });
  const mapping = {
    model: "item",
    columns: { Code: "code", Owner: "owner", Score: "score" },
    matchBy: "code",
    effectiveStartColumn: "Date",
  };
  const rows = [
    { Code: a, Owner: "Lee", Score: "10.00", Date: "2027-03-01" },
    { Code: b, Owner: "Lee", Score: "15", Date: "2027-03-02" },
    { Code: c, Owner: "Kim", Score: "9", Date: "2027-03-03" },
  ];
  const result = await previewMappedImport(app.definition, context, { mapping, asOf, rows });
  if (!result.ok) throw new Error(JSON.stringify(result.transform.issues));
  const { preview } = result;
  const invalid: DataContext = {
    ...context,
    transaction: (run) =>
      context.transaction((db) =>
        run({
          ...db,
          call: (operation, request) => {
            if (operation === "kernel_validate_change_set_dry_run")
              throw Object.assign(new Error("invalid"), {
                envelope: {
                  code: "contract_validation_failed",
                  message: "invalid",
                  details: [
                    { code: "invalid", message: "invalid", path: "writes[0].values.score" },
                  ],
                },
              });
            return db.call(operation, request);
          },
        }),
      ),
  };
  await expect(
    previewMappedImport(app.definition, invalid, { mapping, asOf, rows }),
  ).rejects.toMatchObject({ envelope: { details: [{ path: "writes[1].values.score" }] } });
  expect(preview.writeRowNumbers).toEqual([2, 3]);
  expect(preview.previewRows[0]).toMatchObject({ changedFields: [], previousValues: {} });
  for (const row of preview.previewRows.slice(0, 2)) {
    expect(Object.getPrototypeOf(row.previousValues!)).toBe(Object.prototype);
  }
  expect(preview.previewRows[1]).toMatchObject({
    changedFields: ["score"],
    previousValues: { score: "10" },
  });
  expect(preview.input.rows.map((row) => row.effectiveStart)).toEqual(["2027-03-02", "2027-03-03"]);
  expect(preview.input.rows[0]!.ifVersion).toBeTruthy();
  expect(preview.input.rows[0]).not.toHaveProperty("previousValues");
  const save = () =>
    applyRecordImport(app.definition, context, preview.input, {
      schemaRevisionId: preview.schemaRevisionId,
    });
  const receipt = await save();
  expect(receipt.count).toBe(2);
  expect(await save()).toEqual(receipt);
  const again = await previewMappedImport(app.definition, context, { mapping, asOf, rows });
  expect(again).toMatchObject({
    ok: true,
    preview: { count: 0, writeRowNumbers: [], input: { rows: [] } },
  });
  // A connector null is an omission. Only an explicit typed update clears the field.
  const omitted = await previewMappedImport(app.definition, context, {
    mapping,
    asOf,
    rows: [{ ...rows[1]!, Score: null }],
  });
  expect(omitted).toMatchObject({ ok: true, preview: { count: 0 } });
  const clear = await applyRecordImport(
    app.definition,
    context,
    {
      model: "item",
      asOf,
      requestId: randomUUID(),
      rows: [{ recordId: preview.input.rows[0]!.recordId, values: { score: null } }],
    },
    { preview: true },
  );
  expect(clear.input.rows[0]!.values).toEqual({ score: null });
  await applyRecordImport(app.definition, context, clear.input, {
    schemaRevisionId: clear.schemaRevisionId,
  });
  const afterClear = await previewMappedImport(app.definition, context, {
    mapping,
    asOf,
    rows: [{ ...rows[1]!, Date: asOf }],
  });
  expect(afterClear).toMatchObject({
    ok: true,
    preview: {
      count: 1,
      previewRows: [{ changedFields: ["score"], previousValues: {} }],
    },
  });
  const earlier = await previewMappedImport(app.definition, context, {
    mapping,
    asOf,
    rows: [{ ...rows[1]!, Date: "2027-02-14" }],
  });
  expect(earlier).toMatchObject({
    ok: true,
    preview: { count: 1, previewRows: [{ previousValues: { score: "10" } }] },
  });
}, 60_000);

test("mapped structured values reject encoded clears and compare equivalent instants", async () => {
  const target = await install(
    "import-null",
    false,
    `{id:"entry",label:"Entry",kind:"entity",fields:[
      {id:"code",label:"Code",type:"text",is_unique:true,required:true},
      {id:"posted",label:"Posted",type:"datetime"},
      {id:"amount",label:"Amount",type:"number"},
      {id:"rate",label:"Rate",type:"money_rate"},
      {id:"parent",label:"Parent",type:"relation",target_model:"item"},
      {id:"tags",label:"Tags",type:"text_list"}
    ],many_relations:[{id:"links",label:"Links",target_model:"item"}]}`,
  );
  const context = human(target);
  const asOf = "2027-01-02";
  const createParent = {
    model: "item",
    asOf,
    requestId: randomUUID(),
    rows: [{ values: { owner: "person" } }, { values: { owner: "other" } }],
  };
  await applyRecordImport(target.definition, context, createParent);
  const parents = prepareRecordImport(target.definition, createParent).writes;
  const parent = parents[0]!.new_record_id!;
  const other = parents[1]!.new_record_id!;
  const rate = { amount: "10", currency: "USD", period: "hourly" };
  await applyRecordImport(target.definition, context, {
    model: "entry",
    asOf,
    requestId: randomUUID(),
    rows: [
      {
        values: {
          code: "A",
          amount: "100",
          rate,
          parent,
          links: [parent, other],
          tags: ["original"],
          posted: "2027-01-02T12:00:00.000Z",
        },
      },
    ],
  });
  const links = (ids: string[]) =>
    previewMappedImport(target.definition, context, {
      asOf,
      mapping: { model: "entry", columns: { Code: "code", Links: "links" }, matchBy: "code" },
      rows: [{ Code: "A", Links: JSON.stringify(ids) }],
    });
  expect(await links([parent.toUpperCase(), other])).toMatchObject({
    ok: true,
    preview: { count: 0 },
  });
  expect(await links([other, parent])).toMatchObject({
    ok: true,
    preview: { previewRows: [{ changedFields: ["links"] }] },
  });
  const batch = (amount: string, price: string | object, mixed = false) =>
    previewMappedImport(target.definition, context, {
      asOf,
      mapping: {
        model: "entry",
        columns: { Code: "code", Amount: "amount", Rate: "rate", Parent: "parent" },
        matchBy: "code",
      },
      rows: [
        {
          Code: "A",
          Amount: amount,
          Rate: JSON.stringify(typeof price === "string" ? { ...rate, amount: price } : price),
          Parent: parent.toUpperCase(),
        },
        ...(mixed ? [{ Code: "B", Amount: "23" }] : []),
      ],
    });
  expect(await batch("1e2", "10.00")).toMatchObject({ ok: true, preview: { count: 0 } });
  expect(await batch("101", "10.01")).toMatchObject({
    ok: true,
    preview: { previewRows: [{ changedFields: ["amount", "rate"] }] },
  });
  for (const mixed of [true, false]) {
    await expect(
      batch("100", { type: "money_rate", value: rate, unexpected: true }, mixed),
    ).rejects.toMatchObject({
      envelope: { code: "contract_validation_failed" },
    });
    await expect(batch("100." + "0".repeat(29), "10", mixed)).rejects.toMatchObject({
      envelope: { code: "contract_validation_failed" },
    });
  }
  const preview = (tags: string) =>
    previewMappedImport(target.definition, context, {
      asOf,
      mapping: { model: "entry", columns: { Code: "code", Tags: "tags" }, matchBy: "code" },
      rows: [{ Code: "A", Tags: tags }],
    });
  await expect(preview("null")).rejects.toThrow(/JSON null cannot clear/);
  expect(await preview('["original"]')).toMatchObject({ ok: true, preview: { count: 0 } });
  const at = (Posted: string) =>
    previewMappedImport(target.definition, context, {
      asOf,
      mapping: { model: "entry", columns: { Code: "code", Posted: "posted" }, matchBy: "code" },
      rows: [{ Code: "A", Posted }],
    });
  for (const equivalent of [
    "2027-01-02T12:00:00.000Z",
    "2027-01-02T07:00:00-05:00",
    "2027-01-01T24:00:00-12:00",
    "2027-01-02T11:59:60Z",
  ])
    expect(await at(equivalent)).toMatchObject({ ok: true, preview: { count: 0 } });
  expect(await at("2027-01-02T12:00:00.000001Z")).toMatchObject({
    ok: true,
    preview: { count: 1 },
  });
  await expect(at(`2027-01-02T12:00:00.${"0".repeat(200)}Z`)).rejects.toThrow();
}, 60_000);

test("a sparse import never requests a restricted field on rows that omit it", async () => {
  const target = await install(
    "sparse-import",
    `
 authorization: {
  roles:[{id:"editor",label:"Editor"}]
  grants:[
    {role:"editor",model:"item",operations:["read","create","update"],read_fields:["$id","$version","code","owner"],write_fields:["code","owner"],record:{kind:"all"}},
    {role:"editor",model:"item",operations:["read","update"],read_fields:["$id","$version","code","owner","score"],write_fields:["code","owner","score"],record:{kind:"actor_equals_field",field:"owner"}},
  ]
 }`,
  );
  const context = human(target);
  const asOf = "2027-01-02";
  await applyRecordImport(target.definition, context, {
    model: "item",
    asOf,
    requestId: randomUUID(),
    rows: [{ values: { code: "A", owner: "person" } }, { values: { code: "B", owner: "another" } }],
  });
  const result = await previewMappedImport(target.definition, context, {
    mapping: {
      model: "item",
      columns: { Code: "code", Owner: "owner", Score: "score" },
      matchBy: "code",
    },
    asOf,
    rows: [
      { Code: "A", Owner: "person", Score: "11" },
      { Code: "B", Owner: "another", Score: "" },
    ],
  });
  expect(result).toMatchObject({
    ok: true,
    preview: {
      writeRowNumbers: [1],
      previewRows: [{ changedFields: ["score"] }, { changedFields: [] }],
    },
  });
}, 60_000);

test("historical import backfills from an explicit ID and preserves later versions", async () => {
  const context = human(app);
  const data = createDataClient(app.definition, context);
  const initial = {
    model: "item",
    asOf: "2025-01-01",
    requestId: randomUUID(),
    rows: [{ values: { owner: "Alice", score: "120" } }],
  };
  await applyRecordImport(app.definition, context, initial);
  const id = prepareRecordImport(app.definition, initial).writes[0]!.new_record_id!;
  const mapping = {
    model: "item",
    columns: { Owner: "owner", Score: "score" },
    recordIdColumn: "ID",
    effectiveStartColumn: "Date",
    history: true,
  };
  const rows = [
    { ID: id, Date: "2024-01-01", Score: "90" },
    { ID: id, Date: "2022-01-01", Owner: "Alice", Score: "90" },
    { ID: id, Date: "2023-01-01", Score: "100" },
    { ID: id, Date: "2023-06-01", Score: "100" },
  ];
  const result = await previewMappedImport(app.definition, context, {
    asOf: initial.asOf,
    mapping,
    rows,
    mode: "draft",
  });
  if (!result.ok) throw new Error("unexpected mapping error");
  const { preview } = result;
  expect(preview.writeRowNumbers).toEqual([2, 3, 1]);
  expect(preview.previewRows).toMatchObject([
    { previousValues: { score: "100" }, effectiveEnd: "2024-12-31" },
    { effectiveEnd: "2022-12-31" },
    { previousValues: { score: "90" }, effectiveEnd: "2023-12-31" },
    { changedFields: [] },
  ]);
  const save = () =>
    applyRecordImport(app.definition, context, preview.input, {
      mode: "draft",
      schemaRevisionId: preview.schemaRevisionId,
    });
  const receipt = await save();
  expect((await save()).changeSetId).toEqual(receipt.changeSetId);
  const diff = await data.drafts.diff(receipt.changeSetId);
  expect(diff.records).toHaveLength(3);
  // A competing changelog spans dates before and after the new opening.
  const other = await previewMappedImport(app.definition, context, {
    asOf: initial.asOf,
    mapping,
    mode: "draft",
    rows: [
      { ID: id, Date: "2021-01-01", Owner: "Alice", Score: "75" },
      { ID: id, Date: "2023-06-01", Score: "105" },
    ],
  });
  if (!other.ok) throw new Error("unexpected mapping error");
  const competing = await applyRecordImport(app.definition, context, other.preview.input, {
    mode: "draft",
  });
  await data.drafts.approve(receipt.changeSetId);
  const conflict = await data.drafts.approve(competing.changeSetId).catch((e: unknown) => e);
  expect(conflict).toMatchObject({ envelope: { code: "stale_draft" } });
  const replacement = await data.drafts.replace(competing.changeSetId, {
    idempotencyKey: randomUUID(),
    corrections: [],
    resolutions: getDraftCorrectionConflicts(conflict).map((c) => ({
      ...c,
      choice: "keep" as const,
    })),
  });
  await data.drafts.approve(replacement.id);
  for (const [asOf, score] of [
    ["2021-02-01", "75"],
    ["2022-02-01", "90"],
    ["2023-02-01", "100"],
    ["2023-07-01", "105"],
    ["2024-02-01", "90"],
    ["2025-02-01", "120"],
  ] as const) {
    expect(
      await data.item!.list({
        asOf,
        select: ["id", "score"],
        where: [{ field: "id", op: "in", value: [id] }],
      }),
    ).toMatchObject([{ score }]);
  }
});

test("historical import of a new stable key and successive edits uses one ordered timeline", async () => {
  const ctx = human(app);
  const data = createDataClient(app.definition, ctx);
  const Code = randomUUID();
  const mapping = {
    model: "item",
    columns: { Code: "code", Owner: "owner", Score: "score" },
    matchBy: "code",
    effectiveStartColumn: "Date",
    history: true,
  };
  const rows = [
    { Code, Date: "2023-01-01", Score: "20" },
    { Code, Date: "2022-01-01", Owner: "A", Score: "10" },
  ];
  const preview = (items: typeof rows, history = true) =>
    previewMappedImport(app.definition, ctx, {
      asOf: "2026-01-01",
      mode: "draft",
      mapping: { ...mapping, history },
      rows: items,
    });
  await expect(preview(rows, false)).rejects.toThrow(/duplicate/);
  await expect(preview([rows[0]!, rows[0]!])).rejects.toThrow(/duplicate date/);
  const result = await preview(rows);
  if (!result.ok) throw new Error("unexpected mapping error");
  expect(result.preview.writeRowNumbers).toEqual([2, 1]);
  expect(result.preview.previewRows[0]).toMatchObject({
    continuation: true,
    previousValues: { score: "10" },
  });
  const save = () =>
    applyRecordImport(app.definition, ctx, result.preview.input, { mode: "draft" });
  const receipt = await save();
  expect((await save()).changeSetId).toBe(receipt.changeSetId);
  await data.drafts.approve(receipt.changeSetId);
  expect(await preview(rows)).toMatchObject({ ok: true, preview: { count: 0 } });
  await expect(preview([{ ...rows[1]!, Date: "2021-01-01" }, rows[0]!])).rejects.toThrow(
    /different or missing/,
  );
  const edits = await preview([
    { Code, Date: "2024-03-01", Score: "20" },
    { Code, Date: "2024-01-01", Score: "35" },
  ]);
  if (!edits.ok) throw new Error("unexpected mapping error");
  expect(edits.preview.previewRows[0]).toMatchObject({ previousValues: { score: "35" } });
  const id = edits.preview.input.rows[0]!.recordId!;
  const draft = await applyRecordImport(app.definition, ctx, edits.preview.input, {
    mode: "draft",
  });
  await data.drafts.approve(draft.changeSetId);
  for (const [asOf, score] of [
    ["2022-02-01", "10"],
    ["2023-02-01", "20"],
    ["2024-02-01", "35"],
    ["2024-03-01", "20"],
  ] as const) {
    expect(
      await data.item!.list({
        asOf,
        select: ["score"],
        where: [{ field: "id", op: "in", value: [id] }],
      }),
    ).toMatchObject([{ score }]);
  }
  const restore = await previewComparedImport(
    app.definition,
    ctx,
    {
      model: "item",
      asOf: "2024-06-01",
      requestId: randomUUID(),
      history: true,
      rows: [
        { recordId: id, effectiveStart: "2024-04-01", values: { score: null } },
        { recordId: id, effectiveStart: "2024-05-01", values: { score: "20" } },
      ],
    },
    {},
  );
  expect(restore.writeRowNumbers).toEqual([1, 2]);
  expect(restore.previewRows[1]!.previousValues).toEqual({});
  // A comparison must see every date. A frozen guard is for Save or retry.
  await expect(
    previewComparedImport(
      app.definition,
      ctx,
      {
        ...restore.input,
        rows: [
          restore.input.rows[0]!,
          { recordId: id, effectiveStart: "2024-05-01", values: { score: "20" } },
        ],
      },
      {},
    ),
  ).rejects.toThrow(/unversioned source rows/);
  await applyRecordImport(app.definition, ctx, restore.input, {
    schemaRevisionId: restore.schemaRevisionId,
  });
  expect(
    await data.item!.list({
      asOf: "2024-06-01",
      select: ["score"],
      where: [{ field: "id", op: "in", value: [id] }],
    }),
  ).toMatchObject([{ score: "20" }]);
});

test("historical import reviewers need access to both the existing and proposed owner", async () => {
  const target = await install(
    "backfill-review",
    `
    authorization: {
      roles: [{id:"editor",label:"Editor"},{id:"own",label:"Own"},{id:"updater",label:"Updater"},{id:"limited",label:"Limited"}]
      grants: [
        {role:"editor",model:"item",operations:["read","create","update","history"],read_fields:["$id","$version","owner","score"],write_fields:["owner","score"],record:{kind:"all"}},
        {role:"own",model:"item",operations:["read","create","update","history"],read_fields:["$id","$version","owner","score"],write_fields:["owner","score"],record:{kind:"actor_equals_field",field:"owner"}},
        {role:"limited",model:"item",operations:["read","history","update"],read_fields:["$id","$version","owner","score"],write_fields:["owner"],record:{kind:"all"}},
        {role:"limited",model:"item",operations:["update"],write_fields:["score"],record:{kind:"actor_equals_field",field:"owner"}},
        {role:"updater",model:"item",operations:["read","update","history"],read_fields:["$id","$version","owner","score"],write_fields:["owner","score"],record:{kind:"all"}},
      ]
    }`,
  );
  async function reviewer(actorId: string, role: string, active = true) {
    const binding = await target.owner.query(
      "select kernel_bind_actor_membership($1::jsonb) result",
      [
        JSON.stringify({
          principal_name: target.runtimeRole,
          app_id: target.app,
          customer_id: "tenant",
          actor_id: actorId,
          actor_kind: "human",
          role,
          active,
          fence_generation: active ? 1 : 2,
        }),
      ],
    );
    expect(binding.rows[0].result.ok).toBe(true);
    return createPostgresDataContext({
      pool: target.runtime,
      appId: target.app,
      customerId: "tenant",
      actorId,
      actorBinding: { role, fenceGeneration: 1 },
      sourceKind: "user",
      authorize: async () => {},
      verifyRelease: () => {},
    });
  }
  const ctx = human(target);
  const initial = {
    model: "item",
    asOf: "2025-01-01",
    requestId: randomUUID(),
    rows: [{ values: { owner: "Alice", score: "120" } }],
  };
  await applyRecordImport(target.definition, ctx, initial);
  const id = prepareRecordImport(target.definition, initial).writes[0]!.new_record_id!;
  const earlier = await applyRecordImport(
    target.definition,
    ctx,
    {
      model: "item",
      asOf: "2022-01-01",
      requestId: randomUUID(),
      rows: [{ recordId: id, values: { owner: "Bob", score: "90" } }],
    },
    { mode: "draft", preview: true },
  );
  // Both opening rows and later updates require an unambiguous stored date.
  const later = await applyRecordImport(
    target.definition,
    ctx,
    { ...initial, requestId: randomUUID(), rows: [{ recordId: id, values: { score: "130" } }] },
    { mode: "draft", preview: true },
  );
  for (const [preview, date] of [
    [earlier, "today"],
    [later, "2025-1-1"],
  ] as const) {
    const write = prepareRecordImport(target.definition, preview.input).writes[0]!;
    expect(write.expected_version_id).toBeTruthy();
    await expect(
      ctx.transaction((db) =>
        db.call("kernel_validate_change_set_dry_run", {
          schema_revision_id: preview.schemaRevisionId,
          actor_id: db.actorId,
          source_kind: db.sourceKind,
          mode: "draft",
          idempotency_key: randomUUID(),
          writes: [{ ...write, effective_start: date }],
        }),
      ),
    ).rejects.toMatchObject({ envelope: { code: "contract_validation_failed" } });
  }
  // Simulate a pending draft saved before the YYYY-MM-DD requirement.
  const legacy = await applyRecordImport(target.definition, ctx, later.input, { mode: "draft" });
  const legacyClient = createDataClient(target.definition, ctx);
  expect((await legacyClient.drafts.diff(legacy.changeSetId)).records).toHaveLength(1);
  await target.owner.query(
    `update change_set set request_fingerprint =
       jsonb_set(request_fingerprint::jsonb, '{writes,0,effective_start}', '"2025-1-1"')::text
     where id = $1`,
    [legacy.changeSetId],
  );
  await expect(legacyClient.drafts.approve(legacy.changeSetId)).rejects.toMatchObject({
    envelope: { code: "authorization_denied" },
  });
  // The version requirement is per record, across all dates, including on retry.
  const opening = prepareRecordImport(target.definition, earlier.input).writes[0]!;
  const update = prepareRecordImport(target.definition, later.input).writes[0]!;
  const requestId = randomUUID();
  const submit = (mode: "draft" | "mainline") =>
    ctx.transaction((db) =>
      db.call("kernel_apply_change_set", {
        schema_revision_id: earlier.schemaRevisionId,
        actor_id: db.actorId,
        source_kind: db.sourceKind,
        mode,
        idempotency_key: requestId,
        writes: [opening, { ...update, expected_version_id: undefined }],
      }),
    );
  for (const mode of ["mainline", "draft", "draft"] as const)
    await expect(submit(mode)).rejects.toMatchObject({
      envelope: {
        code: "contract_validation_failed",
        details: [{ code: "inconsistent_version_guards" }],
      },
    });
  const prior = await applyRecordImport(
    target.definition,
    ctx,
    {
      ...initial,
      history: true,
      requestId: randomUUID(),
      rows: [
        { ...earlier.input.rows[0]!, effectiveStart: "2022-01-01" },
        { ...later.input.rows[0]!, effectiveStart: "2025-01-01" },
      ],
    },
    { mode: "draft" },
  );
  // The same consistency rule applies to an incomplete older draft.
  await target.owner.query(
    `update change_set set request_fingerprint =
       (request_fingerprint::jsonb #- '{writes,1,expected_version_id}')::text where id = $1`,
    [prior.changeSetId],
  );
  await expect(legacyClient.drafts.approve(prior.changeSetId)).rejects.toMatchObject({
    envelope: { code: "authorization_denied" },
  });
  // A proposed ownership change must not grant permission for the next row.
  for (const [owner, firstDate, secondDate] of [
    ["Casey", "2020-01-01", "2021-01-01"],
    ["Dana", "2026-01-01", "2027-01-01"],
  ] as const) {
    const limited = await reviewer(owner, "limited");
    const base = {
      ...earlier.input.rows[0]!,
      beforeFirst: firstDate < initial.asOf ? true : undefined,
    };
    const history = {
      ...earlier.input,
      requestId: randomUUID(),
      history: true,
      rows: [
        { ...base, effectiveStart: firstDate, values: { owner } },
        { ...base, effectiveStart: secondDate, values: { score: "60" } },
      ],
    };
    const saveHistory = (mode: "draft" | "mainline", requestId: string) =>
      applyRecordImport(target.definition, limited, { ...history, requestId }, { mode });
    await reviewer(owner, "editor");
    const draft = await saveHistory("draft", history.requestId);
    await reviewer(owner, "editor", false);
    for (const attempt of [
      () => createDataClient(target.definition, limited).drafts.approve(draft.changeSetId),
      () => saveHistory("draft", history.requestId),
      () => saveHistory("draft", randomUUID()),
      () => saveHistory("mainline", randomUUID()),
    ])
      await expect(attempt()).rejects.toMatchObject({ envelope: { code: "authorization_denied" } });
  }
  const { changeSetId } = await applyRecordImport(target.definition, ctx, earlier.input, {
    mode: "draft",
  });
  const alice = await reviewer("Alice", "own");
  const own = {
    ...earlier.input,
    requestId: randomUUID(),
    rows: earlier.input.rows.map((row) => ({ ...row, values: { ...row.values, owner: "Alice" } })),
  };
  const saveOwn = () => applyRecordImport(target.definition, alice, own, { mode: "draft" });
  const saved = await saveOwn();
  expect((await saveOwn()).changeSetId).toBe(saved.changeSetId);
  const bob = createDataClient(target.definition, await reviewer("Bob", "own"));
  await expect(bob.drafts.diff(changeSetId)).rejects.toMatchObject({
    envelope: { code: "authorization_denied" },
  });
  await expect(bob.drafts.approve(changeSetId)).rejects.toMatchObject({
    envelope: { code: "authorization_denied" },
  });
  // Even a new, readable predecessor must not expose the original guarded proposal.
  const stale = await applyRecordImport(
    target.definition,
    ctx,
    {
      ...earlier.input,
      requestId: randomUUID(),
      asOf: "2023-01-01",
    },
    { mode: "draft" },
  );
  const updater = createDataClient(target.definition, await reviewer("Chris", "updater"));
  await updater.drafts.approve(changeSetId);
  // Receipt replay checks the original images even when a later publication
  // is no longer readable by the person who saved this pending draft.
  expect((await saveOwn()).changeSetId).toBe(saved.changeSetId);
  await expect(bob.drafts.diff(stale.changeSetId)).rejects.toMatchObject({
    envelope: { code: "authorization_denied" },
  });
  await expect(bob.drafts.diff(changeSetId)).rejects.toMatchObject({
    envelope: { code: "authorization_denied" },
  });
}, 60_000);

test("historical import respects policy and never overwrites a concurrent opening", async () => {
  const target = await install("history-policy", true);
  const ctx = human(target);
  const initial = {
    model: "item",
    asOf: "2025-01-01",
    requestId: randomUUID(),
    rows: [{ values: { owner: "Alice", score: "120" } }],
  };
  await applyRecordImport(target.definition, ctx, initial);
  const id = prepareRecordImport(target.definition, initial).writes[0]!.new_record_id!;
  const prepare = (score: string, owner?: string) =>
    previewMappedImport(target.definition, ctx, {
      asOf: "2025-01-01",
      mapping: {
        model: "item",
        columns: { Owner: "owner", Score: "score" },
        recordIdColumn: "ID",
        effectiveStartColumn: "Date",
      },
      rows: [{ ID: id, Date: "2022-01-01", Score: score, Owner: owner ?? "" }],
    });
  await expect(prepare("80")).rejects.toThrow(/required/);
  const stale = await prepare("80", "A");
  const fresh = await prepare("90", "A");
  if (!stale.ok || !fresh.ok) throw new Error("unexpected mapping error");
  expect(stale.preview.previewRows[0]).toMatchObject({
    beforeFirst: true,
    previousValues: {},
    effectiveEnd: "2024-12-31",
  });
  await applyRecordImport(target.definition, ctx, fresh.preview.input);
  await expect(
    applyRecordImport(target.definition, ctx, stale.preview.input),
  ).rejects.toMatchObject({ envelope: { code: "version_conflict" } });
  expect(await prepare("90", "A")).toMatchObject({ ok: true, preview: { count: 0 } });
}, 60_000);

test("historical import shows the current end and preserves a newly inserted later version", async () => {
  const context = human(app);
  const data = createDataClient(app.definition, context);
  const base = {
    model: "item",
    asOf: "2021-01-01",
    requestId: randomUUID(),
    rows: [{ values: { owner: "A", score: "70" } }],
  };
  await applyRecordImport(app.definition, context, base);
  const id = prepareRecordImport(app.definition, base).writes[0]!.new_record_id!;
  const preview = async (Date: string, Score: string, repeat?: string) => {
    const r = await previewMappedImport(app.definition, context, {
      asOf: base.asOf,
      mode: "draft",
      mapping: {
        model: "item",
        columns: { Score: "score" },
        recordIdColumn: "ID",
        effectiveStartColumn: "Date",
        history: !!repeat,
      },
      rows: [{ ID: id, Date, Score }, ...(repeat ? [{ ID: id, Date: repeat, Score }] : [])],
    });
    if (!r.ok) throw new Error("unexpected mapping error");
    return r.preview;
  };
  const save = async (p: Awaited<ReturnType<typeof preview>>) =>
    (await applyRecordImport(app.definition, context, p.input, { mode: "draft" })).changeSetId;
  await data.drafts.approve(await save(await preview("2025-01-01", "120")));
  const p = await preview("2022-01-01", "90", "2024-01-01");
  // Unchanged source rows reserve no date. A later publication still wins.
  expect(p.writeRowNumbers).toEqual([1]);
  expect(p.previewRows[1]?.changedFields).toEqual([]);
  expect(p.previewRows[0]).toMatchObject({
    effectiveEnd: "2024-12-31",
    previousValues: { score: "70" },
  });
  await data.drafts.approve(await save(await preview("2023-01-01", "100")));
  await data.drafts.approve(await save(p));
  expect(
    await data.item!.list({
      asOf: "2024-01-01",
      select: ["score"],
      where: [{ field: "id", op: "in", value: [id] }],
    }),
  ).toMatchObject([{ score: "100" }]);
  const stale = await save(await preview("2022-01-01", "80"));
  await data.drafts.approve(await save(await preview("2022-01-01", "95")));
  await expect(data.drafts.approve(stale)).rejects.toMatchObject({
    envelope: { code: "stale_draft" },
  });
});

test("historical import reports the later version conflict without requiring future relationships", async () => {
  const target = await install(
    "backfill-revert",
    `
    authorization: {
      roles: [{id:"editor", label:"Editor"}]
      grants: [
        {role:"editor", model:"item", operations:["read","create","update","history","delete"], read_fields:["$id","$version","owner"], write_fields:["owner"], record:{kind:"all"}},
        {role:"editor", model:"entry", operations:["read","create","update","history","delete"], read_fields:["$id","$version","label","item"], write_fields:["label","item"], record:{kind:"all"}},
      ]
    }`,
    `{id:"entry",label:"Entry",kind:"entity",fields:[
      {id:"label",label:"Label",type:"text",required:true},
      {id:"item",label:"Item",type:"relation",target_model:"item"},
    ]}`,
  );
  const ctx = human(target);
  async function seed(model: string, values: Record<string, string>) {
    const input = { model, asOf: "2025-01-01", requestId: randomUUID(), rows: [{ values }] };
    await applyRecordImport(target.definition, ctx, input);
    return prepareRecordImport(target.definition, input).writes[0]!.new_record_id!;
  }
  const item = await seed("item", { owner: "Alice" });
  const recordId = await seed("entry", { label: "Later", item });
  const preview = await applyRecordImport(
    target.definition,
    ctx,
    {
      model: "entry",
      asOf: "2022-01-01",
      requestId: randomUUID(),
      rows: [{ recordId, values: { label: "Earlier" } }],
    },
    { preview: true },
  );
  const saved = await applyRecordImport(target.definition, ctx, preview.input);
  const data = createDataClient(target.definition, ctx);
  // Revert still refuses to cross a later version. It should not treat the
  // opening version's future relationship as a value to restore in 2022.
  await expect(
    data.drafts.revert(saved.changeSetId, {
      idempotencyKey: randomUUID(),
      notes: "Undo backfill",
    }),
  ).rejects.toMatchObject({ envelope: { code: "revert_conflict" } });
  expect(await data.entry!.list({ asOf: "2023-01-01", select: ["label"] })).toMatchObject([
    { label: "Earlier" },
  ]);
  expect(await data.entry!.list({ asOf: "2025-01-01", select: ["label"] })).toMatchObject([
    { label: "Later" },
  ]);
}, 60_000);
