import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileSchema,
  type CompiledSchemaResult,
} from "../../../../packages/generated-app-runtime/compile-schema";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const vpBin = path.join(repoRoot, "node_modules/.bin/vp");

export function formatGeneratedOperations(sourcePath: string): Buffer {
  const scratch = mkdtempSync(path.join(tmpdir(), "format-generated-ops-"));
  try {
    const tempFile = path.join(scratch, "data-operations.ts");
    copyFileSync(sourcePath, tempFile);
    const formatted = spawnSync(vpBin, ["fmt", tempFile], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    if (formatted.status !== 0) {
      throw new Error(
        `Failed to format generated data-operations.ts: ${formatted.stderr || formatted.stdout}`,
      );
    }
    return readFileSync(tempFile);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export type FixtureReleaseOptions = {
  schemaVersion?: string;
};

/**
 * Compile a test-owned CUE schema fixture into a release directory using the
 * canonical `compileSchema()` pipeline.
 */
export function buildGeneratedRelease(
  _app: string,
  outputRoot: string,
  inputs: string[],
  repositoryRoot = repoRoot,
  compilerEnvironment: NodeJS.ProcessEnv = process.env,
  predecessors: readonly string[] = [],
  options: FixtureReleaseOptions = {},
): CompiledSchemaResult {
  const schemaInputs = inputs.filter(
    (input) =>
      input.endsWith(".cue") &&
      !input.endsWith("/app-manifest.cue") &&
      !input.endsWith("/app-selection.cue"),
  );
  if (schemaInputs.length !== 1) {
    throw new Error(`Expected exactly one fixture .cue input, got: ${schemaInputs.join(", ")}`);
  }
  const schemaPath = path.resolve(repositoryRoot, schemaInputs[0]!);
  const explicitVersion =
    options.schemaVersion ?? readFileSync(schemaPath, "utf8").match(/\bversion:\s*"([^"]+)"/)?.[1];
  const outDir = explicitVersion ? path.join(outputRoot, explicitVersion) : outputRoot;
  const compilerBinary =
    compilerEnvironment.SCHEMA_COMPILER_BIN ||
    compilerEnvironment.ARRUSTED_SCHEMA_COMPILER_BIN ||
    undefined;
  const cueBinary = compilerEnvironment.ARRUSTED_CUE_BIN || undefined;

  return compileSchema({
    schemaPath,
    outDir,
    ...(explicitVersion ? { schemaVersion: explicitVersion } : {}),
    predecessors,
    ...(compilerBinary ? { compilerBinary } : {}),
    ...(cueBinary ? { cueBinary } : {}),
    appManifestCuePath: path.join(repoRoot, "packages/schema-compiler/cue/app-manifest.cue"),
    appSelectionCuePath: path.join(repoRoot, "packages/schema-compiler/cue/app-selection.cue"),
    authSchemaSqlPath: path.join(repoRoot, "packages/auth/schema.sql"),
    membershipSqlPath: path.join(repoRoot, "packages/auth/single-organization-membership.sql"),
  });
}
