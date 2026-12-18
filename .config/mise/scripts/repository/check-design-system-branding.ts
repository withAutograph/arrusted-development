import { existsSync } from "node:fs";
import { extname, join } from "node:path";

import {
  type BoundaryContext,
  createContext,
  filesUnder,
  readText,
  rel,
  sourceFiles,
} from "./source-analysis";

const PRODUCT_IDENTITY = /arrusted|autograph/i;
const RASTER_ASSETS = new Set([".gif", ".ico", ".jpeg", ".jpg", ".png", ".webp"]);
const PACKAGE_SPECIFIER = /@(?:arrusted|autograph)\/[a-z0-9._/-]+/gi;
const CSS_VARIABLE_REFERENCE = /var\(\s*(--[a-z0-9-]+)(?=\s*[,)]|$)/g;
const CSS_VARIABLE_DECLARATION = /(--[a-z0-9-]+)\s*:/g;
const RAW_COLOR_LITERAL =
  /(?<![&\w])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\b(?:rgba?|hsla?|oklch)\s*\(/;
const TOKEN_GUARD_IGNORE = /token-guard-ignore/;
const RAW_COLOR_SKIP_PATH =
  /(?:^|\/)(?:tokens|stories|__tests__)\/|\.(?:test|spec|stories)\.[a-z]+$/i;
const RAW_COLOR_EXTENSIONS = new Set([".ts", ".tsx", ".css"]);

const cssVariables = (source: string, pattern: RegExp): Set<string> =>
  new Set([...source.matchAll(pattern)].map((match) => match[1]!));

export const checkDesignSystemBranding = (context: BoundaryContext): void => {
  const core = `${context.packages}/design-systems/core`;
  for (const path of filesUnder(core)) {
    const relativePath = rel(context, path);
    const extension = extname(path).toLowerCase();

    if (PRODUCT_IDENTITY.test(relativePath)) {
      context.violations.push(
        `${relativePath}: core design-system pathnames must use generic purpose-based names`,
      );
    }
    if (RASTER_ASSETS.has(extension)) {
      context.violations.push(
        `${relativePath}: raster product assets belong in consuming app brand layers`,
      );
      continue;
    }
    const content = readText(path);
    if (PRODUCT_IDENTITY.test(content.replace(PACKAGE_SPECIFIER, ""))) {
      context.violations.push(
        `${relativePath}: core design-system content must not contain product identity`,
      );
    }

    // Raw color guard: components and compositions must consume theme tokens
    // rather than hardcoding hex/rgb/hsl/oklch literals outside tokens/.
    if (!RAW_COLOR_EXTENSIONS.has(extension)) continue;
    const withinCore = relativePath.replace(/^packages\/design-systems\/core\//, "");
    if (RAW_COLOR_SKIP_PATH.test(withinCore)) continue;
    const lines = content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx]!;
      if (TOKEN_GUARD_IGNORE.test(line)) continue;
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
      const codeOnly = line.replace(/(?:^|\s)\/\/.*$/, "");
      if (RAW_COLOR_LITERAL.test(codeOnly)) {
        context.violations.push(
          `${relativePath}:${idx + 1}: raw color literal outside token layer (use a --color-* token)`,
        );
      }
    }
  }

  const coreTheme = join(core, "tokens", "theme.css");
  const referencedTokens = new Set<string>();
  for (const path of sourceFiles(core)) {
    if (path === coreTheme) continue;
    for (const token of cssVariables(readText(path), CSS_VARIABLE_REFERENCE)) {
      referencedTokens.add(token);
    }
  }
  if (referencedTokens.size === 0) return;
  // Small boundary fixtures that exercise unrelated syntax do not model a
  // complete design-system package. Once the canonical theme exists, however,
  // every referenced semantic token must be implemented by the core theme.
  if (!existsSync(coreTheme)) return;

  const coreTokens = cssVariables(readText(coreTheme), CSS_VARIABLE_DECLARATION);
  for (const token of [...referencedTokens].sort()) {
    if (!coreTokens.has(token)) {
      context.violations.push(
        `packages/design-systems/core: runtime semantic token ${token} is missing from the core theme`,
      );
    }
  }
};

if (import.meta.main) {
  const context = createContext(process.argv[2] ?? process.cwd());
  checkDesignSystemBranding(context);
  const runtimeFailures = context.violations.filter(
    (violation) =>
      violation.includes("runtime semantic token") ||
      violation.includes("raw color literal outside token layer"),
  );
  const advisory = context.violations.filter((violation) => !runtimeFailures.includes(violation));
  if (advisory.length > 0) console.warn(advisory.join("\n"));
  if (runtimeFailures.length > 0) {
    console.error(runtimeFailures.join("\n"));
    process.exit(1);
  }
}
