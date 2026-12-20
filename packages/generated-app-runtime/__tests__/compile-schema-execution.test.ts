import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import { compileSchema } from "../compile-schema";
import { resolveCompilerExecutable } from "../compiler-executable";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const appManifest = path.join(repoRoot, "packages/schema-compiler/cue/app-manifest.cue");
const companyExample = path.join(repoRoot, "docs/examples/schema-compiler/company.cue");

test.each([undefined, "fixture-v1"])(
  "compileSchema evaluates CUE once with schemaVersion %s",
  (schemaVersion) => {
    const directory = mkdtempSync(path.join(tmpdir(), "compile-schema-execution-"));
    try {
      const cueBinary = path.join(directory, "cue");
      const schemaPath = path.join(directory, "app.cue");
      const exportsLog = path.join(directory, "exports.log");
      const compilerBinary = resolveCompilerExecutable(repoRoot, process.env);
      writeFileSync(
        cueBinary,
        '#!/bin/sh\nprintf "%s\\n" "$1" >> "${0%/*}/exports.log"\nPATH=${PATH#*:} exec cue "$@"\n',
        { mode: 0o755 },
      );
      writeFileSync(
        schemaPath,
        `${readFileSync(companyExample, "utf8")}
manifest: authorization: {
  roles: [{id: "reviewer"}]
  grants: [{
    role: "reviewer"
    model: "company"
    operations: ["read"]
    read_fields: ["$id", "name"]
    record: {kind: "all"}
  }]
}
`,
      );

      const release = compileSchema({
        schemaPath,
        outDir: path.join(directory, "release"),
        cueBinary,
        compilerBinary,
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
      expect(artifact.extras.seed_change_sets).toHaveLength(1);
      expect(artifact.extras.authorization_policy.grants).toHaveLength(1);
      const compilerArtifact = JSON.parse(
        execFileSync(
          compilerBinary,
          ["--app-artifact", "--schema-version", release.version, appManifest, schemaPath],
          { encoding: "utf8" },
        ),
      );
      expect(artifact).toEqual(compilerArtifact);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("compileSchema reports the authored CUE path for an invalid expression", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "compile-schema-expression-"));
  try {
    const schemaPath = path.join(directory, "app.cue");
    const example = readFileSync(companyExample, "utf8");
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
