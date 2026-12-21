// HTTP helpers for the agent OAuth flow (register, authorize, pick the
// organization, consent, token) against a Better Auth handler.
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { agentResourceIdentifier } from "../agent-grant-policy";

export const ORIGIN = "http://127.0.0.1:4555";
export const APP = "canvas";
export const RESOURCE = agentResourceIdentifier(ORIGIN, APP);

export type Realm = {
  auth: {
    handler: (request: Request) => Promise<Response>;
  };
};

/** One HTTP call to the realm's Better Auth handler. */
export async function call(
  r: Realm,
  method: string,
  pathAndQuery: string,
  options: {
    body?: unknown;
    form?: Record<string, string>;
    cookie?: string;
    /** false: no Origin (a server); a string: that browser origin. */
    origin?: boolean | string;
    /** Serve through this handler instead of the realm's own. */
    handler?: (request: Request) => Promise<Response>;
  } = {},
) {
  const headers = new Headers({ accept: "application/json" });
  if (options.cookie) headers.set("cookie", options.cookie);
  if (typeof options.origin === "string") headers.set("origin", options.origin);
  else if (options.origin !== false && method !== "GET") headers.set("origin", ORIGIN);
  let body: BodyInit | undefined;
  if (options.form) {
    headers.set("content-type", "application/x-www-form-urlencoded");
    body = new URLSearchParams(options.form).toString();
  } else if (options.body !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(options.body);
  }
  const response = await (options.handler ?? ((request) => r.auth.handler(request)))(
    new Request(`${ORIGIN}${pathAndQuery}`, { method, headers, ...(body ? { body } : {}) }),
  );
  const text = await response.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { response, json, text };
}

export async function register(r: Realm, body: Record<string, unknown> = {}) {
  return await call(r, "POST", "/api/auth/oauth2/register", {
    origin: false,
    body: {
      client_name: "Test agent",
      redirect_uris: ["http://localhost:33418/callback"],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...body,
    },
  });
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
}

const signedQuery = (location: string) => new URL(location, ORIGIN).search.slice(1);

/**
 * The full authorization-code flow for `clientId`, as the signed-in user:
 * the organization page picks `organizationId`, the consent page accepts.
 * Returns the token response and the redirect each page received.
 */
export async function authorize(
  r: Realm,
  input: {
    clientId: string;
    cookie: string;
    organizationId: string;
    resource?: string;
    redirectUri?: string;
    /** null omits the scope parameter to exercise authorization defaults. */
    scope?: string | null;
    authorizationMethod?: "GET" | "POST";
    /** Show the consent page even if this client already has a grant. */
    promptConsent?: boolean;
    /** Stop at the consent page without accepting it. */
    stopAtConsent?: boolean;
    /** Exercise the rendered consent page and return its callback URL. */
    consentInBrowser?: (url: string) => Promise<string>;
    /** Exchange the code without a PKCE verifier. */
    omitVerifier?: boolean;
    /** Return the authorization code without exchanging it. */
    stopBeforeExchange?: boolean;
  },
) {
  const { verifier, challenge } = pkce();
  const redirectUri = input.redirectUri ?? "http://localhost:51234/callback";
  const query = new URLSearchParams({
    response_type: "code",
    client_id: input.clientId,
    redirect_uri: redirectUri,
    ...(input.scope === null ? {} : { scope: input.scope ?? "work_session offline_access" }),
    state: randomUUID(),
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: input.resource ?? RESOURCE,
  });
  if (input.promptConsent) query.set("prompt", "consent");
  const start =
    input.authorizationMethod === "POST"
      ? await call(r, "POST", "/api/auth/oauth2/authorize", {
          cookie: input.cookie,
          form: Object.fromEntries(query),
        })
      : await call(r, "GET", `/api/auth/oauth2/authorize?${query}`, { cookie: input.cookie });
  const organizationPage = String(start.json?.url ?? start.response.headers.get("location"));
  const oauthQuery = signedQuery(organizationPage);
  const context = await call(r, "POST", "/api/auth/agent-grant/context", {
    cookie: input.cookie,
    body: { oauth_query: oauthQuery },
  });
  const pick = await call(r, "POST", "/api/auth/agent-grant/organization", {
    cookie: input.cookie,
    body: { oauth_query: oauthQuery, organizationId: input.organizationId },
  });
  const continued = await call(r, "POST", "/api/auth/oauth2/continue", {
    cookie: input.cookie,
    body: { oauth_query: oauthQuery, postLogin: true },
  });
  const next = String(continued.json?.url ?? "");
  let codeUrl = next;
  if (next.includes("/auth/oauth/consent") && input.stopAtConsent !== true) {
    if (input.consentInBrowser) {
      codeUrl = await input.consentInBrowser(next);
    } else {
      const consent = await call(r, "POST", "/api/auth/oauth2/consent", {
        cookie: input.cookie,
        body: { accept: true, oauth_query: signedQuery(next) },
      });
      codeUrl = String(consent.json?.url ?? "");
    }
  }
  const code = codeUrl.startsWith(redirectUri) ? new URL(codeUrl).searchParams.get("code") : null;
  const token =
    code && input.stopBeforeExchange !== true
      ? await call(r, "POST", "/api/auth/oauth2/token", {
          origin: false,
          form: {
            grant_type: "authorization_code",
            code,
            redirect_uri: redirectUri,
            client_id: input.clientId,
            ...(input.omitVerifier === true ? {} : { code_verifier: verifier }),
            resource: input.resource ?? RESOURCE,
          },
        })
      : null;
  return {
    start,
    organizationPage,
    context,
    pick,
    continued,
    next,
    codeUrl,
    code,
    token,
    verifier,
  };
}
