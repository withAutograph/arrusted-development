import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { rewriteRuntimeImports } from "../../../generated-app-runtime/compile-schema";
import type { DataDefinition } from "../../../generated-app-runtime/data";
import { KernelFailure } from "../../../generated-app-runtime/postgres";
import type { GeneratedAppRuntime } from "../../../generated-app-runtime/server";
import { runCoreCli } from "../src/cli";
import { nextAppConfig } from "../src/next";
import { createAppRoutes, gridSchema, toVisibleRecord } from "../src/routes";

const sampleDefinition: DataDefinition = {
  formatVersion: 1,
  schemaVersion: "0.1.0-alpha.1+deadbeef",
  capabilities: { versionPreconditions: true, authorization: true },
  models: [
    {
      id: "company",
      name: "company",
      label: "Company",
      fields: [
        { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
        {
          id: "domain",
          name: "domain",
          label: "Domain",
          type: "text",
          required: false,
          readOnly: false,
        },
        {
          id: "legacy_code",
          name: "legacyCode",
          label: "Legacy",
          type: "text",
          required: false,
          readOnly: false,
          lifecycle: "retired",
        },
      ],
      relations: [],
    },
    {
      id: "company_financials",
      name: "companyFinancials",
      label: "Company Financials",
      fields: [
        {
          id: "arr_usd",
          name: "arrUsd",
          label: "ARR (USD)",
          type: "number",
          required: true,
          readOnly: false,
        },
      ],
      relations: [],
    },
  ],
};

const sampleGrants = [
  {
    role: "crm_user",
    model: "company",
    operations: ["read", "create", "update"],
    read_fields: ["$id", "$version", "name", "domain"],
    write_fields: ["name", "domain"],
  },
] as const;

describe("createAppRoutes & gridSchema", () => {
  test("gridSchema filters models and retired fields by role grants", () => {
    const schema = gridSchema(sampleDefinition, {
      appId: "acme",
      customerId: "acme",
      role: "crm_user",
      grants: sampleGrants,
    });
    expect(schema.models.map((m) => m.id)).toEqual(["company"]);
    expect(schema.models[0]?.fields.map((f) => f.id)).toEqual(["name", "domain"]);
  });

  test("toVisibleRecord encodes decoded ModelRecord fields into tagged FieldValues", () => {
    const record = toVisibleRecord(
      sampleDefinition,
      sampleDefinition.models[0]!,
      {
        id: "11111111-1111-4111-8111-111111111111",
        $version: "22222222-2222-4222-8222-222222222222",
        effectiveStart: "2026-11-27",
        name: "Acme Corp",
        domain: null,
      },
      "2026-11-27",
    );
    expect(record).toEqual({
      record_id: "11111111-1111-4111-8111-111111111111",
      version_id: "22222222-2222-4222-8222-222222222222",
      effective_start: "2026-11-27",
      values: {
        name: { type: "text", value: "Acme Corp" },
      },
      custom_fields: [],
    });
  });

  test("routes enforce session auth, role-scoped reads, and trusted human mainline apply", async () => {
    const calls: Array<{ op: string; input: Record<string, unknown> }> = [];
    const runtime: GeneratedAppRuntime = {
      appId: "acme",
      customerId: "acme",
      operations: {} as GeneratedAppRuntime["operations"],
      verifyRelease: () => {},
      close: async () => {},
      dataContext: ({ actorId, sourceKind }) => ({
        scope: { appId: "acme", customerId: "acme" },
        authorize: async () => {},
        requestTransaction: async (run) => run(),
        transaction: async (run) =>
          run({
            actorId,
            sourceKind,
            lockSchemaActivation: async () => {},
            call: async (op, input) => {
              if (op === "kernel_read_actor_binding") return { role: input.role, active: true };
              calls.push({ op, input });
              if (op === "kernel_data_query") {
                return [
                  {
                    record_id: "11111111-1111-4111-8111-111111111111",
                    version_id: "22222222-2222-4222-8222-222222222222",
                    values: { name: { type: "text", value: "Acme" } },
                  },
                ];
              }
              if (op === "kernel_apply_change_set") {
                return {
                  change_set_id: 7,
                  mode: "mainline",
                  status: "applied",
                  replayed: false,
                  applied_version_ids: ["33333333-3333-4333-8333-333333333333"],
                };
              }
              throw new KernelFailure({
                code: "bad_request",
                message: "unexpected op",
                details: [],
              });
            },
          }),
      }),
    };

    const routes = createAppRoutes({
      runtime,
      definition: sampleDefinition,
      role: "crm_user",
      grants: sampleGrants,
      session: async (headers) => {
        if (headers.get("x-test-user") !== "alice") {
          throw Object.assign(new Error("Sign in required"), {
            status: 401,
            code: "auth_required",
          });
        }
        return { actorId: "actor-alice", customerId: "acme" };
      },
    });

    const unauth = await routes.schemaActiveGET(new Request("http://localhost/api/schema/active"));
    expect(unauth.status).toBe(401);

    const denied = await routes.recordsGET(
      new Request("http://localhost/api/records?model_id=company_financials&as_of=2026-11-27", {
        headers: { "x-test-user": "alice" },
      }),
    );
    expect(denied.status).toBe(403);

    const okRecords = await routes.recordsGET(
      new Request("http://localhost/api/records?model_id=company&as_of=2026-11-27", {
        headers: { "x-test-user": "alice" },
      }),
    );
    expect(okRecords.status).toBe(200);
    const recordsBody = await okRecords.json();
    expect(recordsBody).toHaveLength(1);
    expect(calls[0]?.input.select).toEqual(["$id", "$version", "name", "domain"]);

    const nullWriteRes = await routes.applyPOST(
      new Request("http://localhost/api/apply", {
        method: "POST",
        headers: { "x-test-user": "alice", "content-type": "application/json" },
        body: JSON.stringify({ idempotency_key: "idem-null", writes: [null] }),
      }),
    );
    expect(nullWriteRes.status).toBe(400);

    const draftModeRes = await routes.applyPOST(
      new Request("http://localhost/api/apply", {
        method: "POST",
        headers: { "x-test-user": "alice", "content-type": "application/json" },
        body: JSON.stringify({
          mode: "draft",
          idempotency_key: "idem-draft",
          writes: [
            {
              model_id: "company",
              effective_start: "2026-11-27",
              values: { name: { type: "text", value: "Draft Attempt" } },
            },
          ],
        }),
      }),
    );
    expect(draftModeRes.status).toBe(400);
    expect(await draftModeRes.json()).toMatchObject({ code: "unsupported_capability" });

    const crossOriginRes = await routes.applyPOST(
      new Request("http://localhost/api/apply", {
        method: "POST",
        headers: {
          "x-test-user": "alice",
          "content-type": "application/json",
          origin: "https://evil.example",
        },
        body: JSON.stringify({
          idempotency_key: "idem-csrf",
          writes: [
            {
              model_id: "company",
              effective_start: "2026-11-27",
              values: { name: { type: "text", value: "CSRF Attempt" } },
            },
          ],
        }),
      }),
    );
    expect(crossOriginRes.status).toBe(403);

    const missingOriginCookieRes = await routes.applyPOST(
      new Request("http://localhost/api/apply", {
        method: "POST",
        headers: {
          "x-test-user": "alice",
          "content-type": "application/json",
          cookie: "better-auth.session_token=abc",
        },
        body: JSON.stringify({
          idempotency_key: "idem-cookie-no-origin",
          writes: [
            {
              model_id: "company",
              effective_start: "2026-11-27",
              values: { name: { type: "text", value: "Missing Origin" } },
            },
          ],
        }),
      }),
    );
    expect(missingOriginCookieRes.status).toBe(403);

    const applyRes = await routes.applyPOST(
      new Request("http://localhost/api/apply", {
        method: "POST",
        headers: {
          "x-test-user": "alice",
          "content-type": "application/json",
          cookie: "better-auth.session_token=abc",
          origin: "http://localhost",
        },
        body: JSON.stringify({
          app_id: "spoofed",
          customer_id: "spoofed",
          actor_id: "spoofed",
          source_kind: "agent",
          change_type_id: "undeclared_client_default",
          idempotency_key: "idem-1",
          writes: [
            {
              model_id: "company",
              effective_start: "2026-11-27",
              values: { name: { type: "text", value: "Beta Inc" } },
            },
          ],
        }),
      }),
    );
    expect(applyRes.status).toBe(200);
    const applyCall = calls.find((c) => c.op === "kernel_apply_change_set");
    expect(applyCall?.input).toMatchObject({
      actor_id: "actor-alice",
      source_kind: "human",
      mode: "mainline",
      idempotency_key: "idem-1",
    });
    expect(applyCall?.input).not.toHaveProperty("change_type_id");
    const submittedWrites = applyCall?.input.writes as Array<{ new_record_id?: string }>;
    expect(submittedWrites[0]?.new_record_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  });

  test("loads grants from app-artifact.json extras.authorization_policy.grants", async () => {
    const tmpRelease = mkdtempSync(path.join(tmpdir(), "routes-artifact-test-"));
    try {
      writeFileSync(
        path.join(tmpRelease, "app-artifact.json"),
        JSON.stringify({
          schema: { change_types: [{ id: "declared_change", label: "Declared" }] },
          extras: { authorization_policy: { grants: sampleGrants } },
        }),
      );
      const runtime: GeneratedAppRuntime = {
        appId: "acme",
        customerId: "acme",
        operations: {} as GeneratedAppRuntime["operations"],
        verifyRelease: () => {},
        close: async () => {},
        dataContext: () => ({
          scope: { appId: "acme", customerId: "acme" },
          authorize: async () => {},
          requestTransaction: async (run) => run(),
          transaction: async (run) =>
            run({
              actorId: "actor-1",
              sourceKind: "human",
              call: async (op, input) => {
                if (op === "kernel_read_actor_binding") return { role: input.role, active: true };
                throw new Error("should not query an unauthorized model");
              },
            }),
        }),
      };
      const routes = createAppRoutes({
        runtime,
        definition: sampleDefinition,
        releaseDirectory: tmpRelease,
        role: "crm_user",
        session: async () => ({ actorId: "actor-1", customerId: "acme" }),
      });

      const schemaRes = await routes.schemaActiveGET(
        new Request("http://localhost/api/schema/active"),
      );
      const { schema } = (await schemaRes.json()) as {
        schema: { models: Array<{ id: string }>; change_types: Array<{ id: string }> };
      };
      expect(schema.models.map((m) => m.id)).toEqual(["company"]);
      expect(schema.change_types.map((c) => c.id)).toEqual(["declared_change"]);

      const deniedRes = await routes.recordsGET(
        new Request("http://localhost/api/records?model_id=company_financials&as_of=2026-11-27"),
      );
      expect(deniedRes.status).toBe(403);
    } finally {
      rmSync(tmpRelease, { recursive: true, force: true });
    }
  });

  test("schema and records follow current roles unless a page names a narrower role", async () => {
    const active = new Set(["names", "domains"]);
    const selects: unknown[] = [];
    const runtime: GeneratedAppRuntime = {
      appId: "acme",
      customerId: "acme",
      operations: {} as GeneratedAppRuntime["operations"],
      verifyRelease: () => {},
      close: async () => {},
      dataContext: ({ actorId, sourceKind }) => ({
        scope: { appId: "acme", customerId: "acme" },
        authorize: async () => {},
        requestTransaction: async (run) => run(),
        transaction: async (run) =>
          run({
            actorId,
            sourceKind,
            call: async (op, input) => {
              if (op === "kernel_read_actor_binding") {
                return { role: input.role, active: active.has(String(input.role)) };
              }
              if (op !== "kernel_data_query") throw new Error("Unexpected operation");
              selects.push(input.select);
              return [];
            },
          }),
      }),
    };
    const config = {
      runtime,
      definition: sampleDefinition,
      grants: [
        { role: "names", model: "company", operations: ["read"], read_fields: ["$id", "name"] },
        { role: "domains", model: "company", operations: ["read"], read_fields: ["$id", "domain"] },
      ],
      session: async () => ({ actorId: "actor-1", customerId: "acme" }),
    };
    const verify = async (routes: ReturnType<typeof createAppRoutes>, fields: string[]) => {
      const schema = await routes.schemaActiveGET(
        new Request("http://localhost/api/schema/active"),
      );
      expect(schema.status).toBe(200);
      expect(
        (await schema.json()).schema.models[0].fields.map((field: { id: string }) => field.id),
      ).toEqual(fields);
      const records = await routes.recordsGET(
        new Request("http://localhost/api/records?model_id=company&as_of=2026-01-01"),
      );
      expect(records.status).toBe(200);
      expect(selects.pop()).toEqual(["$id", ...fields]);
    };
    const previous = process.env.APP_KERNEL_ROLE;
    process.env.APP_KERNEL_ROLE = "names";
    try {
      const routes = createAppRoutes(config);
      await verify(routes, ["name", "domain"]);
      const company = sampleDefinition.models[0]!;
      const model = {
        ...company,
        fields: [
          ...company.fields,
          ...["pdf", "markdown"].map((type) => ({
            type,
            id: type,
            name: type,
            required: false,
            readOnly: false,
          })),
        ],
      };
      const definition = { ...sampleDefinition, models: [model] };
      const docs = {
        ...config,
        definition,
        grants: [
          { ...config.grants[0]!, read_fields: ["$id", "name", "markdown"] },
          { ...config.grants[1]!, read_fields: ["$id", "pdf"] },
        ],
      };
      await verify(createAppRoutes(docs), ["name", "pdf", "markdown"]);
      await verify(createAppRoutes({ ...docs, role: "names" }), ["name", "markdown"]);
      const pdf = { key: "invoice/1", filename: "one.pdf", sizeBytes: 10, sha256: "a".repeat(64) };
      const row = { id: "1", pdf, markdown: "**Hello**" };
      expect(toVisibleRecord(definition, model, row, "2026-01-01").values).toEqual({
        pdf: { type: "json", value: pdf },
        markdown: { type: "text", value: row.markdown },
      });
      const limited = createAppRoutes({ ...config, role: "names" });
      await verify(limited, ["name"]);
      const scoped = {
        ...config,
        grants: [
          { ...config.grants[0]!, record: { kind: "actor_equals_field", field: "owner" } },
          { ...config.grants[1]!, record: { kind: "actor_equals_field", field: "owner" } },
          {
            ...config.grants[1]!,
            record: { kind: "actor_equals_field", field: "reviewer" },
            read_fields: ["$id", "name"],
          },
        ],
      };
      await verify(createAppRoutes(scoped), ["name"]);
      await verify(createAppRoutes({ ...scoped, role: "names" }), ["name"]);
      // Membership of two distinct groups on the same relation need not
      // cover the same rows. Only combine columns within one predicate.
      const member = {
        kind: "member_of",
        field: "project",
        membership_model: "project_member",
        membership_field: "project",
        actor_field: "user_id",
      };
      const members = [
        { ...config.grants[0]!, record: member },
        { ...config.grants[1]!, record: member },
      ];
      await verify(createAppRoutes({ ...config, grants: members }), ["name", "domain"]);
      const guest = { ...member, membership_model: "project_guest" };
      await verify(
        createAppRoutes({
          ...config,
          grants: [...members, { ...config.grants[0]!, record: guest }],
        }),
        ["name"],
      );
      active.delete("names");
      await verify(routes, ["domain"]);
      await verify(limited, []);
    } finally {
      if (previous === undefined) delete process.env.APP_KERNEL_ROLE;
      else process.env.APP_KERNEL_ROLE = previous;
    }
  });

  test("policy-enabled schemas fail closed when role, grants, or $id grant are missing or empty", async () => {
    const emptyRelease = mkdtempSync(path.join(tmpdir(), "routes-missing-artifact-"));
    const prevEnvRole = process.env.APP_KERNEL_ROLE;
    delete process.env.APP_KERNEL_ROLE;
    try {
      const runtime: GeneratedAppRuntime = {
        appId: "acme",
        customerId: "acme",
        operations: {} as GeneratedAppRuntime["operations"],
        verifyRelease: () => {},
        close: async () => {},
        dataContext: () => ({
          scope: { appId: "acme", customerId: "acme" },
          authorize: async () => {},
          requestTransaction: async (run) => run(),
          transaction: async (run) =>
            run({
              actorId: "actor-1",
              sourceKind: "human",
              call: async (op, input) => {
                if (op !== "kernel_read_actor_binding") throw new Error("must not query records");
                return active ? { role: input.role, active: true } : null;
              },
            }),
        }),
      };

      let active = false;
      const noRoleRoutes = createAppRoutes({
        runtime,
        definition: sampleDefinition,
        grants: sampleGrants,
        session: async () => ({ actorId: "actor-1", customerId: "acme" }),
      });
      expect(
        (await noRoleRoutes.schemaActiveGET(new Request("http://localhost/api/schema/active")))
          .status,
      ).toBe(403);
      expect(
        (
          await noRoleRoutes.recordsGET(
            new Request("http://localhost/api/records?model_id=company&as_of=2026-11-27"),
          )
        ).status,
      ).toBe(403);

      const missingArtifactRoutes = createAppRoutes({
        runtime,
        definition: sampleDefinition,
        releaseDirectory: emptyRelease,
        role: "crm_user",
        session: async () => ({ actorId: "actor-1", customerId: "acme" }),
      });
      expect(
        (
          await missingArtifactRoutes.schemaActiveGET(
            new Request("http://localhost/api/schema/active"),
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await missingArtifactRoutes.recordsGET(
            new Request("http://localhost/api/records?model_id=company&as_of=2026-11-27"),
          )
        ).status,
      ).toBe(403);

      active = true;
      const emptyGrantsRoutes = createAppRoutes({
        runtime,
        definition: sampleDefinition,
        role: "crm_user",
        grants: [],
        session: async () => ({ actorId: "actor-1", customerId: "acme" }),
      });
      const emptySchemaRes = await emptyGrantsRoutes.schemaActiveGET(
        new Request("http://localhost/api/schema/active"),
      );
      expect(emptySchemaRes.status).toBe(200);
      const emptySchemaBody = (await emptySchemaRes.json()) as {
        schema: { models: Array<{ id: string }> };
      };
      expect(emptySchemaBody.schema.models).toEqual([]);
      expect(
        (
          await emptyGrantsRoutes.recordsGET(
            new Request("http://localhost/api/records?model_id=company&as_of=2026-11-27"),
          )
        ).status,
      ).toBe(403);

      const missingIdGrantRoutes = createAppRoutes({
        runtime,
        definition: sampleDefinition,
        role: "crm_user",
        grants: [
          {
            role: "crm_user",
            model: "company",
            operations: ["read"],
            read_fields: ["name"],
          },
        ],
        session: async () => ({ actorId: "actor-1", customerId: "acme" }),
      });
      const missingIdSchemaRes = await missingIdGrantRoutes.schemaActiveGET(
        new Request("http://localhost/api/schema/active"),
      );
      expect(missingIdSchemaRes.status).toBe(200);
      const missingIdSchemaBody = (await missingIdSchemaRes.json()) as {
        schema: { models: Array<{ id: string }> };
      };
      expect(missingIdSchemaBody.schema.models).toEqual([]);
      expect(
        (
          await missingIdGrantRoutes.recordsGET(
            new Request("http://localhost/api/records?model_id=company&as_of=2026-11-27"),
          )
        ).status,
      ).toBe(403);
    } finally {
      if (prevEnvRole === undefined) delete process.env.APP_KERNEL_ROLE;
      else process.env.APP_KERNEL_ROLE = prevEnvRole;
      rmSync(emptyRelease, { recursive: true, force: true });
    }
  });

  test("excludes custom-storage fields, preserves unconditional row visibility, forwards schema_revision_id, keeps create UUIDs stable across upgrades, and sanitizes 500 errors", async () => {
    const defWithCustom: DataDefinition = {
      ...sampleDefinition,
      models: [
        {
          ...sampleDefinition.models[0]!,
          fields: [
            ...sampleDefinition.models[0]!.fields,
            {
              id: "internal_notes",
              name: "internalNotes",
              label: "Internal Notes",
              type: "text",
              required: false,
              readOnly: false,
            },
            {
              id: "serial",
              name: "serial",
              label: "Serial",
              type: "text",
              storage: "custom",
              required: false,
              readOnly: false,
            },
          ],
        },
      ],
    };

    const mixedGrants = [
      {
        role: "crm_user",
        model: "company",
        operations: ["read"],
        record: { kind: "all" },
        read_fields: ["$id", "$version", "name", "serial"],
      },
      {
        role: "crm_user",
        model: "company",
        operations: ["read"],
        record: { kind: "actor_equals_field", field: "owner_id" },
        read_fields: ["$id", "internal_notes"],
      },
    ] as const;

    const schema = gridSchema(defWithCustom, {
      role: "crm_user",
      grants: mixedGrants,
    });
    expect(schema.models[0]?.fields.map((f) => f.id)).toEqual(["name"]);

    const applyPayloads: Array<Record<string, unknown>> = [];
    const makeRuntime = (failDb = false): GeneratedAppRuntime => ({
      appId: "acme",
      customerId: "acme",
      operations: {} as GeneratedAppRuntime["operations"],
      verifyRelease: () => {},
      close: async () => {},
      dataContext: ({ actorId, sourceKind }) => ({
        scope: { appId: "acme", customerId: "acme" },
        authorize: async () => {},
        requestTransaction: async (run) => run(),
        transaction: async (run) =>
          run({
            actorId,
            sourceKind,
            lockSchemaActivation: async () => {},
            call: async (op, input) => {
              if (failDb) throw new Error("FATAL: relation company_record secret details");
              if (op === "kernel_apply_change_set") {
                applyPayloads.push(input);
                return {
                  change_set_id: 1,
                  mode: "mainline",
                  status: "applied",
                  replayed: false,
                  applied_version_ids: [],
                };
              }
              return [];
            },
          }),
      }),
    });

    const routesV1 = createAppRoutes({
      runtime: makeRuntime(),
      definition: { ...defWithCustom, schemaVersion: "build-v1" },
      role: "crm_user",
      grants: mixedGrants,
      session: async () => ({ actorId: "actor-1", customerId: "acme" }),
    });
    const routesV2 = createAppRoutes({
      runtime: makeRuntime(),
      definition: { ...defWithCustom, schemaVersion: "build-v2" },
      role: "crm_user",
      grants: mixedGrants,
      session: async () => ({ actorId: "actor-1", customerId: "acme" }),
    });

    const body = JSON.stringify({
      idempotency_key: "stable-create-47",
      schema_revision_id: "rev-12",
      writes: [{ model_id: "company", effective_start: "2026-11-27", values: {} }],
    });
    await routesV1.applyPOST(new Request("http://localhost/api/apply", { method: "POST", body }));
    await routesV2.applyPOST(new Request("http://localhost/api/apply", { method: "POST", body }));
    expect(applyPayloads[0]?.schema_revision_id).toBe("rev-12");
    const v1CreateId = (applyPayloads[0]?.writes as Array<{ new_record_id?: string }>)[0]
      ?.new_record_id;
    const v2CreateId = (applyPayloads[1]?.writes as Array<{ new_record_id?: string }>)[0]
      ?.new_record_id;
    expect(v1CreateId).toBeTruthy();
    expect(v1CreateId).toBe(v2CreateId);

    const faultRoutes = createAppRoutes({
      runtime: makeRuntime(true),
      definition: defWithCustom,
      role: "crm_user",
      grants: mixedGrants,
      session: async () => ({ actorId: "actor-1", customerId: "acme" }),
    });
    const faultRes = await faultRoutes.applyPOST(
      new Request("http://localhost/api/apply", { method: "POST", body }),
    );
    expect(faultRes.status).toBe(500);
    const faultJson = (await faultRes.json()) as { code: string; message: string };
    expect(faultJson).toEqual({ code: "internal_error", message: "Request failed", details: [] });

    const statusLeakRoutes = createAppRoutes({
      runtime: makeRuntime(),
      definition: defWithCustom,
      role: "crm_user",
      grants: mixedGrants,
      session: async () => {
        throw Object.assign(new Error("Upstream pgbouncer internal detail"), {
          status: 502,
          code: "upstream_error",
        });
      },
    });
    const statusLeakRes = await statusLeakRoutes.schemaActiveGET(
      new Request("http://localhost/api/schema/active"),
    );
    expect(statusLeakRes.status).toBe(500);
    expect(await statusLeakRes.json()).toEqual({
      code: "internal_error",
      message: "Request failed",
      details: [],
    });
  });

  test("recordsGET paginates >50 rows in 100-row pages within one requestTransaction", async () => {
    const allRows = Array.from({ length: 135 }, (_, idx) => {
      const hex = (idx + 1).toString(16).padStart(12, "0");
      return {
        record_id: `00000000-0000-4000-8000-${hex}`,
        version_id: `11111111-1111-4111-8111-${hex}`,
        values: { name: { type: "text", value: `Company ${idx + 1}` } },
      };
    });
    let requestTxCount = 0;
    const queryCalls: Array<Record<string, unknown>> = [];

    const runtime: GeneratedAppRuntime = {
      appId: "acme",
      customerId: "acme",
      operations: {} as GeneratedAppRuntime["operations"],
      verifyRelease: () => {},
      close: async () => {},
      dataContext: ({ actorId, sourceKind }) => ({
        scope: { appId: "acme", customerId: "acme" },
        authorize: async () => {},
        requestTransaction: async (run) => {
          requestTxCount += 1;
          return run();
        },
        transaction: async (run) =>
          run({
            actorId,
            sourceKind,
            lockSchemaActivation: async () => {},
            call: async (op, input) => {
              if (op === "kernel_read_actor_binding") return { role: input.role, active: true };
              if (op !== "kernel_data_query") throw new Error(`unexpected ${op}`);
              const req = input as {
                limit?: number;
                where?: Array<{ field: string; op: string; value?: string }>;
              };
              queryCalls.push(req);
              const afterId = req.where?.find((w) => w.field === "$id" && w.op === "gt")?.value;
              const filtered = afterId ? allRows.filter((r) => r.record_id > afterId) : allRows;
              return filtered.slice(0, req.limit ?? 50);
            },
          }),
      }),
    };

    const routes = createAppRoutes({
      runtime,
      definition: {
        ...sampleDefinition,
        staticIds: { changeTypes: ["static_edit"] },
      },
      role: "crm_user",
      grants: sampleGrants,
      session: async () => ({ actorId: "actor-alice", customerId: "acme" }),
    });

    const res = await routes.recordsGET(
      new Request("http://localhost/api/records?model_id=company&as_of=2026-11-27"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ record_id: string }>;
    expect(body).toHaveLength(135);
    expect(body[0]?.record_id).toBe(allRows[0]!.record_id);
    expect(body[134]?.record_id).toBe(allRows[134]!.record_id);
    expect(requestTxCount).toBe(1);
    expect(queryCalls).toHaveLength(2);
    expect(queryCalls[0]?.limit).toBe(100);
    expect(queryCalls[1]?.where).toEqual([
      { field: "$id", op: "gt", value: allRows[99]!.record_id },
    ]);
  });

  test("nextAppConfig merges caller outputFileTracingIncludes['/*'] with .generated/release", () => {
    const merged = nextAppConfig({
      outputFileTracingIncludes: {
        "/*": ["./custom-assets/**/*"],
        "/api/export": ["./templates/**/*"],
      },
    });
    expect(merged.outputFileTracingIncludes).toEqual({
      "/*": ["./.generated/release/**/*", "./schema/**/*.cue", "./custom-assets/**/*"],
      "/api/**": ["./node_modules/arrusted/assets/mcp-app.html"],
      "/**/api/**": ["./node_modules/arrusted/assets/mcp-app.html"],
      "/api/export": ["./templates/**/*"],
    });
  });

  test("rewriteRuntimeImports rewrites only emitted runtime import specifiers and preserves model labels", () => {
    const emitted = [
      "import {",
      "  createDataClient,",
      "  type DataDefinition,",
      '} from "@autograph/generated-app-runtime/data";',
      'import { createArtifactHelpers } from "@autograph/generated-app-runtime/artifact-helpers";',
      '/** Model label mentioning "@autograph/generated-app-runtime/data" */',
      'export const definition = { label: "@autograph/generated-app-runtime/data" } as const;',
    ].join("\n");
    const rewritten = rewriteRuntimeImports(emitted, "arrusted");
    expect(rewritten).toContain('from "arrusted/data";');
    expect(rewritten).toContain('from "arrusted/artifact-helpers";');
    expect(rewritten).toContain('label: "@autograph/generated-app-runtime/data"');
    expect(rewritten).toContain('mentioning "@autograph/generated-app-runtime/data"');
  });

  test("applyPOST validates explicit origin config, ignores AUTH_ORIGIN, and rejects dry_run", async () => {
    const makeRuntime = (): GeneratedAppRuntime => ({
      appId: "acme",
      customerId: "acme",
      operations: {} as GeneratedAppRuntime["operations"],
      verifyRelease: () => {},
      close: async () => {},
      dataContext: ({ actorId, sourceKind }) => ({
        scope: { appId: "acme", customerId: "acme" },
        authorize: async () => {},
        requestTransaction: async (run) => run(),
        transaction: async (run) =>
          run({
            actorId,
            sourceKind,
            lockSchemaActivation: async () => {},
            call: async () => ({
              change_set_id: 1,
              mode: "mainline",
              status: "applied",
              replayed: false,
              applied_version_ids: [],
            }),
          }),
      }),
    });

    expect(() =>
      createAppRoutes({
        runtime: makeRuntime(),
        definition: sampleDefinition,
        origin: "https://crm.example.com/with-path",
        session: async () => ({ actorId: "actor-1", customerId: "acme" }),
      }),
    ).toThrow(/exact HTTP\(S\) origin/);

    const prevAuthOrigin = process.env.AUTH_ORIGIN;
    const prevBetterAuthUrl = process.env.BETTER_AUTH_URL;
    process.env.AUTH_ORIGIN = "https://legacy-env.example.com";
    delete process.env.BETTER_AUTH_URL;
    try {
      const routes = createAppRoutes({
        runtime: makeRuntime(),
        definition: sampleDefinition,
        origin: "https://crm.example.com",
        session: async () => ({ actorId: "actor-1", customerId: "acme" }),
      });
      const validBody = JSON.stringify({
        idempotency_key: "origin-check-1",
        writes: [{ model_id: "company", effective_start: "2026-11-28", values: {} }],
      });

      // Proxied request (internal request.url) succeeds when Origin matches explicit createAppRoutes({ origin })
      const okRes = await routes.applyPOST(
        new Request("http://127.0.0.1:3000/api/apply", {
          method: "POST",
          headers: {
            cookie: "better-auth.session_token=tok",
            origin: "https://crm.example.com",
          },
          body: validBody,
        }),
      );
      expect(okRes.status).toBe(200);

      // AUTH_ORIGIN is no longer accepted as a CSRF allowlist fallback
      const envRejectedRes = await routes.applyPOST(
        new Request("http://127.0.0.1:3000/api/apply", {
          method: "POST",
          headers: {
            cookie: "better-auth.session_token=tok",
            origin: "https://legacy-env.example.com",
          },
          body: validBody,
        }),
      );
      expect(envRejectedRes.status).toBe(403);

      // Query ?dry_run=true and body dry_run: true are rejected with 400 unsupported_capability
      const queryDryRun = await routes.applyPOST(
        new Request("http://127.0.0.1:3000/api/apply?dry_run=true", {
          method: "POST",
          body: validBody,
        }),
      );
      expect(queryDryRun.status).toBe(400);
      expect(await queryDryRun.json()).toMatchObject({ code: "unsupported_capability" });

      const bodyDryRun = await routes.applyPOST(
        new Request("http://127.0.0.1:3000/api/apply", {
          method: "POST",
          body: JSON.stringify({
            idempotency_key: "dry-run-body",
            dry_run: true,
            writes: [{ model_id: "company", effective_start: "2026-11-28", values: {} }],
          }),
        }),
      );
      expect(bodyDryRun.status).toBe(400);
      expect(await bodyDryRun.json()).toMatchObject({ code: "unsupported_capability" });
    } finally {
      if (prevAuthOrigin === undefined) delete process.env.AUTH_ORIGIN;
      else process.env.AUTH_ORIGIN = prevAuthOrigin;
      if (prevBetterAuthUrl === undefined) delete process.env.BETTER_AUTH_URL;
      else process.env.BETTER_AUTH_URL = prevBetterAuthUrl;
    }
  });

  test("runCoreCli requires confirmation for both undo spellings", async () => {
    const prevDbUrl = process.env.MIGRATION_DATABASE_URL;
    process.env.MIGRATION_DATABASE_URL = "not-a-postgres-url";
    try {
      await expect(runCoreCli(["migrate:undo", "--release", "./other"])).rejects.toThrow(
        "--release is not valid with undo.",
      );
      for (const command of [["migrate:undo"], ["migrate", "undo"]]) {
        await expect(runCoreCli(command)).rejects.toThrow("--accept-data-loss");
        await expect(runCoreCli([...command, "--force"])).rejects.toThrow("--accept-data-loss");
        await expect(runCoreCli([...command, "--accept-data-loss", "--force"])).rejects.toThrow(
          "MIGRATION_DATABASE_URL is not a valid PostgreSQL URL.",
        );
      }
      await expect(runCoreCli(["migrate", "--accept-data-loss"])).rejects.toThrow(
        "--accept-data-loss is only valid with undo.",
      );
      await expect(runCoreCli(["migrate:rehearse", "--accept-data-loss"])).rejects.toThrow(
        "--accept-data-loss is only valid with undo.",
      );
      await expect(runCoreCli(["migrate", "--force"])).rejects.toThrow(
        "--force is only valid with undo.",
      );
      await expect(runCoreCli(["migrate", "--rebind-runtime-login"])).rejects.toThrow(
        "Unknown migration option: --rebind-runtime-login",
      );
    } finally {
      if (prevDbUrl === undefined) delete process.env.MIGRATION_DATABASE_URL;
      else process.env.MIGRATION_DATABASE_URL = prevDbUrl;
    }
  });

  test("recordsGET bounds reads with maxRecords, supports ?limit=, and sets X-Arrusted-Truncated", async () => {
    const allRows = Array.from({ length: 12 }, (_, idx) => {
      const hex = (idx + 1).toString(16).padStart(12, "0");
      return {
        record_id: `00000000-0000-4000-8000-${hex}`,
        version_id: `11111111-1111-4111-8111-${hex}`,
        values: { name: { type: "text", value: `Company ${idx + 1}` } },
      };
    });
    const runtime: GeneratedAppRuntime = {
      appId: "app",
      customerId: "cust_1",
      operations: {} as GeneratedAppRuntime["operations"],
      verifyRelease: () => {},
      close: async () => {},
      dataContext: ({ actorId, sourceKind }) => ({
        scope: { appId: "app", customerId: "cust_1" },
        authorize: async () => {},
        requestTransaction: async (run) => run(),
        transaction: async (run) =>
          run({
            actorId,
            sourceKind,
            lockSchemaActivation: async () => {},
            call: async (op, input) => {
              if (op === "kernel_read_actor_binding") return { role: input.role, active: true };
              if (op !== "kernel_data_query") throw new Error(`unexpected ${op}`);
              const req = input as {
                limit?: number;
                where?: Array<{ field: string; op: string; value?: string }>;
              };
              const afterId = req.where?.find((w) => w.field === "$id" && w.op === "gt")?.value;
              const filtered = afterId ? allRows.filter((r) => r.record_id > afterId) : allRows;
              return filtered.slice(0, req.limit ?? 50);
            },
          }),
      }),
    };

    const routes = createAppRoutes({
      runtime,
      definition: {
        ...sampleDefinition,
        staticIds: { changeTypes: ["static_edit"] },
      },
      role: "crm_user",
      grants: sampleGrants,
      session: async () => ({ actorId: "u1", customerId: "cust_1" }),
      maxRecords: 5,
    });

    for (const day of ["2026-02-30", "2025-02-29", "0000-01-01", "2026-13-01"]) {
      const invalid = await routes.recordsGET(
        new Request(`http://localhost/api/records?model_id=company&as_of=${day}`),
      );
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({
        code: "contract_validation_failed",
        message: expect.stringContaining("as_of"),
      });
    }

    // Respects maxRecords cap and marks response truncated
    const cappedRes = await routes.recordsGET(
      new Request("http://127.0.0.1:3000/api/records?model_id=company&as_of=2026-06-01"),
    );
    expect(cappedRes.status).toBe(200);
    expect(cappedRes.headers.get("X-Arrusted-Truncated")).toBe("true");
    expect((await cappedRes.json()) as unknown[]).toHaveLength(5);

    // Honors smaller ?limit= and marks truncated when more rows exist
    const limitedRes = await routes.recordsGET(
      new Request("http://127.0.0.1:3000/api/records?model_id=company&as_of=2026-06-01&limit=3"),
    );
    expect(limitedRes.status).toBe(200);
    expect(limitedRes.headers.get("X-Arrusted-Truncated")).toBe("true");
    expect((await limitedRes.json()) as unknown[]).toHaveLength(3);

    // Rejects invalid ?limit=
    const badLimit = await routes.recordsGET(
      new Request("http://127.0.0.1:3000/api/records?model_id=company&as_of=2026-06-01&limit=0"),
    );
    expect(badLimit.status).toBe(400);
    expect(await badLimit.json()).toMatchObject({ code: "contract_validation_failed" });

    // Page-size multiple boundary (100 rows): sets X-Arrusted-Truncated when 101st row exists,
    // and omits it when exact count matches effectiveLimit.
    const rows101 = Array.from({ length: 101 }, (_, idx) => {
      const hex = (idx + 1).toString(16).padStart(12, "0");
      return {
        record_id: `00000000-0000-4000-8000-${hex}`,
        version_id: `11111111-1111-4111-8111-${hex}`,
        values: { name: { type: "text", value: `Company ${idx + 1}` } },
      };
    });
    const makeBoundaryRoutes = (dataset: typeof rows101, maxRecords: number) =>
      createAppRoutes({
        runtime: {
          ...runtime,
          dataContext: ({ actorId, sourceKind }) => ({
            scope: { appId: "app", customerId: "cust_1" },
            authorize: async () => {},
            requestTransaction: async (run) => run(),
            transaction: async (run) =>
              run({
                actorId,
                sourceKind,
                lockSchemaActivation: async () => {},
                call: async (op, input) => {
                  if (op === "kernel_read_actor_binding") return { role: input.role, active: true };
                  const req = input as {
                    limit?: number;
                    where?: Array<{ field: string; op: string; value?: string }>;
                  };
                  const afterId = req.where?.find((w) => w.field === "$id" && w.op === "gt")?.value;
                  const filtered = afterId ? dataset.filter((r) => r.record_id > afterId) : dataset;
                  return filtered.slice(0, req.limit ?? 50);
                },
              }),
          }),
        },
        definition: {
          ...sampleDefinition,
          staticIds: { changeTypes: ["static_edit"] },
        },
        role: "crm_user",
        grants: sampleGrants,
        session: async () => ({ actorId: "u1", customerId: "cust_1" }),
        maxRecords,
      });

    for (const count of [100, 101]) {
      const response = await makeBoundaryRoutes(rows101.slice(0, count), 100).recordsGET(
        new Request(
          "http://localhost/api/records?model_id=company&as_of=2024-02-29&include_truncation=true",
        ),
      );
      const result = await response.json();
      expect(result.records).toHaveLength(100);
      expect(result.truncated).toBe(count > 100);
      expect(response.headers.has("X-Arrusted-Truncated")).toBe(result.truncated);
    }

    const truncatedAt100 = await makeBoundaryRoutes(rows101, 100).recordsGET(
      new Request("http://127.0.0.1:3000/api/records?model_id=company&as_of=2026-06-01"),
    );
    expect(truncatedAt100.status).toBe(200);
    expect(truncatedAt100.headers.get("X-Arrusted-Truncated")).toBe("true");
    expect((await truncatedAt100.json()) as unknown[]).toHaveLength(100);

    const exactAt100 = await makeBoundaryRoutes(rows101.slice(0, 100), 100).recordsGET(
      new Request("http://127.0.0.1:3000/api/records?model_id=company&as_of=2026-06-01"),
    );
    expect(exactAt100.status).toBe(200);
    expect(exactAt100.headers.get("X-Arrusted-Truncated")).toBeNull();
    expect((await exactAt100.json()) as unknown[]).toHaveLength(100);
  });
});
