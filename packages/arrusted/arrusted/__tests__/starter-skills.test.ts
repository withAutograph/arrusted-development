import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vite-plus/test";

const assets = path.resolve(import.meta.dirname, "../assets");
const skills = path.join(assets, "starter/.agents/skills");

test.runIf(existsSync(path.resolve(import.meta.dirname, "../dist/ui/index.js")))(
  "ships self-contained starter skills and the retry example",
  () => {
    expect(existsSync(path.join(skills, "design-app/SKILL.md"))).toBe(true);
    expect(existsSync(path.join(skills, "storybook-visual-qa"))).toBe(false);
    expect(existsSync(path.join(assets, "app-manifest.cue"))).toBe(true);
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
  },
);
