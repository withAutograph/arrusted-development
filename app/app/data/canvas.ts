import "server-only";
import { cache } from "react";
import { readPostgresAppActorBinding } from "arrusted/actor-binding";
import type { DataDefinition, DataModel } from "arrusted/data";
import path from "node:path";
import { ResilientPool } from "./pool";
import { headers } from "next/headers";
import { readCanvasMcpAppHtml } from "arrusted/canvas/mcp-app";
import {
  createCanvasAgentSession,
  createCanvasHost,
  createCanvasPerson,
  runtimeFromDatabaseUrl,
  type CanvasDataOptions,
} from "arrusted/canvas/server";
import {
  createPostgresDataContext,
  verifyCheckedRelease,
  type PostgresDataContext,
} from "arrusted/server";
import {
  agentBearerChallenge,
  agentResourceIdentifier,
  claudeFrameDomain,
} from "arrusted/auth/agent";
import { definition } from "../../.generated/release/data-operations";
import { appId, getIdentity, requiredEnv } from "./auth";

export { definition };

export function tableLabel(model: DataModel) {
  return typeof model.label === "string" ? model.label : model.name;
}

let pool: ResilientPool | undefined;
function dataPool() {
  return (pool ??= new ResilientPool({
    connectionString: requiredEnv("APP_DATABASE_URL"),
    max: 10,
  }));
}
function verifyRelease() {
  verifyCheckedRelease(
    path.resolve(process.cwd(), ".generated/release"),
    path.resolve(process.cwd(), "schema/app.cue"),
  );
}
async function readScope() {
  const requestHeaders = await headers();
  return getIdentity().session(requestHeaders);
}
// Share reads during a single server render. Mutation checks below always read fresh.
export const currentScope = cache(readScope);
const currentRoles = cache(canvasRoles);

// Map your schema role IDs to Canvas access here. The kernel still checks each write.
const canvasAccessByRole = {
  viewer: "viewer",
  member: "member",
  approver: "approver",
};
// Rechecks can run inside transactions that already hold a data connection.
let rolePool: ResilientPool | undefined;
async function canvasRoles(actorId: string, organizationId: string) {
  const schema: DataDefinition = definition;
  if (!schema.capabilities?.authorization) return ["approver"];
  const pool = (rolePool ??= new ResilientPool({
    connectionString: requiredEnv("APP_DATABASE_URL"),
    max: 2,
  }));
  const assigned = await Promise.all(
    Object.entries(canvasAccessByRole).map(async ([role, access]) => {
      const binding = await readPostgresAppActorBinding({
        pool,
        appId,
        actorId,
        organizationId,
        role,
      });
      return binding?.active ? [access] : [];
    }),
  );
  return assigned.flat();
}
export async function starterAccess() {
  const { roles } = await viewer();
  const canApprove = roles.includes("approver");
  return { canApprove, canDraft: canApprove || roles.includes("member") };
}
async function viewer(options?: CanvasDataOptions) {
  const scope = await (options?.requiredRole ? readScope() : currentScope());
  const roles = await (options?.requiredRole ? canvasRoles : currentRoles)(
    scope.actorId,
    scope.customerId,
  );
  if (options?.requiredRole && !roles.includes(options.requiredRole))
    throw new Error("authorization_denied: role changed");
  return { scope, roles };
}
export function publishedContext() {
  return context(true);
}
async function context(readOnly: boolean, options?: CanvasDataOptions) {
  const initial = await (readOnly ? currentScope() : readScope());
  return createPostgresDataContext({
    pool: dataPool(),
    appId,
    ...initial,
    readOnly,
    sourceKind: "human",
    verifyRelease,
    authorize: async () => {
      const scope = options?.requiredRole ? (await viewer(options)).scope : await readScope();
      if (scope.actorId !== initial.actorId || scope.customerId !== initial.customerId)
        throw new Error("authorization_denied: session changed");
    },
  });
}
export async function withActionData<T>(
  run: (context: PostgresDataContext) => Promise<T>,
): Promise<T> {
  const data = await context(false);
  return data.requestTransaction(() => run(data));
}
async function tokenGrant(request: Request, kind: "work_session" | "canvas") {
  const token = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/iu)?.[1];
  if (!token) return denied(401);
  try {
    return { token, grant: await getIdentity().grant(token, kind) };
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "status" in error &&
      (error.status === 401 || error.status === 403)
    )
      return denied(error.status);
    throw error;
  }
}
function denied(status: number) {
  return Response.json(
    { error: status === 401 ? "auth_required" : "app_access_required" },
    {
      status,
      headers: {
        "cache-control": "no-store",
        ...(status === 401
          ? {
              "www-authenticate": agentBearerChallenge({
                publicOrigin: requiredEnv("BETTER_AUTH_URL"),
                appId,
              }),
            }
          : {}),
      },
    },
  );
}
export const canvas = createCanvasHost({
  appId,
  definition,
  roles: { viewer: "viewer", member: "member", approver: "approver" },
  data: {
    session: viewer,
    actorNames: () => getIdentity().actorNames,
    read: async (options, run) => run({ context: await context(true, options) }),
    action: async (_payload, options, run) => {
      const data = await context(false, options);
      return data.requestTransaction(() => run({ context: data }));
    },
    events: () => ({ runtime: runtimeFromDatabaseUrl(requiredEnv("APP_DATABASE_URL")) }),
    agent: () => ({
      open: async (request) => {
        const result = await tokenGrant(request, "work_session");
        if (result instanceof Response) return result;
        return createCanvasAgentSession({
          pool: dataPool(),
          appId,
          definition,
          verifyRelease,
          grant: {
            grantId: result.grant.grantId,
            canInspectDraft: true,
            canSubmitDraft: result.grant.canSubmitDraft === true,
            canSubmitWholeSession: result.grant.canSubmitWholeSession === true,
            canReviseDraft: result.grant.canReviseDraft === true,
            canApproveDraft: result.grant.canApproveDraft === true,
            canPublishStaged: result.grant.canPublishStaged === true,
            actorId: result.grant.actor.actorId,
            organizationId: result.grant.organizationId,
          },
          recheck: async (capability) => {
            const grant = await getIdentity().grant(result.token, "work_session");
            if (capability === "drafts.revise" && !grant.canReviseDraft)
              throw new Error("authorization_denied: draft revision permission was removed");
            if (capability === "drafts.approve" && !grant.canApproveDraft)
              throw new Error("authorization_denied: draft approval permission was removed");
            if (capability === "work_session.publish_staged" && !grant.canPublishStaged)
              throw new Error("authorization_denied: staged publication permission was removed");
            if (capability === "work_session.submit_all" && !grant.canSubmitWholeSession)
              throw new Error(
                "authorization_denied: whole-session submission permission was removed",
              );
            if (
              (capability === "work_session.submit_draft" ||
                capability === "work_session.submission_outcome") &&
              !grant.canSubmitDraft
            )
              throw new Error("authorization_denied: draft submission permission was removed");
            return canvasRoles(grant.actor.actorId, grant.organizationId);
          },
        });
      },
    }),
    person: async (request) => {
      const result = await tokenGrant(request, "canvas");
      if (result instanceof Response) return result;
      return createCanvasPerson({
        pool: dataPool(),
        appId,
        verifyRelease,
        grant: { actorId: result.grant.actor.actorId, organizationId: result.grant.organizationId },
        recheck: async () => {
          const grant = await getIdentity().grant(result.token, "canvas");
          return canvasRoles(grant.actor.actorId, grant.organizationId);
        },
      });
    },
    chat: async () => ({
      publicOrigin: requiredEnv("BETTER_AUTH_URL"),
      title: "Starter canvas",
      reviewLink: (id) => new URL(`/review/${id}`, requiredEnv("BETTER_AUTH_URL")).href,
      claudeDomain: claudeFrameDomain(
        agentResourceIdentifier(requiredEnv("BETTER_AUTH_URL"), appId),
      ),
      html: readCanvasMcpAppHtml,
      agGridLicenseKey: null,
      agChartsLicenseKey: process.env.NEXT_PUBLIC_AG_CHARTS_LICENSE_KEY?.trim() || null,
    }),
  },
});
