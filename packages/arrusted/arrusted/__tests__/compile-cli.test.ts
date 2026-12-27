import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { compileSchema } from "../../../generated-app-runtime/compile-schema";
import { runCoreCli } from "../src/cli";
import { normalizeKernelRole } from "../src/migrate";

vi.mock("../../../generated-app-runtime/compile-schema", () => ({ compileSchema: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
});

const identity = { app_id: "cli-test", customer_id: "fixture-tenant", version: "build-test" };
const grant = (
  model: string,
  operations: string[],
  fields: string[],
  role = "writer",
  record: { kind: "all" } | { kind: "actor_equals_field"; field: string } = { kind: "all" },
) => ({
  model,
  operations,
  role,
  record,
  read_fields: operations.some((op) => op === "read" || op === "history") ? fields : [],
  write_fields: operations.some((op) => op === "create" || op === "update") ? fields : [],
});

async function successfulCompile(
  artifact: string | undefined,
  expectedWarning?: string | RegExp,
  acknowledgedNoAuthorization?: true,
) {
  const directory = mkdtempSync(path.join(tmpdir(), "arrusted-compile-cli-"));
  const info = vi.spyOn(console, "log").mockImplementation(() => {});
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    if (artifact !== undefined) {
      writeFileSync(path.join(directory, "app-artifact.json"), artifact);
    }
    vi.mocked(compileSchema).mockReturnValueOnce({
      app: identity.app_id,
      customerId: identity.customer_id,
      version: identity.version,
      buildHash: "test-build",
      releaseHash: "test-release",
      directory,
      ...(acknowledgedNoAuthorization ? { acknowledgedNoAuthorization } : {}),
    });

    await runCoreCli(["compile", "--out", directory]);

    expect(info).toHaveBeenCalledExactlyOnceWith(
      `Compiled ${identity.app_id} ${identity.version} into ${directory}`,
    );
    if (expectedWarning === undefined) {
      expect(warning).not.toHaveBeenCalled();
    } else {
      expect(warning).toHaveBeenCalledExactlyOnceWith(
        typeof expectedWarning === "string"
          ? expectedWarning
          : expect.stringMatching(expectedWarning),
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const declaredPolicy = (grants: Array<ReturnType<typeof grant>>) =>
  JSON.stringify({ schema: identity, extras: { authorization_policy: { grants } } });

test("preserves the existing diagnostic when no policy is declared", async () => {
  await successfulCompile(
    JSON.stringify({ schema: identity, extras: {} }),
    /no authorization policy.*Tenant isolation still applies.*Add an authorization block/u,
  );
});

test("silences the missing-policy warning when explicitly acknowledged", async () => {
  await successfulCompile(JSON.stringify({ schema: identity, extras: {} }), undefined, true);
});

test("the acknowledgement never suppresses declared policy diagnostics", async () => {
  await successfulCompile(
    declaredPolicy([grant("item", ["create"], ["name"])]),
    /No declared read grant covers item/u,
    true,
  );
});

test("reports only fields with no ordinary read coverage and models without record ID coverage", async () => {
  await successfulCompile(
    declaredPolicy([
      grant("item", ["create", "update"], ["title", "audit_note", "memo"]),
      grant("item", ["history"], ["audit_note", "memo"]),
      grant("item", ["read"], ["$id", "title"]),
      grant("blocked_item", ["create"], ["title"]),
      grant("blocked_item", ["read"], ["title"]),
      grant("delete_only", ["delete"], []),
      grant("delete_only", ["history"], ["$id"]),
      grant("read_only", ["read"], ["audit_note", "memo"]),
    ]),
    "Warning: No declared read grant covers blocked_item ($id), delete_only ($id), item (audit_note, memo). Ordinary writes that require those fields cannot succeed under this policy.",
  );
});

test("treats all same-model read grants as possible coverage", async () => {
  await successfulCompile(
    declaredPolicy([
      grant("item", ["create", "update"], ["title", "owner"]),
      grant("item", ["read"], ["$id"]),
      grant("item", ["read"], ["title"]),
      grant("item", ["read"], ["owner"], "owner_reader", {
        kind: "actor_equals_field",
        field: "owner",
      }),
      grant("lookup", ["read"], ["title"]),
    ]),
  );
});

test("does not infer ordinary writes from a seed-only model", async () => {
  await successfulCompile(
    JSON.stringify({
      schema: identity,
      extras: {
        authorization_policy: { grants: [] },
        seed_change_sets: [{ writes: [{ model_id: "seeded_lookup" }] }],
      },
    }),
  );
});

test.each([
  { kind: "missing", artifact: undefined },
  { kind: "unreadable", artifact: "{" },
  {
    kind: "from another release",
    artifact: JSON.stringify({ schema: { ...identity, version: "old" }, extras: {} }),
  },
])("keeps a successful compile when the diagnostic artifact is $kind", async ({ artifact }) => {
  await successfulCompile(artifact);
});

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

test("infers sole declared authorization role when APP_KERNEL_ROLE is unset", async () => {
  const singleRoleArtifact = {
    schema: identity,
    extras: { authorization_policy: { roles: [{ id: "approver", label: "Approver" }] } },
  } as unknown as Parameters<typeof normalizeKernelRole>[1];
  expect(normalizeKernelRole(undefined, singleRoleArtifact, true)).toBe("approver");
  expect(
    normalizeKernelRole(undefined, singleRoleArtifact, true, { installedDefaultRole: "approver" }),
  ).toBe("approver");
  expect(() =>
    normalizeKernelRole(undefined, singleRoleArtifact, true, { installedDefaultRole: "member" }),
  ).toThrow(/member/);
  expect(
    normalizeKernelRole("approver", singleRoleArtifact, true, { installedDefaultRole: "member" }),
  ).toBe("approver");
  expect(() =>
    normalizeKernelRole(undefined, singleRoleArtifact, true, { allowSingleRoleInference: false }),
  ).toThrow(/member/);
  expect(normalizeKernelRole("approver", singleRoleArtifact, true)).toBe("approver");
  expect(() => normalizeKernelRole("other", singleRoleArtifact, true)).toThrow(/other/);

  const multiRoleArtifact = {
    schema: identity,
    extras: {
      authorization_policy: {
        roles: [
          { id: "viewer", label: "Viewer" },
          { id: "approver", label: "Approver" },
        ],
      },
    },
  } as unknown as Parameters<typeof normalizeKernelRole>[1];
  expect(() => normalizeKernelRole(undefined, multiRoleArtifact, true)).toThrow(/member/);
  expect(
    normalizeKernelRole(undefined, multiRoleArtifact, true, { installedDefaultRole: "approver" }),
  ).toBe("approver");
  expect(normalizeKernelRole("approver", multiRoleArtifact, true)).toBe("approver");

  await successfulCompile(
    JSON.stringify({
      schema: identity,
      extras: {
        authorization_policy: {
          roles: [{ id: "approver" }],
          grants: [],
        },
      },
    }),
  );
});

test("warns on multi-role APP_KERNEL_ROLE mismatch during compile", async () => {
  const previousRole = process.env.APP_KERNEL_ROLE;
  delete process.env.APP_KERNEL_ROLE;
  try {
    await successfulCompile(
      JSON.stringify({
        schema: identity,
        extras: {
          authorization_policy: {
            roles: [{ id: "viewer" }, { id: "approver" }],
            grants: [],
          },
        },
      }),
      "Warning: Declared authorization.roles does not include first-install default 'member'. Set APP_KERNEL_ROLE to one of [viewer, approver] before running arrusted migrate (existing Better Auth databases preserve their installed default).",
    );
  } finally {
    if (previousRole === undefined) delete process.env.APP_KERNEL_ROLE;
    else process.env.APP_KERNEL_ROLE = previousRole;
  }
});
