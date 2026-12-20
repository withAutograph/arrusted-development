import { KernelFailure } from "arrusted/server";
import { expect, test, vi } from "vitest";
import { fakeContext } from "../../../packages/work-session-tools/__tests__/fixture";
import { withActionData } from "../../app/data/canvas";
import { saveRecords } from "./actions";

vi.mock("../../app/data/canvas", async () => ({
  definition: (await import("../../../packages/work-session-tools/__tests__/fixture")).definition,
  withActionData: vi.fn(),
}));

const proposal = {
  model: "item",
  asOf: "2026-11-19",
  requestId: "01234567-0123-4012-8012-012345678901",
  rows: [{ values: { owner: "Jane" } }],
};

function failApply(error: Error) {
  const { context } = fakeContext(({ operation }) => {
    if (operation === "kernel_read_active_schema_revision") return { schema_revision_id: "12" };
    expect(operation).toBe("kernel_apply_change_set");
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

test("Save lets unexpected transport failures reach the caller", async () => {
  const error = new Error("Connection closed before receiving the save response");
  failApply(error);

  await expect(saveRecords(proposal, "draft", "12")).rejects.toBe(error);
});

test.each(["draft", "mainline"] as const)("a stale %s save is a known refusal", async (mode) => {
  failApply(new KernelFailure({ code: "version_conflict", message: "This record has changed." }));
  await expect(saveRecords(proposal, mode, "12")).resolves.toEqual({
    stale: true,
    error: "A record changed or was deleted after preview. Preview the rows again before saving.",
  });
});
