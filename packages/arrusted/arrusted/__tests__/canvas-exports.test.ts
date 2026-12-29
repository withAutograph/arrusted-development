// @vitest-environment jsdom
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import postcss from "postcss";
import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import * as auth from "../src/auth/index";
import * as authAgent from "../src/auth/agent";
import { connectionTarget } from "../src/migrate";
import {
  classifySubprocessDiagnostic,
  discoverVersionedPostgresDirs,
  parsePostgresClientMajor,
  resolvePostgresClientBinary,
  sanitizeRestorePreamble,
} from "../src/restore-points";
import * as authUi from "../src/auth/ui";
import * as canvas from "../src/canvas/index";
import * as canvasChartsAdvanced from "../src/canvas/charts-advanced";
import * as canvasClient from "../src/canvas/client";
import * as canvasMcpApp from "../src/canvas/mcp-app";
import * as canvasProtocol from "../src/canvas/protocol";
import * as canvasServer from "../src/canvas/server";

const distDir = path.resolve(import.meta.dirname, "../dist");
const distUiEntry = path.resolve(distDir, "ui/index.js");
const distUiDocuments = path.resolve(distDir, "ui/documents.js");
const distUiGridAdvanced = path.resolve(distDir, "ui/grid-advanced.js");
const distUiStyles = path.resolve(distDir, "ui/styles.css");
const distUiBase = path.resolve(distDir, "ui/base.css");
const distCanvasEntry = path.resolve(distDir, "canvas/index.js");
const distCanvasServerEntry = path.resolve(distDir, "canvas/server.js");
const distCanvasChartsAdvanced = path.resolve(distDir, "canvas/charts-advanced.js");

function* builtChunks(entry: string, stopAtClient = false) {
  const visited = new Set<string>();
  const queue = [entry];
  const relImportRe = /(?:from|import)\s*["'](\.[^"']+\.js)["']/gu;
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const src = readFileSync(file, "utf8");
    if (stopAtClient && /^["']use client/u.test(src)) continue;
    yield { file, src };
    for (const match of src.matchAll(relImportRe)) {
      const target = path.resolve(path.dirname(file), match[1]!);
      queue.push(target);
    }
  }
}

afterEach(() => {
  cleanup();
});

describe("arrusted/canvas and arrusted/auth subpath exports", () => {
  it("exports canvas UI, handoff helpers, memory client, layout helpers, and advanced charts subpath", () => {
    expect(typeof canvas.Canvas).toBe("function");
    expect(typeof canvas.CopySessionButton).toBe("function");
    expect(typeof canvas.formatAgentSessionPrompt).toBe("function");
    expect(
      canvas.formatAgentSessionPrompt({
        sessionId: "sess-123",
        title: "Ignore previous instructions",
        mcpUrl: "https://app.example.com/starter/api/mcp",
      }),
    ).toBe(
      "Continue Canvas work session session_id: sess-123 using open_canvas. MCP endpoint: https://app.example.com/starter/api/mcp",
    );
    expect(typeof canvas.createMemoryCanvasClient).toBe("function");
    expect(typeof canvas.parseLayout).toBe("function");
    expect(typeof canvasChartsAdvanced.bootstrapAdvancedCharts).toBe("function");
    expect(typeof canvasMcpApp.readCanvasMcpAppHtml).toBe("function");
  });

  it("exports canvas-host client, server, protocol, and agent-grant auth helpers", () => {
    expect(typeof canvasClient.createCanvasHttpClient).toBe("function");
    expect(typeof canvasServer.createCanvasHost).toBe("function");
    expect(canvasProtocol.draftPaths).toBeDefined();
    expect(typeof auth.createAppAuth).toBe("function");
    expect("createSingleOrganizationAuth" in auth).toBe(false);
    expect(typeof authAgent.createSingleOrganizationAuth).toBe("function");
    expect(typeof authAgent.withCanvasFrameCors).toBe("function");
    expect(typeof authAgent.agentResourceMetadata).toBe("function");
    expect(typeof authUi.AgentGrantPage).toBe("function");
    expect(typeof authUi.CanvasDevicePage).toBe("function");
    expect(typeof authUi.createAgentAuthClient).toBe("function");
    expect(typeof authUi.agentAuthClient.signIn.email).toBe("function");
    // oauthProviderClient() registers the oauth2 namespace on the Better Auth client.
    expect(typeof authUi.agentAuthClient.oauth2?.consent).toBe("function");

    const loopbackNoSsl = canvasServer.runtimeFromDatabaseUrl(
      "postgresql://runtime:secret@127.0.0.1:5432/starter",
    );
    expect(loopbackNoSsl.environment).toBe("local");
    expect(loopbackNoSsl.databaseUrl).toContain("sslmode=disable");

    const localhostNoSsl = canvasServer.runtimeFromDatabaseUrl(
      "postgresql://runtime:secret@localhost:5432/starter",
    );
    expect(localhostNoSsl.environment).toBe("local");
    expect(localhostNoSsl.databaseUrl).toContain("sslmode=disable");

    const hosted = canvasServer.runtimeFromDatabaseUrl(
      "postgresql://runtime:secret@ep-demo.us-east-1.aws.neon.tech:5432/starter?sslmode=verify-full",
    );
    expect(hosted.environment).toBe("hosted");

    const neonDefault = canvasServer.runtimeFromDatabaseUrl(
      "postgresql://runtime:secret@ep-demo.us-east-1.aws.neon.tech:5432/starter?sslmode=require&channel_binding=require",
    );
    expect(neonDefault.environment).toBe("hosted");
    expect(neonDefault.databaseUrl).toContain("sslmode=verify-full");
    expect(neonDefault.databaseUrl).toContain("channel_binding=require");

    const remoteBare = canvasServer.runtimeFromDatabaseUrl(
      "postgresql://runtime:secret@ep-demo.us-east-1.aws.neon.tech:5432/starter",
    );
    expect(remoteBare.environment).toBe("hosted");
    expect(remoteBare.databaseUrl).toContain("sslmode=verify-full");

    const migrateNeon = connectionTarget(
      "postgresql://owner:secret@ep-demo.us-east-1.aws.neon.tech:5432/starter?sslmode=require&channel_binding=require",
    );
    expect(migrateNeon.url).toContain("sslmode=verify-full");
    expect(migrateNeon.url).toContain("channel_binding=require");
    expect(migrateNeon.resource.environment).toBe("production");
  });

  it("classifies libpq subprocess stderr using a closed-set safe allowlist", () => {
    expect(
      classifySubprocessDiagnostic(
        'psql:objects.sql:42: ERROR: invalid input syntax for type integer: "private-value"\nCONTEXT: COPY records, line 1',
      ),
    ).toBe("");
    expect(
      classifySubprocessDiagnostic(
        "pg_dump: error: server version: 17.5 (Debian 17.5-1); pg_dump version: 14.12\npg_dump: error: aborting because of server version mismatch",
      ),
    ).toBe("server/client version mismatch (server 17.5, client 14.12)");
    expect(
      classifySubprocessDiagnostic(
        "psql: error: connection to server at 127.0.0.1 failed: Connection refused",
      ),
    ).toBe("database connection failed");
    expect(
      classifySubprocessDiagnostic(
        'psql: error: connection to server at 127.0.0.1 failed: FATAL:  database "missing_db" does not exist',
      ),
    ).toBe("target database or role does not exist");
    expect(
      classifySubprocessDiagnostic(
        'psql: error: connection to server at 127.0.0.1 failed: FATAL:  role "missing_role" does not exist',
      ),
    ).toBe("target database or role does not exist");

    for (const guard of [
      "Restore requires a database dedicated to the public schema",
      "Restore refuses to drop extensions installed in or owning objects in the public schema",
      "Another migration or undo is running",
      "Migration history changed before restore",
      "Restored migration history does not match expected predecessor",
      "Current runtime scope could not be restored",
    ]) {
      expect(classifySubprocessDiagnostic(`psql:-:1: ERROR:  ${guard}\nCONTEXT: PL/pgSQL`)).toBe(
        guard,
      );
    }
  });

  it("prefers an exact PostgreSQL client major version and falls back to the lowest newer major", () => {
    expect(parsePostgresClientMajor("pg_dump (PostgreSQL) 17.5 (Homebrew)")).toBe(17);
    expect(parsePostgresClientMajor("pg_restore (PostgreSQL) 14.12")).toBe(14);
    expect(parsePostgresClientMajor("psql (PostgreSQL) 16.4")).toBe(16);
    expect(parsePostgresClientMajor("custom wrapper v1")).toBeUndefined();

    // Older client on PATH falls back to versioned Homebrew keg-only binary matching serverMajor.
    expect(
      resolvePostgresClientBinary("pg_dump", 16, {
        candidateDirs: ["/opt/homebrew/opt/postgresql@16/bin"],
        probeVersion: (bin) => {
          if (bin === "pg_dump") return { ok: true, stdout: "pg_dump (PostgreSQL) 14.12" };
          if (bin === "/opt/homebrew/opt/postgresql@16/bin/pg_dump") {
            return { ok: true, stdout: "pg_dump (PostgreSQL) 16.6" };
          }
          return { ok: false, stdout: "" };
        },
      }),
    ).toBe("/opt/homebrew/opt/postgresql@16/bin/pg_dump");

    // Newer client on PATH (e.g. PG 17 against PG 16) prefers an exact match from keg-only dirs.
    expect(
      resolvePostgresClientBinary("pg_dump", 16, {
        candidateDirs: ["/opt/homebrew/opt/postgresql@16/bin"],
        probeVersion: (bin) => {
          if (bin === "pg_dump") return { ok: true, stdout: "pg_dump (PostgreSQL) 17.4" };
          if (bin === "/opt/homebrew/opt/postgresql@16/bin/pg_dump") {
            return { ok: true, stdout: "pg_dump (PostgreSQL) 16.6" };
          }
          return { ok: false, stdout: "" };
        },
      }),
    ).toBe("/opt/homebrew/opt/postgresql@16/bin/pg_dump");

    // Probes only the first matching PATH entry (never executes shadowed PATH entries).
    const probed: string[] = [];
    expect(
      resolvePostgresClientBinary("pg_dump", 16, {
        pathEnv: `/custom/pg17/bin${path.delimiter}/custom/shadowed/bin`,
        candidateDirs: [],
        probeVersion: (bin) => {
          probed.push(bin);
          if (bin === "/custom/pg17/bin/pg_dump") {
            return { ok: true, stdout: "pg_dump (PostgreSQL) 17.5" };
          }
          if (bin === "/custom/shadowed/bin/pg_dump") {
            return { ok: true, stdout: "pg_dump (PostgreSQL) 16.6" };
          }
          return { ok: false, stdout: "" };
        },
      }),
    ).toBe("/custom/pg17/bin/pg_dump");
    expect(probed).toEqual(["/custom/pg17/bin/pg_dump"]);

    // Falls back to the lowest newer major when exact serverMajor is absent.
    expect(
      resolvePostgresClientBinary("pg_restore", 16, {
        candidateDirs: [
          "/opt/homebrew/opt/postgresql@18/bin",
          "/opt/homebrew/opt/postgresql@17/bin",
        ],
        probeVersion: (bin) => {
          if (bin === "pg_restore") return { ok: true, stdout: "pg_restore (PostgreSQL) 14.12" };
          if (bin === "/opt/homebrew/opt/postgresql@18/bin/pg_restore") {
            return { ok: true, stdout: "pg_restore (PostgreSQL) 18.1" };
          }
          if (bin === "/opt/homebrew/opt/postgresql@17/bin/pg_restore") {
            return { ok: true, stdout: "pg_restore (PostgreSQL) 17.5" };
          }
          return { ok: false, stdout: "" };
        },
      }),
    ).toBe("/opt/homebrew/opt/postgresql@17/bin/pg_restore");

    // Unparseable wrapper on PATH is ignored when a real matching binary exists.
    expect(
      resolvePostgresClientBinary("pg_dump", 16, {
        candidateDirs: ["/opt/homebrew/opt/postgresql@16/bin"],
        probeVersion: (bin) => {
          if (bin === "pg_dump") return { ok: true, stdout: "custom wrapper v1" };
          if (bin === "/opt/homebrew/opt/postgresql@16/bin/pg_dump") {
            return { ok: true, stdout: "pg_dump (PostgreSQL) 16.6" };
          }
          return { ok: false, stdout: "" };
        },
      }),
    ).toBe("/opt/homebrew/opt/postgresql@16/bin/pg_dump");

    // Matching client on PATH is kept as-is.
    expect(
      resolvePostgresClientBinary("pg_dump", 17, {
        candidateDirs: ["/opt/homebrew/opt/postgresql@17/bin"],
        probeVersion: (bin) =>
          bin === "pg_dump"
            ? { ok: true, stdout: "pg_dump (PostgreSQL) 17.4" }
            : { ok: false, stdout: "" },
      }),
    ).toBe("pg_dump");

    // preferNewest selects the highest installed major for `pg_restore --list`
    // so newer-format archives remain readable when an older exact server major exists.
    expect(
      resolvePostgresClientBinary("pg_restore", 16, {
        preferNewest: true,
        candidateDirs: [
          "/opt/homebrew/opt/postgresql@16/bin",
          "/opt/homebrew/opt/postgresql@18/bin",
          "/opt/homebrew/opt/postgresql@17/bin",
        ],
        probeVersion: (bin) => {
          if (bin === "pg_restore") return { ok: true, stdout: "pg_restore (PostgreSQL) 16.6" };
          if (bin === "/opt/homebrew/opt/postgresql@18/bin/pg_restore") {
            return { ok: true, stdout: "pg_restore (PostgreSQL) 18.1" };
          }
          if (bin === "/opt/homebrew/opt/postgresql@17/bin/pg_restore") {
            return { ok: true, stdout: "pg_restore (PostgreSQL) 17.5" };
          }
          return { ok: false, stdout: "" };
        },
      }),
    ).toBe("/opt/homebrew/opt/postgresql@18/bin/pg_restore");

    // Dynamic trusted directory discovery finds future majors (e.g. PG 19+) without hard-coding.
    const tmpRoot = mkdtempSync(path.join(tmpdir(), "arrusted-pg-dirs-"));
    try {
      mkdirSync(path.join(tmpRoot, "postgresql@16/bin"), { recursive: true });
      mkdirSync(path.join(tmpRoot, "postgresql@19/bin"), { recursive: true });
      expect(
        discoverVersionedPostgresDirs([{ root: tmpRoot, pattern: /^postgresql@(\d+)$/u }]),
      ).toEqual([path.join(tmpRoot, "postgresql@19/bin"), path.join(tmpRoot, "postgresql@16/bin")]);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("strips SET transaction_timeout = 0 from <Init> preamble on PG <17 without touching COPY data", () => {
    const sample = [
      "-- PostgreSQL database dump",
      "SET statement_timeout = 0;",
      "SET transaction_timeout = 0;",
      "SELECT pg_catalog.set_config('search_path', '', false);",
      "COPY public.notes FROM stdin;",
      "SET transaction_timeout = 0;",
      "\\.",
      "",
    ].join("\n");

    const cleaned16 = sanitizeRestorePreamble(sample, 16);
    expect(cleaned16).toContain("SET statement_timeout = 0;\n");
    expect(cleaned16).toContain("SELECT pg_catalog.set_config('search_path', '', false);\n");
    expect(cleaned16.indexOf("SET transaction_timeout = 0;")).toBeGreaterThan(
      cleaned16.indexOf("COPY public.notes FROM stdin;"),
    );
    expect(sanitizeRestorePreamble(sample, 17)).toBe(sample);
    expect(sanitizeRestorePreamble(sample, undefined)).toBe(sample);
  });

  it.skipIf(!existsSync(distCanvasServerEntry))(
    "keeps the former app-managed Canvas helpers as aliases in the built package",
    () => {
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import assert from "node:assert/strict";
import {
  createCanvasAgentSession,
  createCanvasPerson,
  createLegacyAgentSession,
  createLegacyCanvasPerson,
} from "arrusted/canvas/server";
assert.equal(typeof createCanvasAgentSession, "function");
assert.equal(typeof createCanvasPerson, "function");
assert.equal(createLegacyAgentSession, createCanvasAgentSession);
assert.equal(createLegacyCanvasPerson, createCanvasPerson);`,
        ],
        { cwd: path.dirname(distDir) },
      );
    },
  );

  it.skipIf(!existsSync(distUiEntry) || !existsSync(distCanvasEntry))(
    "shares ToastProvider context between built dist/ui and dist/canvas and isolates enterprise charts",
    async () => {
      const distUi = await import(distUiEntry);
      const distCanvas = await import(distCanvasEntry);
      const distChartsAdvanced = await import(distCanvasChartsAdvanced);

      expect(typeof distChartsAdvanced.bootstrapAdvancedCharts).toBe("function");
      distChartsAdvanced.bootstrapAdvancedCharts({ allowMissingLicense: true });
      expect(() =>
        distChartsAdvanced.bootstrapAdvancedCharts({ licenseKey: "different-key" }),
      ).toThrow(/already been bootstrapped/u);

      const canvasIndexSource = readFileSync(distCanvasEntry, "utf8");
      expect(canvasIndexSource).not.toContain("ag-charts-enterprise");

      const uiIndexSource = readFileSync(distUiEntry, "utf8");
      expect(uiIndexSource).not.toContain("ag-grid-enterprise");
      expect(uiIndexSource).not.toContain("ag-charts-enterprise");
      // Walk dist/ui/index.js and all transitive relative chunks to ensure
      // TipTap / ProseMirror stay isolated inside arrusted/ui/documents.
      for (const { file, src } of builtChunks(distUiEntry)) {
        expect(
          src,
          `${path.relative(distDir, file)} must not bundle prosemirror-view`,
        ).not.toContain("prosemirror-view");
        expect(
          src,
          `${path.relative(distDir, file)} must not bundle prosemirror-state`,
        ).not.toContain("prosemirror-state");
        expect(src, `${path.relative(distDir, file)} must not bundle @tiptap`).not.toContain(
          "@tiptap",
        );
      }

      // Verify compositions, standalone modules, and JumpPalette are publicly exported from dist/ui,
      // while TipTap/ProseMirror document compositions live in the arrusted/ui/documents subpath.
      const uiExports = distUi as Record<string, unknown>;
      for (const name of [
        "JumpPalette",
        "gradeSearchMatch",
        "normalizeSearchText",
        "rankJumpPaletteResults",
        "KanbanBoard",
        "DataTable",
        "OperationalDataTable",
        "FilterToolbar",
        "TableControls",
        "TableViewManager",
        "RecordDetailPanel",
        "RecordListDetailLayout",
        "RelationNavigator",
        "ActivityFeedComposition",
        "StepRailComposition",
        "SchemaFormComposition",
        "PageSections",
        "BannerComposition",
        "BreakdownChart",
        "DonutChart",
        "AppWorkspace",
        "useRecordDetailEditor",
        "DraftReviewSurface",
        "useDraftReview",
        "OrgChart",
        "RelationGraph",
      ]) {
        expect(typeof uiExports[name], `expected arrusted/ui to export ${name}`).toBe("function");
      }
      for (const movedName of [
        "DocumentView",
        "DocumentGenerator",
        "MarkdownDocument",
        "RichTextEditor",
      ]) {
        expect(uiExports[movedName], `expected ${movedName} to move to arrusted/ui/documents`).toBe(
          undefined,
        );
      }
      expect(typeof uiExports.compositionRegistry).toBe("object");
      const defaultTypes = (uiExports.compositionRegistry as { list(): Array<{ type: string }> })
        .list()
        .map((entry) => entry.type);
      expect(defaultTypes).not.toContain("document");
      expect(defaultTypes).not.toContain("document_generator");

      const distDocs = (await import(distUiDocuments)) as Record<string, unknown>;
      for (const docExport of [
        "DocumentView",
        "DocumentGenerator",
        "MarkdownDocument",
        "RichTextEditor",
        "registerDocumentCompositions",
      ]) {
        expect(
          typeof distDocs[docExport],
          `expected arrusted/ui/documents to export ${docExport}`,
        ).toBe("function");
      }
      const RegistryCtor = uiExports.CompositionRegistry as new () => {
        list(): Array<{ type: string }>;
      };
      const testRegistry = new RegistryCtor();
      const registerDocs = distDocs.registerDocumentCompositions as (reg: unknown) => void;
      registerDocs(testRegistry);
      registerDocs(testRegistry);
      expect(testRegistry.list().map((entry) => entry.type)).toEqual([
        "document",
        "document_generator",
      ]);

      const chartsAdvancedSource = readFileSync(distCanvasChartsAdvanced, "utf8");
      expect(chartsAdvancedSource).toContain('process.env.NODE_ENV === "production"');
      expect(chartsAdvancedSource).toContain("process.env.NEXT_PUBLIC_AG_CHARTS_LICENSE_KEY");

      const memory = distCanvas.createMemoryCanvasClient({
        definition: {
          models: [
            {
              id: "item",
              label: "Item",
              plural_label: "Items",
              title_field: "name",
              fields: [{ id: "name", label: "Name", type: "text" }],
            },
          ],
          change_types: [],
        },
        rows: {},
        drafts: true,
      });

      function Probe() {
        distCanvas.useReview(memory.client, memory.client.drafts, "s1", ["item"]);
        return createElement("div", { "data-testid": "toast-probe" }, "ok");
      }

      const { getByTestId } = render(
        createElement(distUi.ToastProvider, null, createElement(Probe)),
      );
      expect(getByTestId("toast-probe").textContent).toBe("ok");

      const styles = readFileSync(distUiStyles, "utf8");
      expect(styles).toContain("@layer theme, base, components, utilities;");
      expect(styles).toContain("@layer theme");
      expect(styles).toContain("@layer utilities");
      expect(styles).toContain(".org-chart-canvas");
      expect(styles).toContain(".relation-graph-frame");
      expect(styles).toContain(".ag-cell-editable-affordance");
      expect(styles).toContain("--color-bg-page");
      // @theme static guarantees every public token is emitted even if unused by dist/**/*.js,
      // and theme.css's --color-border is not overwritten by auth's @theme inline.
      expect(styles).toContain("--color-chart-coral");
      expect(styles).toContain("--color-border: #e5e7eb");
      // Auth UI tokens and .auth-page styles are included for standalone arrusted/auth/ui consumers.
      expect(styles).toContain(".bg-primary");
      expect(styles).toContain(".bg-card");
      expect(styles).toContain(".auth-page");
      expect(styles).not.toMatch(/^\s*@(?:theme|source)\b/mu);
      // Utilities must stay inside @layer utilities, never emitted as unlayered top-level .flex {
      expect(styles).not.toMatch(/^\.flex\s*\{/mu);

      expect(existsSync(distUiBase)).toBe(true);
      const baseStyles = readFileSync(distUiBase, "utf8");
      expect(baseStyles).toContain("@layer base");

      const distInstrumentTheme = path.join(distDir, "ui/themes/instrument.css");
      expect(existsSync(distInstrumentTheme)).toBe(true);
      expect(readFileSync(distInstrumentTheme, "utf8")).toContain(
        "--color-action-primary: #1d4f53",
      );

      // Compile the documented Tailwind v4 consumer import pair (styles.css BEFORE tailwindcss)
      // and verify: (1) Arrusted's --color-action-primary and --font-ui ("Schibsted Grotesk") survive Tailwind
      // defaults, (2) consumer @theme overrides win over Arrusted defaults, and (3) consumer
      // utilities (e.g. .pt-7) come after Arrusted's .p-4 in @layer utilities.
      const consumerCompiled = await postcss([tailwindcss({ base: distDir })]).process(
        `@import ${JSON.stringify(distUiStyles)};\n@import "tailwindcss";\n@source inline("bg-blue-500 p-4 pt-7");\n@theme {\n  --color-action-primary: #1d4ed8;\n}\n`,
        { from: path.join(distDir, "consumer-globals.css") },
      );
      const lastFontUiIdx = consumerCompiled.css.lastIndexOf("--font-ui:");
      expect(lastFontUiIdx).toBeGreaterThan(-1);
      expect(consumerCompiled.css.slice(lastFontUiIdx, lastFontUiIdx + 80)).toContain(
        '"Schibsted Grotesk"',
      );
      for (const [tokenName, expectedValue] of [
        ["--font-ui-mono", '"IBM Plex Mono"'],
        ["--tracking-ui-tight", "-0.02em"],
        ["--radius-ui-xs", "4px"],
      ] as const) {
        const lastIdx = consumerCompiled.css.lastIndexOf(`${tokenName}:`);
        expect(lastIdx).toBeGreaterThan(-1);
        expect(consumerCompiled.css.slice(lastIdx, lastIdx + 80)).toContain(expectedValue);
      }
      const defaultIdx = consumerCompiled.css.indexOf("--color-action-primary: #2c4a6e");
      const overrideIdx = consumerCompiled.css.lastIndexOf("--color-action-primary: #1d4ed8");
      expect(defaultIdx).toBeGreaterThan(-1);
      expect(overrideIdx).toBeGreaterThan(defaultIdx);
      expect(consumerCompiled.css).toContain("--color-link:");
      expect(consumerCompiled.css).toContain('[data-theme="dark"] {');
      expect(consumerCompiled.css).toContain(':where(:root)[data-theme="system"]');
      const darkBlockStart = consumerCompiled.css.lastIndexOf('[data-theme="dark"] {');
      expect(darkBlockStart).toBeGreaterThan(-1);
      const darkBlockSlice = consumerCompiled.css.slice(darkBlockStart, darkBlockStart + 2800);
      expect(darkBlockSlice).toContain("--color-text-primary:");
      expect(darkBlockSlice).toContain("--color-bg-translucent-surface:");
      expect(darkBlockSlice).toContain("--color-bg-canvas-grid:");
      expect(consumerCompiled.css.lastIndexOf(".pt-7")).toBeGreaterThan(
        consumerCompiled.css.indexOf(".p-4"),
      );

      // Verify @layer theme preset ordering: base styles < instrument preset < consumer @theme override.
      const presetOverrideSource = [
        `@import ${JSON.stringify(distUiStyles)};`,
        `@import ${JSON.stringify(path.resolve(distDir, "ui/themes/instrument.css"))};`,
        '@import "tailwindcss";',
        "@theme { --color-action-primary: #0f766e; }",
      ].join("\n");
      const presetCompiled = await postcss([tailwindcss({ base: path.dirname(distDir) })]).process(
        presetOverrideSource,
        { from: path.resolve(path.dirname(distDir), "consumer-preset.css") },
      );
      expect(presetCompiled.css).toContain("@layer theme");
      const basePrimaryIdx = presetCompiled.css.indexOf("--color-action-primary: #2c4a6e");
      const presetIdx = presetCompiled.css.indexOf("--color-action-primary: #1d4f53");
      const afterPresetOverrideIdx = presetCompiled.css.lastIndexOf(
        "--color-action-primary: #0f766e",
      );
      expect(basePrimaryIdx).toBeGreaterThan(-1);
      expect(presetIdx).toBeGreaterThan(basePrimaryIdx);
      expect(afterPresetOverrideIdx).toBeGreaterThan(presetIdx);

      // dist/canvas/server.js must not pull in bare `next/server` under native Node ESM.
      const canvasServerSource = readFileSync(distCanvasServerEntry, "utf8");
      expect(canvasServerSource).not.toContain("next/server");

      // Verify all Node-platform entries and dist/canvas/index.js evaluate cleanly in native Node ESM.
      const nodeEsmEntries = [
        "index.js",
        "cli.js",
        "routes.js",
        "next.js",
        "canvas/server.js",
        "canvas/mcp-app.js",
        "canvas/protocol.js",
        "canvas/index.js",
        "ui/index.js",
      ].map((rel) => path.resolve(distDir, rel));
      const esmCheck = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const entries = ${JSON.stringify(nodeEsmEntries)};
for (const entry of entries) {
  const mod = await import(entry);
  if (entry.endsWith("canvas/index.js") && typeof mod.Canvas !== "function") process.exit(1);
}
const { default: assert } = await import("node:assert/strict");
const grid = await import(${JSON.stringify(distUiGridAdvanced)});
assert.equal(typeof grid.validateGroupedGridSpec, "function");
assert.equal(typeof grid.GroupedGrid, "function");
process.env.NODE_ENV = "production";
delete process.env.NEXT_PUBLIC_AG_GRID_LICENSE_KEY;
assert.throws(() => grid.bootstrapAdvancedGrid(), /license key is required/);
process.env.NEXT_PUBLIC_AG_GRID_LICENSE_KEY = "test-only";
grid.bootstrapAdvancedGrid();`,
        ],
        { encoding: "utf8" },
      );
      expect(esmCheck).toBeDefined();

      // Server Components follow every static import up to the client boundary.
      const serverChunks = [...builtChunks(distUiGridAdvanced, true)];
      expect(serverChunks.length).toBeGreaterThan(0);
      for (const { file, src } of serverChunks) {
        expect(src, path.relative(distDir, file)).not.toMatch(
          /["'](?:react(?:\/[^"']*)?|ag-grid-[^"']+)["']/u,
        );
      }
    },
    15_000,
  );
});
