import type { DBAdapter } from "better-auth";
import { APIError } from "better-auth/api";
import type { AgentGrantDatabase } from "./agent-grant";
import { parseAuthorizationCode } from "./grant-revocation";

type Session = { id: string; userId: string };
type CreateInput<T> = Omit<Parameters<DBAdapter["create"]>[0], "data"> & {
  data: Omit<T, "id">;
};

const CONSENT_FIELDS = '"resources", "requestedUserInfoClaims", "scopes", "updatedAt"';
const INSERT_FIELDS = {
  oauthConsent: `"id", "clientId", "userId", "referenceId", "createdAt", ${CONSENT_FIELDS}`,
  verification: '"id", "identifier", "value", "expiresAt", "createdAt", "updatedAt"',
};
type GuardedModel = keyof typeof INSERT_FIELDS;

// Reset and removal delete sessions before sweeping grants. The write holds
// the session lock until its statement commits, so it is swept or refused.
export function liveAuthorizationSession(userId: string, sessionId: string) {
  return `exists (select 1 from "session"
    where "userId" = ${userId} and "id" = ${sessionId} and "expiresAt" > now()
    for key share)`;
}

export function guardAgentAuthorizationWrites(
  database: AgentGrantDatabase,
  adapter: DBAdapter,
  generateId: (options: { model: GuardedModel }) => string | false,
) {
  // We only replace the final writes. PostgreSQL converts the provider's
  // supplied fields using the table's own types. The JSON parameter here
  // wraps fresh write data; stored verification values remain opaque text.
  async function insert<T extends Record<string, unknown>, R>(
    model: GuardedModel,
    session: Session,
    input: CreateInput<T>,
  ): Promise<R> {
    const id =
      input.forceAllowId && typeof input.data.id === "string"
        ? input.data.id
        : generateId({ model });
    if (!id) throw new Error(`Auth must generate IDs for ${model}.`);
    const fields = INSERT_FIELDS[model];
    const {
      rows: [row],
    } = await database.query(
      `insert into "${model}" (${fields})
       select ${fields} from jsonb_populate_record(null::"${model}", $3::jsonb)
       where ${liveAuthorizationSession("$2", "$1")}
       returning *`,
      [session.id, session.userId, JSON.stringify({ ...input.data, id })],
    );
    if (!row) throw authorizationSessionRequired();
    const result = input.select
      ? Object.fromEntries(input.select.map((field) => [field, row[field]]))
      : row;
    return result as R;
  }

  const create = adapter.create.bind(adapter);
  adapter.create = async <T extends Record<string, unknown>, R = T>(
    input: CreateInput<T>,
  ): Promise<R> => {
    if (input.model === "oauthConsent") throw authorizationSessionRequired();
    const code = input.model === "verification" ? parseAuthorizationCode(input.data.value) : null;
    if (!code) return create<T, R>(input);
    if (!code.sessionId) throw authorizationSessionRequired();
    return insert<T, R>("verification", { id: code.sessionId, userId: code.userId }, input);
  };

  return (session: Session): Pick<DBAdapter, "create" | "update"> => ({
    async create<T extends Record<string, unknown>, R = T>(input: CreateInput<T>): Promise<R> {
      if (input.model !== "oauthConsent") return adapter.create<T, R>(input);
      if (input.data.userId !== session.userId) throw authorizationSessionRequired();
      return insert<T, R>("oauthConsent", session, input);
    },
    async update<T>(input: Parameters<DBAdapter["update"]>[0]): Promise<T | null> {
      if (input.model !== "oauthConsent") return adapter.update<T>(input);
      const [predicate] = input.where;
      if (
        input.where.length !== 1 ||
        predicate?.field !== "id" ||
        typeof predicate.value !== "string"
      )
        throw new Error("Expected an OAuth consent update by ID.");

      const {
        rows: [row],
      } = await database.query(
        `with live as materialized (select ${liveAuthorizationSession("$2", "$1")} as authorized),
         updated as (
           update "oauthConsent" as consent set (${CONSENT_FIELDS}) =
             (select ${CONSENT_FIELDS} from jsonb_populate_record(consent, $4::jsonb))
           where consent."id" = $3 and consent."userId" = $2 and (select authorized from live)
           returning consent.*
         )
         select live.authorized, updated.* from live left join updated on true`,
        [session.id, session.userId, predicate.value, JSON.stringify(input.update)],
      );
      if (row?.authorized !== true) throw authorizationSessionRequired();
      const { authorized: _, ...consent } = row;
      return consent.id === null ? null : (consent as T);
    },
  });
}

function authorizationSessionRequired() {
  return new APIError("UNAUTHORIZED", {
    error: "access_denied",
    error_description: "Sign in again to authorize this client.",
  });
}
