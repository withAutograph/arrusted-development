import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { assertProtectedConnection, type DatabaseTarget } from "../src/database-target";
import { assertSupportedPostgres, declaredAuthTableNames, migrationSettings } from "../src/migrate";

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

test("connection target errors explain the mismatch without printing supplied settings", () => {
  const target: DatabaseTarget = {
    environment: "production",
    hostname: "db.invalid",
    port: 5432,
    database: "app",
    schema: "public",
    migratorRole: "owner",
    runtimeRole: "runtime",
  };
  const direct = "postgres://owner:private-password@db.invalid/app?sslmode=verify-full";
  expect(() => assertProtectedConnection(direct, target, "migrator")).not.toThrow();
  for (const [url, hint] of [
    [direct.replace("db.invalid", "private-host.invalid"), "hostname"],
    [direct.replace("/app", "/private-database"), "database"],
    [direct.replace("owner", "private-login"), "login"],
    [direct.replace("verify-full", "disable"), "verify-full"],
    [direct + "&private-option=private-value", "sslmode"],
  ] as const) {
    const check = () => assertProtectedConnection(url, target, "migrator");
    expect(check).toThrow(hint);
    expect(check).not.toThrow(/private-|postgres:\/\//);
  }
});

test("migration requires PostgreSQL 16 before installing runtime privileges", () => {
  expect(() => assertSupportedPostgres(150020)).toThrow(
    "PostgreSQL 16 or newer is required (connected to PostgreSQL 15)",
  );
  expect(() => assertSupportedPostgres(160000)).not.toThrow();
  expect(() => assertSupportedPostgres(Number.NaN)).toThrow(
    /determine the PostgreSQL server version/,
  );
});
