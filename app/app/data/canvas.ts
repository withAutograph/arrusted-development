import "server-only";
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
async function currentScope() {
  const requestHeaders = await headers();
  return getIdentity().session(requestHeaders);
}
// These role IDs correspond to the generated Note policy. The kernel checks each write.
// A role check can run inside a data transaction that already holds a connection.
let rolePool: ResilientPool | undefined;
async function activeRole(actorId: string, organizationId: string, role: string) {
  const schema: DataDefinition = definition;
  if (!schema.capabilities?.authorization) return true;
  const pool = (rolePool ??= new ResilientPool({
    connectionString: requiredEnv("APP_DATABASE_URL"),
    max: 2,
  }));
  return (
    (await readPostgresAppActorBinding({ pool, appId, actorId, organizationId, role }))?.active ===
    true
  );
}
async function canvasRoles(actorId: string, organizationId: string) {
  const has = (role: string) => activeRole(actorId, organizationId, role);
  if (await has("approver")) return ["viewer", "member", "approver"];
  if (await has("member")) return ["viewer", "member"];
  // A custom default role can work in Canvas without acquiring approval rights.
  const configured = process.env.APP_KERNEL_ROLE?.trim();
  if (
    configured &&
    !["viewer", "member", "approver"].includes(configured) &&
    (await has(configured))
  )
    return ["viewer", "member"];
  return (await has("viewer")) ? ["viewer"] : [];
}
export async function starterAccess() {
  const scope = await currentScope();
  const roles = await canvasRoles(scope.actorId, scope.customerId);
  return { canApprove: roles.includes("approver"), canDraft: roles.includes("member") };
}
async function viewer(options?: CanvasDataOptions) {
  const scope = await currentScope();
  const roles = await canvasRoles(scope.actorId, scope.customerId);
  if (options?.requiredRole && !roles.includes(options.requiredRole))
    throw new Error("authorization_denied: role changed");
  return { scope, roles };
}
async function context(readOnly: boolean, options?: CanvasDataOptions) {
  const initial = await currentScope();
  return createPostgresDataContext({
    pool: dataPool(),
    appId,
    ...initial,
    readOnly,
    sourceKind: "human",
    verifyRelease,
    authorize: async () => {
      const { scope } = await viewer(options);
      if (scope.actorId !== initial.actorId)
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
            actorId: result.grant.actor.actorId,
            organizationId: result.grant.organizationId,
          },
          recheck: async () => {
            const grant = await getIdentity().grant(result.token, "work_session");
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
      claudeDomain: claudeFrameDomain(
        agentResourceIdentifier(requiredEnv("BETTER_AUTH_URL"), appId),
      ),
      html: readCanvasMcpAppHtml,
      agGridLicenseKey: null,
      agChartsLicenseKey: process.env.NEXT_PUBLIC_AG_CHARTS_LICENSE_KEY?.trim() || null,
    }),
  },
});
