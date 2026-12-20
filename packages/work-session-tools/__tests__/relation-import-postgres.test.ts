// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { DataContext } from "@autograph/generated-app-runtime/data";
import { createPostgresDataContext } from "@autograph/generated-app-runtime/postgres";
import { previewMappedImport } from "../import/server";
import { applyRecordImport, prepareRecordImport, type RecordImportRow } from "../records";
import { human, install, startPostgres, stopPostgres } from "./postgres-fixture";

beforeAll(startPostgres, 30_000);
afterAll(stopPostgres, 30_000);

test("mapped relation preview batches visible unique codes and preserves exact and frozen matching", async () => {
  const app = await install(
    "relation-import",
    `
 authorization: {
  roles:[{id:"editor",label:"Editor"},{id:"seeder",label:"Seeder"}]
  grants:[
    {role:"editor",model:"vendor",operations:["read"],read_fields:["$id","code","alternate","name"],record:{kind:"actor_equals_field",field:"owner"}},
    {role:"seeder",model:"vendor",operations:["read"],read_fields:["$id","$version","owner","code","alternate","name","restricted"],record:{kind:"all"}},
    {role:"seeder",model:"vendor",operations:["create","update"],write_fields:["owner","code","alternate","name","restricted"],record:{kind:"all"}},
    {role:"editor",model:"order",operations:["read"],read_fields:["$id","primary_vendor","secondary_vendor"],record:{kind:"all"}},
    {role:"editor",model:"order",operations:["create"],write_fields:["primary_vendor","secondary_vendor"],record:{kind:"all"}},
  ]
 }`,
    `{
  id:"vendor",label:"Vendor",kind:"entity",fields:[
    {id:"owner",label:"Owner",type:"text",required:true},
    {id:"code",label:"Code",type:"text",is_unique:true,required:true},
    {id:"alternate",label:"Alternate",type:"text",is_unique:true},
    {id:"name",label:"Name",type:"text"},
    {id:"restricted",label:"Restricted",type:"text",is_unique:true},
  ]
 }, {
  id:"order",label:"Order",kind:"entity",fields:[
    {id:"primary_vendor",label:"Primary vendor",type:"relation",target_model:"vendor",required:true},
    {id:"secondary_vendor",label:"Secondary vendor",type:"relation",target_model:"vendor"},
  ]
 }`,
  );
  const context = human(app);
  const binding = await app.owner.query("select kernel_bind_actor_membership($1::jsonb) result", [
    JSON.stringify({
      principal_name: app.runtimeRole,
      app_id: app.app,
      customer_id: "tenant",
      actor_id: "seed-data",
      actor_kind: "human",
      role: "seeder",
      fence_generation: 1,
    }),
  ]);
  expect(binding.rows[0]?.result.ok).toBe(true);
  const seeder = createPostgresDataContext({
    pool: app.runtime,
    appId: app.app,
    customerId: "tenant",
    actorId: "seed-data",
    actorBinding: { role: "seeder", fenceGeneration: 1 },
    sourceKind: "user",
    authorize: async () => {},
    verifyRelease: () => {},
  });
  type Filter = { field: string; op: string; value: string | string[] };
  const queries: Filter[] = [];
  const capabilities: string[] = [];
  const observed: DataContext = {
    ...context,
    authorize: (capability) => {
      capabilities.push(capability);
      return context.authorize(capability);
    },
    transaction: (run) =>
      context.transaction((db) =>
        run({
          ...db,
          call: (operation, request) => {
            if (operation === "kernel_data_query") queries.push(...(request.where as Filter[]));
            return db.call(operation, request);
          },
        }),
      ),
  };
  const asOf = "2026-11-19";
  const later = "2026-11-20";
  const codes = Array.from({ length: 100 }, (_, index) => `vendor-${index}`);
  const seed = {
    model: "vendor",
    asOf,
    requestId: randomUUID(),
    rows: codes.map((code, index) => ({
      values: {
        code,
        owner: "person",
        alternate: codes[(index + 1) % codes.length],
        name: index < 2 ? "Same Name" : code,
        ...(index === 0 ? { restricted: "private" } : {}),
      },
    })),
  };
  await applyRecordImport(app.definition, seeder, seed);
  const expectedIds = prepareRecordImport(app.definition, seed).writes.map(
    (write) => write.new_record_id!,
  );
  const saveVendors = (rows: RecordImportRow[], date = asOf) =>
    applyRecordImport(app.definition, seeder, {
      ...seed,
      asOf: date,
      requestId: randomUUID(),
      rows,
    });
  await saveVendors([{ values: { owner: "somebody-else", code: "hidden" } }]);

  const input = {
    mapping: {
      model: "order",
      columns: { Primary: "primary_vendor" },
      relationLookup: { primary_vendor: "code" },
    },
    rows: codes.map((code) => ({ Primary: code })),
    asOf,
    requestId: randomUUID(),
  };
  const preview = (request: Parameters<typeof previewMappedImport>[2] = input) =>
    previewMappedImport(app.definition, observed, request);
  const batch = await preview();
  expect(batch.ok).toBe(true);
  if (!batch.ok) return;
  expect(batch.preview.input.rows.map((row) => row.values.primary_vendor)).toEqual(expectedIds);
  const twoReads = [
    { field: "code", op: "in", value: codes.slice(0, 50) },
    { field: "code", op: "in", value: codes.slice(50) },
  ];
  expect(queries.splice(0)).toEqual(twoReads);
  expect(capabilities.filter((capability) => capability === "vendor.list")).toHaveLength(1);

  const repeatedBatch = await preview();
  expect(repeatedBatch.transform).toEqual(batch.transform);
  expect(repeatedBatch.ok && repeatedBatch.preview.input).toEqual(batch.preview.input);
  expect(queries.splice(0)).toEqual(twoReads);

  const sameCodeDifferentFields = await preview({
    ...input,
    requestId: randomUUID(),
    mapping: {
      ...input.mapping,
      columns: { Primary: "primary_vendor", Secondary: "secondary_vendor" },
      relationLookup: { primary_vendor: "code", secondary_vendor: "alternate" },
    },
    rows: [
      { Primary: " vendor-0 ", Secondary: "vendor-0" },
      { Primary: "vendor-0", Secondary: expectedIds[1] },
    ],
  });
  expect(sameCodeDifferentFields.transform.rows).toEqual([
    { values: { primary_vendor: expectedIds[0], secondary_vendor: expectedIds[99] } },
    { values: { primary_vendor: expectedIds[0], secondary_vendor: expectedIds[1] } },
  ]);
  expect(queries.splice(0)).toEqual([
    { field: "code", op: "in", value: ["vendor-0"] },
    { field: "alternate", op: "in", value: ["vendor-0"] },
  ]);

  const missing = await preview({ ...input, rows: [{ Primary: "absent" }, { Primary: "hidden" }] });
  expect(missing.ok).toBe(false);
  expect(missing.transform.issues.map(({ code, row }) => [code, row])).toEqual([
    ["unresolved_relation", 1],
    ["unresolved_relation", 2],
  ]);
  expect(queries.splice(0)).toEqual([{ field: "code", op: "in", value: ["absent", "hidden"] }]);

  const commonName = await preview({
    ...input,
    mapping: { ...input.mapping, relationLookup: { primary_vendor: "name" } },
    rows: [{ Primary: "Same Name" }],
  });
  expect(commonName.ok).toBe(false);
  expect(commonName.transform.issues).toMatchObject([{ code: "ambiguous_relation", row: 1 }]);
  expect(queries.splice(0)).toEqual([{ field: "name", op: "eq", value: "Same Name" }]);

  await expect(
    preview({
      ...input,
      mapping: { ...input.mapping, relationLookup: { primary_vendor: "restricted" } },
      rows: [{ Primary: "private" }],
    }),
  ).rejects.toMatchObject({ envelope: { code: "authorization_denied" } });
  expect(queries.splice(0)).toEqual([{ field: "restricted", op: "in", value: ["private"] }]);

  // A key reused after a rename can still be ambiguous at an earlier date.
  // A full one-key batch must use the existing exact query to report ambiguity.
  const rename = await applyRecordImport(
    app.definition,
    seeder,
    {
      ...seed,
      requestId: randomUUID(),
      asOf: later,
      rows: [{ recordId: expectedIds[0], values: { code: "renamed" } }],
    },
    { preview: true },
  );
  await applyRecordImport(app.definition, seeder, rename.input);
  const laterRequest = { ...input, asOf: later, rows: [{ Primary: "vendor-0" }] };
  const laterMissing = await preview(laterRequest);
  expect(laterMissing.transform.issues).toMatchObject([{ code: "unresolved_relation", row: 1 }]);
  expect(queries.splice(0)).toEqual([{ field: "code", op: "in", value: ["vendor-0"] }]);
  await saveVendors([{ values: { owner: "person", code: "vendor-0" } }]);
  const historical = await preview({ ...laterRequest, asOf });
  expect(historical.transform.issues).toMatchObject([{ code: "ambiguous_relation", row: 1 }]);
  expect(queries.splice(0)).toEqual([
    { field: "code", op: "in", value: ["vendor-0"] },
    { field: "code", op: "eq", value: "vendor-0" },
  ]);

  const options = { schemaRevisionId: batch.preview.schemaRevisionId };
  const saved = await applyRecordImport(app.definition, observed, batch.preview.input, options);
  expect(saved.count).toBe(100);
  expect(await applyRecordImport(app.definition, observed, batch.preview.input, options)).toEqual(
    saved,
  );
  expect(queries).toEqual([]);
}, 90_000);
