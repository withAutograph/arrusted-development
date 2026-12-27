import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  buildLiveAgentCommand,
  buildLiveAgentEnv,
  installAcceptanceCustomSection,
  parseAcceptanceCliArgs,
} from "./e2e-acceptance";
import { ACCEPTANCE_SCENARIOS, getAcceptanceScenario } from "./fixtures/e2e-acceptance";

describe("e2e-acceptance CLI & fixtures", () => {
  it("defaults to all scenarios in deterministic mode", () => {
    const parsed = parseAcceptanceCliArgs([]);
    expect(parsed.help).toBe(false);
    expect(parsed.agent).toBeUndefined();
    expect(parsed.keepTmp).toBe(false);
    expect(parsed.timeoutSec).toBe(600);
    expect(parsed.scenarios.map((s) => s.id)).toEqual(["sales-crm", "two-shop-bakery"]);
  });

  it("parses single scenario, live agent, keep-tmp, and timeout flags", () => {
    const parsed = parseAcceptanceCliArgs([
      "--scenario",
      "two-shop-bakery",
      "--agent",
      "codex",
      "--timeout-sec",
      "900",
      "--keep-tmp",
    ]);
    expect(parsed.scenarios.map((s) => s.id)).toEqual(["two-shop-bakery"]);
    expect(parsed.agent).toBe("codex");
    expect(parsed.timeoutSec).toBe(900);
    expect(parsed.keepTmp).toBe(true);
  });

  it("rejects unknown scenarios, invalid agents, and missing flag values", () => {
    expect(() => parseAcceptanceCliArgs(["--scenario", "unknown"])).toThrow(/Unknown scenario/);
    expect(() => parseAcceptanceCliArgs(["--agent", "other"])).toThrow(/Unsupported --agent/);
    expect(() => parseAcceptanceCliArgs(["--timeout-sec", "0"])).toThrow(/Invalid --timeout-sec/);
    expect(() => parseAcceptanceCliArgs(["--timeout-sec", "900ms"])).toThrow(
      /Invalid --timeout-sec/,
    );
    expect(() => parseAcceptanceCliArgs(["--timeout-sec", "1.5"])).toThrow(
      /Invalid --timeout-sec/,
    );
    expect(() => parseAcceptanceCliArgs(["--timeout-sec", "90000"])).toThrow(
      /Invalid --timeout-sec/,
    );
    expect(() => parseAcceptanceCliArgs(["--scenario"])).toThrow(/Missing value for --scenario/);
    expect(() => parseAcceptanceCliArgs(["--agent", "--keep-tmp"])).toThrow(
      /Missing value for --agent/,
    );
    expect(() => parseAcceptanceCliArgs(["--bogus"])).toThrow(/Unknown option/);
  });

  it("builds non-interactive live agent commands for claude, codex, and cursor", () => {
    expect(buildLiveAgentCommand("claude", "build it")).toEqual({
      command: "claude",
      args: ["--print", "--dangerously-skip-permissions", "build it"],
    });
    expect(buildLiveAgentCommand("codex", "build it")).toEqual({
      command: "codex",
      args: ["exec", "--sandbox", "workspace-write", "build it"],
    });
    expect(buildLiveAgentCommand("cursor", "build it")).toEqual({
      command: "cursor-agent",
      args: ["-p", "--force", "build it"],
    });
  });

  it("isolates live agent environment from admin DB and provider credentials", () => {
    const env = buildLiveAgentEnv("claude", {
      PATH: "/usr/bin",
      HOME: "/tmp/home",
      ANTHROPIC_API_KEY: "test-anthropic-key",
      OPENAI_API_KEY: "test-openai-key",
      KERNEL_TEST_DATABASE_URL: "postgres://admin@127.0.0.1/postgres",
      MIGRATION_DATABASE_URL: "postgres://owner@127.0.0.1/db",
      NEON_API_KEY: "neon-secret",
      VERCEL_TOKEN: "vercel-secret",
      GH_TOKEN: "gh-secret",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/tmp/home");
    expect(env.ANTHROPIC_API_KEY).toBe("test-anthropic-key");
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.KERNEL_TEST_DATABASE_URL).toBeUndefined();
    expect(env.MIGRATION_DATABASE_URL).toBeUndefined();
    expect(env.NEON_API_KEY).toBeUndefined();
    expect(env.VERCEL_TOKEN).toBeUndefined();
    expect(env.GH_TOKEN).toBeUndefined();
  });

  it("defines complete Sales CRM and Two-Shop Bakery fixture specs", () => {
    expect(ACCEPTANCE_SCENARIOS).toHaveLength(2);
    for (const id of ["sales-crm", "two-shop-bakery"] as const) {
      const scenario = getAcceptanceScenario(id);
      expect(scenario).toBeDefined();
      expect(scenario?.v1Models.length).toBeGreaterThanOrEqual(3);
      expect(scenario?.v1Schema).toContain(`app_id: "${scenario?.appId}"`);
      expect(scenario?.v2Schema).toContain(`id: "${scenario?.v2AddedModel}"`);
      expect(scenario?.csvImport.expectedTotalAfterUpsert).toBeGreaterThan(
        scenario?.csvImport.expectedInitialCount ?? 0,
      );
      expect(scenario?.csvImport.driftCsv).toContain(scenario?.csvImport.expectedDriftColumn ?? "");
    }
  });
});

describe("deterministic custom sections", () => {
  function withLayout(layout: string, run: (appDir: string, layoutPath: string) => void): void {
    const appDir = mkdtempSync(path.join(tmpdir(), "arrusted-acceptance-section-"));
    try {
      const layoutPath = path.join(appDir, "app/workspace/section-shell.tsx");
      mkdirSync(path.dirname(layoutPath), { recursive: true });
      writeFileSync(layoutPath, layout, "utf8");
      run(appDir, layoutPath);
    } finally {
      rmSync(appDir, { recursive: true, force: true });
    }
  }

  it.each([
    ["sales-crm", "pipeline", "Pipeline"],
    ["two-shop-bakery", "production", "Production"],
  ] as const)("installs the %s page and its main navigation link", (id, route, label) => {
    const scenario = getAcceptanceScenario(id)!;
    const starterLayout = readFileSync(
      new URL("../../../../app/app/workspace/section-shell.tsx", import.meta.url),
      "utf8",
    );
    withLayout(starterLayout, (appDir, layoutPath) => {
      installAcceptanceCustomSection(appDir, scenario);

      const sectionPath = path.join(appDir, "app/(sections)", route, "page.tsx");
      expect(readFileSync(sectionPath, "utf8")).toBe(scenario.customSectionPageTsx);
      const layout = readFileSync(layoutPath, "utf8");
      const mainNav = layout.match(/<nav aria-label="Main">[\s\S]*?<\/nav>/u)?.[0];
      expect(mainNav).toContain(`<SectionLink href="/${route}">${label}</SectionLink>`);
      expect(mainNav).toContain('<SectionLink href="/overview">Overview</SectionLink>');
    });
  });

  it("fails without adding a page if main navigation is missing", () => {
    const scenario = getAcceptanceScenario("sales-crm")!;
    withLayout("export default function Layout() {}", (appDir) => {
      expect(() => installAcceptanceCustomSection(appDir, scenario)).toThrow(
        /main navigation missing/,
      );
      expect(existsSync(path.join(appDir, "app/(sections)/pipeline"))).toBe(false);
    });
  });
});
