// @vitest-environment node
import { describe, expect, test } from "vitest";
import { nextAppConfig } from "../src/next";

describe("nextAppConfig trustedPublicOrigin validation", () => {
  test("extracts host (including non-default port) and deduplicates allowedOrigins", () => {
    const basic = nextAppConfig({}, { trustedPublicOrigin: "https://app.example.test" });
    expect(basic.experimental?.serverActions?.allowedOrigins).toEqual(["app.example.test"]);

    const withPort = nextAppConfig(
      { experimental: { serverActions: { allowedOrigins: ["existing.example.test"] } } },
      { trustedPublicOrigin: "https://gateway.example.test:8443" },
    );
    expect(withPort.experimental?.serverActions?.allowedOrigins).toEqual([
      "existing.example.test",
      "gateway.example.test:8443",
    ]);

    const deduped = nextAppConfig(
      { experimental: { serverActions: { allowedOrigins: ["localhost:3000"] } } },
      { trustedPublicOrigin: "http://localhost:3000" },
    );
    expect(deduped.experimental?.serverActions?.allowedOrigins).toEqual(["localhost:3000"]);
  });

  test.each([
    ["username and password", "https://alice:super-secret@app.example.test"],
    ["username only", "https://alice@app.example.test"],
    ["wildcard host", "https://*.example.test"],
    ["non-root pathname", "https://app.example.test/api"],
    ["query string", "https://app.example.test/?next=/admin"],
    ["fragment", "https://app.example.test/#section"],
    ["javascript scheme", "javascript:alert(1)"],
    ["ftp scheme", "ftp://app.example.test"],
    ["malformed URL", "not-a-valid-origin"],
    ["empty string", ""],
  ])(
    "rejects invalid trustedPublicOrigin (%s) without echoing raw credentials",
    (_label, origin) => {
      let caught: Error | undefined;
      try {
        nextAppConfig({}, { trustedPublicOrigin: origin });
      } catch (error) {
        caught = error as Error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught?.message).toBe(
        "Trusted public origin must be an HTTP(S) origin without credentials, wildcards, path, query or fragment.",
      );
      expect(caught?.message).not.toContain("super-secret");
      expect(caught?.message).not.toContain("alice");
    },
  );
});
