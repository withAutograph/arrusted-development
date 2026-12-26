import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Client as PgClient } from "pg";
import { conflictingLedgers, installedLedger } from "./installed-ledger";
import { migrationLock } from "./migration-lock";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export type PgDumpRestorePoint = {
  kind: "pg_dump";
  id: string;
  target: string;
  path: string;
  sha256: string;
};
export type NeonRestorePoint = {
  kind: "neon";
  id: string;
  target: string;
  projectId: string;
  branchId: string;
  backupBranchId: string;
  endpointId: string;
};
export type RestorePoint = PgDumpRestorePoint | NeonRestorePoint;
export type RestoreInput = {
  databaseUrl: string;
  point: RestorePoint;
  expectedAppliedId?: string;
  /** The predecessor row ID, or null when restoring before the first migration. */
  expectedRestoredId?: string | null;
  expectedRestoredHash?: string | null;
  /** Allow destructive restore across shared databases/auth schemas when explicitly confirmed. */
  force?: boolean;
  /** Release the coordinator lock only after the archive is ready to execute. */
  beforeRestore?: () => Promise<void>;
};

/** Create runs under the coordinator lock; restore takes its own transaction lock. */
export interface RestorePoints {
  create(input: { databaseUrl: string; id: string }): Promise<RestorePoint>;
  restore(input: RestoreInput): Promise<void>;
}

export function connection(databaseUrl: string) {
  const url = new URL(databaseUrl);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    url.pathname.length < 2
  ) {
    throw new Error("Restore points require an explicit PostgreSQL host, user and database.");
  }
  const options: Record<string, string> = {
    sslmode: "PGSSLMODE",
    sslrootcert: "PGSSLROOTCERT",
    sslcert: "PGSSLCERT",
    sslkey: "PGSSLKEY",
    channel_binding: "PGCHANNELBINDING",
    connect_timeout: "PGCONNECT_TIMEOUT",
  };
  // Do not inherit PGHOST, PGSERVICE, PGOPTIONS or credentials for another target.
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: process.env.NODE_ENV ?? "production",
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    PGHOST: url.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGCONNECT_TIMEOUT: "15",
    PGPASSFILE: "/dev/null",
  };
  for (const [name, value] of url.searchParams) {
    const key = options[name];
    if (!key) throw new Error(`Unsupported database connection option: ${name}`);
    env[key] = value;
  }
  if (env.PGSSLMODE === "verify-full" && !env.PGSSLROOTCERT) env.PGSSLROOTCERT = "system";
  return { url, env };
}

/** Password changes do not change the target. Query overrides are rejected above. */
export function restoreTarget(databaseUrl: string): string {
  const { env } = connection(databaseUrl);
  return createHash("sha256")
    .update(JSON.stringify([env.PGHOST, env.PGPORT, env.PGDATABASE, env.PGUSER]))
    .digest("hex");
}

function checkId(id: string) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error("Invalid restore point id.");
}

const RESTORE_GUARD_MESSAGES = [
  conflictingLedgers,
  "Conflicting Auth membership triggers",
  "Restore requires a database dedicated to the public schema",
  "Restore refuses to drop extensions installed in or owning objects in the public schema",
  "Another migration or undo is running",
  "Migration history changed before restore",
  "Restored migration history does not match expected predecessor",
  "Current runtime scope could not be restored",
] as const;

/**
 * Extract only closed-set, non-sensitive diagnostic categories from libpq subprocess stderr.
 * Never surfaces raw SQL error lines that could contain row values or credentials.
 */
export function classifySubprocessDiagnostic(raw: string): string {
  for (const guard of RESTORE_GUARD_MESSAGES) {
    if (raw.includes(guard)) return guard;
  }
  const versionMatch =
    /server version:\s*([0-9][0-9.]*)[^;\n]*;[^\n]*?(?:pg_dump|pg_restore|psql)\s+version:\s*([0-9][0-9.]*)/iu.exec(
      raw,
    );
  if (versionMatch) {
    return `server/client version mismatch (server ${versionMatch[1]}, client ${versionMatch[2]})`;
  }
  if (/server version mismatch/iu.test(raw)) {
    return "server/client version mismatch";
  }
  if (/password authentication failed|no password supplied|fe_sendauth/iu.test(raw)) {
    return "database authentication failed";
  }
  if (/(?:database|role)\s+"[^"]+"\s+does not exist/iu.test(raw)) {
    return "target database or role does not exist";
  }
  if (/permission denied|must be owner/iu.test(raw)) {
    return "insufficient database privileges";
  }
  if (/connection to server .* failed|could not connect to server|connection refused/iu.test(raw)) {
    return "database connection failed";
  }
  return "";
}

async function readStderrPrefix(path: string, maxBytes: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

const serverMajorCache = new Map<string, number>();

export type PostgresClientTool = "pg_dump" | "pg_restore" | "psql";

/** Extracts the integer major version from `pg_dump`/`pg_restore`/`psql --version` output. */
export function parsePostgresClientMajor(versionOutput: string): number | undefined {
  const match = /(?:pg_dump|pg_restore|psql)\s+\(PostgreSQL[^)]*\)\s+(\d+)/iu.exec(versionOutput);
  if (!match) return undefined;
  const major = Number(match[1]);
  return Number.isInteger(major) && major > 0 ? major : undefined;
}

function defaultProbePostgresVersion(
  binary: string,
  pathEnv?: string,
): { ok: boolean; stdout: string; notFound: boolean } {
  const res = spawnSync(binary, ["--version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    ...(pathEnv !== undefined
      ? { env: { NODE_ENV: process.env.NODE_ENV ?? "production", PATH: pathEnv } }
      : {}),
  });
  const notFound = Boolean(res.error && (res.error as NodeJS.ErrnoException).code === "ENOENT");
  return { ok: res.status === 0 && !res.error, stdout: res.stdout ?? "", notFound };
}

const KNOWN_POSTGRES_MAJORS = [15, 16, 17, 18, 19, 20] as const;

function defaultDirsForMajors(majors: readonly number[]): string[] {
  return majors.flatMap((major) => [
    `/opt/homebrew/opt/postgresql@${major}/bin`,
    `/usr/local/opt/postgresql@${major}/bin`,
    `/usr/lib/postgresql/${major}/bin`,
    `/Library/PostgreSQL/${major}/bin`,
  ]);
}

type DiscoveredPostgresClient = { executable: string; major: number | undefined };

function pathDirs(pathEnv?: string): string[] {
  if (!pathEnv) return [];
  return pathEnv
    .split(delimiter)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

function scanPostgresClientInventory(
  program: PostgresClientTool,
  options?: {
    pathEnv?: string;
    candidateDirs?: readonly string[];
    defaultMajors?: readonly number[];
    probeVersion?: (bin: string) => { ok: boolean; stdout: string };
  },
): DiscoveredPostgresClient[] {
  const effectivePathEnv = options?.pathEnv ?? process.env.PATH;
  const probe =
    options?.probeVersion ?? ((bin: string) => defaultProbePostgresVersion(bin, effectivePathEnv));
  const seen = new Set<string>();
  const discovered: DiscoveredPostgresClient[] = [];
  const recordCandidate = (candidate: string, checkExists: boolean) => {
    if (seen.has(candidate)) return;
    seen.add(candidate);
    if (checkExists && !existsSync(candidate)) return;
    const check = probe(candidate);
    if (!check.ok) return;
    discovered.push({
      executable: candidate,
      major: parsePostgresClientMajor(check.stdout),
    });
  };

  // When a unit test supplies a mock probeVersion without an explicit pathEnv,
  // probe bare `program` rather than the host machine's real process.env.PATH.
  if (options?.probeVersion !== undefined && options?.pathEnv === undefined) {
    recordCandidate(program, false);
  } else {
    for (const dir of pathDirs(effectivePathEnv)) {
      recordCandidate(join(dir, program), options?.probeVersion === undefined);
    }
  }

  const extraDirs = options?.candidateDirs ?? defaultDirsForMajors(options?.defaultMajors ?? []);
  for (const dir of extraDirs) {
    recordCandidate(join(dir, program), options?.probeVersion === undefined);
  }
  return discovered;
}

/**
 * Discovers distinct available client major versions >= `minMajor` across every
 * `PATH` directory and standard versioned directories, ordered ascending so callers
 * try the exact match first and then successive newer majors.
 */
export function discoverAvailablePostgresClientMajors(
  program: PostgresClientTool,
  minMajor: number,
  options?: {
    pathEnv?: string;
    candidateDirs?: readonly string[];
    probeVersion?: (bin: string) => { ok: boolean; stdout: string };
  },
): number[] {
  const inventory = scanPostgresClientInventory(program, {
    ...options,
    defaultMajors: KNOWN_POSTGRES_MAJORS.filter((major) => major >= minMajor),
  });
  const majors = new Set<number>();
  for (const entry of inventory) {
    if (entry.major !== undefined && entry.major >= minMajor) {
      majors.add(entry.major);
    }
  }
  if (majors.size === 0) return [minMajor];
  return [...majors].sort((a, b) => a - b);
}

/**
 * Resolves a PostgreSQL client binary (`pg_dump`, `pg_restore`, `psql`) whose major
 * version matches `serverMajor` when known. Scans every `PATH` directory and standard
 * versioned directories (macOS Homebrew keg-only, Debian/Ubuntu, and EnterpriseDB
 * installers). When `allowNewer` is true (for reading/restoring existing archives),
 * prefers an exact match first and falls back to the closest newer major.
 */
export function resolvePostgresClientBinary(
  program: PostgresClientTool,
  serverMajor?: number,
  options?: {
    pathEnv?: string;
    candidateDirs?: readonly string[];
    probeVersion?: (bin: string) => { ok: boolean; stdout: string };
    allowNewer?: boolean;
  },
): string {
  if (serverMajor === undefined) {
    const inventory = scanPostgresClientInventory(program, {
      ...options,
      defaultMajors: [...KNOWN_POSTGRES_MAJORS].reverse(),
    });
    return inventory[0]?.executable ?? program;
  }
  const defaultMajors = options?.allowNewer
    ? [serverMajor, ...KNOWN_POSTGRES_MAJORS.filter((major) => major > serverMajor)]
    : [serverMajor];
  const inventory = scanPostgresClientInventory(program, {
    ...options,
    defaultMajors,
  });
  const exact = inventory.find((entry) => entry.major === serverMajor);
  if (exact) return exact.executable;
  if (options?.allowNewer) {
    let best: DiscoveredPostgresClient | undefined;
    for (const entry of inventory) {
      if (entry.major !== undefined && entry.major > serverMajor) {
        if (!best || entry.major < best.major!) {
          best = entry;
        }
      }
    }
    if (best) return best.executable;
  }
  return inventory[0]?.executable ?? program;
}

const SET_CONFIG_MARKER = Buffer.from("SELECT pg_catalog.set_config('search_path', '', false);");
const PREAMBLE_BOUNDARY_RE = /\r?\n(?:CREATE |ALTER |DROP |COPY |-- Name:)/;

/**
 * Strips PG 17+ `SET transaction_timeout = 0;` lines from a `pg_restore` `<Init>`
 * preamble when restoring onto a PostgreSQL <17 server, leaving `COPY` data and
 * function bodies untouched.
 */
export function sanitizeRestorePreamble(sqlPrefix: string, serverMajor?: number): string {
  if (serverMajor === undefined || serverMajor >= 17) return sqlPrefix;
  const marker = "SELECT pg_catalog.set_config('search_path', '', false);";
  const markerIdx = sqlPrefix.indexOf(marker);
  let headerEnd: number;
  if (markerIdx !== -1) {
    headerEnd = markerIdx + marker.length;
  } else {
    const boundary = PREAMBLE_BOUNDARY_RE.exec(sqlPrefix);
    headerEnd = boundary
      ? boundary.index + (boundary[0].startsWith("\r\n") ? 2 : 1)
      : sqlPrefix.length;
  }
  const header = sqlPrefix.slice(0, headerEnd);
  const cleaned = header.replace(/^SET transaction_timeout = 0;[ \t]*\r?\n/gm, "");
  return cleaned === header ? sqlPrefix : cleaned + sqlPrefix.slice(headerEnd);
}

async function sanitizeRestoreSqlFile(sqlPath: string, serverMajor?: number): Promise<void> {
  if (serverMajor === undefined || serverMajor >= 17) return;
  const maxProbeBytes = 4096;
  const handle = await open(sqlPath, "r");
  let headerBytes = 0;
  let rawHeader = "";
  try {
    const buffer = Buffer.alloc(maxProbeBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxProbeBytes, 0);
    if (bytesRead === 0) return;
    const slice = buffer.subarray(0, bytesRead);
    const markerIdx = slice.indexOf(SET_CONFIG_MARKER);
    if (markerIdx !== -1) {
      headerBytes = markerIdx + SET_CONFIG_MARKER.length;
      rawHeader = slice.subarray(0, headerBytes).toString("utf8");
    } else {
      const text = slice.subarray(0, Math.min(bytesRead, 2048)).toString("utf8");
      const boundary = PREAMBLE_BOUNDARY_RE.exec(text);
      rawHeader = boundary
        ? text.slice(0, boundary.index + (boundary[0].startsWith("\r\n") ? 2 : 1))
        : text;
      headerBytes = Buffer.byteLength(rawHeader, "utf8");
    }
  } finally {
    await handle.close();
  }
  const cleanedHeader = sanitizeRestorePreamble(rawHeader, serverMajor);
  if (cleanedHeader === rawHeader) return;
  const compatPath = `${sqlPath}.compat`;
  const writer = createWriteStream(compatPath, { flags: "w", mode: 0o600 });
  try {
    await new Promise<void>((resolveWrite, rejectWrite) => {
      writer.once("error", rejectWrite);
      writer.write(Buffer.from(cleanedHeader, "utf8"), (err) => {
        if (err) rejectWrite(err);
        else resolveWrite();
      });
    });
    const reader = createReadStream(sqlPath, { start: headerBytes });
    await pipeline(reader, writer);
    await sync(compatPath);
    await rename(compatPath, sqlPath);
  } catch (error) {
    writer.destroy();
    await rm(compatPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function requireServerMajor(databaseUrl: string, operation: string): Promise<number> {
  const target = restoreTarget(databaseUrl);
  const cached = serverMajorCache.get(target);
  if (cached !== undefined) return cached;
  const client = new PgClient({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5_000,
  });
  client.on("error", () => {});
  let diagnostic = "";
  try {
    await client.connect();
    const res = await client.query<{ server_version_num: string }>("SHOW server_version_num");
    const versionNum = Number(res.rows[0]?.server_version_num);
    if (Number.isFinite(versionNum) && versionNum > 0) {
      const major = Math.floor(versionNum / 10_000);
      if (major >= 10) {
        serverMajorCache.set(target, major);
        return major;
      }
    }
  } catch (error) {
    diagnostic = classifySubprocessDiagnostic(error instanceof Error ? error.message : "");
  } finally {
    await client.end().catch(() => {});
  }
  throw new Error(
    `Could not determine PostgreSQL server major version before ${operation}${diagnostic ? ` (${diagnostic})` : ""}.`,
  );
}

function verifyPostgresClientBinary(
  program: PostgresClientTool,
  serverMajor: number,
  operation: string,
  options?: {
    pathEnv?: string;
    allowNewer?: boolean;
    candidateDirs?: readonly string[];
  },
): string {
  const executable = resolvePostgresClientBinary(program, serverMajor, {
    pathEnv: options?.pathEnv,
    allowNewer: options?.allowNewer,
    candidateDirs: options?.candidateDirs,
  });
  const versionCheck = defaultProbePostgresVersion(executable, options?.pathEnv);
  if (!versionCheck.ok) {
    if (versionCheck.notFound) {
      throw new Error(`Could not start ${program}. Check PostgreSQL client installation.`);
    }
    throw new Error(
      `Could not determine ${program} major version during ${operation}; install PostgreSQL ${serverMajor} client tools (for example /opt/homebrew/opt/postgresql@${serverMajor}/bin or /usr/lib/postgresql/${serverMajor}/bin) and prepend them to PATH.`,
    );
  }
  const resolvedMajor = parsePostgresClientMajor(versionCheck.stdout);
  if (resolvedMajor === undefined) {
    throw new Error(
      `Could not determine ${program} major version during ${operation}; install PostgreSQL ${serverMajor} client tools (for example /opt/homebrew/opt/postgresql@${serverMajor}/bin or /usr/lib/postgresql/${serverMajor}/bin) and prepend them to PATH.`,
    );
  }
  if (!options?.allowNewer && resolvedMajor !== serverMajor) {
    throw new Error(
      `${program} major version (${resolvedMajor}) does not match PostgreSQL server major version (${serverMajor}) during ${operation}; install PostgreSQL ${serverMajor} client tools (for example /opt/homebrew/opt/postgresql@${serverMajor}/bin or /usr/lib/postgresql/${serverMajor}/bin) and prepend them to PATH so restore points remain restorable.`,
    );
  }
  if (options?.allowNewer && resolvedMajor < serverMajor) {
    throw new Error(
      `${program} major version (${resolvedMajor}) is older than required PostgreSQL major version (${serverMajor}) during ${operation}; install PostgreSQL ${serverMajor} client tools (for example /opt/homebrew/opt/postgresql@${serverMajor}/bin or /usr/lib/postgresql/${serverMajor}/bin) and prepend them to PATH.`,
    );
  }
  return executable;
}

async function run(
  program: string,
  args: string[],
  databaseUrl?: string,
  operation: string = "database restore",
  serverMajor?: number,
  options?: { allowNewer?: boolean; candidateDirs?: readonly string[] },
): Promise<void> {
  const env: NodeJS.ProcessEnv = databaseUrl
    ? connection(databaseUrl).env
    : {
        NODE_ENV: process.env.NODE_ENV ?? "production",
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
      };
  const isPostgresClient = program === "pg_dump" || program === "pg_restore" || program === "psql";
  const executable =
    isPostgresClient && serverMajor !== undefined
      ? verifyPostgresClientBinary(program, serverMajor, operation, {
          pathEnv: env.PATH,
          allowNewer: options?.allowNewer,
          candidateDirs: options?.candidateDirs,
        })
      : isPostgresClient
        ? resolvePostgresClientBinary(program, undefined, {
            pathEnv: env.PATH,
            candidateDirs: options?.candidateDirs,
          })
        : program;
  // Redirect stderr to a private temp file rather than a pipe so an abrupt parent
  // kill (e.g. SIGKILL) or large stderr output cannot trigger SIGPIPE in psql/pg_restore.
  const stderrDir = await mkdtemp(join(tmpdir(), "arrusted-pg-stderr-"));
  const stderrPath = join(stderrDir, "stderr.log");
  const stderrHandle = await open(stderrPath, "w", 0o600);
  try {
    const code = await new Promise<number | null>((done, reject) => {
      const child = spawn(executable, args, { env, stdio: ["ignore", "ignore", stderrHandle.fd] });
      child.once("error", () =>
        reject(new Error(`Could not start ${program}. Check PostgreSQL client installation.`)),
      );
      child.once("close", (exitCode) => done(exitCode));
    });
    if (code === 0) return;
    await stderrHandle.close();
    const diagnostic = classifySubprocessDiagnostic(await readStderrPrefix(stderrPath, 1024));
    const versionHint =
      diagnostic.startsWith("server/client version mismatch") && serverMajor !== undefined
        ? `; prepend /opt/homebrew/opt/postgresql@${serverMajor}/bin or /usr/lib/postgresql/${serverMajor}/bin to PATH`
        : "";
    const detail = diagnostic ? ` (${diagnostic}${versionHint})` : "";
    throw new Error(`${program} failed (exit ${code}) during ${operation}.${detail}`);
  } finally {
    await stderrHandle.close().catch(() => {});
    await rm(stderrDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function sync(path: string) {
  const file = await open(path, "r");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

const authMarkerPattern = "^(autograph|arrusted):auth-schema:[0-9a-f]{64}$";

// Only public and marked Better Auth app schemas (auth_*) are permitted; unmarked schemas fail closed.
const publicOnly = `DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_namespace
    WHERE nspname <> 'public'
      AND nspname <> 'information_schema'
      AND left(nspname, 3) <> 'pg_'
      AND NOT (
        nspname ~ '^auth_[a-z0-9_]{1,57}$'
        AND coalesce(obj_description(oid, 'pg_namespace'), '') ~ '${authMarkerPattern}'
      )
  ) THEN
    RAISE EXCEPTION 'Restore requires a database dedicated to the public schema';
  END IF;
END $$;`;

const publicExtensionsQuery = `SELECT coalesce(json_agg(DISTINCT extname ORDER BY extname), '[]'::json)
  FROM (
    SELECT e.extname
      FROM pg_extension e
      JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE n.nspname = 'public'
    UNION
    SELECT e.extname
      FROM pg_depend d_ext
      JOIN pg_extension e ON e.oid = d_ext.refobjid
      JOIN pg_depend d_ns
        ON d_ns.classid = d_ext.classid
       AND d_ns.objid = d_ext.objid
     WHERE d_ext.deptype = 'e'
       AND d_ext.refclassid = 'pg_extension'::regclass
       AND d_ns.refclassid = 'pg_namespace'::regclass
       AND d_ns.refobjid = to_regnamespace('public')
  ) ext`;

const noPublicExtensions = `DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE n.nspname = 'public'
    UNION ALL
    SELECT 1 FROM pg_depend d_ext
    JOIN pg_depend d_ns
      ON d_ns.classid = d_ext.classid
     AND d_ns.objid = d_ext.objid
    WHERE d_ext.deptype = 'e'
      AND d_ext.refclassid = 'pg_extension'::regclass
      AND d_ns.refclassid = 'pg_namespace'::regclass
      AND d_ns.refobjid = to_regnamespace('public')
  ) THEN
    RAISE EXCEPTION 'Restore refuses to drop extensions installed in or owning objects in the public schema';
  END IF;
END $$;`;

type RestorePredecessor = Pick<RestoreInput, "expectedRestoredId" | "expectedRestoredHash">;

function checkedMigrationIdentity({
  expectedAppliedId,
  expectedRestoredId,
  expectedRestoredHash,
}: RestorePredecessor & Pick<RestoreInput, "expectedAppliedId">) {
  if (
    (expectedAppliedId !== undefined && !/^[a-f0-9-]{36}$/i.test(expectedAppliedId)) ||
    (expectedRestoredId != null && !/^[a-f0-9-]{36}$/i.test(expectedRestoredId)) ||
    (expectedRestoredHash != null && !/^[a-f0-9]{64}$/i.test(expectedRestoredHash))
  ) {
    throw new Error("Invalid expected migration identity.");
  }
  // PostgreSQL renders UUIDs in lowercase. Keep null distinct from an omitted check.
  return {
    expectedAppliedId: expectedAppliedId?.toLowerCase(),
    expectedRestoredId: expectedRestoredId?.toLowerCase() ?? expectedRestoredId,
    expectedRestoredHash,
  };
}

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
function restoreGuard(expectedAppliedId?: string) {
  return `CREATE FUNCTION pg_temp.autograph_undo_ledger() RETURNS text LANGUAGE plpgsql AS $$
  DECLARE
    current_ledger boolean := to_regclass('public.kernel_applied_schema') IS NOT NULL;
    legacy_ledger boolean := to_regclass('public.autograph_applied_schema') IS NOT NULL;
  BEGIN
    IF current_ledger AND legacy_ledger THEN
      RAISE EXCEPTION '${conflictingLedgers}';
    END IF;
    RETURN CASE WHEN current_ledger THEN 'kernel_applied_schema'
                WHEN legacy_ledger THEN 'autograph_applied_schema' END;
  END $$;
  DO $$ DECLARE ledger text; current_id text; BEGIN
    IF NOT pg_try_advisory_xact_lock(hashtextextended(${literal(migrationLock)}, 0)) THEN
      RAISE EXCEPTION 'Another migration or undo is running';
    END IF;
    ledger := pg_temp.autograph_undo_ledger();
    ${
      expectedAppliedId === undefined
        ? ""
        : `
    IF ledger IS NOT NULL THEN
      EXECUTE format('SELECT id::text FROM public.%I ORDER BY applied_at DESC, id DESC LIMIT 1', ledger)
        INTO current_id;
    END IF;
    IF current_id IS DISTINCT FROM ${literal(expectedAppliedId)} THEN
      RAISE EXCEPTION 'Migration history changed before restore';
    END IF;`
    }
  END $$;`;
}

function restoredGuard({ expectedRestoredId, expectedRestoredHash }: RestorePredecessor) {
  const check = (column: string, expected: string | null | undefined) =>
    expected === undefined
      ? "FALSE"
      : `${column} IS DISTINCT FROM ${expected === null ? "NULL" : literal(expected)}`;
  return `DO $$
  DECLARE ledger text := pg_temp.autograph_undo_ledger(); restored_id text; restored_hash text;
  BEGIN
    IF ledger IS NOT NULL THEN
      EXECUTE format('SELECT id::text, release_hash FROM public.%I ORDER BY applied_at DESC, id DESC LIMIT 1', ledger)
        INTO restored_id, restored_hash;
    END IF;
    IF ${check("restored_id", expectedRestoredId)} OR ${check("restored_hash", expectedRestoredHash)} THEN
      RAISE EXCEPTION 'Restored migration history does not match expected predecessor';
    END IF;
  END $$;`;
}

// Auth is an independent lifetime: exclude its objects from backups and preserve
// the live tables (including indexes, constraints, ACLs and row identities) on undo.
const restorePointsModuleDir = dirname(fileURLToPath(import.meta.url));
const restorePointsRepoRoot = resolve(restorePointsModuleDir, "../../../..");
const isMonorepoCheckout =
  existsSync(resolve(restorePointsRepoRoot, "Cargo.toml")) &&
  existsSync(resolve(restorePointsRepoRoot, "packages/arrusted/arrusted/package.json"));

function getAuthTables(): string[] {
  const bundledAuthSchemaPath = resolve(restorePointsModuleDir, "../assets/schema.sql");
  const repoAuthSchemaPath = resolve(restorePointsRepoRoot, "packages/auth/schema.sql");
  const targetPath =
    isMonorepoCheckout && existsSync(repoAuthSchemaPath)
      ? repoAuthSchemaPath
      : bundledAuthSchemaPath;
  return [...readFileSync(targetPath, "utf8").matchAll(/create table "([^"]+)"/g)].map(
    (match) => match[1]!,
  );
}

const buildPreserveAuthSql = () => `
CREATE SCHEMA autograph_undo_auth;
CREATE OR REPLACE FUNCTION pg_temp.autograph_decode_tgargs(raw bytea)
RETURNS text[] LANGUAGE plpgsql IMMUTABLE AS $tgargs$
DECLARE
  rest bytea := coalesce(raw, ''::bytea);
  pos integer;
  decoded text[] := array[]::text[];
BEGIN
  LOOP
    pos := position(decode('00', 'hex') in rest);
    EXIT WHEN pos = 0;
    decoded := array_append(
      decoded,
      convert_from(substring(rest from 1 for pos - 1), current_setting('server_encoding'))
    );
    rest := substring(rest from pos + 1);
  END LOOP;
  RETURN decoded;
END $tgargs$;
CREATE TEMP TABLE autograph_undo_trigger AS
  SELECT ns_rel.nspname AS member_schema,
    (pg_temp.autograph_decode_tgargs(t.tgargs))[1] AS principal_name,
    (pg_temp.autograph_decode_tgargs(t.tgargs))[2] AS app_id,
    (pg_temp.autograph_decode_tgargs(t.tgargs))[3] AS customer_id,
    CASE WHEN t.tgnargs >= 4
      THEN (pg_temp.autograph_decode_tgargs(t.tgargs))[4]
      ELSE 'member'
    END AS role_name,
    t.tgname AS trigger_name, p.proname AS function_name,
    n.nspname = 'public' AND (ns_rel.nspname = 'public'
      OR coalesce(obj_description(ns_rel.oid, 'pg_namespace'), '') ~ '${authMarkerPattern}'
    ) AS recognized_schema,
    pg_get_triggerdef(t.oid) AS ddl, t.tgenabled AS enabled,
    pg_get_functiondef(p.oid) AS function_ddl,
    pg_get_userbyid(p.proowner) AS function_owner
  FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace ns_rel ON ns_rel.oid = c.relnamespace
    JOIN pg_proc p ON p.oid = t.tgfoid
    JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE t.tgname IN ('autograph_member_kernel', 'arrusted_member_sync')
    AND c.relname = 'member' AND NOT t.tgisinternal
    AND (ns_rel.nspname = 'public' OR ns_rel.nspname ~ '^auth_[a-z0-9_]{1,57}$');
-- Never filter out a live binding that the schema swap could drop.
DO $$ BEGIN
  IF (SELECT count(DISTINCT function_name) > 1 FROM autograph_undo_trigger)
    OR EXISTS (
      SELECT 1 FROM autograph_undo_trigger
      WHERE NOT recognized_schema OR (trigger_name, function_name) NOT IN (
        ('autograph_member_kernel', 'autograph_sync_member'),
        ('arrusted_member_sync', 'arrusted_sync_member')
      )
    ) THEN
    RAISE EXCEPTION 'Conflicting Auth membership triggers';
  END IF;
END $$;
CREATE TEMP TABLE autograph_undo_runtime_scope (request jsonb);
CREATE TEMP TABLE autograph_undo_scope_catalog AS
  SELECT to_regclass('public.kernel_principal_scope') IS NOT NULL AS present;
CREATE TEMP TABLE autograph_undo_fenced_membership (
  principal_name name,
  app_id text,
  customer_id text,
  actor_id text,
  role text,
  actor_kind text,
  active boolean,
  fence_generation bigint,
  bound_at timestamptz
);
CREATE TEMP TABLE autograph_undo_membership_catalog AS
  SELECT to_regclass('public.kernel_actor_membership') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'kernel_actor_membership' AND column_name = 'principal_name'
    )
    AND EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'kernel_actor_membership' AND column_name = 'fence_generation'
    ) AS present;
CREATE TEMP TABLE autograph_undo_actor_access (
  principal_name name,
  app_id text,
  customer_id text,
  actor_id text,
  active boolean,
  actor_kind text,
  fence_generation bigint,
  bound_at timestamptz
);
CREATE TEMP TABLE autograph_undo_access_catalog AS
  SELECT to_regclass('public.kernel_actor_access') IS NOT NULL AS present;
DO $$ DECLARE t text; BEGIN
  IF (SELECT present FROM autograph_undo_scope_catalog) THEN
    INSERT INTO autograph_undo_runtime_scope
      SELECT jsonb_build_object('principal_name', principal_name, 'capability', capability,
        'app_id', app_id, 'customer_id', customer_id, 'actor_id', actor_id,
        'active', true, 'actor_binding_required', actor_binding_required)
      FROM public.kernel_principal_scope WHERE capability='runtime' AND active;
  END IF;
  IF (SELECT present FROM autograph_undo_membership_catalog) THEN
    EXECUTE 'INSERT INTO autograph_undo_fenced_membership
      SELECT principal_name, app_id, customer_id, actor_id, role, actor_kind, active, fence_generation, bound_at
      FROM public.kernel_actor_membership
      WHERE fence_generation > 0 OR actor_kind <> ''human''';
  END IF;
  IF (SELECT present FROM autograph_undo_access_catalog) THEN
    EXECUTE 'LOCK TABLE public.kernel_actor_access IN SHARE MODE';
    EXECUTE 'INSERT INTO autograph_undo_actor_access
      SELECT principal_name, app_id, customer_id, actor_id, active, actor_kind, fence_generation, bound_at
      FROM public.kernel_actor_access';
  END IF;
  FOR t IN SELECT unnest(ARRAY[${getAuthTables().map(literal).join(",")}]) LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I SET SCHEMA autograph_undo_auth', t);
    END IF;
  END LOOP;
END $$;`;
const recoverAuth = `
SET LOCAL search_path = pg_catalog, public;
DO $$
DECLARE
  t text;
  binding record;
  auth_object record;
  result jsonb;
  has_principal boolean;
  has_fence boolean;
  ledger text := pg_temp.autograph_undo_ledger();
  prefix text;
  target_trigger text;
  target_function text;
  target_index text;
  source_index text;
  source_function text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'autograph_undo_auth' LOOP
    EXECUTE format('ALTER TABLE autograph_undo_auth.%I SET SCHEMA public', t);
  END LOOP;
  -- Preserve the live Auth objects, but use the naming era of the restored app.
  -- An archive from before the first migration has no ledger and keeps live names.
  IF ledger IS NOT NULL THEN
    prefix := CASE ledger WHEN 'autograph_applied_schema' THEN 'autograph' ELSE 'arrusted' END;
    target_trigger := CASE prefix WHEN 'autograph' THEN 'autograph_member_kernel' ELSE 'arrusted_member_sync' END;
    target_function := prefix || '_sync_member';
    target_index := prefix || '_member_identity';
    source_index := CASE prefix WHEN 'autograph' THEN 'arrusted_member_identity' ELSE 'autograph_member_identity' END;
    FOR auth_object IN
      SELECT n.nspname,
        obj_description(n.oid, 'pg_namespace') AS schema_marker,
        obj_description(to_regclass(format('%I."user"', n.nspname)), 'pg_class') AS user_marker
      FROM pg_namespace n
      WHERE n.nspname = 'public' OR (
        n.nspname ~ '^auth_[a-z0-9_]{1,57}$'
        AND coalesce(obj_description(n.oid, 'pg_namespace'), '') ~ '${authMarkerPattern}'
      )
    LOOP
      IF auth_object.nspname <> 'public' AND split_part(auth_object.schema_marker, ':', 1) <> prefix THEN
        EXECUTE format('COMMENT ON SCHEMA %I IS %L', auth_object.nspname,
          prefix || ':auth-schema:' || split_part(auth_object.schema_marker, ':', 3));
      END IF;
      IF auth_object.user_marker ~ '${authMarkerPattern}'
        AND split_part(auth_object.user_marker, ':', 1) <> prefix THEN
        EXECUTE format('COMMENT ON TABLE %I."user" IS %L', auth_object.nspname,
          prefix || ':auth-schema:' || split_part(auth_object.user_marker, ':', 3));
      END IF;
      IF (auth_object.nspname <> 'public' OR auth_object.user_marker ~ '${authMarkerPattern}'
        OR EXISTS (SELECT 1 FROM autograph_undo_trigger WHERE member_schema = 'public'))
        AND EXISTS (
          SELECT 1 FROM pg_index
          WHERE indexrelid = to_regclass(format('%I.%I', auth_object.nspname, source_index))
            AND indrelid = to_regclass(format('%I.member', auth_object.nspname))
            AND indisunique
        ) THEN
        EXECUTE format('ALTER INDEX %I.%I RENAME TO %I', auth_object.nspname, source_index, target_index);
      END IF;
    END LOOP;
  END IF;
  IF to_regclass('public.kernel_actor_membership') IS NOT NULL THEN
    -- Runtime admission belongs to current Auth, not to the archived app schema.
    -- Clear archived admission first so a revoked or removed scope stays revoked.
    IF to_regclass('public.kernel_principal_scope') IS NOT NULL
      AND (SELECT present FROM autograph_undo_scope_catalog) THEN
      UPDATE public.kernel_principal_scope SET active=false WHERE capability='runtime';
      FOR binding IN SELECT request FROM autograph_undo_runtime_scope LOOP
        result := public.kernel_bind_principal_scope(binding.request);
        IF result->>'ok' IS DISTINCT FROM 'true' THEN
          RAISE EXCEPTION 'Current runtime scope could not be restored';
        END IF;
      END LOOP;
    END IF;
    SELECT min(function_name) INTO source_function FROM autograph_undo_trigger;
    IF source_function <> target_function THEN
      IF to_regprocedure(format('public.%I()', target_function)) IS NOT NULL THEN
        -- Replace the archive's definition while retaining its identity and dependencies.
        EXECUTE format('ALTER FUNCTION public.%I() RENAME TO %I', target_function, source_function);
      END IF;
    END IF;
    FOR binding IN SELECT * FROM autograph_undo_trigger LOOP
      -- Replay the live definition verbatim, including trigger arguments. Rename via DDL.
      EXECUTE binding.function_ddl;
      EXECUTE format('ALTER FUNCTION public.%I() OWNER TO %I', source_function, binding.function_owner);
      EXECUTE format('REVOKE ALL ON FUNCTION public.%I() FROM PUBLIC', source_function);
      EXECUTE binding.ddl;
      IF binding.trigger_name <> target_trigger THEN
        EXECUTE format('ALTER TRIGGER %I ON %I.member RENAME TO %I',
          binding.trigger_name, binding.member_schema, target_trigger);
      END IF;
      EXECUTE format('ALTER TABLE %I.member %s TRIGGER %I',
        binding.member_schema,
        CASE binding.enabled
          WHEN 'D' THEN 'DISABLE' WHEN 'R' THEN 'ENABLE REPLICA'
          WHEN 'A' THEN 'ENABLE ALWAYS' ELSE 'ENABLE' END,
        coalesce(target_trigger, binding.trigger_name));
    END LOOP;
    IF source_function <> target_function THEN
      EXECUTE format('ALTER FUNCTION public.%I() RENAME TO %I', source_function, target_function);
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'kernel_actor_membership' AND column_name = 'principal_name'
    ) INTO has_principal;
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'kernel_actor_membership' AND column_name = 'fence_generation'
    ) INTO has_fence;
    IF has_principal AND has_fence AND (SELECT present FROM autograph_undo_membership_catalog) THEN
      EXECUTE 'UPDATE public.kernel_actor_membership SET active = false
        WHERE actor_kind <> ''human'' AND fence_generation = 0';
      EXECUTE 'INSERT INTO public.kernel_actor_membership
        (principal_name, app_id, customer_id, actor_id, role, actor_kind, active, fence_generation, bound_at)
        SELECT principal_name, app_id, customer_id, actor_id, role, actor_kind, active, fence_generation, bound_at
          FROM autograph_undo_fenced_membership
        ON CONFLICT (principal_name, app_id, customer_id, actor_id, role) DO UPDATE
          SET active = EXCLUDED.active,
              actor_kind = EXCLUDED.actor_kind,
              fence_generation = EXCLUDED.fence_generation,
              bound_at = EXCLUDED.bound_at
          WHERE public.kernel_actor_membership.fence_generation = 0
             OR public.kernel_actor_membership.fence_generation < EXCLUDED.fence_generation';
    END IF;
    IF to_regclass('public.kernel_actor_access') IS NOT NULL
      AND (SELECT present FROM autograph_undo_access_catalog) THEN
      EXECUTE 'INSERT INTO public.kernel_actor_access
        (principal_name, app_id, customer_id, actor_id, active, actor_kind, fence_generation, bound_at)
        SELECT principal_name, app_id, customer_id, actor_id, active, actor_kind, fence_generation, bound_at
          FROM autograph_undo_actor_access
        ON CONFLICT (principal_name, app_id, customer_id, actor_id) DO UPDATE
          SET active = EXCLUDED.active,
              actor_kind = EXCLUDED.actor_kind,
              fence_generation = EXCLUDED.fence_generation,
              bound_at = EXCLUDED.bound_at
          WHERE public.kernel_actor_access.fence_generation < EXCLUDED.fence_generation
             OR (
               public.kernel_actor_access.fence_generation = EXCLUDED.fence_generation
               AND public.kernel_actor_access.active
               AND NOT EXCLUDED.active
               AND public.kernel_actor_access.actor_kind = EXCLUDED.actor_kind
             )';
    END IF;
    IF has_principal AND EXISTS (SELECT 1 FROM autograph_undo_trigger) THEN
      FOR binding IN SELECT * FROM autograph_undo_trigger LOOP
        EXECUTE format(
          'UPDATE public.kernel_actor_membership k SET active = false
             WHERE k.actor_kind = ''human''
               AND k.active = true
               AND k.fence_generation = 0
               AND k.principal_name = $1::name
               AND k.app_id = $2
               AND k.customer_id = $3
               AND (
                 k.role <> $4
                 OR NOT EXISTS (
                   SELECT 1 FROM %I.member m
                   WHERE m."userId" = k.actor_id AND m."organizationId" = k.customer_id
                 )
               )',
          binding.member_schema
        ) USING binding.principal_name, binding.app_id, binding.customer_id, binding.role_name;
        -- A fenced default only governs members still using that default.
        -- Older member tables have no arrusted_roles column.
        EXECUTE format(
          'UPDATE %I.member m SET "userId" = m."userId"
             WHERE to_jsonb(m)->>''arrusted_roles'' IS NOT NULL OR NOT EXISTS (
               SELECT 1 FROM public.kernel_actor_membership k
                WHERE k.principal_name = $1::name
                  AND k.app_id = $2
                  AND k.customer_id = $3
                  AND k.actor_id = m."userId"
                  AND k.role = $4
                  AND k.fence_generation > 0
             )',
          binding.member_schema
        ) USING binding.principal_name, binding.app_id, binding.customer_id, binding.role_name;
      END LOOP;
    ELSIF to_regclass('public.member') IS NOT NULL THEN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'kernel_actor_membership' AND column_name = 'fence_generation'
      ) THEN
        EXECUTE 'UPDATE public.kernel_actor_membership k SET active = false
          WHERE actor_kind = ''human''
            AND k.fence_generation = 0
            AND NOT EXISTS (
              SELECT 1 FROM public.member m WHERE m."userId" = k.actor_id AND m."organizationId" = k.customer_id
            )';
        EXECUTE 'UPDATE public.member m SET "userId" = m."userId"
          WHERE NOT EXISTS (
            SELECT 1 FROM public.kernel_actor_membership k
             WHERE k.actor_id = m."userId"
               AND k.customer_id = m."organizationId"
               AND k.fence_generation > 0
          )';
      ELSE
        UPDATE public.kernel_actor_membership k SET active = false
          WHERE actor_kind = 'human' AND NOT EXISTS (
            SELECT 1 FROM public.member m WHERE m."userId" = k.actor_id AND m."organizationId" = k.customer_id);
        UPDATE public.member SET "userId"="userId";
      END IF;
    END IF;
  END IF;
END $$;
DROP SCHEMA autograph_undo_auth;`;

async function ensureLocalGitignore(localDir: string): Promise<void> {
  const gitignorePath = join(localDir, ".gitignore");
  const existing = await lstat(gitignorePath).catch((err: NodeJS.ErrnoException) => {
    if (err?.code === "ENOENT") return null;
    throw err;
  });
  if (!existing) {
    await writeFile(gitignorePath, "*\n", { encoding: "utf8", mode: 0o600, flag: "wx" }).catch(
      (err: NodeJS.ErrnoException) => {
        if (err?.code !== "EEXIST") throw err;
      },
    );
  }
  const stat = await lstat(gitignorePath);
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to write .gitignore through symbolic link: ${gitignorePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Refusing to write non-regular .gitignore file: ${gitignorePath}`);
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
      `Refusing to write restore point to ${displayPath} because it is not ignored by git. Add '.local/' to .gitignore (or '*' to .local/.gitignore).`,
    );
  }
}

export class PgDumpRestorePoints implements RestorePoints {
  readonly directory: string;
  private readonly serverMajorOverride?: number;
  private readonly candidateDirs?: readonly string[];
  constructor(
    options: {
      directory?: string;
      serverMajor?: number;
      candidateDirs?: readonly string[];
    } = {},
  ) {
    const defaultDir = isMonorepoCheckout
      ? resolve(restorePointsRepoRoot, "app/.local/restore-points")
      : resolve(process.cwd(), ".local/restore-points");
    this.directory = resolve(options.directory ?? defaultDir);
    this.serverMajorOverride = options.serverMajor;
    this.candidateDirs = options.candidateDirs;
  }

  async create({
    databaseUrl,
    id,
  }: {
    databaseUrl: string;
    id: string;
  }): Promise<PgDumpRestorePoint> {
    checkId(id);
    const target = restoreTarget(databaseUrl);
    const serverMajor =
      this.serverMajorOverride ?? (await requireServerMajor(databaseUrl, "creating restore point"));
    const { env } = connection(databaseUrl);
    for (const tool of ["psql", "pg_dump", "pg_restore"] as const) {
      verifyPostgresClientBinary(tool, serverMajor, "creating restore point", {
        pathEnv: env.PATH,
        allowNewer: false,
        candidateDirs: this.candidateDirs,
      });
    }
    await run(
      "psql",
      ["--no-psqlrc", "--no-password", "--set=ON_ERROR_STOP=1", "--command", publicOnly],
      databaseUrl,
      "creating restore point",
      serverMajor,
      { allowNewer: false, candidateDirs: this.candidateDirs },
    );
    const parentLocal = dirname(this.directory);
    const isUnderDotLocal = basename(parentLocal) === ".local";
    if (isUnderDotLocal) {
      const existingLocal = await lstat(parentLocal).catch((err: NodeJS.ErrnoException) => {
        if (err?.code === "ENOENT") return null;
        throw err;
      });
      if (existingLocal?.isSymbolicLink()) {
        throw new Error(`Refusing to create restore points through symbolic link: ${parentLocal}`);
      }
      if (existingLocal && !existingLocal.isDirectory()) {
        throw new Error(`Restore points .local path must be a directory: ${parentLocal}`);
      }
    }
    const existingDir = await lstat(this.directory).catch((err: NodeJS.ErrnoException) => {
      if (err?.code === "ENOENT") return null;
      throw err;
    });
    if (existingDir?.isSymbolicLink()) {
      throw new Error(`Refusing to create restore points through symbolic link: ${this.directory}`);
    }
    if (existingDir && !existingDir.isDirectory()) {
      throw new Error(`Restore points path must be a directory: ${this.directory}`);
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (isUnderDotLocal) {
      const verifiedLocal = await lstat(parentLocal);
      if (verifiedLocal.isSymbolicLink() || !verifiedLocal.isDirectory()) {
        throw new Error(`Restore points .local path must be a real directory: ${parentLocal}`);
      }
    }
    const verifiedDir = await lstat(this.directory);
    if (verifiedDir.isSymbolicLink() || !verifiedDir.isDirectory()) {
      throw new Error(`Restore points path must be a real directory: ${this.directory}`);
    }
    await chmod(this.directory, 0o700);
    if (isUnderDotLocal) {
      await ensureLocalGitignore(parentLocal);
    }
    const realRestoreDir = await realpath(this.directory);
    const directory = join(realRestoreDir, id);
    assertGitIgnoredIfInRepo(id, realRestoreDir, directory);
    await mkdir(directory, { mode: 0o700 }); // Exclusive: an existing restore point is never overwritten.
    const path = join(directory, "public.dump");
    try {
      const file = await open(path, "wx", 0o600);
      await file.close();
      // Keep owners and ACLs: SECURITY DEFINER functions must retain their execution roles.
      await run(
        "pg_dump",
        [
          "--no-password",
          "--format=custom",
          "--schema=public",
          "--strict-names",
          ...getAuthTables().map((name) => `--exclude-table=public."${name}"`),
          "--file",
          path,
        ],
        databaseUrl,
        "creating restore point",
        serverMajor,
        { allowNewer: false, candidateDirs: this.candidateDirs },
      );
      await sync(path);
      const sha256 = await digest(path);
      await sync(directory);
      await sync(this.directory);
      return { kind: "pg_dump", id, target, path, sha256 };
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  async restore(input: RestoreInput): Promise<void> {
    const { databaseUrl, point, beforeRestore } = input;
    if (point.kind !== "pg_dump" || point.target !== restoreTarget(databaseUrl)) {
      throw new Error("Restore point does not belong to this database target.");
    }
    const { expectedAppliedId, expectedRestoredId, expectedRestoredHash } =
      checkedMigrationIdentity(input);
    checkId(point.id);
    const expected = join(await realpath(this.directory), point.id, "public.dump");
    if (
      point.path !== expected ||
      (await realpath(point.path)) !== expected ||
      (await digest(point.path)) !== point.sha256
    ) {
      throw new Error("Restore point path or checksum does not match.");
    }
    const serverMajor =
      this.serverMajorOverride ?? (await requireServerMajor(databaseUrl, "database restore"));
    const temporary = await mkdtemp(join(dirname(point.path), "restore-"));
    const sql = join(temporary, "objects.sql");
    const schema = join(temporary, "schema.sql");
    const schemaAcl = join(temporary, "schema-acl.sql");
    const list = join(temporary, "archive.list");
    try {
      const candidateListMajors = discoverAvailablePostgresClientMajors("pg_restore", serverMajor, {
        pathEnv: process.env.PATH,
        candidateDirs: this.candidateDirs,
      });
      let listError: unknown;
      let listed = false;
      for (const candidateMajor of candidateListMajors) {
        // Preserve compatibility with 0.3.0 restore points created by a newer pg_dump
        // major (e.g. pg_dump 17 or 18 against PostgreSQL 16) that older pg_restore cannot read.
        await rm(list, { force: true });
        try {
          await run(
            "pg_restore",
            ["--list", "--file", list, point.path],
            undefined,
            "database restore",
            candidateMajor,
            { allowNewer: false, candidateDirs: this.candidateDirs },
          );
          listed = true;
          break;
        } catch (err) {
          listError = err;
        }
      }
      if (!listed) throw listError;
      let entries = (await readFile(list, "utf8")).split("\n");
      const schemaDefinition = (entry: string) => /^\d+; \d+ \d+ SCHEMA - public /.test(entry);
      // pg_dump >=15 synthesizes public's baseline by NAME, even after undo
      // changes its OID. The writer version, not the source server, owns this.
      const initialPublic = entries.some((entry) => /^\d+; 2615 2200 SCHEMA - public /.test(entry));
      const dumpVersion = Number(entries.join("\n").match(/Dumped by pg_dump version: (\d+)/)?.[1]);
      if (!Number.isFinite(dumpVersion)) throw new Error("Archive pg_dump version is missing.");
      const effectiveClientMajor =
        serverMajor !== undefined ? Math.max(serverMajor, dumpVersion) : dumpVersion;
      const restoreClientOptions = { allowNewer: true, candidateDirs: this.candidateDirs };
      const defaultAcl = (entry: string) => /^\d+; \d+ \d+ DEFAULT ACL /.test(entry);
      if (entries.some(defaultAcl)) {
        // Match PostgreSQL's has_privs_of_role check for ALTER DEFAULT PRIVILEGES.
        // This is read-only preparation; all restore writes still share one transaction.
        const rolesFile = join(temporary, "roles.json");
        await run(
          "psql",
          [
            "--no-psqlrc",
            "--no-password",
            "--set=ON_ERROR_STOP=1",
            "--tuples-only",
            "--no-align",
            "--output",
            rolesFile,
            "--command",
            "SELECT json_object_agg(rolname, json_build_object('usage', pg_has_role(current_user, oid, 'USAGE'), 'member', pg_has_role(current_user, oid, 'MEMBER'))) FROM pg_roles",
          ],
          databaseUrl,
          "database restore",
          effectiveClientMajor,
          restoreClientOptions,
        );
        const roles = JSON.parse(await readFile(rolesFile, "utf8")) as Record<
          string,
          { usage: boolean; member: boolean }
        >;
        entries = entries.filter((entry) => {
          if (!defaultAcl(entry)) return true;
          // Only schema-local defaults are additive; never skip a global default
          // (which can revoke builtin privileges) or an unrecognized entry.
          const owner = entry.match(
            /^\d+; \d+ \d+ DEFAULT ACL public DEFAULT PRIVILEGES FOR (?:TABLES|SEQUENCES|FUNCTIONS|TYPES) (.+)$/,
          )?.[1];
          if (owner === undefined || !Object.hasOwn(roles, owner)) {
            throw new Error("Cannot identify an archived DEFAULT ACL owner; restore refused.");
          }
          const role = roles[owner]!;
          if (role.usage) return true;
          if (role.member) {
            throw new Error(
              `Cannot restore public DEFAULT ACL for role ${JSON.stringify(owner)}: the restore login administers or belongs to this role without USAGE (inheritance). Grant INHERIT/USAGE on ${JSON.stringify(owner)} or run undo as a role with USAGE.`,
            );
          }
          console.warn(
            `Skipped public DEFAULT ACL for role ${JSON.stringify(owner)}: the restore login cannot change its default privileges. These schema-local grants will be absent after undo; a role administrator must reapply them if needed.`,
          );
          return false;
        });
      }
      const schemaEntry = (entry: string) =>
        /^\d+; \d+ \d+ (SCHEMA - public |(?:ACL|COMMENT|SECURITY LABEL) - SCHEMA public )/.test(
          entry,
        );
      // ALTER OWNER requires CREATE on the schema for the new owner. pg_restore
      // defers ACLs even with a reordered TOC, so emit schema + its ACLs separately.
      // Keep PostgreSQL's owner/grantor SQL intact; all files run in one transaction.
      for (const [path, selected] of [
        [schema, entries.filter(schemaDefinition)],
        [schemaAcl, entries.filter((entry) => schemaEntry(entry) && !schemaDefinition(entry))],
        [sql, entries.filter((entry) => !schemaEntry(entry))],
      ] as const) {
        await writeFile(list, selected.join("\n"));
        await writeFile(path, "", { flag: "wx", mode: 0o600 });
        await run(
          "pg_restore",
          ["--exit-on-error", "--use-list", list, "--file", path, point.path],
          undefined,
          "database restore",
          effectiveClientMajor,
          restoreClientOptions,
        );
        await sanitizeRestoreSqlFile(path, serverMajor);
      }
      // Preflight check for extensions in public so undo gives an actionable error
      // (noPublicExtensions also runs inside the restore transaction to close any TOCTOU gap).
      const extensionsFile = join(temporary, "extensions.json");
      await run(
        "psql",
        [
          "--no-psqlrc",
          "--no-password",
          "--set=ON_ERROR_STOP=1",
          "--tuples-only",
          "--no-align",
          "--output",
          extensionsFile,
          "--command",
          publicExtensionsQuery,
        ],
        databaseUrl,
        "database restore",
        effectiveClientMajor,
        restoreClientOptions,
      );
      const publicExtensions = JSON.parse(await readFile(extensionsFile, "utf8")) as string[];
      if (publicExtensions.length > 0) {
        throw new Error(
          `Cannot undo migration: public schema contains extensions (${publicExtensions.map((name) => JSON.stringify(name)).join(", ")}) that would be dropped by DROP SCHEMA public CASCADE.`,
        );
      }
      await beforeRestore?.();
      // psql understands COPY data. Both the drop and complete archive run in ONE
      // transaction; any error rolls everything back, including the applied record.
      // The child owns the transaction lock, so killing its coordinator cannot
      // permit a second migration while this restore is still running.
      await run(
        "psql",
        [
          "--no-psqlrc",
          "--no-password",
          "--set=ON_ERROR_STOP=1",
          "--single-transaction",
          "--command",
          `${restoreGuard(expectedAppliedId)}\n${publicOnly}\n${noPublicExtensions}\n${buildPreserveAuthSql()}\nDROP SCHEMA IF EXISTS public CASCADE;`,
          "--file",
          schema,
          // pg_dump emits public's ACL as a delta from its initial privileges.
          // CREATE SCHEMA does not supply that baseline; archived revocations
          // must run afterward so a restricted public schema remains restricted.
          ...(dumpVersion >= 15 || initialPublic
            ? [
                "--command",
                `GRANT ${dumpVersion < 15 ? "CREATE, USAGE" : "USAGE"} ON SCHEMA public TO PUBLIC;`,
              ]
            : []),
          "--file",
          schemaAcl,
          "--file",
          sql,
          "--command",
          recoverAuth,
          ...(expectedRestoredId !== undefined || expectedRestoredHash !== undefined
            ? ["--command", restoredGuard({ expectedRestoredId, expectedRestoredHash })]
            : []),
        ],
        databaseUrl,
        "database restore",
        effectiveClientMajor,
        restoreClientOptions,
      );
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
}

type Endpoint = { id: string; host: string; branch_id: string; type: string };
type Operation = { id: string; status: string };
type NeonBranchInfo = { id: string; parent_id?: string | null; name?: string };
type BranchResult = {
  branch: NeonBranchInfo;
  endpoints: Endpoint[];
  operations: Operation[];
};
type NeonDatabaseInfo = { name: string };
type RestoreBranchResult = {
  branch?: NeonBranchInfo;
  operations: Operation[];
};

export type NeonRestoreMode = "pg_dump" | "branch_restore";

type NeonOptions = {
  apiKey: string;
  projectId: string;
  branchId: string;
  directory?: string;
  /**
   * Undo strategy:
   * - `"pg_dump"` (default): dumps the read-only snapshot branch and restores transactionally
   *   via local `libpq` (`psql`, `pg_dump`, `pg_restore`), preserving live Better Auth tables
   *   (users, password resets, sessions, OAuth grants) and sibling databases. Fails loudly with
   *   an actionable pointer to `NEON_UNDO_MODE=branch_restore` if local `libpq` is missing.
   * - `"branch_restore"` (explicit opt-in): restores via Neon API `POST /branches/{branch_id}/restore`
   *   with `preserve_under_name` (requires zero local `libpq`; rolls back the entire Neon branch,
   *   including all databases, roles, and Better Auth tables). Refuses branches with multiple
   *   databases unless `force: true` (`--force`) is passed.
   */
  mode?: NeonRestoreMode;
  fetch?: typeof fetch;
  dumps?: RestorePoints;
  hasLibpq?: (serverMajor?: number) => boolean;
  verifyExpectedAppliedId?: (input: {
    databaseUrl: string;
    expectedAppliedId: string;
  }) => Promise<void>;
  verifyRestoredHash?: (input: {
    databaseUrl: string;
    expectedRestoredHash: string | null;
    expectedRestoredId?: string | null;
  }) => Promise<void>;
  pollIntervalMs?: number;
};

export function hasLocalLibpq(serverMajor?: number): boolean {
  for (const bin of ["psql", "pg_dump", "pg_restore"] as const) {
    const resolved = resolvePostgresClientBinary(bin, serverMajor);
    const check = defaultProbePostgresVersion(resolved);
    if (!check.ok) return false;
    if (serverMajor !== undefined) {
      const major = parsePostgresClientMajor(check.stdout);
      if (major === undefined || major !== serverMajor) return false;
    }
  }
  return true;
}

async function verifyNeonExpectedAppliedId(input: {
  databaseUrl: string;
  expectedAppliedId: string;
}): Promise<void> {
  const client = new PgClient({
    connectionString: input.databaseUrl,
    connectionTimeoutMillis: 15_000,
  });
  client.on("error", () => {});
  try {
    await client.connect();
    const ledger = await installedLedger(client);
    if (!ledger) throw new Error("Migration history changed before restore");
    const latest = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM public.${ledger} ORDER BY applied_at DESC, id DESC LIMIT 1`,
    );
    if (latest.rows[0]?.id !== input.expectedAppliedId) {
      throw new Error("Migration history changed before restore");
    }
  } finally {
    await client.end().catch(() => {});
  }
}

async function verifyNeonRestoredHistory(
  input: RestorePredecessor & { databaseUrl: string; pollIntervalMs?: number },
): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const client = new PgClient({
      connectionString: input.databaseUrl,
      connectionTimeoutMillis: 5_000,
    });
    client.on("error", () => {});
    try {
      await client.connect();
      const ledger = await installedLedger(client);
      let restored: { id: string; release_hash: string } | undefined;
      if (ledger) {
        const latest = await client.query<{ id: string; release_hash: string }>(
          `SELECT id::text AS id, release_hash FROM public.${ledger} ORDER BY applied_at DESC, id DESC LIMIT 1`,
        );
        restored = latest.rows[0];
      }
      if (
        (input.expectedRestoredId !== undefined &&
          (restored?.id ?? null) !== input.expectedRestoredId) ||
        (input.expectedRestoredHash !== undefined &&
          (restored?.release_hash ?? null) !== input.expectedRestoredHash)
      ) {
        throw new Error("Restored migration history does not match expected predecessor");
      }
      return;
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message === "Restored migration history does not match expected predecessor" ||
          error.message === conflictingLedgers)
      ) {
        throw error;
      }
      lastError = error;
      await delay(input.pollIntervalMs ?? 500);
    } finally {
      await client.end().catch(() => {});
    }
  }
  throw new Error(
    `Timed out reconnecting to Neon branch after restore to verify migration history${
      lastError instanceof Error ? `: ${lastError.message}` : "."
    }`,
  );
}

/**
 * Neon branch-snapshot restore points (`#33`).
 * Snapshot branches are retained for undo and may incur Neon storage/compute cost.
 * - In `pg_dump` mode (default), undo dumps the read-only snapshot and runs the
 *   transactional local restore path (preserving live Better Auth tables and sibling
 *   databases; fails loudly with an actionable message if local `libpq` is absent).
 * - In `branch_restore` mode (explicit opt-in via `NEON_UNDO_MODE=branch_restore`),
 *   undo calls Neon's `POST /branches/{branch_id}/restore` API with `preserve_under_name`
 *   so undo works with zero local `libpq` (`pg_dump`/`pg_restore`/`psql`) installed.
 * API: https://neon.com/docs/reference/api/branches/create-project-branch
 *      https://neon.com/docs/reference/api/branches/restore-branch
 *      https://neon.com/docs/reference/api/projects/get-connection-uri
 */
export class NeonRestorePoints implements RestorePoints {
  private readonly request: typeof fetch;
  private readonly dumps: RestorePoints;
  private readonly mode: NeonRestoreMode;
  private readonly checkLibpq: (serverMajor?: number) => boolean;
  private readonly verifyAppliedId: (input: {
    databaseUrl: string;
    expectedAppliedId: string;
  }) => Promise<void>;
  private readonly verifyHash: NeonOptions["verifyRestoredHash"];

  constructor(private readonly options: NeonOptions) {
    if (!options.apiKey || !options.projectId || !options.branchId)
      throw new Error(
        "Neon restore points require NEON_API_KEY, NEON_PROJECT_ID and NEON_BRANCH_ID.",
      );
    this.request = options.fetch ?? fetch;
    this.dumps = options.dumps ?? new PgDumpRestorePoints({ directory: options.directory });
    this.mode = options.mode ?? "pg_dump";
    this.checkLibpq = options.hasLibpq ?? hasLocalLibpq;
    this.verifyAppliedId = options.verifyExpectedAppliedId ?? verifyNeonExpectedAppliedId;
    this.verifyHash = options.verifyRestoredHash;
  }

  private async api<T>(path: string, body?: unknown): Promise<T> {
    const response = await this.request(
      `https://console.neon.tech/api/v2/projects/${encodeURIComponent(this.options.projectId)}${path}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      },
    );
    if (!response.ok)
      throw new Error(`Neon restore-point request failed (HTTP ${response.status}).`);
    return (await response.json()) as T;
  }

  private async wait(operations: Operation[]) {
    const deadline = Date.now() + 120_000;
    for (let operation of operations) {
      while (operation.status !== "finished") {
        if (!["running", "scheduling"].includes(operation.status))
          throw new Error("Neon restore-point operation failed.");
        if (Date.now() >= deadline)
          throw new Error(
            "Timed out waiting for Neon restore point. Inspect the retained branch before retrying.",
          );
        await delay(this.options.pollIntervalMs ?? 500);
        ({ operation } = await this.api<{ operation: Operation }>(
          `/operations/${encodeURIComponent(operation.id)}`,
        ));
      }
    }
  }

  private async verifyTarget(databaseUrl: string) {
    const { url } = connection(databaseUrl);
    const { endpoints } = await this.api<{ endpoints: Endpoint[] }>("/endpoints");
    if (
      !endpoints.some(
        (endpoint) =>
          endpoint.host === url.hostname &&
          endpoint.branch_id === this.options.branchId &&
          endpoint.type === "read_write",
      )
    ) {
      throw new Error(
        "Database URL is not the direct writable endpoint of NEON_BRANCH_ID in NEON_PROJECT_ID.",
      );
    }
  }

  async create({
    databaseUrl,
    id,
  }: {
    databaseUrl: string;
    id: string;
  }): Promise<NeonRestorePoint> {
    checkId(id);
    await this.verifyTarget(databaseUrl);
    const result = await this.api<BranchResult>("/branches", {
      branch: { name: `restore-${id}`, parent_id: this.options.branchId },
      endpoints: [{ type: "read_only" }],
    });
    await this.wait(result.operations);
    const endpoint = result.endpoints.find(
      (value) => value.branch_id === result.branch.id && value.type === "read_only",
    );
    if (result.branch.parent_id !== this.options.branchId || !endpoint)
      throw new Error("Neon snapshot does not match the requested source branch.");
    return {
      kind: "neon",
      id,
      target: restoreTarget(databaseUrl),
      projectId: this.options.projectId,
      branchId: this.options.branchId,
      backupBranchId: result.branch.id,
      endpointId: endpoint.id,
    };
  }

  private async hasValidSnapshotLineage(
    branch: NeonBranchInfo,
    targetBranchId: string,
    snapshotId: string,
  ): Promise<boolean> {
    if (branch.parent_id === targetBranchId) return true;
    // Consecutive Neon branch restores reparent existing child snapshots directly onto
    // the `pre-undo-*` branch created by `preserve_under_name`. Fail closed on any
    // unrelated intermediate branch or renamed snapshot.
    if (!branch.parent_id || branch.name !== `restore-${snapshotId}`) return false;
    const parentResponse: { branch: NeonBranchInfo } = await this.api<{ branch: NeonBranchInfo }>(
      `/branches/${encodeURIComponent(branch.parent_id)}`,
    );
    const parent = parentResponse.branch;
    return typeof parent.name === "string" && parent.name.startsWith(`pre-undo-${targetBranchId}-`);
  }

  async restore(input: RestoreInput): Promise<void> {
    const { databaseUrl, point, force, beforeRestore } = input;
    if (
      point.kind !== "neon" ||
      point.target !== restoreTarget(databaseUrl) ||
      point.projectId !== this.options.projectId ||
      point.branchId !== this.options.branchId
    ) {
      throw new Error("Restore point does not belong to this Neon database target.");
    }
    const { expectedAppliedId, expectedRestoredId, expectedRestoredHash } =
      checkedMigrationIdentity(input);
    checkId(point.id);
    const useBranchRestore = this.mode === "branch_restore";
    if (!useBranchRestore && !this.options.dumps) {
      const serverMajor = this.options.hasLibpq
        ? undefined
        : await requireServerMajor(databaseUrl, "database restore");
      if (!this.checkLibpq(serverMajor)) {
        throw new Error(
          serverMajor !== undefined
            ? `Local PostgreSQL ${serverMajor} client tools (psql, pg_dump, pg_restore) are required to preserve live Better Auth tables during undo. Install PostgreSQL ${serverMajor} libpq tools (for example /opt/homebrew/opt/postgresql@${serverMajor}/bin or /usr/lib/postgresql/${serverMajor}/bin) and prepend them to PATH, or explicitly opt in with NEON_UNDO_MODE=branch_restore to roll back the entire Neon branch via the Neon API (note: branch_restore rolls back all databases, roles, and Better Auth tables—including revoked users/passwords/sessions—while preserving pre-undo state in a pre-undo-* branch).`
            : "Local PostgreSQL client tools (psql, pg_dump, pg_restore) are not installed. Install libpq to preserve live Better Auth tables during undo, or explicitly opt in with NEON_UNDO_MODE=branch_restore to roll back the entire Neon branch via the Neon API (note: branch_restore rolls back all databases, roles, and Better Auth tables—including revoked users/passwords/sessions—while preserving pre-undo state in a pre-undo-* branch).",
        );
      }
    }

    await this.verifyTarget(databaseUrl);
    const { branch } = await this.api<{ branch: NeonBranchInfo }>(
      `/branches/${encodeURIComponent(point.backupBranchId)}`,
    );
    const { endpoints } = await this.api<{ endpoints: Endpoint[] }>("/endpoints");
    const endpoint = endpoints.find(
      (value) =>
        value.id === point.endpointId &&
        value.branch_id === point.backupBranchId &&
        value.type === "read_only",
    );
    const lineageOk = await this.hasValidSnapshotLineage(branch, point.branchId, point.id);
    if (
      branch.id !== point.backupBranchId ||
      !lineageOk ||
      !endpoint ||
      endpoints.some(
        (value) => value.branch_id === point.backupBranchId && value.type === "read_write",
      )
    ) {
      throw new Error("Snapshot branch lineage or read-only endpoint changed.");
    }

    if (useBranchRestore) {
      const { databases } = await this.api<{ databases: NeonDatabaseInfo[] }>(
        `/branches/${encodeURIComponent(point.branchId)}/databases`,
      );
      if (databases.length > 1 && force !== true) {
        const names = databases.map((db) => db.name).join(", ");
        throw new Error(
          `Refusing Neon branch_restore on shared branch "${point.branchId}" containing multiple databases (${names}). Neon branch restore rolls back every database, role, and Better Auth schema on the branch. Re-run with --force to proceed.`,
        );
      }
      if (expectedAppliedId !== undefined) {
        await this.verifyAppliedId({ databaseUrl, expectedAppliedId });
      }
      const preservedName = `pre-undo-${point.branchId}-${point.id.slice(0, 32)}-${randomUUID().slice(0, 8)}`;
      console.warn(
        `[arrusted] Restoring Neon branch ${point.branchId} from snapshot ${point.backupBranchId} via Neon API (NEON_UNDO_MODE=branch_restore; no local libpq required). Pre-undo state will be preserved in branch "${preservedName}". Note: Neon branch restore rolls back all databases, roles, and Better Auth tables (including user removals, password resets, and sessions) on this branch.`,
      );
      // Keep the coordinator's Postgres advisory lock held across the Neon API call:
      // Neon's compute restart terminates the connection atomically, closing any
      // concurrent-migration window before the restore completes.
      const restored = await this.api<RestoreBranchResult>(
        `/branches/${encodeURIComponent(point.branchId)}/restore`,
        {
          source_branch_id: point.backupBranchId,
          preserve_under_name: preservedName,
        },
      );
      await this.wait(restored.operations ?? []);
      if (expectedRestoredHash !== undefined && this.verifyHash) {
        await this.verifyHash({
          databaseUrl,
          expectedRestoredHash,
          ...(expectedRestoredId === undefined ? {} : { expectedRestoredId }),
        });
      } else if (expectedRestoredId !== undefined || expectedRestoredHash !== undefined) {
        await verifyNeonRestoredHistory({
          databaseUrl,
          expectedRestoredId,
          expectedRestoredHash,
          pollIntervalMs: this.options.pollIntervalMs,
        });
      }
      return;
    }

    const { env } = connection(databaseUrl);
    const params = new URLSearchParams({
      branch_id: point.backupBranchId,
      endpoint_id: point.endpointId,
      database_name: env.PGDATABASE!,
      role_name: env.PGUSER!,
      pooled: "false",
    });
    const { uri } = await this.api<{ uri: string }>(`/connection_uri?${params}`);
    const source = connection(uri);
    if (
      source.url.hostname !== endpoint.host ||
      source.env.PGDATABASE !== env.PGDATABASE ||
      source.env.PGUSER !== env.PGUSER
    ) {
      throw new Error("Snapshot connection does not match its verified branch and database.");
    }
    const snapshot = await this.dumps.create({ databaseUrl: uri, id: `neon-${randomUUID()}` });
    if (snapshot.kind !== "pg_dump")
      throw new Error("Neon snapshot must be materialized as a PostgreSQL archive.");
    // Transfer target binding only after the provider verifies snapshot lineage.
    await this.dumps.restore({
      databaseUrl,
      point: { ...snapshot, target: point.target },
      expectedAppliedId,
      expectedRestoredHash,
      ...(expectedRestoredId === undefined ? {} : { expectedRestoredId }),
      beforeRestore,
    });
  }
}

export function restorePointsFromEnvironment(directory?: string): RestorePoints {
  const {
    NEON_API_KEY: apiKey,
    NEON_PROJECT_ID: projectId,
    NEON_BRANCH_ID: branchId,
    NEON_UNDO_MODE: rawMode,
  } = process.env;
  if (apiKey || projectId || branchId) {
    if (!apiKey || !projectId || !branchId)
      throw new Error(
        "Set all three Neon restore-point environment variables, or none for pg_dump.",
      );
    const trimmedMode = rawMode?.trim();
    let mode: NeonRestoreMode = "pg_dump";
    if (trimmedMode) {
      if (trimmedMode !== "branch_restore" && trimmedMode !== "pg_dump") {
        throw new Error(
          `Invalid NEON_UNDO_MODE "${trimmedMode}". Expected "pg_dump" or "branch_restore".`,
        );
      }
      mode = trimmedMode;
    }
    return new NeonRestorePoints({ apiKey, projectId, branchId, directory, mode });
  }
  return new PgDumpRestorePoints({ directory });
}
