import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stripBundleTransactionBoundary } from "../server";

describe("stripBundleTransactionBoundary", () => {
  it("accepts leading comments, preflight do blocks, quoted identifiers, and dollar-quoted function bodies", () => {
    const bundle = [
      "-- Generated SQL bundle; don't edit manually",
      "/* outer /* nested commit; */ comment */",
      "do $kernel$ begin perform 1; end; $kernel$;",
      "begin;",
      'create table "commit" ("begin" text default \'rollback; abort;\');',
      "select E'it\\'s not a \\' ; commit; rollback; statement';",
      "create function f() returns void language plpgsql as $fn$ begin perform 1; end; $fn$;",
      "commit;",
    ].join("\n");
    const stripped = stripBundleTransactionBoundary(bundle);
    expect(stripped).not.toMatch(/^begin;\s*$/imu);
    expect(stripped).not.toMatch(/^commit;\s*$/imu);
    expect(stripped).toContain('create table "commit"');
    expect(stripped).toContain("do $kernel$");
  });

  it.skipIf(
    !existsSync(
      path.resolve(import.meta.dirname, "../../../app/.generated/release/sql-bundle.sql"),
    ),
  )("accepts a real compiler-rendered starter sql-bundle.sql", () => {
    const bundle = readFileSync(
      path.resolve(import.meta.dirname, "../../../app/.generated/release/sql-bundle.sql"),
      "utf8",
    );
    const stripped = stripBundleTransactionBoundary(bundle);
    expect(stripped.length).toBeGreaterThan(1000);
    expect(stripped).not.toMatch(/^begin;\s*$/imu);
    expect(stripped).not.toMatch(/^commit;\s*$/imu);
  });

  for (const nested of [
    "savepoint s1;",
    "rollback;",
    "abort;",
    "end;",
    "start transaction;",
    "release savepoint s1;",
    "prepare transaction 'x';",
    "commit; begin;",
    "-- cr-terminated comment\rcommit; begin;",
    "create table é$tag$ (x int); commit; begin; drop table é$tag$;",
    "create table \u00a0$tag$ (x int); commit; begin; drop table \u00a0$tag$;",
  ]) {
    it(`rejects nested top-level transaction statement: ${nested}`, () => {
      const bundle = `begin;\nselect 1;\n${nested}\ncommit;\n`;
      expect(() => stripBundleTransactionBoundary(bundle)).toThrow(
        "Protected release has an unexpected transaction boundary",
      );
    });
  }
});
