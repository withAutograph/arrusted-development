import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { DataContext, DataDefinition, DataModel } from "../../../generated-app-runtime/data";
import {
  IMPORT_MAPPING_CUE_MODEL,
  IMPORT_MAPPING_MODEL_ID,
  applyImportMapping,
  autoSuggestImportMapping,
  fingerprintHeaders,
  formatAgentImportHandoff,
  normalizeRelationLookupKey,
  profileImportCsv,
  readImportCsv,
  scopedMappingKey,
  validateImportMapping,
  type ImportMapping,
} from "../src/import/index";
import {
  WorkSessionToolInputError,
  buildRelationLookupIndex,
  loadSavedImportMappings,
  previewMappedImport,
  saveImportMapping,
} from "../src/import/server";

const companyModel: DataModel = {
  id: "company",
  name: "Company",
  display_field_id: "name",
  fields: [
    {
      id: "name",
      name: "name",
      label: "Company Name",
      type: "text",
      required: true,
      readOnly: false,
    },
    {
      id: "domain",
      name: "domain",
      label: "Domain",
      type: "text",
      is_unique: true,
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
      type: "email",
      is_unique: true,
      required: true,
      readOnly: false,
    },
    {
      id: "active",
      name: "active",
      label: "Active",
      type: "bool",
      required: false,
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
        { id: "prospecting", label: "Prospecting" },
        { id: "negotiation", label: "Negotiation" },
        { id: "closed_won", label: "Closed Won" },
        { id: "closed_lost", label: "Closed Lost" },
      ],
    },
    {
      id: "amount",
      name: "amount",
      label: "Amount",
      type: "int",
      required: false,
      readOnly: false,
    },
  ],
  relations: [],
};

const importMappingModel: DataModel = {
  id: IMPORT_MAPPING_MODEL_ID,
  name: "Import Mappings",
  display_field_id: "name",
  fields: [
    { id: "name", name: "name", label: "Name", type: "text", required: true, readOnly: false },
    {
      id: "target_model",
      name: "target_model",
      label: "Target Model",
      type: "text",
      required: true,
      readOnly: false,
    },
    {
      id: "mapping_key",
      name: "mapping_key",
      label: "Mapping Key",
      type: "text",
      is_unique: true,
      required: true,
      readOnly: false,
    },
    {
      id: "mapping_json",
      name: "mapping_json",
      label: "Mapping JSON",
      type: "json",
      required: true,
      readOnly: false,
    },
  ],
  relations: [],
};

const allModels: DataModel[] = [companyModel, contactModel, dealModel, importMappingModel];

const testDefinition: DataDefinition = {
  schemaVersion: 1,
  models: allModels,
} as unknown as DataDefinition;

describe("arrusted/import deterministic mapping engine", () => {
  it("Fixture 1 (clean create): auto-maps varied CSV headers, coerces booleans, and suggests is_unique matchBy", () => {
    const csv = [
      "Full Name,Email Address,Active,Unmapped Notes",
      "Ada Lovelace,ada@analytical.io,yes,VIP",
      "Grace Hopper,grace@navy.mil,false,",
    ].join("\n");

    const { parsed, profile, headerFingerprint } = profileImportCsv(csv);
    expect(parsed.headers).toEqual(["Full Name", "Email Address", "Active", "Unmapped Notes"]);
    expect(profile.rowCount).toBe(2);
    expect(headerFingerprint).toBe(
      fingerprintHeaders(["Unmapped Notes", "Active", "Email Address", "Full Name"]),
    );

    const suggestion = autoSuggestImportMapping({
      model: contactModel,
      models: allModels,
      headers: parsed.headers,
      sampleRows: parsed.rows,
    });

    expect(suggestion.matchedSavedMapping).toBeNull();
    expect(suggestion.mapping.columns).toEqual({
      "Full Name": "full_name",
      "Email Address": "email",
      Active: "active",
      "Unmapped Notes": "",
    });
    expect(suggestion.mapping.matchBy).toBe("email");

    const transformed = applyImportMapping({
      model: contactModel,
      rows: parsed.rows,
      mapping: suggestion.mapping,
      models: allModels,
    });
    expect(transformed.issues).toEqual([]);
    expect(transformed.skippedColumns).toEqual(["Unmapped Notes"]);
    expect(transformed.rows).toEqual([
      { values: { full_name: "Ada Lovelace", email: "ada@analytical.io", active: true } },
      { values: { full_name: "Grace Hopper", email: "grace@navy.mil", active: false } },
    ]);
  });

  it("Fixture 2 (is_unique upsert + enum remapping + saved-mapping fingerprint recall)", () => {
    const csv = [
      "Deal Code,Title,Stage,Amount",
      "DL-101,Enterprise Expansion,Closed Won,120000",
      "DL-102,Q3 Renewal,In Progress,45000",
    ].join("\n");

    const parsed = readImportCsv(csv);
    const firstSuggestion = autoSuggestImportMapping({
      model: dealModel,
      models: allModels,
      headers: parsed.headers,
      sampleRows: parsed.rows,
    });

    // "Closed Won" auto-matches option "closed_won", while "In Progress" needs human mapping.
    expect(firstSuggestion.mapping.enumValues?.stage).toEqual({ "Closed Won": "closed_won" });
    expect(firstSuggestion.unresolvedEnums).toEqual({ stage: ["In Progress"] });
    expect(firstSuggestion.mapping.matchBy).toBe("deal_code");

    // Before mapping "In Progress", transform reports an explicit unresolved_enum issue.
    const beforeFix = applyImportMapping({
      model: dealModel,
      rows: parsed.rows,
      mapping: firstSuggestion.mapping,
      models: allModels,
    });
    expect(beforeFix.issues).toHaveLength(1);
    expect(beforeFix.issues[0]?.code).toBe("unresolved_enum");
    expect(beforeFix.unresolvedEnums).toEqual({ stage: ["In Progress"] });

    // Once mapped and saved, a repeat upload with the same headers recalls the saved mapping in 1 click.
    const savedMapping: ImportMapping = {
      ...firstSuggestion.mapping,
      name: "CRM Deals Export",
      enumValues: {
        stage: {
          "Closed Won": "closed_won",
          "In Progress": "negotiation",
        },
      },
    };
    const recalled = autoSuggestImportMapping({
      model: dealModel,
      models: allModels,
      headers: parsed.headers,
      sampleRows: parsed.rows,
      savedMappings: [savedMapping],
    });
    expect(recalled.matchedSavedMapping?.name).toBe("CRM Deals Export");
    expect(recalled.unresolvedEnums).toEqual({});

    const transformed = applyImportMapping({
      model: dealModel,
      rows: parsed.rows,
      mapping: recalled.mapping,
      models: allModels,
    });
    expect(transformed.issues).toEqual([]);
    expect(transformed.rows).toEqual([
      {
        values: {
          deal_code: "DL-101",
          title: "Enterprise Expansion",
          stage: "closed_won",
          amount: "120000",
        },
      },
      {
        values: { deal_code: "DL-102", title: "Q3 Renewal", stage: "negotiation", amount: "45000" },
      },
    ]);
  });

  it("Fixture 3 (relation lookup by name + missing & ambiguous relation diagnostics)", () => {
    const csv = [
      "Full Name,Email,Company Name",
      "Ada Lovelace,ada@acme.io,Acme Corp",
      "Alan Turing,alan@unknown.io,Missing Co",
      "Grace Hopper,grace@dup.io,Duplicate Inc",
    ].join("\n");

    const parsed = readImportCsv(csv);
    const suggestion = autoSuggestImportMapping({
      model: contactModel,
      models: allModels,
      headers: parsed.headers,
      sampleRows: parsed.rows,
    });

    expect(suggestion.mapping.columns["Company Name"]).toBe("company");
    expect(suggestion.mapping.relationLookup?.company).toBe("name");
    expect(suggestion.relationFieldsNeedingLookup).toEqual(["company"]);

    const acmeUuid = "11111111-1111-4111-8111-111111111111";
    const relationIndex = new Map([
      [
        "company",
        new Map([
          [
            "name",
            new Map<string, string | "ambiguous">([
              ["acme corp", acmeUuid],
              ["duplicate inc", "ambiguous"],
            ]),
          ],
        ]),
      ],
    ]);

    const transformed = applyImportMapping({
      model: contactModel,
      rows: parsed.rows,
      mapping: suggestion.mapping,
      models: allModels,
      relationIndex,
    });

    expect(transformed.rows[0]?.values.company).toBe(acmeUuid);
    expect(transformed.issues.map((i) => i.code)).toEqual([
      "unresolved_relation",
      "ambiguous_relation",
    ]);
    expect(transformed.unresolvedRelations).toEqual({
      company: ["Missing Co", "Duplicate Inc"],
    });
  });

  it("validates duplicate targets and invalid matchBy, and formats agent handoff prompts", () => {
    const issues = validateImportMapping(
      contactModel,
      {
        version: 1,
        model: "contact",
        columns: { A: "full_name", B: "full_name" },
        matchBy: "full_name",
      },
      { headers: ["A", "B"], models: allModels },
    );
    expect(issues.map((i) => i.code)).toEqual(["duplicate_target", "invalid_match_by"]);

    const prompt = formatAgentImportHandoff({
      model: dealModel,
      fileName: "q4-pivoted.csv",
      headers: ["Deal", "Jan 2026", "Feb 2026"],
      sampleRows: [{ Deal: "Acme", "Jan 2026": "1000", "Feb 2026": "2000" }],
    });
    expect(prompt).toContain('"q4-pivoted.csv"');
    expect(prompt).toContain("deal_code");
    expect(prompt).toContain("options: prospecting|negotiation|closed_won|closed_lost");
    expect(IMPORT_MAPPING_CUE_MODEL).toContain('id:    "import_mapping"');
    expect(IMPORT_MAPPING_CUE_MODEL).toContain('kind:  "entity"');
    expect(IMPORT_MAPPING_CUE_MODEL).toContain('id: "mapping_key"');
    expect(scopedMappingKey("contact", "v1:email|name")).not.toBe(
      scopedMappingKey("deal", "v1:email|name"),
    );
  });

  it("preserves absent matchBy and restores case/whitespace-shifted headers when recalling a saved mapping (F3, F4)", () => {
    const saved: ImportMapping = {
      version: 1,
      model: "contact",
      name: "Create-only Contacts",
      headerFingerprint: fingerprintHeaders(["Full Name", "Email"]),
      columns: { "Full Name": "full_name", Email: "email" },
      // Explicitly omitted matchBy -> "Always create new records"
    };
    const recalled = autoSuggestImportMapping({
      model: contactModel,
      models: allModels,
      headers: ["FULL  NAME", "email"],
      sampleRows: [{ "FULL  NAME": "Ada", email: "ada@example.com" }],
      savedMappings: [saved],
    });
    expect(recalled.matchedSavedMapping?.name).toBe("Create-only Contacts");
    expect(recalled.mapping.columns).toEqual({
      "FULL  NAME": "full_name",
      email: "email",
    });
    expect(recalled.mapping.matchBy).toBeUndefined();
  });

  it("preserves numeric signs and email punctuation in relation lookup keys (F2)", () => {
    expect(normalizeRelationLookupKey("int", "-12")).not.toBe(
      normalizeRelationLookupKey("int", "12"),
    );
    expect(normalizeRelationLookupKey("number", "1.5")).not.toBe(
      normalizeRelationLookupKey("number", "15"),
    );
    expect(normalizeRelationLookupKey("email", "a.b@example.com")).not.toBe(
      normalizeRelationLookupKey("email", "ab@example.com"),
    );
    expect(normalizeRelationLookupKey("email", "Ada@Example.COM")).toBe("ada@example.com");
    // URL paths/queries are case-sensitive (F6).
    expect(normalizeRelationLookupKey("url", "https://example.com/Account/A")).not.toBe(
      normalizeRelationLookupKey("url", "https://example.com/Account/a"),
    );
  });

  it("prefers exact enum labels and refuses ambiguous normalized enum matches (F7)", () => {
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
            { id: "cpp", label: "C++" },
            { id: "csharp", label: "C#" },
          ],
        },
      ],
      relations: [],
    };
    const suggestion = autoSuggestImportMapping({
      model: langModel,
      headers: ["Language"],
      sampleRows: [{ Language: "C++" }, { Language: "C#" }, { Language: "C" }],
    });
    expect(suggestion.mapping.enumValues?.lang).toEqual({
      "C++": "cpp",
      "C#": "csharp",
    });
    // "C" normalizes to "c", which collides with both "C++" and "C#", so it must stay unresolved.
    expect(suggestion.unresolvedEnums).toEqual({ lang: ["C"] });
  });
});

describe("arrusted/import/server helpers", () => {
  it("builds relation lookup index via DataContext and runs previewMappedImport", async () => {
    const acmeUuid = "11111111-1111-4111-8111-111111111111";
    const authorize = vi.fn(async () => {});
    const dbCall = vi.fn(async (op: string, payload: Record<string, unknown>) => {
      if (op === "kernel_data_query") {
        expect(Number(payload.limit)).toBeLessThanOrEqual(100);
      }
      if (op === "kernel_data_query" && payload.model_id === "company") {
        return [{ record_id: acmeUuid, values: { name: { type: "text", value: "Acme Corp" } } }];
      }
      if (op === "kernel_read_active_schema_revision") {
        return { schema_revision_id: "7" };
      }
      if (op === "kernel_data_query" && payload.model_id === "contact") {
        return [];
      }
      if (op === "kernel_validate_change_set_dry_run") {
        return { id: 42 };
      }
      return [];
    });
    const context: DataContext = {
      authorize,
      transaction: async <T>(
        fn: (db: { actorId: string; sourceKind: string; call: typeof dbCall }) => Promise<T>,
      ) => fn({ actorId: "user-1", sourceKind: "human", call: dbCall }),
    } as unknown as DataContext;

    const mapping: ImportMapping = {
      version: 1,
      model: "contact",
      columns: { "Full Name": "full_name", Email: "email", Company: "company" },
      relationLookup: { company: "name" },
      matchBy: "email",
    };

    const index = await buildRelationLookupIndex(testDefinition, context, {
      model: contactModel,
      mapping,
      asOf: "2026-12-17",
    });
    expect(authorize).toHaveBeenCalledWith("company.read");
    expect(index.get("company")?.get("name")?.get("acme corp")).toBe(acmeUuid);

    const previewResult = await previewMappedImport(testDefinition, context, {
      mapping,
      rows: [{ "Full Name": "Ada Lovelace", Email: "ada@acme.io", Company: "Acme Corp" }],
      asOf: "2026-12-17",
      requestId: "12345678-1234-4123-8123-1234567890ab",
    });
    expect(previewResult.ok).toBe(true);
    if (previewResult.ok) {
      expect(previewResult.preview.changeSetId).toBe(42);
      expect(previewResult.preview.input.rows[0]?.values.company).toBe(acmeUuid);
    }
  });

  it("loads and saves ImportMapping records when import_mapping table is declared", async () => {
    const saved: ImportMapping = {
      version: 1,
      model: "deal",
      name: "Stripe Deals",
      headerFingerprint: "v1:deal code|stage|title",
      columns: { "Deal Code": "deal_code", Title: "title", Stage: "stage" },
      matchBy: "deal_code",
    };

    const dbCall = vi.fn(async (op: string, payload: Record<string, unknown>) => {
      if (op === "kernel_data_query" && payload.model_id === IMPORT_MAPPING_MODEL_ID) {
        return [
          {
            record_id: "22222222-2222-4222-8222-222222222222",
            values: { mapping_json: { type: "json", value: saved } },
          },
        ];
      }
      if (op === "kernel_read_active_schema_revision") return { schema_revision_id: "9" };
      if (op === "kernel_validate_change_set_dry_run") return { id: 100 };
      if (op === "kernel_apply_change_set") return { id: 101 };
      return [];
    });
    const context: DataContext = {
      authorize: vi.fn(async () => {}),
      transaction: async <T>(
        fn: (db: { actorId: string; sourceKind: string; call: typeof dbCall }) => Promise<T>,
      ) => fn({ actorId: "user-1", sourceKind: "human", call: dbCall }),
    } as unknown as DataContext;

    const loaded = await loadSavedImportMappings(testDefinition, context, {
      modelId: "deal",
      asOf: "2026-12-17",
    });
    expect(loaded).toEqual([saved]);

    const writeResult = await saveImportMapping(testDefinition, context, {
      mapping: saved,
      asOf: "2026-12-17",
      requestId: "12345678-1234-4123-8123-1234567890cd",
    });
    expect(writeResult.changeSetId).toBe(101);
  });

  it("validates mapping before querying relations and wraps prepareRecordImport errors", async () => {
    const authorize = vi.fn(async () => {});
    const context: DataContext = {
      authorize,
      transaction: vi.fn(),
    } as unknown as DataContext;

    const badLookup = await previewMappedImport(testDefinition, context, {
      mapping: {
        version: 1,
        model: "contact",
        columns: { Email: "email", Company: "company" },
        relationLookup: { company: "nonexistent_field" },
      },
      rows: [{ Email: "ada@acme.io", Company: "Acme Corp" }],
      asOf: "2026-12-17",
      requestId: "12345678-1234-4123-8123-1234567890ef",
    });
    expect(badLookup.ok).toBe(false);
    expect(authorize).not.toHaveBeenCalled();

    await expect(
      previewMappedImport(testDefinition, context, {
        mapping: {
          version: 1,
          model: "contact",
          columns: { "Full Name": "full_name", Email: "email" },
          matchBy: "email",
        },
        rows: [
          { "Full Name": "Ada", Email: "dup@acme.io" },
          { "Full Name": "Grace", Email: "dup@acme.io" },
        ],
        asOf: "2026-12-17",
        requestId: "12345678-1234-4123-8123-1234567890fe",
      }),
    ).rejects.toBeInstanceOf(WorkSessionToolInputError);
  });

  it("fails closed when target relation table exceeds lookup cap so overflow cannot hide ambiguity (F1, F5)", async () => {
    const allCompanies = [
      {
        record_id: "11111111-1111-4111-8111-111111111111",
        values: { name: { type: "text", value: "Acme Corp" } },
      },
      {
        record_id: "22222222-2222-4222-8222-222222222222",
        values: { name: { type: "text", value: "Beta LLC" } },
      },
      // Second "Acme Corp" sits beyond limitPerTarget=2
      {
        record_id: "33333333-3333-4333-8333-333333333333",
        values: { name: { type: "text", value: "Acme Corp" } },
      },
    ];
    const dbCall = vi.fn(async (op: string, payload: Record<string, unknown>) => {
      if (op === "kernel_data_query" && payload.model_id === "company") {
        const offset = Number(payload.offset ?? 0);
        const limit = Number(payload.limit ?? 100);
        return allCompanies.slice(offset, offset + limit);
      }
      return [];
    });
    const context: DataContext = {
      authorize: vi.fn(async () => {}),
      transaction: async <T>(
        fn: (db: { actorId: string; sourceKind: string; call: typeof dbCall }) => Promise<T>,
      ) => fn({ actorId: "user-1", sourceKind: "human", call: dbCall }),
    } as unknown as DataContext;

    await expect(
      buildRelationLookupIndex(testDefinition, context, {
        model: contactModel,
        mapping: {
          version: 1,
          model: "contact",
          columns: { Email: "email", Company: "company" },
          relationLookup: { company: "name" },
        },
        asOf: "2026-12-17",
        limitPerTarget: 2,
      }),
    ).rejects.toThrow(/more than 2 records/u);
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
           autoSuggestImportMapping: typeof shared.autoSuggestImportMapping,
           applyImportMapping: typeof shared.applyImportMapping,
           prepareRecordImport: typeof server.prepareRecordImport,
           applyRecordImport: typeof server.applyRecordImport,
           previewMappedImport: typeof server.previewMappedImport,
         }));`,
      ],
      { encoding: "utf8" },
    );
    expect(JSON.parse(output)).toEqual({
      readImportCsv: "function",
      autoSuggestImportMapping: "function",
      applyImportMapping: "function",
      prepareRecordImport: "function",
      applyRecordImport: "function",
      previewMappedImport: "function",
    });
  });
});
