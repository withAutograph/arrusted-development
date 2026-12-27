import "server-only";
import { cache } from "react";
import type { DataModel } from "arrusted/data";
import {
  createPostgresDataContext,
  verifyCheckedRelease,
  type PostgresDataContext,
} from "arrusted/server";
import { headers } from "next/headers";
import path from "node:path";
import { definition } from "../../.generated/release/data-operations";
import { appId, getIdentity, requiredEnv } from "./auth";
import { ResilientPool } from "./pool";

export { definition };

export function tableLabel(model: DataModel) {
  return typeof model.label === "string" ? model.label : model.name;
}

let pool: ResilientPool | undefined;
export function dataPool() {
  return (pool ??= new ResilientPool({
    connectionString: requiredEnv("APP_DATABASE_URL"),
    max: 10,
  }));
}
export function verifyRelease() {
  verifyCheckedRelease(
    path.resolve(process.cwd(), ".generated/release"),
    path.resolve(process.cwd(), "schema/app.cue"),
  );
}
export async function readScope() {
  const requestHeaders = await headers();
  return getIdentity().session(requestHeaders);
}
// Share reads during a single server render. Transaction checks always read fresh.
export const currentScope = cache(readScope);

export function publishedContext() {
  return dataContext(true);
}
export async function dataContext(readOnly: boolean, recheckScope = readScope) {
  const initial = await (readOnly ? currentScope() : readScope());
  return createPostgresDataContext({
    pool: dataPool(),
    appId,
    ...initial,
    readOnly,
    sourceKind: "human",
    verifyRelease,
    authorize: async () => {
      const scope = await recheckScope();
      if (scope.actorId !== initial.actorId || scope.customerId !== initial.customerId)
        throw new Error("authorization_denied: session changed");
    },
  });
}
export async function withActionData<T>(
  run: (context: PostgresDataContext) => Promise<T>,
): Promise<T> {
  const data = await dataContext(false);
  return data.requestTransaction(() => run(data));
}
