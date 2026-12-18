import { describe, expect, it } from "vite-plus/test";
import { buildLiveAgentCommand, parseAcceptanceCliArgs } from "./e2e-acceptance";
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
      args: ["exec", "--full-auto", "build it"],
    });
    expect(buildLiveAgentCommand("cursor", "build it")).toEqual({
      command: "cursor-agent",
      args: ["-p", "build it"],
    });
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
