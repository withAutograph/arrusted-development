// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { clearReleaseVerificationCache, verifyCheckedRelease } from "../release-verification";

function sha256(value: string | Buffer): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function createReleaseFixture(): { dir: string; sourceCue: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "release-verification-test-"));
  const releaseDir = path.join(dir, "release");
  const sourceCue = path.join(dir, "app.cue");
  const cueContent = 'package app\napp_id: "demo"\n';
  writeFileSync(sourceCue, cueContent);

  const sourceHash = sha256(cueContent);
  const sources = { "app.cue": sourceHash };
  const artifact = {
    schema: { app_id: "demo", version: "1.0.0" },
    client: { version: 1 },
  };
  const files: Record<string, string> = {
    "app-artifact.json": JSON.stringify(artifact),
    "sql-manifest.json": JSON.stringify({ artifacts: [] }),
    "sql-bundle.sql": "-- sql bundle\n",
    "transition-plan.json": JSON.stringify({ steps: [] }),
    "transition-contract.json": JSON.stringify({ contract: 1 }),
    "runtime-coverage.json": JSON.stringify({ covered: true }),
    "cue-to-sql-source-map.json": JSON.stringify({ sources }),
    "operation-manifest.json": JSON.stringify({ operations: [] }),
    "data-operations.ts": "export const definition = {};\n",
    "data-operations.md": "# Operations\n",
    "data-server.ts": "export const server = {};\n",
  };
  const manifest = {
    app: "demo",
    schema_version: "1.0.0",
    sources,
    hashes: {
      source: sha256(JSON.stringify(sources)),
      client: sha256(JSON.stringify(artifact.client)),
      server_bindings: sha256(files["data-server.ts"]!),
      operations: sha256(files["operation-manifest.json"]!),
      bindings: sha256(files["data-operations.ts"]!),
      operation_docs: sha256(files["data-operations.md"]!),
      schema: sha256(files["app-artifact.json"]!),
      plan: sha256(files["transition-plan.json"]!),
      transition_contract: sha256(files["transition-contract.json"]!),
      bundle: sha256(files["sql-bundle.sql"]!),
      coverage: sha256(files["runtime-coverage.json"]!),
      sql_manifest: sha256(files["sql-manifest.json"]!),
      source_map: sha256(files["cue-to-sql-source-map.json"]!),
    },
  };
  mkdirSync(releaseDir);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(releaseDir, name), content);
  }
  writeFileSync(path.join(releaseDir, "release-manifest.json"), JSON.stringify(manifest));
  return { dir: releaseDir, sourceCue };
}

const tempDirs: string[] = [];

afterEach(() => {
  clearReleaseVerificationCache();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("verifyCheckedRelease", () => {
  test("allows missing sql-bundle.sql and sql-manifest.json at runtime by default, but rejects when requireSqlAssets is true", () => {
    const { dir, sourceCue } = createReleaseFixture();
    tempDirs.push(path.dirname(dir));

    unlinkSync(path.join(dir, "sql-bundle.sql"));
    unlinkSync(path.join(dir, "sql-manifest.json"));

    const runtimeManifest = verifyCheckedRelease(dir, sourceCue);
    expect(runtimeManifest.app).toBe("demo");

    expect(() => verifyCheckedRelease(dir, sourceCue, { requireSqlAssets: true })).toThrow(
      /missing: \[sql-bundle\.sql, sql-manifest\.json\]/,
    );
  });

  test("still verifies sql-bundle.sql checksum when present on disk even with requireSqlAssets: false", () => {
    const { dir, sourceCue } = createReleaseFixture();
    tempDirs.push(path.dirname(dir));

    writeFileSync(path.join(dir, "sql-bundle.sql"), "-- tampered\n");
    expect(() => verifyCheckedRelease(dir, sourceCue)).toThrow(/sql-bundle\.sql checksum/);
  });

  test("memoizes verification in production and skips cache outside production", () => {
    const { dir, sourceCue } = createReleaseFixture();
    tempDirs.push(path.dirname(dir));

    vi.stubEnv("NODE_ENV", "production");
    const first = verifyCheckedRelease(dir, sourceCue);
    expect(first.app).toBe("demo");
    expect(verifyCheckedRelease(dir, sourceCue, { requireSqlAssets: true }).app).toBe("demo");

    // Mutate disk after production verification: runtime cache hit avoids re-reading disk.
    writeFileSync(path.join(dir, "data-server.ts"), "// mutated\n");
    const cached = verifyCheckedRelease(dir, sourceCue);
    expect(cached).toBe(first);

    // Strict installation checks (`requireSqlAssets: true`) are never memoized, even in production.
    expect(() => verifyCheckedRelease(dir, sourceCue, { requireSqlAssets: true })).toThrow(
      /checksum/,
    );

    // Outside production (dev/test), edits are detected immediately by the stat fingerprint cache.
    vi.stubEnv("NODE_ENV", "development");
    expect(() => verifyCheckedRelease(dir, sourceCue)).toThrow(/checksum/);
  });

  test("caches verification in development by file stat fingerprint and invalidates on edits", () => {
    const { dir, sourceCue } = createReleaseFixture();
    tempDirs.push(path.dirname(dir));

    vi.stubEnv("NODE_ENV", "development");
    const first = verifyCheckedRelease(dir, sourceCue);
    expect(first.app).toBe("demo");

    // Cache hit returns the exact same manifest object without re-parsing JSON.
    const second = verifyCheckedRelease(dir, sourceCue);
    expect(second).toBe(first);

    // Mutate a release file even with the exact same byte length; advance mtime so
    // coarse-tick Linux filesystems deterministically register the change.
    const serverFile = path.join(dir, "data-server.ts");
    writeFileSync(serverFile, "export const server = {a};\n".slice(0, 26));
    const future = new Date(Date.now() + 2000);
    utimesSync(serverFile, future, future);
    expect(() => verifyCheckedRelease(dir, sourceCue)).toThrow(/checksum/);
  });

  test("invalidates development stat cache when sourceCue changes", () => {
    const { dir, sourceCue } = createReleaseFixture();
    tempDirs.push(path.dirname(dir));

    vi.stubEnv("NODE_ENV", "development");
    const first = verifyCheckedRelease(dir, sourceCue);
    expect(first.app).toBe("demo");
    expect(verifyCheckedRelease(dir, sourceCue)).toBe(first);

    writeFileSync(sourceCue, 'package app\napp_id: "changed"\n');
    expect(() => verifyCheckedRelease(dir, sourceCue)).toThrow(/stale/);
  });
});
