import type { PoolClient } from "pg";
import type { DBTransactionAdapter, Where } from "better-auth";
import { CANVAS_CLIENT_ID, CANVAS_GRANT_SCOPE } from "./agent-grant-policy";
import {
  agentGrantReference,
  canvasGrantReference,
  parseAgentGrantReference,
  parseCanvasGrantReference,
} from "./grant-reference";

type GrantDatabase = {
  query(text: string, values: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};

type AuthorizationCode = {
  userId: string;
  clientId: string;
  referenceId: string;
  sessionId: string | null;
};
type StoredAuthorizationCode = AuthorizationCode & { id: string; value: string };

// verification.value holds several data formats. Keep malformed or unrelated
// data out of the OAuth flow without requiring a newer PostgreSQL JSON cast.
export function parseAuthorizationCode(value: unknown): AuthorizationCode | null {
  if (typeof value !== "string") return null;
  try {
    const code = JSON.parse(value);
    if (
      code?.type === "authorization_code" &&
      typeof code.userId === "string" &&
      typeof code.query?.client_id === "string" &&
      typeof code.referenceId === "string"
    ) {
      return {
        userId: code.userId,
        clientId: code.query.client_id,
        referenceId: code.referenceId,
        sessionId: typeof code.sessionId === "string" ? code.sessionId : null,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export async function authorizationCodesForUser(
  database: GrantDatabase,
  userId: string,
): Promise<StoredAuthorizationCode[]> {
  // The provider uses JSON.stringify with these compact fields. Narrow the
  // candidates in SQL, then verify identity from the parsed field.
  const { rows } = await database.query(
    `select "id", "value" from "verification"
      where "value" like '{"type":"authorization_code"%'
        and strpos("value", $1) > 0`,
    [`"userId":${JSON.stringify(userId)}`],
  );
  return storedAuthorizationCodes(rows, userId);
}

function storedAuthorizationCodes(rows: Record<string, unknown>[], userId: string) {
  return rows.flatMap(({ id, value }) => {
    const code = parseAuthorizationCode(value);
    return code?.userId === userId && typeof id === "string" && typeof value === "string"
      ? [{ ...code, id, value }]
      : [];
  });
}

export async function deleteAuthorizationCodes(
  database: GrantDatabase,
  codes: StoredAuthorizationCode[],
) {
  if (codes.length === 0) return;
  // Match the exact payload as well as the ID so a replaced row is left alone.
  await database.query(
    `delete from "verification" as v
      using unnest($1::text[], $2::text[]) as expected(id, value)
      where v."id" = expected.id and v."value" = expected.value`,
    [codes.map((code) => code.id), codes.map((code) => code.value)],
  );
}

type GrantRevocationScope = {
  userId: string;
  organizationId: string;
};

async function scopedReferences(
  client: PoolClient,
  scope: GrantRevocationScope,
  codes: StoredAuthorizationCode[],
): Promise<string[]> {
  // The CLI already binds the app's dedicated auth schema. The reference is
  // still needed to scope deletion to this organization within that schema.
  const { rows } = await client.query<{ referenceId: string | null }>(
    `select "referenceId" from "oauthConsent" where "userId" = $1
      union select "referenceId" from "oauthRefreshToken" where "userId" = $1
      union select "referenceId" from "oauthAccessToken" where "userId" = $1
      union select "referenceId" from "deviceCode" where "userId" = $1 and "oauthClientId" = $2`,
    [scope.userId, CANVAS_CLIENT_ID],
  );
  const references = new Set([...rows, ...codes].map((row) => row.referenceId));
  return [...references].filter((referenceId): referenceId is string => {
    const parsed = parseAgentGrantReference(referenceId) ?? parseCanvasGrantReference(referenceId);
    return parsed?.organizationId === scope.organizationId;
  });
}

/** Revoke this user's grants within the app's auth schema and organization, inside the caller's transaction. */
export async function revokePersonGrants(client: PoolClient, scope: GrantRevocationScope) {
  const codes = await authorizationCodesForUser(client, scope.userId);
  const references = await scopedReferences(client, scope, codes);
  const params = [scope.userId, references];
  // Remove device codes before consent so an approval already writing a code
  // finishes before the consent sweep. An unbound claim has no organization;
  // require its exact resource to be registered for Canvas in this auth schema.
  await client.query(
    `delete from "deviceCode" d
      where d."userId" = $1 and d."oauthClientId" = $3
        and (d."referenceId" = any($2::text[])
             or (d."referenceId" is null and exists (select 1 from "oauthResource" r
               where r."allowedScopes" ? $4::text and d."resources" = jsonb_build_array(r."identifier"))))`,
    [...params, CANVAS_CLIENT_ID, CANVAS_GRANT_SCOPE],
  );
  await client.query(
    `delete from "oauthConsent" where "userId" = $1 and "referenceId" = any($2::text[])`,
    params,
  );
  await client.query(
    `delete from "oauthRefreshToken" where "userId" = $1 and "referenceId" = any($2::text[])`,
    params,
  );
  await client.query(
    `delete from "oauthAccessToken" where "userId" = $1 and "referenceId" = any($2::text[])`,
    params,
  );
  await deleteAuthorizationCodes(
    client,
    codes.filter((code) => references.includes(code.referenceId)),
  );
}

/** Revoke through Better Auth's active reset-token consumption transaction. */
export async function revokePasswordResetGrants(
  adapter: DBTransactionAdapter,
  scope: GrantRevocationScope & { appId: string; canvasResource: string },
) {
  const references = [
    agentGrantReference(scope.appId, scope.organizationId),
    canvasGrantReference(scope.appId, scope.organizationId),
  ];
  const owned: Where = { field: "userId", value: scope.userId };
  const scoped: Where[] = [owned, { field: "referenceId", operator: "in", value: references }];
  const canvas: Where = { field: "oauthClientId", value: CANVAS_CLIENT_ID };
  await adapter.deleteMany({ model: "deviceCode", where: [...scoped, canvas] });

  // Legacy claims may have an owner but no organization. The exact resource
  // identifies this deployment's Canvas without touching other users or apps.
  await adapter.deleteMany({
    model: "deviceCode",
    where: [
      owned,
      canvas,
      { field: "referenceId", value: null },
      { field: "resources", value: JSON.stringify([scope.canvasResource]) },
    ],
  });

  for (const model of ["oauthConsent", "oauthRefreshToken", "oauthAccessToken"]) {
    await adapter.deleteMany({ model, where: scoped });
  }

  const candidates: Where[] = [
    { field: "value", operator: "starts_with", value: '{"type":"authorization_code"' },
    { field: "value", operator: "contains", value: `"userId":${JSON.stringify(scope.userId)}` },
  ];
  const batchSize = 100;
  let afterId: string | undefined;
  // The adapter caps findMany. Advance by ID since deleting a batch changes offsets.
  for (;;) {
    const rows = await adapter.findMany<{ id: string; value: string }>({
      model: "verification",
      select: ["id", "value"],
      sortBy: { field: "id", direction: "asc" },
      limit: batchSize,
      where: afterId
        ? [...candidates, { field: "id", operator: "gt", value: afterId }]
        : candidates,
    });
    for (const code of storedAuthorizationCodes(rows, scope.userId)) {
      if (!references.includes(code.referenceId)) continue;
      await adapter.delete({
        model: "verification",
        where: [
          { field: "id", value: code.id },
          { field: "value", value: code.value },
        ],
      });
    }
    if (rows.length < batchSize) break;
    afterId = rows.at(-1)!.id;
  }
}
