import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";

import { checkConfidentialTermsInFiles } from "./check-confidential-terms";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

const sha256 = (value: string): string =>
  createHash("sha256").update(value.toLowerCase()).digest("hex");

const runCheck = (
  files: Record<string, string>,
  blockedWords: string[] = [],
  localBlockedTerms: string[] = [],
): string[] => {
  const root = mkdtempSync(join(tmpdir(), "confidential-terms-"));
  roots.push(root);
  const names: string[] = [];
  for (const [relativePath, content] of Object.entries(files)) {
    const target = join(root, relativePath);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
    names.push(relativePath);
  }
  return checkConfidentialTermsInFiles(root, names, {
    blockedHashes: new Set(blockedWords.map(sha256)),
    localBlockedTerms,
  });
};

test("accepts clean public OSS files", () => {
  expect(
    runCheck({ "docs/roadmap.md": "Acme CRM multi-app workspace\n" }, ["secretcorp"]),
  ).toEqual([]);
});

test("rejects hashed confidential terms in content, camelCase, and file paths", () => {
  const violations = runCheck(
    {
      "docs/secretcorp-notes.md": "ok\nconst secretCorpClient = true;\n",
    },
    ["secretcorp"],
  );
  expect(violations).toEqual([
    "docs/secretcorp-notes.md: pathname contains a blocked confidential term",
    "docs/secretcorp-notes.md:2: contains a blocked confidential consumer/partner term",
  ]);
});

test("rejects local blocked terms case-insensitively", () => {
  const violations = runCheck(
    { "README.md": "Partner: PrivateClientCo\n" },
    [],
    ["privateclientco"],
  );
  expect(violations).toEqual([
    "README.md:1: contains a blocked confidential consumer/partner term",
  ]);
});
