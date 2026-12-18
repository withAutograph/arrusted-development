export const VERIFIED_BODY_HEADER = "x-platform-verified-request-body";
export const VERIFIED_METHOD_HEADER = "x-platform-verified-request-method";
export const VERIFIED_TARGET_HEADER = "x-platform-verified-request-target";

/** Read only after the mandatory proxy has stripped and re-created these headers. */
export function protectedNextActionRequest(headers: Headers) {
  const method = headers.get(VERIFIED_METHOD_HEADER);
  const target = headers.get(VERIFIED_TARGET_HEADER);
  const bodySha256 = headers.get(VERIFIED_BODY_HEADER);
  if (method !== "POST" || !target || !/^[A-Za-z0-9_-]{43}$/u.test(bodySha256 ?? ""))
    throw new Error("Verified Next action ingress is unavailable");
  return { bodySha256: bodySha256!, headers, method, target };
}
