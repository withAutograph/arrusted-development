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

describe("nextAppConfig output file tracing", () => {
  test("excludes migration-only sql-* files and scopes mcp-app.html to /api/** and /**/api/**", () => {
    const config = nextAppConfig();
    expect(config.outputFileTracingIncludes?.["/*"]).toEqual([
      "./.generated/release/**/*",
      "./schema/**/*.cue",
    ]);
    expect(config.outputFileTracingIncludes?.["/api/**"]).toEqual([
      "./node_modules/arrusted/assets/mcp-app.html",
    ]);
    expect(config.outputFileTracingIncludes?.["/**/api/**"]).toEqual([
      "./node_modules/arrusted/assets/mcp-app.html",
    ]);
    expect(config.outputFileTracingExcludes?.["/*"]).toEqual([
      "./.generated/release/sql-bundle.sql",
      "./.generated/release/sql-manifest.json",
    ]);
  });

  test("preserves caller-supplied tracing includes and excludes without duplicates", () => {
    const config = nextAppConfig({
      outputFileTracingIncludes: {
        "/*": ["./schema/**/*.cue", "./custom/**/*"],
        "/api/**": ["./extra-root-api-asset.html"],
        "/**/api/**": ["./extra-mcp-asset.html"],
      },
      outputFileTracingExcludes: {
        "/*": ["./.generated/release/sql-bundle.sql", "./ignored/**/*"],
      },
    });
    expect(config.outputFileTracingIncludes?.["/*"]).toEqual([
      "./.generated/release/**/*",
      "./schema/**/*.cue",
      "./custom/**/*",
    ]);
    expect(config.outputFileTracingIncludes?.["/api/**"]).toEqual([
      "./node_modules/arrusted/assets/mcp-app.html",
      "./extra-root-api-asset.html",
    ]);
    expect(config.outputFileTracingIncludes?.["/**/api/**"]).toEqual([
      "./node_modules/arrusted/assets/mcp-app.html",
      "./extra-mcp-asset.html",
    ]);
    expect(config.outputFileTracingExcludes?.["/*"]).toEqual([
      "./.generated/release/sql-bundle.sql",
      "./.generated/release/sql-manifest.json",
      "./ignored/**/*",
    ]);
  });
});
