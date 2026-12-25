import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

type ReleaseManifest = {
  app: string;
  schema_version: string;
  sources: Record<string, string>;
  hashes: Record<string, string>;
};

const releaseMembers = [
  "app-artifact.json",
  "sql-manifest.json",
  "sql-bundle.sql",
  "transition-plan.json",
  "transition-contract.json",
  "runtime-coverage.json",
  "cue-to-sql-source-map.json",
  "release-manifest.json",
  "operation-manifest.json",
  "data-operations.ts",
  "data-operations.md",
  "data-server.ts",
] as const;
const releaseHashMembers = {
  server_bindings: "data-server.ts",
  operations: "operation-manifest.json",
  bindings: "data-operations.ts",
  operation_docs: "data-operations.md",
  schema: "app-artifact.json",
  plan: "transition-plan.json",
  transition_contract: "transition-contract.json",
  bundle: "sql-bundle.sql",
  coverage: "runtime-coverage.json",
  sql_manifest: "sql-manifest.json",
  source_map: "cue-to-sql-source-map.json",
} as const;
const releaseHashKeys = ["source", ...Object.keys(releaseHashMembers), "client"] as const;

function sha256(value: Buffer): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

/**
 * Reject incomplete, altered, or stale checked releases before application code uses one.
 * Next's app config includes the CUE source and selected immutable release and
 * excludes historical releases inferred from these dynamic filesystem reads.
 */
function formatMemberMismatch(actual: readonly string[], expected: readonly string[]): string {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const unexpected = actual.filter((name) => !expectedSet.has(name));
  const missing = expected.filter((name) => !actualSet.has(name));
  const parts: string[] = [];
  if (unexpected.length > 0) parts.push(`unexpected: [${unexpected.join(", ")}]`);
  if (missing.length > 0) parts.push(`missing: [${missing.join(", ")}]`);
  return parts.length > 0 ? ` (${parts.join("; ")})` : "";
}

export type VerifyCheckedReleaseOptions = {
  /**
   * Require `sql-bundle.sql` and `sql-manifest.json` to be present on disk.
   * Defaults to `false` so serverless runtimes that exclude migration-only SQL
   * assets from bundle tracing can still verify the runtime release members.
   * When SQL assets are present on disk, their checksums are always verified.
   */
  requireSqlAssets?: boolean;
};

const sqlOnlyReleaseMembers = new Set<string>(["sql-bundle.sql", "sql-manifest.json"]);
const verifiedReleaseCache = new Map<string, ReleaseManifest>();
const devVerifiedReleaseCache = new Map<
  string,
  { fingerprint: string; manifest: ReleaseManifest }
>();

/** Clear the in-process release verification caches (primarily for tests). */
export function clearReleaseVerificationCache(): void {
  verifiedReleaseCache.clear();
  devVerifiedReleaseCache.clear();
}

function statReleaseFingerprint(releaseDirectory: string, sourceCue?: string): string | null {
  let names: string[];
  try {
    names = readdirSync(releaseDirectory).sort();
  } catch {
    return null;
  }
  const expected = expectedReleaseMembers(new Set(names), false);
  if (names.join("\n") !== expected.join("\n")) return null;
  const parts: string[] = [];
  for (const name of names) {
    try {
      const st = statSync(path.join(releaseDirectory, name), { bigint: true });
      parts.push(`${name}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`);
    } catch {
      return null;
    }
  }
  if (sourceCue) {
    try {
      const resolvedCue = path.resolve(sourceCue);
      const st = statSync(resolvedCue, { bigint: true });
      parts.push(`cue:${resolvedCue}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`);
    } catch {
      return null;
    }
  }
  return parts.join("\n");
}

function expectedReleaseMembers(
  presentNames: ReadonlySet<string>,
  requireSqlAssets: boolean,
): string[] {
  return releaseMembers
    .filter(
      (name) => requireSqlAssets || !sqlOnlyReleaseMembers.has(name) || presentNames.has(name),
    )
    .toSorted();
}

/**
 * Capture every release member from disk once, verify the snapshot without
 * memoization, and return both the verified manifest and the exact buffers so
 * installers never reopen mutable paths after verification.
 */
export function readAndVerifyCheckedRelease(
  releaseDirectory: string,
  sourceCue?: string,
  options: VerifyCheckedReleaseOptions = {},
): { manifest: ReleaseManifest; members: ReadonlyMap<string, Buffer> } {
  const requireSqlAssets = options.requireSqlAssets === true;
  const names = readdirSync(releaseDirectory).sort();
  const expected = expectedReleaseMembers(new Set(names), requireSqlAssets);
  if (names.join("\n") !== expected.join("\n"))
    throw new Error(
      `Generated release ${releaseDirectory} has unexpected or missing members${formatMemberMismatch(names, expected)}`,
    );
  const members = new Map(
    expected.map((name) => [
      name,
      // Callers package the selected release explicitly; tracing this dynamic
      // path would pull the whole project into every server function.
      readFileSync(
        /* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ releaseDirectory, name),
      ),
    ]),
  );
  const manifest = verifyCheckedReleaseMembers(members, sourceCue, options);
  return { manifest, members };
}

export function verifyCheckedRelease(
  releaseDirectory: string,
  sourceCue?: string,
  options: VerifyCheckedReleaseOptions = {},
): ReleaseManifest {
  const requireSqlAssets = options.requireSqlAssets === true;
  const resolvedDir = path.resolve(releaseDirectory);
  const resolvedCue = sourceCue ? path.resolve(sourceCue) : "";
  const cacheKey = !requireSqlAssets ? `${resolvedDir}\0${resolvedCue}` : null;
  // Memoize immutable runtime serving checks in production without touching disk;
  // strict SQL installation verification (`requireSqlAssets: true`) always re-reads disk.
  if (cacheKey !== null && process.env.NODE_ENV === "production") {
    const cached = verifiedReleaseCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const { manifest } = readAndVerifyCheckedRelease(releaseDirectory, sourceCue, options);
    verifiedReleaseCache.set(cacheKey, manifest);
    return manifest;
  }
  if (cacheKey !== null) {
    const fingerprint = statReleaseFingerprint(releaseDirectory, sourceCue);
    if (fingerprint !== null) {
      const cached = devVerifiedReleaseCache.get(cacheKey);
      if (cached !== undefined && cached.fingerprint === fingerprint) return cached.manifest;
      const { manifest } = readAndVerifyCheckedRelease(releaseDirectory, sourceCue, options);
      // Store the pre-read stat fingerprint so an edit racing the read cannot be cached as current.
      devVerifiedReleaseCache.set(cacheKey, { fingerprint, manifest });
      return manifest;
    }
  }
  const { manifest } = readAndVerifyCheckedRelease(releaseDirectory, sourceCue, options);
  return manifest;
}

/** Verify an already captured release snapshot without rereading mutable paths. */
export function verifyCheckedReleaseMembers(
  members: ReadonlyMap<string, Buffer>,
  sourceCue?: string,
  options: VerifyCheckedReleaseOptions = {},
): ReleaseManifest {
  const requireSqlAssets = options.requireSqlAssets === true;
  const names = [...members.keys()].sort();
  const expected = expectedReleaseMembers(new Set(names), requireSqlAssets);
  if (names.join("\n") !== expected.join("\n"))
    throw new Error(
      `Generated release snapshot has unexpected or missing members${formatMemberMismatch(names, expected)}`,
    );
  const member = (name: (typeof releaseMembers)[number]) => {
    const value = members.get(name);
    if (!value) throw new Error(`Generated release snapshot is missing ${name}`);
    return value;
  };
  const manifest = JSON.parse(member("release-manifest.json").toString("utf8")) as ReleaseManifest;
  const hashKeys = Object.keys(manifest.hashes ?? {}).sort();
  if (hashKeys.join("\n") !== releaseHashKeys.toSorted().join("\n"))
    throw new Error("Generated release manifest has missing or unknown hash entries");
  for (const [name, memberName] of Object.entries(releaseHashMembers)) {
    const bytes = members.get(memberName);
    if (bytes === undefined) {
      if (!requireSqlAssets && sqlOnlyReleaseMembers.has(memberName)) continue;
      throw new Error(`Generated release snapshot is missing ${memberName}`);
    }
    if (sha256(bytes) !== manifest.hashes[name])
      throw new Error(
        `Generated release member ${memberName} checksum does not match its manifest`,
      );
  }
  const artifact = JSON.parse(member("app-artifact.json").toString("utf8")) as {
    client?: unknown;
    schema?: { version?: string; app_id?: string };
  };
  if (
    artifact.schema?.version !== manifest.schema_version ||
    artifact.schema?.app_id !== manifest.app
  )
    throw new Error("Generated release identity disagrees with its artifact");
  const sourceMap = JSON.parse(member("cue-to-sql-source-map.json").toString("utf8")) as {
    sources: Record<string, string>;
  };
  if (JSON.stringify(sourceMap.sources) !== JSON.stringify(manifest.sources))
    throw new Error("Generated release source map disagrees with its manifest");
  if (sha256(Buffer.from(JSON.stringify(sourceMap.sources))) !== manifest.hashes.source)
    throw new Error("Generated release source checksum does not match its manifest");
  if (sha256(Buffer.from(JSON.stringify(artifact.client ?? null))) !== manifest.hashes.client)
    throw new Error("Generated release client checksum does not match its manifest");
  if (sourceCue) {
    const normalizedSourceCue = path.resolve(sourceCue).split(path.sep).join("/");
    const source = Object.entries(sourceMap.sources).find(
      ([name]) => normalizedSourceCue === name || normalizedSourceCue.endsWith(`/${name}`),
    );
    if (!source || sha256(readFileSync(sourceCue)) !== source[1])
      throw new Error("Generated release is stale for its app-owned CUE source");
  }
  return manifest;
}
