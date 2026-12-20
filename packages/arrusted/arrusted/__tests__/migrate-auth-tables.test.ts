import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { declaredAuthTableNames, migrationSettings } from "../src/migrate";

test("finds the table declarations in the shipped Auth schema", () => {
  const schema = readFileSync(new URL("../../../auth/schema.sql", import.meta.url), "utf8");

  expect(declaredAuthTableNames(schema)).toEqual([
    "user",
    "session",
    "account",
    "verification",
    "organization",
    "member",
    "invitation",
    "jwks",
    "oauthClient",
    "oauthResource",
    "oauthClientResource",
    "oauthRefreshToken",
    "oauthAccessToken",
    "oauthConsent",
    "oauthClientAssertion",
    "deviceCode",
  ]);
});

test("deduplicates mixed-case conditional declarations and ignores unrelated SQL", () => {
  const schema = `
    -- CREATE TABLE "comment" (id text);
    /* CREATE TABLE "blockComment" (id text); */
    SELECT 'create table "string" (id text)';
    CREATE TABLE unquoted (id text);
    CREATE INDEX "other" ON "SampleTable" (id);

    CrEaTe  TaBlE IF
      NOT   EXISTS "SampleTable" (id text);
    create table if not exists "SampleTable" (id text);
    create table "Sample""Table" (id text);
  `;

  expect(declaredAuthTableNames(schema)).toEqual(["SampleTable", 'Sample"Table']);
});

test("migration settings opt out of the implicit Better Auth login only in app mode", () => {
  const owner = "postgresql://owner@127.0.0.1:5432/fixture";
  const app = "postgresql://runtime:local-test-only@127.0.0.1:5432/fixture";
  try {
    vi.stubEnv("ARRUSTED_IDENTITY", undefined);
    vi.stubEnv("AUTH_DATABASE_URL", undefined);
    expect(migrationSettings(owner, app)).toMatchObject({
      identity: "better-auth",
      runtimeRole: "runtime",
      authRole: "runtime",
    });
    vi.stubEnv("ARRUSTED_IDENTITY", "app");
    const settings = migrationSettings(owner, app);
    expect(settings.runtimeRole).toBe("runtime");
    expect(settings.authRole).toBeUndefined();
    expect(settings.runtimeLogins).toHaveLength(1);
    vi.stubEnv("AUTH_DATABASE_URL", app);
    expect(() => migrationSettings(owner, app)).toThrow(/AUTH_DATABASE_URL/);
    vi.stubEnv("ARRUSTED_IDENTITY", "ap");
    expect(() => migrationSettings(owner, app)).toThrow(/Invalid identity mode/);
  } finally {
    vi.unstubAllEnvs();
  }
});
