import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { DataContext, DataDefinition, DataModel } from "../../../generated-app-runtime/data";
import {
  applyImportMapping,
  IMPORT_MAPPING_CUE_MODEL,
  INTEGRATION_MODELS_CUE_TEMPLATE,
  maxImportRows,
  readImportCsv,
  suggestImportMapping,
  type ImportMapping,
} from "../src/import/index";
import {
  importRecords,
  previewMappedImport,
  WorkSessionToolInputError,
} from "../src/import/server";

const companyModel: DataModel = {
  id: "company",
  name: "Company",
  display_field_id: "name",
  fields: [
    { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
    {
      id: "revenue",
      name: "revenue",
      label: "Revenue",
      type: "number",
      required: false,
      readOnly: false,
    },
  ],
  relations: [],
};

const contactModel: DataModel = {
  id: "contact",
  name: "Contact",
  display_field_id: "full_name",
  fields: [
    {
      id: "full_name",
      name: "full_name",
      label: "Full Name",
      type: "text",
      required: true,
      readOnly: false,
    },
    {
      id: "email",
      name: "email",
      label: "Email",
      type: "text",
      is_unique: true,
      required: true,
      readOnly: false,
    },
    {
      id: "company",
      name: "company",
      label: "Company",
      type: "relation",
      target_model: "company",
      required: false,
      readOnly: false,
    },
  ],
  relations: [{ id: "company", name: "company", model: "company", through: "company" }],
};

const dealModel: DataModel = {
  id: "deal",
  name: "Deal",
  display_field_id: "title",
  fields: [
    {
      id: "deal_code",
      name: "deal_code",
      label: "Deal Code",
      type: "text",
      is_unique: true,
      required: true,
      readOnly: false,
    },
    { id: "title", name: "title", label: "Title", type: "text", required: true, readOnly: false },
    {
      id: "stage",
      name: "stage",
      label: "Stage",
      type: "enum",
      required: true,
      readOnly: false,
      option_set: [
        { id: "negotiation", label: "Negotiation" },
        { id: "closed_won", label: "Closed Won" },
      ],
    },
  ],
  relations: [],
};

const allModels: DataModel[] = [companyModel, contactModel, dealModel];
const testDefinition: DataDefinition = {
  schemaVersion: 1,
  models: allModels,
} as unknown as DataDefinition;

describe("arrusted/import mapping engine", () => {
  it("reports the public row limit for every oversized CSV", () => {
    const full = 'Name\n"two\nlines"\n\n' + "sample\n".repeat(maxImportRows - 1);
    expect(readImportCsv(full).rows).toHaveLength(maxImportRows);
    for (const extra of [1, 250]) {
      expect(() => readImportCsv(full + "extra\n".repeat(extra))).toThrow(
        `CSV exceeds the ${maxImportRows.toLocaleString()} row limit.`,
      );
    }
    expect(() => readImportCsv("Name,Code\nA,B\nC,D\nE")).toThrow("Expected 2 cells, found 1.");
  });

  it("auto-matches unambiguous headers, leaves matchBy unset by default, and skips competing headers", () => {
    const csv = [
      "Full Name,Email,Unmapped",
      "Ada Lovelace,ada@example.com,note",
      "Grace Hopper,grace@example.com,",
    ].join("\n");
    const parsed = readImportCsv(csv);
    const suggested = suggestImportMapping({
      model: contactModel,
      models: allModels,
      headers: parsed.headers,
      rows: parsed.rows,
    });

    expect(suggested.columns).toEqual({
      "Full Name": "full_name",
      Email: "email",
      Unmapped: "",
    });
    expect(suggested.matchBy).toBeUndefined();

    // Two headers competing for the same destination field must both stay unmapped.
    const competing = suggestImportMapping({
      model: contactModel,
      models: allModels,
      headers: ["full_name", "Full Name", "Email"],
      rows: [{ full_name: "A", "Full Name": "B", Email: "a@b.com" }],
    });
    expect(competing.columns.full_name).toBe("");
    expect(competing.columns["Full Name"]).toBe("");
    expect(competing.columns.Email).toBe("email");
  });

  it("preserves leading/trailing whitespace in text values and unique match keys while omitting blank cells", () => {
    const result = applyImportMapping({
      model: contactModel,
      models: allModels,
      rows: [
        { Name: "  Ada  ", Email: " ada@example.com ", Company: "   " },
        { Name: "Grace", Email: "ada@example.com", Company: "" },
      ],
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email", Company: "company" },
        matchBy: "email",
      },
    });
    expect(result.issues).toEqual([]);
    expect(result.rows).toEqual([
      { values: { full_name: "  Ada  ", email: " ada@example.com " } },
      { values: { full_name: "Grace", email: "ada@example.com" } },
    ]);
  });

  it("handles enum resolution with exact labels, unambiguous normalization, and user overrides", () => {
    const langModel: DataModel = {
      id: "snippet",
      name: "Snippet",
      fields: [
        {
          id: "lang",
          name: "lang",
          label: "Language",
          type: "enum",
          required: true,
          readOnly: false,
          option_set: [
            { id: "cpp", label: "C++", aliases: ["cxx"] },
            { id: "csharp", label: "C#" },
            { id: "legacy_cpp", label: "C++", aliases: ["cxx"], lifecycle: "retired" },
          ],
        },
      ],
      relations: [],
    };

    const mapping: ImportMapping = {
      model: "snippet",
      columns: { Language: "lang" },
    };

    const exactAndAmbiguous = applyImportMapping({
      model: langModel,
      rows: [{ Language: "C++" }, { Language: "C#" }, { Language: "cxx" }, { Language: "C" }],
      mapping,
    });
    expect(exactAndAmbiguous.rows[0]?.values.lang).toBe("cpp");
    expect(exactAndAmbiguous.rows[1]?.values.lang).toBe("csharp");
    expect(exactAndAmbiguous.rows[2]?.values.lang).toBe("cpp");
    expect(exactAndAmbiguous.issues).toHaveLength(1);
    expect(exactAndAmbiguous.issues[0]?.code).toBe("unresolved_enum");

    // User override resolves the ambiguous value.
    const overridden = applyImportMapping({
      model: langModel,
      rows: [{ Language: "C" }],
      mapping: { ...mapping, enumValues: { lang: { C: "cpp" } } },
    });
    expect(overridden.issues).toEqual([]);
    expect(overridden.rows).toEqual([{ values: { lang: "cpp" } }]);

    // Explicit override pointing to a retired option must fail closed instead of falling through.
    const retiredOverride = applyImportMapping({
      model: langModel,
      rows: [{ Language: "C++" }],
      mapping: { ...mapping, enumValues: { lang: { "C++": "legacy_cpp" } } },
    });
    expect(retiredOverride.issues).toHaveLength(1);
    expect(retiredOverride.issues[0]?.code).toBe("unresolved_enum");
  });

  it("omits blank cells and handles __proto__ column headers safely", () => {
    const mapping: ImportMapping = {
      model: "contact",
      columns: Object.defineProperty({ Email: "email" } as Record<string, string>, "__proto__", {
        value: "full_name",
        enumerable: true,
        configurable: true,
        writable: true,
      }),
    };
    const row: Record<string, unknown> = { Email: "ada@example.com" };
    Object.defineProperty(row, "__proto__", {
      value: "Ada Lovelace",
      enumerable: true,
      configurable: true,
      writable: true,
    });

    const result = applyImportMapping({
      model: contactModel,
      rows: [row, { Email: "grace@example.com" }],
      mapping,
    });
    expect(result.issues).toEqual([]);
    expect(result.rows).toEqual([
      { values: { email: "ada@example.com", full_name: "Ada Lovelace" } },
      { values: { email: "grace@example.com" } },
    ]);

    // Duplicate target field mappings must fail closed rather than silently overwriting.
    const dupTarget = applyImportMapping({
      model: contactModel,
      rows: [{ A: "Ada", B: "Grace" }],
      mapping: { model: "contact", columns: { A: "full_name", B: "full_name" } },
    });
    expect(dupTarget.issues.map((i) => i.code)).toEqual(["duplicate_target"]);
  });
});

describe("arrusted/import/server previewMappedImport", () => {
  it("resolves non-UUID text relations via targeted eq (limit: 2) queries and reports missing/ambiguous values", async () => {
    const acmeUuid = "11111111-1111-4111-8111-111111111111";
    const authorize = vi.fn(async () => {});
    const dbCall = vi.fn(async (op: string, payload: Record<string, unknown>) => {
      if (op === "kernel_data_query" && payload.model_id === "company") {
        expect(payload.limit).toBe(2);
        const val = (payload.where as { value: string }[])[0]?.value;
        if (val === "Acme Corp") return [{ record_id: acmeUuid }];
        if (val === "Duplicate Inc") {
          return [
            { record_id: "22222222-2222-4222-8222-222222222222" },
            { record_id: "33333333-3333-4333-8333-333333333333" },
          ];
        }
        return [];
      }
      if (op === "kernel_read_active_schema_revision") return { schema_revision_id: "7" };
      if (op === "kernel_validate_change_set_dry_run") return { id: 42 };
      return [];
    });
    const context: DataContext = {
      authorize,
      transaction: async <T>(
        fn: (db: { actorId: string; sourceKind: string; call: typeof dbCall }) => Promise<T>,
      ) => fn({ actorId: "user-1", sourceKind: "human", call: dbCall }),
    } as unknown as DataContext;

    // 1. Happy path with deduplicated lookup ("Acme Corp" appears twice -> queried once).
    const okResult = await previewMappedImport(testDefinition, context, {
      mapping: {
        model: "contact",
        columns: { "Full Name": "full_name", Email: "email", Company: "company" },
        relationLookup: { company: "name" },
      },
      rows: [
        { "Full Name": "Ada", Email: "ada@acme.io", Company: "Acme Corp" },
        { "Full Name": "Grace", Email: "grace@acme.io", Company: "Acme Corp" },
      ],
      asOf: "2026-12-17",
      mode: "mainline",
    });
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.preview.changeSetId).toBe(42);
      expect(okResult.preview.input.requestId).toMatch(/^[0-9a-f-]{36}$/iu);
      expect(okResult.preview.input.rows[0]?.values.company).toBe(acmeUuid);
      expect(okResult.preview.input.rows[1]?.values.company).toBe(acmeUuid);
      expect(okResult.resolvedLabels).toEqual({ company: { [acmeUuid]: "Acme Corp" } });
    }
    const companyQueries = dbCall.mock.calls.filter(
      ([op, payload]) => op === "kernel_data_query" && payload.model_id === "company",
    );
    expect(companyQueries).toHaveLength(1);

    // 2. Missing & ambiguous values fail closed with descriptive messages.
    const failResult = await previewMappedImport(testDefinition, context, {
      mapping: {
        model: "contact",
        columns: { "Full Name": "full_name", Email: "email", Company: "company" },
        relationLookup: { company: "name" },
      },
      rows: [
        { "Full Name": "Alan", Email: "alan@unknown.io", Company: "Missing Co" },
        { "Full Name": "Linus", Email: "linus@dup.io", Company: "Duplicate Inc" },
      ],
      asOf: "2026-12-17",
    });
    expect(failResult.ok).toBe(false);
    if (!failResult.ok) {
      expect(failResult.transform.issues.map((i) => i.code)).toEqual([
        "unresolved_relation",
        "ambiguous_relation",
      ]);
      expect(failResult.transform.issues[0]?.message).toContain(
        'no visible record with Name = "Missing Co"',
      );
    }
  });

  it("rejects a match key shared by a ready row and a row with a missing relation", async () => {
    const context = {
      authorize: async () => {},
      transaction: async (run: (db: unknown) => Promise<unknown>) =>
        run({ actorId: "test", sourceKind: "human", call: async () => [] }),
    } as unknown as DataContext;
    await expect(
      previewMappedImport(testDefinition, context, {
        mapping: {
          model: "contact",
          columns: { Name: "full_name", Email: "email", Company: "company" },
          relationLookup: { company: "name" },
          matchBy: "email",
        },
        rows: [
          { Name: "Ada", Email: "same@example.test", Company: "" },
          { Name: "Ben", Email: "same@example.test", Company: "Missing" },
        ],
        asOf: "2026-12-17",
      }),
    ).rejects.toThrow(/duplicate Email value in this file/);
  });

  it("skips relation queries when all cells are UUIDs and validates bounds/types before querying", async () => {
    const existingUuid = "11111111-1111-4111-8111-111111111111";
    const authorize = vi.fn(async () => {});
    const dbCall = vi.fn(async (op: string) => {
      if (op === "kernel_read_active_schema_revision") return { schema_revision_id: "3" };
      if (op === "kernel_validate_change_set_dry_run") return { id: 9 };
      return [];
    });
    const context: DataContext = {
      authorize,
      transaction: async <T>(
        fn: (db: { actorId: string; sourceKind: string; call: typeof dbCall }) => Promise<T>,
      ) => fn({ actorId: "user-1", sourceKind: "human", call: dbCall }),
    } as unknown as DataContext;

    // All cells are UUIDs -> zero company.list authorize or kernel_data_query calls.
    const uuidResult = await previewMappedImport(testDefinition, context, {
      mapping: {
        model: "contact",
        columns: { "Full Name": "full_name", Email: "email", Company: "company" },
        relationLookup: { company: "name" },
      },
      rows: [{ "Full Name": "Ada", Email: "ada@acme.io", Company: existingUuid }],
      asOf: "2026-12-17",
    });
    expect(uuidResult.ok).toBe(true);
    expect(authorize).not.toHaveBeenCalledWith("company.list");

    // Non-text relationLookup field ("revenue" is number) rejected before querying.
    authorize.mockClear();
    const invalidLookup = await previewMappedImport(testDefinition, context, {
      mapping: {
        model: "contact",
        columns: { "Full Name": "full_name", Email: "email", Company: "company" },
        relationLookup: { company: "revenue" },
      },
      rows: [{ "Full Name": "Ada", Email: "ada@acme.io", Company: "Acme" }],
      asOf: "2026-12-17",
    });
    expect(invalidLookup.ok).toBe(false);
    expect(invalidLookup.transform.issues[0]?.code).toBe("invalid_relation_lookup");
    expect(authorize).not.toHaveBeenCalled();

    // Invalid asOf rejected before querying.
    await expect(
      previewMappedImport(testDefinition, context, {
        mapping: { model: "contact", columns: { Email: "email" } },
        rows: [{ Email: "ada@acme.io" }],
        asOf: "not-a-date",
      }),
    ).rejects.toBeInstanceOf(WorkSessionToolInputError);
    expect(authorize).not.toHaveBeenCalled();

    // Duplicate matchBy values throw WorkSessionToolInputError from prepareRecordImport.
    await expect(
      previewMappedImport(testDefinition, context, {
        mapping: {
          model: "contact",
          columns: { "Full Name": "full_name", Email: "email" },
          matchBy: "email",
        },
        rows: [
          { "Full Name": "Ada", Email: "dup@acme.io" },
          { "Full Name": "Grace", Email: "dup@acme.io" },
        ],
        asOf: "2026-12-17",
      }),
    ).rejects.toBeInstanceOf(WorkSessionToolInputError);
  });

  it("loads built dist/import/index.js and dist/import/server.js cleanly in native Node ESM", () => {
    const distDir = path.resolve(import.meta.dirname, "../dist");
    const indexJs = path.join(distDir, "import/index.js");
    const serverJs = path.join(distDir, "import/server.js");
    if (!existsSync(indexJs) || !existsSync(serverJs)) return;

    const output = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const shared = await import(${JSON.stringify(indexJs)});
         const server = await import(${JSON.stringify(serverJs)});
         console.log(JSON.stringify({
           readImportCsv: typeof shared.readImportCsv,
           suggestImportMapping: typeof shared.suggestImportMapping,
           applyImportMapping: typeof shared.applyImportMapping,
           prepareRecordImport: typeof server.prepareRecordImport,
           applyRecordImport: typeof server.applyRecordImport,
           previewMappedImport: typeof server.previewMappedImport,
           importRecords: typeof server.importRecords,
         }));`,
      ],
      { encoding: "utf8" },
    );
    expect(JSON.parse(output)).toEqual({
      readImportCsv: "function",
      suggestImportMapping: "function",
      applyImportMapping: "function",
      prepareRecordImport: "function",
      applyRecordImport: "function",
      previewMappedImport: "function",
      importRecords: "function",
    });
  });

  it("importRecords commits valid batches and pauses into needs_mapping on drift", async () => {
    const dbCall = vi.fn(async (op: string) => {
      if (op === "kernel_read_active_schema_revision") return { schema_revision_id: "11" };
      if (op === "kernel_validate_change_set_dry_run") return { id: 101 };
      if (op === "kernel_apply_writes" || op === "kernel_apply_change_set") return { id: 102 };
      return [];
    });
    const context: DataContext = {
      scope: { appId: "test", customerId: "acme" },
      authorize: vi.fn(async () => {}),
      transaction: async (fn) =>
        fn({
          actorId: "sync-bot",
          sourceKind: "human",
          call: dbCall,
        }),
    };

    const explicitReqId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const imported = await importRecords(testDefinition, context, {
      table: "contact",
      source: "stripe_customers",
      records: [{ Name: "Ada", Email: "ada@acme.io", IgnoredMeta: "x" }],
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email", IgnoredMeta: "" },
        matchBy: "email",
      },
      asOf: "2026-12-17",
      requestId: explicitReqId,
    });
    expect(imported).toMatchObject({
      status: "imported",
      mode: "mainline",
      table: "contact",
      source: "stripe_customers",
      count: 1,
      requestId: explicitReqId,
      schemaRevisionId: "11",
    });

    dbCall.mockClear();
    // A late new column identifies the affected row without disclosing any cells.
    const twelveRows = [
      ...Array.from({ length: 11 }, (_, idx) => ({
        Name: `User ${idx}`,
        Email: `u${idx}@acme.io`,
      })),
      { Name: "Ada", Email: "ada@acme.io", NewTier: { nested: "private-canary" } },
    ];
    const drifted = await importRecords(testDefinition, context, {
      table: "contact",
      source: "stripe_customers",
      records: twelveRows,
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
      },
      asOf: "2026-12-17",
    });
    expect(drifted.status).toBe("needs_mapping");
    if (drifted.status === "needs_mapping") {
      expect(drifted.unmappedColumns).toEqual(["NewTier"]);
      expect(drifted.rowNumbers).toEqual([12]);
      expect(drifted).not.toHaveProperty("mapping");
      expect(drifted).not.toHaveProperty("sampleRows");
      expect(JSON.stringify(drifted)).not.toMatch(/private-canary|acme.io|Ada/);
    }
    const invalid = await importRecords(testDefinition, context, {
      table: "deal",
      source: "sales",
      records: [{ Code: "17", Title: "Deal", Stage: "private-stage" }],
      mapping: {
        model: "deal",
        columns: { Code: "deal_code", Title: "title", Stage: "stage" },
        enumValues: { stage: { "private-mapping": "closed_won" } },
      },
    });
    expect(invalid).toMatchObject({
      status: "needs_mapping",
      rowNumbers: [1],
      issues: [{ code: "unresolved_enum", row: 1, column: "Stage" }],
    });
    expect(JSON.stringify(invalid)).not.toContain("private-");
    for (const mapping of [
      { model: "company", columns: { Name: "private-target" } },
      { model: "company", columns: { Name: "name" }, matchBy: "private-match" },
    ]) {
      const unknown = await importRecords(testDefinition, context, {
        table: "company",
        source: "sales",
        records: [{ Name: "private-person" }],
        mapping,
      });
      expect(unknown.status).toBe("needs_mapping");
      expect(JSON.stringify(unknown)).not.toContain("private-");
    }

    const boolDefinition = {
      ...testDefinition,
      models: [
        {
          ...companyModel,
          fields: [
            ...companyModel.fields,
            {
              id: "active",
              name: "Active",
              type: "bool" as const,
              required: false,
              readOnly: false,
            },
          ],
        },
      ],
    };
    const badFlag = await importRecords(boolDefinition, context, {
      table: "company",
      source: "sales",
      mapping: { model: "company", columns: { Name: "name", Active: "active" } },
      records: [
        { Name: "A", Active: "true" },
        { Name: "B", Active: "private-flag" },
      ],
    });
    expect(badFlag).toMatchObject({
      status: "needs_mapping",
      rowNumbers: [2],
      reasons: ["Row 2: active: use true or false."],
    });
    expect(JSON.stringify(badFlag)).not.toContain("private-flag");

    expect(dbCall).not.toHaveBeenCalledWith("kernel_apply_change_set", expect.anything());
    expect(IMPORT_MAPPING_CUE_MODEL).toContain('id: "import_mapping"');
    expect(INTEGRATION_MODELS_CUE_TEMPLATE).toContain('id: "sync_log"');
  });

  it("importRecords returns needs_mapping (instead of throwing) on missing/blank matchBy, missing required columns, retired matchBy, and row-level create errors", async () => {
    const dbCall = vi.fn(async (op: string) => {
      if (op === "kernel_read_active_schema_revision") return { schema_revision_id: "11" };
      if (op === "kernel_validate_change_set_dry_run") return { id: 101 };
      return [];
    });
    const context: DataContext = {
      scope: { appId: "test", customerId: "acme" },
      authorize: vi.fn(async () => {}),
      transaction: async (fn) =>
        fn({
          actorId: "sync-bot",
          sourceKind: "human",
          call: dbCall,
        }),
    };

    // 1. Mapped matchBy column completely disappears from batch.
    const missingMatch = await importRecords(testDefinition, context, {
      table: "contact",
      source: "stripe_customers",
      records: [{ Name: "Ada" }],
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
        matchBy: "email",
      },
      asOf: "2026-12-17",
    });
    expect(missingMatch.status).toBe("needs_mapping");
    if (missingMatch.status === "needs_mapping") {
      expect(missingMatch.reasons.some((r) => r.includes('Mapped match column "Email"'))).toBe(
        true,
      );
    }

    // 2. Row 12 has a blank matchBy cell — must return needs_mapping with the row number.
    const blankMatchRows = [
      ...Array.from({ length: 11 }, (_, idx) => ({
        Name: `User ${idx}`,
        Email: `u${idx}@acme.io`,
      })),
      { Name: "No Email User", Email: "   " },
    ];
    const blankMatch = await importRecords(testDefinition, context, {
      table: "contact",
      source: "stripe_customers",
      records: blankMatchRows,
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
        matchBy: "email",
      },
      asOf: "2026-12-17",
    });
    expect(blankMatch.status).toBe("needs_mapping");
    if (blankMatch.status === "needs_mapping") {
      expect(blankMatch.reasons.some((r) => r.includes("row(s) 12"))).toBe(true);
      expect(blankMatch.rowNumbers).toEqual([12]);
    }

    // 3. Mapped required column disappears from batch.
    const missingRequired = await importRecords(testDefinition, context, {
      table: "contact",
      source: "stripe_customers",
      records: [{ Email: "ada@acme.io" }],
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
      },
      asOf: "2026-12-17",
    });
    expect(missingRequired.status).toBe("needs_mapping");
    if (missingRequired.status === "needs_mapping") {
      expect(missingRequired.reasons.some((r) => r.includes('Mapped required column "Name"'))).toBe(
        true,
      );
    }

    // 4. matchBy field is no longer unique on the model.
    const nonUniqueMatch = await importRecords(testDefinition, context, {
      table: "contact",
      source: "stripe_customers",
      records: [{ Name: "Ada", Email: "ada@acme.io" }],
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
        matchBy: "full_name",
      },
      asOf: "2026-12-17",
    });
    expect(nonUniqueMatch.status).toBe("needs_mapping");
    if (nonUniqueMatch.status === "needs_mapping") {
      expect(nonUniqueMatch.reasons.some((r) => r.includes('Match field "full_name"'))).toBe(true);
    }

    // 5. Row-level missing required cell on create (row 12) caught from previewMappedImport -> needs_mapping.
    const blankRequiredRows = [
      ...Array.from({ length: 11 }, (_, idx) => ({
        Name: `User ${idx}`,
        Email: `u${idx}@acme.io`,
      })),
      { Name: "", Email: "blank-name@acme.io" },
    ];
    const blankRequired = await importRecords(testDefinition, context, {
      table: "contact",
      source: "stripe_customers",
      records: blankRequiredRows,
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
      },
      asOf: "2026-12-17",
    });
    expect(blankRequired.status).toBe("needs_mapping");
    if (blankRequired.status === "needs_mapping") {
      expect(blankRequired.reasons.length).toBeGreaterThan(0);
      expect(blankRequired.rowNumbers).toEqual([12]);
      expect(JSON.stringify(blankRequired)).not.toContain("blank-name");
    }

    // 6. Existing-record partial update via matchBy succeeds when a mapped required column is absent.
    const existingRecordId = "11111111-1111-4111-8111-111111111111";
    let version: string | undefined = "11111111-1111-4111-8111-111111111112";
    const partialDbCall = vi.fn(async (op: string) => {
      if (op === "kernel_read_active_schema_revision") return { schema_revision_id: "11" };
      if (op === "kernel_data_query")
        return [
          {
            record_id: existingRecordId,
            version_id: version,
            values: { email: { type: "text", value: "ada@acme.io" } },
          },
        ];
      if (op === "kernel_validate_change_set_dry_run") return { id: 101 };
      if (op === "kernel_apply_writes" || op === "kernel_apply_change_set") return { id: 103 };
      return [];
    });
    const partialContext: DataContext = {
      scope: { appId: "test", customerId: "acme" },
      authorize: vi.fn(async () => {}),
      transaction: async (fn) =>
        fn({
          actorId: "sync-bot",
          sourceKind: "human",
          call: partialDbCall,
        }),
    };
    const sendPartial = () =>
      importRecords(testDefinition, partialContext, {
        table: "contact",
        source: "stripe_customers",
        records: [{ Email: "ada@acme.io" }],
        mapping: {
          model: "contact",
          columns: { Name: "full_name", Email: "email" },
          matchBy: "email",
        },
        asOf: "2026-12-17",
      });
    expect(await sendPartial()).toMatchObject({
      status: "imported",
      count: 1,
    });

    version = undefined;
    await expect(sendPartial()).rejects.toThrow(/cannot read the record version/);

    // 7. Caller/programming errors (including non-serializable BigInt / circular rows) still throw upfront.
    await expect(
      importRecords(testDefinition, context, {
        table: "contact",
        source: "stripe_customers",
        records: [{ Name: "Ada" }],
        mapping: {
          model: "contact",
          columns: { Name: "full_name" },
          matchBy: 123 as unknown as string,
        },
        asOf: "2026-12-17",
      }),
    ).rejects.toThrow(/Invalid matchBy field/);

    await expect(
      importRecords(testDefinition, context, {
        table: "contact",
        source: "stripe_customers",
        records: [{ Name: 42n as unknown as string }],
        mapping: {
          model: "contact",
          columns: { Name: "full_name" },
        },
        asOf: "2026-12-17",
      }),
    ).rejects.toThrow(/JSON-serializable/);
  });

  it("supports dual-use and standalone effectiveStartColumn with blank fallback and invalid_effective_start", async () => {
    const datedDefinition = {
      ...testDefinition,
      models: [
        ...testDefinition.models.filter((m) => m.id !== "contact"),
        {
          ...contactModel,
          fields: [
            ...contactModel.fields,
            {
              id: "hired_on",
              name: "hired_on",
              label: "Hire Date",
              type: "date" as const,
              required: false,
              readOnly: false,
            },
          ],
        },
      ],
    };
    const model = datedDefinition.models.find((m) => m.id === "contact")!;

    // Dual-use: `hire_date` populates both `hired_on` field and per-row `effectiveStart`.
    const dual = applyImportMapping({
      model,
      models: datedDefinition.models,
      mapping: {
        model: "contact",
        columns: { Name: "full_name", hire_date: "hired_on" },
        effectiveStartColumn: "hire_date",
      },
      rows: [
        { Name: "Ada", hire_date: "2024-03-15" },
        { Name: "Ben", hire_date: "" },
        { Name: "Cal", hire_date: "2024-02-30" },
      ],
    });
    expect(dual.issues).toEqual([
      expect.objectContaining({
        code: "invalid_effective_start",
        row: 3,
        column: "hire_date",
        fieldId: "$effectiveStart",
      }),
    ]);
    expect(dual.rows).toEqual([
      { values: { full_name: "Ada", hired_on: "2024-03-15" }, effectiveStart: "2024-03-15" },
      { values: { full_name: "Ben" } },
      { values: { full_name: "Cal", hired_on: "2024-02-30" } },
    ]);

    // Standalone effectiveStartColumn does not trigger strictHeaders drift in importRecords.
    const dbCall = vi.fn(async (op: string, _payload?: unknown) => {
      if (op === "kernel_read_active_schema_revision") return { schema_revision_id: "11" };
      if (op === "kernel_validate_change_set_dry_run") return { id: 201 };
      if (op === "kernel_apply_change_set") return { id: 202 };
      return [];
    });
    const ctx: DataContext = {
      scope: { appId: "test", customerId: "acme" },
      authorize: vi.fn(async () => {}),
      transaction: async (fn) => fn({ actorId: "sync-bot", sourceKind: "human", call: dbCall }),
    };
    const standalone = await importRecords(datedDefinition, ctx, {
      table: "contact",
      source: "hr_export",
      asOf: "2026-12-25",
      strictHeaders: true,
      records: [
        { Name: "Ada", Email: "ada@acme.io", effective_date: "2024-03-15" },
        { Name: "Ben", Email: "ben@acme.io", effective_date: "" },
      ],
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
        effectiveStartColumn: "effective_date",
      },
    });
    expect(standalone).toMatchObject({ status: "imported", count: 2 });
    const dryRunWrites = dbCall.mock.calls.find(
      ([op]) => op === "kernel_validate_change_set_dry_run",
    )?.[1] as { writes: { effective_start: string }[] };
    expect(dryRunWrites.writes.map((w) => w.effective_start)).toEqual(["2024-03-15", "2026-12-25"]);

    const badDate = await importRecords(datedDefinition, ctx, {
      table: "contact",
      source: "hr_export",
      asOf: "2026-12-25",
      records: [{ Name: "Ada", Email: "ada@acme.io", effective_date: "2024-02-30" }],
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
        effectiveStartColumn: "effective_date",
      },
    });
    expect(badDate).toMatchObject({
      status: "needs_mapping",
      rowNumbers: [1],
      issues: [
        {
          code: "invalid_effective_start",
          row: 1,
          column: "effective_date",
          fieldId: "$effectiveStart",
        },
      ],
    });

    for (const badValue of [[], [null], ["2024-03-15"]] as unknown[]) {
      const noWriteCall = vi.fn(async () => []);
      const noWriteCtx: DataContext = {
        scope: { appId: "test", customerId: "acme" },
        authorize: vi.fn(async () => {}),
        transaction: async (fn) =>
          fn({ actorId: "sync-bot", sourceKind: "human", call: noWriteCall }),
      };
      const arrayDate = await importRecords(datedDefinition, noWriteCtx, {
        table: "contact",
        source: "hr_export",
        asOf: "2026-12-25",
        records: [{ Name: "Ada", Email: "ada@acme.io", effective_date: badValue }],
        mapping: {
          model: "contact",
          columns: { Name: "full_name", Email: "email" },
          effectiveStartColumn: "effective_date",
        },
      });
      expect(arrayDate).toMatchObject({
        status: "needs_mapping",
        rowNumbers: [1],
        issues: [
          {
            code: "invalid_effective_start",
            row: 1,
            column: "effective_date",
            fieldId: "$effectiveStart",
          },
        ],
      });
      expect(noWriteCall).not.toHaveBeenCalled();
    }
  });

  it("rejects a configured effectiveStartColumn absent from every source row", async () => {
    const missing = applyImportMapping({
      model: contactModel,
      models: testDefinition.models,
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
        effectiveStartColumn: "missing_col",
      },
      rows: [{ Name: "Ada", Email: "ada@acme.io" }],
    });
    expect(missing.rows).toEqual([]);
    expect(missing.issues).toEqual([
      expect.objectContaining({
        code: "invalid_effective_start",
        column: "missing_col",
        fieldId: "$effectiveStart",
      }),
    ]);

    const dbCall = vi.fn(async () => []);
    const ctx: DataContext = {
      scope: { appId: "test", customerId: "acme" },
      authorize: vi.fn(async () => {}),
      transaction: async (fn) => fn({ actorId: "sync-bot", sourceKind: "human", call: dbCall }),
    };
    const result = await importRecords(testDefinition, ctx, {
      table: "contact",
      source: "hr_export",
      asOf: "2026-12-25",
      records: [{ Name: "Ada", Email: "ada@acme.io" }],
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
        effectiveStartColumn: "missing_col",
      },
    });
    expect(result.status).toBe("needs_mapping");
    if (result.status === "needs_mapping") {
      expect(result.reasons.some((reason) => reason.includes("missing_col"))).toBe(true);
    }
    expect(dbCall).not.toHaveBeenCalled();

    // previewMappedImport with matchBy + populated relation + missing effectiveStartColumn
    // returns the issue before authorize() or any DB query.
    const authorize = vi.fn(async () => {});
    const guardedCtx: DataContext = {
      scope: { appId: "test", customerId: "acme" },
      authorize,
      transaction: async (fn) => fn({ actorId: "sync-bot", sourceKind: "human", call: dbCall }),
    };
    const preview = await previewMappedImport(testDefinition, guardedCtx, {
      asOf: "2026-12-25",
      mode: "draft",
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email", Company: "company" },
        relationLookup: { company: "name" },
        matchBy: "email",
        effectiveStartColumn: "missing_col",
      },
      rows: [{ Name: "Ada", Email: "ada@acme.io", Company: "Acme" }],
    });
    expect(preview.ok).toBe(false);
    if (!preview.ok) {
      expect(preview.transform.issues).toEqual([
        expect.objectContaining({
          code: "invalid_effective_start",
          column: "missing_col",
          fieldId: "$effectiveStart",
        }),
      ]);
    }
    expect(authorize).not.toHaveBeenCalled();
    expect(dbCall).not.toHaveBeenCalled();

    // Year zero is valid in JS Date but rejected by PostgreSQL date.
    const yearZero = applyImportMapping({
      model: contactModel,
      models: testDefinition.models,
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
        effectiveStartColumn: "effective_date",
      },
      rows: [{ Name: "Ada", Email: "ada@acme.io", effective_date: "0000-01-01" }],
    });
    expect(yearZero.issues).toEqual([
      expect.objectContaining({
        code: "invalid_effective_start",
        row: 1,
        column: "effective_date",
        fieldId: "$effectiveStart",
      }),
    ]);

    const yearZeroImport = await importRecords(testDefinition, guardedCtx, {
      table: "contact",
      source: "hr_export",
      asOf: "2026-12-25",
      records: [{ Name: "Ada", Email: "ada@acme.io", effective_date: "0000-01-01" }],
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email" },
        effectiveStartColumn: "effective_date",
      },
    });
    expect(yearZeroImport).toMatchObject({
      status: "needs_mapping",
      rowNumbers: [1],
      issues: [expect.objectContaining({ code: "invalid_effective_start", row: 1 })],
    });

    await expect(
      previewMappedImport(testDefinition, guardedCtx, {
        asOf: "0000-01-01",
        mode: "draft",
        mapping: { model: "contact", columns: { Name: "full_name", Email: "email" } },
        rows: [{ Name: "Ada", Email: "ada@acme.io" }],
      }),
    ).rejects.toThrow(/valid effective date/i);

    // Invalid effectiveStart on a row with a unique relation matchBy preserves the date issue
    // instead of throwing a missing-match-key error.
    const uniqueRelationDef = {
      ...testDefinition,
      models: testDefinition.models.map((m) =>
        m.id === "contact"
          ? {
              ...m,
              fields: m.fields.map((f) => (f.id === "company" ? { ...f, is_unique: true } : f)),
            }
          : m,
      ),
    };
    const relDateIssue = await previewMappedImport(uniqueRelationDef, guardedCtx, {
      asOf: "2026-12-25",
      mode: "draft",
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email", Company: "company" },
        relationLookup: { company: "name" },
        matchBy: "company",
        effectiveStartColumn: "effective_date",
      },
      rows: [
        {
          Name: "Ada",
          Email: "ada@acme.io",
          Company: "Acme",
          effective_date: "2024-02-30",
        },
      ],
    });
    expect(relDateIssue.ok).toBe(false);
    if (!relDateIssue.ok) {
      expect(relDateIssue.transform.issues).toEqual([
        expect.objectContaining({
          code: "invalid_effective_start",
          row: 1,
          column: "effective_date",
          fieldId: "$effectiveStart",
        }),
      ]);
    }

    // Duplicate literal relation UUIDs are still rejected even when another row has an invalid date,
    // and the original 1-based row number is preserved.
    const dupUuid = "11111111-1111-4111-8111-111111111111";
    await expect(
      previewMappedImport(uniqueRelationDef, guardedCtx, {
        asOf: "2026-12-25",
        mode: "draft",
        mapping: {
          model: "contact",
          columns: { Name: "full_name", Email: "email", Company: "company" },
          relationLookup: { company: "name" },
          matchBy: "company",
          effectiveStartColumn: "effective_date",
        },
        rows: [
          { Name: "BadDate", Email: "bad@acme.io", Company: "Acme", effective_date: "2024-02-30" },
          { Name: "Ada", Email: "ada@acme.io", Company: dupUuid, effective_date: "2024-03-15" },
          { Name: "Ben", Email: "ben@acme.io", Company: dupUuid, effective_date: "2025-07-01" },
        ],
      }),
    ).rejects.toThrow(/^Row 3: duplicate Company value/i);
  });

  it("keeps date-scoped resolvedLabelsByDate entries when a relation target is renamed across dates", async () => {
    const companyUuid = "11111111-1111-4111-8111-111111111111";
    const dbCall = vi.fn(async (op: string, payload?: unknown) => {
      if (op === "kernel_read_active_schema_revision") return { schema_revision_id: "15" };
      if (op === "kernel_validate_change_set_dry_run") return { id: 301 };
      if (op === "kernel_data_query") {
        const query = payload as {
          model_id: string;
          as_of: string;
          where: { field: string; op: string; value: unknown }[];
        };
        if (query.model_id === "company" && query.where[0]?.field === "name") {
          const val = query.where[0].value;
          if (query.as_of === "2024-03-15" && val === "Old Sales") {
            return [{ record_id: companyUuid }];
          }
          if (query.as_of === "2025-07-01" && val === "Revenue Ops") {
            return [{ record_id: companyUuid }];
          }
        }
        return [];
      }
      return [];
    });
    const ctx: DataContext = {
      scope: { appId: "test", customerId: "acme" },
      authorize: vi.fn(async () => {}),
      transaction: async (fn) => fn({ actorId: "sync-bot", sourceKind: "human", call: dbCall }),
    };

    const preview = await previewMappedImport(testDefinition, ctx, {
      asOf: "2026-12-25",
      mode: "draft",
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email", Company: "company" },
        relationLookup: { company: "name" },
        effectiveStartColumn: "effective_date",
      },
      rows: [
        {
          Name: "Ada",
          Email: "ada@acme.io",
          Company: "Old Sales",
          effective_date: "2024-03-15",
        },
        {
          Name: "Ben",
          Email: "ben@acme.io",
          Company: "Revenue Ops",
          effective_date: "2025-07-01",
        },
      ],
    });

    expect(preview.ok).toBe(true);
    if (preview.ok) {
      expect(preview.resolvedLabelsByDate).toEqual({
        "2024-03-15": { company: { [companyUuid]: "Old Sales" } },
        "2025-07-01": { company: { [companyUuid]: "Revenue Ops" } },
      });
    }

    // applyImportMapping never falls back to flat resolvedRelations when resolvedRelationsByDate is supplied.
    const flatFallback = applyImportMapping({
      model: contactModel,
      models: testDefinition.models,
      asOf: "2026-12-25",
      mapping: {
        model: "contact",
        columns: { Name: "full_name", Email: "email", Company: "company" },
        relationLookup: { company: "name" },
        effectiveStartColumn: "effective_date",
      },
      rows: [
        {
          Name: "Ada",
          Email: "ada@acme.io",
          Company: "Acme",
          effective_date: "2024-03-15",
        },
      ],
      resolvedRelations: new Map([
        ["company", new Map([["name", new Map([["Acme", companyUuid]])]])],
      ]),
      resolvedRelationsByDate: new Map([
        [
          "2025-07-01",
          new Map([["company", new Map([["name", new Map([["Acme", companyUuid]])]])]]),
        ],
      ]),
    });
    expect(flatFallback.issues).toEqual([
      expect.objectContaining({
        code: "unresolved_relation",
        row: 1,
        column: "Company",
        fieldId: "company",
      }),
    ]);
  });
});
