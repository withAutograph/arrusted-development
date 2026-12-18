import { createAgentGrantPlugins, requireGrantContext } from "./agent-grant";
import { agentGrantIssuer } from "./agent-grant-policy";
import { canvasFrameOrigins, readCanvasFrameOrigins } from "./canvas-frame";
import {
  createBaseSingleOrgAuth,
  type ResetPasswordEmailPayload,
  type SingleOrganizationAuthConfig,
} from "./single-organization-base";

export type { ResetPasswordEmailPayload, SingleOrganizationAuthConfig };

/** One deployment, one organization; OAuth consent remains separate from human sign-in. */
export function createSingleOrganizationAuth(input: SingleOrganizationAuthConfig) {
  const { auth, database, allowSignUp, passwordResetEnabled, requireMember, session } =
    createBaseSingleOrgAuth(input, {
      extraTrustedOrigins: canvasFrameOrigins({
        publicOrigin: input.origin,
        appIds: [input.appId],
        configured: readCanvasFrameOrigins(),
      }),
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
