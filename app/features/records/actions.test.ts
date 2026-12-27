import { KernelFailure } from "arrusted/server";
import { expect, test, vi } from "vitest";
import { fakeContext } from "../../../packages/work-session-tools/__tests__/fixture";
import { withActionData } from "../../app/data/context";
import { previewMappedCsvRecords, previewRecords, saveRecords } from "./actions";

vi.mock("../../app/data/context", async () => ({
  definition: (await import("../../../packages/work-session-tools/__tests__/fixture")).definition,
  withActionData: vi.fn(),
}));

const proposal = {
  model: "item",
  asOf: "2026-11-19",
  requestId: "01234567-0123-4012-8012-012345678901",
  rows: [{ values: { owner: "Jane" } }],
};

function failApply(error: Error, expectedOperation = "kernel_apply_change_set") {
  const { context } = fakeContext(({ operation }) => {
    if (operation === "kernel_read_active_schema_revision") return { schema_revision_id: "12" };
    expect(operation).toBe(expectedOperation);
    return error;
  });
  vi.mocked(withActionData).mockImplementationOnce((run) =>
    run({ ...context, requestTransaction: (run) => context.transaction(run) }),
  );
}

test("Save reports a definitive rejection when the request ID belongs to a different save", async () => {
  failApply(
    new KernelFailure({
      code: "idempotency_conflict",
      message: "Idempotency key was reused for a different request",
    }),
  );

  await expect(saveRecords(proposal, "draft", "12")).resolves.toEqual({
    error: "This request ID has already been used for a different save.",
  });
});

test.each([
  ["constraint_violation", "violates an app rule"],
  ["contract_validation_failed", "missing or invalid record values"],
  ["immutable_field", "cannot be changed after creation"],
  ["lookup_alias_reserved", "lookup alias is reserved"],
  ["record_key_conflict", "record identifier is already in use"],
  ["unique_field_conflict", "unique value is already in use"],
  ["stale_schema_revision", "record schema changed"],
  ["timeline_conflict", "conflicts with the record history"],
])("Save returns corrective guidance for %s", async (code, guidance) => {
  failApply(
    new KernelFailure({
      code,
      message: "Private database message",
      details: [{ code, path: "value", message: "Private database detail" }],
    }),
  );

  const result = await saveRecords(proposal, "mainline", "12");
  expect(result).toEqual({ error: expect.stringContaining(guidance) });
  expect(JSON.stringify(result)).not.toContain("Private database");
});

test("Save names the columns in a composite unique conflict without exposing the values", async () => {
  const code = "unique_field_conflict";
  failApply(
    new KernelFailure({
      code,
      message: "Private database message",
      details: [
        { code, path: "model", message: "item" },
        { code, path: "field", message: "owner" },
        { code, path: "field", message: "score" },
        { code, path: "field", message: "private_identifier" },
        { code, path: "value", message: "Private submitted value" },
      ],
    }),
  );

  const result = await saveRecords(proposal, "mainline", "12");
  expect(result).toEqual({ error: expect.stringContaining("Owner, Score") });
  expect(JSON.stringify(result)).not.toMatch(/Private|private_identifier/u);
});

test.each([
  ["record", () => previewRecords(proposal, "mainline")],
  [
    "CSV",
    () =>
      previewMappedCsvRecords({
        mapping: { model: "item", columns: { Owner: "owner" } },
        rows: [{ Owner: "Jane" }],
        asOf: proposal.asOf,
        mode: "mainline",
      }),
  ],
] as const)("%s preview uses known field labels from validation paths", async (_kind, preview) => {
  failApply(
    new KernelFailure({
      code: "contract_validation_failed",
      message: "Private database message",
      details: [
        {
          code: "required_field_missing",
          path: "writes[0].values.owner",
          message: "Private validation detail",
        },
        {
          code: "unknown_write_field",
          path: "writes[0].values.private_identifier",
          message: "Private input",
        },
      ],
    }),
    "kernel_validate_change_set_dry_run",
  );

  const result = await preview();
  expect(result).toMatchObject({ error: expect.stringContaining("Owner") });
  expect(JSON.stringify(result)).not.toMatch(/Private|private_identifier/u);
});

test.each([
  new Error("Connection closed before receiving the save response"),
  new KernelFailure({ code: "database_error", message: "Private database message" }),
])("Save leaves an unconfirmed outcome as a rejection with safe copy", async (error) => {
  failApply(error);

  await expect(saveRecords(proposal, "draft", "12")).rejects.toMatchObject({
    message: "Could not confirm the save.",
    cause: error,
  });
});

test.each(["draft", "mainline"] as const)("a stale %s save is a known refusal", async (mode) => {
  failApply(new KernelFailure({ code: "version_conflict", message: "This record has changed." }));
  await expect(saveRecords(proposal, mode, "12")).resolves.toEqual({
    stale: true,
    error: "A record changed or was deleted after preview. Preview the rows again before saving.",
  });
});
