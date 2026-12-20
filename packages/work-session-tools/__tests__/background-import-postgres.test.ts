// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createDataClient } from "@autograph/generated-app-runtime/data";
import { createPostgresDataContext } from "@autograph/generated-app-runtime/postgres";
import { importRecords } from "../import/integrations";
import { install, startPostgres, stopPostgres } from "./postgres-fixture";

beforeAll(startPostgres, 30_000);
afterAll(stopPostgres, 30_000);

test("background imports keep their registered run on preview, save and retry", async () => {
  const app = await install(
    "background-import",
    `
  authorization: {
    roles: [{id:"editor",label:"Editor"}]
    grants: [{role:"editor",model:"item",operations:["read","create"],read_fields:["$id","owner"],write_fields:["owner"],record:{kind:"all"}}]
  }
  change_types: [{id:"stock", label:"Stock", model:"item", touches:["owner"]}]
  agent_writes: {default:"draft", allow_mainline:[{change_type:"stock",operations:["create"]}]}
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
  const context = createPostgresDataContext({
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
  await createDataClient(app.definition, context).agentRuns.record({ runId });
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
    const submit = () =>
      importRecords(app.definition, context, {
        ...request,
        ...(mode === "mainline" ? { changeTypeId: "stock" } : {}),
      });
    const receipt = await submit();
    expect(receipt.status).toBe("imported");
    expect(await submit()).toEqual(receipt);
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
