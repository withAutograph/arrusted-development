import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { createApp, type CreateAgent } from "../../../../packages/arrusted/arrusted/src/create";
import {
  ACCEPTANCE_SCENARIOS,
  getAcceptanceScenario,
  type AcceptanceScenario,
} from "./fixtures/e2e-acceptance";
import {
  detectHostCliTarget,
  packArrustedPackage,
  resolveRepoSchemaCompiler,
  stageCliPackage,
  type SupportedCliTarget,
} from "./pack-arrusted-packages";

export type AcceptanceCliOptions = {
  scenarios: AcceptanceScenario[];
  agent?: CreateAgent;
  keepTmp: boolean;
  timeoutSec: number;
  help: boolean;
};

export type AcceptanceScenarioResult = {
  scenarioId: AcceptanceScenario["id"];
  mode: "deterministic" | CreateAgent;
  appDir: string;
  durationMs: number;
  checks: string[];
};

type PackedTarballs = {
  hostCliTarget: SupportedCliTarget;
  hostCliPkgName: string;
  arrustedTarball: string;
  hostCliTarball: string;
};

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../../../..");

const validAgents = new Set<CreateAgent>(["claude", "codex", "cursor"]);

export function parseAcceptanceCliArgs(argv: string[]): AcceptanceCliOptions {
  let scenarioArg = "all";
  let agent: CreateAgent | undefined;
  let keepTmp = false;
  let timeoutSec = 600;
  let help = false;

  const requireValue = (flag: string, index: number): string => {
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      throw new Error(`Missing value for ${flag}.`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--keep-tmp") {
      keepTmp = true;
    } else if (arg === "--scenario") {
      scenarioArg = requireValue(arg, i);
      i += 1;
    } else if (arg === "--agent") {
      const value = requireValue(arg, i);
      if (!validAgents.has(value as CreateAgent)) {
        throw new Error(`Unsupported --agent value "${value}". Expected claude, codex, or cursor.`);
      }
      agent = value as CreateAgent;
      i += 1;
    } else if (arg === "--timeout-sec") {
      const raw = requireValue(arg, i);
      if (!/^[1-9]\d*$/u.test(raw)) {
        throw new Error(`Invalid --timeout-sec value "${raw}". Expected a positive integer.`);
      }
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 86_400) {
        throw new Error(
          `Invalid --timeout-sec value "${raw}". Expected a positive integer up to 86400.`,
        );
      }
      timeoutSec = parsed;
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  let scenarios: AcceptanceScenario[];
  if (scenarioArg === "all") {
    scenarios = [...ACCEPTANCE_SCENARIOS];
  } else {
    const found = getAcceptanceScenario(scenarioArg);
    if (!found) {
      const names = ACCEPTANCE_SCENARIOS.map((s) => s.id).join(", ");
      throw new Error(`Unknown scenario "${scenarioArg}". Expected one of: all, ${names}.`);
    }
    scenarios = [found];
  }

  return { scenarios, agent, keepTmp, timeoutSec, help };
}

export function buildLiveAgentCommand(
  agent: CreateAgent,
  prompt: string,
): { command: string; args: string[] } {
  if (agent === "claude") {
    return {
      command: "claude",
      args: ["--print", "--dangerously-skip-permissions", prompt],
    };
  }
  if (agent === "codex") {
    return {
      command: "codex",
      args: ["exec", "--sandbox", "workspace-write", prompt],
    };
  }
  return {
    command: "cursor-agent",
    args: ["-p", "--force", prompt],
  };
}

const liveAgentAllowedEnvKeys = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "NO_COLOR",
] as const;

const liveAgentProviderEnvKeys: Record<CreateAgent, readonly string[]> = {
  claude: ["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR"],
  codex: ["OPENAI_API_KEY", "CODEX_HOME"],
  cursor: ["CURSOR_API_KEY"],
};

export function buildLiveAgentEnv(
  agent: CreateAgent,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "development" };
  for (const key of [...liveAgentAllowedEnvKeys, ...liveAgentProviderEnvKeys[agent]]) {
    const value = baseEnv[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

function runCommand(
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): string {
  try {
    return execFileSync(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: options.timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message?: string };
    throw new Error(
      `Command failed: ${command} ${args.join(" ")}\nSTDOUT:\n${e.stdout ?? ""}\nSTDERR:\n${e.stderr ?? ""}\n${e.message ?? ""}`,
    );
  }
}

function packLocalTarballs(tarballDir: string): PackedTarballs {
  const hostCliTarget = detectHostCliTarget();
  if (!hostCliTarget) {
    throw new Error(
      `Unsupported host platform for E2E acceptance: ${process.platform}-${process.arch}`,
    );
  }
  mkdirSync(tarballDir, { recursive: true });
  if (readdirSync(tarballDir).some((entry) => entry.endsWith(".tgz"))) {
    throw new Error(
      `Acceptance tarball directory already contains archives: ${tarballDir}. Use a fresh directory.`,
    );
  }
  const schemaCompilerBinary = resolveRepoSchemaCompiler(repoRoot);
  const cueBinary = runCommand("which", ["cue"], { cwd: repoRoot }).trim();

  const cliBinDir = path.join(repoRoot, `packages/arrusted/cli-${hostCliTarget}/bin`);
  let hostCliTarball: string;
  let arrustedTarball: string;
  try {
    stageCliPackage({
      repoRoot,
      target: hostCliTarget,
      compilerBinary: schemaCompilerBinary,
      cueBinary,
    });
    hostCliTarball = packArrustedPackage({
      repoRoot,
      packageName: `cli-${hostCliTarget}`,
      outDir: tarballDir,
    }).tarballPath;
    arrustedTarball = packArrustedPackage({
      repoRoot,
      packageName: "arrusted",
      outDir: tarballDir,
    }).tarballPath;
  } finally {
    rmSync(cliBinDir, { recursive: true, force: true });
  }

  return {
    hostCliTarget,
    hostCliPkgName: `@arrusted/cli-${hostCliTarget}`,
    arrustedTarball,
    hostCliTarball,
  };
}

function assertExists(filePath: string, label: string): void {
  if (!existsSync(filePath)) {
    throw new Error(`Expected ${label} to exist at ${filePath}`);
  }
}

function verifyScaffoldedApp(appDir: string, scenario: AcceptanceScenario): void {
  const requiredFiles = [
    "package.json",
    "tsconfig.json",
    "next.config.ts",
    "postcss.config.mjs",
    ".gitignore",
    ".vercelignore",
    "README.md",
    "AGENTS.md",
    "CLAUDE.md",
    ".cursor/rules/arrusted.mdc",
    "BRIEF.md",
    "arrusted.app.json",
    "schema/app.cue",
    ".agents/skills/design-app/SKILL.md",
    ".agents/skills/add-section/SKILL.md",
    ".agents/skills/add-integration/SKILL.md",
    ".agents/skills/deploy/SKILL.md",
    `app/${scenario.appId}`,
    `app/(sections)/${scenario.appId}`,
    `app/.well-known/oauth-protected-resource/${scenario.appId}`,
  ];
  for (const rel of requiredFiles) {
    assertExists(path.join(appDir, rel), rel);
  }

  const claudeSkillsPath = path.join(appDir, ".claude/skills");
  if (!lstatSync(claudeSkillsPath).isSymbolicLink()) {
    throw new Error("Expected .claude/skills to be a symlink to ../.agents/skills");
  }
  const resolvedSkills = realpathSync(claudeSkillsPath);
  const expectedSkills = realpathSync(path.join(appDir, ".agents/skills"));
  if (resolvedSkills !== expectedSkills) {
    throw new Error(`Expected .claude/skills to resolve to ${expectedSkills}, got ${resolvedSkills}`);
  }

  const authTs = readFileSync(path.join(appDir, "app/data/auth.ts"), "utf8");
  if (!authTs.includes(`export const appId = ${JSON.stringify(scenario.appId)};`)) {
    throw new Error(`Expected app/data/auth.ts to declare appId = "${scenario.appId}"`);
  }
}

function wireLocalTarballsAndInstall(appDir: string, tarballs: PackedTarballs): void {
  const pkgPath = path.join(appDir, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
    dependencies?: Record<string, string>;
    overrides?: Record<string, string>;
  };
  pkg.dependencies = {
    ...pkg.dependencies,
    arrusted: `file:${tarballs.arrustedTarball}`,
  };
  pkg.overrides = {
    ...pkg.overrides,
    [tarballs.hostCliPkgName]: `file:${tarballs.hostCliTarball}`,
  };
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

  runCommand("bun", ["install"], { cwd: appDir });
  runCommand("git", ["init"], { cwd: appDir });
  runCommand("git", ["config", "user.email", "acceptance@arrusted.test"], { cwd: appDir });
  runCommand("git", ["config", "user.name", "Arrusted Acceptance"], { cwd: appDir });
  runCommand("git", ["add", "."], { cwd: appDir });
  runCommand("git", ["commit", "-m", "chore: initial scaffold"], { cwd: appDir });
}

function buildImportVerificationScript(): string {
  return `import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { readImportCsv } from "arrusted/import";
import { importRecords } from "arrusted/import/server";
import { createGeneratedAppRuntime } from "arrusted/server";

const spec = JSON.parse(readFileSync(process.argv[2], "utf8"));
const releaseDir = path.resolve(".generated/release");
const definition = JSON.parse(readFileSync(path.join(releaseDir, "operation-manifest.json"), "utf8"));
const { schema } = JSON.parse(readFileSync(path.join(releaseDir, "app-artifact.json"), "utf8"));
const ownerPool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL, max: 1 });
const runtime = createGeneratedAppRuntime({
  databaseUrl: process.env.APP_DATABASE_URL,
  releaseDirectory: releaseDir,
  appId: schema.app_id,
  customerId: schema.customer_id,
});

try {
  const memberRes = await ownerPool.query(
    'select "userId" from public.member where "organizationId" = $1 order by "createdAt", id limit 1',
    [schema.customer_id],
  );
  const actorId = memberRes.rows[0]?.userId;
  if (!actorId) throw new Error("Expected provisioned member user before CSV import.");

  const dataContext = runtime.dataContext({
    actorId,
    sourceKind: "e2e-acceptance",
    authorize: async () => {},
  });
  const asOf = new Date().toISOString().slice(0, 10);
  const mapping = {
    model: spec.table,
    columns: spec.columns,
    matchBy: spec.matchBy,
  };

  const initialParsed = readImportCsv(spec.initialCsv);
  const initialResult = await importRecords(definition, dataContext, {
    table: spec.table,
    source: spec.source,
    records: initialParsed.rows,
    mapping,
    asOf,
    requestId: randomUUID(),
  });
  if (initialResult.status !== "imported" || initialResult.count !== spec.expectedInitialCount) {
    throw new Error("Initial CSV import failed: " + JSON.stringify(initialResult));
  }

  const unwrapField = (entry) =>
    entry && typeof entry === "object" && "value" in entry ? entry.value : entry;

  const beforeUpsertRecords = await runtime.operations.readVisibleRecords({
    app_id: schema.app_id,
    customer_id: schema.customer_id,
    model_id: spec.table,
    as_of: asOf,
  });
  const beforeMatched = beforeUpsertRecords.find(
    (row) => String(unwrapField(row.values?.[spec.matchBy])) === spec.updatedMatchValue,
  );
  if (!beforeMatched) {
    throw new Error(
      "Expected initial matched row for " + spec.matchBy + "=" + spec.updatedMatchValue,
    );
  }

  const upsertParsed = readImportCsv(spec.upsertCsv);
  const upsertResult = await importRecords(definition, dataContext, {
    table: spec.table,
    source: spec.source,
    records: upsertParsed.rows,
    mapping,
    asOf,
    requestId: randomUUID(),
  });
  if (upsertResult.status !== "imported" || upsertResult.count !== spec.expectedUpsertBatchCount) {
    throw new Error("Upsert CSV import failed: " + JSON.stringify(upsertResult));
  }

  const afterUpsertRecords = await runtime.operations.readVisibleRecords({
    app_id: schema.app_id,
    customer_id: schema.customer_id,
    model_id: spec.table,
    as_of: asOf,
  });
  const afterMatched = afterUpsertRecords.find(
    (row) => String(unwrapField(row.values?.[spec.matchBy])) === spec.updatedMatchValue,
  );
  if (!afterMatched || afterMatched.record_id !== beforeMatched.record_id) {
    throw new Error(
      "Expected in-place upsert to preserve record_id " + beforeMatched.record_id + ", got " + JSON.stringify(afterMatched),
    );
  }
  for (const [field, expectedValue] of Object.entries(spec.expectedUpdatedFields)) {
    const actualValue = unwrapField(afterMatched.values?.[field]);
    if (String(actualValue) !== String(expectedValue)) {
      throw new Error(
        "Expected updated field " + field + "=" + JSON.stringify(expectedValue) + ", got " + JSON.stringify(actualValue),
      );
    }
  }

  const driftParsed = readImportCsv(spec.driftCsv);
  const driftResult = await importRecords(definition, dataContext, {
    table: spec.table,
    source: spec.source,
    records: driftParsed.rows,
    mapping,
    asOf,
    requestId: randomUUID(),
  });
  if (
    driftResult.status !== "needs_mapping" ||
    !driftResult.unmappedColumns.includes(spec.expectedDriftColumn)
  ) {
    throw new Error("Expected drift detection needs_mapping, got: " + JSON.stringify(driftResult));
  }

  console.log(JSON.stringify({ ok: true, initialCount: initialResult.count, upsertCount: upsertResult.count }));
} finally {
  await runtime.close();
  await ownerPool.end();
}
`;
}

function buildStateCheckScript(): string {
  return `import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { createGeneratedAppRuntime, KernelFailure } from "arrusted/server";

const modelId = process.argv[2];
const releaseDir = path.resolve(".generated/release");
const { schema } = JSON.parse(readFileSync(path.join(releaseDir, "app-artifact.json"), "utf8"));
const runtime = createGeneratedAppRuntime({
  databaseUrl: process.env.APP_DATABASE_URL,
  releaseDirectory: releaseDir,
  appId: schema.app_id,
  customerId: schema.customer_id,
});
const pool = new Pool({ connectionString: process.env.APP_DATABASE_URL, max: 1 });

try {
  const activeRes = await pool.query(
    "select kernel_read_active_schema_revision($1::jsonb) as payload",
    [JSON.stringify({ app_id: schema.app_id, customer_id: schema.customer_id })],
  );
  const activeModels = activeRes.rows[0]?.payload?.data?.schema?.models ?? [];
  const activeModel = activeModels.find((m) => m.id === modelId);
  const activeFieldIds = (activeModel?.fields ?? []).map((f) => f.id);

  const asOf = new Date().toISOString().slice(0, 10);
  try {
    const records = await runtime.operations.readVisibleRecords({
      app_id: schema.app_id,
      customer_id: schema.customer_id,
      model_id: modelId,
      as_of: asOf,
    });
    const normalized = records
      .map((r) => ({ id: r.record_id, values: r.values }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    console.log(
      JSON.stringify({
        exists: true,
        count: normalized.length,
        records: normalized,
        activeFieldIds,
      }),
    );
  } catch (error) {
    const isUnknownModel =
      error instanceof KernelFailure &&
      error.envelope.code === "record_target_missing";
    if (!isUnknownModel) {
      throw error;
    }
    console.log(JSON.stringify({ exists: false, count: 0, records: [], activeFieldIds: [] }));
  }
} finally {
  await runtime.close();
  await pool.end();
}
`;
}

type RuntimeModelState = {
  exists: boolean;
  count: number;
  records: Array<{ id: string; values: Record<string, unknown> }>;
  activeFieldIds: string[];
};

function queryRuntimeModelState(
  appDir: string,
  stateScriptPath: string,
  modelId: string,
  env: NodeJS.ProcessEnv,
): RuntimeModelState {
  const output = runCommand("bun", [stateScriptPath, modelId], { cwd: appDir, env }).trim();
  const lastLine = output.split("\n").pop() ?? "";
  return JSON.parse(lastLine) as RuntimeModelState;
}

export function installAcceptanceCustomSection(appDir: string, scenario: AcceptanceScenario): void {
  const sectionsDir = path.join(appDir, "app/(sections)");
  const layoutPath = path.join(appDir, "app/workspace/section-shell.tsx");
  const layout = readFileSync(layoutPath, "utf8");
  const { customSectionRoute, customSectionLabel, customSectionPageTsx } = scenario;
  const link = `<SectionLink href="/${customSectionRoute}">${customSectionLabel}</SectionLink>`;
  const updatedLayout = layout.replace(
    /(<nav aria-label="Main">[\s\S]*?)(\n([ \t]*)<\/nav>)/u,
    (_match, nav, closing, indent) => `${nav}\n${indent}  ${link}${closing}`,
  );
  if (updatedLayout === layout) {
    throw new Error(
      `Could not add the ${customSectionLabel} link: main navigation missing in ${layoutPath}`,
    );
  }

  const sectionDir = path.join(sectionsDir, customSectionRoute);
  mkdirSync(sectionDir, { recursive: true });
  writeFileSync(path.join(sectionDir, "page.tsx"), customSectionPageTsx, {
    encoding: "utf8",
    flag: "wx",
  });
  writeFileSync(layoutPath, updatedLayout, "utf8");
}

export async function runAcceptanceScenario(
  scenario: AcceptanceScenario,
  options: {
    tarballs: PackedTarballs;
    adminDatabaseUrl: string;
    scratchRoot: string;
    agent?: CreateAgent;
    timeoutSec: number;
  },
): Promise<AcceptanceScenarioResult> {
  const startedAt = Date.now();
  const checks: string[] = [];
  const appDir = path.join(options.scratchRoot, scenario.id);

  const dbSuffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const dbName = `e2e_${scenario.appId.slice(0, 12)}_${dbSuffix}`;
  const runtimeRole = `${dbName}_app`;
  const runtimePassword = "e2e-acceptance-runtime-password-32chars";
  const authSecret = "0123456789abcdef0123456789abcdef"; // gitleaks:allow

  const adminUrl = new URL(options.adminDatabaseUrl);
  if (adminUrl.hostname === "localhost") adminUrl.hostname = "127.0.0.1";
  const adminPool = new Pool({ connectionString: adminUrl.toString() });

  const ownerUrl = new URL(adminUrl.toString());
  ownerUrl.pathname = `/${dbName}`;
  if (!ownerUrl.searchParams.has("sslmode")) ownerUrl.searchParams.set("sslmode", "disable");
  const ownerDatabaseUrl = ownerUrl.toString();

  const runtimeUrl = new URL(ownerDatabaseUrl);
  runtimeUrl.username = runtimeRole;
  runtimeUrl.password = runtimePassword;
  const appDatabaseUrl = runtimeUrl.toString();

  let createdDb = false;

  try {
    await adminPool.query(`create database "${dbName}"`);
    createdDb = true;

    const created = createApp({
      directory: appDir,
      name: scenario.name,
      brief: scenario.brief,
      agent: options.agent ?? "claude",
      deploy: false,
      git: false,
    });
    if (created.appId !== scenario.appId) {
      throw new Error(`Expected appId "${scenario.appId}", got "${created.appId}"`);
    }
    verifyScaffoldedApp(appDir, scenario);
    checks.push("arrusted create + starter skills & route personalization");

    wireLocalTarballsAndInstall(appDir, options.tarballs);
    checks.push("local tarball install + git init");

    const appEnv: NodeJS.ProcessEnv = {
      ...process.env,
      MIGRATION_DATABASE_URL: ownerDatabaseUrl,
      APP_DATABASE_URL: appDatabaseUrl,
      AUTH_DATABASE_URL: appDatabaseUrl,
      BETTER_AUTH_URL: "http://127.0.0.1:3000",
      BETTER_AUTH_SECRET: authSecret,
      APP_ALLOW_SIGN_UP: "false",
    };
    delete appEnv.NEON_API_KEY;
    delete appEnv.NEON_PROJECT_ID;
    delete appEnv.NEON_BRANCH_ID;
    delete appEnv.NEON_UNDO_MODE;

    if (options.agent) {
      const prompt = [
        "Read BRIEF.md, AGENTS.md, and .agents/skills/design-app/SKILL.md.",
        "Build the app locally: author schema/app.cue and add a custom domain section where the brief calls for one. The starter Overview and table pages already work with the replacement schema.",
        "Run `bun run compile` and `bun run check` until both pass with zero errors.",
        "Do NOT push to GitHub, do NOT run vercel or neon deploy commands, and do NOT print secrets.",
      ].join(" ");
      const cmd = buildLiveAgentCommand(options.agent, prompt);
      const agentEnv = buildLiveAgentEnv(options.agent);
      const proc = spawnSync(cmd.command, cmd.args, {
        cwd: appDir,
        env: agentEnv,
        encoding: "utf8",
        timeout: options.timeoutSec * 1000,
        stdio: "inherit",
      });
      if (proc.error) {
        throw new Error(`Failed to launch ${cmd.command}: ${proc.error.message}`);
      }
      if (proc.status !== 0) {
        throw new Error(`Agent ${options.agent} exited with status ${proc.status ?? "unknown"}`);
      }
      checks.push(`live agent build (${options.agent})`);

      runCommand("bun", ["run", "compile"], { cwd: appDir, env: appEnv });
      const artifact = JSON.parse(
        readFileSync(path.join(appDir, ".generated/release/app-artifact.json"), "utf8"),
      ) as { schema?: { models?: Array<{ id: string }> } };
      const modelIds = (artifact.schema?.models ?? []).map((m) => m.id);
      const domainModelIds = modelIds.filter((id) => id !== "note");
      if (domainModelIds.length < 2) {
        throw new Error(
          `Expected agent to author at least 2 domain models (excluding starter "note"), found: ${modelIds.join(", ") || "(none)"}`,
        );
      }
      const matchesDomain = domainModelIds.some((id) =>
        scenario.liveDomainKeywords.some((kw) => id.toLowerCase().includes(kw)),
      );
      if (!matchesDomain) {
        throw new Error(
          `Expected agent schema for ${scenario.name} to include domain models matching [${scenario.liveDomainKeywords.join(", ")}], found: ${domainModelIds.join(", ")}`,
        );
      }
      checks.push(
        `compiled agent schema (${domainModelIds.length} domain models: ${domainModelIds.join(", ")})`,
      );

      runCommand("bun", ["run", "check"], { cwd: appDir, env: appEnv });
      runCommand("bun", ["run", "migrate"], { cwd: appDir, env: appEnv });
      runCommand(
        "bun",
        ["run", "people", "add", `owner@${scenario.appId}.test`, "--org", scenario.appId],
        { cwd: appDir, env: appEnv },
      );
      runCommand("bun", ["run", "build"], { cwd: appDir, env: appEnv });
      checks.push("typecheck + migrate + people add + next build");
    } else {
      runCommand("bun", ["run", "compile"], { cwd: appDir, env: appEnv });
      runCommand("bun", ["run", "check"], { cwd: appDir, env: appEnv });
      checks.push("included starter schema compile + typecheck");

      writeFileSync(path.join(appDir, "schema/app.cue"), scenario.v1Schema, "utf8");
      runCommand("bun", ["run", "compile"], { cwd: appDir, env: appEnv });
      runCommand("bun", ["run", "check"], { cwd: appDir, env: appEnv });
      checks.push("schema-only replacement compile + typecheck");

      installAcceptanceCustomSection(appDir, scenario);
      checks.push("custom section page + navigation");

      runCommand("git", ["add", "."], { cwd: appDir });
      runCommand("git", ["commit", "-m", "feat: v1 domain schema and section"], { cwd: appDir });

      // Bind the release used for migration and undo to the committed source.
      runCommand("bun", ["run", "compile"], { cwd: appDir, env: appEnv });
      runCommand("bun", ["run", "check"], { cwd: appDir, env: appEnv });
      runCommand("bun", ["run", "migrate"], { cwd: appDir, env: appEnv });
      checks.push("v1 compile + typecheck + migrate");

      runCommand(
        "bun",
        ["run", "people", "add", `owner@${scenario.appId}.test`, "--org", scenario.appId],
        { cwd: appDir, env: appEnv },
      );
      checks.push("offline people add --org");

      const verifyDir = path.join(appDir, ".local/e2e-verify");
      mkdirSync(verifyDir, { recursive: true });
      const importSpecPath = path.join(verifyDir, "import-spec.json");
      const importScriptPath = path.join(verifyDir, "import-verify.mjs");
      const stateScriptPath = path.join(verifyDir, "check-state.mjs");
      writeFileSync(importSpecPath, JSON.stringify(scenario.csvImport), "utf8");
      writeFileSync(importScriptPath, buildImportVerificationScript(), "utf8");
      writeFileSync(stateScriptPath, buildStateCheckScript(), "utf8");
      runCommand("bun", [importScriptPath, importSpecPath], { cwd: appDir, env: appEnv });

      const afterUpsert = queryRuntimeModelState(
        appDir,
        stateScriptPath,
        scenario.csvImport.table,
        appEnv,
      );
      if (!afterUpsert.exists || afterUpsert.count !== scenario.csvImport.expectedTotalAfterUpsert) {
        throw new Error(
          `Expected ${scenario.csvImport.expectedTotalAfterUpsert} active rows in ${scenario.csvImport.table}, got ${JSON.stringify(afterUpsert)}`,
        );
      }
      checks.push("CSV import (initial + matchBy upsert + drift needs_mapping)");

      // Evolve schema to v2
      writeFileSync(path.join(appDir, "schema/app.cue"), scenario.v2Schema, "utf8");
      runCommand("git", ["add", "schema/app.cue"], { cwd: appDir });
      runCommand("git", ["commit", "-m", "feat: v2 schema evolution"], { cwd: appDir });
      runCommand("bun", ["run", "compile"], { cwd: appDir, env: appEnv });
      runCommand("bun", ["run", "migrate"], { cwd: appDir, env: appEnv });

      const v2State = queryRuntimeModelState(appDir, stateScriptPath, scenario.v2AddedModel, appEnv);
      if (!v2State.exists) {
        throw new Error(
          `Expected v2 model "${scenario.v2AddedModel}" to be readable after v2 migration.`,
        );
      }
      const v2FieldHostState = queryRuntimeModelState(
        appDir,
        stateScriptPath,
        scenario.v2AddedField.model,
        appEnv,
      );
      if (!v2FieldHostState.activeFieldIds.includes(scenario.v2AddedField.field)) {
        throw new Error(
          `Expected v2 field "${scenario.v2AddedField.model}.${scenario.v2AddedField.field}" in active DB schema, found: [${v2FieldHostState.activeFieldIds.join(", ")}]`,
        );
      }
      checks.push(
        `v2 schema evolution (${scenario.v2AddedModel} + ${scenario.v2AddedField.model}.${scenario.v2AddedField.field} active)`,
      );

      // Undo v2 -> v1 and verify v1 imported records survived intact (ids + field values)
      runCommand("bun", ["run", "migrate:undo", "--accept-data-loss"], {
        cwd: appDir,
        env: appEnv,
      });
      const v2AfterUndo = queryRuntimeModelState(
        appDir,
        stateScriptPath,
        scenario.v2AddedModel,
        appEnv,
      );
      if (v2AfterUndo.exists) {
        throw new Error(
          `Expected v2 model "${scenario.v2AddedModel}" to be unavailable after migrate:undo.`,
        );
      }
      const afterUndo = queryRuntimeModelState(
        appDir,
        stateScriptPath,
        scenario.csvImport.table,
        appEnv,
      );
      if (
        !afterUndo.exists ||
        JSON.stringify(afterUndo.records) !== JSON.stringify(afterUpsert.records)
      ) {
        throw new Error(
          `Expected exact pre-v2 records preserved after undo.\nBefore: ${JSON.stringify(afterUpsert.records)}\nAfter: ${JSON.stringify(afterUndo.records)}`,
        );
      }
      checks.push("migrate:undo (v2 removed, exact v1 records preserved)");

      // Re-apply v2, verify v2 model + field are active again, and prove full production build
      runCommand("bun", ["run", "migrate"], { cwd: appDir, env: appEnv });
      const v2Reapplied = queryRuntimeModelState(
        appDir,
        stateScriptPath,
        scenario.v2AddedModel,
        appEnv,
      );
      const v2FieldReapplied = queryRuntimeModelState(
        appDir,
        stateScriptPath,
        scenario.v2AddedField.model,
        appEnv,
      );
      if (
        !v2Reapplied.exists ||
        !v2FieldReapplied.activeFieldIds.includes(scenario.v2AddedField.field)
      ) {
        throw new Error(
          `Expected v2 model "${scenario.v2AddedModel}" and field "${scenario.v2AddedField.model}.${scenario.v2AddedField.field}" active after re-apply.`,
        );
      }
      runCommand("bun", ["run", "check"], { cwd: appDir, env: appEnv });
      runCommand("bun", ["run", "build"], { cwd: appDir, env: appEnv });
      checks.push("re-apply v2 verified + typecheck + next build");
    }

    return {
      scenarioId: scenario.id,
      mode: options.agent ?? "deterministic",
      appDir,
      durationMs: Date.now() - startedAt,
      checks,
    };
  } finally {
    try {
      if (createdDb) {
        await adminPool
          .query(`drop database if exists "${dbName}" with (force)`)
          .catch((error: unknown) => {
            console.error(`Warning: failed to drop acceptance database ${dbName}:`, error);
          });
      }
      await adminPool.query(`drop role if exists "${runtimeRole}"`).catch((error: unknown) => {
        console.error(`Warning: failed to drop acceptance role ${runtimeRole}:`, error);
      });
    } finally {
      await adminPool.end().catch(() => {});
    }
  }
}

export async function runAllAcceptanceScenarios(
  options: Omit<AcceptanceCliOptions, "help">,
): Promise<AcceptanceScenarioResult[]> {
  const adminDatabaseUrl = process.env.KERNEL_TEST_DATABASE_URL?.trim();
  if (!adminDatabaseUrl) {
    throw new Error(
      "KERNEL_TEST_DATABASE_URL is required (e.g. postgresql://postgres:postgres@127.0.0.1:5432/postgres).",
    );
  }

  const scratchRoot = realpathSync(mkdtempSync(path.join(tmpdir(), "arrusted-e2e-acceptance-")));
  const tarballDir =
    process.env.ARRUSTED_ACCEPTANCE_TARBALL_DIR?.trim() || path.join(scratchRoot, "tarballs");

  try {
    console.log("Packing local arrusted and host CLI tarballs...");
    const tarballs = packLocalTarballs(tarballDir);
    const results: AcceptanceScenarioResult[] = [];

    for (const scenario of options.scenarios) {
      console.log(
        `\n=== Running acceptance scenario: ${scenario.name} (${options.agent ?? "deterministic"}) ===`,
      );
      const result = await runAcceptanceScenario(scenario, {
        tarballs,
        adminDatabaseUrl,
        scratchRoot,
        agent: options.agent,
        timeoutSec: options.timeoutSec,
      });
      results.push(result);
      console.log(
        `PASS ${result.scenarioId} (${(result.durationMs / 1000).toFixed(1)}s): ${result.checks.join(" -> ")}`,
      );
    }

    return results;
  } finally {
    if (!options.keepTmp) {
      rmSync(scratchRoot, { recursive: true, force: true });
    } else {
      console.log(`Kept temporary acceptance directory: ${scratchRoot}`);
    }
  }
}

function printUsage(): void {
  console.log(
    [
      "Usage: mise run test:e2e-acceptance -- [options]",
      "",
      "Options:",
      "  --scenario <sales-crm|two-shop-bakery|all>  Scenario to run (default: all)",
      "  --agent <claude|codex|cursor>               Run live coding agent instead of deterministic fixtures",
      "  --timeout-sec <seconds>                     Timeout per live agent run (default: 600)",
      "  --keep-tmp                                  Keep temporary scratch directory after run",
      "  --help, -h                                  Show this help message",
    ].join("\n"),
  );
}

if (import.meta.main) {
  try {
    const parsed = parseAcceptanceCliArgs(process.argv.slice(2));
    if (parsed.help) {
      printUsage();
      process.exit(0);
    }
    await runAllAcceptanceScenarios(parsed);
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
