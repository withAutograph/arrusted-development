import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, relative, resolve } from "node:path";

/**
 * SHA-256 hashes of lowercased confidential consumer/partner identifiers that
 * must never appear in this public OSS repository. Stored hashed so private
 * names are never committed in plaintext.
 */
const DEFAULT_BLOCKED_TERM_HASHES = new Set<string>([
  "921a95e8b614f668981d9eee4d24a3ffdb6821162246bb8036f73f4fd7d20564",
  "a0e05b9a323a5ddfa5730b0d793393c4409c1796dd288964ce9330e0de258acc",
]);

const BINARY_EXTENSIONS = new Set([
  ".avif",
  ".bmp",
  ".eot",
  ".gif",
  ".gz",
  ".ico",
  ".jpeg",
  ".jpg",
  ".mp3",
  ".mp4",
  ".otf",
  ".pdf",
  ".png",
  ".tar",
  ".tgz",
  ".ttf",
  ".wasm",
  ".webm",
  ".webp",
  ".woff",
  ".woff2",
  ".zip",
]);

const hashToken = (token: string): string =>
  createHash("sha256").update(token.toLowerCase()).digest("hex");

/** Extract word and camelCase sub-tokens from a line or path. */
export const extractCandidateTokens = (input: string): string[] => {
  const tokens = new Set<string>();
  const rawWords = input.match(/[A-Za-z0-9]+/g);
  if (!rawWords) return [];
  for (const word of rawWords) {
    const lower = word.toLowerCase();
    if (lower.length >= 4) tokens.add(lower);
    const camelParts = word.match(/[A-Z]?[a-z]+|[A-Z]+(?=[A-Z][a-z]|\d|$)|\d+/g);
    if (camelParts && camelParts.length > 1) {
      for (const part of camelParts) {
        const partLower = part.toLowerCase();
        if (partLower.length >= 4) tokens.add(partLower);
      }
      for (let i = 0; i < camelParts.length - 1; i++) {
        const pair = `${camelParts[i]}${camelParts[i + 1]}`.toLowerCase();
        if (pair.length >= 4) tokens.add(pair);
      }
    }
  }
  return [...tokens];
};

export const loadLocalBlockedTerms = (
  env: NodeJS.ProcessEnv = process.env,
): string[] => {
  const path =
    env.ARRUSTED_BLOCKED_TERMS_FILE ??
    join(homedir(), ".config", "arrusted", "blocked-terms.txt");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
};

export type ConfidentialTermOptions = {
  blockedHashes?: ReadonlySet<string>;
  localBlockedTerms?: readonly string[];
};

const findMatchInLine = (
  line: string,
  blockedHashes: ReadonlySet<string>,
  localBlockedTerms: readonly string[],
): boolean => {
  if (localBlockedTerms.length > 0) {
    const lower = line.toLowerCase();
    for (const term of localBlockedTerms) {
      if (lower.includes(term)) return true;
    }
  }
  if (blockedHashes.size > 0) {
    for (const token of extractCandidateTokens(line)) {
      if (blockedHashes.has(hashToken(token))) return true;
    }
  }
  return false;
};

export const checkConfidentialTermsInFiles = (
  rootDir: string,
  filePaths: readonly string[],
  options: ConfidentialTermOptions = {},
): string[] => {
  const blockedHashes = options.blockedHashes ?? DEFAULT_BLOCKED_TERM_HASHES;
  const localBlockedTerms = options.localBlockedTerms ?? loadLocalBlockedTerms();
  const violations: string[] = [];

  for (const rawPath of filePaths) {
    const fullPath = resolve(rootDir, rawPath);
    if (!existsSync(fullPath)) continue;
    const stats = statSync(fullPath);
    if (!stats.isFile()) continue;

    const relPath = relative(rootDir, fullPath).replaceAll("\\", "/");
    if (findMatchInLine(relPath, blockedHashes, localBlockedTerms)) {
      violations.push(`${relPath}: pathname contains a blocked confidential term`);
    }

    if (BINARY_EXTENSIONS.has(extname(fullPath).toLowerCase())) continue;
    const buffer = readFileSync(fullPath);
    if (buffer.includes(0)) continue;

    const lines = buffer.toString("utf8").split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      if (findMatchInLine(lines[index]!, blockedHashes, localBlockedTerms)) {
        violations.push(
          `${relPath}:${index + 1}: contains a blocked confidential consumer/partner term`,
        );
      }
    }
  }

  return violations;
};

const listTrackedFiles = (rootDir: string): string[] => {
  const output = execFileSync("git", ["ls-files", "-z"], {
    cwd: rootDir,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  return output.split("\0").filter((entry) => entry.length > 0);
};

if (import.meta.main) {
  const rootDir = process.cwd();
  const args = process.argv.slice(2).filter((arg) => arg.length > 0);
  const files = args.length > 0 ? args : listTrackedFiles(rootDir);
  const violations = checkConfidentialTermsInFiles(rootDir, files);
  if (violations.length > 0) {
    console.error(violations.join("\n"));
    process.exit(1);
  }
}
