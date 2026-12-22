import { createAgentGrantPlugins, requireGrantContext } from "./agent-grant";
import { agentGrantIssuer, CANVAS_AUTH_ENDPOINTS } from "./agent-grant-policy";
import { canvasFrameOrigins, readCanvasFrameOrigins } from "./canvas-frame";
import {
  createBaseSingleOrgAuth,
  type ResetPasswordEmailPayload,
  type SingleOrganizationAuthConfig,
} from "./single-organization-base";

export type { ResetPasswordEmailPayload, SingleOrganizationAuthConfig };

const CANVAS_TRUSTED_PATHS = new Set<string>(CANVAS_AUTH_ENDPOINTS);

/** One deployment, one organization; OAuth consent remains separate from human sign-in. */
export function createSingleOrganizationAuth(input: SingleOrganizationAuthConfig) {
  const { auth, database, allowSignUp, passwordResetEnabled, requireMember, session } =
    createBaseSingleOrgAuth(input, {
      extraTrustedOrigins: () => {
        const frameOrigins = canvasFrameOrigins({
          publicOrigin: input.origin,
          appIds: [input.appId],
          configured: readCanvasFrameOrigins(),
        });
        return (request) => {
          if (!request) return [];
          let pathname: string;
          try {
            pathname = new URL(request.url).pathname;
          } catch {
            return [];
          }
          // Scope MCP frame origins strictly to device/token endpoints so they
          // can never be used as password-reset redirectTo/callbackURL targets.
          return CANVAS_TRUSTED_PATHS.has(pathname) ? frameOrigins : [];
        };
      },
      extraPlugins: (boundDatabase) =>
        createAgentGrantPlugins({
          database: boundDatabase,
          publicOrigin: input.origin,
          appIds: [input.appId],
          singleOrganizationId: input.organizationId,
        }),
    });

  return {
    auth,
    allowSignUp,
    passwordResetEnabled,
    requireMember,
    session,
    async actorNames({
      organizationId,
      actorIds,
    }: {
      organizationId: string;
      actorIds: readonly string[];
    }) {
      if (organizationId !== input.organizationId || actorIds.length === 0) return {};
      const { rows } = await database.query<{ id: string; name: string }>(
        `select u.id, u.name from "member" m join "user" u on u.id = m."userId"
         where m."organizationId" = $1 and u.id = any($2::text[])`,
        [organizationId, actorIds],
      );
      // Some identity sources store an email or the actor ID in place of a name.
      const names = new Map<string, string>();
      for (const { id, name } of rows) {
        const label = name.trim();
        if (label && label !== id && !/\S+@\S+/.test(label)) names.set(id, label);
      }
      return Object.fromEntries(names);
    },
    grant(token: string, kind: "work_session" | "canvas") {
      return requireGrantContext(
        { token, kind, appId: input.appId },
        {
          database,
          issuer: agentGrantIssuer(input.origin),
          singleOrganization: { id: input.organizationId, appId: input.appId },
        },
      );
    },
  };
}
