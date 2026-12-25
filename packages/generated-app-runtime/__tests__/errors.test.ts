import { expect, test } from "vite-plus/test";
import { KernelFailure } from "../../kernel-client/postgres";
import type {
  FormActionResult,
  FormError,
  FormErrorCode,
} from "@autograph/generated-app-runtime/errors";

const code: FormErrorCode = "constraint_violation";
const titleOnly: FormError<"title"> = {
  ok: false,
  code,
  message: "A fixed browser-safe message",
  fieldErrors: {
    title: { code: "constraint_violation", message: "A fixed browser-safe message" },
  },
};
// @ts-expect-error FormError only exposes the supplied selected field names.
titleOnly.fieldErrors.cost;

const success: FormActionResult<"title"> = { ok: true };
const rejected: FormActionResult<"title"> = titleOnly;
// @ts-expect-error FormActionResult has no null/default state.
const noResult: FormActionResult<"title"> = null;
const wrongField: FormActionResult<"title"> = {
  ...titleOnly,
  fieldErrors: {
    // @ts-expect-error FormActionResult preserves the supplied writable fields.
    cost: { code: "invalid_input", message: "Wrong field" },
  },
};

test("public errors subpath has no runtime dependency surface", async () => {
  const module = await import("@autograph/generated-app-runtime/errors");
  expect(Object.keys(module)).toEqual([]);
  expect(titleOnly.fieldErrors.title?.code).toBe("constraint_violation");
  expect(success.ok).toBe(true);
  expect(rejected.ok).toBe(false);
  void noResult;
  void wrongField;
});

test("KernelFailure.message includes the first detail path and reason without mutating envelope", () => {
  const withPath = {
    code: "authorization_denied",
    message: "Agent mainline write field is not allowed by change_type touches",
    details: [
      {
        path: "writes[0].values.due",
        code: "field_not_in_touches",
        message: "field `due` is not in change_type `status_update`.touches",
      },
    ],
  };
  const errWithPath = new KernelFailure(withPath);
  expect(errWithPath.message).toBe(
    "Agent mainline write field is not allowed by change_type touches (writes[0].values.due): field `due` is not in change_type `status_update`.touches",
  );
  expect(errWithPath.envelope).toBe(withPath);

  const withoutPath = new KernelFailure({
    code: "stale_draft",
    message: "Record changed",
    details: [{ code: "record_changed", message: "Record changed after submission" }],
  });
  expect(withoutPath.message).toBe("Record changed: Record changed after submission");

  const deduplicated = new KernelFailure({
    code: "contract_validation_failed",
    message: "Nothing to change",
    details: [{ path: "writes[0].values", code: "empty_values", message: "Nothing to change" }],
  });
  expect(deduplicated.message).toBe("Nothing to change");

  const emptyDetails = new KernelFailure({
    code: "version_conflict",
    message: "This record has changed.",
    details: [],
  });
  expect(emptyDetails.message).toBe("This record has changed.");

  const missingDetails = new KernelFailure({
    code: "database_error",
    message: "Database operation failed",
  });
  expect(missingDetails.message).toBe("Database operation failed");
});
