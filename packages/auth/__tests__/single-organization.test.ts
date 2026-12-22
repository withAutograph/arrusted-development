// @vitest-environment node
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { Pool } from "pg";
import { createSingleOrganizationAuth } from "../single-organization";
import {
  agentGrantReference,
  canvasGrantReference,
  eligibleAgentOrganizations,
} from "../agent-grant";
import { CANVAS_CLIENT_ID, canvasResourceIdentifier } from "../agent-grant-policy";
import { claudeFrameOrigin } from "../canvas-frame";
import { authorize, call, register, type Realm } from "./agent-grant-fixture";
import {
  addPerson,
  removePerson,
  resetPersonPassword,
} from "../../arrusted/arrusted/src/auth/server";
import { bindPoolToSearchPath } from "../../generated-app-runtime/pool";

const ORIGIN = "http://127.0.0.1:4555";
const SECRET = "single-organization-test-secret-000000";

// The migrator identifies installed Auth schemas by this SHA-256. The fixture
// still matches arrusted@0.2.1/assets/schema.sql, so one run covers both.
async function releasedAuthSchema() {
  const sql = await readFile(new URL("../schema.sql", import.meta.url), "utf8");
  expect(
    createHash("sha256").update(sql).digest("hex"),
    "Auth SQL changed. Exercise the 0.2.1 upgrade before testing grant revocation on the new schema.",
  ).toBe("27d2759b92c7159238c40bb9a5b9186e9679687b28dd188d20619c60890927e9");
  return sql;
}

async function seedGrants(
  pool: Pool,
  id: string,
  userId: string,
  appId: string,
  organizationId: string,
) {
  await pool.query(
    `insert into "oauthClient" ("id", "clientId", "redirectUris") values
      ('reset-test-client', 'reset-test-client', '[]') on conflict do nothing`,
  );
  const reference = agentGrantReference(appId, organizationId);
  const code = JSON.stringify({
    type: "authorization_code",
    userId,
    referenceId: reference,
    query: { client_id: "reset-test-client" },
  });
  await Promise.all([
    pool.query(
      `insert into "oauthConsent" ("id", "clientId", "userId", "referenceId",
          "scopes", "createdAt", "updatedAt")
        values ($1, 'reset-test-client', $2, $3, '[]', now(), now())`,
      [id, userId, reference],
    ),
    ...(["oauthRefreshToken", "oauthAccessToken"] as const).map((table) =>
      pool.query(
        `insert into "${table}" ("id", "token", "clientId", "userId", "referenceId",
            "scopes", "createdAt", "expiresAt")
          values ($1, $1, 'reset-test-client', $2, $3, '[]', now(), now() + interval '1 hour')`,
        [id, userId, reference],
      ),
    ),
    pool.query(
      `insert into "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
        values ($1, $1, $2, now() + interval '1 hour', now(), now())`,
      [id, code],
    ),
    seedDevice(pool, id, userId, appId, canvasGrantReference(appId, organizationId)),
  ]);
}

async function seedDevice(
  pool: Pool,
  id: string,
  userId: string | null,
  appId: string,
  reference: string | null,
) {
  await pool.query(
    `insert into "deviceCode" ("id", "deviceCode", "userCode", "userId", "referenceId",
        "oauthClientId", "resources", "status", "expiresAt")
      values ($1, $1, $1, $2, $3, $4, $5, 'pending', now() + interval '1 hour')`,
    [
      id,
      userId,
      reference,
      CANVAS_CLIENT_ID,
      JSON.stringify([canvasResourceIdentifier(ORIGIN, appId)]),
    ],
  );
}

async function expectGrants(pool: Pool, id: string, present: boolean) {
  for (const table of [
    "oauthConsent",
    "oauthRefreshToken",
    "oauthAccessToken",
    "verification",
    "deviceCode",
  ]) {
    const result = await pool.query(`select "id" from "${table}" where "id" = $1`, [id]);
    expect(result.rows, `${table}: ${id}`).toEqual(present ? [{ id }] : []);
  }
}

describe("createSingleOrganizationAuth configuration defaults", () => {
  const dummyPool = new Pool({
    connectionString: "postgresql://postgres:postgres@127.0.0.1:1/unused",
  });
  afterAll(async () => {
    await dummyPool.end();
  });

  test("defaults allowSignUp to false and passwordResetEnabled to false", () => {
    const identity = createSingleOrganizationAuth({
      database: dummyPool,
      origin: ORIGIN,
      secret: SECRET,
      appId: "canvas",
      organizationId: "team",
      name: "Test team",
    });
    expect(identity.allowSignUp).toBe(false);
    expect(identity.passwordResetEnabled).toBe(false);
  });

  test("reflects passwordResetEnabled when sendResetPassword is provided and validates token TTL", () => {
    const identity = createSingleOrganizationAuth({
      database: dummyPool,
      origin: ORIGIN,
      secret: SECRET,
      appId: "canvas",
      organizationId: "team",
      name: "Test team",
      sendResetPassword: () => {},
      resetPasswordTokenExpiresIn: 900,
    });
    expect(identity.passwordResetEnabled).toBe(true);

    for (const invalid of [59, 86401, 120.5, Number.NaN]) {
      expect(() =>
        createSingleOrganizationAuth({
          database: dummyPool,
          origin: ORIGIN,
          secret: SECRET,
          appId: "canvas",
          organizationId: "team",
          name: "Test team",
          resetPasswordTokenExpiresIn: invalid,
        }),
      ).toThrow(/resetPasswordTokenExpiresIn/);
    }
  });
});

// Runs in CI under AUTH_AGENT_GRANT_POSTGRES=1 (disposable local cluster) or
// against an explicitly opted-in local SINGLE_ORG_TEST_DATABASE_URL.
const explicitUrl = process.env.SINGLE_ORG_TEST_DATABASE_URL;
const postgresEnabled = Boolean(explicitUrl) || process.env.AUTH_AGENT_GRANT_POSTGRES === "1";

describe.skipIf(!postgresEnabled)("single-organization sign-in and OAuth", () => {
  const dbName = `single_org_${randomUUID().replaceAll("-", "")}`;
  const clusterPassword = randomBytes(12).toString("hex");
  let scratch = "";
  let startedCluster = false;
  let admin: Pool;
  let pool: Pool;
  let identity: ReturnType<typeof createSingleOrganizationAuth>;
  let cookie = "";
  let actorId = "";
  let token = "";
  const resetDeliveries: Array<{ email: string; token: string; url: string }> = [];
  const resetCompletions: Array<{ email: string; consentPresent: boolean }> = [];

  function runPg(cmd: string, args: string[]) {
    const result = spawnSync(cmd, args, { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`${cmd} failed: ${result.stderr}`);
  }

  beforeAll(async () => {
    let baseUrl: URL;
    if (explicitUrl) {
      baseUrl = new URL(explicitUrl);
      if (!["127.0.0.1", "localhost", "[::1]"].includes(baseUrl.hostname))
        throw new Error("Local test database required");
    } else {
      scratch = await mkdtemp(path.join(tmpdir(), "single-org-pg-"));
      await writeFile(path.join(scratch, "pwfile"), `${clusterPassword}\n`, { mode: 0o600 });
      const port = await new Promise<number>((resolve, reject) => {
        const srv = createServer();
        srv.listen(0, "127.0.0.1", () => {
          const addr = srv.address();
          srv.close((err) =>
            err ? reject(err) : resolve(typeof addr === "object" && addr ? addr.port : 0),
          );
        });
      });
      runPg("initdb", [
        "-D",
        path.join(scratch, "data"),
        "-U",
        "postgres",
        "--no-locale",
        "--encoding=UTF8",
        "--auth=scram-sha-256",
        "--pwfile",
        path.join(scratch, "pwfile"),
      ]);
      runPg("pg_ctl", [
        "-D",
        path.join(scratch, "data"),
        "-l",
        path.join(scratch, "postgres.log"),
        "-o",
        `-k ${scratch} -h 127.0.0.1 -p ${port}`,
        "start",
      ]);
      startedCluster = true;
      baseUrl = new URL(
        `postgresql://postgres:${clusterPassword}@127.0.0.1:${port}/postgres?sslmode=disable`,
      );
    }

    const ignoreAdminTermination = (p: Pool) => {
      p.on("error", (error: Error & { code?: string }) => {
        if (error.code !== "57P01") throw error;
      });
      return p;
    };
    admin = ignoreAdminTermination(new Pool({ connectionString: baseUrl.toString() }));
    await admin.query(`create database ${dbName}`);
    baseUrl.pathname = `/${dbName}`;
    pool = ignoreAdminTermination(new Pool({ connectionString: baseUrl.toString() }));
    await pool.query(await releasedAuthSchema());
    identity = createSingleOrganizationAuth({
      database: pool,
      origin: ORIGIN,
      secret: SECRET,
      appId: "canvas",
      organizationId: "team",
      name: "Test team",
      allowSignUp: true,
      sendResetPassword: (data) => {
        resetDeliveries.push({ email: data.user.email, token: data.token, url: data.url });
      },
      onPasswordReset: async (data) => {
        const consent = await pool.query('select 1 from "oauthConsent" where "id" = $1', [
          "web-reset",
        ]);
        resetCompletions.push({ email: data.user.email, consentPresent: consent.rows.length > 0 });
      },
    });
  }, 60_000);

  afterAll(async () => {
    try {
      await pool?.end();
      if (admin) {
        try {
          await admin.query(`drop database if exists ${dbName} with (force)`);
        } finally {
          await admin.end();
        }
      }
    } finally {
      if (startedCluster) {
        spawnSync("pg_ctl", ["-D", path.join(scratch, "data"), "-m", "immediate", "stop"]);
        await rm(scratch, { recursive: true, force: true });
        startedCluster = false;
      }
    }
  });

  test("omitting allowSignUp closes email sign-up by default", async () => {
    const closed = createSingleOrganizationAuth({
      database: pool,
      origin: ORIGIN,
      secret: SECRET,
      appId: "canvas",
      organizationId: "team",
      name: "Test team",
    });
    const response = await closed.auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          name: "Blocked",
          email: "blocked@example.test",
          password: "test-password-123",
        }),
      }),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  test("signup creates exactly one organization and sessions require current membership", async () => {
    for (let index = 0; index < 2; index++) {
      const response = await identity.auth.handler(
        new Request(`${ORIGIN}/api/auth/sign-up/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN },
          body: JSON.stringify({
            name: "Member",
            email: `member${index}@example.test`,
            password: "test-password-123",
          }),
        }),
      );
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      if (index === 0) {
        cookie = response.headers
          .getSetCookie()
          .map((item) => item.split(";")[0])
          .join("; ");
        actorId = body.user.id;
      }
    }
    expect(
      (await pool.query('select count(*)::int as count from "organization"')).rows[0].count,
    ).toBe(1);
    const lookup = { organizationId: "team", actorIds: [actorId, "missing"] };
    expect(await identity.actorNames(lookup)).toEqual({ [actorId]: "Member" });
    expect(await identity.actorNames({ ...lookup, organizationId: "other" })).toEqual({});
    for (const name of [" ", actorId, "member0@example.test"]) {
      await pool.query('update "user" set name = $1 where id = $2', [name, actorId]);
      expect(await identity.actorNames(lookup)).toEqual({});
    }
    await pool.query('update "user" set name = $1 where id = $2', ["Member", actorId]);
    expect((await identity.session(new Headers({ cookie }))).customerId).toBe("team");
    await expect(identity.session(new Headers())).rejects.toMatchObject({ status: 401 });
    expect(
      await eligibleAgentOrganizations(pool, {
        appId: "canvas",
        userId: actorId,
        singleOrganizationId: "team",
      }),
    ).toEqual([{ id: "team", name: "Test team" }]);
    expect(
      await eligibleAgentOrganizations(pool, {
        appId: "canvas",
        userId: actorId,
        singleOrganizationId: "other",
      }),
    ).toEqual([]);
    // No app grants or fence tables were provisioned.
    expect(
      (await pool.query("select to_regclass('app_actor_assignment') as table_name")).rows[0]
        .table_name,
    ).toBeNull();
  });

  test("web password reset revokes scoped grants and sessions before notifying the caller", async () => {
    const signInRes = await identity.auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          email: "member1@example.test",
          password: "test-password-123",
        }),
      }),
    );
    expect(signInRes.status).toBe(200);
    const {
      user: { id: resetActorId },
    } = await signInRes.json();
    const member1Cookie = signInRes.headers
      .getSetCookie()
      .map((item) => item.split(";")[0])
      .join("; ");
    expect((await identity.session(new Headers({ cookie: member1Cookie }))).customerId).toBe(
      "team",
    );
    const realm: Realm = { auth: identity.auth };
    const client = await register(realm);
    const clientId = String(client.json?.client_id);
    const resource = `${ORIGIN}/canvas/api/mcp`;
    const grant = await authorize(realm, {
      clientId,
      cookie: member1Cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
      resource,
    });
    expect(grant.token?.response.status, grant.token?.text).toBe(200);
    const accessToken = String(grant.token!.json?.access_token);
    expect((await identity.grant(accessToken, "work_session")).actor.actorId).toBe(resetActorId);
    await seedGrants(pool, "web-reset", resetActorId, "canvas", "team");
    await seedGrants(pool, "same-user-other-org", resetActorId, "canvas", "sibling-team");
    await seedGrants(pool, "same-user-other-app", resetActorId, "sibling-app", "team");
    await seedGrants(pool, "other-user", actorId, "canvas", "team");
    await seedDevice(pool, "old-claim", resetActorId, "canvas", null);
    await seedDevice(pool, "other-app-old-claim", resetActorId, "sibling-app", null);
    await seedDevice(pool, "unclaimed", null, "canvas", null);
    for (const [prefix, organizationId] of [
      ["bulk-keep", "sibling-team"],
      ["bulk-revoke", "team"],
    ] as const) {
      await pool.query(
        `insert into "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
          select $1 || i, $1 || i, $2, now() + interval '1 hour', now(), now()
          from generate_series(1, 101) as i`,
        [
          prefix,
          JSON.stringify({
            type: "authorization_code",
            userId: resetActorId,
            referenceId: agentGrantReference("canvas", organizationId),
            query: { client_id: clientId },
          }),
        ],
      );
    }
    await pool.query(
      `insert into "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
        values ('invalid-json', 'invalid-json', $1, now() + interval '1 hour', now(), now()),
          ('expired-reset', 'reset-password:expired-reset', $2, now() - interval '1 hour', now(), now())`,
      [`{"type":"authorization_code","userId":${JSON.stringify(resetActorId)},`, resetActorId],
    );

    const frameRedirect = `${claudeFrameOrigin(ORIGIN, "canvas")}/steal`;
    const blockedReq = await identity.auth.handler(
      new Request(`${ORIGIN}/api/auth/request-password-reset`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          email: "member1@example.test",
          redirectTo: frameRedirect,
        }),
      }),
    );
    expect(blockedReq.status).toBe(403);
    expect(resetDeliveries.length).toBe(0);

    const reqRes = await identity.auth.handler(
      new Request(`${ORIGIN}/api/auth/request-password-reset`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          email: "member1@example.test",
          redirectTo: `${ORIGIN}/auth/reset-password`,
        }),
      }),
    );
    expect(reqRes.status, await reqRes.text()).toBe(200);
    expect(resetDeliveries.length).toBe(1);
    expect(resetDeliveries[0]!.email).toBe("member1@example.test");

    const blockedCallback = await identity.auth.handler(
      new Request(
        `${ORIGIN}/api/auth/reset-password/${encodeURIComponent(resetDeliveries[0]!.token)}?callbackURL=${encodeURIComponent(frameRedirect)}`,
        { method: "GET" },
      ),
    );
    expect(blockedCallback.status).toBe(403);
    expect(blockedCallback.headers.get("location")).toBeNull();

    const reset = (token: string) =>
      identity.auth.handler(
        new Request(`${ORIGIN}/api/auth/reset-password`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN },
          body: JSON.stringify({ token, newPassword: "new-password-456" }),
        }),
      );
    expect((await reset("expired-reset")).status).toBe(400);
    await expectGrants(pool, "web-reset", true);

    await pool.query(`
      create function fail_test_grant_delete() returns trigger language plpgsql as $$
      begin raise exception 'test-only grant deletion failure'; end $$;
      create trigger fail_test_grant_delete before delete on "oauthConsent"
        for each row execute function fail_test_grant_delete();
    `);
    const resetToken = resetDeliveries[0]!.token;
    try {
      expect((await reset(resetToken)).status).toBe(500);
    } finally {
      await pool.query('drop trigger fail_test_grant_delete on "oauthConsent"');
    }
    await expectGrants(pool, "web-reset", true);
    expect((await identity.session(new Headers({ cookie: member1Cookie }))).actorId).toBe(
      resetActorId,
    );
    expect(resetCompletions).toEqual([]);

    const device = await call(realm, "POST", "/api/auth/device/code", {
      origin: false,
      form: {
        client_id: CANVAS_CLIENT_ID,
        scope: "canvas offline_access",
        resource: canvasResourceIdentifier(ORIGIN, "canvas"),
      },
    });
    expect(device.response.status, device.text).toBe(200);
    const userCode = String(device.json!.user_code);
    const atClaim = Promise.withResolvers<void>();
    const afterReset = Promise.withResolvers<void>();
    const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    (pool as unknown as { query: unknown }).query = async (...args: unknown[]) => {
      if (
        typeof args[0] === "string" &&
        args[0].startsWith('update "deviceCode" set "userId" = $2, "referenceId" = $3')
      ) {
        atClaim.resolve();
        await afterReset.promise;
      }
      return await query(...args);
    };
    const staleClaim = call(realm, "POST", "/api/auth/canvas-grant/organization", {
      cookie: member1Cookie,
      body: { user_code: userCode, organizationId: "team" },
    });
    try {
      await Promise.race([
        atClaim.promise,
        staleClaim.then(({ text }) => {
          throw new Error(`Canvas request ended before claiming: ${text}`);
        }),
      ]);
      // The same link still works because the failed sweep left the reset token in place.
      const resetRes = await reset(resetToken);
      expect(resetRes.status, await resetRes.text()).toBe(200);
    } finally {
      afterReset.resolve();
      (pool as unknown as { query: unknown }).query = query;
    }
    expect((await staleClaim).response.status).toBe(400);
    expect(
      (await pool.query('select "userId" from "deviceCode" where "userCode" = $1', [userCode]))
        .rows,
    ).toEqual([{ userId: null }]);
    expect(resetCompletions).toEqual([{ email: "member1@example.test", consentPresent: false }]);
    // Existing session was revoked on password reset.
    await expect(identity.session(new Headers({ cookie: member1Cookie }))).rejects.toMatchObject({
      status: 401,
    });
    await expect(identity.grant(accessToken, "work_session")).rejects.toMatchObject({
      status: 401,
    });
    const refresh = await call(realm, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "refresh_token",
        refresh_token: String(grant.token!.json?.refresh_token),
        client_id: clientId,
        resource,
      },
    });
    expect(refresh.response.status, refresh.text).toBe(400);
    expect(
      (await pool.query(`select "id" from "verification" where "id" like 'bulk-revoke%'`)).rowCount,
    ).toBe(0);
    expect(
      (await pool.query(`select "id" from "verification" where "id" like 'bulk-keep%'`)).rowCount,
    ).toBe(101);
    await expectGrants(pool, "web-reset", false);
    for (const id of ["same-user-other-org", "same-user-other-app", "other-user"]) {
      await expectGrants(pool, id, true);
    }
    expect(
      (
        await pool.query(`select "id" from "deviceCode"
        where "id" in ('old-claim', 'other-app-old-claim', 'unclaimed') order by "id"`)
      ).rows,
    ).toEqual([{ id: "other-app-old-claim" }, { id: "unclaimed" }]);
    expect(
      (await pool.query(`select "value" from "verification" where "id" = 'invalid-json'`)).rows,
    ).toEqual([
      { value: `{"type":"authorization_code","userId":${JSON.stringify(resetActorId)},` },
    ]);
  });

  test("people reset and removal revoke only scoped grants and roll back together", async () => {
    const schema = await releasedAuthSchema();
    for (const name of ["auth_cli", "auth_cli_sibling"]) {
      await pool.query(`create schema "${name}"`);
      await bindPoolToSearchPath(pool, name).query(schema);
    }
    const scoped = bindPoolToSearchPath(pool, "auth_cli");
    const sibling = bindPoolToSearchPath(pool, "auth_cli_sibling");
    const input = {
      database: pool,
      authSchema: "auth_cli",
      email: "cli@example.test",
      organizationId: "team",
    };
    const member = await addPerson(input);
    await addPerson({ ...input, organizationId: "sibling-team" });
    await sibling.query(
      `insert into "user" ("id", "name", "email", "emailVerified")
      values ($1, 'Sibling app member', $2, true)`,
      [member.userId, input.email],
    );

    await seedGrants(scoped, "cli-target", member.userId, "canvas", "team");
    await seedGrants(scoped, "cli-other-org", member.userId, "canvas", "sibling-team");
    await seedGrants(sibling, "cli-target", member.userId, "other-app", "team");
    await scoped.query(
      `insert into "oauthResource" ("id", "identifier", "name", "allowedScopes")
        values ('cli-canvas', $1, 'Canvas', '["canvas"]')`,
      [canvasResourceIdentifier(ORIGIN, "canvas")],
    );
    await seedDevice(scoped, "cli-legacy", member.userId, "canvas", null);
    await seedDevice(scoped, "cli-unregistered", member.userId, "sibling-app", null);
    await seedDevice(scoped, "cli-unclaimed", null, "canvas", null);
    const remainingLegacy = async () =>
      (
        await scoped.query(`select "id" from "deviceCode"
        where "referenceId" is null order by "id"`)
      ).rows.map((row) => row.id);
    await expect(
      resetPersonPassword({
        ...input,
        onGeneratedPassword: () => {
          throw new Error("test rollback");
        },
      }),
    ).rejects.toThrow("test rollback");
    await expectGrants(scoped, "cli-target", true);
    expect(await remainingLegacy()).toEqual(["cli-legacy", "cli-unclaimed", "cli-unregistered"]);

    await resetPersonPassword(input);
    await expectGrants(scoped, "cli-target", false);
    expect(await remainingLegacy()).toEqual(["cli-unclaimed", "cli-unregistered"]);
    await seedGrants(scoped, "cli-target", member.userId, "canvas", "team");
    await seedDevice(scoped, "cli-legacy", member.userId, "canvas", null);
    await expect(removePerson(input)).resolves.toMatchObject({ removed: true });
    await expectGrants(scoped, "cli-target", false);
    expect(await remainingLegacy()).toEqual(["cli-unclaimed", "cli-unregistered"]);
    await expectGrants(scoped, "cli-other-org", true);
    await expectGrants(sibling, "cli-target", true);
  });

  test.each([
    { action: "hosted reset", boundary: "consent" },
    { action: "CLI reset", boundary: "code" },
    { action: "member removal", boundary: "committing consent" },
  ])("$action orders against an in-flight MCP $boundary write", async ({ action, boundary }) => {
    const organizationId = "team";
    const authSchema = `auth_lifecycle_${randomUUID().replaceAll("-", "")}`;
    await pool.query(`create schema "${authSchema}"`);
    const scoped = bindPoolToSearchPath(pool, authSchema);
    await scoped.query(await releasedAuthSchema());
    let resetToken = "";
    const app = createSingleOrganizationAuth({
      database: pool,
      authSchema,
      origin: ORIGIN,
      secret: SECRET,
      appId: "canvas",
      organizationId,
      name: "MCP lifecycle test",
      allowSignUp: true,
      sendResetPassword: ({ token }) => {
        resetToken = token;
      },
    });
    const realm = { auth: app.auth };
    const email = "lifecycle@example.test";
    const signup = await call(realm, "POST", "/api/auth/sign-up/email", {
      body: { email, name: "Lifecycle member", password: "test-password-123" },
    });
    expect(signup.response.status, signup.text).toBe(200);
    const memberCookie = signup.response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const userId = (signup.json!.user as { id: string }).id;
    const registration = await register(realm);
    expect(registration.response.status, registration.text).toBe(201);
    const clientId = String(registration.json!.client_id);
    const flow = await authorize(realm, {
      clientId,
      cookie: memberCookie,
      organizationId,
      stopAtConsent: true,
    });
    const consentUrl = new URL(flow.next, ORIGIN);
    expect(consentUrl.pathname).toBe("/auth/oauth/consent");
    if (action === "hosted reset") {
      const request = await call(realm, "POST", "/api/auth/request-password-reset", {
        body: { email, redirectTo: `${ORIGIN}/auth/reset-password` },
      });
      expect(request.response.status, request.text).toBe(200);
      expect(resetToken).not.toBe("");
    }

    // Pause the checked-out connection just before a targeted write for each
    // reset. For removal, pause inside PostgreSQL after the write has locked
    // the session, and observe that removal is waiting on that lock.
    if (boundary === "committing consent") {
      await scoped.query(`create function pause_test_consent() returns trigger language plpgsql as $$
        begin perform pg_advisory_xact_lock(57558); return new; end $$;
        create trigger pause_test_consent before insert on "oauthConsent"
          for each row execute function pause_test_consent();`);
    }
    const blocker = boundary === "committing consent" ? await pool.connect() : undefined;
    if (blocker) {
      try {
        await blocker.query("begin");
        await blocker.query("select pg_advisory_xact_lock(57558)");
      } catch (error) {
        blocker.release(true);
        throw error;
      }
    }
    const atWrite = Promise.withResolvers<void>();
    const resumeWrite = Promise.withResolvers<void>();
    const connect = pool.connect.bind(pool);
    let paused = false;
    const connectionSpy = vi.spyOn(pool, "connect").mockImplementation(((
      callback?: Parameters<Pool["connect"]>[0],
    ) => {
      if (callback) return connect(callback);
      return connect().then(
        (client) =>
          new Proxy(client, {
            get(target, key) {
              if (key === "query")
                return async (sql: string, values?: unknown[]) => {
                  const targetWrite =
                    boundary === "consent"
                      ? sql.startsWith('insert into "oauthConsent"')
                      : boundary === "code" && sql.startsWith('insert into "verification"');
                  if (
                    targetWrite &&
                    !paused &&
                    values?.some((value) => typeof value === "string" && value.includes(clientId))
                  ) {
                    paused = true;
                    atWrite.resolve();
                    await resumeWrite.promise;
                  }
                  return target.query(sql, values);
                };
              const value = Reflect.get(target, key, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          }),
      );
    }) as Pool["connect"]);
    const staleConsent = call(realm, "POST", "/api/auth/oauth2/consent", {
      cookie: memberCookie,
      body: { accept: true, oauth_query: consentUrl.search.slice(1) },
    });
    const operator = { database: pool, authSchema, email, organizationId };
    let removal: ReturnType<typeof removePerson> | undefined;
    let consentLock: Promise<void> | undefined;
    let removalLock: Promise<void> | undefined;
    try {
      const writePaused = blocker
        ? (consentLock = expect
            .poll(async () => {
              const result = await pool.query(`select 1 from pg_stat_activity
            where datname = current_database() and wait_event = 'advisory'
              and query like 'insert into "oauthConsent"%'`);
              return result.rows.length;
            })
            .toBe(1))
        : atWrite.promise;
      await Promise.race([
        writePaused,
        staleConsent.then(({ text }) => {
          throw new Error(`OAuth completed before the write pause: ${text}`);
        }),
      ]);
      if (action === "hosted reset") {
        const reset = await call(realm, "POST", "/api/auth/reset-password", {
          body: { token: resetToken, newPassword: "new-password-456" },
        });
        expect(reset.response.status, reset.text).toBe(200);
      } else if (action === "CLI reset") {
        expect(await resetPersonPassword(operator)).toMatchObject({ userId });
      } else {
        removal = removePerson(operator);
        removalLock = expect
          .poll(async () => {
            const result = await pool.query(`select 1 from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'
                    and query like 'delete from "session" where "userId" =%'`);
            return result.rows.length;
          })
          .toBe(1);
        await Promise.race([
          removalLock,
          removal.then(() => {
            throw new Error("Removal finished while consent still held the session lock");
          }),
        ]);
      }
    } finally {
      resumeWrite.resolve();
      connectionSpy.mockRestore();
      if (blocker) await blocker.query("rollback").finally(() => blocker.release());
      await Promise.allSettled([staleConsent, removal, consentLock, removalLock]);
    }
    const consent = await staleConsent;
    if (removal) expect(await removal).toMatchObject({ removed: true, userId });
    else expect(consent.response.status, consent.text).toBe(401);
    expect(
      (await scoped.query('select 1 from "oauthConsent" where "clientId" = $1', [clientId])).rows,
    ).toEqual([]);
    expect(
      (
        await scoped.query(
          `select 1 from "verification" where "value" like '{"type":"authorization_code"%'
      and strpos("value", $1) > 0`,
          [clientId],
        )
      ).rows,
    ).toEqual([]);
  });

  test("device verification redirects without claiming and Canvas still pairs", async () => {
    const realm = { pool, auth: identity.auth } as unknown as Realm;
    const started = await call(realm, "POST", "/api/auth/device/code", {
      origin: false,
      form: {
        client_id: "autograph-canvas",
        scope: "canvas offline_access",
        resource: `${ORIGIN}/canvas/api/canvas`,
      },
    });
    expect(started.response.status, started.text).toBe(200);
    const userCode = String(started.json!.user_code);
    for (const browserCookie of [cookie, undefined]) {
      // The app accepts the code as shown in chat, including pasted whitespace.
      const pastedCode = ` ${userCode} `;
      const query = new URLSearchParams({
        user_code: pastedCode,
        redirectTo: "https://example.test",
      });
      const opened = await call(realm, "GET", `/api/auth/device?${query}`, {
        cookie: browserCookie,
      });
      expect(opened.response.status, opened.text).toBe(302);
      expect(opened.response.headers.get("location")).toBe(
        `/auth/device?${new URLSearchParams({ user_code: pastedCode })}`,
      );
      expect(opened.response.headers.getSetCookie()).toEqual([]);
      const preview = await call(realm, "POST", "/api/auth/canvas-grant/context", {
        cookie: browserCookie,
        body: { user_code: pastedCode, claim: false },
      });
      expect(preview.response.status, preview.text).toBe(browserCookie ? 200 : 401);
      expect(
        (
          await pool.query(
            'select "status", "userId", "referenceId" from "deviceCode" where "userCode" = $1',
            [userCode],
          )
        ).rows,
      ).toEqual([{ status: "pending", userId: null, referenceId: null }]);
    }
    const selected = await call(realm, "POST", "/api/auth/canvas-grant/organization", {
      cookie,
      body: { user_code: userCode, organizationId: "team" },
    });
    expect(selected.response.status, selected.text).toBe(200);
    const approved = await call(realm, "POST", "/api/auth/device/approve", {
      cookie,
      body: { userCode },
    });
    expect(approved.response.status, approved.text).toBe(200);
    const issued = await call(realm, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: String(started.json!.device_code),
        client_id: "autograph-canvas",
      },
    });
    expect(issued.response.status, issued.text).toBe(200);
    const canvasToken = String(issued.json!.access_token);
    expect((await identity.grant(canvasToken, "canvas")).organizationId).toBe("team");
    await expect(identity.grant(canvasToken, "work_session")).rejects.toMatchObject({
      status: 401,
    });
  });

  test("PKCE OAuth works without app grants, and revocation closes browser and agent access", async () => {
    const realm = { pool, auth: identity.auth } as unknown as Realm;
    const registration = await register(realm);
    expect(registration.response.status, registration.text).toBe(201);
    const clientId = String(registration.json!.client_id);
    const flow = await authorize(realm, { clientId, cookie, organizationId: "team" });
    expect(flow.token?.response.status, flow.token?.text ?? JSON.stringify(flow)).toBe(200);
    const consentId = () =>
      pool.query('select "id" from "oauthConsent" where "clientId" = $1', [clientId]);
    const beforeRenewal = (await consentId()).rows;
    const renewed = await authorize(realm, {
      clientId,
      cookie,
      organizationId: "team",
      promptConsent: true,
    });
    expect(new URL(renewed.next, ORIGIN).pathname).toBe("/auth/oauth/consent");
    expect(renewed.token?.response.status, renewed.token?.text ?? JSON.stringify(renewed)).toBe(
      200,
    );
    expect((await consentId()).rows).toEqual(beforeRenewal);
    token = String(flow.token!.json!.access_token);
    expect((await identity.grant(token, "work_session")).actor.actorId).toBe(actorId);
    await expect(identity.grant(token, "canvas")).rejects.toMatchObject({ status: 401 });
    await pool.query('delete from "member" where "userId" = $1', [actorId]);
    expect(await identity.actorNames({ organizationId: "team", actorIds: [actorId] })).toEqual({});
    await expect(identity.session(new Headers({ cookie }))).rejects.toMatchObject({ status: 403 });
    await expect(identity.grant(token, "work_session")).rejects.toMatchObject({ status: 403 });
    await pool.query(
      'insert into "member" ("id", "userId", "organizationId", "role", "createdAt") values ($1, $2, $3, $4, now())',
      [randomUUID(), actorId, "team", "member"],
    );
    await pool.query('delete from "oauthConsent" where "userId" = $1', [actorId]);
    await expect(identity.grant(token, "work_session")).rejects.toMatchObject({ status: 401 });
  });
});
