import { capabilityRoleFixture } from "./capability-role-fixture";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import { KernelFailure } from "../../kernel-client/postgres";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const testDirectory = path.dirname(fileURLToPath(import.meta.url));
import { Pool, type PoolClient } from "pg";
import {
  buildGeneratedRelease,
  formatGeneratedOperations,
} from "../../../.config/mise/scripts/repository/compile-test-fixture";
import {
  createGeneratedAppRuntime,
  createPostgresDataContext,
  generatedAppLocalDatabaseUrl,
  setupGeneratedAppLocal,
  verifyCheckedRelease,
} from "../server";
import { createOperations, definition } from "./asset-operations.generated";
import {
  createDataClient,
  getDraftCorrectionConflicts,
  type DataContext,
  type DataSession,
} from "../data";

const root = path.resolve(testDirectory, "../../..");
const directory = mkdtempSync(path.join(tmpdir(), "data-plane-proof-"));
const database = `data_plane_${randomUUID().replaceAll("-", "")}`;
const url = new URL(generatedAppLocalDatabaseUrl({ root, appId: "data-plane-proof" }));
url.pathname = "/postgres";
const admin = new Pool({ connectionString: url.toString() });
let runtime: ReturnType<typeof createGeneratedAppRuntime>;
let operations: ReturnType<typeof createOperations>;
let releaseDirectory: string;
let capabilityRoles: string[] = [];
let roleFixture: Awaited<ReturnType<typeof capabilityRoleFixture>> | undefined;
let databaseCreated = false;
const asOf = "2026-09-15";
const options = (key: string) => ({ effectiveStart: asOf, idempotencyKey: key });

function withKernelResponses(responses: Readonly<Record<string, unknown>>) {
  const context = runtime.dataContext({
    actorId: "test-reviewer",
    sourceKind: "human",
    authorize: async () => {},
  });
  return createOperations({
    ...context,
    transaction: (run) =>
      context.transaction(async (session) => {
        const call = vi.spyOn(session, "call").mockImplementation(async (operation, input) => {
          if (!Object.hasOwn(responses, operation))
            throw new Error(`unexpected operation ${operation}`);
          const response = responses[operation];
          if (
            operation === "kernel_data_query" &&
            input.kind === "aggregate" &&
            response &&
            typeof response === "object"
          )
            return {
              as_of: input.as_of,
              units: (input.metrics as unknown[]).map(() => null),
              ...response,
            };
          return response;
        });
        try {
          return await run(session);
        } finally {
          call.mockRestore();
        }
      }),
  });
}

beforeAll(async () => {
  try {
    await admin.query("select 1");
  } catch {
    throw new Error(
      "Data-plane tests require local PostgreSQL. Run `mise run test:data-plane` for an owned fixture or configure DATA_PLANE_PROOF_DATABASE_URL for a disposable test database.",
    );
  }
  const release = buildGeneratedRelease("asset-register", directory, [
    "packages/schema-compiler/cue/app-manifest.cue",
    "packages/generated-app-runtime/__tests__/asset-register.cue",
  ]);
  releaseDirectory = release.directory;
  expect(
    formatGeneratedOperations(path.join(release.directory, "data-operations.ts")).toString("utf8"),
  ).toBe(readFileSync(path.join(testDirectory, "asset-operations.generated.ts"), "utf8"));
  roleFixture = await capabilityRoleFixture(admin);
  await admin.query(`create database "${database}"`);
  databaseCreated = true;
  url.pathname = `/${database}`;
  await setupGeneratedAppLocal({
    appId: "asset-register",
    customerId: "local-demo",
    databaseUrl: url.toString(),
    releaseDirectory,
  });
  const installed = new Pool({ connectionString: url.toString() });
  capabilityRoles = (
    await installed.query(
      "select kernel_installer_capability_role(capability) as name from unnest(array['query','runtime','schema_admin','execution_owner']) capability",
    )
  ).rows.map((row) => String(row.name));
  const principal = (await installed.query("select session_user::text as name")).rows[0].name;
  await roleFixture.grantRuntime(installed, capabilityRoles[1]!, String(principal));
  for (const [operation, payload] of [
    ["kernel_bind_principal_scope", { capability: "runtime" }],
    ...["test-reviewer", "test"].map(
      (actor_id) =>
        [
          "kernel_bind_actor_membership",
          { actor_id, actor_kind: "human", role: "fixture" },
        ] as const,
    ),
  ] as const) {
    const result = await installed.query(`select ${operation}($1::jsonb) result`, [
      JSON.stringify({
        principal_name: principal,
        app_id: "asset-register",
        customer_id: "local-demo",
        ...payload,
      }),
    ]);
    expect(result.rows[0].result.ok).toBe(true);
  }
  await installed.end();
  runtime = createGeneratedAppRuntime({
    appId: "asset-register",
    customerId: "local-demo",
    databaseUrl: url.toString(),
    releaseDirectory,
  });
  operations = createOperations(
    runtime.dataContext({
      actorId: "test-reviewer",
      sourceKind: "human",
      authorize: async () => {},
    }),
  );
}, 120000);
afterAll(async () => {
  await runtime?.close();
  if (databaseCreated) await admin.query(`drop database if exists "${database}"`);
  await roleFixture?.cleanup(capabilityRoles);
  await admin.end();
  rmSync(directory, { recursive: true, force: true });
});

test("round trips all scalar field types without losing decimal precision", async () => {
  const values = {
    title: "Precision asset",
    cost: "9007199254740993.125",
    active: false,
    placedOn: asOf,
    changedAt: "2026-09-15T10:00:00Z",
    tags: ["hardware"],
    aliases: ["laptop"],
    attributes: { nested: [1, true] },
    status: "available" as const,
    country: "US",
    currency: "USD",
    rate: { amount: "123.45", currency: "USD", period: "monthly" as const },
    customSerial: "S-001",
  };
  const receipt = await operations.asset
    .create(values, { ...options("all-fields") })
    .catch((error) => {
      throw new Error(`create all fields: ${error}`);
    });
  const replay = await operations.asset
    .create(values, { ...options("all-fields") })
    .catch((error) => {
      throw new Error(`replay all fields: ${error}`);
    });
  expect(replay.id).toBe(receipt.id);
  const [asset] = await operations.asset
    .list({ asOf, where: [{ field: "title", op: "eq", value: values.title }] })
    .catch((error) => {
      throw new Error(`read all fields: ${error}`);
    });
  expect(asset).toMatchObject({ ...values, id: "3cf353cd-5e34-571b-a2ab-b5ead1433b59" });
  expect(
    await operations.asset.count({
      asOf,
      where: [{ field: "customSerial", op: "eq", value: "S-001" }],
    }),
  ).toBe("1");
  await expect(
    operations.asset.create({ ...values, title: "Changed" }, { ...options("all-fields") }),
  ).rejects.toThrow();
  await operations.asset
    .update(
      asset!.id,
      { title: "Renamed asset" },
      { ...options("clear-fields"), clear: ["cost", "customSerial"] },
    )
    .catch((error) => {
      throw new Error(`clear fields: ${error}`);
    });
  const updated = await operations.asset.get({
    key: { type: "record_id", value: asset!.id },
    asOf,
  });
  expect(updated?.cost).toBeNull();
  expect(updated?.customSerial).toBeNull();
  expect(updated?.active).toBe(false);
  expect(
    (
      await operations.asset.history({ id: asset!.id }).catch((error) => {
        throw new Error(`history: ${error}`);
      })
    ).length,
  ).toBeGreaterThan(1);
});

test("round trips an explicit canonical UUIDv7 record identifier", async () => {
  const id = "018f4e70-0000-7000-8000-000000000000";
  await operations.apply({
    ...options("explicit-v7-record-id"),
    writes: [operations.asset.writes.create({ title: "Explicit UUIDv7 asset" }, { id })],
  });
  await expect(
    operations.asset.get({ key: { type: "record_id", value: id }, asOf }),
  ).resolves.toMatchObject({ id, title: "Explicit UUIDv7 asset" });
});

test("direct create replays the same explicit UUID and refuses conflicting requests", async () => {
  const id = "018f4e70-0000-7000-8000-000000000001";
  const values = { title: "Direct create with explicit UUIDv7" };
  const createOptions = { ...options("direct-explicit-id"), id };
  const receipt = await operations.asset.create(values, createOptions);

  await expect(operations.asset.create(values, createOptions)).resolves.toEqual(receipt);
  await expect(
    operations.asset.create(values, { ...createOptions, id: randomUUID() }),
  ).rejects.toMatchObject({ envelope: { code: "idempotency_conflict" } });
  await expect(
    operations.asset.create({ title: "Changed explicit create" }, createOptions),
  ).rejects.toMatchObject({ envelope: { code: "idempotency_conflict" } });
  await expect(
    operations.asset.create(values, { ...options("new-request-existing-id"), id }),
  ).rejects.toMatchObject({ envelope: { code: "record_key_conflict" } });
  await expect(
    operations.asset.list({
      asOf,
      where: [{ field: "title", op: "eq", value: values.title }],
      select: ["id", "title"],
    }),
  ).resolves.toEqual([{ id, ...values }]);
});

test.each([null, 123, "", "not-a-uuid"])(
  "direct create refuses invalid explicit ID %j",
  async (id) => {
    await expect(
      operations.asset.create(
        { title: "Invalid explicit ID" },
        {
          ...options("invalid-explicit-id"),
          id: id as string,
        },
      ),
    ).rejects.toThrow("contract_validation_failed: expected record UUID");
  },
);

test("guards update and delete against the visible record version", async () => {
  const title = `Version guard ${randomUUID()}`;
  await operations.asset.create({ title }, options("version-guard-create"));
  const record = (
    await operations.asset.list({
      asOf,
      where: [{ field: "title", op: "eq", value: title }],
      limit: 1,
    })
  )[0];
  if (!record) throw new Error("Expected version guard record");
  const version = record.$version;
  expect(version).toMatch(/^[0-9a-f-]{36}$/i);
  const guardedOptions = { ifVersion: version };
  const guardedUpdate = operations.asset.writes.update(
    record,
    { title: `${title} updated` },
    guardedOptions,
  );
  guardedOptions.ifVersion = randomUUID();
  await operations.apply({ ...options("version-guard-update"), writes: [guardedUpdate] });
  const staleError = await operations.asset
    .update(
      record,
      { title: `${title} stale` },
      { ...options("version-guard-stale"), ifVersion: version },
    )
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  if (!(staleError instanceof KernelFailure))
    throw new Error("Expected a canonical version conflict");
  expect(staleError.envelope).toMatchObject({ code: "version_conflict", details: [] });
  await expect(
    operations.asset.delete(record, {
      ...options("version-guard-stale-delete"),
      ifVersion: version,
    }),
  ).rejects.toMatchObject({ envelope: { code: "version_conflict", details: [] } });
  const current = (
    await operations.asset.list({
      asOf,
      where: [{ field: "title", op: "eq", value: `${title} updated` }],
      limit: 1,
    })
  )[0];
  if (!current) throw new Error("Expected updated version guard record");
  await operations.asset.delete(current, {
    ...options("version-guard-delete"),
    ifVersion: current.$version,
  });
  expect(
    await operations.asset.get({ key: { type: "record_id", value: current.id }, asOf }),
  ).toBeNull();
});

test("requires a valid version on capable full and token-selected wire results", async () => {
  for (const version of [undefined, null, "not-a-uuid"]) {
    const context = runtime.dataContext({
      actorId: "test-reviewer",
      sourceKind: "human",
      authorize: async () => {},
    });
    const malformed = createOperations({
      ...context,
      transaction: (run) =>
        context.transaction(async (session) => {
          const call = vi
            .spyOn(session, "call")
            .mockResolvedValueOnce([
              { record_id: randomUUID(), version_id: version, values: {}, custom_fields: [] },
            ]);
          try {
            return await run(session);
          } finally {
            call.mockRestore();
          }
        }),
    });
    await expect(malformed.asset.list({ asOf })).rejects.toThrow(
      "kernel_data_query response.version_id",
    );
    await expect(malformed.asset.list({ asOf, select: ["$version"] })).rejects.toThrow(
      "kernel_data_query response.version_id",
    );
  }
});

test("rejects malformed operation responses without converting them into form errors", async () => {
  const malformedList = withKernelResponses({ kernel_data_query: { rows: [] } });
  const listError = await malformedList.asset.list({ asOf }).catch((error: unknown) => error);
  expect(String(listError)).toContain("kernel_data_query response expected record array");
  expect(malformedList.asset.toFormError(listError, { fields: ["title"] })).toBeUndefined();

  const sentinel = "__private_response_key__";
  const leakedKey = withKernelResponses({ kernel_data_query: [{ [sentinel]: "secret" }] });
  const leakedError = await leakedKey.asset.list({ asOf }).catch((error: unknown) => error);
  expect(String(leakedError)).not.toContain(sentinel);
  expect(JSON.stringify(leakedError)).not.toContain(sentinel);

  const valueSentinel = "__private_response_value__";
  const leakedValue = withKernelResponses({
    kernel_data_query: [{ values: { title: { type: "number", value: valueSentinel } } }],
  });
  const leakedValueError = await leakedValue.asset
    .list({ asOf, select: ["title"] })
    .catch((error: unknown) => error);
  expect(String(leakedValueError)).not.toContain(valueSentinel);
  expect(JSON.stringify(leakedValueError)).not.toContain(valueSentinel);

  const missingRequired = withKernelResponses({
    kernel_data_query: [{ record_id: randomUUID(), values: {} }],
  });
  await expect(missingRequired.asset.list({ asOf, select: ["title"] })).rejects.toThrow(
    "required declared field value",
  );

  const missingSelectedId = withKernelResponses({ kernel_data_query: [{}] });
  await expect(missingSelectedId.asset.list({ asOf, select: ["id"] })).rejects.toThrow(
    "response.record_id",
  );

  const malformedCustom = withKernelResponses({
    kernel_data_query: [
      { custom_fields: [{ field_id: "serial", type: "relation_list", value: [] }] },
    ],
  });
  await expect(malformedCustom.asset.list({ asOf, select: ["customSerial"] })).rejects.toThrow(
    "custom field value type",
  );

  const malformedCount = withKernelResponses({
    kernel_data_query: { groups: [], total: { metrics: ["-1"] } },
  });
  await expect(malformedCount.asset.count({ asOf })).rejects.toThrow("non-negative integer string");

  const malformedGroups = withKernelResponses({
    kernel_data_query: {
      groups: Array.from({ length: 101 }, () => ({ key: ["available"], metrics: ["1"] })),
      total: { metrics: ["101"] },
    },
  });
  await expect(malformedGroups.asset.countBy({ asOf, groupBy: "status" })).rejects.toThrow(
    "at most 100 groups",
  );

  const malformedHistory = withKernelResponses({
    kernel_field_history: [
      {
        version_id: randomUUID(),
        change_set_id: 1,
        stage: "mainline",
        effective_start: asOf,
        field_id: "cost",
        withheld: false,
        tombstones_record: false,
        untombstones_record: false,
        source_kind: "ui",
        value: { type: "number", value: "not-a-decimal" },
      },
    ],
  });
  await expect(malformedHistory.asset.history({ id: randomUUID() })).rejects.toThrow(
    "decimal string",
  );

  const legacyHistory = withKernelResponses({
    kernel_field_history: [
      {
        version_id: randomUUID(),
        change_set_id: 1,
        stage: "mainline",
        effective_start: asOf,
        field_id: "status",
        withheld: false,
        tombstones_record: false,
        untombstones_record: false,
        source_kind: "ui",
        value: { type: "enum", value: "retired-option" },
        enum_value: {
          option_id: "retired-option",
          event_schema_revision_id: 1,
          event_label: "Retired option",
          current_label: null,
        },
      },
    ],
  });
  await expect(legacyHistory.asset.history({ id: randomUUID() })).resolves.toMatchObject([
    {
      value: { type: "enum", value: "retired-option" },
      enum_value: { event_schema_revision_id: "1" },
    },
  ]);

  const mismatchedHistory = withKernelResponses({
    kernel_field_history: [
      {
        version_id: randomUUID(),
        change_set_id: 1,
        stage: "mainline",
        effective_start: asOf,
        field_id: "status",
        withheld: false,
        tombstones_record: false,
        untombstones_record: false,
        source_kind: "ui",
        value: { type: "enum", value: "available" },
        enum_value: {
          option_id: "assigned",
          event_schema_revision_id: "1",
          event_label: "Assigned",
        },
      },
    ],
  });
  await expect(mismatchedHistory.asset.history({ id: randomUUID() })).rejects.toThrow(
    "matching historical enum value",
  );
});

test("decodes active revisions and apply receipts before exposing a mutation result", async () => {
  const invalidActive = withKernelResponses({
    kernel_read_active_schema_revision: {
      schema_revision_id: "0",
      schema: { version: definition.schemaVersion },
    },
  });
  await expect(
    invalidActive.asset.create({ title: "Active response" }, options("invalid-active")),
  ).rejects.toThrow("positive signed 64-bit schema revision ID");

  const invalidReceipt = withKernelResponses({
    kernel_read_active_schema_revision: {
      schema_revision_id: "1",
      schema: { version: definition.schemaVersion },
    },
    kernel_apply_change_set: { id: Number.MAX_SAFE_INTEGER + 1, schema_revision_id: "1" },
  });
  await expect(
    invalidReceipt.asset.create({ title: "Receipt response" }, options("invalid-receipt")),
  ).rejects.toThrow("safe integer");
});

test("parses allowlisted form controls without changing omitted updates", () => {
  const form = new FormData();
  form.set("title", "Form asset");
  form.set("active", "false");
  form.set("tags", "[]");
  form.set(
    "owner",
    JSON.stringify({ type: "record_id", value: "00000000-0000-4000-8000-000000000008" }),
  );
  form.set("rate", JSON.stringify({ amount: "1.25", currency: "USD", period: "monthly" }));
  form.set("customSerial", "FORM-1");
  const parsed = operations.asset.parseForm(form, {
    fields: ["title", "active", "tags", "owner", "rate", "customSerial"] as const,
    mode: "create",
  });
  expect(parsed).toEqual({
    values: {
      title: "Form asset",
      active: false,
      tags: [],
      owner: { type: "record_id", value: "00000000-0000-4000-8000-000000000008" },
      rate: { amount: "1.25", currency: "USD", period: "monthly" },
      customSerial: "FORM-1",
    },
    clear: [],
  });
  const createClear: readonly [] = parsed.clear;
  void createClear;
  const canonicalOwner: { type: "record_id"; value: string } | undefined = parsed.values.owner;
  void canonicalOwner;
  const proveDynamicCreateIsPartial = (dynamicFields: readonly ("title" | "active")[]) => {
    const dynamicParsed = operations.asset.parseForm(new FormData(), {
      fields: dynamicFields,
      mode: "create",
    });
    // @ts-expect-error Dynamic selections do not guarantee a field was supplied.
    const dynamicTitle: string = dynamicParsed.values.title;
    return dynamicTitle;
  };
  void proveDynamicCreateIsPartial;
  const proveModeUnion = (mode: "create" | "update") => {
    const modeResult = operations.asset.parseForm(form, { fields: ["title"] as const, mode });
    // @ts-expect-error The update branch makes title optional.
    const requiredTitle: string = modeResult.values.title;
    return requiredTitle;
  };
  void proveModeUnion;
  const clearTypes = operations.asset.parseForm(new FormData(), {
    fields: ["cost"] as const,
    mode: "update",
  }).clear;
  const costClear: readonly "cost"[] = clearTypes;
  void costClear;
  // @ts-expect-error Required names cannot be cleared.
  const titleClear: readonly "title"[] = clearTypes;
  void titleClear;
  const proveTupleUnionIsNotBoth = (fields: readonly ["title"] | readonly ["active"]) => {
    const tupleUnion = operations.asset.parseForm(form, { fields, mode: "create" });
    // @ts-expect-error A union of literal tuples cannot promise both branches.
    const both: string = tupleUnion.values.title;
    return both;
  };
  void proveTupleUnionIsNotBoth;
  const update = new FormData();
  update.set("clear", "unrelated");
  update.set("clear:cost", "true");
  expect(
    operations.asset.parseForm(update, {
      fields: ["active", "tags", "cost"] as const,
      mode: "update",
    }),
  ).toEqual({
    values: {},
    clear: ["cost"],
  });
  const malformed = new FormData();
  malformed.append("active", "true");
  malformed.append("active", "false");
  let duplicateError: unknown;
  try {
    operations.asset.parseForm(malformed, { fields: ["active"] as const, mode: "update" });
  } catch (error) {
    duplicateError = error;
  }
  expect(operations.asset.toFormError(duplicateError, { fields: ["active"] as const })).toEqual({
    ok: false,
    code: "invalid_input",
    message: "Enter a valid value",
    fieldErrors: { active: { code: "invalid_input", message: "Enter a valid value" } },
  });
  const expectInvalidFormError = (
    input: FormData,
    fields: Parameters<typeof operations.asset.toFormError>[1]["fields"],
    mode: "create" | "update" = "update",
  ) => {
    let error: unknown;
    try {
      operations.asset.parseForm(input, { fields, mode });
    } catch (caught) {
      error = caught;
    }
    expect(operations.asset.toFormError(error, { fields })).toEqual({
      ok: false,
      code: "invalid_input",
      message: "Enter a valid value",
      fieldErrors: Object.fromEntries(
        fields.map((field) => [field, { code: "invalid_input", message: "Enter a valid value" }]),
      ),
    });
  };

  const conflict = new FormData();
  conflict.set("cost", "1");
  conflict.set("clear:cost", "true");
  expectInvalidFormError(conflict, ["cost"] as const);
  expectInvalidFormError(new FormData(), ["title"] as const, "create");
  const invalidRelation = new FormData();
  invalidRelation.set("owner", JSON.stringify({ type: "record_id", value: "not-a-uuid" }));
  expectInvalidFormError(invalidRelation, ["owner"] as const);
  const invalidMoney = new FormData();
  invalidMoney.set("rate", "not-json");
  expectInvalidFormError(invalidMoney, ["rate"] as const);
  expect(() =>
    // @ts-expect-error Read-only and unknown names are excluded from parser fields.
    operations.asset.parseForm(new FormData(), { fields: ["computed"] as const, mode: "update" }),
  ).toThrow("unsupported");
  const file = new FormData();
  file.set("title", new File(["ignored"], "title.txt"));
  expectInvalidFormError(file, ["title"] as const, "create");
  const many = new FormData();
  many.set(
    "relatedAssets",
    JSON.stringify([{ type: "record_id", value: "00000000-0000-0000-0000-000000000001" }]),
  );
  const parsedMany = operations.category.parseForm(many, {
    fields: ["relatedAssets"] as const,
    mode: "update",
  });
  const canonicalMany: readonly { type: "record_id"; value: string }[] | undefined =
    parsedMany.values.relatedAssets;
  void canonicalMany;
  expect(parsedMany.values).toEqual({
    relatedAssets: [{ type: "record_id", value: "00000000-0000-0000-0000-000000000001" }],
  });
});

test("parsed form syntax does not replace PostgreSQL constraints", async () => {
  const form = new FormData();
  form.set("title", "Constraint form asset");
  form.set("cost", "-1");
  const parsed = operations.asset.parseForm(form, {
    fields: ["title", "cost"] as const,
    mode: "create",
  });
  let failure: unknown;
  try {
    await operations.asset.create(parsed.values, options("parsed-constraint-rejection"));
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(KernelFailure);
  expect((failure as KernelFailure).constraintViolation).toEqual({
    modelId: "asset",
    constraintId: "asset_cost_nonnegative",
    fieldIds: ["cost"],
  });
  expect(operations.asset.toFormError(failure, { fields: ["title", "cost"] })).toEqual({
    ok: false,
    code: "constraint_violation",
    message: "This value does not satisfy the required rules",
    constraintViolation: { constraintId: "asset_cost_nonnegative", fieldIds: ["cost"] },
    fieldErrors: {
      cost: {
        code: "constraint_violation",
        message: "This value does not satisfy the required rules",
      },
    },
  });
});

test("required retired fields are omitted from creates and remain readable", async () => {
  await operations.asset.create(
    { title: "Retired field omission" },
    options("retired-required-omission"),
  );
  const [record] = await operations.asset.list({
    asOf,
    where: [{ field: "title", op: "eq", value: "Retired field omission" }],
  });
  expect(record?.legacyNote).toBeNull();
});

test("countBy preserves typed grouped values and canonical decimal counts", async () => {
  const prefix = `Grouped ${randomUUID()}`;
  await operations.apply({
    ...options("typed-group-values"),
    writes: [
      operations.asset.writes.create({
        title: `${prefix} available`,
        active: true,
        status: "available",
        customSerial: "group-a",
      }),
      operations.asset.writes.create({
        title: `${prefix} assigned`,
        active: false,
        status: "assigned",
        customSerial: "group-b",
      }),
      operations.asset.writes.create({
        title: `${prefix} unassigned`,
        active: false,
        status: "assigned",
      }),
    ],
  });

  const input = {
    asOf,
    where: [{ field: "title" as const, op: "contains" as const, value: prefix }],
  };

  expect(await operations.asset.count(input)).toBe("3");
  expect(await operations.asset.countBy({ ...input, groupBy: "status" })).toEqual([
    { value: "available", count: "1" },
    { value: "assigned", count: "2" },
  ]);
  expect(await operations.asset.countBy({ ...input, groupBy: "active" })).toEqual([
    { value: false, count: "2" },
    { value: true, count: "1" },
  ]);
  expect(await operations.asset.countBy({ ...input, groupBy: "customSerial" })).toEqual([
    { value: "group-a", count: "1" },
    { value: "group-b", count: "1" },
    { value: null, count: "1" },
  ]);
  expect(await operations.asset.countBy({ ...input, groupBy: "legacyNote" })).toEqual([
    { value: null, count: "3" },
  ]);
  expect(
    await operations.asset.countBy({
      ...input,
      where: [{ field: "title", op: "contains", value: `missing ${prefix}` }],
      groupBy: "status",
    }),
  ).toEqual([]);
});

test("restricted database principals cannot cross tenants or access physical tables", async () => {
  const rolePassword = randomUUID();
  const principal = `data_caller_${randomUUID().replaceAll("-", "")}`;
  const groupPrefix = `Restricted grouped ${randomUUID()}`;
  await operations.apply({
    ...options(`restricted-grouped-${randomUUID()}`),
    writes: [
      operations.asset.writes.create({ title: `${groupPrefix} assigned`, status: "assigned" }),
      operations.asset.writes.create({ title: `${groupPrefix} available`, status: "available" }),
    ],
  });
  const owner = new Pool({ connectionString: url.toString() });
  let caller: Pool | undefined;
  try {
    await admin.query(`create role "${principal}" login password '${rolePassword}'`);
    await owner.query(`grant "${capabilityRoles[1]!.replaceAll('"', '""')}" to "${principal}"`);
    const binding = (
      await owner.query("select kernel_bind_principal_scope($1::jsonb) as result", [
        JSON.stringify({
          principal_name: principal,
          capability: "runtime",
          app_id: "asset-register",
          customer_id: "local-demo",
        }),
      ])
    ).rows[0].result;
    expect(binding.ok).toBe(true);
    const callerUrl = new URL(url);
    callerUrl.username = principal;
    callerUrl.password = rolePassword;
    caller = new Pool({ connectionString: callerUrl.toString() });
    const request = {
      app_id: "asset-register",
      customer_id: "local-demo",
      schema_version: "data-plane-test-v1",
      model_id: "asset",
      as_of: asOf,
      kind: "aggregate",
      metrics: [{ fn: "count" }],
      where: [{ field: "title", op: "contains", value: groupPrefix }],
    };
    expect(
      (
        await caller.query("select kernel_data_query($1::jsonb) as result", [
          JSON.stringify(request),
        ])
      ).rows[0].result.ok,
    ).toBe(true);
    const grouped = (
      await caller.query("select kernel_data_query($1::jsonb) as result", [
        JSON.stringify({ ...request, group_by: ["status"] }),
      ])
    ).rows[0].result;
    expect(grouped.ok).toBe(true);
    expect(grouped.data).toEqual({
      as_of: asOf,
      units: [null],
      groups: [
        { key: ["available"], metrics: ["1"] },
        { key: ["assigned"], metrics: ["1"] },
      ],
      total: { metrics: ["2"] },
    });
    for (const deniedRequest of [
      { ...request, customer_id: "another-tenant" },
      { ...request, customer_id: "another-tenant", group_by: ["status"] },
    ]) {
      const denied = (
        await caller.query("select kernel_data_query($1::jsonb) as result", [
          JSON.stringify(deniedRequest),
        ])
      ).rows[0].result;
      expect(denied.ok).toBe(false);
      expect(denied.error.code).toBe("authorization_denied");
    }
    await expect(caller.query("select * from asset_record")).rejects.toThrow();
    await expect(caller.query("insert into asset_record default values")).rejects.toThrow();
    await expect(caller.query("select kernel_bind_principal_scope('{}'::jsonb)")).rejects.toThrow();
    const deniedWrite = (
      await caller.query("select kernel_apply_change_set($1::jsonb) as result", [
        JSON.stringify({
          app_id: "asset-register",
          customer_id: "another-tenant",
          source_kind: "human",
          mode: "mainline",
          idempotency_key: "forged-scope",
          writes: [
            {
              model_id: "asset",
              new_record_id: randomUUID(),
              effective_start: asOf,
              values: { title: { type: "text", value: "Forged" } },
            },
          ],
        }),
      ])
    ).rows[0].result;
    expect(deniedWrite.ok).toBe(false);
  } finally {
    await caller?.end();
    await owner.query("delete from kernel_principal_scope where principal_name=$1", [principal]);
    await owner.end();
    await admin.query(`drop role if exists "${principal}"`);
  }
});

test("supports cyclic creates and inverse relation reads in one atomic change set", async () => {
  const assetId = randomUUID(),
    employeeId = randomUUID();
  await operations.apply({
    ...options("cyclic"),
    writes: [
      operations.asset.writes.create(
        {
          title: "Assigned asset",
          cost: "10",
          owner: { type: "record_id", value: employeeId },
        },
        { id: assetId },
      ),
      operations.employee.writes.create(
        { name: "Mira", primaryAsset: { type: "record_id", value: assetId } },
        { id: employeeId },
      ),
    ],
  });
  expect(
    (await operations.employee.relations.assets.list({ id: employeeId, asOf })).map(
      (asset) => asset.id,
    ),
  ).toEqual([assetId]);
  const selected = await operations.employee.relations.assets.list({
    id: employeeId,
    asOf,
    select: ["id", "tags"] as const,
  });
  expect(selected).toEqual([{ id: assetId, tags: null }]);
});

test("filters and sorts numeric values in PostgreSQL, pages stably, and counts independently", async () => {
  await operations.apply({
    ...options("page-fixture"),
    writes: ["2", "10", "20"].map((cost) =>
      operations.asset.writes.create({ title: `Page ${cost}`, cost, status: "available" }),
    ),
  });
  const query = {
    asOf,
    where: [{ field: "title" as const, op: "contains" as const, value: "Page" }],
    orderBy: [{ field: "cost" as const, direction: "asc" as const }],
    limit: 2,
  };
  expect((await operations.asset.list(query)).map((asset) => asset.cost)).toEqual(["2", "10"]);
  expect((await operations.asset.list({ ...query, offset: 2 })).map((asset) => asset.cost)).toEqual(
    ["20"],
  );
  expect(await operations.asset.count(query)).toBe("3");
  expect(await operations.asset.countBy({ ...query, groupBy: "status" })).toEqual([
    { value: "available", count: "3" },
  ]);
  expect(
    await operations.asset.aggregate({
      asOf,
      where: query.where,
      groupBy: ["status"],
      metrics: [{ fn: "count" }, { fn: "sum", field: "cost" }],
    }),
  ).toEqual({
    as_of: asOf,
    units: [null, null],
    groups: [{ key: ["available"], metrics: ["3", "32"] }],
    total: { metrics: ["3", "32"] },
  });
  await expect(operations.asset.list({ ...query, limit: 101 })).rejects.toThrow();
  await expect(operations.asset.list({ ...query, offset: 10001 })).rejects.toThrow();
});

test("submits large generated write batches atomically and enforces the payload limit", async () => {
  const receipt = { id: 1, schema_revision_id: "1" };
  const activeSchema = {
    schema_revision_id: "1",
    schema: { version: definition.schemaVersion },
  };
  const call = vi
    .fn()
    .mockImplementation(async (operation) =>
      operation === "kernel_read_active_schema_revision" ? activeSchema : receipt,
    );
  const authorize = vi.fn(async () => {});
  const ops = createOperations({
    scope: { appId: "asset-register", customerId: "local-demo" },
    authorize,
    transaction: (run) => run({ actorId: "test-reviewer", sourceKind: "human", call }),
  });
  const owner = ops.employee.writes.create({ name: "Boundary owner" });
  for (const recordCount of [500, 550]) {
    const assets = Array.from({ length: recordCount }, (_, index) =>
      ops.asset.writes.create({ title: `Boundary asset ${index}`, owner }),
    );
    const writes = [owner, ...assets];
    await expect(ops.apply({ ...options(`large-batch-${recordCount}`), writes })).resolves.toEqual(
      receipt,
    );
    expect(call.mock.calls.map(([operation]) => operation)).toEqual([
      "kernel_read_active_schema_revision",
      "kernel_apply_change_set",
    ]);
    expect(call.mock.calls[1]?.[1].writes).toHaveLength(writes.length);
    call.mockClear();
  }
  const writes = [owner];
  authorize.mockClear();

  const keyError = "idempotencyKey must be a non-empty string";
  const writesError = "writes must be a non-empty array";
  for (const [request, message] of [
    [{ effectiveStart: asOf, writes }, keyError],
    [{ ...options("   "), writes }, keyError],
    [{ ...options("missing-writes") }, writesError],
    [{ ...options("empty-writes"), writes: [] }, writesError],
    [{ ...options("invalid-writes"), writes: "invalid" }, writesError],
  ] as const) {
    const input = request as Parameters<typeof ops.apply>[0];
    const error = new Error(`contract_validation_failed: ${message}`);
    await expect(ops.apply(input)).rejects.toThrow(error);
    await expect(ops.drafts.replace(1, input)).rejects.toThrow(error);
  }
  expect(authorize).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();

  await expect(
    ops.apply({ ...options("oversized-payload"), writes, notes: "x".repeat(1024 * 1024) }),
  ).rejects.toThrow("payload exceeds 1 MiB");
  expect(call.mock.calls.map(([operation]) => operation)).toEqual([
    "kernel_read_active_schema_revision",
  ]);
});

test("rolls back a valid sibling when another write violates a database constraint", async () => {
  await expect(
    operations.apply({
      ...options("rollback"),
      writes: [
        operations.employee.writes.create({ name: "Must roll back" }),
        operations.asset.writes.create({ title: "Invalid asset", cost: "-1" }),
      ],
    }),
  ).rejects.toThrow();
  expect(
    await operations.employee.count({
      asOf,
      where: [{ field: "name", op: "eq", value: "Must roll back" }],
    }),
  ).toBe("0");
  expect(
    await operations.asset.count({
      asOf,
      where: [{ field: "title", op: "eq", value: "Invalid asset" }],
    }),
  ).toBe("0");
});

test("updates cannot create and deletes retain history", async () => {
  await expect(
    operations.asset.update(randomUUID(), { title: "Must not create" }, { ...options("missing") }),
  ).rejects.toThrow();
  const assetId = randomUUID();
  await operations.apply({
    ...options("delete-create"),
    writes: [operations.asset.writes.create({ title: "Delete me", cost: "1" }, { id: assetId })],
  });
  await operations.asset.delete(assetId, { ...options("delete") });
  expect(
    await operations.asset.get({ key: { type: "record_id", value: assetId }, asOf }),
  ).toBeNull();
  expect((await operations.asset.history({ id: assetId })).length).toBeGreaterThan(0);
});

test("authorizes every invocation and rejects caller-supplied trusted scope", async () => {
  const denied = createOperations(
    runtime.dataContext({
      actorId: "test",
      sourceKind: "human",
      authorize: async () => {
        throw new Error("forbidden");
      },
    }),
  );
  await expect(denied.asset.list({ asOf })).rejects.toThrow("forbidden");
  await expect(denied.asset.create({ title: "Denied" }, { ...options("denied") })).rejects.toThrow(
    "forbidden",
  );
  // @ts-expect-error Trusted scope is deliberately absent from generated inputs.
  await expect(operations.asset.list({ asOf, customerId: "other-tenant" })).rejects.toThrow(
    "unknown input",
  );
  await expect(
    // @ts-expect-error Unknown fields remain rejected.
    operations.asset.update(randomUUID(), { sql: "drop table" }, { ...options("forged") }),
  ).rejects.toThrow();
  await expect(
    // @ts-expect-error Decimal values must remain strings.
    operations.asset.create({ title: "Invalid numeric", cost: 12.5 }, { ...options("numeric") }),
  ).rejects.toThrow();
  await expect(
    // @ts-expect-error Required fields are generated from the schema.
    operations.asset.create({ cost: "1" }, { ...options("required") }),
  ).rejects.toThrow();
  expect(() => verifyCheckedRelease(path.join(directory, "missing"))).toThrow();
});

test("a failed rollback preserves the original error and discards the connection", async () => {
  const pool = new Pool({ connectionString: url.toString(), max: 1 });
  let acquired: PoolClient | undefined;
  pool.on("acquire", (connection) => {
    acquired = connection;
  });
  const context = createPostgresDataContext({
    pool,
    appId: "asset-register",
    customerId: "local-demo",
    actorId: "test",
    sourceKind: "human",
    authorize: async () => {},
    verifyRelease: () => {},
  });
  const original = new Error("original operation failure");
  try {
    await expect(
      context.transaction(async () => {
        if (!acquired) throw new Error("Expected an acquired connection");
        await acquired.end();
        throw original;
      }),
    ).rejects.toBe(original);
    expect(pool.totalCount).toBe(0);
  } finally {
    await pool.end();
  }
});

test("query types match supported SQL fields and operators", async () => {
  await operations.asset.list({
    asOf,
    where: [{ field: "active", op: "eq", value: false }],
    orderBy: [{ field: "cost", direction: "asc" }],
  });
  const found = await operations.asset.list({
    asOf,
    where: [{ field: "id", op: "in", value: [randomUUID(), randomUUID()] }],
    limit: 2,
  });
  expect(found).toEqual([]);
  await operations.asset.countBy({ asOf, groupBy: "status" });
  await expect(
    // @ts-expect-error Lists cannot be scalar filter operands.
    operations.asset.list({ asOf, where: [{ field: "tags", op: "eq", value: "hardware" }] }),
  ).rejects.toThrow();
  await expect(
    // @ts-expect-error Boolean ordering comparisons are unsupported.
    operations.asset.list({ asOf, where: [{ field: "active", op: "gt", value: false }] }),
  ).rejects.toThrow();
  await expect(
    // @ts-expect-error Relations cannot be ordered.
    operations.asset.list({ asOf, orderBy: [{ field: "owner", direction: "asc" }] }),
  ).rejects.toThrow();
  await expect(
    // @ts-expect-error Numeric fields cannot be grouped by this query contract.
    operations.asset.countBy({ asOf, groupBy: "cost" }),
  ).rejects.toThrow();
  await expect(
    // @ts-expect-error Grouped counts do not select records.
    operations.asset.countBy({ asOf, groupBy: "status", select: ["title"] }),
  ).rejects.toThrow();
  expect(() =>
    operations.asset.writes.create({
      title: "Unsupported key",
      // @ts-expect-error Lookup-or-create is not a canonical relation identity.
      owner: { type: "lookup_or_create", value: { label: "Someone" } },
    }),
  ).toThrow();
});

test("selection types retain only requested fields and do not grant record provenance", async () => {
  const literal = await operations.asset.list({
    asOf,
    select: ["id", "title", "customSerial"] as const,
  });
  const selected = literal[0]!;
  expect(selected.id).toEqual(expect.any(String));
  expect(selected.title).toEqual(expect.any(String));
  expect("cost" in selected).toBe(false);
  await expect(
    operations.asset.update(
      // @ts-expect-error A selected result is intentionally not a full generated record.
      selected,
      { title: "Cannot use selection as target" },
      options("selected-target"),
    ),
  ).rejects.toThrow("reference");
  expect(() =>
    // @ts-expect-error A selected result cannot be used as a relation reference.
    operations.asset.writes.create({ title: "Cannot use selection as relation", owner: selected }),
  ).toThrow("unknown input id");
  const dynamic: readonly ("id" | "title")[] = ["id", "title"];
  const dynamicResult = await operations.asset.list({ asOf, select: dynamic });
  // @ts-expect-error A dynamic selection may omit every declared selected key at runtime.
  const title: string = dynamicResult[0]!.title;
  expect(title).toBeDefined();
  const proveUnionTupleIsPartial = async (field: "id" | "title") => {
    const unionTuple = await operations.asset.list({ asOf, select: [field] as const });
    // @ts-expect-error A union-valued tuple element may select a different field at runtime.
    const unionTitle: string = unionTuple[0]!.title;
    return unionTitle;
  };
  void proveUnionTupleIsPartial;
  const listOptional = (select: readonly ("id" | "title")[] | undefined) =>
    operations.asset.list({ asOf, select });
  const optionalResult = await listOptional(dynamic);
  // @ts-expect-error Optional selection results may be partial.
  const optionalTitle: string = optionalResult[0]!.title;
  expect(optionalTitle).toBeDefined();
  const proveExplicitSelectionRequiresInput = () => {
    // @ts-expect-error An explicitly selected generic requires a supplied selection.
    void operations.asset.list<readonly ["title"]>({ asOf });
  };
  void proveExplicitSelectionRequiresInput;
  // @ts-expect-error Literal empty selections are rejected before runtime.
  await expect(operations.asset.list({ asOf, select: [] as const })).rejects.toThrow("select");
  // @ts-expect-error Counts do not accept selections.
  await expect(operations.asset.count({ asOf, select: ["title"] as const })).rejects.toThrow(
    "select",
  );
  const derived = createDataClient(
    {
      formatVersion: 1,
      schemaVersion: definition.schemaVersion,
      models: [
        {
          id: "derived",
          name: "derived",
          fields: [
            { id: "title", name: "title", type: "text", required: true, readOnly: false },
            {
              id: "computed",
              name: "computed",
              type: "text",
              storage: "custom",
              required: false,
              readOnly: true,
            },
          ],
          relations: [],
        },
      ],
    } as const,
    runtime.dataContext({ actorId: "test", sourceKind: "human", authorize: async () => {} }),
  );
  const proveDerivedFieldsAreReadOnly = () => {
    void derived.derived.list({ asOf, select: ["computed"] as const });
    void derived.derived.create({ title: "t" }, options("derived-create"));
    // @ts-expect-error Derived fields are never create inputs.
    void derived.derived.create({ title: "t", computed: "x" }, options("derived-create"));
  };
  void proveDerivedFieldsAreReadOnly;
});

test("selected wire responses omit non-selected values and containers", async () => {
  const result = await operations.asset.list({
    asOf,
    select: ["id", "title", "customSerial"] as const,
  });
  expect(result.length).toBeGreaterThan(0);
  for (const record of result)
    expect(Object.keys(record).sort()).toEqual(["customSerial", "id", "title"]);
  const directPool = new Pool({ connectionString: url.toString() });
  try {
    const direct = await directPool.query("select kernel_data_query($1::jsonb) as result", [
      JSON.stringify({
        app_id: "asset-register",
        customer_id: "local-demo",
        schema_version: definition.schemaVersion,
        model_id: "asset",
        as_of: asOf,
        kind: "list",
        // Omit the custom field in this wire projection. Rows with a
        // serial legitimately include custom_fields when serial is selected.
        select: ["$id", "title"],
      }),
    ]);
    const wire = direct.rows[0]!.result.data[0];
    expect(Object.keys(wire).sort()).toEqual(["record_id", "values"]);
    expect(Object.keys(wire.values)).toEqual(["title"]);
    expect(wire).not.toHaveProperty("custom_fields");
    expect(wire).not.toHaveProperty("metadata");
    expect(wire).not.toHaveProperty("effective_start");
    expect(wire).not.toHaveProperty("many_relations");
  } finally {
    await directPool.end();
  }
});

test("rejects altered release members and stale schema bindings", async () => {
  const member = path.join(releaseDirectory, "data-server.ts");
  const original = readFileSync(member);
  try {
    writeFileSync(member, "// changed outside the compiler\n");
    expect(() => verifyCheckedRelease(releaseDirectory)).toThrow("checksum");
  } finally {
    writeFileSync(member, original);
  }
  expect(() =>
    createGeneratedAppRuntime({
      appId: "wrong-app",
      customerId: "local-demo",
      databaseUrl: url.toString(),
      releaseDirectory,
    }),
  ).toThrow("another application");
  const stale = createDataClient(
    { ...definition, schemaVersion: "stale" },
    runtime.dataContext({ actorId: "test", sourceKind: "human", authorize: async () => {} }),
  );
  await expect(stale.asset.list({ asOf })).rejects.toMatchObject({
    envelope: {
      code: "schema_drift",
      details: [
        expect.objectContaining({
          message:
            "compiled schema does not match this database; run arrusted migrate (or deploy the current release if the database is newer)",
        }),
      ],
    },
  });
  await expect(
    stale.asset.create({ title: "Stale write" }, { ...options("stale") }),
  ).rejects.toThrow("run arrusted migrate");
});

test("round trips opted-in metadata and lookup many relations", async () => {
  const assetId = randomUUID(),
    categoryId = randomUUID();
  await operations.apply({
    ...options("extensions"),
    writes: [
      operations.asset.writes.create(
        { title: "Metadata asset", cost: "1" },
        { id: assetId, metadataPatch: { set: { source: "fixture" } } },
      ),
      operations.category.writes.create(
        { name: "Hardware", relatedAssets: [{ type: "record_id", value: assetId }] },
        { id: categoryId },
      ),
    ],
  });
  expect(
    (await operations.asset.get({ key: { type: "record_id", value: assetId }, asOf }))?.metadata,
  ).toEqual({ source: "fixture" });
  expect(
    (await operations.category.get({ key: { type: "record_id", value: categoryId }, asOf }))
      ?.relatedAssets,
  ).toEqual([{ type: "record_id", value: assetId }]);
  await operations.asset.update(
    assetId,
    {},
    { ...options("metadata-clear"), metadataPatch: { clear: true } },
  );
  expect(
    (await operations.asset.get({ key: { type: "record_id", value: assetId }, asOf }))?.metadata,
  ).toEqual({});
  await expect(
    operations.asset.update(
      assetId,
      {},
      { ...options("metadata-limit"), metadataPatch: { set: { tooLong: "x".repeat(200) } } },
    ),
  ).rejects.toThrow();
});

test("normalizes typed references, snapshots inputs, and replays equivalent canonical writes", async () => {
  const employee = operations.employee.writes.create({ name: "Reference owner" });
  const values = {
    title: "Reference asset",
    owner: employee,
    customCustodian: employee,
    tags: ["original"],
  };
  const asset = operations.asset.writes.create(values);
  const category = operations.category.writes.create({
    name: "Reference category",
    relatedAssets: [asset],
  });
  values.title = "Changed after preparation";
  values.tags.push("changed");
  await expect(
    operations.apply({ ...options("missing-dependency"), writes: [asset] }),
  ).rejects.toThrow("same atomic batch");
  const receipt = await operations.apply({
    ...options("references"),
    writes: [employee, asset, category],
  });
  const key = (value: string) => ({ type: "record_id" as const, value });
  const replay = await operations.apply({
    ...options("references"),
    writes: [
      operations.employee.writes.create({ name: "Reference owner" }, { id: employee.recordId }),
      operations.asset.writes.create(
        {
          title: "Reference asset",
          owner: key(employee.recordId),
          customCustodian: key(employee.recordId),
          tags: ["original"],
        },
        { id: asset.recordId },
      ),
      operations.category.writes.create(
        { name: "Reference category", relatedAssets: [key(asset.recordId)] },
        { id: category.recordId },
      ),
    ],
  });
  expect(replay.id).toBe(receipt.id);
  const record = (await operations.asset.get({ key: key(asset.recordId), asOf }))!;
  expect(record.title).toBe("Reference asset");
  expect(record.tags).toEqual(["original"]);
  expect(record.owner).toEqual(key(employee.recordId));
  expect(record.customCustodian).toEqual(key(employee.recordId));
  const owner = (await operations.employee.get({ key: key(employee.recordId), asOf }))!;
  await operations.asset.update(
    record,
    { owner, customCustodian: owner },
    options("record-update"),
  );
  await operations.category.create(
    { name: "Existing relation list", relatedAssets: [record] },
    options("existing-list"),
  );
  const update = operations.asset.writes.update(record, {}, { clear: ["customCustodian"] });
  record.id = randomUUID();
  await operations.apply({ ...options("clear-reference"), writes: [update] });
  expect(
    (await operations.asset.get({ key: key(asset.recordId), asOf }))?.customCustodian,
  ).toBeNull();
  await operations.asset.delete(record, options("record-delete"));
  expect(await operations.asset.get({ key: key(asset.recordId), asOf })).toBeNull();
});

test("rejects mismatched models, forged references, and pending create update targets", async () => {
  const employee = operations.employee.writes.create({ name: "Uncommitted" });
  const asset = operations.asset.writes.create({ title: "Uncommitted" });
  // @ts-expect-error Asset relations require employee references.
  expect(() => operations.asset.writes.create({ title: "Wrong model", owner: asset })).toThrow(
    "matching",
  );
  // @ts-expect-error Pending creates are not existing update targets.
  expect(() => operations.asset.writes.update(asset, { title: "Invalid update" })).toThrow(
    "matching",
  );
  // @ts-expect-error Pending creates are not existing delete targets.
  expect(() => operations.asset.writes.delete(asset)).toThrow("matching");
  expect(() =>
    operations.asset.writes.create({ title: "Copied handle", owner: { ...employee } }),
  ).toThrow();
  const [record] = await operations.employee.list({ asOf });
  expect(record).toBeDefined();
  expect(() =>
    operations.asset.writes.create({ title: "Copied record", owner: { ...record! } }),
  ).toThrow();
  // @ts-expect-error Existing targets must match the model.
  expect(() => operations.asset.writes.delete(record!)).toThrow("matching");
  expect(() =>
    // @ts-expect-error Plain objects are not generated references.
    operations.asset.writes.create({ title: "Forged", owner: { id: randomUUID() } }),
  ).toThrow();
  // @ts-expect-error The nested-input API is removed.
  expect(() => operations.asset.writes.create({ values: { title: "Old API" } })).toThrow();
});

test("references retain scope and schema provenance without granting authorization", async () => {
  const context = runtime.dataContext({
    actorId: "test",
    sourceKind: "human",
    authorize: async () => {},
  });
  const otherTenant = createOperations({
    ...context,
    scope: { ...context.scope, customerId: "other" },
  });
  const otherApp = createOperations({ ...context, scope: { ...context.scope, appId: "other" } });
  const otherSchema = createDataClient({ ...definition, schemaVersion: "other" }, context);
  for (const source of [otherTenant, otherApp]) {
    const owner = source.employee.writes.create({ name: "Foreign" });
    expect(() => operations.asset.writes.create({ title: "Foreign", owner })).toThrow("matching");
    await expect(
      operations.apply({ ...options("foreign-batch"), writes: [owner] }),
    ).rejects.toThrow("generated builder");
  }
  const wrongSchema = otherSchema.employee.writes.create({ name: "Foreign schema" });
  expect(() =>
    // @ts-expect-error References retain their generated schema type.
    operations.asset.writes.create({ title: "Foreign schema", owner: wrongSchema }),
  ).toThrow("matching");
  const [owner] = await operations.employee.list({ asOf });
  const denied = createOperations({
    ...context,
    authorize: async () => {
      throw new Error("forbidden");
    },
  });
  await expect(
    denied.asset.create({ title: "Denied reference", owner: owner! }, options("denied-reference")),
  ).rejects.toThrow("forbidden");
});

test("typed agentRuns, apply(mode=draft), and drafts list/updateNotes/approve/discard work end-to-end", async () => {
  const runId = randomUUID();
  const agentOps = createOperations(
    runtime.dataContext({
      actorId: "triage-agent",
      sourceKind: "agent",
      sourceRef: runId,
      authorize: async () => {},
    }),
  );
  const reviewerOps = createOperations(
    runtime.dataContext({
      actorId: "reviewer",
      sourceKind: "human",
      authorize: async () => {},
    }),
  );

  // Record an agent run and update its status to completed.
  const run = await agentOps.agentRuns.record({
    runId,
    status: "recorded",
    sourceArtifacts: [{ messageId: "msg-1" }],
  });
  expect(run.run_id).toBeTruthy();
  const updatedRun = await agentOps.agentRuns.updateStatus({
    runId: run.run_id,
    status: "completed",
    finalOutputs: { proposed: 1 },
  });
  expect(updatedRun.run_id).toBe(run.run_id);

  // Stage a typed draft write reusing the generated write builder.
  const created = agentOps.employee.writes.create({ name: "Drafted Employee" });
  const proposal = {
    writes: [created],
    mode: "draft" as const,
    notes: "Proposed by agent",
    effectiveStart: asOf,
    idempotencyKey: `typed-draft-approve-${randomUUID()}`,
  };
  const draft = await agentOps.apply(proposal);
  expect(draft.id).toBeGreaterThan(0);

  // After an interruption the context points to a new run, but the proposal is unchanged.
  const resumed = await agentOps.agentRuns.record({ runId: randomUUID(), status: "recorded" });
  const resumedOps = createOperations(
    runtime.dataContext({
      actorId: "triage-agent",
      sourceKind: "agent",
      sourceRef: resumed.run_id,
      authorize: async () => {},
    }),
  );
  expect(await resumedOps.apply(proposal)).toEqual(draft);
  await expect(resumedOps.apply({ ...proposal, notes: "Different" })).rejects.toMatchObject({
    envelope: { code: "idempotency_conflict" },
  });

  // Mainline does not see the unapproved draft yet.
  const recordKey = { type: "record_id" as const, value: created.recordId };
  expect(await reviewerOps.employee.get({ key: recordKey, asOf })).toBeNull();

  // List drafts filtered by sourceKind, update notes, and approve.
  const agentDrafts = await reviewerOps.drafts.list({ sourceKind: "agent" });
  const found = agentDrafts.find((entry) => entry.id === draft.id);
  expect(found?.source_ref).toBe(run.run_id);
  expect(found?.notes).toBe("Proposed by agent");

  await reviewerOps.drafts.updateNotes(draft.id, "Reviewed and ready");
  const afterNotes = await reviewerOps.drafts.list({ sourceKind: "agent" });
  expect(afterNotes.find((entry) => entry.id === draft.id)?.notes).toBe("Reviewed and ready");

  const approved = await reviewerOps.drafts.approve(draft.id);
  expect(approved.id).toBe(draft.id);
  const visible = await reviewerOps.employee.get({ key: recordKey, asOf });
  expect(visible?.name).toBe("Drafted Employee");

  // Stage a second draft and discard it with a reason.
  const updateWrite = agentOps.employee.writes.update(visible!, { name: "Wrong Name" });
  const draft2 = await agentOps.apply({
    writes: [updateWrite],
    mode: "draft",
    sourceRef: run.run_id,
    notes: "Initial proposal",
    effectiveStart: asOf,
    idempotencyKey: `typed-draft-discard-${randomUUID()}`,
  });
  const discarded = await reviewerOps.drafts.discard(draft2.id, { reason: "Wrong target" });
  expect(discarded.id).toBe(draft2.id);
  // Retrying discard with a reason on an already-discarded draft is idempotent.
  const discardedRetry = await reviewerOps.drafts.discard(draft2.id, { reason: "Wrong target" });
  expect(discardedRetry.id).toBe(draft2.id);

  // Runtime validation rejects non-terminal status on updateStatus.
  await expect(
    agentOps.agentRuns.updateStatus({
      runId: run.run_id,
      // @ts-expect-error "recorded" is not a terminal agent run status.
      status: "recorded",
    }),
  ).rejects.toThrow("contract_validation_failed");

  const discardedList = await reviewerOps.drafts.list({ status: "discarded" });
  const discardedEntry = discardedList.find((entry) => entry.id === draft2.id);
  expect(discardedEntry?.notes).toBe("Initial proposal");
  expect(discardedEntry?.discard_reason).toBe("Wrong target");
  expect((await reviewerOps.employee.get({ key: recordKey, asOf }))?.name).toBe("Drafted Employee");
});

test("typed activity filters change sets and revert preserves the original receipt on exact retry", async () => {
  const sourceKind = `history-${randomUUID()}`;
  const context = {
    actorId: "test-reviewer",
    sourceKind,
    authorize: async () => {},
  };
  const host = runtime.dataContext(context);
  const ops = createOperations(host);
  const employee = ops.employee.writes.create({ name: "History employee" });
  const asset = ops.asset.writes.create({ title: "History asset" });
  const published = await ops.apply({
    ...options(randomUUID()),
    writes: [employee, asset],
    notes: "Initial history",
  });
  const later = await ops.asset.create({ title: "Unrelated activity" }, options(randomUUID()));

  expect(await ops.drafts.recentActivity({ sourceKinds: [sourceKind], limit: 1 })).toMatchObject([
    { change_set_id: later.id },
  ]);
  expect(
    await ops.drafts.recentActivity({
      modelId: "employee",
      statuses: ["mainline"],
      sourceKinds: [sourceKind],
      limit: 1,
    }),
  ).toMatchObject([
    {
      change_set_id: published.id,
      source_kind: sourceKind,
      status: "mainline",
      actor_id: context.actorId,
      notes: "Initial history",
      touched_record_count: 2,
    },
  ]);
  expect(
    await ops.drafts.recentActivity({
      modelId: "employee",
      statuses: ["discarded"],
      sourceKinds: [sourceKind],
    }),
  ).toEqual([]);

  const input = { idempotencyKey: randomUUID(), notes: "Undo publication" };
  const agent = createOperations(
    runtime.dataContext({ ...context, agent: { turnId: randomUUID() } }),
  );
  await expect(agent.drafts.revert(published.id, input)).rejects.toMatchObject({
    envelope: { code: "authorization_denied" },
  });
  const readOnly = createOperations(runtime.dataContext({ ...context, readOnly: true }));
  expect(
    await readOnly.drafts.recentActivity({ sourceKinds: [sourceKind], limit: 1 }),
  ).toMatchObject([{ change_set_id: later.id }]);
  await expect(readOnly.drafts.revert(published.id, input)).rejects.toThrow(
    "Read-only data context",
  );

  const reverted = await ops.drafts.revert(published.id, input);
  expect(reverted.schema_revision_id).toBe(published.schema_revision_id);
  expect(reverted.id).not.toBe(published.id);
  expect(await ops.drafts.revert(published.id, input)).toEqual(reverted);
  await expect(
    ops.drafts.revert(published.id, {
      ...input,
      notes: "Changed request",
    }),
  ).rejects.toMatchObject({ envelope: { code: "idempotency_conflict" } });

  expect(
    await ops.employee.get({ key: { type: "record_id", value: employee.recordId }, asOf }),
  ).toBeNull();
  expect(await ops.drafts.recentActivity({ modelId: "employee", limit: 1 })).toMatchObject([
    {
      change_set_id: reverted.id,
      source_kind: "revert",
      source_ref: String(published.id),
      notes: input.notes,
      touched_record_count: 2,
    },
  ]);
});

test("drafts.diff validates options and forwards explicit flags", async () => {
  const legacy = { change_set_id: 1, source_change_set_id: 1, records: [] };
  const decision = {
    outcome: "approved",
    decided_at: "2026-09-15T14:23:31.456123+02:00",
    actor_id: null,
  };
  const call = vi.fn(async (_operation: string, input: Record<string, unknown>) =>
    input.include_agent_involvement === true
      ? { ...legacy, agent_involvement: "contributed" }
      : input.include_decision === true
        ? { ...legacy, decision }
        : legacy,
  );
  const authorize = vi.fn(async () => {});
  const { drafts } = createOperations({
    scope: { appId: "asset-register", customerId: "local-demo" },
    authorize,
    transaction: (run) => run({ actorId: "test-reviewer", sourceKind: "human", call }),
  });
  expect(await drafts.diff(1)).toEqual(legacy);
  expect(await drafts.diff(1, {})).toEqual(legacy);
  expect(await drafts.diff(1, { includeAgentInvolvement: true })).toEqual({
    ...legacy,
    agent_involvement: "contributed",
  });
  expect(await drafts.diff(1, { includeDecision: false })).toEqual(legacy);
  expect(await drafts.diff(1, { includeDecision: true })).toEqual({ ...legacy, decision });
  expect(await drafts.diff(1, { includeRecordEffect: false })).toEqual(legacy);
  expect(await drafts.diff(1, { includeRecordEffect: true })).toEqual(legacy);
  expect(call.mock.calls).toEqual([
    ["kernel_change_set_diff", { change_set_id: 1 }],
    ["kernel_change_set_diff", { change_set_id: 1 }],
    ["kernel_change_set_diff", { change_set_id: 1, include_agent_involvement: true }],
    ["kernel_change_set_diff", { change_set_id: 1, include_decision: false }],
    ["kernel_change_set_diff", { change_set_id: 1, include_decision: true }],
    ["kernel_change_set_diff", { change_set_id: 1, include_record_effect: false }],
    ["kernel_change_set_diff", { change_set_id: 1, include_record_effect: true }],
  ]);
  expect(authorize.mock.calls).toEqual(Array.from({ length: 7 }, () => ["drafts.diff"]));
  call.mockClear();
  authorize.mockClear();

  for (const options of [
    null,
    [],
    { includeAgentInvolvement: "true" },
    { includeDecision: "true" },
    { includeDecision: null },
    { includeDecision: 1 },
    { includeRecordEffect: "true" },
    { includeRecordEffect: null },
    { project: ["title"] },
    { include_decision: true },
  ]) {
    await expect(drafts.diff(1, options as Parameters<typeof drafts.diff>[1])).rejects.toThrow();
  }
  expect(authorize).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
});

test("drafts.diff strictly validates the optional decision in a successful response", async () => {
  const decision = {
    outcome: "discarded",
    decided_at: "2026-09-15T14:23:31.456123Z",
    actor_id: "test-reviewer",
  };
  const response = { change_set_id: 1, source_change_set_id: 1, records: [] };
  const call = vi.fn();
  const { drafts } = createOperations({
    scope: { appId: "asset-register", customerId: "local-demo" },
    authorize: async () => {},
    transaction: (run) => run({ actorId: "test-reviewer", sourceKind: "human", call }),
  });
  for (const outcome of ["approved", "discarded", "replaced"]) {
    const reported = { ...decision, outcome };
    call.mockResolvedValueOnce({ ...response, decision: reported });
    expect((await drafts.diff(1, { includeDecision: true })).decision).toEqual(reported);
  }
  for (const [path, badDecision] of [
    ["decision", null],
    ["decision", []],
    ["decision", { ...decision, unexpected: true }],
    ["decision.outcome", { ...decision, outcome: "pending" }],
    ["decision.outcome", { decided_at: decision.decided_at, actor_id: decision.actor_id }],
    ["decision.decided_at", { ...decision, decided_at: "2026-02-30T10:00:00Z" }],
    ["decision.decided_at", { ...decision, decided_at: "2026-09-15T14:23:31" }],
    ["decision.decided_at", { outcome: decision.outcome, actor_id: decision.actor_id }],
    ["decision.actor_id", { ...decision, actor_id: 10 }],
    ["decision.actor_id", { outcome: decision.outcome, decided_at: decision.decided_at }],
  ]) {
    call.mockResolvedValueOnce({ ...response, decision: badDecision });
    await expect(drafts.diff(1, { includeDecision: true })).rejects.toMatchObject({
      name: "DataResponseError",
      operation: "kernel_change_set_diff",
      path: `response.${path}`,
    });
  }
});

test("drafts.diff omits an unreported record effect and rejects invalid effects", async () => {
  const record = {
    model_id: "asset",
    record_id: randomUUID(),
    version_id: randomUUID(),
    change_set_id: 1,
    stage: "draft",
    effective_start: asOf,
    before_tombstones_record: false,
    after_tombstones_record: false,
    before_untombstones_record: false,
    after_untombstones_record: false,
    fields: [],
    custom_fields: [],
  };
  const response = { change_set_id: 1, source_change_set_id: 1 };
  const call = vi.fn();
  const { drafts } = createOperations({
    scope: { appId: "asset-register", customerId: "local-demo" },
    authorize: async () => {},
    transaction: (run) => run({ actorId: "test-reviewer", sourceKind: "human", call }),
  });
  call.mockResolvedValueOnce({ ...response, records: [record] });
  const diff = await drafts.diff(1, { includeRecordEffect: true });
  expect(diff.records[0]).not.toHaveProperty("record_effect");

  for (const record_effect of [null, true, "delete"]) {
    call.mockResolvedValueOnce({ ...response, records: [{ ...record, record_effect }] });
    await expect(drafts.diff(1, { includeRecordEffect: true })).rejects.toMatchObject({
      name: "DataResponseError",
      operation: "kernel_change_set_diff",
      path: "response.records[0].record_effect",
    });
  }
});

test("drafts.diff labels a creation and a backdated update when requested", async () => {
  const create = operations.asset.writes.create({ title: "Record effect baseline" });
  const creation = await operations.apply({
    ...options("record-effect-create"),
    mode: "draft",
    writes: [create],
  });
  const plain = await operations.drafts.diff(creation.id);
  expect(plain.records).toHaveLength(1);
  expect(plain.records[0]).not.toHaveProperty("record_effect");
  const created = await operations.drafts.diff(creation.id, { includeRecordEffect: true });
  expect(created.records.map((record) => record.record_effect)).toEqual(["create"]);
  await operations.drafts.approve(creation.id);

  const update = await operations.apply({
    ...options("record-effect-backdate"),
    effectiveStart: "2026-09-01",
    mode: "draft",
    writes: [operations.asset.writes.update(create.recordId, { title: "Backdated asset" })],
  });
  const updated = await operations.drafts.diff(update.id, { includeRecordEffect: true });
  expect(updated.records).toMatchObject([
    { record_id: create.recordId, record_effect: "update", effective_start: "2026-09-01" },
  ]);
  expect(updated.records[0]?.fields.find((field) => field.field_id === "title")?.before).toBeNull();
});

test("drafts.diff returns typed and labeled changes and drafts.replace atomically replaces or rolls back", async () => {
  const runId = randomUUID();
  const agentOps = createOperations(
    runtime.dataContext({
      actorId: "triage-agent",
      sourceKind: "agent",
      sourceRef: runId,
      authorize: async () => {},
    }),
  );
  const reviewerOps = createOperations(
    runtime.dataContext({
      actorId: "reviewer",
      sourceKind: "human",
      authorize: async () => {},
    }),
  );

  await agentOps.agentRuns.record({ runId, status: "recorded" });

  // Create a baseline employee and asset on mainline so diff shows text, enum, and relation changes.
  const ownerCreate = reviewerOps.employee.writes.create({ name: "Baseline Owner" });
  const assetCreate = reviewerOps.asset.writes.create({
    title: "Original Laptop",
    status: "available",
  });
  await reviewerOps.apply({
    writes: [ownerCreate, assetCreate],
    effectiveStart: asOf,
    idempotencyKey: `diff-baseline-${randomUUID()}`,
  });
  const ownerKey = { type: "record_id" as const, value: ownerCreate.recordId };
  const assetKey = { type: "record_id" as const, value: assetCreate.recordId };
  const owner = (await reviewerOps.employee.get({ key: ownerKey, asOf }))!;
  const baseline = (await reviewerOps.asset.get({ key: assetKey, asOf }))!;

  // Stage a draft updating text, enum, and relation fields, then inspect drafts.diff().
  const draft1 = await agentOps.apply({
    writes: [
      agentOps.asset.writes.update(baseline, {
        title: "Proposed Laptop",
        status: "assigned",
        owner,
      }),
    ],
    mode: "draft",
    notes: "Original agent proposal",
    effectiveStart: asOf,
    idempotencyKey: `diff-draft-1-${randomUUID()}`,
  });
  const diff = await reviewerOps.drafts.diff(draft1.id);
  expect(diff.change_set_id).toBe(draft1.id);
  expect(diff.records).toHaveLength(1);
  const recDiff = diff.records[0]!;
  expect(recDiff.model_id).toBe("asset");
  expect(recDiff.record_id).toBe(assetCreate.recordId);
  expect(recDiff.stage).toBe("draft");
  const titleDiff = recDiff.fields.find((f) => f.field_id === "title");
  expect(titleDiff?.before).toEqual({ type: "text", value: "Original Laptop" });
  expect(titleDiff?.after).toEqual({ type: "text", value: "Proposed Laptop" });
  const statusDiff = recDiff.fields.find((f) => f.field_id === "status");
  expect(statusDiff?.before).toEqual({ type: "enum", value: "available" });
  expect(statusDiff?.after).toEqual({ type: "enum", value: "assigned" });
  expect(statusDiff?.before_label).toBeTruthy();
  expect(statusDiff?.after_label).toBeTruthy();
  const ownerDiff = recDiff.fields.find((f) => f.field_id === "owner");
  expect(ownerDiff?.before ?? null).toBeNull();
  expect(ownerDiff?.after).toEqual({
    type: "relation",
    value: { type: "record_id", value: ownerCreate.recordId },
  });
  expect(ownerDiff?.target_model).toBe("employee");

  // Replacing with a failing write rolls back the discard atomically so draft1 stays pending.
  await expect(
    reviewerOps.drafts.replace(draft1.id, {
      writes: [
        reviewerOps.asset.writes.update(randomUUID(), {
          title: "Missing target",
        }),
      ],
      reason: "Should roll back",
      notes: "Should not persist",
      effectiveStart: asOf,
      idempotencyKey: `replace-fail-${randomUUID()}`,
    }),
  ).rejects.toThrow();
  const stillPending = await reviewerOps.drafts.list();
  expect(stillPending.some((entry) => entry.id === draft1.id)).toBe(true);

  // Atomically replace draft1 with corrected writes.
  const replaceKey = `replace-ok-${randomUUID()}`;
  const replaced = await reviewerOps.drafts.replace(draft1.id, {
    writes: [
      reviewerOps.asset.writes.update(baseline, {
        title: "Corrected Laptop",
        status: "assigned",
        owner,
      }),
    ],
    reason: "Fixed typo in proposed title",
    notes: "Corrected by reviewer",
    effectiveStart: asOf,
    idempotencyKey: replaceKey,
  });
  expect(replaced.discarded_change_set_id).toBe(draft1.id);
  expect(replaced.id).toBeGreaterThan(draft1.id);

  // Exact idempotent replay returns the same replacement receipt.
  const replayed = await reviewerOps.drafts.replace(draft1.id, {
    writes: [
      reviewerOps.asset.writes.update(baseline, {
        title: "Corrected Laptop",
        status: "assigned",
        owner,
      }),
    ],
    reason: "Fixed typo in proposed title",
    notes: "Corrected by reviewer",
    effectiveStart: asOf,
    idempotencyKey: replaceKey,
  });
  expect(replayed).toEqual(replaced);

  // Original draft is discarded with discard_reason & replaced_by_change_set_id while notes are preserved.
  const discardedAfterReplace = await reviewerOps.drafts.list({ status: "discarded" });
  const original = discardedAfterReplace.find((entry) => entry.id === draft1.id);
  expect(original?.notes).toBe("Original agent proposal");
  expect(original?.discard_reason).toBe("Fixed typo in proposed title");
  expect(original?.replaced_by_change_set_id).toBe(replaced.id);

  // Approve replacement and verify mainline reflects the corrected values.
  await reviewerOps.drafts.approve(replaced.id);
  const publishedDiff = await reviewerOps.drafts.diff(replaced.id);
  expect(publishedDiff).not.toHaveProperty("decision");
  const { decision, ...diffWithDecision } = await reviewerOps.drafts.diff(replaced.id, {
    includeDecision: true,
  });
  expect(decision).toEqual({
    outcome: "approved",
    decided_at: expect.any(String),
    actor_id: "reviewer",
  });
  expect(diffWithDecision).toEqual(publishedDiff);
  const finalAsset = await reviewerOps.asset.get({ key: assetKey, asOf });
  expect(finalAsset?.title).toBe("Corrected Laptop");
  expect(finalAsset?.status).toBe("assigned");
  expect(finalAsset?.owner).toEqual(ownerKey);
});

test("drafts.replace corrects submitted fields with live authority and explicit conflict choices", async () => {
  const key = { type: "record_id" as const, value: randomUUID() };
  let canApprove = true;
  const reviewer = createOperations(
    runtime.dataContext({
      actorId: "test-reviewer",
      sourceKind: "human",
      authorize: async (capability) => {
        if (capability === "drafts.approve" && !canApprove)
          throw new Error("approval access removed");
      },
    }),
  );
  await operations.asset.create(
    { title: "Published title", cost: "10", status: "available" },
    { ...options("correct-baseline"), id: key.value },
  );
  const draft = await operations.apply({
    ...options("correct-original"),
    mode: "draft",
    notes: "Original proposal notes",
    writes: [
      operations.asset.writes.update(key.value, {
        title: "Proposed title",
        cost: "20",
        status: "assigned",
      }),
    ],
  });
  await operations.asset.update(key.value, { cost: "12" }, options("correct-concurrent-edit"));
  const input = {
    idempotencyKey: "correct-replacement",
    corrections: [
      {
        modelId: "asset",
        recordId: key.value,
        effectiveStart: asOf,
        values: { title: "Corrected title", cost: null },
      },
    ],
  };
  const stale = await reviewer.drafts.replace(draft.id, input).catch((error: unknown) => error);
  expect(stale).toBeInstanceOf(KernelFailure);
  const conflicts = getDraftCorrectionConflicts(stale);
  expect(conflicts).toEqual([
    {
      modelId: "asset",
      recordId: key.value,
      observedOrder: expect.any(Number),
    },
  ]);
  const resolved = { ...input, resolutions: [{ ...conflicts[0]!, choice: "keep" as const }] };
  canApprove = false;
  await expect(reviewer.drafts.replace(draft.id, resolved)).rejects.toThrow(
    "approval access removed",
  );
  expect((await operations.drafts.list()).some((entry) => entry.id === draft.id)).toBe(true);
  canApprove = true;
  const successor = await reviewer.drafts.replace(draft.id, resolved);
  expect(successor.discarded_change_set_id).toBe(draft.id);
  expect(successor.id).not.toBe(draft.id);
  expect(await reviewer.drafts.replace(draft.id, resolved)).toEqual(successor);

  const { records } = await reviewer.drafts.diff(successor.id);
  const values = Object.fromEntries(
    records[0]!.fields.map((field) => [field.field_id, field.after]),
  );
  expect(values).toMatchObject({
    title: { type: "text", value: "Corrected title" },
    cost: null,
    status: { type: "enum", value: "assigned" },
  });
  expect(await operations.asset.get({ key, asOf })).toMatchObject({
    title: "Published title",
    cost: "12",
    status: "available",
  });
});

test("agent dataContext requires sourceRef at creation and carries it on create, update, delete, and apply with per-call override", async () => {
  expect(() =>
    runtime.dataContext({
      actorId: "triage-agent",
      sourceKind: "agent",
      authorize: async () => {},
    }),
  ).toThrow("Agent data context requires a non-empty sourceRef");

  expect(() =>
    runtime.dataContext({
      actorId: "triage-agent",
      sourceKind: "agent",
      sourceRef: "   ",
      authorize: async () => {},
    }),
  ).toThrow("sourceRef must be a non-empty string");

  expect(() =>
    runtime.dataContext({
      actorId: "reviewer",
      sourceKind: "human",
      sourceRef: "   ",
      authorize: async () => {},
    }),
  ).toThrow("sourceRef must be a non-empty string");

  const reviewerOps = createOperations(
    runtime.dataContext({
      actorId: "reviewer",
      sourceKind: "human",
      authorize: async () => {},
    }),
  );
  const run1 = await reviewerOps.agentRuns.record({
    agentIdentityId: "sync-agent",
    status: "recorded",
  });
  const run2 = await reviewerOps.agentRuns.record({
    agentIdentityId: "sync-agent",
    status: "recorded",
  });

  const agentOps = createOperations(
    runtime.dataContext({
      actorId: "sync-agent",
      sourceKind: "agent",
      sourceRef: run1.run_id,
      authorize: async () => {},
    }),
  );

  // Mainline create, update, delete, and apply all carry the context's sourceRef.
  const uniqueName = `Agent Created ${randomUUID()}`;
  const created = await agentOps.employee.create(
    { name: uniqueName },
    { effectiveStart: asOf, idempotencyKey: `agent-ctx-create-${randomUUID()}` },
  );
  const [createdRow] = await reviewerOps.employee.list({
    asOf,
    where: [{ field: "name", op: "eq", value: uniqueName }],
  });
  expect(createdRow).toBeDefined();
  const createdId = createdRow!.id;
  const updated = await agentOps.employee.update(
    createdId,
    { name: "Agent Updated" },
    { effectiveStart: asOf, idempotencyKey: `agent-ctx-update-${randomUUID()}` },
  );
  const applied = await agentOps.apply({
    writes: [agentOps.employee.writes.update(createdId, { name: "Agent Applied" })],
    effectiveStart: asOf,
    idempotencyKey: `agent-ctx-apply-${randomUUID()}`,
  });
  // Per-call sourceRef in WriteOptions overrides the context's sourceRef.
  const overriddenUpdate = await agentOps.employee.update(
    createdId,
    { name: "Agent Overridden" },
    {
      effectiveStart: asOf,
      idempotencyKey: `agent-ctx-override-${randomUUID()}`,
      sourceRef: run2.run_id,
    },
  );
  const deleted = await agentOps.employee.delete(createdId, {
    effectiveStart: asOf,
    idempotencyKey: `agent-ctx-delete-${randomUUID()}`,
  });

  const changeSetIds = [created.id, updated.id, applied.id, overriddenUpdate.id, deleted.id];
  const verifyPool = new Pool({ connectionString: url.toString(), max: 1 });
  let rows: { rows: { id: number; source_kind: string; source_ref: string | null }[] };
  try {
    rows = await verifyPool.query<{ id: number; source_kind: string; source_ref: string | null }>(
      "select id::int as id, source_kind, source_ref from change_set where id = any($1::bigint[]) order by id",
      [changeSetIds],
    );
  } finally {
    await verifyPool.end();
  }
  const byId = new Map(rows.rows.map((row) => [row.id, row]));
  expect(byId.get(created.id)).toEqual({
    id: created.id,
    source_kind: "agent",
    source_ref: run1.run_id,
  });
  expect(byId.get(updated.id)).toEqual({
    id: updated.id,
    source_kind: "agent",
    source_ref: run1.run_id,
  });
  expect(byId.get(applied.id)).toEqual({
    id: applied.id,
    source_kind: "agent",
    source_ref: run1.run_id,
  });
  expect(byId.get(overriddenUpdate.id)).toEqual({
    id: overriddenUpdate.id,
    source_kind: "agent",
    source_ref: run2.run_id,
  });
  expect(byId.get(deleted.id)).toEqual({
    id: deleted.id,
    source_kind: "agent",
    source_ref: run1.run_id,
  });
});

test("supports isNull boolean value, relation in-filter, and actionable limit/stale-schema errors", async () => {
  const ownerAId = randomUUID();
  const ownerBId = randomUUID();
  const ownerCId = randomUUID();
  const withOwnerAId = randomUUID();
  const withOwnerBId = randomUUID();
  const withOwnerCId = randomUUID();
  const withoutOwnerId = randomUUID();

  await operations.employee.create(
    { name: "Filter owner A" },
    { ...options("filter-owner-a"), id: ownerAId },
  );
  await operations.employee.create(
    { name: "Filter owner B" },
    { ...options("filter-owner-b"), id: ownerBId },
  );
  await operations.employee.create(
    { name: "Filter owner C" },
    { ...options("filter-owner-c"), id: ownerCId },
  );
  await operations.asset.create(
    { title: "With owner A", owner: { type: "record_id", value: ownerAId } },
    { ...options("filter-asset-a"), id: withOwnerAId },
  );
  await operations.asset.create(
    { title: "With owner B", owner: { type: "record_id", value: ownerBId } },
    { ...options("filter-asset-b"), id: withOwnerBId },
  );
  await operations.asset.create(
    { title: "With owner C", owner: { type: "record_id", value: ownerCId } },
    { ...options("filter-asset-c"), id: withOwnerCId },
  );
  await operations.asset.create(
    { title: "Without owner" },
    { ...options("filter-asset-none"), id: withoutOwnerId },
  );

  // isNull omitted and true return unset rows; false returns set rows.
  const unsetDefault = await operations.asset.list({
    asOf,
    where: [
      { field: "id", op: "in", value: [withOwnerAId, withOwnerBId, withoutOwnerId] },
      { field: "owner", op: "isNull" },
    ],
  });
  expect(unsetDefault.map((row) => row.id)).toEqual([withoutOwnerId]);

  const unsetExplicit = await operations.asset.list({
    asOf,
    where: [
      { field: "id", op: "in", value: [withOwnerAId, withOwnerBId, withoutOwnerId] },
      { field: "owner", op: "isNull", value: true },
    ],
  });
  expect(unsetExplicit.map((row) => row.id)).toEqual([withoutOwnerId]);

  const setRows = await operations.asset.list({
    asOf,
    where: [
      { field: "id", op: "in", value: [withOwnerAId, withOwnerBId, withoutOwnerId] },
      { field: "owner", op: "isNull", value: false },
    ],
  });
  expect(setRows.map((row) => row.id).toSorted()).toEqual([withOwnerAId, withOwnerBId].toSorted());

  // Non-boolean value on isNull is rejected.
  await expect(
    operations.asset.list({
      asOf,
      // @ts-expect-error isNull only accepts boolean value.
      where: [{ field: "owner", op: "isNull", value: "false" }],
    }),
  ).rejects.toMatchObject({
    envelope: {
      code: "contract_validation_failed",
      details: [expect.objectContaining({ message: "unsupported query operator or value" })],
    },
  });

  // Single relation op: "in" matches any supplied canonical UUID and excludes null / other rows.
  const byOwnerIn = await operations.asset.list({
    asOf,
    where: [
      {
        field: "id",
        op: "in",
        value: [withOwnerAId, withOwnerBId, withOwnerCId, withoutOwnerId],
      },
      { field: "owner", op: "in", value: [ownerAId, ownerBId] },
    ],
  });
  expect(byOwnerIn.map((row) => row.id).toSorted()).toEqual(
    [withOwnerAId, withOwnerBId].toSorted(),
  );
  await expect(
    operations.asset.list({
      asOf,
      where: [{ field: "owner", op: "in", value: ["not-a-uuid"] }],
    }),
  ).rejects.toMatchObject({
    envelope: {
      code: "contract_validation_failed",
      details: [expect.objectContaining({ message: "expected 1 to 100 canonical record IDs" })],
    },
  });
  await expect(
    operations.asset.list({
      asOf,
      where: [{ field: "owner", op: "in", value: [] }],
    }),
  ).rejects.toMatchObject({
    envelope: {
      code: "contract_validation_failed",
      details: [expect.objectContaining({ message: "expected 1 to 100 canonical record IDs" })],
    },
  });

  // Actionable range errors on history limit, query limit, and query offset.
  await expect(operations.asset.history({ id: withOwnerAId, limit: 500 })).rejects.toThrow(
    "history limit must be an integer between 1 and 100",
  );
  await expect(operations.asset.list({ asOf, limit: 500 })).rejects.toMatchObject({
    envelope: {
      code: "contract_validation_failed",
      details: [
        expect.objectContaining({ message: "query limit must be an integer between 1 and 100" }),
      ],
    },
  });
  await expect(operations.asset.list({ asOf, offset: 20000 })).rejects.toMatchObject({
    envelope: {
      code: "contract_validation_failed",
      details: [
        expect.objectContaining({ message: "query offset must be an integer between 0 and 10000" }),
      ],
    },
  });

  // Stale compiled schema version directs caller to run arrusted migrate on reads and writes.
  const staleContext = runtime.dataContext({
    actorId: "test-reviewer",
    sourceKind: "human",
    authorize: async () => {},
  });
  const staleOps = createDataClient(
    { ...definition, schemaVersion: "unmigrated-v999" },
    staleContext,
  );
  await expect(staleOps.asset!.list({ asOf })).rejects.toMatchObject({
    envelope: {
      code: "schema_drift",
      details: [
        expect.objectContaining({
          message:
            "compiled schema does not match this database; run arrusted migrate (or deploy the current release if the database is newer)",
        }),
      ],
    },
  });
  await expect(staleOps.asset!.create({ title: "Stale" }, options("stale-v999"))).rejects.toThrow(
    "run arrusted migrate",
  );
});

test("listAll paginates past 100 rows in one repeatable-read snapshot and rejects overflow", async () => {
  const prefix = `listall-${randomUUID().slice(0, 8)}`;
  const creates = Array.from({ length: 135 }, (_, i) =>
    operations.asset.writes.create({
      title: `${prefix}-${String(i).padStart(3, "0")}`,
      // Title is unique, so the schema uses its first non-unique text field for labels.
      customSerial: `Serial ${i}`,
      cost: String(i),
    }),
  );
  await operations.apply({
    ...options(`${prefix}-seed`),
    writes: creates,
  });

  const rows = await operations.asset.listAll({
    asOf,
    where: [{ field: "title", op: "contains", value: prefix }],
    orderBy: [{ field: "title", direction: "asc" }],
    select: ["id", "title", "cost"] as const,
  });
  expect(rows).toHaveLength(135);
  expect(rows[0]?.title).toBe(`${prefix}-000`);
  expect(rows[134]?.title).toBe(`${prefix}-134`);

  const ids = rows.map((row) => row.id);
  const labels = await operations.asset.labels({ asOf, ids: [...ids, ids[0]!, randomUUID()] });
  expect(labels.size).toBe(135);
  rows.forEach((row, index) => expect(labels.get(row.id)).toBe(`Serial ${index}`));
  expect(await operations.asset.labels({ asOf: "2026-09-14", ids })).toEqual(new Map());
  expect(await operations.asset.labels({ asOf, ids: [] })).toEqual(new Map());

  await expect(
    operations.asset.listAll({
      asOf,
      where: [{ field: "title", op: "contains", value: prefix }],
      maxRows: 120,
    }),
  ).rejects.toThrow("listAll exceeded maxRows (120)");

  await expect(
    operations.asset.listAll({
      asOf,
      where: [{ field: "title", op: "contains", value: prefix }],
      maxRows: 50,
    }),
  ).rejects.toThrow("listAll exceeded maxRows (50)");

  const exact = await operations.asset.listAll({
    asOf,
    where: [{ field: "title", op: "contains", value: prefix }],
    maxRows: 135,
  });
  expect(exact).toHaveLength(135);

  await expect(
    operations.asset.listAll({
      asOf,
      // @ts-expect-error listAll rejects limit at runtime too.
      limit: 10,
    }),
  ).rejects.toThrow("unknown input limit");
  await expect(
    operations.asset.listAll({
      asOf,
      // @ts-expect-error listAll rejects offset at runtime too.
      offset: 0,
    }),
  ).rejects.toThrow("unknown input offset");

  await expect(
    operations.asset.listAll({
      asOf,
      where: [{ field: "title", op: "contains", value: prefix }],
      maxRows: 100,
    }),
  ).rejects.toThrow("listAll exceeded maxRows (100)");

  await expect(
    operations.asset.listAll({
      asOf,
      // @ts-expect-error listAll rejects null maxRows at runtime too.
      maxRows: null,
    }),
  ).rejects.toThrow("listAll maxRows must be an integer between 1 and 10000");

  const context = runtime.dataContext({
    actorId: "test-reviewer",
    sourceKind: "human",
    authorize: async () => {},
  });
  const scopedOps = createOperations(context);
  const insideRequestTx = await context.requestTransaction(async () => {
    await scopedOps.asset.create(
      { title: `${prefix}-in-tx-create`, cost: "1" },
      options(`${prefix}-in-tx-create`),
    );
    return await scopedOps.asset.listAll({
      asOf,
      where: [{ field: "title", op: "contains", value: prefix }],
    });
  });
  expect(insideRequestTx).toHaveLength(136);
  expect(insideRequestTx.some((row) => row.title === `${prefix}-in-tx-create`)).toBe(true);

  await expect(
    context.requestTransaction(() =>
      context.readSnapshot!(async () => {
        return await scopedOps.asset.create(
          { title: `${prefix}-must-not-write`, cost: "1" },
          options(`${prefix}-must-not-write`),
        );
      }),
    ),
  ).rejects.toThrow("Read snapshot cannot run inside an active read-committed transaction");

  // Receiver-dependent custom DataContexts must preserve `this` on both readSnapshot and transaction.
  const receiverSnapshotOps = createOperations({
    scope: context.scope,
    authorize: context.authorize,
    marker: "snapshot-receiver",
    transaction: context.transaction,
    readSnapshot<T>(this: { marker: string }, run: (session: DataSession) => Promise<T>) {
      expect(this.marker).toBe("snapshot-receiver");
      return context.readSnapshot!(run);
    },
  } as DataContext);
  expect(
    await receiverSnapshotOps.asset.listAll({
      asOf,
      where: [{ field: "title", op: "contains", value: prefix }],
    }),
  ).toHaveLength(136);

  const noSnapshotOps = createOperations({
    scope: context.scope,
    authorize: context.authorize,
    marker: "tx-receiver",
    transaction<T>(this: { marker: string }, run: (session: DataSession) => Promise<T>) {
      expect(this.marker).toBe("tx-receiver");
      return context.transaction(run);
    },
  } as DataContext);
  const fallbackRows = await noSnapshotOps.asset.listAll({
    asOf,
    where: [{ field: "title", op: "contains", value: prefix }],
  });
  expect(fallbackRows).toHaveLength(136);

  const pendingDraft = await scopedOps.apply({
    ...options(`${prefix}-draft-check`),
    mode: "draft",
    writes: [scopedOps.asset.writes.create({ title: `${prefix}-draft-check`, cost: "1" })],
  });
  await expect(
    context.readSnapshot!(async () => {
      return await scopedOps.asset.create(
        { title: `${prefix}-forbidden-write`, cost: "1" },
        options(`${prefix}-forbidden-write`),
      );
    }),
  ).rejects.toThrow("Repeatable-read snapshot rejects write operations");
  await expect(
    context.readSnapshot!(async () => {
      return await scopedOps.drafts.approve(pendingDraft.id);
    }),
  ).rejects.toThrow("Repeatable-read snapshot rejects write operations");

  const repeatableRows = await context.readSnapshot!(() =>
    scopedOps.asset.listAll({
      asOf,
      where: [{ field: "title", op: "contains", value: prefix }],
      orderBy: [{ field: "title", direction: "asc" }],
    }),
  );
  expect(repeatableRows).toHaveLength(136);

  // Two-connection snapshot test: an insert-only concurrent write committed before the page
  // boundary between page 1 and page 2 shifts offsets under READ COMMITTED, so listAll must
  // return the exact pre-insert 136 rows with zero duplicates and without the inserted row.
  const writerOps = createOperations(
    runtime.dataContext({
      actorId: "test-reviewer",
      sourceKind: "human",
      authorize: async () => {},
    }),
  );
  let mutatedBetweenPages = false;
  const interleavedOps = createOperations({
    scope: context.scope,
    authorize: context.authorize,
    transaction: context.transaction,
    readSnapshot: (run) =>
      context.readSnapshot!(async (session) =>
        run({
          ...session,
          call: async (operation, payload) => {
            const response = await session.call(operation, payload);
            if (!mutatedBetweenPages && operation === "kernel_data_query" && payload.offset === 0) {
              mutatedBetweenPages = true;
              await writerOps.asset.create(
                { title: `${prefix}-000-concurrent-insert`, cost: "999" },
                options(`${prefix}-concurrent-insert`),
              );
            }
            return response;
          },
        }),
      ),
  });
  const snapshotRows = await interleavedOps.asset.listAll({
    asOf,
    where: [{ field: "title", op: "contains", value: prefix }],
    orderBy: [{ field: "title", direction: "asc" }],
    select: ["id", "title", "cost"] as const,
  });
  expect(mutatedBetweenPages).toBe(true);
  expect(snapshotRows).toHaveLength(136);
  expect(snapshotRows.map((row) => row.id)).toEqual(
    insideRequestTx
      .slice()
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((row) => row.id),
  );
  expect(snapshotRows.some((row) => row.title === `${prefix}-000-concurrent-insert`)).toBe(false);
});

test("empty update rejects via the kernel with empty_values and maps in toFormError", async () => {
  const err = await operations.asset
    .update("00000000-0000-0000-0000-000000000001", {}, options(`empty-update-${randomUUID()}`))
    .catch((error: unknown) => error);
  expect(err).toBeInstanceOf(KernelFailure);
  expect((err as KernelFailure).envelope.code).toBe("contract_validation_failed");
  expect((err as KernelFailure).envelope.details?.[0]?.code).toBe("empty_values");
  expect(operations.asset.toFormError(err, { fields: ["title", "cost"] as const })).toEqual({
    ok: false,
    code: "invalid_input",
    message: "Nothing to change",
    fieldErrors: {},
  });
});

test("update translates null to clear on optional non-json fields while preserving json null", async () => {
  const employeeId = randomUUID();
  const assetId = randomUUID();
  const categoryId = randomUUID();
  await operations.apply({
    ...options(`null-shorthand-seed-${assetId}`),
    writes: [
      operations.employee.writes.create({ name: "Null Owner" }, { id: employeeId }),
      operations.asset.writes.create(
        {
          title: `Null Shorthand ${assetId}`,
          cost: "100",
          owner: { type: "record_id", value: employeeId },
          customCustodian: { type: "record_id", value: employeeId },
          attributes: { tier: "gold" },
        },
        { id: assetId },
      ),
      operations.category.writes.create(
        { name: `Null Cat ${categoryId}`, relatedAssets: [{ type: "record_id", value: assetId }] },
        { id: categoryId },
      ),
    ],
  });

  await operations.asset.update(
    assetId,
    { cost: null, owner: null, customCustodian: null, attributes: null },
    { ...options(`null-shorthand-clear-${assetId}`), clear: ["cost"] },
  );
  await operations.category.update(
    categoryId,
    { relatedAssets: null },
    options(`null-shorthand-many-${categoryId}`),
  );

  const updated = await operations.asset.get({ key: { type: "record_id", value: assetId }, asOf });
  expect(updated).toMatchObject({
    cost: null,
    owner: null,
    customCustodian: null,
    attributes: null,
  });
  const history = await operations.asset.history({ id: assetId, asOf });
  const attrsEvents = history
    .filter((entry) => entry.field_id === "attributes")
    .map((entry) => entry.value);
  expect(attrsEvents).toEqual([
    { type: "json", value: { tier: "gold" } },
    { type: "json", value: null },
  ]);

  const updatedCat = await operations.category.get({
    key: { type: "record_id", value: categoryId },
    asOf,
  });
  expect(updatedCat?.relatedAssets).toEqual([]);

  // Explicit clear on a json field remains distinct from literal JSON null.
  await operations.asset.update(
    assetId,
    {},
    { ...options(`null-shorthand-json-clear-${assetId}`), clear: ["attributes"] },
  );
  const afterClear = await operations.asset.history({ id: assetId, asOf });
  const clearedAttrsEvents = afterClear
    .filter((entry) => entry.field_id === "attributes")
    .map((entry) => entry.value);
  expect(clearedAttrsEvents).toEqual([
    { type: "json", value: { tier: "gold" } },
    { type: "json", value: null },
    null,
  ]);

  await expect(
    operations.asset.update(
      assetId,
      // @ts-expect-error Required field cannot be cleared with null.
      { title: null },
      options(`null-shorthand-required-${assetId}`),
    ),
  ).rejects.toThrow("field cannot be cleared: title");
});

test("drafts.diff exposes proposed fields and stale approve feeds getDraftCorrectionConflicts into replace", async () => {
  const assetId = randomUUID();
  await operations.asset.create(
    { title: `Proposed Init ${assetId}`, cost: "10", status: "available" },
    { ...options(`proposed-init-${assetId}`), id: assetId },
  );
  const draft = await operations.apply({
    ...options(`proposed-draft-${assetId}`),
    mode: "draft",
    writes: [
      operations.asset.writes.update(assetId, {
        title: `Proposed Title ${assetId}`,
        cost: "20",
      }),
    ],
  });
  // Concurrent mainline edit changes status (untouched by draft) and matches title (touched by draft).
  await operations.asset.update(
    assetId,
    { title: `Proposed Title ${assetId}`, status: "assigned" },
    options(`proposed-concurrent-${assetId}`),
  );

  const plainDiff = await operations.drafts.diff(draft.id);
  const plainByField = new Map(plainDiff.records[0]!.fields.map((f) => [f.field_id, f]));
  expect(plainByField.get("title")).toBeUndefined();
  expect(plainByField.get("status")?.proposed).toBeUndefined();
  expect(plainByField.get("cost")?.proposed).toBeUndefined();

  const proposedDiff = await operations.drafts.diff(draft.id, { includeProposedFields: true });
  const proposedByField = new Map(proposedDiff.records[0]!.fields.map((f) => [f.field_id, f]));
  expect(proposedByField.get("title")?.proposed).toBe(true);
  expect(proposedByField.get("cost")?.proposed).toBe(true);
  expect(proposedByField.get("status")?.proposed).toBeUndefined();

  const approveErr = await operations.drafts.approve(draft.id).catch((error: unknown) => error);
  expect(approveErr).toBeInstanceOf(KernelFailure);
  const conflicts = getDraftCorrectionConflicts(approveErr);
  expect(conflicts).toEqual([
    {
      modelId: "asset",
      recordId: assetId,
      observedOrder: expect.any(Number),
    },
  ]);

  const replacement = await operations.drafts.replace(draft.id, {
    idempotencyKey: `proposed-rebase-${assetId}`,
    corrections: [],
    resolutions: conflicts.map((c) => ({ ...c, choice: "keep" as const })),
  });
  await operations.drafts.approve(replacement.id);
  const final = await operations.asset.get({ key: { type: "record_id", value: assetId }, asOf });
  expect(final).toMatchObject({
    title: `Proposed Title ${assetId}`,
    cost: "20",
    status: "assigned",
  });
});

test("rebuilt writes.create reports record_key mismatch on retry while explicit id or reused DataWrite replays", async () => {
  const key = `retry-create-${randomUUID()}`;
  const secretTitle = `Confidential ${randomUUID()}`;
  const rebuilt = () =>
    operations.apply({
      effectiveStart: asOf,
      idempotencyKey: key,
      writes: [operations.asset.writes.create({ title: secretTitle })],
    });
  await rebuilt();
  const conflict = await rebuilt().catch((error: unknown) => error);
  expect(conflict).toBeInstanceOf(KernelFailure);
  expect((conflict as KernelFailure).envelope.code).toBe("idempotency_conflict");
  expect((conflict as KernelFailure).message).toContain("`record_key`");
  expect((conflict as KernelFailure).message).not.toContain(secretTitle);

  const stableKey = `retry-create-stable-${randomUUID()}`;
  const explicitId = randomUUID();
  const first = await operations.apply({
    effectiveStart: asOf,
    idempotencyKey: stableKey,
    writes: [operations.asset.writes.create({ title: `Stable ${explicitId}` }, { id: explicitId })],
  });
  const second = await operations.apply({
    effectiveStart: asOf,
    idempotencyKey: stableKey,
    writes: [operations.asset.writes.create({ title: `Stable ${explicitId}` }, { id: explicitId })],
  });
  expect(second).toEqual(first);

  const reusedWrite = operations.asset.writes.create({ title: `Reused ${randomUUID()}` });
  const reusedKey = `retry-create-reused-${randomUUID()}`;
  const firstReused = await operations.apply({
    effectiveStart: asOf,
    idempotencyKey: reusedKey,
    writes: [reusedWrite],
  });
  const secondReused = await operations.apply({
    effectiveStart: asOf,
    idempotencyKey: reusedKey,
    writes: [reusedWrite],
  });
  expect(secondReused).toEqual(firstReused);
});

test("recentActivity finds one agent run behind 100 newer changes", async () => {
  const reviewer = createOperations(
    runtime.dataContext({
      actorId: "reviewer",
      sourceKind: "human",
      authorize: async () => {},
    }),
  );
  const run = await reviewer.agentRuns.record({ agentIdentityId: "sync-agent" });
  const agent = createOperations(
    runtime.dataContext({
      actorId: "sync-agent",
      sourceKind: "agent",
      sourceRef: run.run_id,
      authorize: async () => {},
    }),
  );
  const first = await agent.employee.create({ name: "Earlier run" }, options(randomUUID()));
  const later = await reviewer.agentRuns.record({ agentIdentityId: "sync-agent" });
  for (let i = 0; i < 100; i++) {
    await agent.employee.create(
      { name: `Later run ${i}` },
      { ...options(randomUUID()), sourceRef: later.run_id },
    );
  }
  const filter = { sourceKinds: ["agent"], sourceRef: run.run_id };
  const recent = await reviewer.drafts.recentActivity({ sourceKinds: ["agent"], limit: 100 });
  expect(recent).toHaveLength(100);
  expect(recent.every((entry) => entry.source_ref === later.run_id)).toBe(true);
  expect(await reviewer.drafts.recentActivity({ ...filter, limit: 1 })).toMatchObject([
    { change_set_id: first.id, source_ref: run.run_id },
  ]);
  expect(await reviewer.drafts.recentActivity({ ...filter, sourceKinds: ["human"] })).toEqual([]);
  expect(await reviewer.drafts.recentActivity({ ...filter, modelId: "asset" })).toEqual([]);
  expect(await reviewer.drafts.recentActivity({ ...filter, statuses: ["draft"] })).toEqual([]);
  await expect(reviewer.drafts.recentActivity({ sourceRef: " " })).rejects.toThrow("sourceRef");
}, 30_000);

test("field history changes preserve the author through 101 unrelated updates and a backfill", async () => {
  const first = await operations.asset.create(
    { title: "History bicycle", cost: "125" },
    { ...options("bike-opening"), sourceRef: "receipt-1" },
  );
  const [bike] = await operations.asset.list({
    asOf,
    where: [{ field: "title", op: "eq", value: "History bicycle" }],
  });
  const id = bike!.id;
  const other = createOperations(
    runtime.dataContext({ actorId: "test", sourceKind: "human", authorize: async () => {} }),
  );
  const later = "2026-11-01";
  for (let i = 0; i < 101; i++)
    await other.asset.update(
      id,
      { title: "Updated bicycle " + i },
      { effectiveStart: later, idempotencyKey: "bike-title-" + i },
    );
  const read = (date: string, limit = 1) =>
    other.asset.fieldHistory({ id, field: "cost", asOf: date, limit });
  const original = await read(later);
  expect(original.incomplete).toBe(false);
  expect(original.changes).toEqual([original.origin]);
  expect(original.origin).toMatchObject({
    change_set_id: first.id,
    actor_id: "test-reviewer",
    source_ref: "receipt-1",
    value: { value: "125" },
    previous_value: null,
  });
  const retro = await other.asset.update(
    id,
    { cost: "135" },
    { effectiveStart: "2026-10-01", idempotencyKey: "bike-retro" },
  );
  const october = await read("2026-10-10");
  expect(october.origin).toMatchObject({
    change_set_id: retro.id,
    previous_value: { value: "125" },
    value: { value: "135" },
    actor_id: "test",
  });
  expect(october.origin!.applied_order).toBeGreaterThan(original.origin!.applied_order);
  expect(october.incomplete).toBe(true);
  const november = await read(later, 5);
  expect(november.changes.map((c) => c.change_set_id)).toEqual([retro.id, first.id]);
  expect(november.origin?.change_set_id).toBe(first.id);
  expect((await read(asOf)).incomplete).toBe(false);
  const clear = await other.asset.update(
    id,
    { cost: null },
    { effectiveStart: later, idempotencyKey: "bike-clear" },
  );
  expect((await read(later)).origin).toMatchObject({
    change_set_id: clear.id,
    previous_value: { value: "125" },
    value: null,
  });
  await operations.drafts.revert(clear.id, {
    idempotencyKey: "bike-undo",
    notes: "Correct the price",
  });
  const reversed = await read(later);
  expect(reversed.changes[0]).toMatchObject({ change_set_id: clear.id, stage: "reverted" });
  expect(reversed.origin?.change_set_id).toBe(first.id);
  await other.asset.update(
    id,
    { cost: "144" },
    { effectiveStart: later, idempotencyKey: "bike-new-price" },
  );
  expect((await read(later)).origin).toMatchObject({
    previous_value: { value: "125" },
    value: { value: "144" },
  });
}, 30000);

test("field history changes order a reverted edit and deletion before the next same-day edit", async () => {
  const initial = await operations.asset.create(
    { title: "Small run", cost: "125" },
    options("mixed-initial"),
  );
  const [row] = await operations.asset.list({
    asOf,
    where: [{ field: "title", op: "eq", value: "Small run" }],
  });
  const id = row!.id;
  const mixed = await operations.apply({
    ...options("mixed-write"),
    writes: [
      operations.asset.writes.update(id, { cost: "135" }),
      operations.asset.writes.delete(id),
    ],
  });
  const read = async () =>
    await operations.asset.fieldHistory({ id, field: "cost", asOf, limit: 1 });
  expect((await read()).origin).toBeNull();
  await operations.drafts.revert(mixed.id, { idempotencyKey: "unmixed", notes: "Restore" });
  expect((await read()).origin?.change_set_id).toBe(initial.id);
  const last = await operations.asset.update(id, { cost: "150" }, options("last-write"));
  const h = await read();
  expect(h.origin?.change_set_id).toBe(last.id);
  expect(h.changes[0]?.change_set_id).toBe(last.id);
});

test("field history changes reject an empty date before querying", async () => {
  const reader = withKernelResponses({});
  const input = { id: randomUUID(), asOf: "" };
  await expect(reader.asset.history(input)).rejects.toThrow("expected calendar date");
  await expect(reader.asset.fieldHistory({ ...input, field: "cost" })).rejects.toThrow(
    "expected calendar date",
  );
});

test("field history changes do not credit a missing relation list to the record creator", async () => {
  const product = operations.asset.writes.create({ title: "Sample" });
  const group = operations.category.writes.create({ name: "Unassigned" });
  await operations.apply({ ...options("unassigned"), writes: [product, group] });
  const id = group.recordId;
  const read = () => operations.category.fieldHistory({ id, field: "relatedAssets", asOf });
  expect(await read()).toEqual({ origin: null, changes: [], incomplete: false });
  const assigned = await operations.category.update(
    id,
    { relatedAssets: [{ type: "record_id", value: product.recordId }] },
    options("assign"),
  );
  const cleared = await operations.category.update(id, { relatedAssets: null }, options("unlink"));
  const empty = { type: "relation_list", value: [] };
  const result = await read();
  expect(result.changes.map((change) => change.change_set_id)).toEqual([cleared.id, assigned.id]);
  expect(result.changes[1]?.previous_value).toEqual(empty);
  expect(result.origin).toMatchObject({ value: empty, previous_value: result.changes[1]?.value });
});

test("a PDF reference and Markdown round trip through a reviewed draft, replacement and clear", async () => {
  const attachment = {
    key: "invoice/1",
    filename: "first.pdf",
    sizeBytes: 120,
    sha256: "a".repeat(64),
  };
  await expect(
    operations.asset.create(
      { title: "Bad", attachment: { ...attachment, key: "\ufeff\u00a0" } },
      options("blank-document-key"),
    ),
  ).rejects.toThrow(/attachment/);
  const body = "**Ordered**\n\n- Red\n- Blue";
  const create = operations.asset.writes.create({ title: "Document proof", attachment, body });
  const draft = await operations.apply({
    ...options("doc-draft"),
    mode: "draft",
    writes: [create],
  });
  const diff = await operations.drafts.diff(draft.id);
  expect(JSON.stringify(diff)).toContain("first.pdf");
  await operations.drafts.approve(draft.id);
  const key = { type: "record_id" as const, value: create.recordId };
  const original = await operations.asset.get({ key, asOf });
  expect(original?.attachment?.filename).toBe("first.pdf");
  expect(original?.body).toBe(body);
  const next = { ...attachment, key: "invoice/2", filename: "second.pdf", sha256: "b".repeat(64) };
  const tomorrow = "2026-10-01";
  await operations.asset.update(
    create.recordId,
    { attachment: next },
    { ...options("doc-replace"), effectiveStart: tomorrow },
  );
  expect((await operations.asset.get({ key, asOf: tomorrow }))?.attachment).toEqual(next);
  expect((await operations.asset.get({ key, asOf }))?.attachment).toEqual(attachment);
  await operations.asset.update(
    create.recordId,
    { attachment: null },
    { ...options("doc-remove"), effectiveStart: "2026-10-02" },
  );
  expect((await operations.asset.get({ key, asOf: "2026-10-02" }))?.attachment).toBeNull();
  const history = await operations.asset.history({ id: create.recordId });
  expect(JSON.stringify(history)).toContain("second.pdf");
  expect(JSON.stringify(history)).toContain("first.pdf");
  await expect(
    operations.asset.create(
      { title: "Invalid PDF", attachment: { ...attachment, sizeBytes: 0 } },
      options("invalid-document"),
    ),
  ).rejects.toThrow(/attachment/);
});
