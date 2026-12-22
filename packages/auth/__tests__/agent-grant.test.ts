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
import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createAgentGrantPlugins } from "../agent-grant";
import {
  AGENT_DRAFT_APPROVAL_SCOPE,
  AGENT_DRAFT_REVISION_SCOPE,
  AGENT_DRAFT_SUBMISSION_SCOPE,
  AGENT_PUBLICATION_SCOPE,
  AGENT_WHOLE_SESSION_SUBMISSION_SCOPE,
  agentResourceMetadata,
} from "../agent-grant-policy";
import { emptySetAdapter } from "../empty-set-adapter";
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
      expect.arrayContaining([
        "work_session",
        "offline_access",
        AGENT_DRAFT_SUBMISSION_SCOPE,
        AGENT_WHOLE_SESSION_SUBMISSION_SCOPE,
        AGENT_DRAFT_APPROVAL_SCOPE,
        AGENT_DRAFT_REVISION_SCOPE,
        AGENT_PUBLICATION_SCOPE,
      ]),
    );
    expect(agentResourceMetadata(ORIGIN, APP).scopes_supported).toEqual([
      "work_session",
      AGENT_DRAFT_SUBMISSION_SCOPE,
      AGENT_WHOLE_SESSION_SUBMISSION_SCOPE,
      AGENT_DRAFT_APPROVAL_SCOPE,
      AGENT_DRAFT_REVISION_SCOPE,
      AGENT_PUBLICATION_SCOPE,
    ]);
  });

  test("draft submission requires explicit consent and a live scope on the verified token", async () => {
    const { r, cookie, identity, pool } = await createHarness();
    const baseScope = "work_session offline_access";
    const submissionScope = `${baseScope} ${AGENT_DRAFT_SUBMISSION_SCOPE}`;
    const request = {
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    };

    const legacy = await register(r);
    expect(legacy.response.status, legacy.text).toBe(201);
    const legacyRequest = { ...request, clientId: String(legacy.json?.client_id) };
    // Registration before submission was introduced persisted only the base capabilities.
    await pool.query('update "oauthClient" set "scopes" = $1::jsonb where "clientId" = $2', [
      JSON.stringify(baseScope.split(" ")),
      legacyRequest.clientId,
    ]);
    const legacyGrant = await authorize(r, legacyRequest);
    expect(legacyGrant.token?.response.status, legacyGrant.token?.text).toBe(200);
    const legacyAccess = String(legacyGrant.token?.json?.access_token);
    expect((await identity.grant(legacyAccess, "work_session")).canSubmitDraft).toBeUndefined();
    const legacyUpgrade = await authorize(r, { ...legacyRequest, scope: submissionScope });
    expect(new URL(legacyUpgrade.organizationPage).searchParams.get("error")).toBe("invalid_scope");
    expect((await identity.grant(legacyAccess, "work_session")).canSubmitDraft).toBeUndefined();

    const registered = await register(r);
    expect(registered.response.status, registered.text).toBe(201);
    const clientId = String(registered.json?.client_id);
    const base = await authorize(r, { ...request, clientId, scope: null });
    expect(base.context.json?.requestsDraftSubmission).toBe(false);
    expect(base.token?.response.status, base.token?.text).toBe(200);
    expect(String(base.token?.json?.scope).split(" ")).not.toContain(AGENT_DRAFT_SUBMISSION_SCOPE);
    const baseAccess = String(base.token?.json?.access_token);
    const baseGrant = await identity.grant(baseAccess, "work_session");
    expect(baseGrant.canSubmitDraft).toBeUndefined();

    const supplementalOnly = await authorize(r, {
      ...request,
      clientId,
      scope: AGENT_DRAFT_SUBMISSION_SCOPE,
    });
    expect(supplementalOnly.context.json?.error).toBe("invalid_scope");
    expect(supplementalOnly.token).toBeNull();

    const optedIn = await authorize(r, { ...request, clientId, scope: submissionScope });
    expect(optedIn.next).toContain("/auth/oauth/consent");
    expect(optedIn.context.json?.requestsDraftSubmission).toBe(true);
    expect(optedIn.token?.response.status, optedIn.token?.text).toBe(200);
    expect(String(optedIn.token?.json?.scope).split(" ")).toContain(AGENT_DRAFT_SUBMISSION_SCOPE);
    const submissionAccess = String(optedIn.token?.json?.access_token);
    expect(await identity.grant(submissionAccess, "work_session")).toMatchObject({
      grantId: baseGrant.grantId,
      canSubmitDraft: true,
    });
    expect((await identity.grant(baseAccess, "work_session")).canSubmitDraft).toBeUndefined();
    const oldRefresh = await call(r, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "refresh_token",
        refresh_token: String(base.token?.json?.refresh_token),
        client_id: clientId,
        resource: RESOURCE,
        scope: submissionScope,
      },
    });
    expect(oldRefresh.json?.error).toBe("invalid_scope");

    const narrowed = await authorize(r, { ...request, clientId, promptConsent: true });
    expect(narrowed.next).toContain("/auth/oauth/consent");
    expect(narrowed.context.json?.requestsDraftSubmission).toBe(false);
    expect(narrowed.token?.response.status, narrowed.token?.text).toBe(200);
    const previousGrant = await identity.grant(submissionAccess, "work_session");
    expect(previousGrant.grantId).toBe(baseGrant.grantId);
    expect(previousGrant.canSubmitDraft).toBeUndefined();

    const form = await authorize(r, {
      ...request,
      clientId,
      scope: null,
      authorizationMethod: "POST",
    });
    expect(form.context.json?.requestsDraftSubmission).toBe(false);
    expect(form.token?.response.status, form.token?.text).toBe(200);
    const formAccess = String(form.token?.json?.access_token);
    expect((await identity.grant(formAccess, "work_session")).canSubmitDraft).toBeUndefined();
  });

  test("whole-session submission and draft approval narrow independently in the live grant", async () => {
    const { r, cookie, identity, pool } = await createHarness();
    const registration = await register(r);
    expect(registration.response.status, registration.text).toBe(201);
    const request = {
      cookie,
      clientId: String(registration.json?.client_id),
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    };
    const baseScope = "work_session offline_access";
    const submissionScope = `${baseScope} ${AGENT_DRAFT_SUBMISSION_SCOPE} ${AGENT_WHOLE_SESSION_SUBMISSION_SCOPE}`;
    const approvalScope = `${baseScope} ${AGENT_DRAFT_APPROVAL_SCOPE}`;

    const base = await authorize(r, { ...request, scope: null });
    expect(base.token?.response.status, base.token?.text).toBe(200);
    expect(base.token?.json?.scope).toBe(baseScope);
    expect(base.context.json).toMatchObject({
      requestsWholeSessionSubmission: false,
      requestsDraftApproval: false,
    });

    const both = await authorize(r, {
      ...request,
      scope: `${submissionScope} ${AGENT_DRAFT_APPROVAL_SCOPE}`,
    });
    expect(both.next).toContain("/auth/oauth/consent");
    expect(both.context.json).toMatchObject({
      requestsWholeSessionSubmission: true,
      requestsDraftApproval: true,
    });
    expect(both.token?.response.status, both.token?.text).toBe(200);
    const bothAccess = String(both.token?.json?.access_token);
    const fullGrant = await identity.grant(bothAccess, "work_session");
    expect(fullGrant).toMatchObject({
      canSubmitDraft: true,
      canSubmitWholeSession: true,
      canApproveDraft: true,
    });
    const baseGrant = await identity.grant(String(base.token?.json?.access_token), "work_session");
    expect(baseGrant.canSubmitWholeSession).toBeUndefined();
    expect(baseGrant.canApproveDraft).toBeUndefined();

    // Even a token carrying both new permissions cannot use an older consent.
    const priorScopes = [
      "work_session",
      "offline_access",
      AGENT_DRAFT_SUBMISSION_SCOPE,
      "work_session_submit_all",
      "work_session_approve",
    ];
    await pool.query('update "oauthConsent" set "scopes" = $1::jsonb where "id" = $2', [
      JSON.stringify(priorScopes),
      fullGrant.grantId,
    ]);
    const prior = await identity.grant(bothAccess, "work_session");
    expect(prior.canSubmitDraft).toBe(true);
    expect(prior.canSubmitWholeSession).toBeUndefined();
    expect(prior.canApproveDraft).toBeUndefined();
    const renewed = await authorize(r, {
      ...request,
      scope: `${submissionScope} ${AGENT_DRAFT_APPROVAL_SCOPE}`,
    });
    expect(renewed.next).toContain("/auth/oauth/consent");
    expect(renewed.token?.response.status, renewed.token?.text).toBe(200);

    const submission = await authorize(r, {
      ...request,
      scope: submissionScope,
      promptConsent: true,
    });
    expect(submission.token?.response.status, submission.token?.text).toBe(200);
    const submissionAccess = String(submission.token?.json?.access_token);
    const narrowSubmission = await identity.grant(bothAccess, "work_session");
    expect(narrowSubmission).toMatchObject({
      grantId: fullGrant.grantId,
      grants: fullGrant.grants,
      canSubmitDraft: true,
      canSubmitWholeSession: true,
    });
    expect(narrowSubmission.canApproveDraft).toBeUndefined();

    const approval = await authorize(r, { ...request, scope: approvalScope });
    expect(approval.next).toContain("/auth/oauth/consent");
    expect(approval.context.json).toMatchObject({
      requestsDraftSubmission: false,
      requestsWholeSessionSubmission: false,
      requestsDraftApproval: true,
    });
    expect(approval.token?.response.status, approval.token?.text).toBe(200);
    for (const token of [bothAccess, String(approval.token?.json?.access_token)]) {
      const narrowApproval = await identity.grant(token, "work_session");
      expect(narrowApproval).toMatchObject({
        grantId: fullGrant.grantId,
        grants: fullGrant.grants,
        canApproveDraft: true,
      });
      expect(narrowApproval.canSubmitDraft).toBeUndefined();
      expect(narrowApproval.canSubmitWholeSession).toBeUndefined();
    }
    expect(
      (await identity.grant(submissionAccess, "work_session")).canApproveDraft,
    ).toBeUndefined();
  });

  test("draft revision requires both the explicit token scope and the current consent", async () => {
    const { r, cookie, identity } = await createHarness();
    const registration = await register(r);
    expect(registration.response.status, registration.text).toBe(201);
    const request = {
      cookie,
      clientId: String(registration.json?.client_id),
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    };
    const baseScope = "work_session offline_access";

    const base = await authorize(r, { ...request, scope: null });
    expect(base.context.json?.requestsDraftRevision).toBe(false);
    expect(base.token?.response.status, base.token?.text).toBe(200);
    expect(base.token?.json?.scope).toBe(baseScope);
    const baseAccess = String(base.token?.json?.access_token);

    const revision = await authorize(r, {
      ...request,
      scope: `${baseScope} ${AGENT_DRAFT_REVISION_SCOPE}`,
    });
    expect(revision.next).toContain("/auth/oauth/consent");
    expect(revision.context.json).toMatchObject({
      requestsDraftApproval: false,
      requestsDraftRevision: true,
      requestsDraftSubmission: false,
    });
    expect(revision.token?.response.status, revision.token?.text).toBe(200);
    const revisionAccess = String(revision.token?.json?.access_token);
    const revisionGrant = await identity.grant(revisionAccess, "work_session");
    expect(revisionGrant.canReviseDraft).toBe(true);
    expect(revisionGrant.canApproveDraft).toBeUndefined();
    expect(revisionGrant.canSubmitDraft).toBeUndefined();
    expect((await identity.grant(baseAccess, "work_session")).canReviseDraft).toBeUndefined();

    const approval = await authorize(r, {
      ...request,
      scope: `${baseScope} ${AGENT_DRAFT_APPROVAL_SCOPE}`,
    });
    expect(approval.token?.response.status, approval.token?.text).toBe(200);
    const approvalGrant = await identity.grant(
      String(approval.token?.json?.access_token),
      "work_session",
    );
    expect(approvalGrant.canApproveDraft).toBe(true);
    expect(approvalGrant.canReviseDraft).toBeUndefined();
    expect((await identity.grant(revisionAccess, "work_session")).canReviseDraft).toBeUndefined();
  });

  test("publication requires an explicit token scope and remains separate from draft permissions", async () => {
    const { r, cookie, identity } = await createHarness();
    const registration = await register(r);
    expect(registration.response.status, registration.text).toBe(201);
    const request = {
      cookie,
      clientId: String(registration.json?.client_id),
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    };
    const baseScope = "work_session offline_access";

    const base = await authorize(r, { ...request, scope: null });
    expect(base.context.json?.requestsStagedPublication).toBe(false);
    expect(base.token?.response.status, base.token?.text).toBe(200);
    expect(base.token?.json?.scope).toBe(baseScope);
    const baseAccess = String(base.token?.json?.access_token);

    const publication = await authorize(r, {
      ...request,
      scope: `${baseScope} ${AGENT_PUBLICATION_SCOPE}`,
    });
    expect(publication.next).toContain("/auth/oauth/consent");
    expect(publication.context.json).toMatchObject({
      requestsStagedPublication: true,
      requestsDraftSubmission: false,
      requestsWholeSessionSubmission: false,
      requestsDraftApproval: false,
      requestsDraftRevision: false,
    });
    expect(publication.token?.response.status, publication.token?.text).toBe(200);
    const publicationAccess = String(publication.token?.json?.access_token);
    const publicationGrant = await identity.grant(publicationAccess, "work_session");
    expect(publicationGrant.canPublishStaged).toBe(true);
    expect(publicationGrant.canSubmitDraft).toBeUndefined();
    expect(publicationGrant.canSubmitWholeSession).toBeUndefined();
    expect(publicationGrant.canApproveDraft).toBeUndefined();
    expect(publicationGrant.canReviseDraft).toBeUndefined();
    expect((await identity.grant(baseAccess, "work_session")).canPublishStaged).toBeUndefined();

    const draftActions = await authorize(r, {
      ...request,
      scope: [
        baseScope,
        AGENT_DRAFT_SUBMISSION_SCOPE,
        AGENT_WHOLE_SESSION_SUBMISSION_SCOPE,
        AGENT_DRAFT_APPROVAL_SCOPE,
        AGENT_DRAFT_REVISION_SCOPE,
      ].join(" "),
    });
    expect(draftActions.token?.response.status, draftActions.token?.text).toBe(200);
    const draftGrant = await identity.grant(
      String(draftActions.token?.json?.access_token),
      "work_session",
    );
    expect(draftGrant).toMatchObject({
      grantId: publicationGrant.grantId,
      canSubmitDraft: true,
      canSubmitWholeSession: true,
      canApproveDraft: true,
      canReviseDraft: true,
    });
    expect(draftGrant.canPublishStaged).toBeUndefined();
    expect(
      (await identity.grant(publicationAccess, "work_session")).canPublishStaged,
    ).toBeUndefined();
  });

  test("new actions require their base scopes and registrations that support them", async () => {
    const { r, cookie, identity, pool } = await createHarness();
    const legacyScopes = ["work_session", "offline_access", AGENT_DRAFT_SUBMISSION_SCOPE];
    const legacy = await register(r);
    const legacyRequest = {
      cookie,
      clientId: String(legacy.json?.client_id),
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    };
    expect(legacy.response.status, legacy.text).toBe(201);
    await pool.query('update "oauthClient" set "scopes" = $1::jsonb where "clientId" = $2', [
      JSON.stringify(legacyScopes),
      legacyRequest.clientId,
    ]);
    const existing = await authorize(r, { ...legacyRequest, scope: legacyScopes.join(" ") });
    expect(existing.token?.response.status, existing.token?.text).toBe(200);
    const existingAccess = String(existing.token?.json?.access_token);
    for (const scope of [
      AGENT_WHOLE_SESSION_SUBMISSION_SCOPE,
      AGENT_DRAFT_APPROVAL_SCOPE,
      AGENT_DRAFT_REVISION_SCOPE,
      AGENT_PUBLICATION_SCOPE,
    ]) {
      const upgrade = await authorize(r, {
        ...legacyRequest,
        scope: [...legacyScopes, scope].join(" "),
      });
      expect(new URL(upgrade.organizationPage).searchParams.get("error")).toBe("invalid_scope");
      expect(upgrade.token).toBeNull();
    }
    const existingGrant = await identity.grant(existingAccess, "work_session");
    expect(existingGrant.canSubmitDraft).toBe(true);
    expect(existingGrant.canSubmitWholeSession).toBeUndefined();
    expect(existingGrant.canApproveDraft).toBeUndefined();
    expect(existingGrant.canReviseDraft).toBeUndefined();
    expect(existingGrant.canPublishStaged).toBeUndefined();

    const registration = await register(r);
    expect(registration.response.status, registration.text).toBe(201);
    const request = { ...legacyRequest, clientId: String(registration.json?.client_id) };
    for (const scope of [
      `work_session ${AGENT_WHOLE_SESSION_SUBMISSION_SCOPE}`,
      `${AGENT_DRAFT_SUBMISSION_SCOPE} ${AGENT_WHOLE_SESSION_SUBMISSION_SCOPE}`,
      AGENT_DRAFT_APPROVAL_SCOPE,
      AGENT_DRAFT_REVISION_SCOPE,
      AGENT_PUBLICATION_SCOPE,
    ]) {
      const invalid = await authorize(r, { ...request, scope });
      expect(invalid.context.json?.error).toBe("invalid_scope");
      expect(invalid.token).toBeNull();
    }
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

    // Reusing the rotated-away refresh token must fail and revoke the family.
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

    const familyRevoked = await call(r, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "refresh_token",
        refresh_token: secondRefresh,
        client_id: clientId,
        resource: RESOURCE,
      },
    });
    expect(familyRevoked.response.status).toBe(400);

    // Mint a fresh live grant, then remove membership so we test membership loss
    // against both a live access token and a live refresh token.
    const fresh = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    });
    expect(fresh.token?.response.status, fresh.token?.text).toBe(200);
    const liveAccess = String(fresh.token!.json!.access_token);
    const liveRefresh = String(fresh.token!.json!.refresh_token);
    expect((await identity.grant(liveAccess, "work_session")).actor.actorId).toBe(actorId);

    await pool.query('delete from "member" where "userId" = $1', [actorId]);
    await expect(identity.grant(liveAccess, "work_session")).rejects.toMatchObject({ status: 403 });
    const afterLoss = await call(r, "POST", "/api/auth/oauth2/token", {
      origin: false,
      form: {
        grant_type: "refresh_token",
        refresh_token: liveRefresh,
        client_id: clientId,
        resource: RESOURCE,
      },
    });
    expect(afterLoss.response.status).toBeGreaterThanOrEqual(400);
  }, 60_000);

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
    await pool.query(
      `insert into "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
        values ('unparseable-code', 'unparseable-code', $1, now() + interval '1 hour', now(), now())`,
      ['{"type":"authorization_code"'],
    );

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

  test("verifier refuses wrong audience, issuer, signature, scope, expiry, org and grant", async () => {
    const { r, cookie, pool, identity } = await createHarness();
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

    // Wrong scope on real token
    await expect(identity.grant(validToken, "canvas")).rejects.toMatchObject({ status: 401 });

    // Tampered signature on real token
    const parts = validToken.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, -4)}AAAA`;
    await expect(identity.grant(tampered, "work_session")).rejects.toMatchObject({ status: 401 });

    // Publish a real signing key in jwks so every mutated-claim token passes JWKS lookup
    // and exercises the exact claim/expiry/org/grant verification branches independently.
    const signPublished = await publishKey(pool);
    const base = claims(validToken);
    expect((await identity.grant(signPublished(base), "work_session")).organizationId).toBe("team");

    const now = Math.floor(Date.now() / 1000);
    for (const mutated of [
      { ...base, iss: "https://evil.example/api/auth" },
      { ...base, aud: `${ORIGIN}/other/api/mcp` },
      { ...base, scope: "canvas" },
      { ...base, exp: now - 60, iat: now - 120 },
      { ...base, org: "other-org" },
      { ...base, grant: "nonexistent-grant-id" },
    ]) {
      await expect(identity.grant(signPublished(mutated), "work_session")).rejects.toMatchObject({
        status: 401,
      });
    }

    // Untrusted key (kid not in jwks) is also refused.
    const { privateKey } = generateKeyPairSync("ed25519");
    const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
    const body = `${encode({ alg: "EdDSA", kid: "unknown-key", typ: "at+jwt" })}.${encode(base)}`;
    const unknownKeyToken = `${body}.${sign(null, Buffer.from(body), privateKey).toString("base64url")}`;
    await expect(identity.grant(unknownKeyToken, "work_session")).rejects.toMatchObject({
      status: 401,
    });
  });

  const claims = (token: string) =>
    JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as Record<
      string,
      unknown
    >;

  async function publishKey(pool: Pool) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const kid = `test-${Math.random().toString(36).slice(2)}`;
    await pool.query(
      `insert into "jwks" ("id","publicKey","privateKey","createdAt","alg","crv") values ($1,$2,'unused',now(),'EdDSA','Ed25519')`,
      [kid, JSON.stringify(publicKey.export({ format: "jwk" }))],
    );
    return (payload: Record<string, unknown>) => {
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const input = `${encode({ alg: "EdDSA", kid, typ: "at+jwt" })}.${encode(payload)}`;
      return `${input}.${sign(null, Buffer.from(input), privateKey).toString("base64url")}`;
    };
  }

  test("a rotated key verifies at once and an expired key stops verifying", async () => {
    const { r, cookie, pool, identity } = await createHarness();
    const reg = await register(r);
    const clientId = String(reg.json!.client_id);
    const flow = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    });
    const access = String(flow.token!.json!.access_token);
    await identity.grant(access, "work_session");

    const signWithNewKey = await publishKey(pool);
    await pool.query(
      `update "jwks" set "expiresAt" = now() + interval '1500 milliseconds' where "privateKey" = 'unused'`,
    );
    const rotated = signWithNewKey(claims(access));
    expect((await identity.grant(rotated, "work_session")).grantId).toBe(claims(access).grant);

    await new Promise((resolve) => setTimeout(resolve, 1700));
    await expect(identity.grant(rotated, "work_session")).rejects.toMatchObject({ status: 401 });
    expect((await identity.grant(access, "work_session")).grantId).toBe(claims(access).grant);
  }, 60_000);

  test("concurrent Allows for one request leave one grant", async () => {
    const { r, cookie, pool } = await createHarness();
    const reg = await register(r);
    const clientId = String(reg.json!.client_id);
    const flow = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
      stopAtConsent: true,
    });
    expect(flow.next.startsWith("/auth/oauth/consent?")).toBe(true);
    const oauthQuery = new URL(flow.next, ORIGIN).search.slice(1);
    const accept = () =>
      call(r, "POST", "/api/auth/oauth2/consent", {
        cookie,
        body: { accept: true, oauth_query: oauthQuery },
      });
    const answers = await Promise.all([accept(), accept(), accept()]);
    expect(answers.some((answer) => String(answer.json?.url ?? "").includes("code="))).toBe(true);
    const rows = await pool.query('select "id" from "oauthConsent"');
    expect(rows.rows.length).toBe(1);
  }, 60_000);

  test("a refresh racing revocation never mints for the grant given again", async () => {
    const { r, cookie, pool } = await createHarness();
    const reg = await register(r);
    const clientId = String(reg.json!.client_id);
    const flow = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    });
    const grantId = String(claims(String(flow.token!.json!.access_token)).grant);

    await pool.query(`
      create table test_refresh_gate (armed boolean not null);
      insert into test_refresh_gate values (false);
      create function test_hold_refresh() returns trigger language plpgsql as $$
      begin
        if (select armed from test_refresh_gate) then
          perform pg_advisory_xact_lock_shared(4242);
        end if;
        return new;
      end $$;
      create trigger test_hold_refresh after insert on "oauthRefreshToken"
        for each row execute function test_hold_refresh();`);
    const holder = await pool.connect();
    try {
      await holder.query("select pg_advisory_lock(4242)");
      await pool.query("update test_refresh_gate set armed = true");
      const racing = call(r, "POST", "/api/auth/oauth2/token", {
        origin: false,
        form: {
          grant_type: "refresh_token",
          refresh_token: String(flow.token!.json!.refresh_token),
          client_id: clientId,
          resource: RESOURCE,
        },
      });
      for (let attempt = 0; ; attempt++) {
        const waiting = await pool.query(
          "select 1 from pg_locks where locktype = 'advisory' and not granted",
        );
        if (waiting.rows.length > 0) break;
        expect(attempt).toBeLessThan(200);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await pool.query("update test_refresh_gate set armed = false");

      const deleted = await call(r, "POST", "/api/auth/oauth2/delete-consent", {
        cookie,
        body: { id: grantId },
      });
      expect(deleted.response.status, deleted.text).toBe(200);

      const again = await authorize(r, {
        clientId,
        cookie,
        organizationId: "team",
        redirectUri: "http://localhost:33418/callback",
      });
      expect(again.token?.response.status, again.token?.text).toBe(200);
      const newGrant = String(claims(String(again.token!.json!.access_token)).grant);
      expect(newGrant).not.toBe(grantId);

      await holder.query("select pg_advisory_unlock(4242)");
      const raced = await racing;
      expect(raced.response.status, raced.text).toBe(400);
      expect(raced.json?.error).toBe("invalid_grant");
      expect(raced.json?.access_token).toBeUndefined();
      expect(raced.json?.refresh_token).toBeUndefined();

      const rows = await pool.query('select "token" from "oauthRefreshToken"');
      expect(rows.rows.length).toBe(1);
    } finally {
      holder.release();
    }
  }, 60_000);

  test("a code exchange racing revocation never mints for the grant given again", async () => {
    const { r, cookie, pool } = await createHarness();
    const reg = await register(r);
    const clientId = String(reg.json!.client_id);
    const first = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    });
    const grantId = String(claims(String(first.token!.json!.access_token)).grant);
    const pending = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
      stopBeforeExchange: true,
    });
    expect(pending.code).toBeTruthy();

    const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    let armed = true;
    let reached!: () => void;
    const atCheck = new Promise<void>((resolve) => (reached = resolve));
    let resume!: () => void;
    const resumed = new Promise<void>((resolve) => (resume = resolve));
    (pool as unknown as { query: unknown }).query = async (...args: unknown[]) => {
      if (armed && String(args[0]).includes('"referenceId" = $3 limit 2')) {
        armed = false;
        reached();
        await resumed;
      }
      return await query(...args);
    };
    try {
      const racing = call(r, "POST", "/api/auth/oauth2/token", {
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
      await atCheck;
      const deleted = await call(r, "POST", "/api/auth/oauth2/delete-consent", {
        cookie,
        body: { id: grantId },
      });
      expect(deleted.response.status, deleted.text).toBe(200);
      const again = await authorize(r, {
        clientId,
        cookie,
        organizationId: "team",
        redirectUri: "http://localhost:33418/callback",
      });
      expect(again.token?.response.status, again.token?.text).toBe(200);
      expect(String(claims(String(again.token!.json!.access_token)).grant)).not.toBe(grantId);
      resume();
      const raced = await racing;
      expect(raced.response.status, raced.text).toBe(400);
      expect(raced.json?.error).toBe("invalid_grant");
      expect(raced.json?.access_token).toBeUndefined();
      expect(raced.json?.refresh_token).toBeUndefined();
      const rows = await pool.query('select "token" from "oauthRefreshToken"');
      expect(rows.rows.length).toBe(1);
    } finally {
      resume();
      (pool as unknown as { query: unknown }).query = query;
    }
  }, 60_000);

  test("token release waits for an in-progress consent deletion", async () => {
    const { r, cookie, pool } = await createHarness();
    const registered = await register(r);
    const clientId = String(registered.json!.client_id);
    const flow = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    });
    expect(flow.token?.response.status).toBe(200);
    const grantId = String(claims(String(flow.token!.json!.access_token)).grant);
    const revocation = await pool.connect();
    const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    let reached!: () => void;
    const atRelease = new Promise<void>((resolve) => (reached = resolve));
    let resume!: () => void;
    const afterDelete = new Promise<void>((resolve) => (resume = resolve));
    (pool as unknown as { query: unknown }).query = async (...args: unknown[]) => {
      if (
        typeof args[0] === "string" &&
        args[0].startsWith('select 1 from "oauthConsent" where "id" = $1')
      ) {
        reached();
        await afterDelete;
      }
      return await query(...args);
    };
    try {
      const refreshing = call(r, "POST", "/api/auth/oauth2/token", {
        origin: false,
        form: {
          grant_type: "refresh_token",
          refresh_token: String(flow.token!.json!.refresh_token),
          client_id: clientId,
          resource: RESOURCE,
        },
      });
      await Promise.race([
        atRelease,
        refreshing.then(({ text }) => {
          throw new Error(`Token exchange ended before release: ${text}`);
        }),
      ]);
      await revocation.query("begin");
      await revocation.query('delete from "oauthConsent" where "id" = $1', [grantId]);
      resume();
      await expect
        .poll(async () => {
          const result = await pool.query(
            `select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock' and query like $1`,
            ['select 1 from "oauthConsent" where "id" = $1%'],
          );
          return result.rows.length;
        })
        .toBeGreaterThan(0);
      await revocation.query("commit");
      const refused = await refreshing;
      expect(refused.response.status, refused.text).toBe(400);
      expect(refused.json?.refresh_token).toBeUndefined();
      expect(
        (await pool.query('select 1 from "oauthRefreshToken" where "revoked" is null')).rowCount,
      ).toBe(0);
    } finally {
      resume();
      await revocation.query("rollback").catch(() => {});
      revocation.release();
      (pool as unknown as { query: unknown }).query = query;
    }
  });

  test("a refresh loaded before revocation never mints for the grant given again", async () => {
    const { r, cookie, pool } = await createHarness();
    const reg = await register(r);
    const clientId = String(reg.json!.client_id);
    const first = await authorize(r, {
      clientId,
      cookie,
      organizationId: "team",
      redirectUri: "http://localhost:33418/callback",
    });
    const grantId = String(claims(String(first.token!.json!.access_token)).grant);

    const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    let armed = true;
    let reached!: () => void;
    const atCheck = new Promise<void>((resolve) => (reached = resolve));
    let resume!: () => void;
    const resumed = new Promise<void>((resolve) => (resume = resolve));
    (pool as unknown as { query: unknown }).query = async (...args: unknown[]) => {
      if (armed && String(args[0]).includes('"referenceId" = $3 limit 2')) {
        armed = false;
        reached();
        await resumed;
      }
      return await query(...args);
    };
    try {
      const racing = call(r, "POST", "/api/auth/oauth2/token", {
        origin: false,
        form: {
          grant_type: "refresh_token",
          refresh_token: String(first.token!.json!.refresh_token),
          client_id: clientId,
          resource: RESOURCE,
        },
      });
      await atCheck;
      await pool.query('create table test_loaded_refresh as select * from "oauthRefreshToken"');
      const deleted = await call(r, "POST", "/api/auth/oauth2/delete-consent", {
        cookie,
        body: { id: grantId },
      });
      expect(deleted.response.status, deleted.text).toBe(200);
      const again = await authorize(r, {
        clientId,
        cookie,
        organizationId: "team",
        redirectUri: "http://localhost:33418/callback",
      });
      expect(again.token?.response.status, again.token?.text).toBe(200);
      expect(String(claims(String(again.token!.json!.access_token)).grant)).not.toBe(grantId);
      await pool.query('insert into "oauthRefreshToken" select * from test_loaded_refresh');
      resume();
      const raced = await racing;
      expect(raced.response.status, raced.text).toBe(400);
      expect(raced.json?.error).toBe("invalid_grant");
      expect(raced.json?.access_token).toBeUndefined();
      expect(raced.json?.refresh_token).toBeUndefined();
      const rows = await pool.query('select "id" from "oauthRefreshToken" where "revoked" is null');
      expect(rows.rows.length).toBe(1);
    } finally {
      resume();
      (pool as unknown as { query: unknown }).query = query;
    }
  }, 60_000);

  function createCimdRealm(pool: Pool, fetchClientMetadata: typeof fetch): Realm {
    const auth = betterAuth({
      appName: "Test team",
      baseURL: ORIGIN,
      database: pool,
      secret: "agent-grant-single-org-test-secret-000000",
      trustedOrigins: [ORIGIN],
      emailAndPassword: { enabled: true },
      plugins: [
        emptySetAdapter(),
        organization({
          allowUserToCreateOrganization: false,
          disableOrganizationDeletion: true,
        }),
        ...createAgentGrantPlugins({
          database: pool,
          publicOrigin: ORIGIN,
          appIds: [APP],
          singleOrganizationId: "team",
          fetchClientMetadata,
        }),
      ],
    });
    return { auth };
  }

  test("a Client ID Metadata Document client is identified by its verified domain", async () => {
    const clientId = "https://agent.example.com/oauth/client.json";
    const { pool, cookie } = await createHarness();
    const withCimd = createCimdRealm(pool, async (input) => {
      expect(String(input instanceof Request ? input.url : input)).toBe(clientId);
      return Response.json(
        {
          client_id: clientId,
          client_name: "Metadata agent",
          client_uri: "https://agent.example.com",
          redirect_uris: ["http://localhost:51234/callback"],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        },
        { headers: { "cache-control": "max-age=60" } },
      );
    });
    const flow = await authorize(withCimd, { clientId, cookie, organizationId: "team" });
    expect((flow.context.json?.client as { verifiedDomain: unknown }).verifiedDomain).toBe(
      "agent.example.com",
    );
    expect(flow.token?.response.status, flow.token?.text).toBe(200);
    expect(claims(String(flow.token!.json!.access_token)).azp).toBe(clientId);
  }, 60_000);

  test("a Client ID Metadata Document client with a private key never gets a grant", async () => {
    const clientId = "https://agent.example.com/oauth/confidential.json";
    const { pool, cookie } = await createHarness();
    const { publicKey } = generateKeyPairSync("ed25519");
    const withCimd = createCimdRealm(pool, async () =>
      Response.json(
        {
          client_id: clientId,
          client_name: "Confidential agent",
          redirect_uris: ["http://localhost:51234/callback"],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "private_key_jwt",
          jwks: { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k", alg: "EdDSA" }] },
        },
        { headers: { "cache-control": "max-age=60" } },
      ),
    );
    const flow = await authorize(withCimd, {
      clientId,
      cookie,
      organizationId: "team",
      stopAtConsent: true,
    });
    expect(flow.next.startsWith("/auth/oauth/consent?")).toBe(true);
    const consent = await call(withCimd, "POST", "/api/auth/oauth2/consent", {
      cookie,
      body: { accept: true, oauth_query: new URL(flow.next, ORIGIN).search.slice(1) },
    });
    expect(consent.response.status, consent.text).toBe(400);
    expect(consent.json?.error).toBe("unauthorized_client");
    const rows = await pool.query('select "id" from "oauthConsent"');
    expect(rows.rows.length).toBe(0);
  }, 60_000);
});
