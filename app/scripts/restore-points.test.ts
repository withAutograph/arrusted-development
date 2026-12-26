import { describe, expect, spyOn, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { compileApp, repositoryRoot } from "./compile";
import { migrate, runtimeRoles, undo } from "./migrate";
import {
  installGeneratedAppRuntime,
  createGeneratedAppRuntime,
} from "../../packages/generated-app-runtime/server";
import { createDataClient, type DataDefinition } from "../../packages/generated-app-runtime/data";
import {
  NeonRestorePoints,
  PgDumpRestorePoints,
  connection,
  discoverVersionedPostgresDirs,
  parsePostgresClientMajor,
  restorePointsFromEnvironment,
  restoreTarget,
  sanitizeRestoreSqlFile,
  type RestorePoints,
} from "./restore-points";

test("target identity ignores password rotation but refuses target overrides", () => {
  expect(restoreTarget("postgres://owner:one@localhost:55432/app")).toBe(
    restoreTarget("postgres://owner:two@localhost:55432/app"),
  );
  expect(() => restoreTarget("postgres://owner:one@localhost/app?host=other")).toThrow(
    "Unsupported",
  );
});

test("libpq receives hosted certificate verification without target overrides or inherited PG settings", () => {
  const previous = process.env.PGOPTIONS;
  process.env.PGOPTIONS = "-c search_path=elsewhere";
  try {
    const { env } = connection("postgres://owner:p%40ss@ep-host.example/app?sslmode=verify-full");
    expect(env).toMatchObject({
      PGHOST: "ep-host.example",
      PGDATABASE: "app",
      PGUSER: "owner",
      PGPASSWORD: "p@ss",
      PGSSLMODE: "verify-full",
      PGSSLROOTCERT: "system",
      PGPASSFILE: "/dev/null",
    });
    expect(env.PGOPTIONS).toBeUndefined();
    expect(
      connection("postgres://owner:p@ep-host.example/app?sslmode=verify-full&sslrootcert=system")
        .env.PGSSLROOTCERT,
    ).toBe("system");
    expect(
      connection(
        "postgres://owner:p@ep-host.example/app?sslmode=verify-full&sslrootcert=%2Fcerts%2Fca.pem",
      ).env.PGSSLROOTCERT,
    ).toBe("/certs/ca.pem");
    expect(() => connection("postgres://owner:p@ep-host.example/app?service=elsewhere")).toThrow(
      "Unsupported",
    );
  } finally {
    if (previous === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = previous;
  }
});

test("Neon snapshots are polled and restored through an archive without resetting the target", async () => {
  const databaseUrl = "postgres://owner:secret@ep-target.example/app";
  const targetEndpoint = {
    id: "ep-target",
    host: "ep-target.example",
    branch_id: "br-target",
    type: "read_write",
  };
  const backupEndpoint = {
    id: "ep-backup",
    host: "ep-backup.example",
    branch_id: "br-backup",
    type: "read_only",
  };
  const calls: string[] = [];
  const dumpCalls: unknown[] = [];
  const dumps: RestorePoints = {
    async create(input) {
      dumpCalls.push(input);
      return {
        kind: "pg_dump",
        id: input.id,
        target: restoreTarget(input.databaseUrl),
        path: "/test/archive",
        sha256: "hash",
      };
    },
    async restore(input) {
      dumpCalls.push(input);
    },
  };
  const mockedFetch = (async (input: string | URL | Request, options?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${options?.method} ${url.pathname}`);
    let result: unknown;
    if (url.pathname.endsWith("/endpoints"))
      result = { endpoints: [targetEndpoint, backupEndpoint] };
    else if (url.pathname.endsWith("/branches")) {
      expect(JSON.parse(String(options?.body))).toEqual({
        branch: { name: "restore-test", parent_id: "br-target" },
        endpoints: [{ type: "read_only" }],
      });
      result = {
        branch: { id: "br-backup", parent_id: "br-target" },
        endpoints: [backupEndpoint],
        operations: [{ id: "operation", status: "running" }],
      };
    } else if (url.pathname.endsWith("/operations/operation"))
      result = { operation: { id: "operation", status: "finished" } };
    else if (url.pathname.endsWith("/branches/br-backup"))
      result = { branch: { id: "br-backup", parent_id: "br-target" } };
    else if (url.pathname.endsWith("/connection_uri")) {
      expect(url.searchParams.get("endpoint_id")).toBe("ep-backup");
      expect(url.searchParams.get("database_name")).toBe("app");
      result = { uri: "postgres://owner:snapshot-secret@ep-backup.example/app" };
    } else throw new Error("Unexpected provider request");
    return Response.json(result);
  }) as typeof fetch;
  const adapter = new NeonRestorePoints({
    apiKey: "test-key",
    projectId: "project",
    branchId: "br-target",
    fetch: mockedFetch,
    dumps,
    pollIntervalMs: 0,
  });
  const point = await adapter.create({ databaseUrl, id: "test" });
  const expectedRestoredId = randomUUID();
  await adapter.restore({ databaseUrl, point, expectedRestoredId });
  expect(calls.filter((call) => call.startsWith("POST"))).toEqual([
    "POST /api/v2/projects/project/branches",
  ]);
  expect(calls).toContain("GET /api/v2/projects/project/operations/operation");
  expect(dumpCalls).toHaveLength(2);
  expect(dumpCalls[1]).toMatchObject({
    databaseUrl,
    expectedRestoredId,
    point: { target: restoreTarget(databaseUrl) },
  });
  await expect(
    adapter.restore({ databaseUrl: "postgres://owner:secret@ep-other.example/app", point }),
  ).rejects.toThrow("does not belong");
});

test("Neon failed snapshot operation prevents successful restore-point creation", async () => {
  const adapter = new NeonRestorePoints({
    apiKey: "test",
    projectId: "project",
    branchId: "br-target",
    fetch: (async (input) => {
      if (String(input).endsWith("/endpoints"))
        return Response.json({
          endpoints: [{ host: "ep-target.example", branch_id: "br-target", type: "read_write" }],
        });
      return Response.json({ operations: [{ id: "failed", status: "failed" }] });
    }) as typeof fetch,
  });
  await expect(
    adapter.create({ databaseUrl: "postgres://owner:secret@ep-target.example/app", id: "failed" }),
  ).rejects.toThrow("operation failed");
});

test("Neon branch_restore restores via Neon API without pg_dump/psql, and default pg_dump fails loudly without libpq", async () => {
  const databaseUrl = "postgres://owner:secret@ep-target.example/app";
  const events: string[] = [];
  let restoreBody: { source_branch_id?: string; preserve_under_name?: string } | undefined;
  let polls = 0;

  const mockedFetch = (async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    events.push(`${method} ${url.pathname}`);
    if (url.pathname.endsWith("/endpoints")) {
      return Response.json({
        endpoints: [
          {
            id: "ep-target",
            host: "ep-target.example",
            branch_id: "br-target",
            type: "read_write",
          },
          { id: "ep-backup", host: "ep-backup.example", branch_id: "br-backup", type: "read_only" },
        ],
      });
    }
    if (url.pathname.endsWith("/branches/br-target/databases")) {
      return Response.json({ databases: [{ name: "app" }] });
    }
    if (url.pathname.endsWith("/branches/br-backup")) {
      // Simulate a snapshot reparented onto a `pre-undo-*` branch from an earlier restore.
      return Response.json({
        branch: { id: "br-backup", parent_id: "br-pre-undo-prev", name: "restore-m1" },
      });
    }
    if (url.pathname.endsWith("/branches/br-pre-undo-prev")) {
      return Response.json({
        branch: { id: "br-pre-undo-prev", parent_id: null, name: "pre-undo-br-target-m2-abcdef12" },
      });
    }
    if (method === "POST" && url.pathname.endsWith("/branches/br-target/restore")) {
      restoreBody = JSON.parse(String(init?.body ?? "{}")) as typeof restoreBody;
      return Response.json({
        branch: { id: "br-target" },
        operations: [{ id: "op-restore", status: "running" }],
      });
    }
    if (url.pathname.endsWith("/operations/op-restore")) {
      polls += 1;
      return Response.json({
        operation: { id: "op-restore", status: polls >= 1 ? "finished" : "running" },
      });
    }
    throw new Error(`Unexpected Neon API call: ${method} ${url.pathname}`);
  }) as typeof fetch;

  const point = {
    kind: "neon" as const,
    id: "m1",
    target: restoreTarget(databaseUrl),
    projectId: "project",
    branchId: "br-target",
    backupBranchId: "br-backup",
    endpointId: "ep-backup",
  };

  // Default mode (pg_dump) refuses loudly when libpq is missing instead of silently rolling back Auth tables.
  const defaultNoLibpq = new NeonRestorePoints({
    apiKey: "test-key",
    projectId: "project",
    branchId: "br-target",
    hasLibpq: () => false,
    fetch: mockedFetch,
  });
  await expect(defaultNoLibpq.restore({ databaseUrl, point })).rejects.toThrow(
    /NEON_UNDO_MODE=branch_restore/,
  );

  const dumps: RestorePoints = {
    async create() {
      throw new Error("pg_dump must not be called in branch_restore mode");
    },
    async restore() {
      throw new Error("pg_restore must not be called in branch_restore mode");
    },
  };
  const verified: { id?: string | null; hash: string | null }[] = [];
  const expectedRestoredId = randomUUID();
  const expectedRestoredHash = "a".repeat(64);
  const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const adapter = new NeonRestorePoints({
      apiKey: "test-key",
      projectId: "project",
      branchId: "br-target",
      mode: "branch_restore",
      hasLibpq: () => false,
      fetch: mockedFetch,
      dumps,
      verifyExpectedAppliedId: async ({ expectedAppliedId }) => {
        events.push(`verifyExpectedAppliedId:${expectedAppliedId}`);
      },
      verifyRestoredHash: async ({ expectedRestoredId, expectedRestoredHash }) => {
        events.push("verifyRestoredHash");
        verified.push({ id: expectedRestoredId, hash: expectedRestoredHash });
      },
      pollIntervalMs: 0,
    });
    await adapter.restore({
      databaseUrl,
      point,
      expectedAppliedId: "11111111-1111-4111-8111-111111111111",
      expectedRestoredId,
      expectedRestoredHash,
      beforeRestore: async () => {
        events.push("beforeRestore");
      },
    });
  } finally {
    warnSpy.mockRestore();
  }

  expect(restoreBody?.source_branch_id).toBe("br-backup");
  expect(restoreBody?.preserve_under_name).toMatch(/^pre-undo-br-target-m1-[a-f0-9]{8}$/);
  expect(verified).toEqual([{ id: expectedRestoredId, hash: expectedRestoredHash }]);
  // Advisory lock stays held across Neon branch restore (beforeRestore is only for psql handoff).
  expect(events).not.toContain("beforeRestore");
  expect(
    events.indexOf("verifyExpectedAppliedId:11111111-1111-4111-8111-111111111111"),
  ).toBeGreaterThan(-1);
  expect(
    events.indexOf("verifyExpectedAppliedId:11111111-1111-4111-8111-111111111111"),
  ).toBeLessThan(events.indexOf("POST /api/v2/projects/project/branches/br-target/restore"));
  expect(events.indexOf("POST /api/v2/projects/project/branches/br-target/restore")).toBeLessThan(
    events.indexOf("verifyRestoredHash"),
  );
  expect(events.some((event) => event.includes("connection_uri"))).toBe(false);
});

test("Neon branch_restore rejects mismatched lineage, failed operations, and hash mismatches; pg_dump mode does not silently fall back", async () => {
  const databaseUrl = "postgres://owner:secret@ep-target.example/app";
  const basePoint = {
    kind: "neon" as const,
    id: "m1",
    target: restoreTarget(databaseUrl),
    projectId: "project",
    branchId: "br-target",
    backupBranchId: "br-backup",
    endpointId: "ep-backup",
  };

  // 1. Reparented branch with an unrelated name is rejected even if its parent starts with pre-undo-.
  const wrongNameAdapter = new NeonRestorePoints({
    apiKey: "k",
    projectId: "project",
    branchId: "br-target",
    mode: "branch_restore",
    fetch: (async (input) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname.endsWith("/endpoints")) {
        return Response.json({
          endpoints: [
            {
              id: "ep-target",
              host: "ep-target.example",
              branch_id: "br-target",
              type: "read_write",
            },
            {
              id: "ep-backup",
              host: "ep-backup.example",
              branch_id: "br-backup",
              type: "read_only",
            },
          ],
        });
      }
      if (pathname.endsWith("/branches/br-backup")) {
        return Response.json({
          branch: { id: "br-backup", parent_id: "br-pre-undo", name: "other-branch" },
        });
      }
      throw new Error(`Unexpected: ${pathname}`);
    }) as typeof fetch,
  });
  await expect(wrongNameAdapter.restore({ databaseUrl, point: basePoint })).rejects.toThrow(
    "Snapshot branch lineage",
  );

  // 1b. Snapshot branched off an unrelated intermediate child (br-target -> br-dev -> restore-m1) is rejected.
  const unrelatedParentAdapter = new NeonRestorePoints({
    apiKey: "k",
    projectId: "project",
    branchId: "br-target",
    mode: "branch_restore",
    fetch: (async (input) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname.endsWith("/endpoints")) {
        return Response.json({
          endpoints: [
            {
              id: "ep-target",
              host: "ep-target.example",
              branch_id: "br-target",
              type: "read_write",
            },
            {
              id: "ep-backup",
              host: "ep-backup.example",
              branch_id: "br-backup",
              type: "read_only",
            },
          ],
        });
      }
      if (pathname.endsWith("/branches/br-backup")) {
        return Response.json({
          branch: { id: "br-backup", parent_id: "br-dev", name: "restore-m1" },
        });
      }
      if (pathname.endsWith("/branches/br-dev")) {
        return Response.json({
          branch: { id: "br-dev", parent_id: "br-target", name: "dev-branch" },
        });
      }
      throw new Error(`Unexpected: ${pathname}`);
    }) as typeof fetch,
  });
  await expect(unrelatedParentAdapter.restore({ databaseUrl, point: basePoint })).rejects.toThrow(
    "Snapshot branch lineage",
  );

  // 2. Failed Neon restore operation throws before hash verification.
  const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const failedOpAdapter = new NeonRestorePoints({
      apiKey: "k",
      projectId: "project",
      branchId: "br-target",
      mode: "branch_restore",
      pollIntervalMs: 0,
      fetch: (async (input, init) => {
        const pathname = new URL(String(input)).pathname;
        if (pathname.endsWith("/endpoints")) {
          return Response.json({
            endpoints: [
              {
                id: "ep-target",
                host: "ep-target.example",
                branch_id: "br-target",
                type: "read_write",
              },
              {
                id: "ep-backup",
                host: "ep-backup.example",
                branch_id: "br-backup",
                type: "read_only",
              },
            ],
          });
        }
        if (pathname.endsWith("/branches/br-backup")) {
          return Response.json({
            branch: { id: "br-backup", parent_id: "br-target", name: "restore-m1" },
          });
        }
        if (pathname.endsWith("/branches/br-target/databases")) {
          return Response.json({ databases: [{ name: "app" }] });
        }
        if (init?.method === "POST" && pathname.endsWith("/branches/br-target/restore")) {
          return Response.json({ operations: [{ id: "op-fail", status: "failed" }] });
        }
        throw new Error(`Unexpected: ${pathname}`);
      }) as typeof fetch,
    });
    await expect(failedOpAdapter.restore({ databaseUrl, point: basePoint })).rejects.toThrow(
      "operation failed",
    );
  } finally {
    warnSpy.mockRestore();
  }

  // 3. Explicit mode: "pg_dump" does not silently fall back to branch_restore even when hasLibpq() is false.
  let dumpCreateCalled = false;
  const pgDumpOnlyAdapter = new NeonRestorePoints({
    apiKey: "k",
    projectId: "project",
    branchId: "br-target",
    mode: "pg_dump",
    hasLibpq: () => false,
    dumps: {
      async create() {
        dumpCreateCalled = true;
        throw new Error("libpq missing");
      },
      async restore() {
        throw new Error("should not reach restore");
      },
    },
    fetch: (async (input) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname.endsWith("/endpoints")) {
        return Response.json({
          endpoints: [
            {
              id: "ep-target",
              host: "ep-target.example",
              branch_id: "br-target",
              type: "read_write",
            },
            {
              id: "ep-backup",
              host: "ep-backup.example",
              branch_id: "br-backup",
              type: "read_only",
            },
          ],
        });
      }
      if (pathname.endsWith("/branches/br-backup")) {
        return Response.json({
          branch: { id: "br-backup", parent_id: "br-target", name: "restore-m1" },
        });
      }
      if (pathname.endsWith("/connection_uri")) {
        return Response.json({ uri: "postgres://owner:secret@ep-backup.example/app" });
      }
      throw new Error(`Unexpected: ${pathname}`);
    }) as typeof fetch,
  });
  await expect(pgDumpOnlyAdapter.restore({ databaseUrl, point: basePoint })).rejects.toThrow(
    "libpq missing",
  );
  expect(dumpCreateCalled).toBe(true);

  // 4. Post-restore hash verification mismatch propagates cleanly.
  const warnSpy2 = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const hashMismatchAdapter = new NeonRestorePoints({
      apiKey: "k",
      projectId: "project",
      branchId: "br-target",
      mode: "branch_restore",
      pollIntervalMs: 0,
      verifyRestoredHash: async () => {
        throw new Error("Restored migration history does not match expected predecessor");
      },
      fetch: (async (input, init) => {
        const pathname = new URL(String(input)).pathname;
        if (pathname.endsWith("/endpoints")) {
          return Response.json({
            endpoints: [
              {
                id: "ep-target",
                host: "ep-target.example",
                branch_id: "br-target",
                type: "read_write",
              },
              {
                id: "ep-backup",
                host: "ep-backup.example",
                branch_id: "br-backup",
                type: "read_only",
              },
            ],
          });
        }
        if (pathname.endsWith("/branches/br-backup")) {
          return Response.json({
            branch: { id: "br-backup", parent_id: "br-target", name: "restore-m1" },
          });
        }
        if (pathname.endsWith("/branches/br-target/databases")) {
          return Response.json({ databases: [{ name: "app" }] });
        }
        if (init?.method === "POST" && pathname.endsWith("/branches/br-target/restore")) {
          return Response.json({ operations: [{ id: "op-ok", status: "finished" }] });
        }
        throw new Error(`Unexpected: ${pathname}`);
      }) as typeof fetch,
    });
    await expect(
      hashMismatchAdapter.restore({
        databaseUrl,
        point: basePoint,
        expectedRestoredHash: "b".repeat(64),
      }),
    ).rejects.toThrow("Restored migration history does not match expected predecessor");

    // 5. Shared Neon branch with multiple databases is refused unless force: true is passed.
    let sharedRestoreCalled = false;
    const sharedBranchAdapter = new NeonRestorePoints({
      apiKey: "k",
      projectId: "project",
      branchId: "br-target",
      mode: "branch_restore",
      pollIntervalMs: 0,
      fetch: (async (input, init) => {
        const pathname = new URL(String(input)).pathname;
        if (pathname.endsWith("/endpoints")) {
          return Response.json({
            endpoints: [
              {
                id: "ep-target",
                host: "ep-target.example",
                branch_id: "br-target",
                type: "read_write",
              },
              {
                id: "ep-backup",
                host: "ep-backup.example",
                branch_id: "br-backup",
                type: "read_only",
              },
            ],
          });
        }
        if (pathname.endsWith("/branches/br-backup")) {
          return Response.json({
            branch: { id: "br-backup", parent_id: "br-target", name: "restore-m1" },
          });
        }
        if (pathname.endsWith("/branches/br-target/databases")) {
          return Response.json({ databases: [{ name: "app" }, { name: "sibling_app" }] });
        }
        if (init?.method === "POST" && pathname.endsWith("/branches/br-target/restore")) {
          sharedRestoreCalled = true;
          return Response.json({ operations: [{ id: "op-ok", status: "finished" }] });
        }
        throw new Error(`Unexpected: ${pathname}`);
      }) as typeof fetch,
    });
    await expect(sharedBranchAdapter.restore({ databaseUrl, point: basePoint })).rejects.toThrow(
      /multiple databases \(app, sibling_app\)/,
    );
    expect(sharedRestoreCalled).toBe(false);
    await sharedBranchAdapter.restore({ databaseUrl, point: basePoint, force: true });
    expect(sharedRestoreCalled).toBe(true);
  } finally {
    warnSpy2.mockRestore();
  }
});

test("restorePointsFromEnvironment validates NEON_UNDO_MODE", () => {
  const prev = {
    NEON_API_KEY: process.env.NEON_API_KEY,
    NEON_PROJECT_ID: process.env.NEON_PROJECT_ID,
    NEON_BRANCH_ID: process.env.NEON_BRANCH_ID,
    NEON_UNDO_MODE: process.env.NEON_UNDO_MODE,
  };
  try {
    process.env.NEON_API_KEY = "k";
    process.env.NEON_PROJECT_ID = "p";
    process.env.NEON_BRANCH_ID = "b";
    process.env.NEON_UNDO_MODE = "branch_restore";
    expect(restorePointsFromEnvironment()).toBeInstanceOf(NeonRestorePoints);
    process.env.NEON_UNDO_MODE = "bogus";
    expect(() => restorePointsFromEnvironment()).toThrow(/Invalid NEON_UNDO_MODE/);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// Explicit disposable-server input only. Each test creates and drops its own database.
describe.skipIf(!process.env.RESTORE_POINTS_TEST_DATABASE_URL)("PostgreSQL restore", () => {
  test("undo requires effective database ownership before inspecting migration history", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    const database = `undo_preflight_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const owner = `${database}_owner`;
    const inheriting = `${database}_inheriting`;
    const noInherit = `${database}_noinherit`;
    const unrelated = `${database}_unrelated`;
    const roles = [owner, inheriting, noInherit, unrelated];
    const adminUrl = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    adminUrl.pathname = `/${database}`;
    const url = new URL(adminUrl);
    url.password = "local-test-only";
    const undoAs = (role: string) => {
      url.username = role;
      return undo({ databaseUrl: url.href, acceptDataLoss: true });
    };
    await admin.connect();
    try {
      await admin.query(`
        CREATE ROLE "${owner}" LOGIN PASSWORD 'local-test-only';
        CREATE ROLE "${inheriting}" LOGIN INHERIT PASSWORD 'local-test-only';
        CREATE ROLE "${noInherit}" LOGIN NOINHERIT PASSWORD 'local-test-only';
        CREATE ROLE "${unrelated}" LOGIN PASSWORD 'local-test-only';
        GRANT "${owner}" TO "${inheriting}", "${noInherit}";
      `);
      await admin.query(`CREATE DATABASE "${database}" OWNER "${owner}"`);

      await expect(undoAs(owner)).rejects.toThrow("There is no migration to undo.");
      await expect(undoAs(inheriting)).rejects.toThrow("There is no migration to undo.");
      const ownershipError =
        "protected_installer_identity_mismatch: The connected migration login must own the database or inherit the database owner's privileges. Superusers must own the database directly.";
      await expect(undoAs(noInherit)).rejects.toThrow(ownershipError);
      await expect(undoAs(unrelated)).rejects.toThrow(ownershipError);
      await expect(undo({ databaseUrl: adminUrl.href, acceptDataLoss: true })).rejects.toThrow(
        ownershipError,
      );

      await admin.query(
        `ALTER ROLE "${inheriting}" IN DATABASE "${database}" SET search_path TO pg_catalog`,
      );
      await expect(undoAs(inheriting)).rejects.toThrow(
        /protected_installer_identity_mismatch: .*search_path/,
      );
      await admin.query(`ALTER ROLE "${inheriting}" IN DATABASE "${database}" RESET search_path`);
      await admin.query(
        `ALTER ROLE "${inheriting}" IN DATABASE "${database}" SET role TO "${owner}"`,
      );
      await expect(undoAs(inheriting)).rejects.toThrow(
        /protected_installer_identity_mismatch: .*active role.*persistent role default.*reconnect/,
      );
    } finally {
      try {
        await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
        await admin.query(`DROP ROLE IF EXISTS ${roles.map((role) => `"${role}"`).join(", ")}`);
      } finally {
        await admin.end();
      }
    }
  });

  test("non-superuser database owner can undo an imported app migration with owners and ACLs intact", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    await admin.connect();
    const database = `undo_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const owner = `${database}_owner`;
    const cloudAdmin = `${database}_cloud_admin`;
    const neonSuperuser = `${database}_neon_superuser`;
    await mkdir(join(repositoryRoot, "app/.local"), { recursive: true });
    const directory = await mkdtemp(join(repositoryRoot, "app/.local/undo-owner-"));
    const url = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    url.pathname = `/${database}`;
    url.username = owner;
    url.password = "local-owner-password";
    const runtimeUrl = new URL(url);
    runtimeUrl.username = `${database}_login`;
    runtimeUrl.password = "local-runtime-password-at-least-32-characters";
    const client = new pg.Client({ connectionString: url.href });
    const providerUrl = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    providerUrl.pathname = `/${database}`;
    const provider = new pg.Client({ connectionString: providerUrl.href });
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    const restorePoints = new PgDumpRestorePoints({ directory: join(directory, "backups") });
    const source = join(directory, "fixture.cue");
    const releaseDirectory = join(directory, ".generated/release");
    const compile = async (extra = "") => {
      await writeFile(
        source,
        `package schema
        manifest: #AppManifest & { app_id: "starter", customer_id: "starter", version: "undo",
          models: [{id: "note", kind: "entity", label: "Note", fields: [
            {id: "title", label: "Title", type: "text", required: true}${extra}]}] }`,
      );
      compileApp({ source, outputDirectory: releaseDirectory });
    };
    const input = {
      databaseUrl: url.href,
      releaseDirectory,
      restorePoints,
      ...runtimeRoles(url.href, runtimeUrl.href),
    };
    const authTables = [
      ...(
        await readFile(new URL("../../packages/auth/schema.sql", import.meta.url), "utf8")
      ).matchAll(/create table "([^"]+)"/g),
    ].map((match) => match[1]!);
    // Compare catalog ACLs including grantors, not merely effective privileges.
    const permissions = async () =>
      (
        await client.query(
          `
      SELECT 'function' AS kind, p.oid::regprocedure::text AS name, proowner AS owner, proacl::text AS acl
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
      UNION ALL
      SELECT CASE WHEN c.relname = ANY($1) OR EXISTS (
          SELECT 1 FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid
          WHERE i.indexrelid=c.oid AND t.relname = ANY($1)
        ) THEN 'auth relation' ELSE 'relation' END, relname, relowner, relacl::text
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
      UNION ALL
      SELECT 'schema', nspname, nspowner, nspacl::text FROM pg_namespace WHERE nspname='public'
      UNION ALL
      SELECT 'default', defaclobjtype::text, defaclrole, defaclacl::text FROM pg_default_acl
      ORDER BY kind, name, owner`,
          [authTables],
        )
      ).rows;
    try {
      await admin.query(`CREATE ROLE "${owner}" LOGIN PASSWORD 'local-owner-password'
        NOSUPERUSER CREATEROLE CREATEDB BYPASSRLS`);
      await admin.query(`CREATE DATABASE "${database}" OWNER "${owner}"`);
      await admin.query(
        `CREATE ROLE "${cloudAdmin}" NOLOGIN; CREATE ROLE "${neonSuperuser}" NOLOGIN`,
      );
      await provider.connect();
      await provider.query(`SET ROLE "${cloudAdmin}";
        ALTER DEFAULT PRIVILEGES FOR ROLE "${cloudAdmin}" IN SCHEMA public GRANT ALL ON TABLES TO "${neonSuperuser}";
        ALTER DEFAULT PRIVILEGES FOR ROLE "${cloudAdmin}" IN SCHEMA public GRANT ALL ON SEQUENCES TO "${neonSuperuser}";
        RESET ROLE;`);
      await client.connect();
      expect(
        (
          await client.query(
            "SELECT pg_has_role(current_user,$1,'MEMBER') AS cloud, pg_has_role(current_user,$2,'MEMBER') AS neon",
            [cloudAdmin, neonSuperuser],
          )
        ).rows[0],
      ).toEqual({ cloud: false, neon: false });
      await expect(
        client.query(
          `ALTER DEFAULT PRIVILEGES FOR ROLE "${cloudAdmin}" IN SCHEMA public GRANT ALL ON TABLES TO "${neonSuperuser}"`,
        ),
      ).rejects.toThrow("permission denied to change default privileges");
      expect(
        (
          await client.query(
            "SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname=current_user",
          )
        ).rows[0],
      ).toEqual({ rolsuper: false, rolcreaterole: true, rolcreatedb: true, rolbypassrls: true });
      await compile();
      expect((await migrate(input)).applied).toBe(true);
      const executionOwner = (
        await client.query("SELECT kernel_installer_capability_role('execution_owner') AS role")
      ).rows[0].role;
      // Exercise another owner and owner-issued ACLs/default privileges as well as kernel functions.
      await client.query(`CREATE TABLE public.acl_probe (id integer);
        ALTER TABLE public.acl_probe OWNER TO "${executionOwner}";
        GRANT SELECT ON public.acl_probe TO "${runtimeUrl.username}";
        ALTER DEFAULT PRIVILEGES FOR ROLE "${executionOwner}" IN SCHEMA public
          GRANT SELECT ON TABLES TO "${runtimeUrl.username}";`);
      await client.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('builder','Builder','builder@test.invalid',true);
        INSERT INTO organization (id,name,slug,"createdAt") VALUES ('starter','Starter','starter',now());
        INSERT INTO member (id,"organizationId","userId",role,"createdAt") VALUES ('builder','starter','builder','member',now());`);
      const csv = join(directory, "notes.csv");
      await writeFile(csv, "title\nImported before migration\n");
      const {
        APP_DATABASE_URL: _ambientAppUrl,
        AUTH_SCHEMA: _ambientAuthSchema,
        ...cleanRestoreEnv
      } = process.env;
      const imported = spawnSync(
        "bun",
        [join(repositoryRoot, "app/scripts/records-import.ts"), "note", csv],
        {
          cwd: directory,
          env: { ...cleanRestoreEnv, MIGRATION_DATABASE_URL: url.href },
          encoding: "utf8",
        },
      );
      expect(imported.stderr).toBe("");
      expect(imported.status).toBe(0);
      expect(imported.stdout).toContain("Imported 1 records");
      const before = await permissions();
      const history = (await client.query("SELECT id FROM kernel_applied_schema")).rows;
      await compile(', {id: "detail", label: "Detail", type: "text"}');
      expect((await migrate(input)).applied).toBe(true);
      const current = (
        await client.query(
          "SELECT id, restore_point FROM kernel_applied_schema ORDER BY applied_at DESC LIMIT 1",
        )
      ).rows[0];
      const after = await permissions();
      const cloudOid = (
        await client.query("SELECT oid FROM pg_roles WHERE rolname=$1", [cloudAdmin])
      ).rows[0].oid;
      const archive = spawnSync("pg_restore", ["--list", current.restore_point.path], {
        encoding: "utf8",
      });
      expect(archive.status).toBe(0);
      const providerEntries = archive.stdout
        .split("\n")
        .filter((line) => line.includes("DEFAULT ACL") && line.endsWith(cloudAdmin));
      expect(providerEntries).toHaveLength(2);
      expect(providerEntries.some((line) => line.includes("DEFAULT PRIVILEGES FOR TABLES"))).toBe(
        true,
      );
      expect(
        providerEntries.some((line) => line.includes("DEFAULT PRIVILEGES FOR SEQUENCES")),
      ).toBe(true);
      await expect(
        restorePoints.restore({
          databaseUrl: url.href,
          point: current.restore_point,
          expectedAppliedId: current.id,
          expectedRestoredHash: "f".repeat(64),
        }),
      ).rejects.toThrow("psql failed");
      expect(await permissions()).toEqual(after);
      expect(
        (
          await client.query(
            "SELECT id FROM kernel_applied_schema ORDER BY applied_at DESC LIMIT 1",
          )
        ).rows[0].id,
      ).toBe(current.id);
      warnings.mockClear();
      await undo({ ...input, acceptDataLoss: true });
      expect(warnings.mock.calls).toHaveLength(2);
      expect(warnings.mock.calls.flat().join("\n")).toContain(JSON.stringify(cloudAdmin));
      expect(warnings.mock.calls.flat().join("\n")).toContain("Skipped public DEFAULT ACL");
      const restored = await permissions();
      // Auth tables retain their current ACLs; archived app objects return to
      // the predecessor. A later installer can grant Auth access to its owner.
      expect(restored.filter((row) => row.kind !== "auth relation")).toEqual(
        before.filter(
          (row) =>
            row.kind !== "auth relation" && !(row.kind === "default" && row.owner === cloudOid),
        ),
      );
      expect(restored.filter((row) => row.kind === "auth relation")).toEqual(
        after.filter((row) => row.kind === "auth relation"),
      );
      expect((await client.query("SELECT id FROM kernel_applied_schema")).rows).toEqual(history);
      // Skipping provider defaults must not reassign them to the app owner or
      // grant the provider's recipient access to app-created objects.
      await client.query(
        "CREATE TABLE public.after_undo_acl_probe (id integer); CREATE SEQUENCE public.after_undo_acl_seq",
      );
      expect(
        (
          await client.query(
            "SELECT has_table_privilege($1,'public.after_undo_acl_probe','SELECT') AS table_access, has_sequence_privilege($1,'public.after_undo_acl_seq','USAGE') AS sequence_access",
            [neonSuperuser],
          )
        ).rows[0],
      ).toEqual({ table_access: false, sequence_access: false });
      expect(
        (await client.query("SELECT title FROM note_version WHERE effective_end IS NULL")).rows,
      ).toEqual([{ title: "Imported before migration" }]);
      expect(
        (
          await client.query(
            "SELECT 1 FROM information_schema.columns WHERE table_name='note_version' AND column_name='detail'",
          )
        ).rowCount,
      ).toBe(0);
      await compile();
      const runtime = createGeneratedAppRuntime({
        databaseUrl: runtimeUrl.href,
        releaseDirectory,
        appId: "starter",
        customerId: "starter",
      });
      try {
        const definition = JSON.parse(
          await readFile(join(releaseDirectory, "operation-manifest.json"), "utf8"),
        ) as DataDefinition;
        const ops = createDataClient(
          definition,
          runtime.dataContext({
            actorId: "builder",
            sourceKind: "test",
            authorize: async () => {},
          }),
        );
        const asOf = new Date().toISOString().slice(0, 10);
        expect(await ops.note!.list({ asOf })).toMatchObject([
          { title: "Imported before migration" },
        ]);
        await ops.apply({
          effectiveStart: asOf,
          idempotencyKey: "after-undo",
          writes: [ops.note!.writes.create({ title: "Written after undo" })],
        });
        expect(await ops.note!.list({ asOf })).toHaveLength(2);
      } finally {
        await runtime.close();
      }
    } finally {
      warnings.mockRestore();
      await provider.end();
      await client.end();
      const roles = (
        await admin.query("SELECT rolname FROM pg_roles WHERE starts_with(rolname,$1)", [
          `${database}_`,
        ])
      ).rows;
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      for (const { rolname } of roles.filter((row) => row.rolname !== owner))
        await admin.query(`DROP ROLE "${String(rolname).replaceAll('"', '""')}"`);
      await admin.query(`DROP ROLE IF EXISTS "${owner}"`);
      await admin.end();
      await rm(directory, { recursive: true, force: true });
    }
  }, 240_000);

  test("non-superuser default public ACL survives two successive restore points and undos", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    await admin.connect();
    const database = `undo_twice_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const owner = `${database}_owner`;
    const directory = await mkdtemp(join(tmpdir(), "undo-twice-"));
    const url = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    url.pathname = `/${database}`;
    url.username = owner;
    url.password = "test-owner-password";
    const client = new pg.Client({ connectionString: url.href });
    try {
      await admin.query(`CREATE ROLE "${owner}" LOGIN NOSUPERUSER PASSWORD 'test-owner-password'`);
      await admin.query(`CREATE DATABASE "${database}" OWNER "${owner}"`);
      await client.connect();
      await client.query(
        "CREATE TABLE public.probe (value text); INSERT INTO public.probe VALUES ('before')",
      );
      const original = (
        await client.query(
          "SELECT oid, nspacl::text AS acl FROM pg_namespace WHERE nspname='public'",
        )
      ).rows[0];
      const adapter = new PgDumpRestorePoints({ directory });
      for (const id of ["first", "second"]) {
        const point = await adapter.create({ databaseUrl: url.href, id });
        await client.query("UPDATE public.probe SET value='after'");
        await adapter.restore({ databaseUrl: url.href, point });
        const restored = (
          await client.query(
            "SELECT oid, nspacl::text AS acl FROM pg_namespace WHERE nspname='public'",
          )
        ).rows[0];
        expect(restored.oid).not.toBe(original.oid);
        expect(restored.acl).toBe(original.acl);
        expect((await client.query("SELECT value FROM public.probe")).rows).toEqual([
          { value: "before" },
        ]);
      }
    } finally {
      await client.end();
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS "${owner}"`);
      await admin.end();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  test("restores rows, schema, applied record and SECURITY DEFINER ownership atomically", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    await admin.connect();
    const suffix = randomUUID().replaceAll("-", "");
    const database = `restore_test_${suffix}`;
    const owner = `restore_owner_${suffix}`;
    const directory = await mkdtemp(join(tmpdir(), "restore-points-"));
    const url = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    url.pathname = `/${database}`;
    let client: pg.Client | undefined;
    const beforeId = randomUUID();
    const afterId = randomUUID();
    const beforeHash = "a".repeat(64);
    try {
      await admin.query(`CREATE DATABASE ${database}`);
      await admin.query(`CREATE ROLE ${owner} NOLOGIN`);
      client = new pg.Client({ connectionString: url.href });
      await client.connect();
      await client.query(`CREATE TABLE public.items (id integer PRIMARY KEY, value text);
        INSERT INTO public.items VALUES (1, E'row\\nwith\\ttabs');
        CREATE TABLE public.applied_schema (version text); INSERT INTO public.applied_schema VALUES ('one');
        CREATE FUNCTION public.execution_owner() RETURNS text LANGUAGE sql SECURITY DEFINER AS 'SELECT current_user::text';
        ALTER FUNCTION public.execution_owner() OWNER TO ${owner};`);
      await client.query(
        await readFile(new URL("../../packages/auth/schema.sql", import.meta.url), "utf8"),
      );
      await client.query(`CREATE TABLE kernel_actor_membership (actor_id text, customer_id text, actor_kind text, active boolean);
        CREATE FUNCTION autograph_sync_member() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
        CREATE TRIGGER autograph_member_kernel AFTER INSERT OR UPDATE OR DELETE ON member FOR EACH ROW EXECUTE FUNCTION autograph_sync_member('runtime','starter','starter');`);
      await client.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('old-user','Before','before@example.test',false);
        INSERT INTO account (id,"accountId","providerId","userId",password,"createdAt","updatedAt")
          VALUES ('account','old-user','credential','old-user','old-password',now(),now());`);
      await client.query(
        "CREATE TABLE public.autograph_applied_schema (id uuid PRIMARY KEY, release_hash text, applied_at timestamptz DEFAULT clock_timestamp())",
      );
      await client.query(
        "INSERT INTO public.autograph_applied_schema (id,release_hash) VALUES ($1,$2)",
        [beforeId, beforeHash],
      );
      const adapter = new PgDumpRestorePoints({ directory });
      await client.query("REVOKE USAGE ON SCHEMA public FROM PUBLIC");
      const schemaAcl = (
        await client.query("SELECT nspacl::text FROM pg_namespace WHERE nspname='public'")
      ).rows;
      const point = await adapter.create({ databaseUrl: url.href, id: "before" });
      expect((await stat(point.path)).mode & 0o777).toBe(0o600);
      await client.query(`ALTER TABLE public.items ADD COLUMN later text; UPDATE public.items SET value='new';
        UPDATE public.applied_schema SET version='two'; CREATE TABLE public.new_table (id integer);`);
      await client.query(`UPDATE account SET password='new-password' WHERE id='account';
        INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('new-user','After','after@example.test',false);
        INSERT INTO organization (id,name,slug,"createdAt") VALUES ('starter','Starter','starter',now());
        INSERT INTO member (id,"organizationId","userId",role,"createdAt") VALUES ('new-member','starter','new-user','member',now());`);
      await client.query("UPDATE public.autograph_applied_schema SET id=$1, release_hash=$2", [
        afterId,
        "b".repeat(64),
      ]);
      await expect(
        adapter.restore({ databaseUrl: process.env.RESTORE_POINTS_TEST_DATABASE_URL!, point }),
      ).rejects.toThrow("does not belong");
      await expect(
        adapter.restore({
          databaseUrl: url.href,
          point,
          expectedAppliedId: randomUUID(),
          expectedRestoredHash: beforeHash,
        }),
      ).rejects.toThrow("psql failed");
      expect((await client.query("SELECT value FROM public.items")).rows[0].value).toBe("new");
      await expect(
        adapter.restore({
          databaseUrl: url.href,
          point,
          expectedAppliedId: afterId,
          expectedRestoredHash: "c".repeat(64),
        }),
      ).rejects.toThrow("psql failed");
      expect(
        (await client.query("SELECT id FROM public.autograph_applied_schema")).rows[0].id,
      ).toBe(afterId);
      await adapter.restore({
        databaseUrl: url.href,
        point,
        expectedAppliedId: afterId,
        expectedRestoredHash: beforeHash,
      });
      expect(
        (await client.query("SELECT nspacl::text FROM pg_namespace WHERE nspname='public'")).rows,
      ).toEqual(schemaAcl);
      // The archive still uses public's baseline after its OID changes.
      // Its explicit revocation must survive backing up and undoing again.
      const restoredPoint = await adapter.create({ databaseUrl: url.href, id: "restored" });
      await adapter.restore({ databaseUrl: url.href, point: restoredPoint });
      expect(
        (await client.query("SELECT nspacl::text FROM pg_namespace WHERE nspname='public'")).rows,
      ).toEqual(schemaAcl);
      expect(
        (await client.query("SELECT password FROM account WHERE id='account'")).rows[0].password,
      ).toBe("new-password");
      expect((await client.query('SELECT id FROM "user" ORDER BY id')).rows).toEqual([
        { id: "new-user" },
        { id: "old-user" },
      ]);
      expect((await client.query("SELECT id FROM member")).rows).toEqual([{ id: "new-member" }]);
      expect((await client.query("SELECT * FROM public.items")).rows).toEqual([
        { id: 1, value: "row\nwith\ttabs" },
      ]);
      expect((await client.query("SELECT * FROM public.applied_schema")).rows).toEqual([
        { version: "one" },
      ]);
      expect((await client.query("SELECT public.execution_owner() AS owner")).rows[0].owner).toBe(
        owner,
      );
      expect(
        (await client.query("SELECT to_regclass('public.new_table') AS name")).rows[0].name,
      ).toBeNull();

      await client.query("CREATE SCHEMA pgx_other_app");
      await expect(adapter.restore({ databaseUrl: url.href, point })).rejects.toThrow(
        "psql failed",
      );
      expect(
        (await client.query("SELECT count(*)::integer AS count FROM public.items")).rows[0].count,
      ).toBe(1);
      await client.query("DROP SCHEMA pgx_other_app");

      // Losing an archived function owner makes restore fail AFTER dropping public.
      // The transaction must nevertheless preserve every current table and row.
      await client.query(`ALTER FUNCTION public.execution_owner() OWNER TO postgres; DROP ROLE ${owner};
        UPDATE public.items SET value='keep-after-failure'; UPDATE public.applied_schema SET version='keep';`);
      await expect(adapter.restore({ databaseUrl: url.href, point })).rejects.toThrow(
        "psql failed",
      );
      expect((await client.query("SELECT value FROM public.items")).rows[0].value).toBe(
        "keep-after-failure",
      );
      expect(
        (await client.query("SELECT version FROM public.applied_schema")).rows[0].version,
      ).toBe("keep");
    } finally {
      await client?.end();
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS ${owner}`);
      await admin.end();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  test.each(["public", "auth_fixture"])(
    "restores the archived naming era with live Auth in %s",
    async (schema) => {
      const admin = new pg.Client({
        connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL,
      });
      const database = `restore_names_${randomUUID().replaceAll("-", "")}`;
      const directory = await mkdtemp(join(tmpdir(), "restore-identifiers-"));
      const url = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
      url.pathname = `/${database}`;
      const client = new pg.Client({ connectionString: url.href });
      const adapter = new PgDumpRestorePoints({ directory });
      const hash = "a".repeat(64);
      const legacyId = "abcdefab-1111-4222-8333-abcdefabcdef";
      const currentId = "abcdefab-4444-4555-8666-abcdefabcdef";
      const dedicated = schema !== "public";
      await admin.connect();
      try {
        await admin.query(`CREATE DATABASE "${database}"`);
        await client.connect();
        if (dedicated) await client.query(`CREATE SCHEMA ${schema}`);
        await client.query(`
        CREATE TABLE ${schema}."user" (id text PRIMARY KEY);
        CREATE TABLE ${schema}.session (id text PRIMARY KEY REFERENCES ${schema}."user"(id));
        CREATE TABLE ${schema}.member ("organizationId" text, "userId" text);
        COMMENT ON TABLE ${schema}."user" IS 'autograph:auth-schema:${hash}';
        ${dedicated ? `COMMENT ON SCHEMA ${schema} IS 'autograph:auth-schema:${hash}';` : ""}
        CREATE UNIQUE INDEX autograph_member_identity ON ${schema}.member ("organizationId", "userId");
        CREATE TABLE public.kernel_actor_membership (actor_id text, customer_id text, actor_kind text, active boolean);
        CREATE FUNCTION public.autograph_sync_member() RETURNS trigger LANGUAGE plpgsql
          SECURITY DEFINER SET search_path = pg_catalog, public
          AS $$ BEGIN RETURN NULL; END $$;
        REVOKE ALL ON FUNCTION public.autograph_sync_member() FROM PUBLIC;
        CREATE TRIGGER autograph_member_kernel AFTER INSERT OR UPDATE OR DELETE ON ${schema}.member
          FOR EACH ROW EXECUTE FUNCTION public.autograph_sync_member('arrusted_sync_member', 'arrusted_member_sync', 'customer');
        CREATE TABLE public.autograph_applied_schema (id uuid, release_hash text, applied_at timestamptz DEFAULT now());
      `);
        await client.query("INSERT INTO public.autograph_applied_schema VALUES ($1, $2)", [
          legacyId,
          hash,
        ]);
        const legacy = await adapter.create({ databaseUrl: url.href, id: "legacy" });
        await client.query(`
        ALTER TABLE public.autograph_applied_schema RENAME TO kernel_applied_schema;
        ALTER FUNCTION public.autograph_sync_member() RENAME TO arrusted_sync_member;
        ALTER TRIGGER autograph_member_kernel ON ${schema}.member RENAME TO arrusted_member_sync;
        ALTER INDEX ${schema}.autograph_member_identity RENAME TO arrusted_member_identity;
        ALTER TABLE ${schema}.member ENABLE ALWAYS TRIGGER arrusted_member_sync;
        COMMENT ON TABLE ${schema}."user" IS 'arrusted:auth-schema:${hash}';
        ${dedicated ? `COMMENT ON SCHEMA ${schema} IS 'arrusted:auth-schema:${hash}';` : ""}
        INSERT INTO ${schema}."user" VALUES ('later');
        INSERT INTO ${schema}.session VALUES ('later');
        GRANT SELECT ON ${schema}.session TO PUBLIC;
      `);
        await client.query("UPDATE public.kernel_applied_schema SET id=$1", [currentId]);
        const current = await adapter.create({ databaseUrl: url.href, id: "current" });
        const {
          rows: [{ oid }],
        } = await client.query("SELECT to_regclass($1)::oid AS oid", [
          `${schema}.arrusted_member_identity`,
        ]);
        await client.query(
          "CREATE TABLE public.autograph_applied_schema (LIKE public.kernel_applied_schema)",
        );
        await expect(adapter.restore({ databaseUrl: url.href, point: legacy })).rejects.toThrow(
          "Found two migration ledgers",
        );
        const conflict = await adapter.create({ databaseUrl: url.href, id: "conflict" });
        await client.query("DROP TABLE public.autograph_applied_schema");
        await expect(adapter.restore({ databaseUrl: url.href, point: conflict })).rejects.toThrow(
          "Found two migration ledgers",
        );

        // A partially renamed live binding must not disappear during the schema swap.
        await client.query(
          "ALTER FUNCTION public.arrusted_sync_member() RENAME TO autograph_sync_member",
        );
        await expect(adapter.restore({ databaseUrl: url.href, point: legacy })).rejects.toThrow(
          "Conflicting Auth membership triggers",
        );
        expect((await client.query("SELECT id FROM public.kernel_applied_schema")).rows).toEqual([
          { id: currentId },
        ]);
        expect(
          (
            await client.query(`
        SELECT tgname FROM pg_trigger WHERE tgrelid='${schema}.member'::regclass
          AND tgfoid='public.autograph_sync_member()'::regprocedure
      `)
          ).rows,
        ).toEqual([{ tgname: "arrusted_member_sync" }]);
        await client.query(
          "ALTER FUNCTION public.autograph_sync_member() RENAME TO arrusted_sync_member",
        );

        // A different installation of the same release must not pass as the predecessor.
        await client.query("CREATE TABLE public.restore_probe (value text)");
        await expect(
          adapter.restore({
            databaseUrl: url.href,
            point: current,
            expectedAppliedId: currentId,
            expectedRestoredId: legacyId,
            expectedRestoredHash: hash,
          }),
        ).rejects.toThrow("Restored migration history does not match expected predecessor");
        expect((await client.query("SELECT * FROM public.restore_probe")).rows).toEqual([]);

        for (const [point, expectedAppliedId, expectedRestoredId, prefix, trigger] of [
          [legacy, currentId, legacyId, "autograph", "autograph_member_kernel"],
          [current, legacyId, currentId, "arrusted", "arrusted_member_sync"],
        ] as const) {
          await adapter.restore({
            databaseUrl: url.href,
            point,
            expectedAppliedId: expectedAppliedId.toUpperCase(),
            expectedRestoredId: expectedRestoredId.toUpperCase(),
            expectedRestoredHash: hash,
          });
          const { rows } = await client.query(`
          SELECT t.tgname, t.tgenabled, p.proname, p.prosecdef, pg_get_triggerdef(t.oid) AS ddl
          FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
          WHERE t.tgrelid='${schema}.member'::regclass AND NOT t.tgisinternal
        `);
          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject({
            tgname: trigger,
            tgenabled: "A",
            proname: `${prefix}_sync_member`,
            prosecdef: true,
          });
          const obsolete = prefix === "autograph" ? "arrusted" : "autograph";
          expect(
            (
              await client.query("SELECT to_regprocedure($1) AS obsolete", [
                `public.${obsolete}_sync_member()`,
              ])
            ).rows[0].obsolete,
          ).toBeNull();
          expect(rows[0].ddl).toContain(
            "('arrusted_sync_member', 'arrusted_member_sync', 'customer')",
          );
          expect(
            (
              await client.query(`
          SELECT
            obj_description('${schema}."user"'::regclass, 'pg_class') AS marker,
            obj_description('${schema}'::regnamespace, 'pg_namespace') AS schema_marker,
            to_regclass('${schema}.${prefix}_member_identity')::oid AS index_oid,
            EXISTS (SELECT FROM aclexplode(c.relacl) WHERE grantee=0 AND privilege_type='SELECT') AS session_select
          FROM pg_class c WHERE c.oid='${schema}.session'::regclass
        `)
            ).rows[0],
          ).toMatchObject({
            marker: `${prefix}:auth-schema:${hash}`,
            ...(dedicated ? { schema_marker: `${prefix}:auth-schema:${hash}` } : {}),
            index_oid: oid,
            session_select: true,
          });
          expect((await client.query(`SELECT id FROM ${schema}.session`)).rows).toEqual([
            { id: "later" },
          ]);
        }
      } finally {
        await client.end();
        await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
        await admin.end();
        await rm(directory, { recursive: true, force: true });
      }
    },
    30_000,
  );

  test("Neon branch restore checks both ledger eras and rejects the wrong predecessor", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    const database = `hosted_history_${randomUUID().replaceAll("-", "")}`;
    const url = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    url.pathname = `/${database}`;
    const client = new pg.Client({ connectionString: url.href });
    const currentId = "abcdefab-4444-4555-8666-abcdefabcdef";
    const legacyId = "abcdefab-1111-4222-8333-abcdefabcdef";
    let restoreCalls = 0;
    let restoreWithConflict = false;
    const adapter = new NeonRestorePoints({
      apiKey: "test",
      projectId: "project",
      branchId: "live",
      mode: "branch_restore",
      fetch: (async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/endpoints")) {
          return Response.json({
            endpoints: [
              { id: "live", branch_id: "live", type: "read_write", host: url.hostname },
              {
                id: "snapshot",
                branch_id: "snapshot",
                type: "read_only",
                host: "snapshot.example",
              },
            ],
          });
        }
        if (path.endsWith("/branches/live/databases"))
          return Response.json({ databases: [{ name: database }] });
        if (path.endsWith("/branches/snapshot")) {
          return Response.json({ branch: { id: "snapshot", parent_id: "live" } });
        }
        if (path.endsWith("/branches/live/restore")) {
          restoreCalls++;
          await client.query(
            "ALTER TABLE public.kernel_applied_schema RENAME TO autograph_applied_schema",
          );
          await client.query("UPDATE public.autograph_applied_schema SET id=$1", [legacyId]);
          if (restoreWithConflict)
            await client.query(
              "CREATE TABLE kernel_applied_schema (LIKE autograph_applied_schema)",
            );
          return Response.json({});
        }
        throw new Error("Unexpected Neon API route");
      }) as typeof fetch,
    });
    const hash = "a".repeat(64);
    const input = {
      databaseUrl: url.href,
      expectedAppliedId: currentId.toUpperCase(),
      expectedRestoredId: legacyId.toUpperCase(),
      expectedRestoredHash: hash,
      point: {
        kind: "neon" as const,
        id: "m1",
        target: restoreTarget(url.href),
        projectId: "project",
        branchId: "live",
        backupBranchId: "snapshot",
        endpointId: "snapshot",
      },
    };
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE "${database}"`);
      await client.connect();
      await client.query(
        "CREATE TABLE kernel_applied_schema (id uuid, release_hash text, applied_at timestamptz DEFAULT now())",
      );
      await client.query("INSERT INTO kernel_applied_schema VALUES ($1, $2)", [currentId, hash]);
      await client.query("CREATE TABLE autograph_applied_schema (LIKE kernel_applied_schema)");
      await expect(adapter.restore(input)).rejects.toThrow("Found two migration ledgers");
      expect(restoreCalls).toBe(0);
      await client.query("DROP TABLE autograph_applied_schema");
      await adapter.restore(input);
      expect(restoreCalls).toBe(1);

      await client.query(
        "ALTER TABLE public.autograph_applied_schema RENAME TO kernel_applied_schema",
      );
      await client.query("UPDATE public.kernel_applied_schema SET id=$1", [currentId]);
      await expect(adapter.restore({ ...input, expectedRestoredId: currentId })).rejects.toThrow(
        "Restored migration history does not match expected predecessor",
      );
      expect(restoreCalls).toBe(2);

      await client.query(
        "ALTER TABLE public.autograph_applied_schema RENAME TO kernel_applied_schema",
      );
      await client.query("UPDATE public.kernel_applied_schema SET id=$1", [currentId]);
      restoreWithConflict = true;
      await expect(adapter.restore(input)).rejects.toThrow("Found two migration ledgers");
      expect(restoreCalls).toBe(3);
    } finally {
      warnSpy.mockRestore();
      await client.end();
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.end();
    }
  });

  test("undo before first runtime binding retains current admission and membership without reviving revoked scopes", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    await admin.connect();
    const database = `binding_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const runtimeRole = `${database}_runtime`,
      revokedRole = `${database}_revoked`,
      removedRole = `${database}_removed`;
    const directory = await mkdtemp(join(tmpdir(), "restore-binding-"));
    await mkdir(join(repositoryRoot, "app/.local"), { recursive: true });
    const sourceDirectory = await mkdtemp(join(repositoryRoot, "app/.local/restore-binding-"));
    const url = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    url.pathname = `/${database}`;
    let client: pg.Client | undefined;
    try {
      await admin.query(`CREATE DATABASE "${database}"`);
      for (const role of [runtimeRole, revokedRole, removedRole])
        await admin.query(
          `CREATE ROLE "${role}" LOGIN PASSWORD 'local-test-only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
        );
      client = new pg.Client({ connectionString: url.href });
      await client.connect();
      const source = join(sourceDirectory, "fixture.cue");
      await writeFile(
        source,
        `package schema
        manifest: #AppManifest & { app_id: "starter", customer_id: "starter", version: "binding",
          models: [{id: "note", kind: "entity", label: "Note", fields: [{id: "title", label: "Title", type: "text"}]}] }`,
      );
      const release = compileApp({ source, outputDirectory: join(directory, "release") });
      await installGeneratedAppRuntime({
        databaseUrl: url.href,
        releaseDirectory: release.directory,
        appId: "starter",
        customerIds: ["starter"],
      });
      await client.query(
        await readFile(new URL("../../packages/auth/schema.sql", import.meta.url), "utf8"),
      );
      await client.query(
        "CREATE TABLE restore_value (value text); INSERT INTO restore_value VALUES ('before')",
      );
      const capability = (
        await client.query("SELECT kernel_installer_capability_role('runtime') AS role")
      ).rows[0].role;
      for (const role of [runtimeRole, revokedRole, removedRole])
        await client.query(`GRANT "${capability}" TO "${role}"`);
      const bind = async (role: string, active = true) => {
        const result = (
          await client!.query("SELECT kernel_bind_principal_scope($1::jsonb) AS result", [
            JSON.stringify({
              principal_name: role,
              capability: "runtime",
              app_id: "starter",
              customer_id: "starter",
              active,
              actor_binding_required: false,
            }),
          ])
        ).rows[0].result;
        expect(result.ok).toBe(true);
      };
      await bind(revokedRole);
      await bind(removedRole);
      const adapter = new PgDumpRestorePoints({ directory: join(directory, "backups") });
      const point = await adapter.create({ databaseUrl: url.href, id: "before-binding" });
      expect(
        (await client.query("SELECT to_regprocedure('public.arrusted_sync_member()') AS function"))
          .rows[0].function,
      ).toBeNull();
      await bind(runtimeRole);
      await bind(revokedRole, false);
      await client.query("DELETE FROM kernel_principal_scope WHERE principal_name=$1", [
        removedRole,
      ]);
      await client.query(
        await readFile(
          new URL("../../packages/auth/single-organization-membership.sql", import.meta.url),
          "utf8",
        ),
      );
      await client.query(`CREATE TRIGGER arrusted_member_sync AFTER INSERT OR UPDATE OR DELETE ON member
        FOR EACH ROW EXECUTE FUNCTION arrusted_sync_member('${runtimeRole}','starter','starter');
        INSERT INTO "user" (id,name,email,"emailVerified") VALUES ('member','Member','member@example.test',false);
        INSERT INTO organization (id,name,slug,"createdAt") VALUES ('starter','Starter','starter',now());
        INSERT INTO member (id,"organizationId","userId",role,"createdAt") VALUES ('membership','starter','member','member',now());
        UPDATE restore_value SET value='after'`);
      // A lost capability grant cannot be fabricated by undo; failure rolls back
      // both the restored app data and the temporary Auth preservation work.
      await client.query(`REVOKE "${capability}" FROM "${runtimeRole}"`);
      await expect(adapter.restore({ databaseUrl: url.href, point })).rejects.toThrow(
        "psql failed",
      );
      expect((await client.query("SELECT value FROM restore_value")).rows[0].value).toBe("after");
      expect((await client.query("SELECT id FROM member")).rows).toEqual([{ id: "membership" }]);
      await client.query(`GRANT "${capability}" TO "${runtimeRole}"`);
      await adapter.restore({ databaseUrl: url.href, point, expectedRestoredId: null });
      expect((await client.query("SELECT value FROM restore_value")).rows[0].value).toBe("before");
      expect(
        (
          await client.query(
            "SELECT principal_name::text, active FROM kernel_principal_scope WHERE capability='runtime' ORDER BY principal_name",
          )
        ).rows,
      ).toEqual(
        [
          { principal_name: removedRole, active: false },
          { principal_name: revokedRole, active: false },
          { principal_name: runtimeRole, active: true },
        ].sort((a, b) => a.principal_name.localeCompare(b.principal_name)),
      );
      expect(
        (
          await client.query(
            "SELECT actor_id, active FROM kernel_actor_membership WHERE principal_name=$1",
            [runtimeRole],
          )
        ).rows,
      ).toEqual([{ actor_id: "member", active: true }]);
      const runtimeUrl = new URL(url);
      runtimeUrl.username = runtimeRole;
      runtimeUrl.password = "local-test-only";
      const runtime = createGeneratedAppRuntime({
        databaseUrl: runtimeUrl.href,
        releaseDirectory: release.directory,
        appId: "starter",
        customerId: "starter",
      });
      try {
        const definition = JSON.parse(
          await readFile(join(release.directory, "operation-manifest.json"), "utf8"),
        ) as DataDefinition;
        const ops = createDataClient(
          definition,
          runtime.dataContext({ actorId: "member", sourceKind: "test", authorize: async () => {} }),
        );
        expect(await ops.note!.list({ asOf: "2026-01-01" })).toEqual([]);
      } finally {
        await runtime.close();
      }
      await client.query("DELETE FROM member WHERE id='membership'");
      expect(
        (
          await client.query(
            "SELECT active FROM kernel_actor_membership WHERE principal_name=$1 AND actor_id='member'",
            [runtimeRole],
          )
        ).rows[0].active,
      ).toBe(false);
    } finally {
      await client?.end();
      const roles = (
        await admin.query("SELECT rolname FROM pg_roles WHERE starts_with(rolname,$1)", [
          `${database}_`,
        ])
      ).rows;
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      for (const { rolname } of roles)
        await admin.query(`DROP ROLE "${String(rolname).replaceAll('"', '""')}"`);
      await admin.end();
      await rm(directory, { recursive: true, force: true });
      await rm(sourceDirectory, { recursive: true, force: true });
    }
  }, 60_000);

  test("restore subprocess retains its transaction lock when its coordinator is killed", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    await admin.connect();
    const database = `restore_kill_${randomUUID().replaceAll("-", "")}`;
    const directory = await mkdtemp(join(tmpdir(), "restore-kill-"));
    const url = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    url.pathname = `/${database}`;
    let client: pg.Client | undefined;
    let blocker: pg.Client | undefined;
    let worker: ReturnType<typeof spawn> | undefined;
    const waitFor = async (check: () => Promise<boolean>) => {
      const deadline = Date.now() + 10_000;
      while (!(await check())) {
        if (Date.now() > deadline) throw new Error("Restore worker did not reach expected state");
        await delay(25);
      }
    };
    try {
      await admin.query(`CREATE DATABASE ${database}`);
      client = new pg.Client({ connectionString: url.href });
      blocker = new pg.Client({ connectionString: url.href });
      await client.connect();
      await blocker.connect();
      await client.query(
        "CREATE TABLE public.held (value text); INSERT INTO public.held VALUES ('before')",
      );
      const adapter = new PgDumpRestorePoints({ directory });
      const point = await adapter.create({ databaseUrl: url.href, id: "before" });
      await client.query("UPDATE public.held SET value='after'");
      await blocker.query("BEGIN; LOCK TABLE public.held IN ACCESS SHARE MODE");
      const script = join(directory, "worker.ts");
      await writeFile(
        script,
        `import {PgDumpRestorePoints} from ${JSON.stringify(new URL("./restore-points.ts", import.meta.url).href)};
        await new PgDumpRestorePoints({directory:${JSON.stringify(directory)}}).restore({databaseUrl:process.env.TEST_RESTORE_URL!,point:${JSON.stringify(point)}});`,
      );
      worker = spawn("bun", [script], {
        env: { PATH: process.env.PATH, TEST_RESTORE_URL: url.href },
        stdio: "ignore",
      });
      await waitFor(
        async () =>
          (
            await admin.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock'",
              [database],
            )
          ).rowCount === 1,
      );
      const lock =
        "SELECT pg_try_advisory_lock(hashtextextended('autograph:deployment:migrate',0)) AS acquired";
      expect((await client.query(lock)).rows[0].acquired).toBe(false);
      await new Promise<void>((resolve) => {
        worker!.once("exit", () => resolve());
        worker!.kill("SIGKILL");
      });
      expect((await client.query(lock)).rows[0].acquired).toBe(false);
      await blocker.query("COMMIT");
      await waitFor(
        async () =>
          (
            await admin.query(
              "SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND state <> 'idle'",
              [database],
            )
          ).rowCount === 0,
      );
      expect((await client.query("SELECT value FROM public.held")).rows[0].value).toBe("before");
      expect((await client.query(lock)).rows[0].acquired).toBe(true);
      await client.query(
        "SELECT pg_advisory_unlock(hashtextextended('autograph:deployment:migrate',0))",
      );
    } finally {
      worker?.kill("SIGKILL");
      await blocker?.query("ROLLBACK").catch(() => {});
      await blocker?.end();
      await client?.end();
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await admin.end();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  test("restore refuses when owner administers an app role without inheriting (USAGE)", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    await admin.connect();
    const suffix = randomUUID().replaceAll("-", "");
    const database = `restore_noinherit_${suffix}`;
    const owner = `restore_owner_${suffix}`;
    const appRole = `restore_app_${suffix}`;
    const directory = await mkdtemp(join(tmpdir(), "restore-noinherit-"));
    const ownerUrl = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    ownerUrl.pathname = `/${database}`;
    ownerUrl.username = owner;
    ownerUrl.password = "local-owner-password";
    const superUrl = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    superUrl.pathname = `/${database}`;
    const superClient = new pg.Client({ connectionString: superUrl.href });
    const ownerClient = new pg.Client({ connectionString: ownerUrl.href });
    try {
      await admin.query(
        `CREATE ROLE "${owner}" LOGIN PASSWORD 'local-owner-password' NOSUPERUSER NOINHERIT`,
      );
      await admin.query(`CREATE ROLE "${appRole}" NOLOGIN`);
      await admin.query(`GRANT "${appRole}" TO "${owner}" WITH ADMIN OPTION`);
      await admin.query(`CREATE DATABASE "${database}" OWNER "${owner}"`);
      await superClient.connect();
      await superClient.query(
        `SET ROLE "${appRole}";
         ALTER DEFAULT PRIVILEGES FOR ROLE "${appRole}" IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC;
         RESET ROLE;`,
      );
      await ownerClient.connect();
      expect(
        (
          await ownerClient.query(
            "SELECT pg_has_role(current_user, $1, 'USAGE') AS usage, pg_has_role(current_user, $1, 'MEMBER') AS member",
            [appRole],
          )
        ).rows[0],
      ).toEqual({ usage: false, member: true });
      await ownerClient.query(
        "CREATE TABLE public.sentinel (value text); INSERT INTO public.sentinel VALUES ('before')",
      );
      const adapter = new PgDumpRestorePoints({ directory });
      const point = await adapter.create({ databaseUrl: ownerUrl.href, id: "before" });
      await ownerClient.query("UPDATE public.sentinel SET value = 'after'");
      await expect(adapter.restore({ databaseUrl: ownerUrl.href, point })).rejects.toThrow(
        /administers or belongs to this role without USAGE/,
      );
      expect((await ownerClient.query("SELECT value FROM public.sentinel")).rows[0].value).toBe(
        "after",
      );
    } finally {
      await ownerClient.end().catch(() => {});
      await superClient.end().catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS "${appRole}"`);
      await admin.query(`DROP ROLE IF EXISTS "${owner}"`);
      await admin.end();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  test("restore refuses with a clear error when an extension is installed in public (while create still succeeds)", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    await admin.connect();
    const database = `restore_ext_${randomUUID().replaceAll("-", "")}`;
    const directory = await mkdtemp(join(tmpdir(), "restore-ext-"));
    const url = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    url.pathname = `/${database}`;
    const client = new pg.Client({ connectionString: url.href });
    try {
      await admin.query(`CREATE DATABASE "${database}"`);
      await client.connect();
      await client.query("CREATE EXTENSION citext SCHEMA public");
      await client.query(
        "CREATE TABLE public.items (code citext); INSERT INTO public.items VALUES ('before')",
      );
      const adapter = new PgDumpRestorePoints({ directory });
      const point = await adapter.create({ databaseUrl: url.href, id: "before" });
      await client.query("UPDATE public.items SET code = 'after'");
      await expect(adapter.restore({ databaseUrl: url.href, point })).rejects.toThrow(
        /Cannot undo migration: public schema contains extensions \("citext"\) that would be dropped by DROP SCHEMA public CASCADE\./,
      );
      expect(
        (await client.query("SELECT extname FROM pg_extension WHERE extname = 'citext'")).rowCount,
      ).toBe(1);
      expect((await client.query("SELECT code::text FROM public.items")).rows[0].code).toBe(
        "after",
      );
    } finally {
      await client.end().catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.end();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  test("restore preserves policy roles, relforcerowsecurity, column ACLs, and type owners", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    await admin.connect();
    const suffix = randomUUID().replaceAll("-", "");
    const database = `restore_acl_${suffix}`;
    const owner = `restore_owner_${suffix}`;
    const policyRole = `restore_policy_${suffix}`;
    const typeOwner = `restore_type_${suffix}`;
    const directory = await mkdtemp(join(tmpdir(), "restore-acl-"));
    const ownerUrl = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    ownerUrl.pathname = `/${database}`;
    ownerUrl.username = owner;
    ownerUrl.password = "local-owner-password";
    const client = new pg.Client({ connectionString: ownerUrl.href });
    const snapshot = async () => ({
      policies: (
        await client.query(
          `SELECT p.polname, c.relname, p.polcmd,
                  ARRAY(SELECT r.rolname::text FROM pg_roles r WHERE r.oid = ANY(p.polroles) ORDER BY r.rolname) AS roles
             FROM pg_policy p
             JOIN pg_class c ON c.oid = p.polrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public'
            ORDER BY c.relname, p.polname`,
        )
      ).rows,
      rls: (
        await client.query(
          `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = 'guarded'`,
        )
      ).rows,
      columnAcls: (
        await client.query(
          `SELECT a.attname, a.attacl::text AS acl
             FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = 'guarded' AND a.attnum > 0
            ORDER BY a.attnum`,
        )
      ).rows,
      typeOwners: (
        await client.query(
          `SELECT t.typname, pg_get_userbyid(t.typowner) AS owner
             FROM pg_type t
             JOIN pg_namespace n ON n.oid = t.typnamespace
            WHERE n.nspname = 'public' AND t.typname = 'status_kind'`,
        )
      ).rows,
    });
    try {
      await admin.query(
        `CREATE ROLE "${owner}" LOGIN PASSWORD 'local-owner-password' NOSUPERUSER BYPASSRLS`,
      );
      await admin.query(`CREATE ROLE "${policyRole}" NOLOGIN`);
      await admin.query(`CREATE ROLE "${typeOwner}" NOLOGIN`);
      await admin.query(`GRANT "${typeOwner}" TO "${owner}"`);
      await admin.query(`CREATE DATABASE "${database}" OWNER "${owner}"`);
      await client.connect();
      await client.query(`
        GRANT CREATE ON SCHEMA public TO "${typeOwner}";
        CREATE TYPE public.status_kind AS ENUM ('open', 'closed');
        ALTER TYPE public.status_kind OWNER TO "${typeOwner}";
        CREATE TABLE public.guarded (
          id int primary key,
          visible_col text NOT NULL,
          secret_col text NOT NULL,
          status public.status_kind NOT NULL
        );
        ALTER TABLE public.guarded ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.guarded FORCE ROW LEVEL SECURITY;
        CREATE POLICY guarded_read ON public.guarded FOR SELECT TO "${policyRole}" USING (true);
        GRANT SELECT (visible_col) ON public.guarded TO "${policyRole}";
        INSERT INTO public.guarded VALUES (1, 'v1', 's1', 'open');
      `);
      const before = await snapshot();
      expect(before.policies).toEqual([
        { polname: "guarded_read", relname: "guarded", polcmd: "r", roles: [policyRole] },
      ]);
      expect(before.rls).toEqual([
        { relname: "guarded", relrowsecurity: true, relforcerowsecurity: true },
      ]);
      expect(before.columnAcls.find((row) => row.attname === "visible_col")?.acl).toContain(
        `${policyRole}=r/${owner}`,
      );
      expect(before.columnAcls.find((row) => row.attname === "secret_col")?.acl).toBeNull();
      expect(before.typeOwners).toEqual([{ typname: "status_kind", owner: typeOwner }]);

      const adapter = new PgDumpRestorePoints({ directory });
      const point = await adapter.create({ databaseUrl: ownerUrl.href, id: "before" });

      await client.query(`
        ALTER TABLE public.guarded NO FORCE ROW LEVEL SECURITY;
        DROP POLICY guarded_read ON public.guarded;
        REVOKE SELECT (visible_col) ON public.guarded FROM "${policyRole}";
        ALTER TYPE public.status_kind OWNER TO "${owner}";
        UPDATE public.guarded SET visible_col = 'mutated';
      `);
      expect(await snapshot()).not.toEqual(before);

      await adapter.restore({ databaseUrl: ownerUrl.href, point });
      expect(await snapshot()).toEqual(before);
      expect(
        (await client.query("SELECT visible_col FROM public.guarded")).rows[0].visible_col,
      ).toBe("v1");
    } finally {
      await client.end().catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS "${typeOwner}"`);
      await admin.query(`DROP ROLE IF EXISTS "${policyRole}"`);
      await admin.query(`DROP ROLE IF EXISTS "${owner}"`);
      await admin.end();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  test("restores a real newer-major pg_dump archive and sanitizes real pg_restore SQL preambles for PG <17", async () => {
    const admin = new pg.Client({ connectionString: process.env.RESTORE_POINTS_TEST_DATABASE_URL });
    await admin.connect();
    const suffix = randomUUID().replaceAll("-", "");
    const database = `restore_xmajor_${suffix}`;
    const owner = `restore_xowner_${suffix}`;
    const directory = await realpath(await mkdtemp(join(tmpdir(), "restore-xmajor-")));
    const ownerUrl = new URL(process.env.RESTORE_POINTS_TEST_DATABASE_URL!);
    ownerUrl.pathname = `/${database}`;
    ownerUrl.username = owner;
    ownerUrl.password = "local-owner-password";
    const client = new pg.Client({ connectionString: ownerUrl.href });
    const origPath = process.env.PATH;
    try {
      await admin.query(`CREATE ROLE "${owner}" LOGIN PASSWORD 'local-owner-password'`);
      await admin.query(`CREATE DATABASE "${database}" OWNER "${owner}"`);
      await client.connect();
      const versionRes = await client.query<{ server_version_num: string }>(
        "SHOW server_version_num",
      );
      const serverMajor = Math.floor(Number(versionRes.rows[0]!.server_version_num) / 10_000);

      await client.query(`
        CREATE TABLE public.notes (id integer PRIMARY KEY, body text NOT NULL);
        INSERT INTO public.notes (id, body) VALUES (1, 'SET transaction_timeout = 0;');
      `);

      const adapter = new PgDumpRestorePoints({ directory });
      const point = await adapter.create({ databaseUrl: ownerUrl.href, id: "baseline" });

      // Extract real SQL from the created archive and verify preamble sanitization on PG <17
      // removes only the header SET transaction_timeout = 0; while keeping COPY data intact.
      const sqlFile = join(directory, "baseline.sql");
      const versionedDirs = discoverVersionedPostgresDirs();
      let exactDir: string | undefined;
      let newerDir: string | undefined;
      let newerMajor = -1;
      for (const dir of versionedDirs) {
        const probe = spawnSync(join(dir, "pg_dump"), ["--version"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        });
        if (probe.status !== 0) continue;
        const major = parsePostgresClientMajor(probe.stdout ?? "");
        if (major === undefined) continue;
        if (major === serverMajor && !exactDir) exactDir = dir;
        if (major > serverMajor && major > newerMajor) {
          newerMajor = major;
          newerDir = dir;
        }
      }
      const readerPgRestore = exactDir ? join(exactDir, "pg_restore") : "pg_restore";
      const dumpVersionRes = spawnSync(readerPgRestore, ["--version"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const readerMajor = parsePostgresClientMajor(dumpVersionRes.stdout ?? "");
      const extract = spawnSync(readerPgRestore, ["--file", sqlFile, point.path], {
        encoding: "utf8",
      });
      expect(extract.status).toBe(0);
      const rawSql = await readFile(sqlFile, "utf8");
      if (readerMajor !== undefined && readerMajor >= 17) {
        expect(rawSql).toMatch(/SET transaction_timeout = 0;[\s\S]*SELECT pg_catalog\.set_config/);
      }
      await sanitizeRestoreSqlFile(sqlFile, 16);
      const sanitizedSql = await readFile(sqlFile, "utf8");
      const setConfigIdx = sanitizedSql.indexOf(
        "SELECT pg_catalog.set_config('search_path', '', false);",
      );
      expect(setConfigIdx).toBeGreaterThan(-1);
      expect(sanitizedSql.slice(0, setConfigIdx)).not.toContain("SET transaction_timeout = 0;");
      expect(sanitizedSql.slice(setConfigIdx)).toContain("1\tSET transaction_timeout = 0;");
      if (rawSql.includes("\\restrict ")) {
        expect(sanitizedSql).toContain("\\restrict ");
      }

      if (newerDir) {
        // Real cross-major archive restore (e.g. PG 18 pg_dump -> PG 17 server) using
        // preferNewest for `pg_restore --list` and `max(serverMajor, dumpVersion)` afterward.
        const archiveDir = join(directory, "cross-major");
        const archivePath = join(archiveDir, "public.dump");
        await mkdir(archiveDir, { recursive: true, mode: 0o700 });
        const dump = spawnSync(
          join(newerDir, "pg_dump"),
          [
            "--no-password",
            "--format=custom",
            "--schema=public",
            "--strict-names",
            "--file",
            archivePath,
          ],
          { env: connection(ownerUrl.href).env, encoding: "utf8" },
        );
        expect(dump.status).toBe(0);
        const sha256 = createHash("sha256")
          .update(await readFile(archivePath))
          .digest("hex");

        if (exactDir) {
          process.env.PATH = `${exactDir}:${origPath ?? ""}`;
        }

        await client.query(`
          UPDATE public.notes SET body = 'mutated' WHERE id = 1;
          INSERT INTO public.notes (id, body) VALUES (2, 'extra');
        `);

        await adapter.restore({
          databaseUrl: ownerUrl.href,
          point: {
            kind: "pg_dump",
            id: "cross-major",
            target: restoreTarget(ownerUrl.href),
            path: archivePath,
            sha256,
          },
        });
        const restored = await client.query<{ id: number; body: string }>(
          "SELECT id, body FROM public.notes ORDER BY id",
        );
        expect(restored.rows).toEqual([{ id: 1, body: "SET transaction_timeout = 0;" }]);
      }
    } finally {
      if (origPath === undefined) delete process.env.PATH;
      else process.env.PATH = origPath;
      await client.end().catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS "${owner}"`);
      await admin.end();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);
});
