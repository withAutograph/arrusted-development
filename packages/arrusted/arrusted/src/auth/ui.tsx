"use client";

import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

import { authClientBaseURL } from "./client";

export { AgentGrantPage, type AgentGrantStep } from "../../../../auth/components/auth/agent-grant";
export { CanvasDevicePage } from "../../../../auth/components/auth/canvas-device";

/**
 * Better Auth React client with OAuth provider continuation enabled so signed
 * authorization queries (`oauth_query`) survive human sign-in / sign-up.
 */
export function createAgentAuthClient(options?: { baseURL?: string }) {
  return createAuthClient({
    baseURL: options?.baseURL ?? authClientBaseURL(),
    plugins: [organizationClient(), oauthProviderClient()],
  });
}

export const agentAuthClient = createAgentAuthClient();
