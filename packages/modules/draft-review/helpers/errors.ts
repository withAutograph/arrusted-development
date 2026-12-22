// Canvas wraps the failure. The fetch client throws the envelope itself.
export function decisionErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const failure = "envelope" in err ? err.envelope : err;
  if (
    failure &&
    typeof failure === "object" &&
    !(failure instanceof Error) &&
    "code" in failure &&
    typeof failure.code === "string" &&
    "message" in failure &&
    typeof failure.message === "string"
  )
    return failure.code;
  return undefined;
}

/** Whether a failed write may still have been saved. */
export function isUnknownOutcome(err: unknown): boolean {
  const code = decisionErrorCode(err);
  return !code || code === "outcome_unknown" || code === "http_error";
}

export function describeError(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string") return m;
  }
  if (typeof err === "string") return err;
  return "Unknown error";
}
