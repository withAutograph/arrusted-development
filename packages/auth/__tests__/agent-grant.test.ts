// @vitest-environment node
// Credential-boundary and verifier tests for packages/auth/agent-grant.ts
// exercised through the retained createSingleOrganizationAuth surface over a
// disposable PostgreSQL cluster.
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createSingleOrganizationAuth } from "../single-organization";
import {
  APP,
  authorize,
  call,
  ORIGIN,
  register,
  RESOURCE,
  type Realm,
} from "./agent-grant-fixture";

const enabled = process.env.AUTH_AGENT_GRANT_POSTGRES === "1";

describe.skipIf(!enabled)("agent-grant credential boundaries (single-organization)", () => {
  const password = randomBytes(12).toString("hex");
  let scratch = "";
  let port = 0;
  let started = false;
  const pools: Pool[] = [];

  function runPg(name: string, args: string[]) {
    const result = spawnSync(name, args, { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`${name} failed: ${result.stderr}`);
  }

  const connectionUrl = (database: string) =>
    `postgresql://postgres:${password}@127.0.0.1:${port}/${database}?sslmode=disable`;

  async function createHarness() {
    const database = `ag_so_${randomUUID().replaceAll("-", "")}`;
    const admin = new Pool({ connectionString: connectionUrl("postgres") });
    await admin.query(`create database "${database}"`);
    await admin.end();
    const pool = new Pool({ connectionString: connectionUrl(database) });
    pools.push(pool);
    await pool.query(await readFile(path.join(import.meta.dirname, "../schema.sql"), "utf8"));
    const identity = createSingleOrganizationAuth({
      database: pool,
      origin: ORIGIN,
      secret: "agent-grant-single-org-test-secret-000000",
      appId: APP,
      organizationId: "team",
      name: "Test team",
      allowSignUp: true,
    });
    const r: Realm = { auth: identity.auth };
    const signedUp = await call(r, "POST", "/api/auth/sign-up/email", {
      body: { name: "Member", email: "member@example.test", password: "test-password-123" },
    });
    expect(signedUp.response.status, signedUp.text).toBe(200);
    const cookie = signedUp.response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const actorId = String((signedUp.json!.user as { id: string }).id);
    return { pool, identity, r, cookie, actorId };
  }

  beforeAll(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), "auth-agent-grant-so-"));
    port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") return reject(new Error("no port"));
        server.close(() => resolve(address.port));
      });
    });
    await writeFile(path.join(scratch, "pwfile"), password);
    runPg("initdb", [
      "-D",
      path.join(scratch, "data"),
      "-U",
      "postgres",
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
    started = true;
  }, 60_000);

  afterAll(async () => {
    if (!started) return;
    await Promise.allSettled(pools.splice(0).map((p) => p.end()));
    spawnSync("pg_ctl", ["-D", path.join(scratch, "data"), "-m", "immediate", "stop"]);
    await rm(scratch, { recursive: true, force: true });
    started = false;
  });

  test("discovery advertises issuer, registration, PKCE S256 and scopes", async () => {
    const { r } = await createHarness();
    const res = await call(r, "GET", "/api/auth/.well-known/oauth-authorization-server", {
      origin: false,
    });
    expect(res.response.status, res.text).toBe(200);
    expect(res.json?.issuer).toBe(`${ORIGIN}/api/auth`);
    expect(res.json?.registration_endpoint).toBe(`${ORIGIN}/api/auth/oauth2/register`);
    expect(res.json?.code_challenge_methods_supported).toContain("S256");
    expect(res.json?.scopes_supported).toEqual(
      expect.arrayContaining(["work_session", "offline_access"]),
    );
  });

  test("registration admits public clients only and strips privileged fields", async () => {
    const { r, pool } = await createHarness();
    const confidential = await register(r, { token_endpoint_auth_method: "client_secret_basic" });
    expect(confidential.response.status).toBe(400);

    const skipping = await register(r, { skip_consent: true });
    expect(skipping.response.status, skipping.text).toBe(400);

    const registered = await register(r, {
      redirect_uris: ["http://127.0.0.1:41234/callback"],
      require_pkce: false,
      enable_end_session: true,
      disabled: true,
      type: "web",
    });
    expect(registered.response.status, registered.text).toBe(201);
    const clientId = String(registered.json!.client_id);
    const row = (await pool.query('select * from "oauthClient" where "clientId" = $1', [clientId]))
      .rows[0];
    expect(row.tokenEndpointAuthMethod).toBe("none");
    expect(row.clientSecret).toBeNull();
    expect(row.skipConsent).not.toBe(true);
    expect(row.requirePKCE).not.toBe(false);
    expect(row.disabled).not.toBe(true);
    expect(row.enableEndSession).toBeFalsy();
  });

  test("PKCE refuses a wrong code_verifier and rejects an unknown resource", async () => {
    const { r, cookie } = await createHarness();
    const reg = await register(r);
    expect(reg.response.status, reg.text).toBe(201);
    const clientId = String(reg.json!.client_id);

    const badResource = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
      resource: `${ORIGIN}/unknown/api/mcp`,
    });
    expect(badResource.code).toBeNull();
    expect(badResource.organizationPage).toMatch(/invalid_target|error/u);

    const flow = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
      stopBeforeExchange: true,
    });
    expect(flow.code).toBeTruthy();

    const badExchange = await call(r, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "authorization_code",
        code: flow.code!,
        redirect_uri: "http://localhost:33418/callback",
        client_id: clientId,
        code_verifier: "wrong-verifier-0000000000000000000000000000000000",
        resource: RESOURCE,
      },
    });
    expect(badExchange.response.status).toBe(400);
  });

  test("refresh rotates, refuses reused refresh tokens, and stops when access ends", async () => {
    const { r, cookie, pool, identity, actorId } = await createHarness();
    const reg = await register(r);
    const clientId = String(reg.json!.client_id);
    const flow = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    });
    expect(flow.token?.response.status, flow.token?.text).toBe(200);
    const firstRefresh = String(flow.token!.json!.refresh_token);

    const rotated = await call(r, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "refresh_token",
        refresh_token: firstRefresh,
        client_id: clientId,
        resource: RESOURCE,
      },
    });
    expect(rotated.response.status, rotated.text).toBe(200);
    const secondRefresh = String(rotated.json!.refresh_token);
    expect(secondRefresh).not.toBe(firstRefresh);
    expect(
      (await identity.grant(String(rotated.json!.access_token), "work_session")).actor.actorId,
    ).toBe(actorId);

    // Reusing the rotated-away refresh token must fail.
    const reused = await call(r, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "refresh_token",
        refresh_token: firstRefresh,
        client_id: clientId,
        resource: RESOURCE,
      },
    });
    expect(reused.response.status).toBe(400);

    // Removing membership blocks subsequent refresh issuance.
    await pool.query('delete from "member" where "userId" = $1', [actorId]);
    const afterLoss = await call(r, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "refresh_token",
        refresh_token: secondRefresh,
        client_id: clientId,
        resource: RESOURCE,
      },
    });
    expect(afterLoss.response.status).toBeGreaterThanOrEqual(400);
  });

  test("revoking the grant refuses unexpired tokens, revokes refresh tokens, and blocks prior codes", async () => {
    const { r, cookie, pool, identity } = await createHarness();
    const reg = await register(r);
    const clientId = String(reg.json!.client_id);

    const flow = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    });
    expect(flow.token?.response.status, flow.token?.text).toBe(200);
    const accessToken = String(flow.token!.json!.access_token);
    const refreshToken = String(flow.token!.json!.refresh_token);

    // Also hold an unexchanged authorization code issued before revocation.
    const pending = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
      stopBeforeExchange: true,
    });
    expect(pending.code).toBeTruthy();

    const verified = await identity.grant(accessToken, "work_session");
    const listed = await call(r, "GET", "/api/auth/oauth2/get-consents", { cookie });
    expect(listed.response.status, listed.text).toBe(200);
    expect(JSON.stringify(listed.json)).toContain(verified.grantId);

    const revoked = await call(r, "POST", "/api/auth/oauth2/delete-consent", {
      cookie,
      body: { id: verified.grantId },
    });
    expect(revoked.response.status, revoked.text).toBe(200);

    await expect(identity.grant(accessToken, "work_session")).rejects.toMatchObject({
      status: 401,
    });

    const refreshAttempt = await call(r, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        resource: RESOURCE,
      },
    });
    expect(refreshAttempt.response.status).toBe(400);

    const codeAttempt = await call(r, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "authorization_code",
        code: pending.code!,
        redirect_uri: "http://localhost:33418/callback",
        client_id: clientId,
        code_verifier: pending.verifier,
        resource: RESOURCE,
      },
    });
    expect(codeAttempt.response.status).toBe(400);

    const remainingRefresh = (await pool.query('select "id" from "oauthRefreshToken"')).rows.length;
    expect(remainingRefresh).toBe(0);
  });

  test("verifier refuses wrong audience, issuer, signature, scope, expiry and org", async () => {
    const { r, cookie, identity } = await createHarness();
    const reg = await register(r);
    const clientId = String(reg.json!.client_id);
    const flow = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    });
    const validToken = String(flow.token!.json!.access_token);
    expect((await identity.grant(validToken, "work_session")).organizationId).toBe("team");

    // Wrong scope
    await expect(identity.grant(validToken, "canvas")).rejects.toMatchObject({ status: 401 });

    // Tampered signature
    const parts = validToken.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, -4)}AAAA`;
    await expect(identity.grant(tampered, "work_session")).rejects.toMatchObject({ status: 401 });

    // Forged JWT (wrong key, wrong issuer, wrong audience, expired, wrong org)
    const { privateKey } = generateKeyPairSync("ed25519");
    const b64url = (obj: Record<string, unknown>) =>
      Buffer.from(JSON.stringify(obj)).toString("base64url");
    const forged = (claims: Record<string, unknown>, expOffsetSec = 300) => {
      const now = Math.floor(Date.now() / 1000);
      const body = `${b64url({ alg: "EdDSA", kid: "forged" })}.${b64url({
        iat: now,
        exp: now + expOffsetSec,
        ...claims,
      })}`;
      const sig = sign(null, Buffer.from(body), privateKey).toString("base64url");
      return `${body}.${sig}`;
    };

    for (const token of [
      forged({
        iss: "https://evil.example/api/auth",
        aud: RESOURCE,
        sub: "u",
        scope: "work_session",
        organization_id: "team",
      }),
      forged({
        iss: `${ORIGIN}/api/auth`,
        aud: `${ORIGIN}/other/api/mcp`,
        sub: "u",
        scope: "work_session",
        organization_id: "team",
      }),
      forged(
        {
          iss: `${ORIGIN}/api/auth`,
          aud: RESOURCE,
          sub: "u",
          scope: "work_session",
          organization_id: "other-org",
        },
        -60,
      ),
    ]) {
      await expect(identity.grant(token, "work_session")).rejects.toMatchObject({ status: 401 });
    }
  });
});
