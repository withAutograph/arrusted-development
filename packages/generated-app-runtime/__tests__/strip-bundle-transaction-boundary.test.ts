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

  it("accepts a compiler-shaped SQL bundle with header metadata, preflight block, and PL/pgSQL functions", () => {
    const bundle = [
      "-- Autograph generated SQL runtime bundle",
      "-- schema_version: build-fixture",
      "do $kernel$",
      "declare",
      "  legacy_view record;",
      "begin",
      "  for legacy_view in select 1 loop",
      "    perform 1;",
      "  end loop;",
      "end",
      "$kernel$;",
      "begin;",
      "create table if not exists schema_revision (id bigint primary key);",
      "create or replace function kernel_apply_fixture() returns jsonb language plpgsql as $kernel$",
      "begin",
      "  return jsonb_build_object('status', 'ok');",
      "end;",
      "$kernel$;",
      "commit;",
      "",
    ].join("\n");
    const stripped = stripBundleTransactionBoundary(bundle);
    expect(stripped).not.toMatch(/^begin;\s*$/imu);
    expect(stripped).not.toMatch(/^commit;\s*$/imu);
    expect(stripped).toContain("create table if not exists schema_revision");
    expect(stripped).toContain("kernel_apply_fixture()");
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
