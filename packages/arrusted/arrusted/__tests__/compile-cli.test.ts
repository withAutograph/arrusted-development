import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { compileSchema } from "../../../generated-app-runtime/compile-schema";
import { runCoreCli } from "../src/cli";

vi.mock("../../../generated-app-runtime/compile-schema", () => ({ compileSchema: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
});

test.each([false, true])(
  "compile reports missing policy only (policy enabled: %s)",
  async (enabled) => {
    const directory = mkdtempSync(path.join(tmpdir(), "arrusted-compile-cli-"));
    const app = "cli-test";
    const version = "build-test";
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      writeFileSync(
        path.join(directory, "operation-manifest.json"),
        JSON.stringify({
          schemaVersion: version,
          capabilities: { versionPreconditions: true, ...(enabled ? { authorization: true } : {}) },
        }),
      );
      vi.mocked(compileSchema).mockReturnValueOnce({
        app,
        customerId: "public-test",
        version,
        buildHash: "test-build",
        releaseHash: "test-release",
        directory,
      });

      await runCoreCli(["compile", "--out", directory]);

      expect(info).toHaveBeenCalledExactlyOnceWith(`Compiled ${app} ${version} into ${directory}`);
      if (enabled) {
        expect(warning).not.toHaveBeenCalled();
      } else {
        expect(warning).toHaveBeenCalledExactlyOnceWith(
          expect.stringMatching(
            /no authorization policy.*Tenant isolation still applies.*Add an authorization block/u,
          ),
        );
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("a failed compile retains its error without a policy warning", async () => {
  const error = new Error("invalid manifest");
  const info = vi.spyOn(console, "log").mockImplementation(() => {});
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(compileSchema).mockImplementationOnce(() => {
    throw error;
  });

  await expect(runCoreCli(["compile"])).rejects.toBe(error);
  expect(info).not.toHaveBeenCalled();
  expect(warning).not.toHaveBeenCalled();
});
