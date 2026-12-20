import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { declaredAuthTableNames } from "../src/migrate";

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
