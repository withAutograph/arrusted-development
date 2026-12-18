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
