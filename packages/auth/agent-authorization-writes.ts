import { createKyselyAdapter, kyselyAdapter } from "@better-auth/kysely-adapter";
import type { BetterAuthOptions, DBAdapter, DBTransactionAdapter } from "better-auth";
import { APIError } from "better-auth/api";
import { parseAuthorizationCode } from "./grant-revocation";

type Session = { id: string; userId: string };
type CreateInput<T> = Omit<Parameters<DBAdapter["create"]>[0], "data"> & {
  data: Omit<T, "id">;
};

export async function guardAgentAuthorizationWrites(
  adapter: DBAdapter,
  options: BetterAuthOptions,
) {
  // Reuse the configured pool and its app-schema binding. The transaction
  // adapter still owns field conversion, IDs, and the actual provider write.
  const { kysely, databaseType } = await createKyselyAdapter(options);
  if (!kysely || databaseType !== "postgres") {
    throw new Error("App OAuth authorization requires a PostgreSQL adapter.");
  }
  const database = kysely;

  function withLiveSession<T>(session: Session, write: (tx: DBTransactionAdapter) => Promise<T>) {
    return database.transaction().execute(async (transaction) => {
      // Reset and removal delete the session before sweeping grants. A write
      // that wins this lock commits before the sweep. A later write sees no row.
      const live = await transaction
        .selectFrom("session")
        .select("id")
        .where("id", "=", session.id)
        .where("userId", "=", session.userId)
        .where("expiresAt", ">", new Date())
        .forKeyShare()
        .executeTakeFirst();
      if (!live) throw authorizationSessionRequired();
      return write(kyselyAdapter(transaction, { type: "postgres" })(options));
    });
  }

  const create = adapter.create.bind(adapter);
  adapter.create = async <T extends Record<string, unknown>, R = T>(
    input: CreateInput<T>,
  ): Promise<R> => {
    if (input.model === "oauthConsent") throw authorizationSessionRequired();
    const code = input.model === "verification" ? parseAuthorizationCode(input.data.value) : null;
    if (!code) return create<T, R>(input);
    if (!code.sessionId) throw authorizationSessionRequired();
    return withLiveSession({ id: code.sessionId, userId: code.userId }, (tx) =>
      tx.create<T, R>(input),
    );
  };

  return (session: Session): Pick<DBAdapter, "create" | "update"> => ({
    async create<T extends Record<string, unknown>, R = T>(input: CreateInput<T>): Promise<R> {
      if (input.model !== "oauthConsent") return adapter.create<T, R>(input);
      if (input.data.userId !== session.userId) throw authorizationSessionRequired();
      return withLiveSession(session, (tx) => tx.create<T, R>(input));
    },
    async update<T>(input: Parameters<DBAdapter["update"]>[0]): Promise<T | null> {
      if (input.model !== "oauthConsent") return adapter.update<T>(input);
      return withLiveSession(session, (tx) =>
        tx.update<T>({
          ...input,
          where: [...input.where, { field: "userId", value: session.userId }],
        }),
      );
    },
  });
}

function authorizationSessionRequired() {
  return new APIError("UNAUTHORIZED", {
    error: "access_denied",
    error_description: "Sign in again to authorize this client.",
  });
}
