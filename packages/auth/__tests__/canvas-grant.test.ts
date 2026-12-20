// @vitest-environment node
// Canvas RFC 8628 device sign-in and CORS boundary tests over PostgreSQL,
// exercised through the retained createSingleOrganizationAuth and
// withCanvasFrameCors exports.
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { canvasGrantReference } from "../agent-grant";
import {
  CANVAS_AUTH_ENDPOINTS,
  CANVAS_CLIENT_ID,
  canvasResourceIdentifier,
} from "../agent-grant-policy";
import { claudeFrameOrigin, readCanvasFrameOrigins, withCanvasFrameCors } from "../canvas-frame";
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

const FRAME = "https://frame.chat.example";
const CANVAS = canvasResourceIdentifier(ORIGIN, APP);
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

const claims = (token: string) =>
  JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;

describe.skipIf(process.env.AUTH_AGENT_GRANT_POSTGRES !== "1")(
  "canvas device sign-in over PostgreSQL (single-organization)",
  () => {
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

    beforeAll(async () => {
      scratch = await mkdtemp(path.join(tmpdir(), "auth-canvas-grant-so-"));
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
      started = true;
    }, 60_000);

    afterAll(async () => {
      if (!started) return;
      await Promise.allSettled(pools.splice(0).map((p) => p.end()));
      spawnSync("pg_ctl", ["-D", path.join(scratch, "data"), "-m", "immediate", "stop"]);
      await rm(scratch, { recursive: true, force: true });
      started = false;
    });

    async function createCanvasHarness() {
      const database = `cg_so_${randomUUID().replaceAll("-", "")}`;
      const admin = new Pool({ connectionString: connectionUrl("postgres") });
      await admin.query(`create database "${database}"`);
      await admin.end();
      const pool = new Pool({ connectionString: connectionUrl(database) });
      pools.push(pool);
      await pool.query(await readFile(path.join(import.meta.dirname, "../schema.sql"), "utf8"));

      const prevOrigins = process.env.CANVAS_FRAME_ORIGINS;
      process.env.CANVAS_FRAME_ORIGINS = FRAME;
      let identity: ReturnType<typeof createSingleOrganizationAuth>;
      try {
        identity = createSingleOrganizationAuth({
          database: pool,
          origin: ORIGIN,
          secret: "canvas-grant-single-org-test-secret-00000",
          appId: APP,
          organizationId: "team",
          name: "Test team",
          allowSignUp: true,
        });
      } finally {
        if (prevOrigins === undefined) delete process.env.CANVAS_FRAME_ORIGINS;
        else process.env.CANVAS_FRAME_ORIGINS = prevOrigins;
      }

      const r: Realm = { auth: identity.auth };
      const origins = [FRAME, claudeFrameOrigin(ORIGIN, APP)];
      const corsHandler = (request: Request) =>
        withCanvasFrameCors(request, { origins, paths: CANVAS_AUTH_ENDPOINTS }, (req) =>
          identity.auth.handler(req),
        );

      const frame = (
        method: string,
        pathAndQuery: string,
        form?: Record<string, string>,
        origin = FRAME,
        cookie?: string,
      ) =>
        call(r, method, pathAndQuery, {
          origin,
          handler: corsHandler,
          ...(form ? { form } : {}),
          ...(cookie ? { cookie } : {}),
        });

      const signUp = async (email: string) => {
        const res = await call(r, "POST", "/api/auth/sign-up/email", {
          body: { name: "Member", email, password: "test-password-123" },
        });
        expect(res.response.status, res.text).toBe(200);
        const cookie = res.response.headers
          .getSetCookie()
          .map((value) => value.split(";")[0])
          .join("; ");
        return { cookie, actorId: String((res.json!.user as { id: string }).id) };
      };

      const member = await signUp("member@example.test");
      return { pool, identity, r, frame, corsHandler, member, signUp };
    }

    const startDevice = (
      frame: Awaited<ReturnType<typeof createCanvasHarness>>["frame"],
      overrides: Record<string, string> = {},
    ) =>
      frame("POST", "/api/auth/device/code", {
        client_id: CANVAS_CLIENT_ID,
        scope: "canvas offline_access",
        resource: CANVAS,
        ...overrides,
      });

    const allowPoll = (pool: Pool) => pool.query('update "deviceCode" set "lastPolledAt" = null');

    async function pair(setup: Awaited<ReturnType<typeof createCanvasHarness>>) {
      const { r, pool, frame, member } = setup;
      const startedRes = await startDevice(frame);
      expect(startedRes.response.status, startedRes.text).toBe(200);
      const userCode = String(startedRes.json!.user_code);
      const deviceCode = String(startedRes.json!.device_code);
      const context = await call(r, "POST", "/api/auth/canvas-grant/context", {
        cookie: member.cookie,
        body: { user_code: userCode },
      });
      const pick = await call(r, "POST", "/api/auth/canvas-grant/organization", {
        cookie: member.cookie,
        body: { user_code: userCode, organizationId: "team" },
      });
      const approve = await call(r, "POST", "/api/auth/device/approve", {
        cookie: member.cookie,
        body: { userCode },
      });
      await allowPoll(pool);
      const token = await frame("POST", "/api/auth/oauth2/token", {
        grant_type: DEVICE_GRANT,
        device_code: deviceCode,
        client_id: CANVAS_CLIENT_ID,
      });
      return { started: startedRes, userCode, deviceCode, context, pick, approve, token };
    }

    test("frame origins: configured plus Claude's derived one, trusted by the realm", async () => {
      const { identity } = await createCanvasHarness();
      expect(readCanvasFrameOrigins({ CANVAS_FRAME_ORIGINS: `${FRAME}, ${FRAME}/` })).toEqual([
        FRAME,
      ]);
      expect(() => readCanvasFrameOrigins({ CANVAS_FRAME_ORIGINS: "http://frame.test" })).toThrow();
      expect(() => readCanvasFrameOrigins({ CANVAS_FRAME_ORIGINS: `${FRAME}/path` })).toThrow();
      const claude = claudeFrameOrigin(ORIGIN, APP);
      expect(claude).toMatch(/^https:\/\/[0-9a-f]{32}\.claudemcpcontent\.com$/u);
      const trustedOrigins = identity.auth.options.trustedOrigins as (
        request?: Request,
      ) => string[];
      for (const endpoint of CANVAS_AUTH_ENDPOINTS) {
        const trusted = trustedOrigins(new Request(`${ORIGIN}${endpoint}`, { method: "POST" }));
        expect(trusted).toContain(FRAME);
        expect(trusted).toContain(claude);
      }
      const resetTrusted = trustedOrigins(
        new Request(`${ORIGIN}/api/auth/request-password-reset`, { method: "POST" }),
      );
      expect(resetTrusted).toEqual([ORIGIN]);
      expect(trustedOrigins(undefined)).toEqual([ORIGIN]);
    });

    test("CORS answers the frame on device and token endpoints only, strips cookies, and omits credentials", async () => {
      const { frame } = await createCanvasHarness();
      for (const endpoint of CANVAS_AUTH_ENDPOINTS) {
        const preflight = await frame("OPTIONS", endpoint);
        expect(preflight.response.status, endpoint).toBe(204);
        expect(preflight.response.headers.get("access-control-allow-origin")).toBe(FRAME);
        expect(preflight.response.headers.get("access-control-allow-headers")).toMatch(
          /authorization/u,
        );
        expect(preflight.response.headers.get("access-control-allow-credentials")).toBeNull();

        const foreign = await frame("OPTIONS", endpoint, undefined, "https://evil.example");
        expect(foreign.response.status).toBe(403);
        expect(foreign.response.headers.get("access-control-allow-origin")).toBeNull();
      }

      // Cross-origin Cookie header is stripped before reaching the handler on CORS endpoints.
      let seenCookie: string | null = "untouched";
      await withCanvasFrameCors(
        new Request(`${ORIGIN}/api/auth/device/code`, {
          method: "POST",
          headers: { origin: FRAME, cookie: "better-auth.session_token=secret" },
        }),
        { origins: [FRAME], paths: CANVAS_AUTH_ENDPOINTS },
        async (forwarded) => {
          seenCookie = forwarded.headers.get("cookie");
          return new Response("ok", { status: 200 });
        },
      );
      expect(seenCookie).toBeNull();

      // Other auth paths get no CORS header.
      const other = await frame("POST", "/api/auth/oauth2/register", {});
      expect(other.response.headers.get("access-control-allow-origin")).toBeNull();

      // Refusals on CORS endpoints still carry the frame's CORS header so the frame can read errors.
      const refused = await startDevice(frame, { client_id: "someone-else" });
      expect(refused.response.status).toBe(400);
      expect(refused.json?.error).toBe("unauthorized_client");
      expect(refused.response.headers.get("access-control-allow-origin")).toBe(FRAME);
    });

    test("device sign-in issues a canvas token bound to the consent row and spends the code", async () => {
      const setup = await createCanvasHarness();
      const { pool, identity, frame, member } = setup;
      const flow = await pair(setup);

      expect(flow.started.response.headers.get("access-control-allow-origin")).toBe(FRAME);
      expect(flow.started.json?.verification_uri_complete).toBe(
        `${ORIGIN}/auth/device?user_code=${flow.userCode}`,
      );
      expect(flow.context.json?.app).toEqual({ id: APP, resource: CANVAS });
      expect(flow.pick.response.status, flow.pick.text).toBe(200);
      expect(flow.approve.response.status, flow.approve.text).toBe(200);
      expect(flow.token.response.status, flow.token.text).toBe(200);
      expect(flow.token.response.headers.get("access-control-allow-origin")).toBe(FRAME);

      const access = String(flow.token.json!.access_token);
      const consent = await pool.query(
        'select "id", "resources" from "oauthConsent" where "clientId" = $1 and "userId" = $2 and "referenceId" = $3',
        [CANVAS_CLIENT_ID, member.actorId, canvasGrantReference(APP, "team")],
      );
      expect(consent.rows.length).toBe(1);
      expect(consent.rows[0]!.resources).toEqual([CANVAS]);

      const payload = claims(access);
      expect(payload.aud).toBe(CANVAS);
      expect(payload.sub).toBe(member.actorId);
      expect(payload.azp).toBe(CANVAS_CLIENT_ID);
      expect(payload.org).toBe("team");
      expect(payload.grant).toBe(consent.rows[0]!.id);
      expect(payload.scope).toBe("canvas offline_access");

      const verified = await identity.grant(access, "canvas");
      expect(verified.kind).toBe("canvas");
      expect(verified.organizationId).toBe("team");
      expect(verified.grantId).toBe(payload.grant);
      await expect(identity.grant(access, "work_session")).rejects.toMatchObject({ status: 401 });

      // Device code cannot be replayed.
      await allowPoll(pool);
      const replay = await frame("POST", "/api/auth/oauth2/token", {
        grant_type: DEVICE_GRANT,
        device_code: flow.deviceCode,
        client_id: CANVAS_CLIENT_ID,
      });
      expect(replay.response.status).toBe(400);
      expect(replay.json?.access_token).toBeUndefined();
    });

    test("refresh rotates on the same consent row; revocation and membership loss end access", async () => {
      const setup = await createCanvasHarness();
      const { r, pool, identity, frame, member } = setup;
      const flow = await pair(setup);
      const access = String(flow.token.json!.access_token);
      const firstRefresh = String(flow.token.json!.refresh_token);
      const grantId = String(claims(access).grant);

      const rotated = await frame("POST", "/api/auth/oauth2/token", {
        grant_type: "refresh_token",
        refresh_token: firstRefresh,
        client_id: CANVAS_CLIENT_ID,
        resource: CANVAS,
      });
      expect(rotated.response.status, rotated.text).toBe(200);
      const secondAccess = String(rotated.json!.access_token);
      const secondRefresh = String(rotated.json!.refresh_token);
      expect(secondRefresh).not.toBe(firstRefresh);
      expect(claims(secondAccess).grant).toBe(grantId);

      // Revoking consent closes unexpired access token and sweeps refresh tokens.
      const deleted = await call(r, "POST", "/api/auth/oauth2/delete-consent", {
        cookie: member.cookie,
        body: { id: grantId },
      });
      expect(deleted.response.status, deleted.text).toBe(200);
      await expect(identity.grant(secondAccess, "canvas")).rejects.toMatchObject({ status: 401 });
      const afterRevoke = await frame("POST", "/api/auth/oauth2/token", {
        grant_type: "refresh_token",
        refresh_token: secondRefresh,
        client_id: CANVAS_CLIENT_ID,
        resource: CANVAS,
      });
      expect(afterRevoke.response.status).toBe(400);

      // Re-pairing works, and deleting membership refuses the active canvas token.
      const repaired = await pair(setup);
      const liveAccess = String(repaired.token.json!.access_token);
      expect((await identity.grant(liveAccess, "canvas")).organizationId).toBe("team");
      await pool.query('delete from "member" where "userId" = $1', [member.actorId]);
      await expect(identity.grant(liveAccess, "canvas")).rejects.toMatchObject({ status: 403 });
    });

    test("a grant revoked between Approve and poll never mints", async () => {
      const { r, pool, frame, member } = await createCanvasHarness();
      const startedRes = await startDevice(frame);
      const userCode = String(startedRes.json!.user_code);
      const deviceCode = String(startedRes.json!.device_code);

      await call(r, "POST", "/api/auth/canvas-grant/organization", {
        cookie: member.cookie,
        body: { user_code: userCode, organizationId: "team" },
      });
      const approved = await call(r, "POST", "/api/auth/device/approve", {
        cookie: member.cookie,
        body: { userCode },
      });
      expect(approved.response.status, approved.text).toBe(200);

      // Delete only the consent row while leaving the approved deviceCode row
      // intact so polling exercises the token endpoint's live-consent check.
      const consents = await pool.query('select "id" from "oauthConsent"');
      expect(consents.rows.length).toBe(1);
      await pool.query('delete from "oauthConsent" where "id" = $1', [consents.rows[0]!.id]);
      const remainingCodes = await pool.query(
        'select "status" from "deviceCode" where "deviceCode" = $1',
        [deviceCode],
      );
      expect(remainingCodes.rows).toEqual([{ status: "approved" }]);

      await allowPoll(pool);
      const polled = await frame("POST", "/api/auth/oauth2/token", {
        grant_type: DEVICE_GRANT,
        device_code: deviceCode,
        client_id: CANVAS_CLIENT_ID,
      });
      expect(polled.response.status).toBe(403);
      expect(polled.json?.access_token).toBeUndefined();
    });

    test("context leaves device codes unclaimed until an eligible choice and protects the owner", async () => {
      const { r, pool, frame, member, signUp } = await createCanvasHarness();
      const other = await signUp("other@example.test");
      const startedRes = await startDevice(frame);
      const userCode = String(startedRes.json!.user_code);

      const preview = await call(r, "POST", "/api/auth/canvas-grant/context", {
        cookie: other.cookie,
        body: { user_code: userCode, claim: false },
      });
      expect(preview.response.status, preview.text).toBe(200);

      // Approving without picking an organization first is refused.
      const withoutPick = await call(r, "POST", "/api/auth/device/approve", {
        cookie: member.cookie,
        body: { userCode },
      });
      expect(withoutPick.response.status).toBeGreaterThanOrEqual(400);

      // Picking an invalid organization is refused.
      const badOrg = await call(r, "POST", "/api/auth/canvas-grant/organization", {
        cookie: member.cookie,
        body: { user_code: userCode, organizationId: "wrong-org" },
      });
      expect(badOrg.response.status).toBeGreaterThanOrEqual(400);
      expect((await pool.query('select "userId" from "deviceCode"')).rows).toEqual([
        { userId: null },
      ]);

      // Member claims the code; another user cannot hijack context or approve it.
      const claimed = await call(r, "POST", "/api/auth/canvas-grant/organization", {
        cookie: member.cookie,
        body: { user_code: userCode, organizationId: "team" },
      });
      expect(claimed.response.status, claimed.text).toBe(200);

      const hijackContext = await call(r, "POST", "/api/auth/canvas-grant/context", {
        cookie: other.cookie,
        body: { user_code: userCode },
      });
      expect(hijackContext.response.status).toBe(403);

      const hijackApprove = await call(r, "POST", "/api/auth/device/approve", {
        cookie: other.cookie,
        body: { userCode },
      });
      expect(hijackApprove.response.status).toBe(403);
    });

    test("an explicit claim allows the person to decline before picking an organization", async () => {
      const { r, pool, frame, member } = await createCanvasHarness();
      const started = await startDevice(frame);
      const userCode = String(started.json!.user_code);
      const claimed = await call(r, "POST", "/api/auth/canvas-grant/context", {
        cookie: member.cookie,
        body: { user_code: userCode, claim: true },
      });
      expect(claimed.response.status, claimed.text).toBe(200);
      const denied = await call(r, "POST", "/api/auth/device/deny", {
        cookie: member.cookie,
        body: { userCode },
      });
      expect(denied.response.status, denied.text).toBe(200);
      expect((await pool.query('select "status" from "deviceCode"')).rows).toEqual([
        { status: "denied" },
      ]);
    });

    test("each client gets only its own scope and resources", async () => {
      const { r, frame, member } = await createCanvasHarness();
      // Canvas client cannot ask for work_session scope or MCP resource.
      const badScope = await startDevice(frame, { scope: "work_session offline_access" });
      expect(badScope.response.status).toBe(400);
      const badResource = await startDevice(frame, { resource: RESOURCE });
      expect(badResource.response.status).toBe(400);

      // Dynamic MCP client cannot ask for canvas scope or canvas resource.
      const reg = await register(r);
      const clientId = String(reg.json!.client_id);
      const mcpForCanvas = await authorize(r, {
        clientId,
        cookie: member.cookie,
        organizationId: "team",
        redirectUri: "http://localhost:33418/callback",
        resource: CANVAS,
      });
      expect(mcpForCanvas.code).toBeNull();
    });
  },
);
