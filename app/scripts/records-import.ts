import { todayEffectiveDate } from "arrusted/calendar";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { readImportCsv } from "arrusted/import";
import { applyRecordImport } from "arrusted/import/server";
import { createGeneratedAppRuntime } from "../../packages/generated-app-runtime/server";
import type { DataDefinition } from "../../packages/generated-app-runtime/data";
import { verifyCheckedRelease } from "../../packages/generated-app-runtime/release-verification";
import { validateMatchingRuntimeDatabaseUrl } from "./migrate";

const validAuthSchema = /^(?:public|auth_[a-z0-9_]{1,57})$/;
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;

/** Builder-terminal command: the owner connection delegates an ordinary member write. */
export async function importRecords(input: {
  databaseUrl: string;
  runtimeDatabaseUrl?: string;
  releaseDirectory: string;
  table: string;
  csv: string;
  matchBy?: string;
  authSchema?: string;
}) {
  const authSchema = input.authSchema?.trim() || "public";
  if (!validAuthSchema.test(authSchema)) {
    throw new Error(
      "Invalid authSchema: expected 'public' or an 'auth_<app>' identifier (lowercase alphanumeric/underscore).",
    );
  }
  const trimmedRuntimeUrl = input.runtimeDatabaseUrl?.trim() || undefined;
  const effectiveRuntimeUrl = trimmedRuntimeUrl
    ? validateMatchingRuntimeDatabaseUrl(input.databaseUrl, trimmedRuntimeUrl)
    : input.databaseUrl;
  const memberTable = `${quote(authSchema)}.member`;
  verifyCheckedRelease(input.releaseDirectory);
  const definition = JSON.parse(
    readFileSync(path.join(input.releaseDirectory, "operation-manifest.json"), "utf8"),
  ) as DataDefinition;
  const { schema } = JSON.parse(
    readFileSync(path.join(input.releaseDirectory, "app-artifact.json"), "utf8"),
  );
  const parsed = readImportCsv(input.csv);
  const rows = parsed.rows.map((source) => {
    const values: Record<string, unknown> = {};
    for (const header of parsed.headers) {
      const value = Object.hasOwn(source, header) ? (source[header] ?? "") : "";
      if (value !== "") {
        Object.defineProperty(values, header, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
    return { values };
  });
  const owner = new Pool({ connectionString: input.databaseUrl, max: 1 });
  const runtime = createGeneratedAppRuntime({
    databaseUrl: effectiveRuntimeUrl,
    releaseDirectory: input.releaseDirectory,
    appId: schema.app_id,
    customerId: schema.customer_id,
  });
  try {
    // The single-organization starter has no owner role; its first signup is the builder.
    const members = await owner.query(
      `select "userId" from ${memberTable} where "organizationId"=$1 order by "createdAt", id limit 1`,
      [schema.customer_id],
    );
    const actorId = members.rows[0]?.userId;
    if (!actorId) throw new Error("Sign up as the builder before importing records.");
    const dataContext = runtime.dataContext({
      actorId,
      sourceKind: "builder-import",
      authorize: async () => {
        const member = await owner.query(
          `select 1 from ${memberTable} where "organizationId"=$1 and "userId"=$2`,
          [schema.customer_id, actorId],
        );
        if (!member.rowCount) throw new Error("The builder is no longer a member.");
      },
    });
    const importInput = {
      model: input.table,
      rows,
      ...(input.matchBy ? { matchBy: input.matchBy } : {}),
      asOf: todayEffectiveDate(process.env.APP_TIME_ZONE?.trim() || "UTC"),
      requestId: randomUUID(),
    };
    if (input.matchBy) {
      const preview = await applyRecordImport(definition, dataContext, importInput, {
        preview: true,
      });
      return await applyRecordImport(definition, dataContext, preview.input, {
        schemaRevisionId: preview.schemaRevisionId,
      });
    }
    return await applyRecordImport(definition, dataContext, importInput);
  } finally {
    await runtime.close();
    await owner.end();
  }
}

if (import.meta.main) {
  try {
    const [table, file, flag, matchBy, ...extra] = process.argv.slice(2);
    if (!table || !file || (flag !== undefined && (flag !== "--match" || !matchBy)) || extra.length)
      throw new Error("Usage: bun run records:import <table> <file.csv> [--match unique_field]");
    if (!process.env.MIGRATION_DATABASE_URL)
      throw new Error("MIGRATION_DATABASE_URL is required (deployment owner connection).");
    const result = await importRecords({
      databaseUrl: process.env.MIGRATION_DATABASE_URL,
      runtimeDatabaseUrl: process.env.APP_DATABASE_URL?.trim() || undefined,
      releaseDirectory: path.resolve(".generated/release"),
      table,
      csv: readFileSync(file, "utf8"),
      matchBy,
      authSchema: process.env.AUTH_SCHEMA?.trim() || undefined,
    });
    console.log(`Imported ${result.count} records (change set ${result.changeSetId}).`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Import failed.");
    process.exitCode = 1;
  }
}
