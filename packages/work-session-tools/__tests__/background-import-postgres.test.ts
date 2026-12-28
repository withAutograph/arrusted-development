// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createDataClient } from "@autograph/generated-app-runtime/data";
import { createPostgresDataContext } from "@autograph/generated-app-runtime/postgres";
import { applyRecordImport, previewMappedImport } from "../import/server";
import { importRecords } from "../import/integrations";
import { install, startPostgres, stopPostgres } from "./postgres-fixture";

beforeAll(startPostgres, 30_000);
afterAll(stopPostgres, 30_000);

async function backgroundJob(name = "background-import") {
  const app = await install(
    name,
    `
  authorization: {
    roles: [{id:"editor",label:"Editor"}]
    grants: [{role:"editor",model:"item",operations:["read","create","update"],read_fields:["$id","$version","owner","code"],write_fields:["owner","code"],record:{kind:"all"}}]
  }
  change_types: [{id:"stock", label:"Stock", model:"item", touches:["owner","code"]}]
  agent_writes: {default:"draft", allow_mainline:[{change_type:"stock",operations:["create","update"]}]}
  `,
  );
  const actorId = "inventory-job";
  const binding = await app.owner.query("select kernel_bind_actor_membership($1::jsonb) result", [
    JSON.stringify({
      principal_name: app.runtimeRole,
      app_id: app.app,
      customer_id: "tenant",
      actor_id: actorId,
      actor_kind: "agent",
      role: "editor",
      fence_generation: 1,
    }),
  ]);
  expect(binding.rows[0].result.ok).toBe(true);
  const runId = randomUUID();
  const connect = () =>
    createPostgresDataContext({
      pool: app.runtime,
      appId: app.app,
      customerId: "tenant",
      actorId,
      actorBinding: { role: "editor", fenceGeneration: 1 },
      sourceKind: "agent",
      sourceRef: runId,
      authorize: async () => {},
      verifyRelease: () => {},
    });
  await createDataClient(app.definition, connect()).agentRuns.record({ runId });
  return { app, connect, runId, actorId };
}

test("one-shot background imports retain the registered run and enforce direct-write policy", async () => {
  const { app, connect, runId, actorId } = await backgroundJob();
  const context = connect();
  for (const mode of ["draft", "mainline"] as const) {
    const request = {
      table: "item",
      source: "inventory-feed",
      mapping: { model: "item", columns: { Owner: "owner" } },
      records: [{ Owner: "Ada" }],
      mode,
      asOf: "2026-12-01",
      requestId: randomUUID(),
    };
    if (mode === "mainline") {
      await expect(importRecords(app.definition, context, request)).rejects.toMatchObject({
        envelope: { code: "authorization_denied" },
      });
    }
    const receipt = await importRecords(app.definition, context, {
      ...request,
      ...(mode === "mainline" ? { changeTypeId: "stock" } : {}),
    });
    expect(receipt.status).toBe("imported");
    const { rows } = await app.owner.query(
      "select actor_id, source_kind, source_ref, status, change_type_id from change_set where idempotency_key = $1",
      [request.requestId],
    );
    expect(receipt).toMatchObject({ mode: rows[0].status });
    expect(rows).toEqual([
      {
        actor_id: actorId,
        source_kind: "agent",
        source_ref: runId,
        status: mode,
        change_type_id: mode === "draft" ? null : "stock",
      },
    ]);
  }
}, 240_000);

test("an undated background import stores the workspace day", async () => {
  const { app, connect } = await backgroundJob("background-calendar");
  const definition = { ...app.definition, defaultTimeZone: "America/New_York" };
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-01-01T02:00:00Z"));
    const receipt = await importRecords(definition, connect(), {
      table: "item",
      source: "inventory",
      mapping: { model: "item", columns: { Owner: "owner" } },
      records: [{ Owner: "Ada" }],
      changeTypeId: "stock",
    });
    expect(receipt.status).toBe("imported");
    const { rows } = await app.owner.query("select effective_start::text as day from item_version");
    expect(rows).toEqual([{ day: "2025-12-31" }]);
  } finally {
    vi.useRealTimers();
  }
}, 240_000);

test("a restarted job retries the stored update without previewing it again", async () => {
  const { app, connect, runId } = await backgroundJob("background-replay");
  const { definition } = app;
  const context = connect();
  const asOf = "2026-12-01";
  const mapping = { model: "item", columns: { Code: "code", Owner: "owner" }, matchBy: "code" };
  await importRecords(definition, context, {
    table: "item",
    source: "inventory",
    asOf,
    mapping,
    mode: "mainline",
    changeTypeId: "stock",
    records: [{ Code: "E17", Owner: "Original" }],
  });
  for (const mode of ["mainline", "draft"] as const) {
    const options = { mode, ...(mode === "mainline" ? { changeTypeId: "stock" } : {}) };
    const prepare = (rows: Record<string, unknown>[]) => {
      if (
        rows.some((row) => Object.keys(row).some((key) => !Object.hasOwn(mapping.columns, key)))
      ) {
        throw new Error("Mapping review required");
      }
      return previewMappedImport(definition, context, {
        ...options,
        asOf,
        mapping,
        rows,
        requestId: randomUUID(),
      });
    };
    const row = { Code: "E17", Owner: "Updated " + mode };
    expect(() => prepare([{ ...row, Extra: "new" }])).toThrow("Mapping review required");
    const result = await prepare([row]);
    if (!result.ok) throw new Error("Mapping review required");
    const { input, schemaRevisionId } = result.preview;
    expect(input.rows[0]?.ifVersion).toBeDefined();
    // The host stores this JSON before the first send. Only that data survives a restart.
    const stored = JSON.stringify({ input, options: { ...options, schemaRevisionId }, runId });
    const send = async () => {
      const saved = JSON.parse(stored);
      expect(saved.runId).toBe(runId);
      return applyRecordImport(definition, connect(), saved.input, saved.options);
    };
    const committed = await send();
    expect(await send()).toEqual(committed);
    const changed = JSON.parse(stored);
    changed.input.rows[0].values.owner = "Other";
    await expect(
      applyRecordImport(definition, connect(), changed.input, changed.options),
    ).rejects.toMatchObject({ envelope: { code: "idempotency_conflict" } });
    const { rows } = await app.owner.query(
      "select status,source_ref from change_set where idempotency_key=$1",
      [input.requestId],
    );
    expect(rows).toEqual([{ status: mode, source_ref: runId }]);
  }
}, 240_000);
