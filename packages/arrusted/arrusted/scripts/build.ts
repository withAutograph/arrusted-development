import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.resolve(pkgRoot, "../../..");
const distDir = path.join(pkgRoot, "dist");
const assetsDir = path.join(pkgRoot, "assets");

rmSync(distDir, { recursive: true, force: true });
rmSync(assetsDir, { recursive: true, force: true });
mkdirSync(assetsDir, { recursive: true });
mkdirSync(path.join(distDir, "auth"), { recursive: true });
mkdirSync(path.join(distDir, "ui"), { recursive: true });
mkdirSync(path.join(distDir, "canvas"), { recursive: true });

cpSync(
  path.join(repoRoot, "packages/schema-compiler/cue/app-manifest.cue"),
  path.join(assetsDir, "app-manifest.cue"),
);
cpSync(
  path.join(repoRoot, "packages/schema-compiler/cue/app-selection.cue"),
  path.join(assetsDir, "app-selection.cue"),
);
cpSync(path.join(repoRoot, "packages/auth/schema.sql"), path.join(assetsDir, "schema.sql"));
cpSync(
  path.join(repoRoot, "packages/auth/single-organization-membership.sql"),
  path.join(assetsDir, "single-organization-membership.sql"),
);

const coreEntries = [
  "src/index.ts",
  "src/data.ts",
  "src/artifact-helpers.ts",
  "src/actor-binding.ts",
  "src/errors.ts",
  "src/pool.ts",
  "src/server.ts",
  "src/client.ts",
  "src/routes.ts",
  "src/next.ts",
  "src/cli.ts",
];

const authEntries = [
  "src/auth/index.ts",
  "src/auth/server.ts",
  "src/auth/client.ts",
  "src/auth/cli.ts",
];

const uiEntries = ["src/ui/index.tsx", "src/ui/grid-basic.ts", "src/ui/grid-advanced.ts"];

const canvasClientEntries = [
  "src/canvas/index.ts",
  "src/canvas/client.ts",
  "src/canvas/protocol.ts",
];

const canvasServerEntries = ["src/canvas/server.ts"];

const nodeExternals = [
  "pg",
  "zod",
  "@libpg-query/parser",
  "@modelcontextprotocol/server",
  "next",
  "react",
  "server-only",
  "client-only",
  "better-auth",
  "better-auth/crypto",
  "better-auth/next-js",
  "better-auth/plugins",
  "better-auth/react",
  "better-auth/client/plugins",
];

const uiExternals = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "@heroicons/react",
  "@heroicons/react/24/outline",
  "@heroicons/react/24/solid",
  "ag-grid-community",
  "ag-grid-enterprise",
  "ag-grid-react",
  "react-day-picker",
];

const canvasClientExternals = [
  ...uiExternals,
  "zod",
  "ag-charts-community",
  "ag-charts-enterprise",
  "ag-charts-react",
];

function runChecked(cmd: string, args: string[]) {
  const result = spawnSync(cmd, args, {
    cwd: pkgRoot,
    encoding: "utf8",
    stdio: "inherit",
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

// 1. Pack core + auth entries on platform=node.
// Build core into dist/ and auth into dist/auth/ so nested subpath exports stay cleanly structured.
runChecked("bunx", [
  "vp",
  "pack",
  ...coreEntries,
  "--format",
  "esm",
  "--platform",
  "node",
  "--no-fixed-extension",
  "--no-dts",
  "--no-clean",
  "--out-dir",
  "dist",
  "--no-config",
  "--no-fail-on-warn",
  ...nodeExternals.flatMap((ext) => ["--deps.never-bundle", ext]),
]);

runChecked("bunx", [
  "vp",
  "pack",
  ...authEntries,
  "--format",
  "esm",
  "--platform",
  "node",
  "--no-fixed-extension",
  "--no-dts",
  "--no-clean",
  "--out-dir",
  "dist/auth",
  "--no-config",
  "--no-fail-on-warn",
  ...nodeExternals.flatMap((ext) => ["--deps.never-bundle", ext]),
]);

// 2. Pack UI entries on platform=neutral into dist/ui/.
runChecked("bunx", [
  "vp",
  "pack",
  ...uiEntries,
  "--format",
  "esm",
  "--platform",
  "neutral",
  "--no-fixed-extension",
  "--no-dts",
  "--no-clean",
  "--out-dir",
  "dist/ui",
  "--no-config",
  "--no-fail-on-warn",
  ...uiExternals.flatMap((ext) => ["--deps.never-bundle", ext]),
]);
rmSync(path.join(distDir, "ui/style.css"), { force: true });

// 2b. Pack Canvas client entries (browser) and server entry (node) into dist/canvas/.
runChecked("bunx", [
  "vp",
  "pack",
  ...canvasClientEntries,
  "--format",
  "esm",
  "--platform",
  "browser",
  "--no-fixed-extension",
  "--no-dts",
  "--no-clean",
  "--out-dir",
  "dist/canvas",
  "--no-config",
  "--no-fail-on-warn",
  ...canvasClientExternals.flatMap((ext) => ["--deps.never-bundle", ext]),
]);
rmSync(path.join(distDir, "canvas/style.css"), { force: true });

runChecked("bunx", [
  "vp",
  "pack",
  ...canvasServerEntries,
  "--format",
  "esm",
  "--platform",
  "node",
  "--no-fixed-extension",
  "--no-dts",
  "--no-clean",
  "--out-dir",
  "dist/canvas",
  "--no-config",
  "--no-fail-on-warn",
  ...nodeExternals.flatMap((ext) => ["--deps.never-bundle", ext]),
]);

// 3. Emit and bundle declaration files.
const tmpDtsDir = mkdtempSync(path.join(tmpdir(), "arrusted-dts-"));
try {
  runChecked("bunx", [
    "tsc",
    "--noEmit",
    "false",
    "--declaration",
    "--emitDeclarationOnly",
    "-p",
    "tsconfig.json",
    "--outDir",
    tmpDtsDir,
    "--rootDir",
    repoRoot,
    "--noCheck",
  ]);
  const dtsTsconfigPath = path.join(tmpDtsDir, "tsconfig.dts.json");
  writeFileSync(
    dtsTsconfigPath,
    JSON.stringify({
      compilerOptions: {
        moduleResolution: "bundler",
        paths: {
          "@/*": ["./packages/arrusted/arrusted/*"],
          "@contracts": ["./packages/contracts/index.d.ts"],
          "@kernel-client": ["./packages/kernel-client/index.d.ts"],
          "@autograph/generated-app-runtime": ["./packages/generated-app-runtime/index.d.ts"],
          "@autograph/generated-app-runtime/*": ["./packages/generated-app-runtime/*"],
          "@autograph/canvas": ["./packages/canvas/index.d.ts"],
          "@autograph/canvas/*": ["./packages/canvas/*"],
          "@autograph/platform-microfrontends/*": [
            "./packages/platform-microfrontends/src/policy/*.d.ts",
          ],
          "@autograph/work-session-tools": ["./packages/work-session-tools/index.d.ts"],
          "@autograph/work-session-tools/*": ["./packages/work-session-tools/*"],
          "@autograph/components": ["./packages/design-systems/core/components/index.d.ts"],
          "@autograph/compositions": ["./packages/design-systems/core/compositions/index.d.ts"],
          "@autograph/icons": ["./packages/design-systems/core/icons/index.d.ts"],
          "@engines/*": ["./packages/engines/*"],
          "@modules/*": ["./packages/modules/*"],
        },
      },
    }),
    "utf8",
  );

  const packDts = (
    entries: readonly string[],
    outDir: string,
    platform: "node" | "neutral",
    externals: readonly string[],
  ) => {
    const dtsEntries = entries.map((entry) =>
      path.join(tmpDtsDir, "packages/arrusted/arrusted", entry.replace(/\.tsx?$/u, ".d.ts")),
    );
    runChecked("bunx", [
      "vp",
      "pack",
      ...dtsEntries,
      "--format",
      "esm",
      "--platform",
      platform,
      "--no-fixed-extension",
      "--dts.dtsInput",
      "--no-clean",
      "--out-dir",
      outDir,
      "--no-config",
      "--no-fail-on-warn",
      "--tsconfig",
      dtsTsconfigPath,
      ...externals.flatMap((ext) => ["--deps.never-bundle", ext]),
    ]);
  };

  packDts(coreEntries, "dist", "node", nodeExternals);
  packDts(authEntries, "dist/auth", "node", nodeExternals);
  packDts(uiEntries, "dist/ui", "neutral", uiExternals);
  packDts(canvasClientEntries, "dist/canvas", "neutral", canvasClientExternals);
  packDts(canvasServerEntries, "dist/canvas", "node", nodeExternals);
} finally {
  rmSync(tmpDtsDir, { recursive: true, force: true });
}

// 4. Enforce ag-grid-enterprise isolation across the entire dist/ui/index.js static import graph.
function assertNoEnterpriseLeak(entryFile: string): void {
  const visited = new Set<string>();
  const queue = [path.resolve(entryFile)];
  const importPattern = /(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/gu;
  while (queue.length > 0) {
    const current = queue.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const source = readFileSync(current, "utf8");
    if (source.includes("ag-grid-enterprise")) {
      throw new Error(
        `Build invariant violated: ${path.relative(pkgRoot, current)} reachable from dist/ui/index.js must not reference ag-grid-enterprise.`,
      );
    }
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[1];
      if (!specifier || !specifier.startsWith(".")) continue;
      const target = path.resolve(path.dirname(current), specifier);
      if (
        target.endsWith(".js") &&
        readdirSync(path.dirname(target)).includes(path.basename(target))
      ) {
        queue.push(target);
      }
    }
  }
}
assertNoEnterpriseLeak(path.join(distDir, "ui/index.js"));
assertNoEnterpriseLeak(path.join(distDir, "canvas/index.js"));

// Ensure dist/cli.js never eagerly imports optional peer better-auth so minimal installs can run --help / compile / migrate.
const cliJs = readFileSync(path.join(distDir, "cli.js"), "utf8");
if (cliJs.includes("better-auth")) {
  throw new Error(
    "Build invariant violated: dist/cli.js must not eagerly import optional peer better-auth.",
  );
}

// Ensure dist/canvas/* bundles have no undeclared runtime dependencies or private @autograph/* declaration leaks.
const pkgJson = JSON.parse(readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};
const allowedPackages = new Set([
  ...Object.keys(pkgJson.dependencies ?? {}),
  ...Object.keys(pkgJson.peerDependencies ?? {}),
]);
const barePackageName = (specifier: string): string =>
  specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : (specifier.split("/")[0] ?? specifier);
const dtsSpecifierPattern =
  /(?:(?:^|\n)\s*(?:import|export)\b[^\n;]*?\bfrom\s+|(?:^|\n)\s*import\s+|import\s*\(\s*)["']([^"']+)["']/gu;
const jsSpecifierPattern =
  /(?:^|\n)\s*(?:import|export)\b[^\n;]*?\bfrom\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/gu;
for (const file of readdirSync(path.join(distDir, "canvas"))) {
  const fullPath = path.join(distDir, "canvas", file);
  const source = readFileSync(fullPath, "utf8");
  if (file.endsWith(".d.ts")) {
    for (const match of source.matchAll(dtsSpecifierPattern)) {
      const spec = match[1];
      if (!spec || spec.startsWith(".") || spec.startsWith("node:")) continue;
      if (
        spec.startsWith("@/") ||
        spec.startsWith("@autograph/") ||
        spec.startsWith("@contracts") ||
        spec.startsWith("@modules/") ||
        spec.startsWith("@engines/") ||
        spec.startsWith("@kernel-client")
      ) {
        throw new Error(
          `Build invariant violated: dist/canvas/${file} leaks private workspace declaration import "${spec}".`,
        );
      }
    }
  } else if (file.endsWith(".js")) {
    if (
      source.includes("ag-grid-enterprise") ||
      source.includes("ag-charts-enterprise@") ||
      source.includes("node_modules/.bun/ag-charts-enterprise") ||
      source.includes("node_modules/ag-charts-enterprise")
    ) {
      throw new Error(
        `Build invariant violated: dist/canvas/${file} bundles commercial enterprise code.`,
      );
    }
    for (const match of source.matchAll(jsSpecifierPattern)) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (!spec || spec.startsWith(".") || spec.startsWith("node:")) continue;
      const pkgName = barePackageName(spec);
      if (!allowedPackages.has(pkgName)) {
        throw new Error(
          `Build invariant violated: dist/canvas/${file} imports undeclared runtime dependency "${spec}".`,
        );
      }
    }
  }
}

// 5. Ensure "use client" directive on client entrypoints.
for (const relPath of [
  "client.js",
  "auth/client.js",
  "ui/index.js",
  "canvas/index.js",
  "canvas/client.js",
]) {
  const fullPath = path.join(distDir, relPath);
  const content = readFileSync(fullPath, "utf8");
  if (!content.startsWith('"use client"') && !content.startsWith("'use client'")) {
    writeFileSync(fullPath, `"use client";\n${content}`, "utf8");
  }
}

// 6. Bundle Tailwind + editable-grid CSS under dist/ui/styles.css so @source only scans dist/ui/**.
const themeCssRaw = readFileSync(
  path.join(repoRoot, "packages/design-systems/core/tokens/theme.css"),
  "utf8",
);
const themeCssBody = themeCssRaw.replace(/^@import\s+["']tailwindcss["'];\s*/u, "");

const gridCssFiles = [
  "dirty-glyph.css",
  "diff-cell.css",
  "invalid-cell.css",
  "cell-editor-mount.css",
  "row-meta-row.css",
  "header-chrome.css",
  "grouped-grid/grouped-grid.css",
].map((file) => readFileSync(path.join(repoRoot, "packages/modules/editable-grid", file), "utf8"));

const orgChartCssFiles = ["canvas.css", "org-chart.css", "node-card.css", "relation-graph.css"].map(
  (file) => readFileSync(path.join(repoRoot, "packages/modules/org-chart", file), "utf8"),
);

const bundledStyles = [
  '@source "./**/*.js";',
  '@source "../canvas/**/*.js";',
  themeCssBody.trim(),
  ...gridCssFiles.map((css) => css.trim()),
  ...orgChartCssFiles.map((css) => css.trim()),
  "",
].join("\n\n");

writeFileSync(path.join(distDir, "ui/styles.css"), bundledStyles, "utf8");
