import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { compileSchema } from "../compile-schema";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("compileSchema policy warning", () => {
  it("warns when a schema declares authorization and stays silent otherwise", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const plainDir = makeTempDir("compile-warn-plain-");
    const plainCue = path.join(plainDir, "app.cue");
    writeFileSync(
      plainCue,
      `package schema

manifest: #AppManifest & {
  app_id: "plain_app"
  customer_id: "plain"
  version: "v1"
  label: "Plain"
  models: [
    {
      id: "item"
      kind: "entity"
      label: "Item"
      fields: [{id: "name", label: "Name", type: "text", required: true}]
    }
  ]
}
`,
    );
    compileSchema({
      schemaPath: plainCue,
      outDir: path.join(plainDir, "out"),
    });
    expect(warn).not.toHaveBeenCalled();

    const policyDir = makeTempDir("compile-warn-policy-");
    const policyCue = path.join(policyDir, "app.cue");
    writeFileSync(
      policyCue,
      `package schema

manifest: #AppManifest & {
  app_id: "policy_app"
  customer_id: "policy"
  version: "v1"
  label: "Policy"
  models: [
    {
      id: "item"
      kind: "entity"
      label: "Item"
      fields: [{id: "name", label: "Name", type: "text", required: true}]
    }
  ]
  authorization: {
    roles: [{id: "member", label: "Member"}]
    grants: [
      {
        role: "member"
        model: "item"
        operations: ["read", "create", "update"]
        read_fields: ["$id", "$version", "name"]
        write_fields: ["name"]
        record: {kind: "all"}
      }
    ]
  }
}
`,
    );
    compileSchema({
      schemaPath: policyCue,
      outDir: path.join(policyDir, "out"),
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain(
      'schema "policy_app" declares an authorization policy',
    );
  });
});
