import { randomUUID } from "node:crypto";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { organization } from "better-auth/plugins";
import type { Pool } from "pg";
import { bindPoolToSearchPath, validSearchPath } from "../generated-app-runtime/pool";
import { emptySetAdapter } from "./empty-set-adapter";

export type ResetPasswordEmailPayload = {
  user: { id: string; email: string; name: string };
  url: string;
  token: string;
};

export type SingleOrganizationAuthConfig = {
  database: Pool;
  /** Optional PostgreSQL schema owning this app's Better Auth tables (e.g. auth_crm). */
  authSchema?: string;
  origin: string;
  secret: string;
  appId: string;
  organizationId: string;
  name: string;
  /** Closed by default (false) so deployments stay invite/CLI-only unless opted in. */
  allowSignUp?: boolean;
  /** Optional delivery hook enabling self-service password-reset requests via Better Auth. */
  sendResetPassword?: (data: ResetPasswordEmailPayload, request?: Request) => Promise<void> | void;
  /** Lifetime in seconds for password-reset tokens (default 3600, bounded 60..86400). */
  resetPasswordTokenExpiresIn?: number;
  /** Optional callback invoked after a password reset completes (existing sessions are revoked automatically). */
  onPasswordReset?: (
    data: { user: { id: string; email: string; name: string } },
    request?: Request,
  ) => Promise<void> | void;
};

export type BaseSingleOrgAuthOptions = {
  /**
   * Optional factory invoked after base input validation, returning a per-request
   * list of additional trusted origins (e.g. scoped strictly to specific endpoints).
   */
  extraTrustedOrigins?: () => (request?: Request) => readonly string[];
  extraPlugins?: (database: Pool) => BetterAuthPlugin[];
};

/**
 * Shared single-organization Better Auth factory used by both `createAppAuth`
 * (`arrusted/auth`) and `createSingleOrganizationAuth` (`arrusted/auth/agent`).
 * Keeps sign-up defaults, password-reset hooks, and member creation identical
 * without pulling OAuth/agent-grant plugins into `arrusted/auth`.
 */
export function createBaseSingleOrgAuth(
  input: SingleOrganizationAuthConfig,
  options: BaseSingleOrgAuthOptions = {},
) {
  if (input.authSchema !== undefined && !validSearchPath.test(input.authSchema)) {
    throw new Error(
      "Auth schema must be 'public' or an 'auth_<app>' identifier (lowercase alphanumeric/underscore).",
    );
  }
  const database = bindPoolToSearchPath(input.database, input.authSchema);
  const origin = new URL(input.origin);
  if (origin.origin !== input.origin || !["http:", "https:"].includes(origin.protocol)) {
    throw new Error("Auth origin must be an exact HTTP(S) origin.");
  }
  if (input.secret.length < 32) {
    throw new Error("Auth secret must contain at least 32 characters.");
  }
  const allowSignUp = input.allowSignUp ?? false;
  const resetPasswordTokenExpiresIn = input.resetPasswordTokenExpiresIn ?? 3600;
  if (
    !Number.isInteger(resetPasswordTokenExpiresIn) ||
    resetPasswordTokenExpiresIn < 60 ||
    resetPasswordTokenExpiresIn > 86400
  ) {
    throw new Error("resetPasswordTokenExpiresIn must be an integer between 60 and 86400 seconds.");
  }
  const passwordResetEnabled = typeof input.sendResetPassword === "function";
  const resolveExtraTrustedOrigins = options.extraTrustedOrigins?.();

  const auth = betterAuth({
    appName: input.name,
    baseURL: input.origin,
    database,
    secret: input.secret,
    trustedOrigins: resolveExtraTrustedOrigins
      ? (request) => [input.origin, ...resolveExtraTrustedOrigins(request)]
      : [input.origin],
    advanced: {
      disableOriginCheck: false,
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: !allowSignUp,
      resetPasswordTokenExpiresIn,
      revokeSessionsOnPasswordReset: true,
      ...(input.sendResetPassword
        ? {
            sendResetPassword: async (data, request) => {
              await input.sendResetPassword!(data, request);
            },
          }
        : {}),
      ...(input.onPasswordReset
        ? {
            onPasswordReset: async (data, request) => {
              await input.onPasswordReset!(data, request);
            },
          }
        : {}),
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // One statement creates the deployment organization on the first signup;
            // concurrent signups join the same row. No browser-supplied scope is accepted.
            await database.query(
              `with deployment as (
                 insert into "organization" ("id", "name", "slug", "createdAt")
                 values ($1, $2, $1, now()) on conflict ("id") do update set "id" = excluded."id"
                 returning "id")
               insert into "member" ("id", "organizationId", "userId", "role", "createdAt")
               select $3, "id", $4, 'member', now() from deployment
               on conflict do nothing`,
              [input.organizationId, input.name, randomUUID(), user.id],
            );
          },
        },
      },
      session: {
        create: {
          before: async (session) => ({
            data: { ...session, activeOrganizationId: input.organizationId },
          }),
        },
      },
    },
    plugins: [
      emptySetAdapter(),
      organization({
        allowUserToCreateOrganization: false,
        disableOrganizationDeletion: true,
        schema: {
          organization: {
            additionalFields: {
              metadata: { type: "string", required: false, input: false },
              appIds: { type: "json", required: false, input: false },
            },
          },
        },
      }),
      ...(options.extraPlugins ? options.extraPlugins(database) : []),
      nextCookies(),
    ],
  });

  const requireMember = async (actorId: string) => {
    const result = await database.query(
      `select "id" from "member" where "userId" = $1 and "organizationId" = $2 limit 1`,
      [actorId, input.organizationId],
    );
    if (result.rows.length !== 1) {
      throw Object.assign(new Error("An active membership is required."), {
        status: 403,
        code: "app_access_required",
      });
    }
  };

  return {
    auth,
    database,
    allowSignUp,
    passwordResetEnabled,
    requireMember,
    async session(headers: Headers) {
      // Disable the cookie cache: membership and the current session are read on every invocation.
      const session = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
      if (!session) {
        throw Object.assign(new Error("Sign in to continue."), {
          status: 401,
          code: "auth_required",
        });
      }
      await requireMember(session.user.id);
      return { actorId: session.user.id, customerId: input.organizationId };
    },
  };
}
