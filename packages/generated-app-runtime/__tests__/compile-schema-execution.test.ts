import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vite-plus/test";
import { compileSchema } from "../compile-schema";

test.each([undefined, "fixture-v1"])(
  "compileSchema evaluates CUE once with schemaVersion %s",
  (schemaVersion) => {
    const directory = mkdtempSync(path.join(tmpdir(), "compile-schema-execution-"));
    try {
      const cueBinary = path.join(directory, "cue");
      const schemaPath = path.join(directory, "app.cue");
      const exportsLog = path.join(directory, "exports.log");
      writeFileSync(
        cueBinary,
        '#!/bin/sh\nprintf "%s\\n" "$1" >> "${0%/*}/exports.log"\nPATH=${PATH#*:} exec cue "$@"\n',
        { mode: 0o755 },
      );
      writeFileSync(
        schemaPath,
        `package schema
manifest: #AppManifest & {
  app_id: "schema_execution_fixture"
  customer_id: "base"
  version: "v1"
  models: [{id: "note", kind: "entity", label: "Note", fields: [{id: "title", label: "Title", type: "text"}]}]
}
`,
      );

      const release = compileSchema({
        schemaPath,
        outDir: path.join(directory, "release"),
        cueBinary,
        ...(schemaVersion ? { schemaVersion } : {}),
      });

      expect(readFileSync(exportsLog, "utf8").trimEnd().split("\n")).toEqual(["export"]);
      expect(release.version).toBe(schemaVersion ?? `build-${release.buildHash}`);
      const artifact = JSON.parse(
        readFileSync(path.join(release.directory, "app-artifact.json"), "utf8"),
      );
      const operations = JSON.parse(
        readFileSync(path.join(release.directory, "operation-manifest.json"), "utf8"),
      );
      expect(artifact.schema.version).toBe(release.version);
      expect(operations.schemaVersion).toBe(release.version);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("compileSchema reports the authored CUE path for an invalid expression", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "compile-schema-expression-"));
  try {
    const schemaPath = path.join(directory, "app.cue");
    const example = readFileSync(
      new URL("../../../docs/examples/schema-compiler/company.cue", import.meta.url),
      "utf8",
    );
    writeFileSync(schemaPath, example.replace('type: "divide"', 'type: "invalid"'));

    expect(() =>
      compileSchema({ schemaPath, outDir: path.join(directory, "release") }),
    ).toThrowError(
      expect.objectContaining({
        message: expect.stringContaining(`${schemaPath}:`),
      }),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
