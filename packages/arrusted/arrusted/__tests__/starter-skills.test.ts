import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vite-plus/test";

import { createApp } from "../src/create";

const assets = path.resolve(import.meta.dirname, "../assets");

test("generates a fresh app with self-contained skills and the retry example", () => {
  const root = mkdtempSync(path.join(tmpdir(), "arrusted-skills-"));
  try {
    const directory = path.join(root, "example");
    createApp({
      directory,
      name: "Example",
      brief: "Track orders",
      agent: "codex",
      git: false,
      deploy: false,
    });
    const skills = path.join(directory, ".agents/skills");
    expect(existsSync(path.join(skills, "design-app/SKILL.md"))).toBe(true);
    expect(existsSync(path.join(skills, "storybook-visual-qa"))).toBe(false);
    if (existsSync(path.resolve(import.meta.dirname, "../dist/ui/index.js"))) {
      expect(existsSync(path.join(assets, "app-manifest.cue"))).toBe(true);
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
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
