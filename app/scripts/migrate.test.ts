import { createWorkSessionClient } from "../../packages/generated-app-runtime/work-sessions";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client, Pool } from "pg";
import { compileApp, repositoryRoot } from "./compile";
import { migrate, undo, rehearse, migrationLock, runtimeRoles } from "./migrate";
import { PgDumpRestorePoints } from "./restore-points";
import { createDataClient, type DataDefinition } from "../../packages/generated-app-runtime/data";
import { createGeneratedAppRuntime } from "../../packages/generated-app-runtime/server";
import { addPerson, setPersonRoles } from "../../packages/arrusted/arrusted/src/auth/server";

const databaseURL = process.env.KERNEL_TEST_DATABASE_URL;
const suite = databaseURL ? test : test.skip;
mkdirSync(path.join(repositoryRoot, "app/.local"), { recursive: true });
const directory = mkdtempSync(path.join(repositoryRoot, "app/.local", "migration-test-"));
const database = `spike_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const url = new URL(databaseURL ?? "postgres://unused:unused@127.0.0.1/postgres");
const admin = new Pool({ connectionString: url.toString() });
url.pathname = `/${database}`;
const connectionString = url.toString();
const runtimeRole = `${database}_runtime`;
const runtimeUrl = new URL(connectionString);
runtimeUrl.username = runtimeRole;
runtimeUrl.password = "local-test-only";
const pool = new Pool({ connectionString });
const restorePoints = new PgDumpRestorePoints({ directory: path.join(directory, "backups") });
let created = false;
const releases = new Map<string, string>();

function compile(name: string, fields: string, extraModels = "", extraManifest = "") {
  const source = path.join(directory, `${name}.cue`);
  writeFileSync(
    source,
    `package schema\nmanifest: #AppManifest & {
    app_id: "starter", customer_id: "starter", version: "test-${name}", label: "Fixture"
    models: [{id: "note", kind: "entity", label: "Note", fields: [${fields}]}${extraModels}]
    ${extraManifest}
  }\n`,
  );
  const release = compileApp({ source, outputDirectory: path.join(directory, name, "release") });
  releases.set(name, release.directory);
  return release.directory;
}
const title = '{id: "title", label: "Title", type: "text", required: true}';
const detail = '{id: "detail", label: "Detail", type: "text"}';
function input(name: string) {
  return {
    databaseUrl: connectionString,
    releaseDirectory: releases.get(name)!,
    restorePoints,
    sourceCommit: `source-${name}`,
    sourceDirty: false,
  };
}
async function operations<T>(
  name: string,
  run: (ops: ReturnType<typeof createDataClient>) => Promise<T>,
): Promise<T> {
  const releaseDirectory = releases.get(name)!;
  const runtime = createGeneratedAppRuntime({
    databaseUrl: connectionString,
    releaseDirectory,
    appId: "starter",
    customerId: "starter",
  });
  try {
    const definition = JSON.parse(
      readFileSync(path.join(releaseDirectory, "operation-manifest.json"), "utf8"),
    ) as DataDefinition;
    return await run(
      createDataClient(
        definition,
        runtime.dataContext({ actorId: "test", sourceKind: "test", authorize: async () => {} }),
      ),
    );
  } finally {
    await runtime.close();
  }
}
async function record() {
  return (await pool.query("select * from kernel_applied_schema order by applied_at desc limit 1"))
    .rows[0];
}

beforeAll(async () => {
  if (!databaseURL) return;
  await admin.query(`create database "${database}"`);
  created = true;
  await admin.query(
    `create role "${runtimeRole}" login password 'local-test-only' nosuperuser nocreatedb nocreaterole nobypassrls`,
  );
  compile("initial", title);
  compile("optional", `${title}, ${detail}`);
  compile(
    "table",
    `${title}, ${detail}`,
    ', {id: "tag", kind: "entity", label: "Tag", fields: [{id: "name", label: "Name", type: "text"}]}',
  );
  compile(
    "rename",
    `${title}, {id: "detail", name: "description", label: "Description", type: "text"}`,
  );
  compile("retire", title);
  compile("wrongtype", `${title}, {id: "detail", label: "Detail", type: "number"}`);
  compile("interrupted1", `${title}, {id: "one", label: "One", type: "text"}`);
  compile("membership", `${title}, {id: "three", label: "Three", type: "text"}`);
  compile(
    "membership-next",
    `${title}, {id: "three", label: "Three", type: "text"}, {id: "four", label: "Four", type: "text"}`,
  );
  compile("interrupted2", `${title}, {id: "two", label: "Two", type: "text"}`);
  compile(
    "actors-v1",
    title,
    "",
    `agents: [{id: "triage-agent", label: "Triage Agent", role: "member"}]
    connectors: [{id: "crm-sync", label: "CRM Sync", source_kind: "crm"}]`,
  );
  compile(
    "actors-v2",
    `${title}, ${detail}`,
    "",
    `connectors: [
      {id: "crm-sync", label: "CRM Sync", source_kind: "crm"},
      {id: "billing-sync", label: "Billing Sync", source_kind: "billing"},
    ]`,
  );
}, 240000);

afterAll(async () => {
  await pool.end();
  if (created) {
    const roles = (
      await admin.query("select rolname from pg_roles where starts_with(rolname,$1)", [
        `${database}_`,
      ])
    ).rows;
    await admin.query(`drop database "${database}" with (force)`);
    for (const { rolname } of roles)
      await admin.query(`drop role "${String(rolname).replaceAll('"', '""')}"`);
  }
  await admin.end();
  rmSync(directory, { recursive: true, force: true });
});

suite(
  "adds tables and optional fields, keeps rename aliases and retired data, refuses historical type changes; undo restores rows and record together",
  async () => {
    expect((await migrate(input("initial"))).applied).toBe(true);
    await expect(migrate({ ...input("initial"), identity: "app" })).rejects.toThrow(
      /Identity mode differs/,
    );
    await operations("initial", async (ops) => {
      await ops.apply({
        effectiveStart: "2026-01-01",
        idempotencyKey: "initial-row",
        writes: [ops.note!.writes.create({ title: "Before" })],
      });
    });
    expect((await migrate(input("optional"))).applied).toBe(true);
    expect(
      await operations("optional", (ops) => ops.note!.list({ asOf: "2026-01-02" })),
    ).toMatchObject([{ title: "Before", detail: null }]);
    await operations("optional", async (ops) => {
      await ops.apply({
        effectiveStart: "2026-01-01",
        idempotencyKey: "second-row",
        writes: [ops.note!.writes.create({ title: "Preserve", detail: "Keep this data" })],
      });
    });
    await expect(
      rehearse({
        ...input("table"),
        runtimeDatabaseUrl: runtimeUrl.href,
        productionDatabaseUrl: connectionString.replace("localhost", "127.0.0.1"),
      }),
    ).rejects.toThrow(/production database/);
    await rehearse({
      ...input("table"),
      runtimeDatabaseUrl: runtimeUrl.href,
      productionDatabaseUrl: databaseURL!,
    });
    expect((await pool.query("select to_regclass('public.tag_record') as name")).rows[0].name).toBe(
      "tag_record",
    );
    await migrate({ ...input("rename"), allowRetire: true });
    const renamed = await operations("rename", (ops) =>
      ops.note!.list({ asOf: "2026-01-02", select: ["title", "description", "detail"] }),
    );
    expect(renamed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: "Preserve",
          description: "Keep this data",
          detail: "Keep this data",
        }),
      ]),
    );
    await expect(migrate(input("wrongtype"))).rejects.toThrow(/new field/i);
    await expect(migrate(input("retire"))).rejects.toThrow(/--allow-retire/);
    await migrate({ ...input("retire"), allowRetire: true });
    const definition = JSON.parse(
      readFileSync(path.join(releases.get("retire")!, "operation-manifest.json"), "utf8"),
    );
    expect(
      JSON.stringify(
        definition.models.find((model: { name: string }) => model.name === "note").fields,
      ),
    ).not.toContain("detail");
    expect(
      (await pool.query("select detail from note_version where detail is not null")).rows,
    ).toContainEqual({ detail: "Keep this data" });
    await expect(migrate(input("wrongtype"))).rejects.toThrow(/new field/i);
    await operations("retire", async (ops) => {
      await ops.apply({
        effectiveStart: "2026-01-01",
        idempotencyKey: "after-backup",
        writes: [ops.note!.writes.create({ title: "After backup" })],
      });
    });
    const beforeUndo = await record();
    const readCurrent = () => operations("retire", (ops) => ops.note!.list({ asOf: "2026-01-02" }));
    const currentRows = await readCurrent();
    expect(currentRows).toContainEqual(expect.objectContaining({ title: "After backup" }));
    await expect(undo(input("retire"))).rejects.toThrow(/--accept-data-loss/);
    await expect(undo({ ...input("retire"), force: true })).rejects.toThrow(/--accept-data-loss/);
    const unconfirmed = spawnSync("bun", ["run", "migrate:undo", "--force"], {
      cwd: path.join(repositoryRoot, "app"),
      env: { ...process.env, MIGRATION_DATABASE_URL: connectionString },
      encoding: "utf8",
    });
    expect(unconfirmed.status).toBe(1);
    expect(unconfirmed.stderr).toContain("--accept-data-loss");
    expect(await record()).toEqual(beforeUndo);
    expect(await readCurrent()).toEqual(currentRows);

    const result = await undo({ ...input("retire"), acceptDataLoss: true });
    expect(result.sourceCommit).toBe("source-rename");
    expect((await record()).source_commit).toBe("source-rename");
    const restored = await operations("rename", (ops) => ops.note!.list({ asOf: "2026-01-02" }));
    expect(restored).toHaveLength(2);
    expect(restored).toEqual(
      expect.arrayContaining([expect.objectContaining({ description: "Keep this data" })]),
    );
    expect((await migrate(input("rename"))).applied).toBe(false);
  },
  180000,
);

async function killAt(name: string, phase: "restored" | "applied") {
  const worker = path.join(directory, `${name}-worker.ts`);
  writeFileSync(
    worker,
    `import {migrate} from ${JSON.stringify(path.join(repositoryRoot, "app/scripts/migrate.ts"))};
    import {PgDumpRestorePoints} from ${JSON.stringify(path.join(repositoryRoot, "app/scripts/restore-points.ts"))};
    import {Pool} from 'pg';
    const pause = async () => {console.log('CHECKPOINT'); await new Promise(() => setInterval(() => {}, 1000));};
    const restores = new PgDumpRestorePoints({directory:${JSON.stringify(path.join(directory, "backups"))}});
    if (${JSON.stringify(phase)} === 'restored') {
      const create = restores.create.bind(restores);
      restores.create = async (input) => { const point = await create(input); await pause(); return point; };
    } else {
      // Test-owned instrumentation: stop after the real transaction wrote its ledger row.
      const connect = Pool.prototype.connect;
      Pool.prototype.connect = async function() {
        const client = await connect.call(this);
        const query = client.query.bind(client);
        client.query = async (...args) => {
          const result = await query(...args);
          if (typeof args[0] === 'string' && args[0].includes('insert into public.kernel_applied_schema')) await pause();
          return result;
        };
        return client;
      };
    }
    await migrate({databaseUrl: process.env.TEST_WORKER_DATABASE_URL!, releaseDirectory: ${JSON.stringify(releases.get(name))},
      sourceCommit: ${JSON.stringify(`source-${name}`)}, restorePoints: restores, allowRetire: true
    });`,
  );
  const child = spawn("bun", [worker], {
    env: { ...process.env, TEST_WORKER_DATABASE_URL: connectionString },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", (chunk) => {
    errors += String(chunk);
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Worker checkpoint timed out: " + errors));
    }, 60000);
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes("CHECKPOINT")) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Worker exited before checkpoint (${code}): ${errors}`));
    });
  });
  await new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGKILL");
  });
}

suite(
  "real SIGKILL after backup and after SQL apply rolls back; retry applies once",
  async () => {
    for (const [name, phase] of [
      ["interrupted1", "restored"],
      ["interrupted2", "applied"],
    ] as const) {
      const before = (await record()).id;
      await killAt(name, phase);
      expect((await record()).id).toBe(before);
      expect((await migrate({ ...input(name), allowRetire: true })).applied).toBe(true);
      expect((await migrate(input(name))).applied).toBe(false);
      expect(
        (
          await pool.query(
            "select count(*)::int as count from kernel_applied_schema where source_commit=$1",
            [`source-${name}`],
          )
        ).rows[0].count,
      ).toBe(1);
    }
  },
  180000,
);

suite(
  "concurrent migration is refused while another connection holds the advisory lock",
  async () => {
    const client = await pool.connect();
    try {
      await client.query("select pg_advisory_lock(hashtextextended($1,0))", [migrationLock]);
      await expect(migrate(input("interrupted2"))).rejects.toThrow(/Another migration/);
    } finally {
      await client.query("select pg_advisory_unlock(hashtextextended($1,0))", [migrationLock]);
      client.release();
    }
  },
);

suite(
  "Auth membership drives kernel access transactionally without granting runtime owner privileges",
  async () => {
    await migrate({ ...input("membership"), allowRetire: true });
    // A completed schema install must still repair an absent runtime binding.
    await pool.query("drop trigger if exists arrusted_member_sync on public.member");
    await pool.query("delete from kernel_principal_scope where principal_name=$1", [runtimeRole]);
    expect(
      (await migrate({ ...input("membership"), runtimeRole, authRole: runtimeRole })).applied,
    ).toBe(false);
    const runtimePool = new Pool({ connectionString: runtimeUrl.toString() });
    const releaseDirectory = releases.get("membership")!;
    const runtime = createGeneratedAppRuntime({
      databaseUrl: runtimeUrl.toString(),
      releaseDirectory,
      appId: "starter",
      customerId: "starter",
    });
    const definition = JSON.parse(
      readFileSync(path.join(releaseDirectory, "operation-manifest.json"), "utf8"),
    ) as DataDefinition;
    const operations = createDataClient(
      definition,
      runtime.dataContext({
        actorId: "member-proof",
        sourceKind: "test",
        authorize: async () => {},
      }),
    );
    try {
      await runtimePool.query(`insert into "user" (id,name,email,"emailVerified") values ('member-proof','Member','member@example.test',false);
      insert into organization (id,name,slug,"createdAt") values ('starter','Starter','starter',now());
      insert into member (id,"organizationId","userId",role,"createdAt") values ('membership-proof','starter','member-proof','member',now())`);
      expect(await operations.note!.list({ asOf: "2026-01-02" })).toHaveLength(2);
      await operations.apply({
        effectiveStart: "2026-01-01",
        idempotencyKey: "member-write",
        writes: [operations.note!.writes.create({ title: "Member write" })],
      });
      const agent = createDataClient(
        definition,
        runtime.dataContext({
          actorId: "member-proof",
          sourceKind: "agent",
          agent: { turnId: randomUUID() },
          authorize: async () => {},
        }),
      );
      await expect(
        agent.apply({
          effectiveStart: "2026-01-01",
          idempotencyKey: "forbidden-agent-write",
          writes: [agent.note!.writes.create({ title: "Forbidden" })],
        }),
      ).rejects.toThrow();
      await expect(runtimePool.query("select * from note_version")).rejects.toThrow(
        /permission denied/,
      );
      await runtimePool.query("begin");
      await runtimePool.query(`delete from member where id='membership-proof'`);
      await runtimePool.query("rollback");
      expect(await operations.note!.list({ asOf: "2026-01-02" })).toHaveLength(3);
      const sessions = createWorkSessionClient(
        runtime.dataContext({
          actorId: "member-proof",
          sourceKind: "test",
          authorize: async () => {},
        }),
        definition.schemaVersion,
      );
      expect(await sessions.request({ operation: "list" })).toEqual([]);
      await migrate({ ...input("membership-next"), runtimeRole, authRole: runtimeRole });
      await runtimePool.query(`delete from member where id='membership-proof';
        insert into "user" (id,name,email,"emailVerified") values ('new-member','New','new@example.test',false);
        insert into member (id,"organizationId","userId",role,"createdAt") values ('new-membership','starter','new-member','member',now())`);
      await undo({ ...input("membership-next"), acceptDataLoss: true });
      expect(
        (await pool.query("select active from kernel_actor_membership where actor_id='new-member'"))
          .rows[0].active,
      ).toBe(true);
      expect(
        (
          await pool.query(
            "select active from kernel_actor_membership where actor_id='member-proof'",
          )
        ).rows[0].active,
      ).toBe(false);
      await expect(sessions.request({ operation: "list" })).rejects.toThrow(/authoriz|bound/);
    } finally {
      await runtime.close();
      await runtimePool.end();
    }
  },
  120000,
);

suite("rehearsal requires an actual runtime connection", async () => {
  await admin.query(`alter role "${runtimeRole}" nologin`);
  try {
    await expect(
      rehearse({
        ...input("membership"),
        runtimeDatabaseUrl: runtimeUrl.href,
        productionDatabaseUrl: databaseURL!,
      }),
    ).rejects.toThrow(/not permitted to log in/);
  } finally {
    await admin.query(`alter role "${runtimeRole}" login`);
  }
});

suite("Auth checksum and users survive undoing the first app migration", async () => {
  const firstDatabase = `${database}_first`;
  const firstUrl = new URL(connectionString);
  firstUrl.pathname = `/${firstDatabase}`;
  await admin.query(`create database "${firstDatabase}"`);
  // Wait for the actual connection to close before dropping its database.
  const firstClient = new Client({ connectionString: firstUrl.href });
  const firstInput = { ...input("initial"), databaseUrl: firstUrl.href };
  try {
    await firstClient.connect();
    await migrate(firstInput);
    await firstClient.query(
      `insert into "user" (id,name,email,"emailVerified") values ('retained','Retained','retained@example.test',false)`,
    );
    await undo({ ...firstInput, acceptDataLoss: true });
    expect((await firstClient.query('select id from "user"')).rows).toEqual([{ id: "retained" }]);
    expect((await migrate(firstInput)).applied).toBe(true);
    await undo({ ...firstInput, acceptDataLoss: true });
    await firstClient.query(`comment on table "user" is 'arrusted:auth-schema:changed'`);
    await expect(migrate(firstInput)).rejects.toThrow(/retained Auth schema "public".*upgrade plan/);
    await firstClient.query(`comment on table "user" is null`);
    await expect(migrate(firstInput)).rejects.toThrow(/retained Auth schema "public".*upgrade plan/);
    expect((await firstClient.query('select id from "user"')).rows).toEqual([{ id: "retained" }]);
  } finally {
    await firstClient.end();
    const roles = (
      await admin.query("select rolname from pg_roles where starts_with(rolname,$1)", [
        `${firstDatabase}_`,
      ])
    ).rows;
    await admin.query(`drop database "${firstDatabase}" with (force)`);
    for (const { rolname } of roles)
      await admin.query(`drop role "${String(rolname).replaceAll('"', '""')}"`);
  }
});

suite("ordinary owner installs, assigns data roles and repeats the same migration", async () => {
  const ownerDatabase = `${database}_owner`;
  const ownerRole = `${ownerDatabase}_login`;
  const ownerUrl = new URL(connectionString);
  ownerUrl.pathname = `/${ownerDatabase}`;
  ownerUrl.username = ownerRole;
  ownerUrl.password = randomUUID();
  const appUrl = new URL(ownerUrl);
  appUrl.username = `${ownerDatabase}_runtime`;
  appUrl.password = randomUUID();
  const authDatabase = new Pool({ connectionString: appUrl.href });
  try {
    await admin.query(
      `create role "${ownerRole}" login password '${ownerUrl.password}' nosuperuser nobypassrls createrole nocreatedb`,
    );
    await admin.query(`create database "${ownerDatabase}" owner "${ownerRole}"`);
    compile(
      "owner-roles",
      title,
      "",
      `authorization: {
        roles: [{id: "member", label: "Member"}, {id: "approver", label: "Approver"}]
        grants: [
          {role: "member", model: "note", record: {kind: "all"}, operations: ["read"], read_fields: ["$id", "title"]},
          {role: "approver", model: "note", record: {kind: "all"}, operations: ["read"], read_fields: ["$id", "title"]}
        ]
      }`,
    );
    const migration = {
      ...input("owner-roles"),
      databaseUrl: ownerUrl.href,
      ...runtimeRoles(ownerUrl.href, appUrl.href),
    };

    expect((await migrate(migration)).applied).toBe(true);
    expect((await migrate(migration)).applied).toBe(false);

    const person = {
      database: authDatabase,
      email: "operator@example.test",
      organizationId: "starter",
    };
    expect(await addPerson({ ...person, roles: ["approver"] })).toMatchObject({
      createdMembership: true,
    });
    await expect(setPersonRoles({ ...person, roles: ["unknown"] })).rejects.toThrow(
      /Choose data roles declared in the active application schema/,
    );
    expect(await setPersonRoles({ ...person, roles: ["member", "approver"] })).toMatchObject({
      roles: ["member", "approver"],
    });
    expect((await migrate(migration)).applied).toBe(false);
    expect((await authDatabase.query("select arrusted_roles from member")).rows).toEqual([
      { arrusted_roles: ["member", "approver"] },
    ]);
  } finally {
    await authDatabase.end();
    await admin.query(`drop database if exists "${ownerDatabase}" with (force)`);
    const roles = (
      await admin.query<{ rolname: string }>(
        "select rolname from pg_roles where starts_with(rolname,$1) order by rolname = $2",
        [`${ownerDatabase}_`, ownerRole],
      )
    ).rows;
    for (const { rolname } of roles) await admin.query(`drop role "${rolname}"`);
  }
});

suite("apply refuses a missing runtime URL before changing PostgreSQL", async () => {
  const before = (await pool.query("select count(*)::int count from kernel_applied_schema")).rows;
  const result = spawnSync("bun", [path.join(repositoryRoot, "app/scripts/migrate.ts"), "apply"], {
    cwd: directory,
    env: {
      ...process.env,
      MIGRATION_DATABASE_URL: connectionString,
      APP_DATABASE_URL: "",
      AUTH_DATABASE_URL: "",
    },
    encoding: "utf8",
  });
  expect(result.status).toBe(1);
  expect(result.stderr.trim()).toBe(
    "APP_DATABASE_URL is required (separate restricted runtime login).",
  );
  expect((await pool.query("select count(*)::int count from kernel_applied_schema")).rows).toEqual(
    before,
  );
  const rehearsal = spawnSync(
    "bun",
    [path.join(repositoryRoot, "app/scripts/migrate.ts"), "rehearse"],
    {
      cwd: directory,
      env: {
        ...process.env,
        MIGRATION_DATABASE_URL: connectionString,
        APP_DATABASE_URL: runtimeUrl.href,
        AUTH_DATABASE_URL: "",
        PRODUCTION_APP_DATABASE_URL: runtimeUrl.href,
      },
      encoding: "utf8",
    },
  );
  expect(rehearsal.status).toBe(1);
  expect(rehearsal.stderr.trim()).toBe(
    "MIGRATION_DATABASE_URL must not target the production database during rehearsal.",
  );
});

suite(
  "schema-declared non-human actors are provisioned, idempotent, and gated on --allow-retire",
  async () => {
    const actorsDb = `${database}_actors`;
    const actorsRole = `${actorsDb}_runtime`;
    const actorsUrl = new URL(connectionString);
    actorsUrl.pathname = `/${actorsDb}`;
    await admin.query(`create database "${actorsDb}"`);
    await admin.query(
      `create role "${actorsRole}" login password 'local-test-only' nosuperuser nocreatedb nocreaterole nobypassrls`,
    );
    const actorsPool = new Pool({ connectionString: actorsUrl.href });
    const fetchMemberships = async () =>
      (
        await actorsPool.query<{
          actor_id: string;
          actor_kind: string;
          role: string;
          active: boolean;
        }>(
          `select actor_id, actor_kind, role, active
             from kernel_actor_membership
            where principal_name = $1
            order by actor_id`,
          [actorsRole],
        )
      ).rows;
    try {
      const v1 = {
        ...input("actors-v1"),
        databaseUrl: actorsUrl.href,
        runtimeRole: actorsRole,
        authRole: actorsRole,
      };
      expect((await migrate(v1)).applied).toBe(true);
      expect(await fetchMemberships()).toEqual([
        { actor_id: "crm-sync", actor_kind: "service", role: "member", active: true },
        { actor_id: "triage-agent", actor_kind: "agent", role: "member", active: true },
      ]);

      // Idempotent rerun keeps declared actors active and human reconciliation leaves them untouched.
      await actorsPool.query(
        `insert into organization (id,name,slug,"createdAt") values ('starter','Starter','starter',now());
         insert into "user" (id,name,email,"emailVerified") values ('human-1','Human','h@example.test',false);
         insert into member (id,"organizationId","userId",role,"createdAt") values ('m-1','starter','human-1','member',now())`,
      );
      // Recreate the previous catalog names without changing the installed
      // release. Even an identical build must snapshot a naming cutover once.
      await actorsPool.query(`
        alter table kernel_applied_schema rename to autograph_applied_schema;
        alter index kernel_applied_schema_pkey rename to autograph_applied_schema_pkey;
        alter trigger arrusted_member_sync on member rename to autograph_member_kernel;
        alter index arrusted_member_identity rename to autograph_member_identity;
        alter function arrusted_sync_member() rename to autograph_sync_member;
        do $$ begin
          execute format('comment on table "user" is %L',
            replace(obj_description('public.user'::regclass, 'pg_class'), 'arrusted:', 'autograph:'));
        end $$`);
      const beforeCutover = await fetchMemberships();
      // A missing ownership comment cannot hide an active membership binding.
      const marker = (
        await actorsPool.query(
          "select obj_description('public.user'::regclass, 'pg_class') as marker",
        )
      ).rows[0].marker;
      await actorsPool.query('comment on table public."user" is null');
      await expect(migrate({ ...v1, authSchema: "auth_second" })).rejects.toThrow(
        /retained Auth schema "public" is unknown/,
      );
      expect(
        (await actorsPool.query("select to_regnamespace('auth_second') as schema")).rows,
      ).toEqual([{ schema: null }]);
      await actorsPool.query(`comment on table public."user" is '${marker}'`);
      // Rejecting an unexpected login during binding must roll back all renames.
      await expect(migrate({ ...v1, runtimeRole: "wrong_login" })).rejects.toThrow(
        /already bound to runtime login/,
      );
      expect(
        (await actorsPool.query("select count(*) from autograph_applied_schema")).rows,
      ).toEqual([{ count: "1" }]);
      expect((await migrate(v1)).applied).toBe(true);
      expect((await migrate(v1)).applied).toBe(false);
      expect(await fetchMemberships()).toEqual(beforeCutover);
      expect((await actorsPool.query("select count(*) from kernel_applied_schema")).rows).toEqual([
        { count: "2" },
      ]);
      await actorsPool.query(`delete from member where id = 'm-1'`);
      expect((await migrate(v1)).applied).toBe(false);
      expect((await fetchMemberships()).filter((row) => row.actor_kind !== "human")).toEqual([
        { actor_id: "crm-sync", actor_kind: "service", role: "member", active: true },
        { actor_id: "triage-agent", actor_kind: "agent", role: "member", active: true },
      ]);

      // Removing a declared non-human actor requires --allow-retire.
      const v2 = {
        ...input("actors-v2"),
        databaseUrl: actorsUrl.href,
        runtimeRole: actorsRole,
        authRole: actorsRole,
      };
      await expect(migrate(v2)).rejects.toThrow(/triage-agent.*--allow-retire/);
      expect(
        (await fetchMemberships()).find((row) => row.actor_id === "triage-agent")?.active,
      ).toBe(true);

      // With allowRetire, the removed actor is deactivated and the new connector is bound.
      expect((await migrate({ ...v2, allowRetire: true })).applied).toBe(true);
      expect((await fetchMemberships()).filter((row) => row.actor_kind !== "human")).toEqual([
        { actor_id: "billing-sync", actor_kind: "service", role: "member", active: true },
        { actor_id: "crm-sync", actor_kind: "service", role: "member", active: true },
        { actor_id: "triage-agent", actor_kind: "agent", role: "member", active: false },
      ]);
    } finally {
      await actorsPool.end();
      const roles = (
        await admin.query("select rolname from pg_roles where starts_with(rolname,$1)", [
          `${actorsDb}_`,
        ])
      ).rows;
      await admin.query(`drop database "${actorsDb}" with (force)`);
      for (const { rolname } of roles)
        await admin.query(`drop role "${String(rolname).replaceAll('"', '""')}"`);
    }
  },
  120000,
);

suite("app-managed identity leaves users and human memberships to the app", async () => {
  const db = `${database}_owned`;
  const login = `${db}_runtime`;
  const target = new URL(connectionString);
  target.pathname = `/${db}`;
  await admin.query(`create database "${db}"`);
  const owner = new Pool({ connectionString: target.href });
  const current = {
    ...input("actors-v1"),
    databaseUrl: target.href,
    identity: "app" as const,
    runtimeRole: login,
  };
  try {
    await admin.query(`create role "${login}" login password 'local-test-only'`);
    await owner.query(`create table member (external_id text primary key);
      insert into member values ('existing'); create table "user" (external_id text)`);
    await expect(migrate({ ...current, authSchema: "public" })).rejects.toThrow(/AUTH_SCHEMA/);
    await expect(migrate({ ...current, authRole: login })).rejects.toThrow(/AUTH_DATABASE_URL/);
    const before = await owner.query(
      "select oid, relacl from pg_class where oid='member'::regclass",
    );
    await expect(migrate(current)).rejects.toThrow(/dedicated Arrusted database/);
    expect(
      (await owner.query("select oid, relacl from pg_class where oid='member'::regclass")).rows,
    ).toEqual(before.rows);
    expect((await owner.query("select * from member")).rows).toEqual([{ external_id: "existing" }]);
    expect(
      (await owner.query("select to_regclass('public.kernel_applied_schema') as ledger")).rows[0]
        .ledger,
    ).toBeNull();
    await owner.query('drop table member, "user"');
    await expect(migrate({ ...current, runtimeRole: undefined })).rejects.toThrow(/runtimeRole/);
    await admin.query(`alter role "${login}" createdb`);
    try {
      await expect(migrate(current)).rejects.toThrow(
        /protected_installer_identity_mismatch: .*elevated privileges.*restricted PostgreSQL login/,
      );
    } finally {
      await admin.query(`alter role "${login}" nocreatedb`);
    }
    expect((await migrate(current)).applied).toBe(true);
    await owner.query("alter table kernel_applied_schema rename to autograph_applied_schema");
    await owner.query("create table kernel_applied_schema (id uuid)");
    await expect(migrate(current)).rejects.toThrow(/two migration ledgers/);
    await owner.query("drop table kernel_applied_schema");
    expect((await migrate(current)).applied).toBe(true);
    expect((await migrate(current)).applied).toBe(false);
    expect(
      (await owner.query("select to_regclass('public.autograph_applied_schema') as old")).rows,
    ).toEqual([{ old: null }]);
    const binding = await owner.query("select kernel_bind_actor_membership($1::jsonb) as result", [
      {
        principal_name: login,
        app_id: "starter",
        customer_id: "starter",
        actor_id: "app-user",
        role: "editor",
        actor_kind: "human",
        active: true,
        fence_generation: 1,
      },
    ]);
    expect(binding.rows[0].result.ok).toBe(true);
    expect((await migrate(current)).applied).toBe(false);
    const appConnection = new URL(target);
    appConnection.username = login;
    appConnection.password = "local-test-only";
    await rehearse({
      ...current,
      runtimeDatabaseUrl: appConnection.href,
      productionDatabaseUrl: databaseURL!,
    });
    await expect(migrate({ ...current, identity: undefined })).rejects.toThrow(
      /Identity mode differs/,
    );
    await expect(
      undo({ databaseUrl: target.href, acceptDataLoss: true, force: true }),
    ).rejects.toThrow(/app-managed identity/);
    const authObjects = await owner.query(`select
      to_regclass('public."oauthConsent"') as consent,
      to_regclass('public."user"') as users,
      to_regclass('public.member') as members,
      to_regprocedure('public.arrusted_sync_member()') as sync`);
    expect(authObjects.rows).toEqual([{ consent: null, users: null, members: null, sync: null }]);
    const activeActors = async () => {
      const result = await owner.query(
        "select actor_id from kernel_actor_membership where principal_name=$1 and active order by actor_id",
        [login],
      );
      return result.rows.map((row) => row.actor_id);
    };
    expect(await activeActors()).toEqual(["app-user", "crm-sync", "triage-agent"]);
    const { rows } = await owner.query(
      "select restore_point from kernel_applied_schema order by applied_at",
    );
    const point = rows[0].restore_point;
    const archive = spawnSync("pg_restore", ["--list", point.path], { encoding: "utf8" });
    expect(archive.status).toBe(0);
    expect(archive.stdout).toContain("TABLE DATA public kernel_applied_schema");

    const next = { ...current, releaseDirectory: releases.get("actors-v2")!, allowRetire: true };
    const alternate = `${login}_alt`;
    await admin.query(`create role "${alternate}" login password 'local-test-only'`);
    await expect(migrate({ ...current, runtimeRole: alternate })).rejects.toThrow(
      /already bound to runtime login/,
    );
    await expect(migrate({ ...next, runtimeRole: undefined })).rejects.toThrow(/runtimeRole/);
    await expect(migrate({ ...next, runtimeRole: alternate })).rejects.toThrow(
      /already bound to runtime login/,
    );
    expect((await owner.query("select count(*) from kernel_applied_schema")).rows[0].count).toBe(
      "2",
    );
    expect(
      (
        await owner.query("select 1 from kernel_principal_scope where principal_name=$1", [
          alternate,
        ])
      ).rows,
    ).toEqual([]);
    expect(await activeActors()).toEqual(["app-user", "crm-sync", "triage-agent"]);
    await owner.query(
      `insert into kernel_actor_membership
         (principal_name, app_id, customer_id, actor_id, role, actor_kind, active, fence_generation)
       values ($1, 'starter', 'starter', 'billing-sync', 'member', 'human', false, 0)`,
      [login],
    );
    await expect(migrate(next)).rejects.toThrow(/human membership/);
    const collision = await owner.query(
      "select actor_kind, active from kernel_actor_membership where actor_id='billing-sync'",
    );
    expect(collision.rows).toEqual([{ actor_kind: "human", active: false }]);
    expect(await activeActors()).toEqual(["app-user", "crm-sync", "triage-agent"]);
    await owner.query("delete from kernel_actor_membership where actor_id='billing-sync'");
    expect((await migrate(next)).applied).toBe(true);
    expect(await activeActors()).toEqual(["app-user", "billing-sync", "crm-sync"]);
  } finally {
    await owner.end();
    await admin.query(`drop database "${db}" with (force)`);
    await admin.query(`drop role if exists "${login}_alt"`);
  }
});
