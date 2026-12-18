// @vitest-environment node
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Pool } from "pg";
import { createSingleOrganizationAuth } from "../single-organization";
import { eligibleAgentOrganizations } from "../agent-grant";
import { claudeFrameOrigin } from "../canvas-frame";
import { authorize, call, register, type Realm } from "./agent-grant-fixture";

const ORIGIN = "http://127.0.0.1:4555";
const SECRET = "single-organization-test-secret-000000";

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
  const resetCompletions: string[] = [];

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
    await pool.query(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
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
      onPasswordReset: (data) => {
        resetCompletions.push(data.user.email);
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

  test("sendResetPassword and onPasswordReset work and revoke existing sessions", async () => {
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
    const member1Cookie = signInRes.headers
      .getSetCookie()
      .map((item) => item.split(";")[0])
      .join("; ");
    expect((await identity.session(new Headers({ cookie: member1Cookie }))).customerId).toBe(
      "team",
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

    const resetRes = await identity.auth.handler(
      new Request(`${ORIGIN}/api/auth/reset-password`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          token: resetDeliveries[0]!.token,
          newPassword: "new-password-456",
        }),
      }),
    );
    expect(resetRes.status, await resetRes.text()).toBe(200);
    expect(resetCompletions).toEqual(["member1@example.test"]);
    // Existing session was revoked on password reset.
    await expect(identity.session(new Headers({ cookie: member1Cookie }))).rejects.toMatchObject({
      status: 401,
    });
  });

  test("device pairing issues only a human canvas token for the same organization", async () => {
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
    const flow = await authorize(realm, {
      clientId: String(registration.json!.client_id),
      cookie,
      organizationId: "team",
    });
    expect(flow.token?.response.status, flow.token?.text ?? JSON.stringify(flow)).toBe(200);
    token = String(flow.token!.json!.access_token);
    expect((await identity.grant(token, "work_session")).actor.actorId).toBe(actorId);
    await expect(identity.grant(token, "canvas")).rejects.toMatchObject({ status: 401 });
    await pool.query('delete from "member" where "userId" = $1', [actorId]);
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
