import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { Client as PgClient } from "pg";
import { ResilientPool } from "../pool";
import {
  addPerson,
  createPasswordResetLink,
  removePerson,
  resetPersonPassword,
  setPersonRoles,
} from "./server";

const validAuthSchema = /^(?:public|auth_[a-z0-9_]{1,57})$/u;

function assertNotSymbolicLink(targetPath: string, label: string): void {
  const entry = lstatSync(targetPath, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink()) {
    throw new Error(
      `Refusing to write credentials through symbolic link (${label}): ${targetPath}`,
    );
  }
}

function ensureLocalGitignore(localDir: string): void {
  const gitignorePath = path.join(localDir, ".gitignore");
  const existing = lstatSync(gitignorePath, { throwIfNoEntry: false });
  if (!existing) {
    try {
      writeFileSync(gitignorePath, "*\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") {
        throw error;
      }
    }
  }
  const stat = lstatSync(gitignorePath);
  if (stat.isSymbolicLink()) {
    throw new Error(
      `Refusing to write credentials through symbolic link (.local/.gitignore): ${gitignorePath}`,
    );
  }
  if (!stat.isFile()) {
    throw new Error(`Credentials .local/.gitignore must be a regular file: ${gitignorePath}`);
  }
}

function assertGitIgnoredIfInRepo(
  relativeTarget: string,
  realParentDir: string,
  displayPath: string,
): void {
  const check = spawnSync("git", ["check-ignore", "-q", relativeTarget], {
    cwd: realParentDir,
    stdio: "ignore",
  });
  if (check.status === 1) {
    throw new Error(
      `Refusing to write credentials to ${displayPath} because it is not ignored by git. Add '.local/' to .gitignore (or '*' to .local/.gitignore).`,
    );
  }
}

export function encodeEmailForCredentialFilename(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return "user";
  let encoded = "";
  for (const byte of Buffer.from(normalized, "utf8")) {
    const ch = String.fromCharCode(byte);
    if (/^[a-z0-9._@-]$/u.test(ch)) {
      encoded += ch;
    } else {
      encoded += `%${byte.toString(16).padStart(2, "0")}`;
    }
  }
  if (encoded.length > 180) {
    const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 16);
    return `${encoded.slice(0, 140)}-${digest}`;
  }
  return encoded;
}

function defaultOsUsername(): string {
  try {
    return userInfo().username || "";
  } catch {
    return "";
  }
}

function normalizePostgresHost(rawHost: string): string {
  return rawHost
    .split(",")
    .map((segment) => {
      const trimmed = segment.trim();
      if (trimmed.startsWith("/") || trimmed.startsWith("@")) return trimmed;
      return trimmed.replace(/^\[|\]$/gu, "").toLowerCase();
    })
    .join(",");
}

export function encodeDatabaseForCredentialFilename(databaseUrl: string): string {
  const trimmed = databaseUrl.trim();
  const osUser = defaultOsUsername();
  let host = "";
  let port = "5432";
  let rawDb = "postgres";
  if (/^postgres(?:ql)?:\/\//iu.test(trimmed)) {
    try {
      // Uses pg's ConnectionParameters parser without opening a socket, matching
      // ResilientPool's resolution (including postgresql:///db?host=... and
      // defaulting omitted database names to the effective connecting user).
      const client = new PgClient({ connectionString: trimmed });
      host = normalizePostgresHost(client.host || process.env.PGHOST?.trim() || "localhost");
      port = String(client.port || process.env.PGPORT?.trim() || "5432");
      rawDb =
        client.database ||
        client.user ||
        process.env.PGDATABASE?.trim() ||
        process.env.PGUSER?.trim() ||
        osUser ||
        "postgres";
    } catch {
      try {
        const parsed = new URL(trimmed);
        host = normalizePostgresHost(
          parsed.hostname ||
            parsed.searchParams.get("host") ||
            process.env.PGHOST?.trim() ||
            "localhost",
        );
        port = parsed.port || process.env.PGPORT?.trim() || "5432";
        const pathDb = decodeURIComponent(parsed.pathname.replace(/^\/+/u, ""));
        const urlUser = parsed.username ? decodeURIComponent(parsed.username) : "";
        rawDb =
          pathDb ||
          parsed.searchParams.get("dbname") ||
          urlUser ||
          process.env.PGDATABASE?.trim() ||
          process.env.PGUSER?.trim() ||
          osUser ||
          "postgres";
      } catch {
        host = normalizePostgresHost(process.env.PGHOST?.trim() || "localhost");
        port = process.env.PGPORT?.trim() || "5432";
        rawDb =
          process.env.PGDATABASE?.trim() || process.env.PGUSER?.trim() || osUser || "postgres";
      }
    }
  } else {
    const readParam = (name: string): string => {
      const match = new RegExp(`(?:^|\\s)${name}=(?:'([^']*)'|"([^"]*)"|(\\S+))`, "iu").exec(
        trimmed,
      );
      return match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
    };
    const effectiveUser = readParam("user") || process.env.PGUSER?.trim() || osUser || "postgres";
    host = normalizePostgresHost(readParam("host") || process.env.PGHOST?.trim() || "localhost");
    port = readParam("port") || process.env.PGPORT?.trim() || "5432";
    rawDb = readParam("dbname") || process.env.PGDATABASE?.trim() || effectiveUser;
  }
  const safeDb =
    rawDb
      .toLowerCase()
      .replaceAll(/[^a-z0-9._-]+/gu, "_")
      .replaceAll(/^[._-]+|[._-]+$/gu, "")
      .slice(0, 40)
      .replaceAll(/[._-]+$/gu, "") || "db";
  const hash8 = createHash("sha256")
    .update(JSON.stringify([host, port, rawDb]))
    .digest("hex")
    .slice(0, 8);
  return `${safeDb}-${hash8}`;
}

export function writeGeneratedPasswordFile(
  email: string,
  secret: string,
  authSchema: string = "public",
  cwd: string = process.cwd(),
  kind: "password" | "reset-link" = "password",
  databaseUrl?: string,
): string {
  const resolvedSchema = authSchema.trim() || "public";
  if (!validAuthSchema.test(resolvedSchema)) {
    throw new Error(
      "Auth schema must be 'public' or an 'auth_<app>' identifier (lowercase alphanumeric/underscore).",
    );
  }
  const baseDir = path.resolve(cwd);
  // Allow the project directory itself (or its parent mount) to reside under a user/OS symlink,
  // while strictly rejecting symbolic links anywhere beneath cwd (.local, .gitignore, credentials, file).
  const canonicalBaseDir = realpathSync(baseDir);
  if (!statSync(canonicalBaseDir).isDirectory()) {
    throw new Error(`Working directory must be an existing directory: ${baseDir}`);
  }

  const localRoot = path.join(baseDir, ".local");
  assertNotSymbolicLink(localRoot, ".local directory");
  mkdirSync(localRoot, { recursive: true, mode: 0o700 });
  assertNotSymbolicLink(localRoot, ".local directory");
  if (!lstatSync(localRoot).isDirectory()) {
    throw new Error(`Credentials .local path must be a real directory: ${localRoot}`);
  }
  chmodSync(localRoot, 0o700);
  ensureLocalGitignore(localRoot);

  const parentDir = path.join(localRoot, "credentials");
  assertNotSymbolicLink(parentDir, "credentials directory");
  mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  assertNotSymbolicLink(parentDir, "credentials directory");
  if (!lstatSync(parentDir).isDirectory()) {
    throw new Error(`Credentials parent path must be a real directory: ${parentDir}`);
  }
  chmodSync(parentDir, 0o700);

  if (kind !== "password" && kind !== "reset-link") {
    throw new Error("Credential file kind must be 'password' or 'reset-link'.");
  }
  const safeStem = encodeEmailForCredentialFilename(email);
  const dbTag = databaseUrl?.trim() ? encodeDatabaseForCredentialFilename(databaseUrl.trim()) : "";
  const prefix = dbTag ? `${resolvedSchema}--${dbTag}` : resolvedSchema;
  const fileName =
    kind === "reset-link" ? `${prefix}--reset-link--${safeStem}.txt` : `${prefix}--${safeStem}.txt`;
  const targetPath = path.join(parentDir, fileName);
  assertNotSymbolicLink(targetPath, "credential file");
  const existingTarget = lstatSync(targetPath, { throwIfNoEntry: false });
  if (existingTarget?.isDirectory()) {
    throw new Error(`Password file path is a directory: ${targetPath}`);
  }
  const realParentDir = realpathSync(parentDir);
  assertGitIgnoredIfInRepo(path.basename(targetPath), realParentDir, targetPath);

  const tmpPath = path.join(parentDir, `.cred-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmpPath, `${secret}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    chmodSync(tmpPath, 0o600);
    assertNotSymbolicLink(targetPath, "credential file");
    renameSync(tmpPath, targetPath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
  return targetPath;
}

export async function runAuthCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const [group, action, emailArg, ...rest] = argv;
  if (
    !group ||
    group === "--help" ||
    group === "-h" ||
    group !== "people" ||
    (action !== "add" &&
      action !== "set-role" &&
      action !== "remove" &&
      action !== "reset-password" &&
      action !== "reset-link") ||
    !emailArg ||
    emailArg.startsWith("--")
  ) {
    const usage = [
      "Usage:",
      "  arrusted auth people add <email> [--name <name>] [--role <role>]... [--org <orgId>] [--schema <auth_schema>]",
      "  arrusted auth people set-role <email> --role <role> [--role <role>]... [--org <orgId>] [--schema <auth_schema>]",
      "  arrusted auth people reset-password <email> [--org <orgId>] [--schema <auth_schema>]",
      "  arrusted auth people reset-link <email> [--org <orgId>] [--schema <auth_schema>] [--origin <url>] [--reset-path <path>] [--expires <seconds>]",
      "  arrusted auth people remove <email> [--org <orgId>] [--schema <auth_schema>]",
    ].join("\n");
    if (group === "--help" || group === "-h" || !group) {
      console.log(usage);
      return;
    }
    throw new Error(usage);
  }

  let name: string | undefined;
  let organizationId =
    process.env.AUTH_ORGANIZATION_ID?.trim() ||
    process.env.CUSTOMER_ID?.trim() ||
    process.env.APP_CUSTOMER_ID?.trim();
  let authSchema = process.env.AUTH_SCHEMA?.trim() || undefined;
  const roles: string[] = [];
  let originArg: string | undefined;
  let resetPath: string | undefined;
  let expiresInSeconds: number | undefined;

  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i]!;
    if (flag === "--password" || flag === "--password-file") {
      throw new Error(
        `Unknown option: ${flag} ('people add' and 'people reset-password' always write a generated temporary password to .local/credentials/<auth_schema>--<db>--<email>.txt).`,
      );
    }
    const value = rest[i + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for option ${flag}`);
    }
    i += 1;
    if (flag === "--name") name = value;
    else if (flag === "--org") organizationId = value;
    else if (flag === "--schema") authSchema = value;
    else if (flag === "--role") roles.push(value);
    else if (flag === "--origin") originArg = value;
    else if (flag === "--reset-path") resetPath = value;
    else if (flag === "--expires") {
      if (!/^\d+$/u.test(value)) {
        throw new Error("--expires must be an integer number of seconds (60..86400).");
      }
      expiresInSeconds = Number(value);
    } else throw new Error(`Unknown option: ${flag}`);
  }

  if (action !== "add" && name !== undefined) {
    throw new Error("--name is only valid with 'people add'.");
  }
  if (roles.length > 0 && action !== "add" && action !== "set-role") {
    throw new Error("--role is only valid with 'people add' and 'people set-role'.");
  }
  if (action === "set-role" && roles.length === 0) {
    throw new Error("'people set-role' requires at least one --role.");
  }
  if (
    action !== "reset-link" &&
    (originArg !== undefined || resetPath !== undefined || expiresInSeconds !== undefined)
  ) {
    throw new Error(
      "--origin, --reset-path, and --expires are only valid with 'people reset-link'.",
    );
  }
  const origin = originArg ?? (process.env.BETTER_AUTH_URL?.trim() || undefined);
  if (action === "reset-link" && !origin) {
    throw new Error("App origin is required (--origin <url> or BETTER_AUTH_URL).");
  }

  const databaseUrl = process.env.AUTH_DATABASE_URL?.trim() || process.env.APP_DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("AUTH_DATABASE_URL or APP_DATABASE_URL is required.");
  }
  if (!organizationId) {
    throw new Error(
      "Organization ID is required (--org <orgId> or AUTH_ORGANIZATION_ID / CUSTOMER_ID).",
    );
  }

  const pool = new ResilientPool({ connectionString: databaseUrl, max: 1 });
  try {
    if (action === "add") {
      let writtenPath: string | undefined;
      const resolvedSchema = authSchema ?? "public";
      const added = await addPerson({
        database: pool,
        ...(authSchema ? { authSchema } : {}),
        organizationId,
        email: emailArg,
        ...(name ? { name } : {}),
        ...(roles.length > 0 ? { roles } : {}),
        onGeneratedPassword: (generatedPassword, resolvedEmail) => {
          writtenPath = writeGeneratedPasswordFile(
            resolvedEmail,
            generatedPassword,
            resolvedSchema,
            process.cwd(),
            "password",
            databaseUrl,
          );
        },
      });
      if (writtenPath) {
        console.log(
          `Added ${added.email} (${added.userId}) to ${added.organizationId}. Temporary password written to ${writtenPath}`,
        );
      } else if (added.createdMembership) {
        console.log(`Added ${added.email} (${added.userId}) to ${added.organizationId}.`);
      } else {
        console.log(
          `Already a member: ${added.email} (${added.userId}) in ${added.organizationId} (password unchanged).`,
        );
      }
      return;
    }
    if (action === "set-role") {
      const updated = await setPersonRoles({
        database: pool,
        ...(authSchema ? { authSchema } : {}),
        organizationId,
        email: emailArg,
        roles,
      });
      console.log(
        `Set data roles for ${updated.email} in ${updated.organizationId} to ${updated.roles.join(", ")}.`,
      );
      return;
    }
    if (action === "reset-password") {
      let writtenPath: string | undefined;
      const resolvedSchema = authSchema ?? "public";
      const reset = await resetPersonPassword({
        database: pool,
        ...(authSchema ? { authSchema } : {}),
        organizationId,
        email: emailArg,
        onGeneratedPassword: (generatedPassword, resolvedEmail) => {
          writtenPath = writeGeneratedPasswordFile(
            resolvedEmail,
            generatedPassword,
            resolvedSchema,
            process.cwd(),
            "password",
            databaseUrl,
          );
        },
      });
      console.log(
        `Reset password for ${reset.email} (${reset.userId}) in ${reset.organizationId}. Temporary password written to ${writtenPath}`,
      );
      return;
    }
    if (action === "reset-link") {
      let writtenPath: string | undefined;
      const resolvedSchema = authSchema ?? "public";
      const issued = await createPasswordResetLink({
        database: pool,
        ...(authSchema ? { authSchema } : {}),
        organizationId,
        email: emailArg,
        origin: origin!,
        ...(resetPath ? { resetPath } : {}),
        ...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
        onResetLink: (resetUrl, resolvedEmail) => {
          writtenPath = writeGeneratedPasswordFile(
            resolvedEmail,
            resetUrl,
            resolvedSchema,
            process.cwd(),
            "reset-link",
            databaseUrl,
          );
        },
      });
      console.log(
        `Created one-time password reset link for ${issued.email} (${issued.userId}) in ${issued.organizationId} (expires ${issued.expiresAt.toISOString()}). Link written to ${writtenPath}`,
      );
      return;
    }
    const removed = await removePerson({
      database: pool,
      ...(authSchema ? { authSchema } : {}),
      organizationId,
      email: emailArg,
    });
    console.log(
      removed.removed
        ? `Removed ${emailArg} (${removed.userId}) from ${organizationId}.`
        : `No active membership found for ${emailArg} in ${organizationId}.`,
    );
  } finally {
    await pool.end();
  }
}
