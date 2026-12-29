import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import {
  createApp,
  refreshSkills,
  isValidGithubRepo,
  slugifyAppId,
  slugifyPackageName,
} from "../src/create";
import { runCoreCli } from "../src/cli";
import { runtimeRoles } from "../src/migrate";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("arrusted create", () => {
  it("slugifies app IDs and package names and validates GitHub repo identifiers", () => {
    expect(slugifyAppId("Two-Shop Bakery Tracker")).toBe("two_shop_bakery_tracker");
    expect(slugifyAppId("123 Ops")).toBe("app_123_ops");
    expect(slugifyAppId("Review")).toBe("app_review");
    expect(slugifyAppId("Settings")).toBe("app_settings");
    expect(slugifyAppId("API")).toBe("app_api");
    expect(slugifyAppId("!!!")).toBe("starter");

    expect(slugifyPackageName("Two-Shop Bakery Tracker")).toBe("two-shop-bakery-tracker");
    expect(slugifyPackageName("!!!")).toBe("arrusted-app");

    expect(isValidGithubRepo("acme/bakery-tracker")).toBe(true);
    expect(isValidGithubRepo("acme-org/crm_v2.0")).toBe(true);
    expect(isValidGithubRepo("no-slash")).toBe(false);
    expect(isValidGithubRepo("../evil/repo")).toBe(false);
    expect(isValidGithubRepo("-flag/repo")).toBe(false);
    expect(isValidGithubRepo("acme/repo;rm -rf /")).toBe(false);
  });

  it("scaffolds a standalone app with agent-neutral skills, BRIEF.md, and mocked gh repo creation", () => {
    const parent = makeTempDir("arrusted-create-");
    const targetDir = path.join(parent, "bakery-app");
    const calls: Array<{ command: string; args: string[]; cwd: string }> = [];

    const result = createApp({
      directory: targetDir,
      name: 'Two-Shop "Bakery" Tracker',
      brief: "Track daily flour, butter, and pastry stock across two bakery locations.",
      agent: "codex",
      github: "acme/bakery-tracker",
      deploy: true,
      execFile: (command, args, options) => {
        calls.push({ command, args, cwd: options.cwd });
      },
    });

    expect(result.appId).toBe("two_shop_bakery_tracker");
    expect(result.packageName).toBe("two-shop-bakery-tracker");
    expect(result.agent).toBe("codex");
    expect(result.gitInitialized).toBe(true);
    expect(result.githubCreated).toBe(true);
    expect(result.nextSteps.some((step) => step.startsWith("codex"))).toBe(true);

    // Follow the generated setup instructions with a non-default database.
    // An optional Auth connection must not pin the app to the sample endpoint.
    const env = parseEnv(readFileSync(path.join(targetDir, ".env.example"), "utf8"));
    const migrate = parseEnv(readFileSync(path.join(targetDir, ".env.migrate.example"), "utf8"));
    const appUrl = new URL(env.APP_DATABASE_URL!);
    const ownerUrl = new URL(migrate.MIGRATION_DATABASE_URL!);
    appUrl.pathname = ownerUrl.pathname = "/bakery";
    expect(runtimeRoles(ownerUrl.href, appUrl.href, env.AUTH_DATABASE_URL)).toMatchObject({
      runtimeRole: appUrl.username,
      authRole: appUrl.username,
    });

    // Standalone package.json with zero monorepo dependencies.
    const pkgRaw = readFileSync(path.join(targetDir, "package.json"), "utf8");
    expect(pkgRaw).not.toContain("@autograph/");
    expect(pkgRaw).not.toContain("workspace:");
    expect(pkgRaw).not.toContain("catalog:");
    const pkg = JSON.parse(pkgRaw) as {
      name: string;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.name).toBe("two-shop-bakery-tracker");
    expect(pkg.dependencies.arrusted).toMatch(/^\^\d+\.\d+\.\d+/);
    expect(pkg.dependencies).toMatchObject({
      "ag-charts-community": "14.1.0",
      "ag-charts-react": "14.1.0",
      "ag-grid-community": "33.3.0",
      "ag-grid-react": "33.3.0",
    });
    expect(pkg.dependencies).not.toHaveProperty("ag-charts-enterprise");
    expect(pkg.dependencies).not.toHaveProperty("ag-grid-enterprise");
    expect(pkg.devDependencies["@types/bun"]).toBeTruthy();

    // Standalone tsconfig.json without monorepo extends, with explicit node + bun types for TS7.
    const tsconfig = JSON.parse(readFileSync(path.join(targetDir, "tsconfig.json"), "utf8")) as {
      extends?: string;
      compilerOptions?: { types?: string[] };
    };
    expect(tsconfig.extends).toBeUndefined();
    expect(tsconfig.compilerOptions?.types).toEqual(["node", "bun"]);

    // Personalized schema/app.cue with safely escaped label.
    const appCue = readFileSync(path.join(targetDir, "schema/app.cue"), "utf8");
    expect(appCue).toContain('app_id: "two_shop_bakery_tracker"');
    expect(appCue).toContain('label: "Two-Shop \\"Bakery\\" Tracker"');

    expect(appCue).toContain('id: "member", label: "Drafter"');
    expect(appCue).toContain('draft_only: level == "member"');

    // Personalized runtime auth/canvas identity and renamed route directories (no leftover /starter).
    expect(existsSync(path.join(targetDir, "app/starter"))).toBe(false);
    expect(existsSync(path.join(targetDir, "app/(sections)/starter"))).toBe(false);
    expect(
      existsSync(path.join(targetDir, "app/.well-known/oauth-protected-resource/starter")),
    ).toBe(false);
    expect(
      existsSync(path.join(targetDir, "app/two_shop_bakery_tracker/api/canvas/route.ts")),
    ).toBe(true);
    expect(
      existsSync(
        path.join(targetDir, "app/(sections)/two_shop_bakery_tracker/[sessionId]/page.tsx"),
      ),
    ).toBe(true);
    expect(
      existsSync(
        path.join(
          targetDir,
          "app/.well-known/oauth-protected-resource/two_shop_bakery_tracker/api/mcp/route.ts",
        ),
      ),
    ).toBe(true);

    const authTs = readFileSync(path.join(targetDir, "app/data/auth.ts"), "utf8");
    expect(authTs).toContain('export const appId = "two_shop_bakery_tracker";');
    expect(authTs).toContain('export const organizationId = "two_shop_bakery_tracker";');
    expect(authTs).toContain('name: "Two-Shop \\"Bakery\\" Tracker",');
    const canvasRouteTs = readFileSync(
      path.join(targetDir, "app/two_shop_bakery_tracker/api/canvas/route.ts"),
      "utf8",
    );
    expect(canvasRouteTs).toContain('"/two_shop_bakery_tracker/api/canvas"');
    expect(canvasRouteTs).not.toContain("/starter/");

    // Canonical agent-neutral skills use app-root-relative paths (not monorepo `app/schema/`).
    for (const skill of ["design-app", "add-section", "add-integration", "deploy"]) {
      const skillPath = path.join(targetDir, `.agents/skills/${skill}/SKILL.md`);
      expect(existsSync(skillPath)).toBe(true);
      expect(readFileSync(skillPath, "utf8")).not.toContain("app/schema/app.cue");
    }
    const skills = path.join(targetDir, ".agents/skills");
    expect(existsSync(path.join(skills, "storybook-visual-qa"))).toBe(false);
    if (existsSync(path.resolve(import.meta.dirname, "../dist/ui/index.js"))) {
      expect(existsSync(path.resolve(import.meta.dirname, "../assets/app-manifest.cue"))).toBe(
        true,
      );
    }
    for (const file of ["add-section/SKILL.md", "add-section/references/cue-patterns.md"]) {
      const text = readFileSync(path.join(skills, file), "utf8");
      expect(text).not.toMatch(/records:import|packages\/schema-compiler/u);
      expect(text).toContain("node_modules/arrusted/assets/app-manifest.cue");
    }
    const integration = path.join(skills, "add-integration");
    const guide = readFileSync(path.join(integration, "SKILL.md"), "utf8");
    expect(guide).toContain("(references/retry.md)");
    const retry = readFileSync(path.join(integration, "references/retry.md"), "utf8");
    expect(retry).toContain("previewMappedImport");
    expect(retry).toContain("applyRecordImport");
    const claudeLink = path.join(targetDir, ".claude/skills");
    expect(lstatSync(claudeLink).isSymbolicLink()).toBe(true);
    expect(readlinkSync(claudeLink)).toBe("../.agents/skills");
    expect(existsSync(path.join(targetDir, "README.md"))).toBe(true);
    const readmeMd = readFileSync(path.join(targetDir, "README.md"), "utf8");
    expect(readmeMd).toContain(
      "bun run people add <owner-email> --org two_shop_bakery_tracker --role approver",
    );
    expect(readmeMd).toContain('CHECK_DB="two_shop_bakery_tracker_check_$(date +%s)_$$"');
    expect(readmeMd).toContain('createdb --maintenance-db="$OWNER_ADMIN_URL" "$CHECK_DB"');
    expect(readmeMd).toContain(
      `trap 'dropdb --if-exists --maintenance-db="$OWNER_ADMIN_URL" "$CHECK_DB"' EXIT`,
    );
    expect(readmeMd).toContain("export AUTH_DATABASE_URL=");
    expect(readmeMd).toContain("export NEON_API_KEY= NEON_PROJECT_ID= NEON_BRANCH_ID=");
    expect(readmeMd).toContain("export MIGRATION_DATABASE_URL=");
    expect(readmeMd).not.toContain("unset MIGRATION_DATABASE_URL");
    expect(existsSync(path.join(targetDir, "AGENTS.md"))).toBe(true);
    expect(readFileSync(path.join(targetDir, "AGENTS.md"), "utf8")).toContain(
      "node_modules/next/dist/docs/",
    );
    const nextConfig = readFileSync(path.join(targetDir, "next.config.ts"), "utf8");
    expect(nextConfig).toContain("agentRules: false");
    expect(nextConfig).toContain("agentUpgrade: false");
    expect(existsSync(path.join(targetDir, "CLAUDE.md"))).toBe(true);
    expect(existsSync(path.join(targetDir, ".cursor/rules/arrusted.mdc"))).toBe(true);
    const vercelIgnore = readFileSync(path.join(targetDir, ".vercelignore"), "utf8");
    expect(vercelIgnore).toContain(".env.*");
    expect(vercelIgnore).toContain(".local/");

    // No monorepo test files copied into starter features/.
    expect(existsSync(path.join(targetDir, "features/records/record-entry.test.tsx"))).toBe(false);

    // Structured config + BRIEF.md.
    const appConfig = JSON.parse(
      readFileSync(path.join(targetDir, "arrusted.app.json"), "utf8"),
    ) as { name: string; appId: string; agent: string; github: string; deploy: boolean };
    expect(appConfig).toMatchObject({
      name: 'Two-Shop "Bakery" Tracker',
      appId: "two_shop_bakery_tracker",
      agent: "codex",
      github: "acme/bakery-tracker",
      deploy: true,
    });
    const briefMd = readFileSync(path.join(targetDir, "BRIEF.md"), "utf8");
    expect(briefMd).toContain("Track daily flour, butter, and pastry stock");

    // Verify git + gh CLI invocations (no shell interpolation, private repo).
    expect(calls).toEqual([
      { command: "git", args: ["init"], cwd: targetDir },
      { command: "git", args: ["add", "-A"], cwd: targetDir },
      {
        command: "git",
        args: ["commit", "-m", 'chore: scaffold Two-Shop "Bakery" Tracker with arrusted create'],
        cwd: targetDir,
      },
      {
        command: "gh",
        args: [
          "repo",
          "create",
          "acme/bakery-tracker",
          "--private",
          "--source=.",
          "--remote=origin",
          "--push",
        ],
        cwd: targetDir,
      },
    ]);
  });

  it("refuses non-empty directories, invalid flags, and --github with --no-git", () => {
    const existing = makeTempDir("arrusted-create-nonempty-");
    writeFileSync(path.join(existing, "README.md"), "existing");

    expect(() =>
      createApp({
        directory: existing,
        name: "CRM",
        brief: "Sales CRM",
        git: false,
      }),
    ).toThrow(/not empty/);

    const empty = makeTempDir("arrusted-create-bad-");
    expect(() =>
      createApp({
        directory: path.join(empty, "a"),
        name: "CRM",
        brief: "Sales CRM",
        github: "acme/crm",
        git: false,
      }),
    ).toThrow(/--no-git/);

    expect(() =>
      createApp({
        directory: path.join(empty, "b"),
        name: "CRM",
        brief: "Sales CRM",
        github: "-bad/repo",
      }),
    ).toThrow(/Invalid GitHub repository/);
  });

  it("refreshes the bundled files and preserves local work with either Claude layout", () => {
    const root = path.join(makeTempDir("refresh-"), "inventory");
    createApp({ directory: root, name: "Inventory", brief: "Track stock", git: false });
    const skills = path.join(root, ".agents/skills");
    const claude = path.join(root, ".claude/skills");
    const guide = "design-app/references/ui-composition.md";
    const original = readFileSync(path.join(skills, guide), "utf8");
    expect(readFileSync(path.join(root, "AGENTS.md"), "utf8")).toContain(guide);
    for (const file of [
      "design-app/SKILL.md",
      "add-section/SKILL.md",
      "add-section/references/add-page.md",
    ]) {
      expect(readFileSync(path.join(skills, file), "utf8")).toContain("ui-composition.md");
    }
    writeFileSync(path.join(root, "AGENTS.md"), "App instructions");
    mkdirSync(path.join(skills, "local"));
    writeFileSync(path.join(skills, "local/SKILL.md"), "Custom skill");
    writeFileSync(path.join(skills, guide), "App-specific advice");
    rmSync(path.join(skills, "deploy/SKILL.md"));
    const { updated, backup } = refreshSkills(root);
    expect(updated).toBe(2);
    expect(readFileSync(path.join(backup!, ".agents/skills", guide), "utf8")).toBe(
      "App-specific advice",
    );
    expect(readFileSync(path.join(claude, guide), "utf8")).toBe(original);
    expect(existsSync(path.join(skills, "deploy/SKILL.md"))).toBe(true);
    expect(readFileSync(path.join(skills, "local/SKILL.md"), "utf8")).toBe("Custom skill");
    expect(readFileSync(path.join(root, "AGENTS.md"), "utf8")).toBe("App instructions");
    expect(refreshSkills(root)).toEqual({ updated: 0, backup: undefined });

    rmSync(claude);
    cpSync(skills, claude, { recursive: true });
    writeFileSync(path.join(claude, guide), "Claude-specific advice");
    const fallback = refreshSkills(root);
    expect(fallback.updated).toBe(1);
    expect(readFileSync(path.join(fallback.backup!, ".claude/skills", guide), "utf8")).toBe(
      "Claude-specific advice",
    );
    expect(readFileSync(path.join(claude, guide), "utf8")).toBe(original);
  });

  it("checks the app and refuses linked skill folders before refreshing", () => {
    const root = makeTempDir("refresh-guard-");
    expect(() => refreshSkills(root)).toThrow("arrusted.app.json");
    writeFileSync(path.join(root, "arrusted.app.json"), "{}");
    const skills = path.join(root, ".agents/skills");
    mkdirSync(skills, { recursive: true });
    const shared = makeTempDir("external-skill-");
    symlinkSync(shared, path.join(skills, "design-app"), "dir");
    expect(() => refreshSkills(root)).toThrow("design-app");
    expect(existsSync(path.join(shared, "SKILL.md"))).toBe(false);
    expect(existsSync(path.join(skills, "add-section"))).toBe(false);
  });

  it("supports non-interactive CLI create via runCoreCli", async () => {
    const parent = makeTempDir("arrusted-cli-create-");
    const targetDir = path.join(parent, "sales-crm");

    await runCoreCli([
      "create",
      targetDir,
      "--name",
      "Sales CRM",
      "--brief",
      "Track leads, deals, and accounts.",
      "--agent",
      "cursor",
      "--deploy",
      "no",
      "--no-git",
    ]);

    const appConfig = JSON.parse(
      readFileSync(path.join(targetDir, "arrusted.app.json"), "utf8"),
    ) as { name: string; agent: string; deploy: boolean };
    expect(appConfig).toMatchObject({
      name: "Sales CRM",
      agent: "cursor",
      deploy: false,
    });

    const { version } = await import("../package.json");
    const manifest = JSON.parse(readFileSync(path.join(targetDir, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(manifest.dependencies.arrusted).toBe(`^${version}`);
  });

  it("handles $ replacement sequences in app names, spaces in directory paths, and actionable gh failure recovery", () => {
    const parent = makeTempDir("arrusted-create-edge-");
    const spacedDir = path.join(parent, "my apps", "cash $$ app");

    const res = createApp({
      directory: spacedDir,
      name: "Cash $$ & $& Tracker",
      brief: "Track cash flow.",
      git: false,
    });
    expect(res.nextSteps[0]).toMatch(/^cd '.*my apps\/cash \$\$ app'$/);
    const authContent = readFileSync(path.join(spacedDir, "app/data/auth.ts"), "utf8");
    expect(authContent).toContain('name: "Cash $$ & $& Tracker",');

    const failDir = path.join(parent, "gh-fail");
    expect(() =>
      createApp({
        directory: failDir,
        name: "Ops",
        brief: "Ops tracker.",
        github: "acme/ops",
        execFile: (cmd) => {
          if (cmd === "gh") throw new Error("auth required");
        },
      }),
    ).toThrow(/App files and initial git commit were created/);

    // Missing git identity skips the commit gracefully without --github, and fails clearly with --github.
    const noIdentDir = path.join(parent, "no-git-ident");
    const noIdentRes = createApp({
      directory: noIdentDir,
      name: "Ops",
      brief: "Ops tracker.",
      execFile: (cmd, args) => {
        if (cmd === "git" && args[0] === "commit") {
          throw new Error("Author identity unknown\n*** Please tell me who you are.");
        }
      },
    });
    expect(noIdentRes.gitInitialized).toBe(true);
    expect(noIdentRes.gitCommitSkipped).toBe(true);
    expect(noIdentRes.gitCommitCommand).toContain("commit -m");
    expect(noIdentRes.nextSteps.length).toBeGreaterThan(0);

    const noIdentGhDir = path.join(parent, "no-git-ident-gh");
    expect(() =>
      createApp({
        directory: noIdentGhDir,
        name: "Ops $HOME",
        brief: "Ops tracker.",
        github: "acme/ops",
        execFile: (cmd, args) => {
          if (cmd === "git" && args[0] === "commit") {
            throw new Error("Author identity unknown\n*** Please tell me who you are.");
          }
        },
      }),
    ).toThrow(
      /initial git commit was skipped.*GitHub repository acme\/ops was not created.*'chore: scaffold Ops \$HOME with arrusted create'/i,
    );
  });

  it("keeps empty database URL exports shadowing .env.local under Bun", () => {
    const dir = makeTempDir("arrusted-bun-env-");
    const appDir = path.join(dir, "starter");
    createApp({ directory: appDir, name: "Check", brief: "Check", git: false });
    const authTs = readFileSync(path.join(appDir, "app/data/auth.ts"), "utf8");
    const requiredEnvMatch = /export function requiredEnv[\s\S]*?\n\}/u.exec(authTs);
    expect(requiredEnvMatch).not.toBeNull();
    const requiredEnvSource = requiredEnvMatch![0];
    expect(requiredEnvSource).toContain("primary?.trim()");

    const bunBin = process.execPath.includes("bun") ? process.execPath : "bun";
    writeFileSync(
      path.join(appDir, ".env.local"),
      "MIGRATION_DATABASE_URL=postgresql://working_owner@127.0.0.1:5432/working\nAPP_DATABASE_URL=postgresql://working_app@127.0.0.1:5432/working\nAUTH_DATABASE_URL=postgresql://working_auth@127.0.0.1:5432/working\n",
    );
    const bunEnvCheck = spawnSync(
      bunBin,
      [
        "-e",
        `${requiredEnvSource.replace(/^export /u, "")}
let migError = "";
try { requiredEnv("MIGRATION_DATABASE_URL"); } catch (e) { migError = e instanceof Error ? e.message : String(e); }
console.log(JSON.stringify({
  mig: process.env.MIGRATION_DATABASE_URL,
  app: process.env.APP_DATABASE_URL,
  auth: process.env.AUTH_DATABASE_URL,
  resolvedAuth: requiredEnv("AUTH_DATABASE_URL", "APP_DATABASE_URL"),
  rawSecret: requiredEnv("BETTER_AUTH_SECRET"),
  migError,
}));`,
      ],
      {
        cwd: appDir,
        encoding: "utf8",
        env: {
          ...process.env,
          MIGRATION_DATABASE_URL: "",
          APP_DATABASE_URL: "postgresql://127.0.0.1:5432/check_db",
          AUTH_DATABASE_URL: "",
          BETTER_AUTH_SECRET: `${"s".repeat(31)} `,
        },
      },
    );
    expect(bunEnvCheck.error).toBeUndefined();
    expect(bunEnvCheck.status).toBe(0);
    expect(JSON.parse(bunEnvCheck.stdout.trim())).toEqual({
      mig: "",
      app: "postgresql://127.0.0.1:5432/check_db",
      auth: "",
      resolvedAuth: "postgresql://127.0.0.1:5432/check_db",
      rawSecret: `${"s".repeat(31)} `,
      migError: "Configure MIGRATION_DATABASE_URL before starting the app.",
    });
  }, 15_000);
});
