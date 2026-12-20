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
import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/postcss";
import postcss from "postcss";
import { build as packBuild } from "vite-plus/pack";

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
mkdirSync(path.join(distDir, "import"), { recursive: true });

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

// Bundle the standalone starter app template + agent-neutral skills for `arrusted create`.
const starterAssetsDir = path.join(assetsDir, "starter");
mkdirSync(starterAssetsDir, { recursive: true });
const starterFilter = (src: string) =>
  !/\.test\.tsx?$/u.test(src) &&
  path.basename(src) !== "__tests__" &&
  !src.includes(`${path.sep}__tests__${path.sep}`);
cpSync(path.join(repoRoot, "app/app"), path.join(starterAssetsDir, "app"), {
  recursive: true,
  filter: starterFilter,
});
cpSync(path.join(repoRoot, "app/features"), path.join(starterAssetsDir, "features"), {
  recursive: true,
  filter: starterFilter,
});
cpSync(path.join(repoRoot, "app/schema"), path.join(starterAssetsDir, "schema"), {
  recursive: true,
});
for (const file of [
  "next.config.ts",
  "postcss.config.mjs",
  ".env.example",
  ".env.migrate.example",
]) {
  cpSync(path.join(repoRoot, "app", file), path.join(starterAssetsDir, file));
}
cpSync(path.join(repoRoot, ".agents/skills"), path.join(starterAssetsDir, ".agents/skills"), {
  recursive: true,
});

// Build the MIT community-only Canvas MCP App HTML bundle and copy into assets/.
const canvasHostDir = path.join(repoRoot, "packages/canvas-host");
const mcpAppBuild = spawnSync("bun", ["run", "build"], {
  cwd: canvasHostDir,
  encoding: "utf8",
  stdio: "inherit",
});
if (mcpAppBuild.status !== 0) {
  process.exit(mcpAppBuild.status ?? 1);
}
const builtMcpAppPath = path.join(canvasHostDir, "dist/mcp-app.html");
const mcpAppHtml = readFileSync(builtMcpAppPath, "utf8");
if (mcpAppHtml.includes("LicenseManager") || mcpAppHtml.includes("AllEnterpriseModule")) {
  throw new Error(
    "Build invariant violated: assets/mcp-app.html must not bundle commercial AG Grid/Charts Enterprise code.",
  );
}
const maxMcpAppBytes = 5_000_000;
if (Buffer.byteLength(mcpAppHtml, "utf8") > maxMcpAppBytes) {
  throw new Error(
    `Build invariant violated: assets/mcp-app.html (${Buffer.byteLength(mcpAppHtml, "utf8")} bytes) exceeds the ${maxMcpAppBytes}-byte response budget.`,
  );
}
cpSync(builtMcpAppPath, path.join(assetsDir, "mcp-app.html"));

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
  "src/auth/agent.ts",
];

const authUiEntries = ["src/auth/ui.tsx"];

const uiEntries = [
  "src/ui/index.tsx",
  "src/ui/documents.tsx",
  "src/ui/grid-basic.ts",
  "src/ui/grid-advanced.ts",
  "src/ui/grid-advanced-client.ts",
];

const canvasClientEntries = [
  "src/canvas/index.ts",
  "src/canvas/client.ts",
  "src/canvas/protocol.ts",
  "src/canvas/charts-advanced.ts",
];

const canvasServerEntries = ["src/canvas/server.ts", "src/canvas/mcp-app.ts"];

const currencySharedEntries = ["src/currency/index.ts"];
const currencyServerEntries = ["src/currency/server.ts"];
const importSharedEntries = ["src/import/index.ts"];
const importUiEntries = ["src/import/ui.tsx"];
const importServerEntries = ["src/import/server.ts"];

const nodeExternals = [
  "pg",
  "zod",
  "@modelcontextprotocol/server",
  "next",
  "react",
  "server-only",
  "client-only",
  "@better-auth/cimd",
  "@better-auth/cimd/node",
  "@better-auth/oauth-provider",
  "better-auth",
  "better-auth/api",
  "better-auth/crypto",
  "better-auth/next-js",
  "better-auth/oauth2",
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
  "@better-auth/oauth-provider/client",
  "better-auth/react",
  "better-auth/client/plugins",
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

// 2. Pack UI + Canvas + Auth UI entries together into dist/ with platform="neutral" so shared
// design-system components and React contexts (ToastProvider, SheetProvider) live in a single
// shared chunk AND Next.js App Router SSR can evaluate "use client" modules in Node without
// triggering browser-only export conditions (e.g. react-textarea-autosize top-level document access).
// Keep literal `process.env.NODE_ENV` un-folded so downstream Next.js/Webpack builds and
// runtime checks (e.g. bootstrapAdvancedGrid, bootstrapAdvancedCharts) evaluate NODE_ENV accurately.
await packBuild({
  cwd: pkgRoot,
  entry: [...uiEntries, ...canvasClientEntries, ...authUiEntries, ...importUiEntries],
  format: "esm",
  platform: "neutral",
  fixedExtension: false,
  dts: false,
  clean: false,
  outDir: "dist",
  config: false,
  failOnWarn: false,
  // Keep the public re-export pointing at the client entry, not its private chunks.
  deps: { neverBundle: [...canvasClientExternals, "./grid-advanced-client.js"] },
  plugins: [
    {
      name: "esm-use-sync-external-store-shim",
      resolveId(id: string) {
        if (
          id === "use-sync-external-store/shim" ||
          id === "use-sync-external-store/shim/index.js" ||
          id === "use-sync-external-store/shim/with-selector" ||
          id === "use-sync-external-store/shim/with-selector.js" ||
          id === "use-sync-external-store/shim/with-selector/index.js"
        ) {
          return path.resolve(pkgRoot, "src/ui/use-sync-external-store-shim.ts");
        }
        return null;
      },
    },
  ],
  inputOptions: {
    resolve: {
      mainFields: ["module", "main"],
      conditionNames: ["import", "module", "default"],
    },
  },
  define: { "process.env.NODE_ENV": "process.env.NODE_ENV" },
});
rmSync(path.join(distDir, "style.css"), { force: true });
rmSync(path.join(distDir, "ui/style.css"), { force: true });
rmSync(path.join(distDir, "canvas/style.css"), { force: true });
rmSync(path.join(distDir, "auth/style.css"), { force: true });
rmSync(path.join(distDir, "import/style.css"), { force: true });

// 2b. Pack Canvas server entry (node) into dist/canvas/.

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

// Each optional library has a universal entry and a separate Node-only entry.
for (const [directory, shared, server] of [
  ["dist/import", importSharedEntries, importServerEntries],
  ["dist/currency", currencySharedEntries, currencyServerEntries],
] as const) {
  for (const [entries, platform, externals] of [
    [shared, "neutral", []],
    [server, "node", nodeExternals],
  ] as const) {
    runChecked("bunx", [
      "vp",
      "pack",
      ...entries,
      "--format",
      "esm",
      "--platform",
      platform,
      "--no-fixed-extension",
      "--no-dts",
      "--no-clean",
      "--out-dir",
      directory,
      "--no-config",
      "--no-fail-on-warn",
      ...externals.flatMap((ext) => ["--deps.never-bundle", ext]),
    ]);
  }
}

// 3. Emit and bundle declaration files.
// Include bundled workspace source directories directly as program roots so
// tsgo/tsc never races with node_modules/@autograph/* symlinks and skips
// emitting sibling .d.ts files (a deterministic failure under --singleThreaded
// and intermittent flake under parallel CI runs).
const tmpDtsDir = mkdtempSync(path.join(pkgRoot, ".dts-tmp-"));
try {
  const emitTsconfigPath = path.join(tmpDtsDir, "tsconfig.emit.json");
  writeFileSync(
    emitTsconfigPath,
    JSON.stringify({
      extends: path.join(pkgRoot, "tsconfig.json"),
      compilerOptions: {
        noEmit: false,
        declaration: true,
        emitDeclarationOnly: true,
        outDir: tmpDtsDir,
        rootDir: repoRoot,
        incremental: false,
      },
      include: [
        path.join(pkgRoot, "src/**/*.ts"),
        path.join(pkgRoot, "src/**/*.tsx"),
        path.join(repoRoot, "packages/auth/**/*.ts"),
        path.join(repoRoot, "packages/auth/**/*.tsx"),
        path.join(repoRoot, "packages/canvas/**/*.ts"),
        path.join(repoRoot, "packages/canvas/**/*.tsx"),
        path.join(repoRoot, "packages/canvas-host/**/*.ts"),
        path.join(repoRoot, "packages/canvas-host/**/*.tsx"),
        path.join(repoRoot, "packages/contracts/**/*.ts"),
        path.join(repoRoot, "packages/currency-rates/**/*.ts"),
        path.join(repoRoot, "packages/design-systems/core/**/*.ts"),
        path.join(repoRoot, "packages/design-systems/core/**/*.tsx"),
        path.join(repoRoot, "packages/engines/**/*.ts"),
        path.join(repoRoot, "packages/generated-app-runtime/**/*.ts"),
        path.join(repoRoot, "packages/kernel-client/**/*.ts"),
        path.join(repoRoot, "packages/modules/**/*.ts"),
        path.join(repoRoot, "packages/modules/**/*.tsx"),
        path.join(repoRoot, "packages/work-session-tools/**/*.ts"),
      ],
      exclude: [
        path.join(repoRoot, "**/node_modules/**"),
        path.join(repoRoot, "**/dist/**"),
        path.join(repoRoot, "packages/**/__tests__/**"),
        path.join(repoRoot, "packages/**/*.test.ts"),
        path.join(repoRoot, "packages/**/*.test.tsx"),
        path.join(repoRoot, "packages/**/*.stories.ts"),
        path.join(repoRoot, "packages/**/*.stories.tsx"),
        path.join(repoRoot, "packages/canvas-host/mcp-app/**"),
        path.join(repoRoot, "packages/canvas-host/vite.config.ts"),
        path.join(repoRoot, "packages/canvas/vite.config.ts"),
        path.join(repoRoot, "packages/auth/vite.config.ts"),
        path.join(repoRoot, "packages/modules/*/vite.config.ts"),
        path.join(repoRoot, "packages/modules/*/test-setup.ts"),
      ],
    }),
    "utf8",
  );
  runChecked("bunx", ["tsc", "-p", emitTsconfigPath, "--noCheck", "--singleThreaded"]);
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
  packDts(authUiEntries, "dist/auth", "neutral", canvasClientExternals);
  packDts(uiEntries, "dist/ui", "neutral", uiExternals);
  packDts(canvasClientEntries, "dist/canvas", "neutral", canvasClientExternals);
  packDts(canvasServerEntries, "dist/canvas", "node", nodeExternals);
  packDts(currencySharedEntries, "dist/currency", "neutral", []);
  packDts(currencyServerEntries, "dist/currency", "node", nodeExternals);
  packDts(importSharedEntries, "dist/import", "neutral", []);
  packDts(importUiEntries, "dist/import", "neutral", canvasClientExternals);
  packDts(importServerEntries, "dist/import", "node", nodeExternals);
} finally {
  rmSync(tmpDtsDir, { recursive: true, force: true });
}

// 4. Enforce commercial enterprise isolation and declared runtime dependencies across dist/ui and dist/canvas.
const pkgJson = JSON.parse(readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as {
  name?: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};
const allowedPackages = new Set([
  ...(pkgJson.name ? [pkgJson.name] : []),
  ...Object.keys(pkgJson.dependencies ?? {}),
  ...Object.keys(pkgJson.peerDependencies ?? {}),
]);
const barePackageName = (specifier: string): string =>
  specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : (specifier.split("/")[0] ?? specifier);

function assertNoEnterpriseLeak(entryFile: string): void {
  const visited = new Set<string>();
  const queue = [path.resolve(entryFile)];
  const importPattern =
    /(?:^|\n)\s*(?:import|export)\b[^\n;]*?\bfrom\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/gu;
  while (queue.length > 0) {
    const current = queue.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const source = readFileSync(current, "utf8");
    if (source.includes("ag-grid-enterprise") || source.includes("ag-charts-enterprise")) {
      throw new Error(
        `Build invariant violated: ${path.relative(pkgRoot, current)} reachable from ${path.relative(pkgRoot, entryFile)} must not reference commercial enterprise code.`,
      );
    }
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (!specifier || specifier.startsWith("node:")) continue;
      if (specifier.startsWith(".")) {
        const target = path.resolve(path.dirname(current), specifier);
        if (
          target.endsWith(".js") &&
          readdirSync(path.dirname(target)).includes(path.basename(target))
        ) {
          queue.push(target);
        }
      } else if (!allowedPackages.has(barePackageName(specifier))) {
        throw new Error(
          `Build invariant violated: ${path.relative(pkgRoot, current)} imports undeclared runtime dependency "${specifier}".`,
        );
      }
    }
  }
}
function walkDtsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkDtsFiles(fullPath));
    else if (entry.name.endsWith(".d.ts")) out.push(fullPath);
  }
  return out;
}

assertNoEnterpriseLeak(path.join(distDir, "ui/index.js"));
assertNoEnterpriseLeak(path.join(distDir, "ui/documents.js"));
assertNoEnterpriseLeak(path.join(distDir, "ui/grid-basic.js"));
assertNoEnterpriseLeak(path.join(distDir, "auth/ui.js"));
assertNoEnterpriseLeak(path.join(distDir, "currency/index.js"));
assertNoEnterpriseLeak(path.join(distDir, "currency/server.js"));
assertNoEnterpriseLeak(path.join(distDir, "import/index.js"));
assertNoEnterpriseLeak(path.join(distDir, "import/ui.js"));
assertNoEnterpriseLeak(path.join(distDir, "import/server.js"));
for (const file of readdirSync(path.join(distDir, "canvas"))) {
  const fullPath = path.join(distDir, "canvas", file);
  if (file.endsWith(".js") && file !== "charts-advanced.js") {
    assertNoEnterpriseLeak(fullPath);
  }
}
for (const dtsPath of walkDtsFiles(distDir)) {
  const dts = readFileSync(dtsPath, "utf8");
  const leak =
    /(?:from\s+|import\s*\(\s*)["'](@\/|@autograph\/|@contracts|@modules\/|@engines\/|@kernel-client)[^"']*["']/u.exec(
      dts,
    );
  if (leak) {
    throw new Error(
      `Build invariant violated: ${path.relative(pkgRoot, dtsPath)} leaks private workspace declaration import "${leak[0]}".`,
    );
  }
}

// Ensure dist/cli.js never eagerly imports optional peer better-auth (or @better-auth/*) so minimal installs can run --help / compile / migrate.
const cliJs = readFileSync(path.join(distDir, "cli.js"), "utf8");
if (/(?:from\s+|import\s*\(\s*|import\s+)["']@?better-auth/u.test(cliJs)) {
  throw new Error(
    "Build invariant violated: dist/cli.js must not eagerly import optional peer better-auth.",
  );
}

// 5. Ensure "use client" directive on client entrypoints.
for (const relPath of [
  "client.js",
  "auth/client.js",
  "auth/ui.js",
  "ui/index.js",
  "ui/documents.js",
  "ui/grid-advanced-client.js",
  "canvas/index.js",
  "canvas/client.js",
  "import/ui.js",
]) {
  const fullPath = path.join(distDir, relPath);
  const content = readFileSync(fullPath, "utf8");
  if (!content.startsWith('"use client"') && !content.startsWith("'use client'")) {
    writeFileSync(fullPath, `"use client";\n${content}`, "utf8");
  }
}

// 6. Compile standalone layered dist/ui/styles.css + opt-in dist/ui/base.css via Tailwind CSS v4
// so Tailwind v4 consumers can override theme/utilities cleanly and non-Tailwind consumers can opt
// into Preflight via arrusted/ui/base.css.
const themeCssRaw = readFileSync(
  path.join(repoRoot, "packages/design-systems/core/tokens/theme.css"),
  "utf8",
);
const themeCssBody = themeCssRaw
  .replace(/^@import\s+["']tailwindcss["'];\s*/u, "")
  .replace(/^@theme\s*\{/gmu, "@theme static {");

const authCssRaw = readFileSync(path.join(repoRoot, "packages/auth/styles.css"), "utf8");
const authCssBody = authCssRaw
  .replace(/^@import\s+["'][^"']+["'];\s*/gmu, "")
  .replace(/^@source\s+["'][^"']+["'];\s*/gmu, "");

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

const tailwindSourceCss = [
  "@layer theme, base, components, utilities;",
  '@import "tailwindcss/theme.css" layer(theme);',
  '@import "tailwindcss/utilities.css" layer(utilities);',
  '@source "../*.js";',
  '@source "./**/*.js";',
  '@source "../canvas/**/*.js";',
  '@source "../auth/**/*.js";',
  '@source "../import/**/*.js";',
  authCssBody.trim(),
  themeCssBody.trim(),
  ...gridCssFiles.map((css) => css.trim()),
  ...orgChartCssFiles.map((css) => css.trim()),
  "",
].join("\n\n");

const stylesOutPath = path.join(distDir, "ui/styles.css");
const compiledStyles = await postcss([tailwindcss({ base: distDir })]).process(tailwindSourceCss, {
  from: stylesOutPath,
  to: stylesOutPath,
});
if (/^\s*@(?:theme|source)\b/mu.test(compiledStyles.css)) {
  throw new Error(
    "Build invariant violated: dist/ui/styles.css must be precompiled standalone CSS without raw @theme or @source directives.",
  );
}
writeFileSync(stylesOutPath, compiledStyles.css, "utf8");

const baseSourceCss = readFileSync(path.join(pkgRoot, "src/ui/base.css"), "utf8");
const baseOutPath = path.join(distDir, "ui/base.css");
const compiledBase = await postcss([tailwindcss({ base: distDir })]).process(baseSourceCss, {
  from: baseOutPath,
  to: baseOutPath,
});
if (/^\s*@(?:theme|source)\b/mu.test(compiledBase.css)) {
  throw new Error(
    "Build invariant violated: dist/ui/base.css must be precompiled standalone CSS without raw @theme or @source directives.",
  );
}
writeFileSync(baseOutPath, compiledBase.css, "utf8");

// Copy opt-in theme presets into dist/ui/themes/.
const themesOutDir = path.join(distDir, "ui/themes");
mkdirSync(themesOutDir, { recursive: true });
cpSync(
  path.join(repoRoot, "packages/design-systems/core/tokens/presets/instrument.css"),
  path.join(themesOutDir, "instrument.css"),
);
