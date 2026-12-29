import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileSchema,
  type CompiledSchemaResult,
} from "../../../generated-app-runtime/compile-schema";
import { refreshSkills, runCreateCli } from "./create";
import {
  identityMode,
  migrate,
  migrationSettings,
  rehearse,
  undo,
  type MigrationInput,
} from "./migrate";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

function readOwnVersion(): string {
  for (const rel of ["../package.json", "./package.json"]) {
    const candidate = path.resolve(moduleDir, rel);
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { version?: string };
      if (parsed.version) return parsed.version;
    }
  }
  return "0.4.2";
}

function detectGitProvenance(cwd: string): { sourceCommit: string; sourceDirty: boolean } {
  const explicitCommit =
    process.env.SOURCE_COMMIT?.trim() || process.env.VERCEL_GIT_COMMIT_SHA?.trim();
  const explicitDirty = process.env.SOURCE_DIRTY === "true";
  if (explicitCommit) {
    return { sourceCommit: explicitCommit, sourceDirty: explicitDirty };
  }
  try {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (commit) {
      const status = execFileSync("git", ["status", "--porcelain"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      return { sourceCommit: commit, sourceDirty: status.length > 0 };
    }
  } catch {
    // Consumer directory may not have an initialized git commit yet.
  }
  return { sourceCommit: "local-workspace", sourceDirty: explicitDirty };
}

type CompiledGrant = {
  model: string;
  operations: string[];
  read_fields: string[];
  write_fields: string[];
};

function compileAuthorizationWarning(compiled: CompiledSchemaResult): string | undefined {
  const artifact = JSON.parse(
    readFileSync(path.join(compiled.directory, "app-artifact.json"), "utf8"),
  ) as {
    schema: { app_id: string; customer_id: string; version: string };
    extras: { authorization_policy?: { roles?: { id: string }[]; grants: CompiledGrant[] } };
  };
  const { schema, extras } = artifact;
  if (
    schema.app_id !== compiled.app ||
    schema.customer_id !== compiled.customerId ||
    schema.version !== compiled.version
  ) {
    return;
  }
  const policy = extras.authorization_policy;
  if (!policy) {
    if (compiled.acknowledgedNoAuthorization === true) return;
    return "Warning: The manifest has no authorization policy. Tenant isolation still applies. Add an authorization block to enforce model, field, and record permissions within each tenant.";
  }

  const warnings: string[] = [];
  if (Array.isArray(policy.roles) && policy.roles.length > 1) {
    const candidateRole = process.env.APP_KERNEL_ROLE?.trim() || "member";
    if (!policy.roles.some((r) => r.id === candidateRole)) {
      warnings.push(
        `Warning: Declared authorization.roles does not include first-install default '${candidateRole}'. Set APP_KERNEL_ROLE to one of [${policy.roles.map((r) => r.id).join(", ")}] before running arrusted migrate (existing Better Auth databases preserve their installed default).`,
      );
    }
  }

  // Count possible read coverage across the whole declared policy. Membership
  // and record predicates are evaluated by the kernel for each actual write.
  const models = new Map<string, { read: Set<string>; write: Set<string> }>();
  for (const grant of policy.grants) {
    const fields = models.get(grant.model) ?? { read: new Set<string>(), write: new Set<string>() };
    models.set(grant.model, fields);
    if (grant.operations.includes("read")) {
      for (const field of grant.read_fields) fields.read.add(field);
    }
    const writesFields = grant.operations.includes("create") || grant.operations.includes("update");
    if (writesFields || grant.operations.includes("delete")) fields.write.add("$id");
    if (writesFields) {
      for (const field of grant.write_fields) fields.write.add(field);
    }
  }

  const uncovered: string[] = [];
  for (const [model, { read, write }] of models) {
    // An unreadable identity blocks all ordinary writes on this model.
    const missing =
      write.has("$id") && !read.has("$id")
        ? ["$id"]
        : [...write].filter((field) => !read.has(field)).sort();
    if (missing.length) uncovered.push(`${model} (${missing.join(", ")})`);
  }
  if (uncovered.length) {
    warnings.push(
      `Warning: No declared read grant covers ${uncovered.sort().join(", ")}. Ordinary writes that require those fields cannot succeed under this policy.`,
    );
  }
  return warnings.length ? warnings.join("\n") : undefined;
}

export async function runCoreCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const [subcommand, ...rest] = argv;
  if (!subcommand || subcommand === "--help" || subcommand === "-h") {
    console.log(
      [
        "Usage:",
        "  arrusted create [dir] [--name <name>] [--brief <text>] [--agent <claude|codex|cursor>] [--github <owner/repo>] [--deploy <yes|no>] [--no-git]",
        "  arrusted skills refresh",
        "  arrusted compile [--schema <path>] [--out <dir>] [--catalog <file>]",
        "  arrusted migrate [apply] [--release <dir>] [--allow-retire]",
        "    ARRUSTED_IDENTITY=app uses app-managed identity (default: better-auth)",
        "  arrusted migrate:undo --accept-data-loss [--force]",
        "  arrusted migrate undo --accept-data-loss [--force]",
        "  arrusted migrate:rehearse [--release <dir>] [--allow-retire]",
        "  arrusted auth people <add|set-role|reset-password|reset-link|remove> <email> [options]",
      ].join("\n"),
    );
    return;
  }

  if (subcommand === "skills") {
    if (rest.length !== 1 || rest[0] !== "refresh")
      throw new Error("Usage: arrusted skills refresh");
    const { updated, backup } = refreshSkills(process.cwd());
    console.log(updated ? `Updated ${updated} skill files.` : "Arrusted skills are up to date.");
    if (backup) console.log(`Review and reapply local edits from ${backup}`);
    return;
  }

  if (subcommand === "create") {
    await runCreateCli(rest);
    return;
  }

  if (subcommand === "auth") {
    if (rest.length === 0 || rest[0] === "--help" || rest[0] === "-h") {
      console.log(
        [
          "Usage:",
          "  arrusted auth people add <email> [--name <name>] [--role <role>]... [--org <orgId>] [--schema <auth_schema>]",
          "  arrusted auth people set-role <email> --role <role> [--role <role>]... [--org <orgId>] [--schema <auth_schema>]",
          "  arrusted auth people reset-password <email> [--org <orgId>] [--schema <auth_schema>]",
          "  arrusted auth people reset-link <email> [--org <orgId>] [--schema <auth_schema>] [--origin <url>] [--reset-path <path>] [--expires <seconds>]",
          "  arrusted auth people remove <email> [--org <orgId>] [--schema <auth_schema>]",
        ].join("\n"),
      );
      return;
    }
    if (identityMode(process.env.ARRUSTED_IDENTITY?.trim()) === "app")
      throw new Error("Manage people in your own identity service when ARRUSTED_IDENTITY=app.");
    let runAuthCli: (argv: string[]) => Promise<void>;
    try {
      ({ runAuthCli } = await import("./auth/cli"));
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/better-auth/iu.test(msg)) {
        throw new Error(
          "arrusted auth requires the optional peer dependency 'better-auth'. Install it with: bun add better-auth (or npm install better-auth).",
        );
      }
      throw error;
    }
    await runAuthCli(rest);
    return;
  }

  if (subcommand === "compile") {
    let schemaPath = path.resolve(process.cwd(), "schema");
    let outDir = path.resolve(process.cwd(), ".generated/release");
    let catalogPath: string | undefined;
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!;
      const next = rest[i + 1];
      if (
        (arg === "--schema" || arg === "--out" || arg === "--catalog") &&
        next &&
        !next.startsWith("--")
      ) {
        i += 1;
        if (arg === "--schema") schemaPath = path.resolve(process.cwd(), next);
        else if (arg === "--out") outDir = path.resolve(process.cwd(), next);
        else if (arg === "--catalog") catalogPath = path.resolve(process.cwd(), next);
      } else {
        throw new Error(
          "Usage: arrusted compile [--schema <path>] [--out <dir>] [--catalog <file>]",
        );
      }
    }
    const { sourceCommit, sourceDirty } = detectGitProvenance(process.cwd());
    const compiled = compileSchema({
      schemaPath,
      outDir,
      ...(catalogPath ? { catalogPath } : {}),
      packageVersion: readOwnVersion(),
      runtimeModuleSpecifier: "arrusted",
      sourceCommit,
      sourceDirty,
    });
    console.log(`Compiled ${compiled.app} ${compiled.version} into ${compiled.directory}`);
    try {
      const warning = compileAuthorizationWarning(compiled);
      if (warning) console.warn(warning);
    } catch {
      // An unavailable diagnostic must not change a successful compile's exit status.
    }
    return;
  }

  const normalizedCmd =
    subcommand === "migrate:undo"
      ? "undo"
      : subcommand === "migrate:rehearse"
        ? "rehearse"
        : subcommand === "migrate"
          ? "migrate"
          : undefined;
  if (!normalizedCmd) {
    throw new Error(`Unknown command: ${subcommand}`);
  }

  let mode: "apply" | "undo" | "rehearse" =
    normalizedCmd === "undo" ? "undo" : normalizedCmd === "rehearse" ? "rehearse" : "apply";
  let releaseDirectory = path.resolve(process.cwd(), ".generated/release");
  let explicitRelease = false;
  let allowRetire = false;
  let force = false;
  let acceptDataLoss = false;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (
      normalizedCmd === "migrate" &&
      i === 0 &&
      (arg === "apply" || arg === "undo" || arg === "rehearse")
    ) {
      mode = arg;
      continue;
    }
    if (arg === "--allow-retire") {
      allowRetire = true;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--accept-data-loss") {
      acceptDataLoss = true;
    } else if (arg === "--release" && rest[i + 1] && !rest[i + 1]!.startsWith("--")) {
      releaseDirectory = path.resolve(process.cwd(), rest[i + 1]!);
      explicitRelease = true;
      i += 1;
    } else {
      throw new Error(`Unknown migration option: ${arg}`);
    }
  }

  const databaseUrl = process.env.MIGRATION_DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("MIGRATION_DATABASE_URL is required.");
  }

  if (mode === "undo") {
    if (allowRetire) throw new Error("--allow-retire is not valid with undo.");
    if (explicitRelease) throw new Error("--release is not valid with undo.");
    const result = await undo({ databaseUrl, acceptDataLoss, force });
    console.log(
      `Database and applied-schema record restored (source commit ${result.sourceCommit}).${result.sourceDirty ? " That build included uncommitted schema edits; restore those source files too." : ""} Use the matching code and verify reads before resuming writes.`,
    );
    return;
  }
  if (force) {
    throw new Error("--force is only valid with undo.");
  }
  if (acceptDataLoss) {
    throw new Error("--accept-data-loss is only valid with undo.");
  }

  const appDatabaseUrl = process.env.APP_DATABASE_URL?.trim() || undefined;
  if (!appDatabaseUrl) {
    throw new Error("APP_DATABASE_URL is required.");
  }

  const baseInput: MigrationInput = {
    databaseUrl,
    releaseDirectory,
    ...migrationSettings(databaseUrl, appDatabaseUrl),
    ...(allowRetire ? { allowRetire: true } : {}),
  };

  if (mode === "rehearse") {
    const productionDatabaseUrl = process.env.PRODUCTION_APP_DATABASE_URL?.trim();
    if (!productionDatabaseUrl) {
      throw new Error("PRODUCTION_APP_DATABASE_URL is required for rehearsal.");
    }
    if (!appDatabaseUrl) {
      throw new Error("APP_DATABASE_URL is required for rehearsal.");
    }
    await rehearse({
      ...baseInput,
      runtimeDatabaseUrl: appDatabaseUrl,
      productionDatabaseUrl,
    });
    console.log("Migration rehearsal passed.");
    return;
  }

  const result = await migrate(baseInput);
  console.log(result.applied ? "Migration applied." : "Schema already up to date.");
}

if (import.meta.main) {
  runCoreCli().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
