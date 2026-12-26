import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, type PoolClient } from "pg";
import {
  installGeneratedAppRuntime,
  createGeneratedAppRuntime,
} from "../../../generated-app-runtime/server";
import {
  resolveBuildMetadataPath,
  resolvePlatformCliBinary,
} from "../../../generated-app-runtime/compile-schema";
import { buildWorkspaceSchemaCompiler } from "../../../generated-app-runtime/compiler-executable";
import { createDataClient, type DataDefinition } from "../../../generated-app-runtime/data";
import { verifyCheckedRelease } from "../../../generated-app-runtime/release-verification";
import {
  assertProtectedConnection,
  verifyDatabaseConnection,
  verifyRuntimeRolePrivileges,
  type DatabaseTarget,
} from "./database-target";
import {
  type RestorePoints,
  type RestorePoint,
  restorePointsFromEnvironment,
} from "./restore-points";

import { installedLedger } from "./installed-ledger";
import { migrationLock } from "./migration-lock";
export { migrationLock } from "./migration-lock";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(moduleDir, "../../../..");
const isMonorepoCheckout =
  existsSync(path.join(root, "Cargo.toml")) &&
  existsSync(path.join(root, "packages/arrusted/arrusted/package.json"));

function resolveMigrateAsset(bundledName: string, repoRelativePath: string): string {
  if (isMonorepoCheckout) {
    const repoPath = path.join(root, repoRelativePath);
    if (existsSync(repoPath)) return repoPath;
  }
  const bundled = path.resolve(moduleDir, "../assets", bundledName);
  if (existsSync(bundled)) return bundled;
  return path.join(root, repoRelativePath);
}

function defaultReleaseDirectory(): string {
  return isMonorepoCheckout
    ? path.join(root, "app/.generated/release")
    : path.resolve(process.cwd(), ".generated/release");
}

function defaultRestorePointsDirectory(): string {
  return isMonorepoCheckout
    ? path.join(root, "app/.local/restore-points")
    : path.resolve(process.cwd(), ".local/restore-points");
}
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const lockSQL = "select pg_try_advisory_lock(hashtextextended($1, 0)) as acquired";
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
const validAuthSchema = /^(?:public|auth_[a-z0-9_]{1,57})$/;
const validIdentifier = /^[a-z][a-z0-9_]{0,62}$/;

type AuthorizationPolicyShape = {
  roles?: Array<{ id: string }>;
  grants?: Array<{
    role: string;
    model: string;
    operations?: string[];
    read_fields?: string[];
  }>;
};
type NonHumanActorEntry = {
  id?: unknown;
  label?: unknown;
  role?: unknown;
  source_kind?: unknown;
};
type DeclaredNonHumanActor = {
  id: string;
  role: string;
  actorKind: "agent" | "service";
};
type Artifact = {
  schema: {
    app_id: string;
    customer_id: string;
    version: string;
    models: unknown[];
    authorization?: AuthorizationPolicyShape;
  };
  client?: {
    id?: string;
    label?: string;
    agents?: unknown;
    connectors?: unknown;
  };
  extras?: {
    authorization_policy?: AuthorizationPolicyShape;
  };
};
function artifactPolicy(artifact: Artifact): AuthorizationPolicyShape | undefined {
  return artifact.extras?.authorization_policy ?? artifact.schema.authorization;
}
function declaredNonHumanActors(
  artifact: Artifact | undefined,
  defaultRole: string,
): DeclaredNonHumanActor[] {
  if (!artifact?.client) return [];
  const declared: DeclaredNonHumanActor[] = [];
  const seen = new Set<string>();
  const sections: Array<{
    key: "agents" | "connectors";
    entries: unknown;
    actorKind: "agent" | "service";
  }> = [
    { key: "agents", entries: artifact.client.agents, actorKind: "agent" },
    { key: "connectors", entries: artifact.client.connectors, actorKind: "service" },
  ];
  for (const section of sections) {
    if (!Array.isArray(section.entries)) continue;
    for (const raw of section.entries as NonHumanActorEntry[]) {
      const id = typeof raw?.id === "string" ? raw.id.trim() : "";
      if (!id) {
        throw new Error(`Declared ${section.key} entry is missing a non-empty id.`);
      }
      if (seen.has(id)) {
        throw new Error(`Duplicate non-human actor id '${id}' across agents and connectors.`);
      }
      seen.add(id);
      const role =
        typeof raw?.role === "string" && raw.role.trim().length > 0 ? raw.role.trim() : defaultRole;
      declared.push({ id, role, actorKind: section.actorKind });
    }
  }
  return declared;
}
export type AppliedSchema = {
  id: string;
  artifact: string;
  schema: Artifact["schema"];
  schema_hash: string;
  release_hash: string;
  auth_hash: string;
  source_commit: string;
  source_dirty: boolean;
  restore_point: RestorePoint;
  applied_at: string;
};
export type MigrationInput = {
  /** Defaults to Better Auth. In app mode the operator maintains human memberships. */
  identity?: "better-auth" | "app";
  databaseUrl: string;
  releaseDirectory?: string;
  restorePoints?: RestorePoints;
  sourceCommit?: string;
  sourceDirty?: boolean;
  /** Restricted runtime logins; optional passwords provision missing SQL roles. */
  runtimeRole?: string;
  authRole?: string;
  /** PostgreSQL schema owning Better Auth tables for this app (default: 'public', or 'auth_<app>'). */
  authSchema?: string;
  /** CUE authorization role granted to human members of this app (default: 'member'). */
  kernelRole?: string;
  /** Optional explicit path to schema-compiler binary when not bundled next to releaseDirectory. */
  compilerBinary?: string;
  /** Explicit opt-in required before archiving/retiring existing models, fields, enum options, custom fields, or change types. */
  allowRetire?: boolean;
  /** Required on undo() to confirm that newer data may be lost. */
  acceptDataLoss?: boolean;
  /** Required on undo() when multiple app auth schemas share the database. */
  force?: boolean;
  runtimeLogins?: { role: string; password: string }[];
};

function normalizeAuthSchema(authSchema?: string): string {
  const resolved = authSchema ?? "public";
  if (!validAuthSchema.test(resolved)) {
    throw new Error(
      "Invalid authSchema: expected 'public' or an 'auth_<app>' identifier (lowercase alphanumeric/underscore).",
    );
  }
  return resolved;
}

function decodeTriggerArgs(hex: string): string[] {
  const buf = Buffer.from(hex, "hex");
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0) {
      parts.push(buf.subarray(start, i).toString("utf8"));
      start = i + 1;
    }
  }
  return parts;
}

export function normalizeKernelRole(
  kernelRole: string | undefined,
  artifact: Artifact,
  hasRuntimeRole: boolean,
  options?: { installedDefaultRole?: string; allowSingleRoleInference?: boolean },
): string {
  const declaredRoles = artifactPolicy(artifact)?.roles;
  const singleDeclaredRole =
    kernelRole === undefined &&
    options?.allowSingleRoleInference !== false &&
    Array.isArray(declaredRoles) &&
    declaredRoles.length === 1 &&
    typeof declaredRoles[0]?.id === "string"
      ? declaredRoles[0].id
      : undefined;
  const installedDefaultRole = options?.installedDefaultRole;
  const inferredRole =
    installedDefaultRole === undefined || installedDefaultRole === singleDeclaredRole
      ? singleDeclaredRole
      : undefined;
  const resolved = kernelRole ?? inferredRole ?? installedDefaultRole ?? "member";
  if (!validIdentifier.test(resolved)) {
    throw new Error("Invalid kernelRole identifier.");
  }
  if (
    (kernelRole !== undefined || hasRuntimeRole) &&
    Array.isArray(declaredRoles) &&
    declaredRoles.length > 0 &&
    !declaredRoles.some((r) => r.id === resolved)
  ) {
    throw new Error(
      `CUE authorization policy does not declare role '${resolved}'. Specify kernelRole (APP_KERNEL_ROLE) matching authorization.roles before migrating.`,
    );
  }
  return resolved;
}

function resolveMigrationCompiler(
  builtRelease: string,
  snapshot: string,
  expectedSqlManifestChecksum: string | undefined,
  buildCompilerBinaryHash?: string,
  explicitCompilerBinary?: string,
): { executable: string; prefixArgs: string[]; cwd: string } {
  // Legacy/synthetic pinned builds explicitly declare compilerBinaryHash in build.json.
  // Portable compileSchema() builds omit compilerBinaryHash and NEVER trust an unpinned ../schema-compiler file.
  if (buildCompilerBinaryHash) {
    const stagedAdjacent = path.join(builtRelease, "../schema-compiler");
    if (!existsSync(stagedAdjacent)) {
      throw new Error("The migration compiler differs from the build. Rebuild before migrating.");
    }
    const compiler = path.join(snapshot, "schema-compiler");
    cpSync(stagedAdjacent, compiler);
    if (hash(readFileSync(compiler)) !== buildCompilerBinaryHash) {
      throw new Error("The migration compiler differs from the build. Rebuild before migrating.");
    }
    return { executable: compiler, prefixArgs: [], cwd: root };
  }
  const explicit = explicitCompilerBinary ?? process.env.ARRUSTED_SCHEMA_COMPILER_BIN?.trim();
  let resolved: { executable: string; prefixArgs: string[]; cwd: string };
  if (explicit) {
    const full = path.resolve(explicit);
    if (!existsSync(full)) {
      throw new Error(`Configured migration compiler does not exist: ${full}`);
    }
    resolved = { executable: full, prefixArgs: [], cwd: root };
  } else {
    const platformCompiler = resolvePlatformCliBinary("schema-compiler");
    const debugBin = path.join(root, "target/debug/schema-compiler");
    if (platformCompiler) {
      resolved = { executable: platformCompiler, prefixArgs: [], cwd: process.cwd() };
    } else if (
      isMonorepoCheckout &&
      (process.env.CARGO_TARGET_DIR || process.env.CARGO_BUILD_TARGET)
    ) {
      resolved = {
        executable: buildWorkspaceSchemaCompiler(root, process.env),
        prefixArgs: [],
        cwd: root,
      };
    } else if (isMonorepoCheckout && existsSync(debugBin)) {
      resolved = { executable: debugBin, prefixArgs: [], cwd: root };
    } else if (isMonorepoCheckout) {
      resolved = {
        executable: "cargo",
        prefixArgs: ["run", "--quiet", "-p", "schema-compiler", "--"],
        cwd: root,
      };
    } else {
      resolved = { executable: "schema-compiler", prefixArgs: [], cwd: process.cwd() };
    }
  }
  // Portable cross-platform verification: prove the target host's schema-compiler emits the exact
  // SQL manifest checksum recorded in release-manifest.json before planning any transition.
  if (!expectedSqlManifestChecksum) {
    throw new Error("Release manifest is missing installer.expected_hash.");
  }
  let emittedChecksum: string | undefined;
  try {
    const sqlManifestOut = execFileSync(
      resolved.executable,
      [
        ...resolved.prefixArgs,
        "--sql-manifest",
        "--compiled-artifact",
        path.join(snapshot, "release", "app-artifact.json"),
      ],
      { cwd: resolved.cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    emittedChecksum = (JSON.parse(sqlManifestOut) as { checksum?: string }).checksum;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      const platformKey = `${process.platform}-${process.arch}`;
      const supportedPrebuilt = platformKey === "darwin-arm64" || platformKey === "linux-x64";
      throw new Error(
        supportedPrebuilt
          ? `Could not find the prebuilt @arrusted/cli-${platformKey} binary (check that optional dependencies were installed, or set ARRUSTED_SCHEMA_COMPILER_BIN / install schema-compiler on PATH).`
          : `No prebuilt @arrusted/cli-${platformKey} binary is available for ${platformKey} (supported in 0.1: darwin-arm64, linux-x64). Set ARRUSTED_SCHEMA_COMPILER_BIN to a local schema-compiler binary or install schema-compiler on PATH.`,
        { cause: error },
      );
    }
    throw new Error("The migration compiler differs from the build. Rebuild before migrating.", {
      cause: error,
    });
  }
  if (emittedChecksum !== expectedSqlManifestChecksum) {
    throw new Error("The migration compiler differs from the build. Rebuild before migrating.");
  }
  return resolved;
}

function normalizeEndpointHost(hostname: string): string {
  return hostname.toLowerCase().replace(/-pooler(?=\.)/u, "");
}

function validatePostgresUrlCommon(
  url: URL,
  label: string,
  options: { allowPooler: boolean },
): { local: boolean; database: string; role: string; password: string } {
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error(`${label} must use the postgres:// or postgresql:// protocol.`);
  }
  if (!url.hostname) {
    throw new Error(`${label} is missing a PostgreSQL hostname.`);
  }
  if (!options.allowPooler && url.hostname.includes("-pooler.")) {
    throw new Error(
      `${label} must use a direct PostgreSQL host (without '-pooler'), not '${url.hostname}'. Use the '-pooler' URL for APP_DATABASE_URL and AUTH_DATABASE_URL instead.`,
    );
  }
  if (url.hash) {
    throw new Error(`${label} must not contain a URL fragment ('#...').`);
  }
  let database: string;
  let role: string;
  let password: string;
  try {
    database = decodeURIComponent(url.pathname.slice(1));
    role = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    throw new Error(
      `${label} contains malformed percent-encoding in credentials or database name.`,
    );
  }
  if (!database || !role) {
    throw new Error(`${label} must include both a PostgreSQL login username and database name.`);
  }
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (local) url.hostname = "127.0.0.1";
  if (!url.searchParams.has("sslmode")) {
    url.searchParams.set("sslmode", local ? "disable" : "verify-full");
  }
  const unsupportedKey = [...url.searchParams.keys()].find(
    (key) => !["sslmode", "channel_binding"].includes(key),
  );
  if (unsupportedKey) {
    throw new Error(
      `${label} contains unsupported query parameter '${unsupportedKey}'; only 'sslmode' and 'channel_binding=require' are supported.`,
    );
  }
  if (url.searchParams.getAll("sslmode").length !== 1) {
    throw new Error(`${label} must not specify multiple 'sslmode' parameters.`);
  }
  if (url.searchParams.getAll("channel_binding").length > 1) {
    throw new Error(`${label} must not specify multiple 'channel_binding' parameters.`);
  }
  if (
    url.searchParams.has("channel_binding") &&
    url.searchParams.get("channel_binding") !== "require"
  ) {
    throw new Error(`${label} 'channel_binding' must be 'require' when specified.`);
  }
  let sslmode = url.searchParams.get("sslmode");
  if (local) {
    if (sslmode !== "disable") {
      throw new Error(
        `${label} targets localhost and must use sslmode=disable (received sslmode=${sslmode}).`,
      );
    }
  } else {
    // Hosted providers like Neon default to ?sslmode=require; upgrade strictly to verify-full.
    if (sslmode === "require") {
      url.searchParams.set("sslmode", "verify-full");
      sslmode = "verify-full";
    }
    if (sslmode !== "verify-full") {
      throw new Error(
        `${label} for '${url.hostname}' uses sslmode=${sslmode}; remote connections require sslmode=verify-full.`,
      );
    }
  }
  return { local, database, role, password };
}

export function connectionTarget(databaseUrl: string): { url: string; resource: DatabaseTarget } {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error("MIGRATION_DATABASE_URL is not a valid PostgreSQL URL.");
  }
  const { local, database, role } = validatePostgresUrlCommon(url, "MIGRATION_DATABASE_URL", {
    allowPooler: false,
  });
  const resource: DatabaseTarget = {
    environment: local ? "local" : "production",
    hostname: url.hostname,
    port: Number(url.port || 5432),
    database,
    schema: "public",
    migratorRole: role,
    runtimeRole: "unused_runtime",
  };
  assertProtectedConnection(url.toString(), resource, "migrator");
  return { url: url.toString(), resource };
}

function parseRuntimeConnection(
  databaseUrl: string,
  label: string = "APP_DATABASE_URL",
): {
  url: string;
  hostname: string;
  endpointHost: string;
  port: number;
  database: string;
  role: string;
  password: string;
  local: boolean;
} {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error(`${label} is not a valid PostgreSQL URL.`);
  }
  const { local, database, role, password } = validatePostgresUrlCommon(url, label, {
    allowPooler: true,
  });
  return {
    url: url.toString(),
    hostname: url.hostname,
    endpointHost: normalizeEndpointHost(url.hostname),
    port: Number(url.port || 5432),
    database,
    role,
    password,
    local,
  };
}

/** Validate and normalize a runtime URL (including Neon -pooler endpoints) against the owner databaseUrl. */
export function validateMatchingRuntimeDatabaseUrl(
  databaseUrl: string,
  runtimeDatabaseUrl: string,
): string {
  const { resource } = connectionTarget(databaseUrl);
  const parsed = parseRuntimeConnection(runtimeDatabaseUrl, "APP_DATABASE_URL");
  if (
    parsed.local !== (resource.environment === "local") ||
    parsed.endpointHost !== normalizeEndpointHost(resource.hostname) ||
    parsed.port !== resource.port ||
    parsed.database !== resource.database
  ) {
    throw new Error(
      "APP_DATABASE_URL must target the same PostgreSQL database and endpoint as MIGRATION_DATABASE_URL.",
    );
  }
  return parsed.url;
}

export function identityMode(value: string | undefined) {
  if (value === undefined || value === "better-auth") return "better-auth";
  if (value === "app") return "app";
  throw new Error("Invalid identity mode. Set ARRUSTED_IDENTITY to better-auth or app.");
}

/** Bind configured runtime URLs (including Neon -pooler endpoints) to the same target before selecting their login names. */
export function runtimeRoles(
  databaseUrl: string,
  appUrl?: string,
  authUrl?: string,
  identity?: MigrationInput["identity"],
): Pick<MigrationInput, "runtimeRole" | "authRole" | "runtimeLogins"> {
  const { resource } = connectionTarget(databaseUrl);
  const migratorEndpointHost = normalizeEndpointHost(resource.hostname);
  const parseMatchingRole = (value: string, label: string) => {
    const parsed = parseRuntimeConnection(value, label);
    if (
      parsed.local !== (resource.environment === "local") ||
      parsed.endpointHost !== migratorEndpointHost ||
      parsed.port !== resource.port ||
      parsed.database !== resource.database
    ) {
      throw new Error(
        `${label} must target the same PostgreSQL database and endpoint as MIGRATION_DATABASE_URL.`,
      );
    }
    if (parsed.role === resource.migratorRole)
      throw new Error("The application must use a separate unprivileged database login.");
    return parsed;
  };
  const appParsed = appUrl ? parseMatchingRole(appUrl, "APP_DATABASE_URL") : undefined;
  const appManaged = identityMode(identity) === "app";
  if (appManaged && authUrl)
    throw new Error("Remove AUTH_DATABASE_URL when ARRUSTED_IDENTITY=app.");
  const authParsed = appManaged
    ? undefined
    : authUrl
      ? parseMatchingRole(authUrl, "AUTH_DATABASE_URL")
      : appParsed;
  const seenLogins = new Map<string, string>();
  for (const candidate of [appParsed, authParsed]) {
    if (!candidate) continue;
    const prev = seenLogins.get(candidate.role);
    if (prev !== undefined && prev !== candidate.password) {
      throw new Error(
        `Conflicting passwords configured for database login '${candidate.role}' across runtime URLs.`,
      );
    }
    seenLogins.set(candidate.role, candidate.password);
  }
  return {
    ...(appParsed ? { runtimeRole: appParsed.role } : {}),
    ...(authParsed ? { authRole: authParsed.role } : {}),
    runtimeLogins: [...seenLogins.entries()].map(([role, password]) => ({ role, password })),
  };
}

/** Shared by the installed CLI and the repository migration script. */
export function migrationSettings(
  databaseUrl: string,
  appUrl: string,
): Omit<MigrationInput, "databaseUrl"> {
  const identity = identityMode(process.env.ARRUSTED_IDENTITY?.trim());
  const authSchema = process.env.AUTH_SCHEMA?.trim() || undefined;
  const kernelRole = process.env.APP_KERNEL_ROLE?.trim() || undefined;
  return {
    identity,
    ...runtimeRoles(databaseUrl, appUrl, process.env.AUTH_DATABASE_URL?.trim(), identity),
    ...(authSchema ? { authSchema } : {}),
    ...(kernelRole ? { kernelRole } : {}),
  };
}

// The installer uses pg_has_role(..., 'SET') and activity reads use pg_input_is_valid.
export function assertSupportedPostgres(versionNum: number): void {
  if (!Number.isInteger(versionNum))
    throw new Error("Could not determine the PostgreSQL server version.");
  const major = Math.floor(versionNum / 10000);
  if (major < 16) {
    throw new Error(
      `PostgreSQL 16 or newer is required (connected to PostgreSQL ${major}). Upgrade PostgreSQL before running arrusted migrate.`,
    );
  }
}

async function locked<T>(
  input: MigrationInput,
  run: (client: PoolClient, url: string) => Promise<T>,
): Promise<T> {
  const { url, resource } = connectionTarget(input.databaseUrl);
  const pool = new Pool({ connectionString: url, max: 1 });
  pool.on("error", () => {});
  const client = await pool.connect();
  let clientError: Error | undefined;
  client.on("error", (err) => {
    clientError = err;
  });
  try {
    const versionRow = (
      await client.query<{ server_version_num: string }>("show server_version_num")
    ).rows[0];
    assertSupportedPostgres(Number(versionRow?.server_version_num));
    await verifyDatabaseConnection(client, resource, "migrator");
    if (!(await client.query(lockSQL, [migrationLock])).rows[0]?.acquired)
      throw new Error("Another migration or undo is running. Wait for it to finish, then retry.");
    return await run(client, url);
  } finally {
    let unlockError: Error | undefined;
    if (!clientError) {
      await client
        .query("select pg_advisory_unlock(hashtextextended($1, 0))", [migrationLock])
        .catch((err: unknown) => {
          unlockError = err instanceof Error ? err : new Error(String(err));
        });
    }
    client.release(clientError ?? unlockError);
    await pool.end().catch(() => {});
  }
}

async function records(
  client: PoolClient,
  ledger: Awaited<ReturnType<typeof installedLedger>>,
): Promise<AppliedSchema[]> {
  if (!ledger) return [];
  const result = await client.query<AppliedSchema>(
    `select * from public.${ledger} order by applied_at, id`,
  );
  for (const row of result.rows) {
    if (hash(JSON.stringify(row.schema)) !== row.schema_hash)
      throw new Error(
        "The recorded schema checksum is invalid. Restore the database before migrating.",
      );
    const artifact = JSON.parse(row.artifact) as Artifact;
    // jsonb orders keys itself. Compare through PostgreSQL, not JS property insertion order.
    if (
      !(
        await client.query("select $1::jsonb = $2::jsonb as equal", [
          JSON.stringify(artifact.schema),
          JSON.stringify(row.schema),
        ])
      ).rows[0]?.equal
    )
      throw new Error("The recorded compiler artifact disagrees with the applied schema.");
  }
  return result.rows;
}

async function validateApplied(
  client: PoolClient,
  previous: Pick<AppliedSchema, "schema"> | undefined,
): Promise<void> {
  const exists = (await client.query("select to_regclass('public.schema_revision') as table"))
    .rows[0]?.table;
  if (!previous) {
    if (exists)
      throw new Error(
        "This database has a kernel schema but no applied-schema record. Refusing to guess its history.",
      );
    return;
  }
  if (!exists)
    throw new Error("The applied-schema record exists but the kernel schema is missing.");
  const active = (
    await client.query(
      "select version, schema_hash from schema_revision where app_id=$1 and customer_id=$2 and activated_at is not null",
      [previous.schema.app_id, previous.schema.customer_id],
    )
  ).rows;
  if (active.length !== 1 || active[0]?.version !== previous.schema.version)
    throw new Error("The database active schema disagrees with its applied-schema record.");
  await kernel(client, "kernel_validate_materialized_schema_revision", {
    schema: previous.schema,
    expected_schema_hash: active[0].schema_hash,
  });
}

async function kernel(client: PoolClient, operation: string, request: unknown): Promise<unknown> {
  const result = (
    await client.query(`select ${operation}($1::jsonb) as result`, [JSON.stringify(request)])
  ).rows[0]?.result;
  if (!result?.ok) throw new Error(`${operation}: ${JSON.stringify(result?.error)}`);
  return result.data;
}

type RetiredElementSummary = {
  kind?: string;
  model?: string | null;
  field?: string | null;
  element?: string;
};

function transition(
  release: string,
  applied: AppliedSchema[],
  compiler: { executable: string; prefixArgs: string[]; cwd: string },
  allowRetire = false,
): unknown {
  const directory = mkdtempSync(path.join(tmpdir(), "autograph-plan-"));
  try {
    const predecessors = applied
      .map((row, index) => {
        const file = path.join(directory, `${index}.json`);
        writeFileSync(file, row.artifact);
        return ["--previous-compiled-artifact", file];
      })
      .flat();
    const candidateArtifact = path.join(release, "app-artifact.json");
    let contract: unknown;
    let retirements: RetiredElementSummary[] = [];
    try {
      const args = ["--compiled-artifact", candidateArtifact, ...predecessors];
      contract = JSON.parse(
        execFileSync(
          compiler.executable,
          [...compiler.prefixArgs, "--schema-transition-contract", ...args],
          {
            cwd: compiler.cwd,
            encoding: "utf8",
            maxBuffer: 64 * 1024 * 1024,
          },
        ),
      );
      if (applied.length > 0 && !allowRetire) {
        const latestFile = path.join(directory, `${applied.length - 1}.json`);
        const plan = JSON.parse(
          execFileSync(
            compiler.executable,
            [
              ...compiler.prefixArgs,
              "--sql-transition-plan",
              "--compiled-artifact",
              candidateArtifact,
              "--previous-compiled-artifact",
              latestFile,
            ],
            {
              cwd: compiler.cwd,
              encoding: "utf8",
              maxBuffer: 64 * 1024 * 1024,
            },
          ),
        ) as { retirements?: RetiredElementSummary[] };
        retirements = plan.retirements ?? [];
      }
    } catch (error) {
      const message = (error as { stderr?: Buffer }).stderr?.toString().trim();
      throw new Error(message || "Could not compile the migration plan.", { cause: error });
    }
    if (retirements.length > 0) {
      const summary = retirements
        .map((item) =>
          item.model && item.field && item.element && item.element !== item.field
            ? `${item.model}.${item.field}.${item.element}`
            : item.model && item.field
              ? `${item.model}.${item.field}`
              : (item.model ?? item.element ?? "unknown"),
        )
        .join(", ");
      throw new Error(
        `Refusing to archive existing schema elements (${summary}) without --allow-retire. Pull the latest schema/*.cue before migrating, or pass --allow-retire if archival is intentional.`,
      );
    }
    return contract;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// Existing rows store the digest of the installed Better Auth schema. A distinct
// stable marker prevents a retry with different settings from adopting that database.
const appIdentityHash = hash("arrusted:app-managed-identity:v1");
const authSQL = () =>
  readFileSync(resolveMigrateAsset("schema.sql", "packages/auth/schema.sql"), "utf8");

// Auth outlives the app ledger on undo. Its owned table (and auth_* namespace when isolated)
// keeps the installed package checksum even when an app migration is undone.
async function validateAuth(
  client: PoolClient,
  authHash: string,
  authSchema: string,
  legacy: boolean,
) {
  const expected = `${legacy ? "autograph" : "arrusted"}:auth-schema:${authHash}`;
  if (authSchema === "public") {
    const table = (
      await client.query(`select obj_description(to_regclass('public.user'), 'pg_class') as marker,
      to_regclass('public.user') is not null as exists`)
    ).rows[0];
    if (!table.exists) return false;
    if (table.marker !== expected)
      throw new Error(
        `The retained Auth schema "${authSchema}" is unknown or changed. An Auth upgrade plan is required. This migration has not changed the database.`,
      );
    return true;
  }
  const state = (
    await client.query(
      `select n.oid is not null as schema_exists,
              obj_description(n.oid, 'pg_namespace') as schema_marker,
              to_regclass(format('%I."user"', $1::text)) is not null as table_exists,
              obj_description(to_regclass(format('%I."user"', $1::text)), 'pg_class') as table_marker
         from (select 1) dummy
         left join pg_namespace n on n.nspname = $1`,
      [authSchema],
    )
  ).rows[0];
  if (!state.schema_exists && !state.table_exists) return false;
  if (!state.table_exists || state.schema_marker !== expected || state.table_marker !== expected) {
    throw new Error(
      `The retained Auth schema "${authSchema}" is unknown or changed. An Auth upgrade plan is required. This migration has not changed the database.`,
    );
  }
  return true;
}

async function ensureAndMarkAuth(
  client: PoolClient,
  authSchema: string,
  auth: string,
  authHash: string,
  authExists: boolean,
) {
  if (!authExists) {
    if (authSchema === "public") {
      await client.query(auth);
    } else {
      await client.query(
        `create schema ${quote(authSchema)}; revoke all on schema ${quote(authSchema)} from public`,
      );
      const prev = (await client.query("select current_setting('search_path') as sp")).rows[0].sp;
      await client.query("select set_config('search_path', $1, true)", [
        `${quote(authSchema)}, pg_catalog`,
      ]);
      await client.query(auth);
      await client.query("select set_config('search_path', $1, true)", [prev]);
    }
  }
  await markAuth(client, authSchema, authHash);
}

async function markAuth(client: PoolClient, authSchema: string, authHash: string) {
  // SHA-256 is generated here, never supplied as SQL by the caller.
  if (authSchema !== "public") {
    await client.query(
      `comment on schema ${quote(authSchema)} is 'arrusted:auth-schema:${authHash}'`,
    );
  }
  await client.query(
    `comment on table ${quote(authSchema)}."user" is 'arrusted:auth-schema:${authHash}'`,
  );
}

// The restore point has already captured the previous names. Rename in the
// installation transaction so a rejected release also rolls back the cutover.
async function upgradeInstalledNames(client: PoolClient, authHash?: string) {
  await client.query(`alter table public.autograph_applied_schema rename to kernel_applied_schema;
    alter index if exists public.autograph_applied_schema_pkey rename to kernel_applied_schema_pkey`);
  if (!authHash) return;

  // A database can have several marked Auth schemas sharing one projection
  // function. Retain trigger arguments, object identities and existing grants.
  const { rows } = await client.query<{ schema_name: string }>(
    `select n.nspname as schema_name
       from pg_namespace n left join pg_class u on u.relnamespace=n.oid and u.relname='user'
      where (n.nspname='public' or n.nspname ~ '^auth_[a-z0-9_]{1,57}$')
        and (obj_description(u.oid, 'pg_class') ~ '^(autograph|arrusted):auth-schema:'
          or obj_description(n.oid, 'pg_namespace') ~ '^(autograph|arrusted):auth-schema:'
          or exists (
            select 1 from pg_trigger t join pg_class m on m.oid = t.tgrelid
            where m.relnamespace = n.oid and m.relname = 'member' and not t.tgisinternal
              and t.tgname in ('autograph_member_kernel','arrusted_member_sync')
          ))`,
  );
  const functions = await client.query(
    `select to_regprocedure('public.autograph_sync_member()') as legacy,
            to_regprocedure('public.arrusted_sync_member()') as current`,
  );
  if (functions.rows[0].current)
    throw new Error("Unexpected Arrusted membership function alongside the legacy ledger.");
  if (functions.rows[0].legacy)
    await client.query(
      "alter function public.autograph_sync_member() rename to arrusted_sync_member",
    );
  for (const { schema_name: schema } of rows) {
    if (!(await validateAuth(client, authHash, schema, true)))
      throw new Error(`Missing Auth user table for membership binding in '${schema}'.`);
    const identifier = quote(schema);
    // The trigger and unique index are optional until the runtime is bound.
    const { rows: triggers } = await client.query(
      `select t.tgname from pg_trigger t
       where t.tgrelid=to_regclass(format('%I.member',$1::text))
         and t.tgname in ('autograph_member_kernel','arrusted_member_sync') and not t.tgisinternal`,
      [schema],
    );
    if (triggers.some((row) => row.tgname === "arrusted_member_sync"))
      throw new Error(`Unexpected Arrusted membership trigger in Auth schema '${schema}'.`);
    if (triggers.length)
      await client.query(
        `alter trigger autograph_member_kernel on ${identifier}.member rename to arrusted_member_sync`,
      );
    await client.query(
      `alter index if exists ${identifier}.autograph_member_identity rename to arrusted_member_identity`,
    );
    await markAuth(client, schema, authHash);
  }
}

export async function migrate(
  input: MigrationInput,
): Promise<{ applied: boolean; schemaHash: string }> {
  const { applied, schemaHash } = await migrateInternal(input);
  return { applied, schemaHash };
}

async function migrateInternal(
  input: MigrationInput,
): Promise<{ applied: boolean; schemaHash: string; kernelRole: string }> {
  const appManaged = identityMode(input.identity) === "app";
  if (appManaged && (input.authRole !== undefined || input.authSchema !== undefined))
    throw new Error(
      "App-managed identity cannot use authRole or authSchema. Remove AUTH_DATABASE_URL and AUTH_SCHEMA.",
    );
  const authSchema = appManaged ? undefined : normalizeAuthSchema(input.authSchema);
  const builtRelease = input.releaseDirectory ?? defaultReleaseDirectory();
  const snapshot = mkdtempSync(path.join(tmpdir(), "autograph-migrate-"));
  const release = path.join(snapshot, "release");
  try {
    cpSync(builtRelease, release, { recursive: true });
    const manifest = verifyCheckedRelease(release, undefined, { requireSqlAssets: true });
    const dedicatedBuildMetadata = resolveBuildMetadataPath(builtRelease);
    const legacySharedBuildMetadata = path.join(builtRelease, "../build.json");
    const buildMetadataPath = existsSync(dedicatedBuildMetadata)
      ? dedicatedBuildMetadata
      : legacySharedBuildMetadata;
    const build = JSON.parse(readFileSync(buildMetadataPath, "utf8")) as {
      sourceCommit: string;
      sourceDirty: boolean;
      buildHash?: string;
      compilerBinaryHash?: string;
      releaseHash: string;
    };
    const rawReleaseManifest = JSON.parse(
      readFileSync(path.join(release, "release-manifest.json"), "utf8"),
    ) as { installer?: { expected_hash?: string } };
    const compiler = resolveMigrationCompiler(
      builtRelease,
      snapshot,
      rawReleaseManifest.installer?.expected_hash,
      build.compilerBinaryHash,
      input.compilerBinary,
    );
    const sourceCommit = input.sourceCommit ?? build.sourceCommit;
    if (!sourceCommit)
      throw new Error("Build provenance is missing. Compile the schema before migrating.");
    const artifactBytes = readFileSync(path.join(release, "app-artifact.json"), "utf8");
    const artifact = JSON.parse(artifactBytes) as Artifact;
    const explicitKernelRole =
      input.kernelRole !== undefined
        ? normalizeKernelRole(input.kernelRole, artifact, Boolean(input.runtimeRole))
        : undefined;
    const releaseHash = hash(readFileSync(path.join(release, "release-manifest.json")));
    if (build.releaseHash !== releaseHash)
      throw new Error(
        "The release and its compiler/provenance are from different builds. Rebuild before migrating.",
      );
    const auth = authSQL();
    const authHash = appManaged ? appIdentityHash : hash(auth);
    const membership = readFileSync(
      resolveMigrateAsset(
        "single-organization-membership.sql",
        "packages/auth/single-organization-membership.sql",
      ),
      "utf8",
    );
    for (const [name, sql] of [
      ["schema.sql", auth],
      ["single-organization-membership.sql", membership],
    ]) {
      if (manifest.sources[`packages/auth/${name}`] !== `sha256:${hash(sql!)}`)
        throw new Error(
          `The Auth package ${name} differs from the build. Rebuild before migrating.`,
        );
    }
    return await locked(input, async (client, url) => {
      const ledger = await installedLedger(client);
      const applied = await records(client, ledger);
      const legacy = ledger === "autograph_applied_schema";
      const previous = applied.at(-1);
      const previousArtifact = previous ? (JSON.parse(previous.artifact) as Artifact) : undefined;
      if (previous) {
        // Validation and a no-change rebind run before installer SQL sets
        // tenant scope. This dedicated, locked connection is closed at exit.
        await client.query(
          "select set_config('kernel.app_id',$1,false), set_config('kernel.customer_id',$2,false)",
          [previous.schema.app_id, previous.schema.customer_id],
        );
      }
      await validateApplied(client, previous);
      if (previous && (previous.auth_hash === appIdentityHash) !== appManaged)
        throw new Error(
          "Identity mode differs from the installed database. Use the original ARRUSTED_IDENTITY setting. Switching identity sources requires an explicit migration.",
        );
      if (
        previous &&
        (previous.schema.app_id !== artifact.schema.app_id ||
          previous.schema.customer_id !== artifact.schema.customer_id)
      )
        throw new Error("A deployment cannot change its application or organization identity.");
      if (appManaged) {
        if (!input.runtimeRole?.trim())
          throw new Error("App-managed identity requires runtimeRole. Set APP_DATABASE_URL.");
        if (previous) {
          // Without a membership trigger, the kernel scope itself identifies
          // the login whose declared actors this migration must reconcile.
          const { rows } = await client.query<{ principal_name: string }>(
            `select principal_name from public.kernel_principal_scope
             where capability='runtime' and active and app_id=$1 and customer_id=$2`,
            [artifact.schema.app_id, artifact.schema.customer_id],
          );
          if (rows.length !== 1)
            throw new Error("Expected one active runtime login for the installed application.");
          if (rows[0]!.principal_name !== input.runtimeRole)
            throw new Error(
              `Application is already bound to runtime login '${rows[0]!.principal_name}'. Use the original APP_DATABASE_URL login.`,
            );
        }
      }
      // The kernel installer manages privileges across its entire schema.
      // A failed first apply can leave the empty migration ledger behind.
      if (appManaged && !previous) {
        const occupied = await client.query(`
          select 1 from pg_class
            where relnamespace = 'public'::regnamespace and relkind not in ('i', 'I')
              and relname not in ('kernel_applied_schema', 'autograph_applied_schema')
          union all
          select 1 from pg_proc where pronamespace = 'public'::regnamespace
          limit 1`);
        if (occupied.rows.length)
          throw new Error(
            "App-managed identity requires a dedicated Arrusted database. Choose an empty database and keep application tables in their existing database.",
          );
      }
      const authExists =
        authSchema !== undefined && (await validateAuth(client, authHash, authSchema, legacy));
      let installedDefaultRole: string | undefined;
      if (previous && input.kernelRole === undefined && !appManaged) {
        if (authSchema !== undefined && authExists) {
          const triggerRows = (
            await client.query<{ tgargs_hex: string }>(
              `select encode(t.tgargs, 'hex') as tgargs_hex
                 from pg_trigger t
                 join pg_class c on c.oid = t.tgrelid
                 join pg_namespace ns_rel on ns_rel.oid = c.relnamespace
                where t.tgname in ('arrusted_member_sync', 'autograph_member_kernel')
                  and c.relname = 'member'
                  and not t.tgisinternal
                  and ns_rel.nspname = $1
                limit 1`,
              [authSchema],
            )
          ).rows;
          if (triggerRows[0]) {
            const args = decodeTriggerArgs(triggerRows[0].tgargs_hex);
            installedDefaultRole = args[3] || "member";
          }
        }
        if (installedDefaultRole === undefined) {
          const previousRoles = previousArtifact
            ? artifactPolicy(previousArtifact)?.roles
            : undefined;
          installedDefaultRole =
            Array.isArray(previousRoles) &&
            previousRoles.length === 1 &&
            typeof previousRoles[0]?.id === "string"
              ? previousRoles[0].id
              : "member";
        }
      }
      const effectiveKernelRole =
        explicitKernelRole ??
        normalizeKernelRole(input.kernelRole, artifact, Boolean(input.runtimeRole), {
          installedDefaultRole,
          allowSingleRoleInference: !appManaged,
        });
      const bind = async () => {
        if (authSchema !== undefined)
          await ensureAndMarkAuth(client, authSchema, auth, authHash, authExists);
        await bindRuntime(
          client,
          artifact,
          input,
          auth,
          membership,
          authSchema,
          effectiveKernelRole,
          applied,
        );
      };
      const samePortableBuild =
        previous !== undefined &&
        typeof build.buildHash === "string" &&
        /^[0-9a-f]{64}$/u.test(build.buildHash) &&
        artifact.schema.version === `build-${build.buildHash}` &&
        previous.schema.version === artifact.schema.version &&
        previous.artifact === artifactBytes;
      if (
        !legacy &&
        previous &&
        previous.auth_hash === authHash &&
        (previous.release_hash === releaseHash || samePortableBuild)
      ) {
        await client.query("begin");
        try {
          await bind();
          await client.query("commit");
        } catch (error) {
          await client.query("rollback");
          throw error;
        }
        return {
          applied: false,
          schemaHash: previous.schema_hash,
          kernelRole: effectiveKernelRole,
        };
      }
      if (previous && previous.auth_hash !== authHash)
        throw new Error(
          "The Auth package schema changed. An Auth upgrade plan is required; this migration has not changed the database.",
        );
      assertNonHumanActorRetirementsAllowed(
        previousArtifact,
        artifact,
        effectiveKernelRole,
        input.allowRetire === true,
      );
      const contract = transition(release, applied, compiler, input.allowRetire === true);
      // The ledger records applications, including a return to identical source.
      // Only the current release is a retry; its hash need not be unique in history.
      if (!ledger) {
        await client.query(`create table public.kernel_applied_schema (
      id uuid primary key, artifact text not null, schema jsonb not null, schema_hash text not null,
      release_hash text not null, auth_hash text not null, source_commit text not null,
      source_dirty boolean not null, restore_point jsonb not null, applied_at timestamptz not null default clock_timestamp()
    ); revoke all on public.kernel_applied_schema from public`);
      }
      const id = randomUUID();
      const restores =
        input.restorePoints ?? restorePointsFromEnvironment(defaultRestorePointsDirectory());
      const restorePoint = await restores.create({ databaseUrl: url, id });
      await client.query("begin");
      try {
        if (legacy) await upgradeInstalledNames(client, appManaged ? undefined : authHash);
        await installGeneratedAppRuntime({
          appId: manifest.app,
          customerIds: [artifact.schema.customer_id],
          databaseUrl: url,
          releaseDirectory: release,
          client,
          transitionContract: contract,
        });
        await validateApplied(client, { schema: artifact.schema });
        await bind();
        // Hash the normalized jsonb readback, so the stored record and later verification use identical bytes.
        const normalized = (
          await client.query("select $1::jsonb as schema", [JSON.stringify(artifact.schema)])
        ).rows[0].schema;
        const schemaHash = hash(JSON.stringify(normalized));
        await client.query(
          `insert into public.kernel_applied_schema
        (id,artifact,schema,schema_hash,release_hash,auth_hash,source_commit,source_dirty,restore_point)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            id,
            artifactBytes,
            JSON.stringify(normalized),
            schemaHash,
            releaseHash,
            authHash,
            sourceCommit,
            input.sourceDirty ?? build.sourceDirty ?? false,
            JSON.stringify(restorePoint),
          ],
        );
        await client.query("commit");
        return { applied: true, schemaHash, kernelRole: effectiveKernelRole };
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    });
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

async function provisionRuntimeLogin(client: PoolClient, role: string, password: string) {
  const existing = await client.query("select rolname from pg_roles where rolname=$1", [role]);
  if (existing.rows.length) return; // Never reset a live password on rerun.
  if (!validIdentifier.test(role) || password.length < 32)
    throw new Error(
      "Use a simple runtime role name and a generated password of at least 32 characters.",
    );
  const statement = await client.query(
    "select format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS', $1::text, $2::text) as sql",
    [role, password],
  );
  await client.query(statement.rows[0].sql);
}

async function findAuthorizedAuthLogins(
  client: PoolClient,
  authSchema: string,
  excludeRole: string,
  authTableNames: string[],
): Promise<string[]> {
  const { rows } = await client.query<{ existing_auth_role: string }>(
    `with acl_entries as (
       select c.relowner as owner_oid, acl.grantee
         from pg_class c
         join pg_namespace ns on ns.oid = c.relnamespace
         cross join lateral aclexplode(coalesce(c.relacl, '{}'::aclitem[])) as acl
        where c.relname = any($3::text[])
          and c.relkind = 'r'
          and ns.nspname = $1
          and c.relacl is not null
          and cardinality(c.relacl) > 0
          and (
            coalesce(obj_description(ns.oid, 'pg_namespace'), '') ~ '^arrusted:auth-schema:[0-9a-f]{64}$'
            or exists (
              select 1
                from pg_class u
               where u.relnamespace = c.relnamespace
                 and u.relname = 'user'
                 and u.relkind = 'r'
                 and coalesce(obj_description(u.oid, 'pg_class'), '') ~ '^arrusted:auth-schema:[0-9a-f]{64}$'
            )
          )
          and acl.grantee <> c.relowner
          and acl.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
       union all
       select n.nspowner as owner_oid, acl.grantee
         from pg_namespace n
         cross join lateral aclexplode(coalesce(n.nspacl, '{}'::aclitem[])) as acl
        where n.nspname = $1
          and n.nspname ~ '^auth_[a-z0-9_]{1,57}$'
          and n.nspacl is not null
          and cardinality(n.nspacl) > 0
          and coalesce(obj_description(n.oid, 'pg_namespace'), '') ~ '^arrusted:auth-schema:[0-9a-f]{64}$'
          and acl.grantee <> n.nspowner
          and acl.privilege_type = 'USAGE'
     )
     select distinct r.rolname as existing_auth_role
       from acl_entries a
       join pg_roles r on r.rolcanlogin
      where (case when a.grantee = 0 then true else pg_has_role(r.oid, a.grantee, 'MEMBER') end)
        and r.rolname <> current_user
        and r.rolname <> $2
        and not pg_has_role(r.oid, a.owner_oid, 'MEMBER')
        and not pg_has_role(
          r.oid,
          (select datdba from pg_database where datname = current_database()),
          'MEMBER'
        )
        and not exists (
          select 1
            from pg_roles er
           where pg_has_role(r.oid, er.oid, 'MEMBER')
             and (
               er.rolsuper
               or er.rolcreatedb
               or er.rolcreaterole
               or er.rolreplication
               or er.rolbypassrls
               or er.rolname in (
                 'neon_superuser',
                 'pg_write_all_data',
                 'pg_read_all_data',
                 'pg_execute_server_program',
                 'pg_read_server_files',
                 'pg_write_server_files'
               )
             )
        )
      order by r.rolname`,
    [authSchema, excludeRole, authTableNames.length > 0 ? authTableNames : ["user"]],
  );
  return rows.map((row) => row.existing_auth_role);
}

function assertNonHumanActorRetirementsAllowed(
  previousArtifact: Artifact | undefined,
  artifact: Artifact,
  kernelRole: string,
  allowRetire: boolean,
): void {
  const currentIds = new Set(declaredNonHumanActors(artifact, kernelRole).map((actor) => actor.id));
  const retired = declaredNonHumanActors(previousArtifact, kernelRole).filter(
    (actor) => !currentIds.has(actor.id),
  );
  if (retired.length > 0 && !allowRetire) {
    const ids = retired.map((actor) => `'${actor.id}' (${actor.actorKind})`).join(", ");
    throw new Error(
      `Schema removes previously declared non-human actor(s): ${ids}. Pass --allow-retire to deactivate their runtime bindings.`,
    );
  }
}

async function reconcileNonHumanActors(
  client: PoolClient,
  runtimeRole: string,
  artifact: Artifact,
  kernelRole: string,
  applied: AppliedSchema[],
): Promise<void> {
  const currentDeclared = declaredNonHumanActors(artifact, kernelRole);
  const currentIds = new Set(currentDeclared.map((actor) => actor.id));
  const historicalIds = new Set<string>();
  for (const record of applied) {
    try {
      const parsed = JSON.parse(record.artifact) as Artifact;
      for (const actor of declaredNonHumanActors(parsed, kernelRole)) {
        if (!currentIds.has(actor.id)) {
          historicalIds.add(actor.id);
        }
      }
    } catch {
      continue;
    }
  }

  if (currentIds.size > 0) {
    // A membership key omits actor kind. Catch existing human IDs before
    // reconciling declarations. Apps must allocate distinct IDs at source.
    const collision = await client.query(
      `select 1 from public.kernel_actor_membership
       where principal_name=$1::name and app_id=$2 and customer_id=$3
         and actor_kind='human' and actor_id=any($4::text[]) limit 1`,
      [runtimeRole, artifact.schema.app_id, artifact.schema.customer_id, [...currentIds]],
    );
    if (collision.rows.length)
      throw new Error(
        "A declared agent or connector ID belongs to a human membership. Use a distinct actor ID.",
      );
  }

  const deactivateActor = async (actorId: string, keepRole?: string) => {
    const { rows } = await client.query<{ role: string; actor_kind: "agent" | "service" }>(
      `select role, actor_kind
         from public.kernel_actor_membership
        where principal_name = $1::name
          and app_id = $2
          and customer_id = $3
          and actor_id = $4
          and actor_kind in ('agent', 'service')
          and active = true
          and fence_generation = 0 for update`,
      [runtimeRole, artifact.schema.app_id, artifact.schema.customer_id, actorId],
    );
    for (const row of rows) {
      if (keepRole !== undefined && row.role === keepRole) continue;
      await kernel(client, "kernel_bind_actor_membership", {
        principal_name: runtimeRole,
        app_id: artifact.schema.app_id,
        customer_id: artifact.schema.customer_id,
        actor_id: actorId,
        role: row.role,
        actor_kind: row.actor_kind,
        active: false,
      });
    }
  };

  for (const actorId of historicalIds) {
    await deactivateActor(actorId);
  }

  for (const actor of currentDeclared) {
    await deactivateActor(actor.id, actor.role);
    await kernel(client, "kernel_bind_actor_membership", {
      principal_name: runtimeRole,
      app_id: artifact.schema.app_id,
      customer_id: artifact.schema.customer_id,
      actor_id: actor.id,
      role: actor.role,
      actor_kind: actor.actorKind,
      active: true,
    });
  }
}

export function declaredAuthTableNames(auth: string): string[] {
  // The packaged Auth DDL starts each table declaration on its own line.
  const declarations =
    /^\s*create\s+table\s+(?:if\s+not\s+exists\s+)?"((?:[^"\r\n]|"")+)"\s*\(/gimu;
  return [
    ...new Set(Array.from(auth.matchAll(declarations), (match) => match[1]!.replaceAll('""', '"'))),
  ];
}

async function bindRuntime(
  client: PoolClient,
  artifact: Artifact,
  input: MigrationInput,
  auth: string,
  membership: string,
  authSchema: string | undefined,
  kernelRole: string,
  applied: AppliedSchema[] = [],
): Promise<void> {
  const { resource } = connectionTarget(input.databaseUrl);
  for (const login of input.runtimeLogins ?? []) {
    if (![input.runtimeRole, input.authRole].includes(login.role))
      throw new Error("Unexpected runtime login.");
  }
  const schemaTriggerEntries =
    authSchema !== undefined && (input.runtimeRole || input.authRole)
      ? (
          await client.query<{ tgargs_hex: string }>(
            `select encode(t.tgargs, 'hex') as tgargs_hex
               from pg_trigger t
               join pg_class c on c.oid = t.tgrelid
               join pg_namespace ns_rel on ns_rel.oid = c.relnamespace
              where t.tgname = 'arrusted_member_sync'
                and c.relname = 'member'
                and not t.tgisinternal
                and ns_rel.nspname = $1`,
            [authSchema],
          )
        ).rows
          .map((row) => {
            const args = decodeTriggerArgs(row.tgargs_hex);
            return {
              existing_principal: args[0] ?? "",
              existing_app_id: args[1] ?? null,
              existing_customer_id: args[2] ?? null,
              existing_role_name: args[3] ?? "member",
              argCount: args.length,
            };
          })
          .filter((entry) => entry.argCount >= 3)
      : [];
  if (input.runtimeRole) {
    const existingTriggerOwner = schemaTriggerEntries.find(
      (entry) => entry.existing_principal !== input.runtimeRole,
    );
    if (existingTriggerOwner) {
      throw new Error(
        `Auth schema '${authSchema}' is already bound to runtime login '${existingTriggerOwner.existing_principal}'. Each app must use its own dedicated AUTH_SCHEMA.`,
      );
    }
  }
  const authTableNames = declaredAuthTableNames(auth);
  if (input.authRole && authSchema !== undefined) {
    const existingSchemaAuthOwners = await findAuthorizedAuthLogins(
      client,
      authSchema,
      input.authRole,
      authTableNames,
    );
    if (existingSchemaAuthOwners.length > 0) {
      throw new Error(
        `Auth schema '${authSchema}' already grants Auth access to login '${existingSchemaAuthOwners[0]!}'. Each app must use its own dedicated AUTH_SCHEMA.`,
      );
    }
  }
  for (const login of input.runtimeLogins ?? []) {
    await provisionRuntimeLogin(client, login.role, login.password);
  }
  const candidateRoles = [
    ...new Set(
      [input.runtimeRole, input.authRole].filter((value): value is string => Boolean(value)),
    ),
  ];
  for (const runtimeRole of candidateRoles) {
    await verifyRuntimeRolePrivileges(client, { ...resource, runtimeRole });
    const triggerConflict = (
      await client.query<{ member_schema: string }>(
        `select ns_rel.nspname as member_schema
           from pg_trigger t
           join pg_class c on c.oid = t.tgrelid
           join pg_namespace ns_rel on ns_rel.oid = c.relnamespace
          where t.tgname = 'arrusted_member_sync'
            and c.relname = 'member'
            and not t.tgisinternal
            and ns_rel.nspname is distinct from $1
            and position(decode('00', 'hex') in t.tgargs) > 1
            and convert_from(
                  substring(t.tgargs from 1 for position(decode('00', 'hex') in t.tgargs) - 1),
                  current_setting('server_encoding')
                ) = $2
          limit 1`,
        [authSchema, runtimeRole],
      )
    ).rows[0];
    if (triggerConflict) {
      throw new Error(
        `Runtime login '${runtimeRole}' is already bound to auth schema '${triggerConflict.member_schema}'. Each app must use its own dedicated database login.`,
      );
    }
    const schemaOrTableConflict = (
      await client.query<{ conflict_schema: string }>(
        `select n.nspname as conflict_schema
           from pg_namespace n
          where n.nspname is distinct from $1
            and n.nspname ~ '^auth_[a-z0-9_]{1,57}$'
            and coalesce(obj_description(n.oid, 'pg_namespace'), '') ~ '^arrusted:auth-schema:[0-9a-f]{64}$'
            and has_schema_privilege($2, n.oid, 'USAGE')
         union all
         select ns.nspname as conflict_schema
           from pg_class c
           join pg_namespace ns on ns.oid = c.relnamespace
          where c.relname = any($3::text[])
            and c.relkind = 'r'
            and ns.nspname is distinct from $1
            and (ns.nspname = 'public' or ns.nspname ~ '^auth_[a-z0-9_]{1,57}$')
            and (
              coalesce(obj_description(ns.oid, 'pg_namespace'), '') ~ '^arrusted:auth-schema:[0-9a-f]{64}$'
              or exists (
                select 1
                  from pg_class u
                 where u.relnamespace = c.relnamespace
                   and u.relname = 'user'
                   and u.relkind = 'r'
                   and coalesce(obj_description(u.oid, 'pg_class'), '') ~ '^arrusted:auth-schema:[0-9a-f]{64}$'
              )
            )
            and (
              has_table_privilege($2, c.oid, 'SELECT')
              or has_table_privilege($2, c.oid, 'INSERT')
              or has_table_privilege($2, c.oid, 'UPDATE')
              or has_table_privilege($2, c.oid, 'DELETE')
            )
          limit 1`,
        [authSchema, runtimeRole, authTableNames.length > 0 ? authTableNames : ["user"]],
      )
    ).rows[0];
    if (schemaOrTableConflict) {
      throw new Error(
        `Runtime login '${runtimeRole}' already has access to auth schema '${schemaOrTableConflict.conflict_schema}'. Each app must use its own dedicated database login.`,
      );
    }
  }
  if (input.runtimeRole) {
    const privileges = (
      await client.query(
        "select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb from pg_roles where rolname=$1",
        [input.runtimeRole],
      )
    ).rows[0];
    if (!privileges || Object.values(privileges).some(Boolean))
      throw new Error("APP_DATABASE_URL must use an existing unprivileged runtime login.");
    const role = (await client.query("select kernel_installer_capability_role('runtime') as role"))
      .rows[0].role;
    await client.query(`grant ${quote(role)} to ${quote(input.runtimeRole)}`);
    await kernel(client, "kernel_bind_principal_scope", {
      principal_name: input.runtimeRole,
      capability: "runtime",
      app_id: artifact.schema.app_id,
      customer_id: artifact.schema.customer_id,
    });
    if (authSchema !== undefined) {
      // Data roles belong to this membership, independently of the provider's
      // organization role. Null keeps the configured default on existing apps.
      await client.query(
        `alter table ${quote(authSchema)}.member add column if not exists arrusted_roles text[]`,
      );
      await client.query(membership);
      await client.query(
        `create unique index if not exists arrusted_member_identity on ${quote(authSchema)}.member ("organizationId", "userId")`,
      );
      const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
      await client.query(`create or replace trigger arrusted_member_sync
      after insert or update or delete on ${quote(authSchema)}.member for each row
      execute function public.arrusted_sync_member(${literal(input.runtimeRole)}, ${literal(artifact.schema.app_id)}, ${literal(artifact.schema.customer_id)}, ${literal(kernelRole)})`);
      await client.query(
        `update public.kernel_actor_membership k set active = false
         where k.actor_kind = 'human'
           and k.active = true
           and k.fence_generation = 0
           and k.principal_name = $1::name
           and k.app_id = $2
           and k.customer_id = $3
           and not exists (
             select 1 from ${quote(authSchema)}.member m
             where m."userId" = k.actor_id and m."organizationId" = k.customer_id
           )`,
        [input.runtimeRole, artifact.schema.app_id, artifact.schema.customer_id],
      );
      await client.query(
        `update ${quote(authSchema)}.member set "userId"="userId" where "organizationId"=$1`,
        [artifact.schema.customer_id],
      );
    }
    await reconcileNonHumanActors(client, input.runtimeRole, artifact, kernelRole, applied);
  }
  if (input.authRole && authSchema !== undefined) {
    // Only Better Auth's owned tables in this app's authSchema; never grant direct writes to generated model tables.
    const tables = authTableNames.map((table) => `${quote(authSchema)}.${quote(table)}`);
    await client.query(
      `grant usage on schema ${quote(authSchema)} to ${quote(input.authRole)}; grant select, insert, update, delete on ${tables.join(",")} to ${quote(input.authRole)}`,
    );
  }
}

export async function undo(
  input: MigrationInput,
): Promise<{ sourceCommit: string; sourceDirty: boolean }> {
  if (input.acceptDataLoss !== true) {
    throw new Error(
      "Undo restores the pre-migration snapshot and can discard later writes to app records in public. " +
        "With NEON_UNDO_MODE=branch_restore the entire branch is restored. " +
        "Prefer a forward migration to keep later writes. To proceed, pause and drain writers, verify a recoverable copy of the current database and matching code for the restored release, and verify reads before resuming writes. " +
        "Confirm with --accept-data-loss (acceptDataLoss: true in the undo API).",
    );
  }
  return locked(input, async (client, url) => {
    const applied = await records(client, await installedLedger(client));
    const current = applied.at(-1);
    if (!current) throw new Error("There is no migration to undo.");
    if (current.auth_hash === appIdentityHash)
      throw new Error(
        "Automatic undo cannot reconcile app-managed identity. Restore the verified backup separately and synchronize current memberships before reopening access.",
      );
    if (current.auth_hash !== hash(authSQL()))
      throw new Error(
        "The Auth package differs from the installed version. Use the matching Auth package before undo so all Auth tables are preserved.",
      );
    await validateApplied(client, current);
    const markedAuthSchemas = (
      await client.query<{ schema_name: string }>(
        `select distinct n.nspname as schema_name
           from pg_namespace n
          where (
            n.nspname ~ '^auth_[a-z0-9_]{1,57}$'
            and (
              coalesce(obj_description(n.oid, 'pg_namespace'), '') ~ '^(arrusted|autograph):auth-schema:[0-9a-f]{64}$'
              or exists (
                select 1
                  from pg_class u
                 where u.relnamespace = n.oid
                   and u.relname = 'user'
                   and u.relkind = 'r'
                   and coalesce(obj_description(u.oid, 'pg_class'), '') ~ '^(arrusted|autograph):auth-schema:[0-9a-f]{64}$'
              )
            )
          )
          or (
            n.nspname = 'public'
            and exists (
              select 1
                from pg_class u
               where u.relnamespace = n.oid
                 and u.relname = 'user'
                 and u.relkind = 'r'
                 and coalesce(obj_description(u.oid, 'pg_class'), '') ~ '^(arrusted|autograph):auth-schema:[0-9a-f]{64}$'
            )
          )
         order by n.nspname`,
      )
    ).rows.map((row) => row.schema_name);
    if (markedAuthSchemas.length > 1 && input.force !== true) {
      throw new Error(
        `Refusing migrate:undo on a shared database with multiple app auth schemas (${markedAuthSchemas.join(", ")}). migrate:undo drops and restores shared public tables across all sibling apps (and in NEON_UNDO_MODE=branch_restore, rolls back every database, role, and auth schema on the Neon branch). Re-run with --force to proceed.`,
      );
    }
    const previous = applied.at(-2);
    const restores =
      input.restorePoints ?? restorePointsFromEnvironment(defaultRestorePointsDirectory());
    await restores.restore({
      databaseUrl: url,
      point: current.restore_point,
      expectedAppliedId: current.id,
      // Reapplying an earlier release reuses its hash, but each installation has its own ID.
      expectedRestoredId: previous?.id ?? null,
      expectedRestoredHash: previous?.release_hash ?? null,
      force: input.force,
      // The restoring SQL session must own the lock, including after SIGKILL of
      // this coordinator. Its predecessor check closes the handoff race.
      beforeRestore: async () => {
        await client.query("select pg_advisory_unlock(hashtextextended($1,0))", [migrationLock]);
      },
    });
    return {
      sourceCommit: previous?.source_commit ?? "the schema before its first migration",
      sourceDirty: previous?.source_dirty ?? false,
    };
  });
}

export async function rehearse(
  input: MigrationInput & { runtimeDatabaseUrl: string; productionDatabaseUrl: string },
): Promise<void> {
  const rehearsal = connectionTarget(input.databaseUrl).resource;
  const production = parseRuntimeConnection(
    input.productionDatabaseUrl,
    "PRODUCTION_APP_DATABASE_URL",
  );
  if (
    normalizeEndpointHost(rehearsal.hostname) === production.endpointHost &&
    rehearsal.port === production.port &&
    rehearsal.database === production.database
  )
    throw new Error(
      "MIGRATION_DATABASE_URL must not target the production database during rehearsal.",
    );
  const roles = runtimeRoles(
    input.databaseUrl,
    input.runtimeDatabaseUrl,
    undefined,
    input.identity,
  );
  const validatedRuntimeUrl = parseRuntimeConnection(input.runtimeDatabaseUrl).url;
  const mergedLogins = new Map<string, string>();
  for (const login of [...(input.runtimeLogins ?? []), ...(roles.runtimeLogins ?? [])]) {
    const prev = mergedLogins.get(login.role);
    if (prev !== undefined && prev !== login.password) {
      throw new Error(
        `Conflicting passwords configured for database login '${login.role}' during rehearsal.`,
      );
    }
    mergedLogins.set(login.role, login.password);
  }
  const releaseDirectory = input.releaseDirectory ?? defaultReleaseDirectory();
  const { kernelRole } = await migrateInternal({
    ...input,
    ...roles,
    releaseDirectory,
    authRole: input.authRole ?? roles.authRole,
    runtimeLogins: [...mergedLogins.entries()].map(([role, password]) => ({ role, password })),
  });
  const artifact = JSON.parse(
    readFileSync(path.join(releaseDirectory, "app-artifact.json"), "utf8"),
  ) as Artifact;
  const definition = JSON.parse(
    readFileSync(path.join(releaseDirectory, "operation-manifest.json"), "utf8"),
  ) as DataDefinition;
  const runtime = createGeneratedAppRuntime({
    databaseUrl: validatedRuntimeUrl,
    releaseDirectory,
    appId: artifact.schema.app_id,
    customerId: artifact.schema.customer_id,
  });
  const owner = new Pool({ connectionString: connectionTarget(input.databaseUrl).url });
  const actorId = `rehearsal-${randomUUID()}`;
  try {
    await owner.query(
      `insert into kernel_actor_membership (principal_name,app_id,customer_id,actor_id,role,actor_kind,active,fence_generation)
      values ($1,$2,$3,$4,$5,'human',true,0)`,
      [roles.runtimeRole, artifact.schema.app_id, artifact.schema.customer_id, actorId, kernelRole],
    );
    const rehearsalContext = runtime.dataContext({
      actorId,
      sourceKind: "migration-rehearsal",
      authorize: async () => {},
    });
    // Always verify runtime login authentication and kernel scope binding even when the role has zero read grants.
    await rehearsalContext.transaction(async (db) => {
      await db.call("kernel_read_active_schema_revision", {});
    });
    const operations = createDataClient(definition, rehearsalContext);
    const asOf = new Date().toISOString().slice(0, 10);
    const grants = artifactPolicy(artifact)?.grants;
    if (Array.isArray(grants)) {
      const readFieldsByModel = new Map<string, Set<string>>();
      for (const grant of grants) {
        if (grant.role !== kernelRole || !(grant.operations ?? []).includes("read")) continue;
        let allowed = readFieldsByModel.get(grant.model);
        if (!allowed) {
          allowed = new Set();
          readFieldsByModel.set(grant.model, allowed);
        }
        for (const f of grant.read_fields ?? []) allowed.add(f);
      }
      for (const model of Object.values(definition.models)) {
        const allowed = readFieldsByModel.get(model.id);
        if (!allowed || allowed.size === 0) continue;
        const select: string[] = [];
        if (allowed.has("$id")) select.push("id");
        if (allowed.has("$version") && definition.capabilities?.versionPreconditions === true) {
          select.push("$version");
        }
        for (const field of model.fields) {
          if (field.lifecycle !== "retired" && allowed.has(field.id)) {
            select.push(field.name);
          }
        }
        if (select.length === 0) continue;
        await operations[model.name]!.list({ asOf, limit: 1, select });
      }
    } else {
      for (const model of Object.values(definition.models)) {
        await operations[model.name]!.list({ asOf, limit: 1 });
      }
    }
  } finally {
    await runtime.close();
    try {
      await owner.query("delete from kernel_actor_membership where actor_id=$1", [actorId]);
    } finally {
      await owner.end();
    }
  }
}

export async function runMigrateScript(rawArgs: string[] = process.argv.slice(2)): Promise<void> {
  try {
    let allowRetire = false;
    let force = false;
    let acceptDataLoss = false;
    const positional: string[] = [];
    for (const arg of rawArgs) {
      if (arg === "--allow-retire") {
        allowRetire = true;
      } else if (arg === "--force") {
        force = true;
      } else if (arg === "--accept-data-loss") {
        acceptDataLoss = true;
      } else if (arg.startsWith("-")) {
        throw new Error(`Unknown migration option: ${arg}`);
      } else {
        positional.push(arg);
      }
    }
    if (positional.length > 1) {
      throw new Error(`Unexpected migration argument: ${positional[1]}`);
    }
    const command = positional[0] ?? "apply";
    const databaseUrl = process.env.MIGRATION_DATABASE_URL;
    if (!databaseUrl) throw new Error("MIGRATION_DATABASE_URL is required.");
    if (command === "undo") {
      if (allowRetire) throw new Error("--allow-retire is not valid with undo.");
      const result = await undo({ databaseUrl, acceptDataLoss, force });
      console.log(
        `Database and applied-schema record restored. Revert the schema source to ${result.sourceCommit}.${result.sourceDirty ? " That build included uncommitted schema edits; restore those source files too." : ""} Verify reads before resuming writes.`,
      );
    } else if (command === "rehearse" || command === "apply") {
      if (force) throw new Error("--force is only valid with undo.");
      if (acceptDataLoss) throw new Error("--accept-data-loss is only valid with undo.");
      if (!process.env.APP_DATABASE_URL?.trim())
        throw new Error("APP_DATABASE_URL is required (separate restricted runtime login).");
      const input: MigrationInput = {
        databaseUrl,
        ...migrationSettings(databaseUrl, process.env.APP_DATABASE_URL),
        ...(allowRetire ? { allowRetire: true } : {}),
      };
      if (command === "rehearse") {
        if (!process.env.PRODUCTION_APP_DATABASE_URL)
          throw new Error("Rehearsal requires PRODUCTION_APP_DATABASE_URL for target isolation.");
        await rehearse({
          ...input,
          runtimeDatabaseUrl: process.env.APP_DATABASE_URL!,
          productionDatabaseUrl: process.env.PRODUCTION_APP_DATABASE_URL,
        });
        console.log("Migration rehearsal and every section list query passed.");
      } else {
        const result = await migrate(input);
        console.log(result.applied ? "Migration applied." : "Already applied; no changes.");
      }
    } else throw new Error(`Unknown migration command: ${command}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Migration failed.");
    process.exitCode = 1;
  }
}
