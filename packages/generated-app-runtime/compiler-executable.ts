import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const moduleRequire = createRequire(import.meta.url);

export function resolvePlatformCliBinary(
  binaryName: "schema-compiler" | "cue",
): string | undefined {
  const pkgName = `@arrusted/cli-${process.platform}-${process.arch}/package.json`;
  try {
    const pkgJsonPath = moduleRequire.resolve(pkgName);
    const exeName = process.platform === "win32" ? `${binaryName}.exe` : binaryName;
    const candidate = path.join(path.dirname(pkgJsonPath), "bin", exeName);
    if (existsSync(candidate)) return candidate;
  } catch {
    // Optional platform binary package is not installed; fall back to env/monorepo/PATH.
  }
  return undefined;
}

let workspaceCompiler: { key: string; executable: string } | undefined;

export function buildWorkspaceSchemaCompiler(repoRoot: string, env: NodeJS.ProcessEnv): string {
  const targetDir = path.resolve(repoRoot, env.CARGO_TARGET_DIR || "target");
  const key = JSON.stringify([repoRoot, targetDir, env.CARGO_BUILD_TARGET]);
  if (workspaceCompiler?.key === key && existsSync(workspaceCompiler.executable)) {
    return workspaceCompiler.executable;
  }

  const build = spawnSync(
    "cargo",
    ["build", "--quiet", "-p", "schema-compiler", "--message-format=json-render-diagnostics"],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...env, CARGO_TARGET_DIR: targetDir },
    },
  );
  if (build.status !== 0) {
    throw new Error(
      `Failed to build schema-compiler: ${build.stderr?.trim() || build.error?.message || "unknown error"}`,
    );
  }

  for (const line of build.stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    const message = JSON.parse(line) as {
      reason?: string;
      target?: { name?: string };
      executable?: string | null;
    };
    if (
      message.reason === "compiler-artifact" &&
      message.target?.name === "schema-compiler" &&
      typeof message.executable === "string" &&
      existsSync(message.executable)
    ) {
      workspaceCompiler = { key, executable: message.executable };
      return message.executable;
    }
  }
  throw new Error(`Cargo built no schema-compiler executable under ${targetDir}.`);
}

export function resolveCompilerExecutable(
  repoRoot: string,
  env: NodeJS.ProcessEnv,
  explicitBinary?: string,
): string {
  const envBinary = env.ARRUSTED_SCHEMA_COMPILER_BIN?.trim();
  if (explicitBinary || envBinary) {
    const resolved = path.resolve((explicitBinary ?? envBinary)!);
    if (!existsSync(resolved)) {
      throw new Error(`Configured schema-compiler binary does not exist: ${resolved}`);
    }
    return resolved;
  }

  const platformCompiler = resolvePlatformCliBinary("schema-compiler");
  if (platformCompiler) return platformCompiler;

  return existsSync(path.join(repoRoot, "Cargo.toml"))
    ? buildWorkspaceSchemaCompiler(repoRoot, env)
    : "schema-compiler";
}
