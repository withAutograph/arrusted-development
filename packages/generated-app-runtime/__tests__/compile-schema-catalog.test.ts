import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveCatalogPath } from "../compile-schema";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createTempSchemaDir(withCatalog: boolean): {
  dir: string;
  appCue: string;
  catalog: string;
} {
  const dir = mkdtempSync(path.join(tmpdir(), "compile-schema-catalog-"));
  tempDirs.push(dir);
  const schemaDir = path.join(dir, "schema");
  mkdirSync(schemaDir, { recursive: true });
  const appCue = path.join(schemaDir, "app.cue");
  writeFileSync(appCue, "manifest: {}\n");
  const catalog = path.join(schemaDir, "catalog.json");
  if (withCatalog) writeFileSync(catalog, "{}\n");
  return { dir: schemaDir, appCue, catalog };
}

describe("resolveCatalogPath", () => {
  it("prefers explicit catalogPath over env and local catalog.json", () => {
    const { dir, catalog } = createTempSchemaDir(true);
    const explicit = path.join(dir, "explicit.json");
    expect(
      resolveCatalogPath(dir, explicit, { ARRUSTED_CATALOG_PATH: "/tmp/env-catalog.json" }),
    ).toBe(path.resolve(explicit));
    expect(catalog).toBeTruthy();
  });

  it("falls back to ARRUSTED_CATALOG_PATH when explicit catalogPath is omitted", () => {
    const { dir } = createTempSchemaDir(true);
    expect(
      resolveCatalogPath(dir, undefined, { ARRUSTED_CATALOG_PATH: "  /tmp/env-catalog.json  " }),
    ).toBe(path.resolve("/tmp/env-catalog.json"));
  });

  it("auto-detects local catalog.json next to a schema directory or single .cue file", () => {
    const { dir, appCue, catalog } = createTempSchemaDir(true);
    expect(resolveCatalogPath(dir, undefined, {})).toBe(path.resolve(catalog));
    expect(resolveCatalogPath(appCue, undefined, {})).toBe(path.resolve(catalog));
  });

  it("returns undefined when no explicit, env, or local catalog.json exists", () => {
    const { dir, appCue } = createTempSchemaDir(false);
    expect(resolveCatalogPath(dir, undefined, {})).toBeUndefined();
    expect(resolveCatalogPath(appCue, undefined, {})).toBeUndefined();
  });
});
