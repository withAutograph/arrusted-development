import { capabilityRoleFixture } from "./capability-role-fixture";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { Pool, type PoolClient } from "pg";
import { buildGeneratedRelease } from "../../../.config/mise/scripts/repository/compile-test-fixture";
import { createDataClient, DataFieldActivationPendingError, type DataDefinition } from "../data";
import {
  createGeneratedAppRuntime,
  generatedAppLocalDatabaseUrl,
  installGeneratedAppRuntime,
  setupGeneratedAppLocal,
} from "../server";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const appId = "release-upgrade-fixture";
const directory = mkdtempSync(path.join(tmpdir(), "release-upgrade-fixture-"));
const compilerEnvironment = {
  ...process.env,
  CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR ?? path.join(directory, "cargo-target"),
};
const database = `release_upgrade_${randomUUID().replaceAll("-", "")}`;
const url = new URL(
  process.env.DATA_PLANE_PROOF_DATABASE_URL ??
    generatedAppLocalDatabaseUrl({ root, appId: "release-upgrade-proof" }),
);
url.pathname = "/postgres";
const admin = new Pool({ connectionString: url.toString() });
let v1Release: string;
let v2Release: string;
let v1Definition: DataDefinition;
let v2Definition: DataDefinition;
let databaseCreated = false;
let capabilityRoles: string[] = [];
let roleFixture: Awaited<ReturnType<typeof capabilityRoleFixture>> | undefined;
const tenants = ["upgrade-tenant-a", "upgrade-tenant-b"];
const recordIds = new Map<string, string>();
const continuityReceipts = new Map<
  string,
  Awaited<ReturnType<ReturnType<typeof createDataClient>["apply"]>>
>();
const createReceipts: typeof continuityReceipts = new Map();

const createValues = { title: "Upgrade persistence proof" };
const createOptions = {
  effectiveStart: "2026-09-15",
  idempotencyKey: "release-upgrade-proof-v1",
  notes: "v1 persistence proof",
};
const continuityWrite = {
  effectiveStart: "2026-09-16",
  idempotencyKey: "release-upgrade-existing-field",
};

function compileFixture(version: string, predecessors: readonly string[] = []) {
  const cue = path.join(directory, `${version}.cue`);
  writeFileSync(
    cue,
    `package schema
manifest: #AppManifest & {
  app_id: "${appId}"
  customer_id: "fixture-template"
  version: "${version}"
  label: "Release upgrade fixture"
  models: [{
    id: "item", kind: "entity", label: "Item"
    extensions: {typed_custom_fields: true}
    fields: [
      {id: "title", label: "Title", type: "text", required: true},
      ${version !== "upgrade-v1" ? '{id: "review_note", label: "Review note", type: "text"},' : ""}
    ]
  }]
  constraints: [{
    id: "title_length", model: "item", label: "Title length", authority: "authoritative"
    expression: {type: "text_length", field: "title", max: ${version === "upgrade-v3" ? 100 : 150}}
  }]
}
`,
  );
  const release = buildGeneratedRelease(
    appId,
    directory,
    ["packages/schema-compiler/cue/app-manifest.cue", path.relative(root, cue)],
    root,
    compilerEnvironment,
    predecessors,
  );
  // Generated createOperations delegates this same emitted definition to createDataClient.
  const definition = JSON.parse(
    readFileSync(path.join(release.directory, "operation-manifest.json"), "utf8"),
  ) as DataDefinition;
  return { ...release, definition };
}

beforeAll(async () => {
  try {
    await admin.query("select 1");
  } catch {
    throw new Error(
      "Release-upgrade tests require disposable PostgreSQL in DATA_PLANE_PROOF_DATABASE_URL.",
    );
  }
  const v1 = compileFixture("upgrade-v1");
  const v2 = compileFixture("upgrade-v2", [path.join(v1.directory, "app-artifact.json")]);
  v1Release = v1.directory;
  v2Release = v2.directory;
  v1Definition = v1.definition;
  v2Definition = v2.definition;
  roleFixture = await capabilityRoleFixture(admin);
  await admin.query(`create database "${database}"`);
  databaseCreated = true;
  url.pathname = `/${database}`;
  await installGeneratedAppRuntime({
    appId,
    customerIds: tenants,
    databaseUrl: url.toString(),
    releaseDirectory: v1Release,
  });
  const installed = new Pool({ connectionString: url.toString() });
  capabilityRoles = (
    await installed.query<{ name: string }>(
      "select kernel_installer_capability_role(capability) as name from unnest(array['query','runtime','schema_admin','execution_owner']) capability",
    )
  ).rows.map((row) => row.name);
  const principal = (await installed.query("select session_user::text name")).rows[0].name;
  await roleFixture.grantRuntime(installed, capabilityRoles[1]!, String(principal));
  for (const tenant of tenants) {
    for (const [operation, payload] of [
      ["kernel_bind_principal_scope", { capability: "runtime" }],
      [
        "kernel_bind_actor_membership",
        { actor_id: "upgrade-proof", actor_kind: "human", role: "fixture" },
      ],
    ] as const) {
      const result = await installed.query(`select ${operation}($1::jsonb) result`, [
        JSON.stringify({
          principal_name: principal,
          app_id: appId,
          customer_id: tenant,
          ...payload,
        }),
      ]);
      expect(result.rows[0].result.ok).toBe(true);
    }
  }
  await installed.end();
  for (const tenant of tenants) {
    const v1Runtime = createGeneratedAppRuntime({
      appId,
      customerId: tenant,
      databaseUrl: url.toString(),
      releaseDirectory: v1Release,
    });
    try {
      const operations = createDataClient(
        v1Definition,
        v1Runtime.dataContext({
          actorId: "upgrade-proof",
          sourceKind: "upgrade-proof",
          authorize: async () => {},
        }),
      );
      createReceipts.set(tenant, await operations.item!.create(createValues, createOptions));
      const records = await operations.item!.list({ asOf: "2026-09-15" });
      expect(records).toHaveLength(1);
      recordIds.set(tenant, records[0]!.id);
    } finally {
      await v1Runtime.close();
    }
  }
}, 120000);

afterAll(async () => {
  try {
    if (databaseCreated) await admin.query(`drop database if exists "${database}"`);
    await roleFixture?.cleanup(capabilityRoles);
  } finally {
    await admin.end();
    rmSync(directory, { recursive: true, force: true });
  }
});

test.each(["operator", "local"] as const)(
  "the %s installer preserves an active tenant overlay",
  async (mode) => {
    const overlayDatabase = `tenant_overlay_${randomUUID().replaceAll("-", "")}`;
    const overlayUrl = new URL(url);
    overlayUrl.pathname = `/${overlayDatabase}`;
    const databaseUrl = overlayUrl.toString();
    await admin.query(`create database "${overlayDatabase}"`);
    const installed = new Pool({ connectionString: databaseUrl });
    let client: PoolClient | undefined;
    try {
      const customerId = "fixture-template";
      const install = (releaseDirectory: string) =>
        mode === "local"
          ? setupGeneratedAppLocal({ appId, customerId, databaseUrl, releaseDirectory })
          : installGeneratedAppRuntime({
              appId,
              customerIds: [customerId],
              databaseUrl,
              releaseDirectory,
            });
      await install(v1Release);
      await install(v1Release);
      const roles = (
        await installed.query<{ name: string }>(
          "select kernel_installer_capability_role(capability) as name from unnest(array['query','runtime','schema_admin','execution_owner']) capability",
        )
      ).rows.map(({ name }) => name);
      capabilityRoles.push(...roles);

      const connection = await installed.connect();
      client = connection;
      const actorId = "upgrade-schema-admin";
      const principal = (
        await connection.query<{ principal: string }>("select session_user principal")
      ).rows[0]!.principal;
      await roleFixture!.grantRuntime(installed, roles[2]!, principal);
      const binding = await connection.query(
        "select kernel_bind_principal_scope($1::jsonb) result",
        [
          {
            app_id: appId,
            customer_id: customerId,
            principal_name: principal,
            capability: "schema_admin",
            actor_id: actorId,
          },
        ],
      );
      expect(binding.rows[0].result.ok).toBe(true);
      await connection.query("select set_config('kernel.actor_id', $1, false)", [actorId]);
      const activeRevision = () =>
        connection.query<{
          id: string;
          effective_artifact_hash: string;
          customer_overlay: unknown;
        }>(
          `select sr.id, sir.effective_artifact_hash, sr.customer_overlay
           from schema_revision sr
           join schema_installation_revision sir on sir.schema_revision_id = sr.id
          where sr.app_id = $1 and sr.customer_id = $2 and sr.activated_at is not null`,
          [appId, customerId],
        );
      const before = (await activeRevision()).rows[0]!;
      const committed = await connection.query(
        "select kernel_commit_tenant_schema_revision($1::jsonb) result",
        [
          {
            app_id: appId,
            customer_id: customerId,
            actor_id: actorId,
            expected_revision_id: before.id,
            expected_effective_hash: before.effective_artifact_hash,
            reason: "Fixture tenant field",
            idempotency_key: randomUUID(),
            operations: [
              {
                type: "create_custom_field",
                definition: {
                  id: "item_local_tag",
                  model_id: "item",
                  field_id: "local_tag",
                  label: "Local tag",
                  type: "text",
                },
              },
            ],
          },
        ],
      );
      expect(committed.rows[0].result).toMatchObject({ ok: true });
      const overlayRevision = (await activeRevision()).rows[0]!;
      expect(overlayRevision.id).not.toBe(before.id);
      expect(overlayRevision.customer_overlay).toHaveProperty("tenant_schema");

      const installState = () =>
        connection.query(`
        select (select jsonb_agg(sr order by id) from schema_revision sr) revisions,
               (select jsonb_agg(sir order by schema_revision_id) from schema_installation_revision sir) installations,
               (select jsonb_agg(src order by schema_version) from schema_constraint_identity_source src) compiler_catalog
      `);
      const beforeRefusal = (await installState()).rows;
      await expect(install(v1Release)).rejects.toThrow(
        `Tenant "${customerId}" has an active tenant schema overlay.`,
      );
      await expect(install(v2Release)).rejects.toThrow(
        `Tenant "${customerId}" has an active tenant schema overlay.`,
      );
      expect((await installState()).rows).toEqual(beforeRefusal);
      expect((await activeRevision()).rows).toEqual([overlayRevision]);
    } finally {
      client?.release();
      await installed.end();
      await admin.query(`drop database "${overlayDatabase}"`);
    }
  },
  120000,
);

test("recovers a failed atomic upgrade without losing either tenant's active predecessor or its records", async () => {
  const installed = new Pool({ connectionString: url.toString() });
  try {
    // This trigger is an isolated database fault fixture. It fails the second
    // target so the first target's activation must also be rolled back.
    await installed.query(`
      create function fail_upgrade_activation_fixture() returns trigger language plpgsql as $fixture$
      begin
        if new.customer_id = 'upgrade-tenant-b' and new.activated_at is not null and old.activated_at is null then
          raise exception 'Upgrade activation fixture';
        end if;
        return new;
      end;
      $fixture$;
      create trigger fail_upgrade_activation_fixture before update of activated_at on schema_revision
        for each row execute function fail_upgrade_activation_fixture();
    `);
    const upgrade = (transaction: { client?: PoolClient } = {}) =>
      installGeneratedAppRuntime({
        appId,
        customerIds: tenants,
        databaseUrl: url.toString(),
        releaseDirectory: v2Release,
        ...transaction,
      });
    await expect(upgrade()).rejects.toThrow("activation_failed");
    const active = await installed.query<{ customer_id: string; version: string }>(
      "select customer_id, schema->>'version' as version from schema_revision where app_id=$1 and customer_id=any($2::text[]) and activated_at is not null order by customer_id",
      [appId, tenants],
    );
    expect(active.rows).toEqual(
      tenants.map((customer_id) => ({ customer_id, version: path.basename(v1Release) })),
    );
    await installed.query(
      "drop trigger fail_upgrade_activation_fixture on schema_revision; drop function fail_upgrade_activation_fixture()",
    );
    for (const tenant of tenants) {
      const runtime = createGeneratedAppRuntime({
        appId,
        customerId: tenant,
        databaseUrl: url.toString(),
        releaseDirectory: v2Release,
      });
      try {
        const operations = createDataClient(
          v2Definition,
          runtime.dataContext({
            actorId: "upgrade-proof",
            sourceKind: "upgrade-proof",
            authorize: async () => {},
          }),
        );
        const item = operations.item!;
        const recordId = recordIds.get(tenant)!;
        expect(
          await item.get({ key: { type: "record_id", value: recordId }, asOf: "2026-09-15" }),
        ).toMatchObject({
          id: recordId,
          title: "Upgrade persistence proof",
          reviewNote: null,
        });
        expect(await item.list({ asOf: "2026-09-15", select: ["reviewNote"] })).toEqual([
          { reviewNote: null },
        ]);
        await expect(
          item.update(
            recordId,
            { reviewNote: "Written with the upgraded schema" },
            {
              effectiveStart: "2026-09-16",
              idempotencyKey: "release-upgrade-proof-v2",
            },
          ),
        ).rejects.toBeInstanceOf(DataFieldActivationPendingError);
        continuityReceipts.set(
          tenant,
          await item.update(recordId, { title: "Edited during activation" }, continuityWrite),
        );
        expect(
          await item.get({ key: { type: "record_id", value: recordId }, asOf: "2026-09-16" }),
        ).toMatchObject({
          title: "Edited during activation",
          reviewNote: null,
        });
      } finally {
        await runtime.close();
      }
    }
    const customerId = tenants[0]!;
    const runtime = createGeneratedAppRuntime({
      appId,
      customerId,
      databaseUrl: url.toString(),
      releaseDirectory: v2Release,
    });
    try {
      const migration = await installed.connect();
      try {
        // The caller controls the transaction boundary, as it does in arrusted migrate.
        await migration.query("begin");
        await upgrade({ client: migration });
        const operations = createDataClient(
          v2Definition,
          runtime.dataContext({
            actorId: "upgrade-proof",
            sourceKind: "upgrade-proof",
            authorize: async () => {},
          }),
        );
        const reading = operations.item!.list({ asOf: "2026-09-16" });
        // The readiness query below runs while the read is waiting for commit.
        void reading.catch(() => {});
        await expect
          .poll(
            async () => {
              const locks = await installed.query<{ waiting: boolean }>(
                `select exists(
                   select 1 from pg_locks
                   where locktype = 'advisory' and mode = 'ShareLock' and not granted
                     and objsubid = 1 and objid = (
                       hashtext('postgres-schema:' || current_schema() ||
                         ':materialize-tenant:' || $1 || ':' || $2 || ':schema-activation')::bigint
                       & 4294967295
                     )::oid
                 ) as waiting`,
                [appId, customerId],
              );
              return locks.rows[0]?.waiting;
            },
            { timeout: 2_000, interval: 25 },
          )
          .toBe(true);
        await migration.query("commit");
        await expect(reading).resolves.toMatchObject([
          { id: recordIds.get(customerId), title: "Edited during activation", reviewNote: null },
        ]);
      } catch (error) {
        await migration.query("rollback");
        throw error;
      } finally {
        migration.release();
      }
    } finally {
      await runtime.close();
    }
    const upgraded = await installed.query<{ customer_id: string; version: string }>(
      "select customer_id, schema->>'version' as version from schema_revision where app_id=$1 and customer_id=any($2::text[]) and activated_at is not null order by customer_id",
      [appId, tenants],
    );
    expect(upgraded.rows).toEqual(
      tenants.map((customer_id) => ({ customer_id, version: path.basename(v2Release) })),
    );
  } finally {
    await installed.end();
  }
  expect(new Set(recordIds.values()).size).toBe(2);
  for (const tenant of tenants) {
    const runtime = createGeneratedAppRuntime({
      appId,
      customerId: tenant,
      databaseUrl: url.toString(),
      releaseDirectory: v2Release,
    });
    try {
      const operations = createDataClient(
        v2Definition,
        runtime.dataContext({
          actorId: "upgrade-proof",
          sourceKind: "upgrade-proof",
          authorize: async () => {},
        }),
      );
      await expect(operations.item!.create(createValues, createOptions)).resolves.toEqual(
        createReceipts.get(tenant),
      );
      await expect(
        operations.item!.create({ title: "Changed create retry" }, createOptions),
      ).rejects.toMatchObject({ envelope: { code: "idempotency_conflict" } });
      const records = await operations.item!.list({ asOf: "2026-09-15" });
      const preserved = records.filter((record) => record.id === recordIds.get(tenant));
      expect(records).toHaveLength(1);
      expect(preserved).toHaveLength(1);
      expect(preserved[0]!.id).toBe(recordIds.get(tenant));
      expect(preserved[0]?.title).toBe("Upgrade persistence proof");
      const history = await operations.item!.history({ id: preserved[0]!.id });
      expect(history).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field_id: "title",
            value: { type: "text", value: "Upgrade persistence proof" },
            withheld: false,
            tombstones_record: false,
            untombstones_record: false,
            actor_id: "upgrade-proof",
            source_kind: "upgrade-proof",
            notes: "v1 persistence proof",
          }),
        ]),
      );
      await expect(
        operations.item!.update(
          preserved[0]!.id,
          { title: "Edited during activation" },
          continuityWrite,
        ),
      ).resolves.toEqual(continuityReceipts.get(tenant));
      const write = operations.item!.writes.update(preserved[0]!, {
        reviewNote: "Written with the upgraded schema",
      });
      await operations.apply({
        effectiveStart: "2026-09-16",
        idempotencyKey: "release-upgrade-proof-v2",
        writes: [write],
      });
      expect(await operations.item!.list({ asOf: "2026-09-16" })).toMatchObject([
        {
          id: recordIds.get(tenant),
          title: "Edited during activation",
          reviewNote: "Written with the upgraded schema",
        },
      ]);
    } finally {
      await runtime.close();
    }
  }
  // Keep the rule change separate from the additive v2 rollout. The
  // compiled template does not identify either actual tenant.
  const v3 = compileFixture("upgrade-v3", [path.join(v2Release, "app-artifact.json")]);
  const upgradeRules = (customerIds: string[]) =>
    installGeneratedAppRuntime({
      appId,
      customerIds,
      databaseUrl: url.toString(),
      releaseDirectory: v3.directory,
    });
  await expect(upgradeRules([tenants[0]!])).rejects.toThrow("coordinated schema migration");
  await upgradeRules(tenants);
  const db = new Pool({ connectionString: url.toString() });
  try {
    const check = await db.query(
      "select pg_get_constraintdef(oid) as rule from pg_constraint where conrelid='item_version'::regclass and conname='item_version_title_length_constraint_check'",
    );
    expect(check.rows).toEqual([{ rule: expect.stringContaining("100") }]);
  } finally {
    await db.end();
  }
}, 120000);
