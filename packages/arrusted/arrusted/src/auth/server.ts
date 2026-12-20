import { randomBytes, randomUUID } from "node:crypto";
import { bindPoolToSearchPath, validSearchPath } from "../pool";
import { hashPassword } from "better-auth/crypto";
import { toNextJsHandler } from "better-auth/next-js";
import type { Pool } from "pg";
import { revokePersonGrants } from "../../../../auth/grant-revocation";
import {
  createBaseSingleOrgAuth,
  type ResetPasswordEmailPayload,
  type SingleOrganizationAuthConfig,
} from "../../../../auth/single-organization-base";

export { toNextJsHandler };
export type { ResetPasswordEmailPayload };
export type AppAuthConfig = SingleOrganizationAuthConfig;

export function createAppAuth(input: AppAuthConfig) {
  const { auth, allowSignUp, passwordResetEnabled, requireMember, session } =
    createBaseSingleOrgAuth(input);

  return {
    auth,
    allowSignUp,
    passwordResetEnabled,
    requireMember,
    session,
  };
}

export type AddPersonInput = {
  database: Pool;
  authSchema?: string;
  organizationId: string;
  organizationName?: string;
  email: string;
  name?: string;
  password?: string;
  roles?: readonly string[];
  onGeneratedPassword?: (password: string, email: string) => void | Promise<void>;
};

export type AddPersonResult = {
  userId: string;
  email: string;
  organizationId: string;
  createdMembership: boolean;
  generatedPassword?: string;
};

function validatePersonScope(
  input: Pick<AddPersonInput, "authSchema" | "email" | "organizationId">,
) {
  if (input.authSchema !== undefined && !validSearchPath.test(input.authSchema)) {
    throw new Error(
      "Auth schema must be 'public' or an 'auth_<app>' identifier (lowercase alphanumeric/underscore).",
    );
  }
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    throw new Error(`Invalid email address: ${input.email}`);
  }
  const organizationId = input.organizationId.trim();
  if (!organizationId) {
    throw new Error("organizationId is required.");
  }
  return { email, organizationId };
}

function explicitDataRoles(roles: readonly string[]): string[] {
  if (roles.length === 0 || roles.some((role) => !/^[a-z][a-z0-9_]*$/u.test(role))) {
    throw new Error("Provide one or more data role IDs (lowercase letters, digits, underscores).");
  }
  return [...new Set(roles)];
}

export async function addPerson(input: AddPersonInput): Promise<AddPersonResult> {
  const { email, organizationId } = validatePersonScope(input);
  const roles = input.roles === undefined ? undefined : explicitDataRoles(input.roles);
  if (input.password !== undefined && input.password.length < 8) {
    throw new Error("Password must contain at least 8 characters.");
  }
  if (input.password !== undefined && input.password.length > 128) {
    throw new Error("Password must contain at most 128 characters.");
  }
  const explicitName = input.name?.trim();
  const displayName = explicitName || email.split("@")[0]!;
  const orgName = input.organizationName?.trim() || organizationId;

  const database = bindPoolToSearchPath(input.database, input.authSchema);
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const userRes = await client.query<{ id: string }>(
      `insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       values ($1, $2, $3, true, now(), now())
       on conflict ("email") do update
         set "name" = case when $4::boolean then excluded."name" else "user"."name" end,
             "updatedAt" = now()
       returning "id"`,
      [randomUUID(), displayName, email, Boolean(explicitName)],
    );
    const userId = userRes.rows[0]!.id;

    let generatedPassword: string | undefined;
    const existingAccount = await client.query<{ id: string }>(
      `select "id" from "account" where "userId" = $1 and "providerId" = 'credential' limit 1`,
      [userId],
    );
    if (existingAccount.rows.length > 0) {
      if (input.password !== undefined) {
        const passwordHash = await hashPassword(input.password);
        await client.query(
          `update "account" set "password" = $1, "updatedAt" = now() where "id" = $2`,
          [passwordHash, existingAccount.rows[0]!.id],
        );
      }
    } else {
      generatedPassword =
        input.password === undefined ? randomBytes(18).toString("base64url") : undefined;
      const passwordHash = await hashPassword(input.password ?? generatedPassword!);
      await client.query(
        `insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
         values ($1, $2, 'credential', $2, $3, now(), now())`,
        [randomUUID(), userId, passwordHash],
      );
    }

    await client.query(
      `insert into "organization" ("id", "name", "slug", "createdAt")
       values ($1, $2, $1, now())
       on conflict ("id") do nothing`,
      [organizationId, orgName],
    );

    const existingMember = await client.query<{ id: string }>(
      `select "id" from "member" where "organizationId" = $1 and "userId" = $2 limit 1`,
      [organizationId, userId],
    );
    const createdMembership = existingMember.rows.length === 0;
    if (!createdMembership && roles !== undefined) {
      throw new Error(
        `Already a member: ${email} in ${organizationId}. Use 'people set-role' to change data roles.`,
      );
    }
    if (createdMembership) {
      await client.query(
        roles === undefined
          ? `insert into "member" ("id", "organizationId", "userId", "role", "createdAt")
             values ($1, $2, $3, 'member', now())`
          : `insert into "member" ("id", "organizationId", "userId", "role", "createdAt", arrusted_roles)
             values ($1, $2, $3, 'member', now(), $4::text[])`,
        [randomUUID(), organizationId, userId, ...(roles === undefined ? [] : [roles])],
      );
    }

    if (generatedPassword !== undefined) {
      await input.onGeneratedPassword?.(generatedPassword, email);
    }

    await client.query("COMMIT");
    return {
      userId,
      email,
      organizationId,
      createdMembership,
      ...(generatedPassword ? { generatedPassword } : {}),
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function setPersonRoles(
  input: Pick<AddPersonInput, "database" | "authSchema" | "organizationId" | "email"> & {
    roles: readonly string[];
  },
): Promise<{ email: string; organizationId: string; roles: string[] }> {
  const { email, organizationId } = validatePersonScope(input);
  const roles = explicitDataRoles(input.roles);
  const database = bindPoolToSearchPath(input.database, input.authSchema);
  // A scalar subquery rejects ambiguous case variants before changing either member.
  const updated = await database.query(
    `update "member" set arrusted_roles = $3::text[]
       where "organizationId" = $1
         and "userId" = (select "id" from "user" where lower("email") = $2)`,
    [organizationId, email, roles],
  );
  if (!updated.rowCount) {
    throw new Error(`No active member found for ${email} in ${organizationId}.`);
  }
  return { email, organizationId, roles };
}

export type ResetPersonPasswordInput = {
  database: Pool;
  authSchema?: string;
  organizationId: string;
  email: string;
  onGeneratedPassword?: (password: string, email: string) => void | Promise<void>;
};

export type ResetPersonPasswordResult = {
  userId: string;
  email: string;
  organizationId: string;
  generatedPassword: string;
};

export async function resetPersonPassword(
  input: ResetPersonPasswordInput,
): Promise<ResetPersonPasswordResult> {
  if (input.authSchema !== undefined && !validSearchPath.test(input.authSchema)) {
    throw new Error(
      "Auth schema must be 'public' or an 'auth_<app>' identifier (lowercase alphanumeric/underscore).",
    );
  }
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    throw new Error(`Invalid email address: ${input.email}`);
  }
  const organizationId = input.organizationId.trim();
  if (!organizationId) {
    throw new Error("organizationId is required.");
  }

  const database = bindPoolToSearchPath(input.database, input.authSchema);
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const userRes = await client.query<{ id: string }>(
      `select "id" from "user" where lower("email") = $1 limit 1`,
      [email],
    );
    const userId = userRes.rows[0]?.id;
    if (!userId) {
      throw new Error(`No active member found for ${email} in ${organizationId}.`);
    }
    const existingMember = await client.query<{ id: string }>(
      `select "id" from "member" where "organizationId" = $1 and "userId" = $2 limit 1`,
      [organizationId, userId],
    );
    if (existingMember.rows.length === 0) {
      throw new Error(`No active member found for ${email} in ${organizationId}.`);
    }

    const generatedPassword = randomBytes(18).toString("base64url");
    const passwordHash = await hashPassword(generatedPassword);
    const existingAccount = await client.query<{ id: string }>(
      `select "id" from "account" where "userId" = $1 and "providerId" = 'credential' limit 1`,
      [userId],
    );
    if (existingAccount.rows.length > 0) {
      await client.query(
        `update "account" set "password" = $1, "updatedAt" = now() where "id" = $2`,
        [passwordHash, existingAccount.rows[0]!.id],
      );
    } else {
      await client.query(
        `insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
         values ($1, $2, 'credential', $2, $3, now(), now())`,
        [randomUUID(), userId, passwordHash],
      );
    }
    await client.query(`delete from "session" where "userId" = $1`, [userId]);
    await client.query(
      `delete from "verification" where "value" = $1 and "identifier" like 'reset-password:%'`,
      [userId],
    );
    await revokePersonGrants(client, { userId, organizationId });
    await input.onGeneratedPassword?.(generatedPassword, email);

    await client.query("COMMIT");
    return {
      userId,
      email,
      organizationId,
      generatedPassword,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export type RemovePersonInput = {
  database: Pool;
  authSchema?: string;
  organizationId: string;
  email: string;
};

export async function removePerson(
  input: RemovePersonInput,
): Promise<{ removed: boolean; userId?: string }> {
  if (input.authSchema !== undefined && !validSearchPath.test(input.authSchema)) {
    throw new Error(
      "Auth schema must be 'public' or an 'auth_<app>' identifier (lowercase alphanumeric/underscore).",
    );
  }
  const email = input.email.trim().toLowerCase();
  const organizationId = input.organizationId.trim();
  if (!organizationId) {
    throw new Error("organizationId is required.");
  }

  const database = bindPoolToSearchPath(input.database, input.authSchema);
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const userRes = await client.query<{ id: string }>(
      `select "id" from "user" where lower("email") = $1 limit 1`,
      [email],
    );
    const userId = userRes.rows[0]?.id;
    if (!userId) {
      await client.query("COMMIT");
      return { removed: false };
    }
    const deleted = await client.query(
      `delete from "member" where "userId" = $1 and "organizationId" = $2`,
      [userId, organizationId],
    );
    const removed = (deleted.rowCount ?? 0) > 0;
    if (removed) {
      await client.query(`delete from "session" where "userId" = $1`, [userId]);
      await client.query(
        `delete from "verification" where "value" = $1 and "identifier" like 'reset-password:%'`,
        [userId],
      );
      await revokePersonGrants(client, { userId, organizationId });
    }
    await client.query("COMMIT");
    return { removed, userId };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export type CreatePasswordResetLinkInput = {
  database: Pool;
  authSchema?: string;
  organizationId: string;
  email: string;
  /** Exact HTTP(S) origin of the hosted app (e.g. https://app.example.com). */
  origin: string;
  /** Path to the hosted reset-password page (default "/auth/reset-password"). */
  resetPath?: string;
  /** Token lifetime in seconds (default 3600, bounded 60..86400). */
  expiresInSeconds?: number;
  /** Invoked inside the transaction before COMMIT so callers can persist the link safely. */
  onResetLink?: (url: string, email: string) => void | Promise<void>;
};

export type CreatePasswordResetLinkResult = {
  userId: string;
  email: string;
  organizationId: string;
  url: string;
  expiresAt: Date;
};

export async function createPasswordResetLink(
  input: CreatePasswordResetLinkInput,
): Promise<CreatePasswordResetLinkResult> {
  if (input.authSchema !== undefined && !validSearchPath.test(input.authSchema)) {
    throw new Error(
      "Auth schema must be 'public' or an 'auth_<app>' identifier (lowercase alphanumeric/underscore).",
    );
  }
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    throw new Error(`Invalid email address: ${input.email}`);
  }
  const organizationId = input.organizationId.trim();
  if (!organizationId) {
    throw new Error("organizationId is required.");
  }
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(input.origin);
  } catch {
    throw new Error("Auth origin must be an exact HTTP(S) origin.");
  }
  if (
    parsedOrigin.origin !== input.origin ||
    !["http:", "https:"].includes(parsedOrigin.protocol)
  ) {
    throw new Error("Auth origin must be an exact HTTP(S) origin.");
  }
  const isLocalHttpHost =
    parsedOrigin.hostname === "localhost" ||
    parsedOrigin.hostname === "127.0.0.1" ||
    parsedOrigin.hostname === "[::1]";
  if (parsedOrigin.protocol === "http:" && !isLocalHttpHost) {
    throw new Error("Password reset links require an https:// origin for non-local hosts.");
  }
  const resetPath = (input.resetPath ?? "/auth/reset-password").trim();
  if (
    !resetPath.startsWith("/") ||
    resetPath.startsWith("//") ||
    resetPath.includes("\\") ||
    resetPath.includes("?") ||
    resetPath.includes("#")
  ) {
    throw new Error("resetPath must be a clean relative path starting with '/'.");
  }
  const expiresInSeconds = input.expiresInSeconds ?? 3600;
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 60 || expiresInSeconds > 86400) {
    throw new Error("expiresInSeconds must be an integer between 60 and 86400 seconds.");
  }

  const database = bindPoolToSearchPath(input.database, input.authSchema);
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const userRes = await client.query<{ id: string }>(
      `select "id" from "user" where lower("email") = $1 limit 1`,
      [email],
    );
    const userId = userRes.rows[0]?.id;
    if (!userId) {
      throw new Error(`No active member found for ${email} in ${organizationId}.`);
    }
    const existingMember = await client.query<{ id: string }>(
      `select "id" from "member" where "organizationId" = $1 and "userId" = $2 limit 1`,
      [organizationId, userId],
    );
    if (existingMember.rows.length === 0) {
      throw new Error(`No active member found for ${email} in ${organizationId}.`);
    }

    const token = randomBytes(24).toString("base64url");
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    await client.query(
      `delete from "verification" where "value" = $1 and "identifier" like 'reset-password:%'`,
      [userId],
    );
    await client.query(
      `insert into "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
       values ($1, $2, $3, $4, now(), now())`,
      [randomUUID(), `reset-password:${token}`, userId, expiresAt],
    );

    const url = `${parsedOrigin.origin}${resetPath}?token=${encodeURIComponent(token)}`;
    await input.onResetLink?.(url, email);

    await client.query("COMMIT");
    return {
      userId,
      email,
      organizationId,
      url,
      expiresAt,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
