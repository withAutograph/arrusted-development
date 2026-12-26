import { describe, expect, test } from "vitest";
import { mapImportCsv, readImportCsv } from "../import/csv";
import {
  canonicalDatetimeKey,
  canonicalNumericKey,
  normalizePlainDecimal,
} from "../import/matches";
import { applyRecordImport, prepareRecordImport } from "../records";
import { definition, fakeContext } from "./fixture";

const version = "00000000-0000-4000-8000-000000000123";
const input = {
  model: "Item",
  asOf: "2026-11-19",
  requestId: "01234567-0123-4012-8012-012345678901",
  rows: [{ values: { Owner: "Jane", Score: "12", Stage: "Planned" } }],
};
const uniqueDefinition = {
  ...definition,
  models: [
    {
      ...definition.models[0],
      fields: [
        ...definition.models[0].fields,
        {
          id: "code",
          name: "code",
          label: "Code",
          type: "text" as const,
          required: false,
          readOnly: false,
          is_unique: true,
        },
      ],
    },
  ],
};

describe("record entry and mapped CSV use the ordinary write contract", () => {
  test("updates require a reviewed version and creates cannot carry one", async () => {
    const fake = fakeContext(() => {
      throw new Error("must not query at save");
    });
    const row = input.rows[0]!;
    await expect(
      applyRecordImport(definition, fake.context, {
        ...input,
        rows: [{ ...row, recordId: input.requestId }],
      }),
    ).rejects.toThrow(/ifVersion/);
    expect(() =>
      prepareRecordImport(definition, { ...input, rows: [{ ...row, ifVersion: version }] }),
    ).toThrow(/ifVersion/);
    expect(() =>
      prepareRecordImport(definition, {
        ...input,
        rows: [{ ...row, recordId: input.requestId, ifVersion: "bad" }],
      }),
    ).toThrow(/ifVersion/);
  });

  test("typed fields, aliases and stable record IDs", () => {
    const first = prepareRecordImport(definition, input);
    expect(first.writes).toEqual(prepareRecordImport(definition, input).writes);
    expect(first.writes[0]?.values).toEqual({
      owner: { type: "text", value: "Jane" },
      score: { type: "number", value: "12" },
      stage: { type: "enum", value: "draft" },
    });
    expect(
      prepareRecordImport(definition, { ...input, requestId: "a-new-request-key-1234" }).writes[0]
        ?.new_record_id,
    ).not.toEqual(first.writes[0]?.new_record_id);
  });
  test("quoted CSV, mapping and is_unique matchBy resolve existing record_id updates vs new_record_id creates", async () => {
    const rows = mapImportCsv('key,person,points\r\nrow-1,"Jane, Doe",12\r\nrow-2,Joe,\r\n', {
      key: "code",
      person: "owner",
      points: "score",
    });
    const prepared = prepareRecordImport(uniqueDefinition, { ...input, matchBy: "Code", rows });
    expect(prepared.matchField?.id).toBe("code");
    expect(prepared.input.matchBy).toBe("code");
    expect(prepared.writes[0]?.values?.owner).toEqual({ type: "text", value: "Jane, Doe" });
    expect(prepared.writes[1]?.values).toEqual({
      code: { type: "text", value: "row-2" },
      owner: { type: "text", value: "Joe" },
    });

    const existingId = "00000000-0000-4000-8000-000000000099";
    const fake = fakeContext(({ operation, input: callInput }) => {
      if (operation === "kernel_read_active_schema_revision") return { schema_revision_id: "12" };
      if (operation === "kernel_data_query") {
        if ((callInput.select as string[]).includes("$version"))
          return [
            {
              record_id: existingId,
              version_id: version,
              values: { code: { type: "text", value: "row-1" } },
            },
          ];
        expect(callInput.where).toEqual([{ field: "code", op: "in", value: ["row-1", "row-2"] }]);
        return [{ record_id: existingId, values: { code: { type: "text", value: "row-1" } } }];
      }
      return { id: 42 };
    });
    // Direct non-preview apply with unresolved matchBy is rejected so retries never re-query mutable data.
    await expect(
      applyRecordImport(uniqueDefinition, fake.context, { ...input, matchBy: "code", rows }),
    ).rejects.toThrow(/Resolve matchBy via preview/);
    expect(fake.calls).toHaveLength(0);

    const preview = await applyRecordImport(
      uniqueDefinition,
      fake.context,
      { ...input, matchBy: "code", rows },
      { preview: true },
    );
    expect("matchBy" in preview.input).toBe(false);
    expect(preview.input.rows[0]?.recordId).toBe(existingId);
    expect(preview.input.rows[1]?.recordId).toBeUndefined();
    await applyRecordImport(uniqueDefinition, fake.context, preview.input, {
      schemaRevisionId: preview.schemaRevisionId,
    });
    expect(fake.capabilities).toEqual([
      "item.create",
      "item.read",
      "item.update",
      "item.create",
      "item.update",
    ]);
    const applied = fake.calls.find((call) => call.operation === "kernel_apply_change_set");
    const writes = applied?.input.writes as {
      record_key?: { type: string; value: string };
      new_record_id?: string;
    }[];
    expect(writes[0]?.record_key).toEqual({ type: "record_id", value: existingId });
    expect(writes[0]?.new_record_id).toBeUndefined();
    expect(preview.input.rows[0]?.ifVersion).toBe(version);
    expect(writes[0]).toMatchObject({ expected_version_id: version });
    expect(writes[1]).not.toHaveProperty("expected_version_id");
    expect(writes[1]?.record_key).toBeUndefined();
    expect(writes[1]?.new_record_id).toBeTruthy();
  });
  test("does not pair a stale match key with a newer version during preview", async () => {
    const fake = fakeContext(({ operation, input: request }) => {
      if (operation === "kernel_read_active_schema_revision") return { schema_revision_id: "12" };
      if (operation !== "kernel_data_query") throw new Error("unexpected write");
      const versionRead = (request.select as string[]).includes("$version");
      return [
        {
          record_id: input.requestId,
          version_id: version,
          values: { code: { type: "text", value: versionRead ? "E18" : "E17" } },
        },
      ];
    });
    await expect(
      applyRecordImport(
        uniqueDefinition,
        fake.context,
        {
          ...input,
          matchBy: "code",
          rows: [{ values: { code: "E17", owner: "Ada" } }],
        },
        { preview: true },
      ),
    ).rejects.toThrow(/match key changed/);
  });
  test.each(["truncated", "unusable projection"])(
    "uses row lookups for a %s text key batch and excludes explicit IDs",
    async (failure) => {
      const existingId = "00000000-0000-4000-8000-000000000099";
      const explicitId = "00000000-0000-4000-8000-000000000098";
      const fallback = { record_id: existingId };
      const fake = fakeContext(({ operation, input: callInput }) => {
        if (operation === "kernel_read_active_schema_revision") return { schema_revision_id: "12" };
        if (operation !== "kernel_data_query") return { id: 42 };
        const [filter] = callInput.where as { op: string; value: unknown }[];
        if ((callInput.select as string[]).includes("$version"))
          return [
            { record_id: explicitId, version_id: version },
            {
              record_id: existingId,
              version_id: version,
              values: { code: { type: "text", value: "existing" } },
            },
          ];
        if (filter?.op === "in") {
          return failure === "truncated" ? [fallback, fallback, fallback] : [fallback];
        }
        return filter?.value === "existing" ? [fallback] : [];
      });
      const preview = await applyRecordImport(
        uniqueDefinition,
        fake.context,
        {
          ...input,
          matchBy: "code",
          rows: [
            { values: { code: "existing" } },
            { recordId: explicitId, values: { owner: "Explicit" } },
            { values: { code: "new", owner: "New" } },
          ],
        },
        { preview: true },
      );
      expect(
        fake.calls
          .filter(({ operation }) => operation === "kernel_data_query")
          .map(({ input }) => input.where),
      ).toEqual([
        [{ field: "code", op: "in", value: ["existing", "new"] }],
        [{ field: "code", op: "eq", value: "existing" }],
        [{ field: "code", op: "eq", value: "new" }],
        [{ field: "$id", op: "in", value: [explicitId] }],
        [{ field: "$id", op: "in", value: [existingId] }],
      ]);
      expect(preview.input.rows.map((row) => row.recordId)).toEqual([
        existingId,
        explicitId,
        undefined,
      ]);
    },
  );

  test("batches plain-decimal unique number fields and falls back for exotic spellings", async () => {
    const model = definition.models[0];
    const numericDefinition = {
      ...definition,
      models: [
        {
          ...model,
          fields: model.fields.map((field) =>
            field.id === "score" ? { ...field, is_unique: true } : field,
          ),
        },
      ],
    };
    const existingId = "00000000-0000-4000-8000-000000000099";
    const exoticId = "00000000-0000-4000-8000-000000000098";
    const fake = fakeContext(({ operation, input: callInput }) => {
      if (operation === "kernel_read_active_schema_revision") return { schema_revision_id: "12" };
      if (operation !== "kernel_data_query") return { id: 42 };
      const where = callInput.where as { field: string; op: string; value: unknown }[];
      if ((callInput.select as string[]).includes("$version")) {
        if (where.length === 1 && where[0]?.field === "$id") {
          return [
            {
              record_id: existingId,
              version_id: version,
              values: { score: { type: "number", value: "12.00" } },
            },
          ];
        }
        return [
          {
            record_id: exoticId,
            version_id: version,
          },
        ];
      }
      if (where[0]?.op === "in") {
        expect(where).toEqual([{ field: "score", op: "in", value: ["12", "21"] }]);
        return [{ record_id: existingId, values: { score: { type: "number", value: "12.00" } } }];
      }
      expect(where).toEqual([{ field: "score", op: "eq", value: "1e2" }]);
      return [{ record_id: exoticId }];
    });
    const result = await applyRecordImport(
      numericDefinition,
      fake.context,
      {
        ...input,
        matchBy: "score",
        rows: [
          { values: { score: "+012.0" } },
          { values: { score: "21", owner: "New" } },
          { values: { score: "1e2" } },
        ],
      },
      { preview: true },
    );
    expect(fake.calls.filter(({ operation }) => operation === "kernel_data_query")).toHaveLength(4);
    expect(result.input.rows.map((row) => row.recordId)).toEqual([existingId, undefined, exoticId]);
  });

  test("normalizes plain decimals and rejects duplicate numeric spellings and invalid per-row dates", async () => {
    expect(normalizePlainDecimal("12")).toBe("12");
    expect(normalizePlainDecimal("+012.00")).toBe("12");
    expect(normalizePlainDecimal("-0.0")).toBe("0");
    expect(normalizePlainDecimal("123456789012345678901234567890.500")).toBe(
      "123456789012345678901234567890.5",
    );
    const longZeros = "0".repeat(100_000);
    expect(normalizePlainDecimal(`1.${longZeros}1`)).toBe(`1.${longZeros}1`);
    expect(normalizePlainDecimal(`0${longZeros}1.${longZeros}`)).toBe("1");
    expect(normalizePlainDecimal("1e2")).toBeNull();
    expect(normalizePlainDecimal("1_000")).toBeNull();
    expect(normalizePlainDecimal("NaN")).toBeNull();
    expect(canonicalNumericKey("100")).toBe("+1e2");
    expect(canonicalNumericKey("1e2")).toBe("+1e2");
    expect(canonicalNumericKey(" +01_00.00 ")).toBe("+1e2");
    expect(canonicalNumericKey("100.")).toBe("+1e2");
    expect(canonicalNumericKey("1000e-1")).toBe("+1e2");
    expect(canonicalNumericKey(".005")).toBe("+5e-3");
    expect(canonicalNumericKey("5e-3")).toBe("+5e-3");
    expect(canonicalNumericKey("-0.0e100")).toBe("0");
    expect(canonicalNumericKey("NaN")).toBe("NaN");
    expect(canonicalNumericKey("-nan")).toBe("NaN");
    expect(canonicalNumericKey("Infinity")).toBeNull();
    expect(canonicalNumericKey("1e100000")).toBe("+1e100000");
    expect(canonicalNumericKey("1e999999999")).toBeNull();
    expect(canonicalDatetimeKey("2024-01-01T12:00:00Z")).toBe(
      canonicalDatetimeKey("2024-01-01T07:00:00-05:00"),
    );
    expect(canonicalDatetimeKey("2024-01-01T12:00:00.123456000Z")).toBe(
      canonicalDatetimeKey("2024-01-01T12:00:00.123456Z"),
    );
    expect(canonicalDatetimeKey("2024-01-01T12:00:00.0000005Z")).toBeNull();
    expect(canonicalDatetimeKey("2024-01-01T24:00:00Z")).toBe(
      canonicalDatetimeKey("2024-01-02T00:00:00Z"),
    );
    expect(canonicalDatetimeKey("2024-01-01T23:59:60Z")).toBe(
      canonicalDatetimeKey("2024-01-02T00:00:00Z"),
    );
    expect(canonicalDatetimeKey("2024-01-01T12:00:00+16:00")).toBeNull();
    expect(canonicalDatetimeKey("0000-01-01T00:00:00Z")).toBeNull();

    const model = definition.models[0];
    const numericDefinition = {
      ...definition,
      models: [
        {
          ...model,
          fields: model.fields.map((field) =>
            field.id === "score" ? { ...field, is_unique: true } : field,
          ),
        },
      ],
    };
    expect(() =>
      prepareRecordImport(numericDefinition, {
        ...input,
        matchBy: "score",
        rows: [
          { values: { score: "12", owner: "Ada" } },
          { values: { score: "12.0", owner: "Ben" } },
        ],
      }),
    ).toThrow(/duplicate Score value in this file\./);

    for (const [first, second] of [
      ["1e2", "100"],
      [".005", "5e-3"],
      ["1_000", "1000.0"],
      ["NaN", "-nan"],
    ]) {
      expect(() =>
        prepareRecordImport(numericDefinition, {
          ...input,
          matchBy: "score",
          rows: [
            { effectiveStart: "2024-01-01", values: { score: first, owner: "Ada" } },
            { effectiveStart: "2025-01-01", values: { score: second, owner: "Ben" } },
          ],
        }),
      ).toThrow(
        /duplicate Score value in this file\. Import multiple dates for the same record in separate chronological batches\./,
      );
    }

    const dtDefinition = {
      ...definition,
      models: [
        {
          ...model,
          fields: [
            ...model.fields,
            {
              id: "stamped_at",
              name: "stamped_at",
              label: "Stamped At",
              type: "datetime" as const,
              is_unique: true,
              required: false,
              readOnly: false,
            },
            {
              id: "linked_item",
              name: "linked_item",
              label: "Linked Item",
              type: "relation" as const,
              target_model: "Item",
              is_unique: true,
              required: false,
              readOnly: false,
            },
          ],
        },
      ],
    };
    expect(() =>
      prepareRecordImport(dtDefinition, {
        ...input,
        matchBy: "stamped_at",
        rows: [
          {
            effectiveStart: "2024-01-01",
            values: { stamped_at: "2024-01-01T12:00:00Z", owner: "Ada" },
          },
          {
            effectiveStart: "2025-01-01",
            values: { stamped_at: "2024-01-01T07:00:00-05:00", owner: "Ben" },
          },
        ],
      }),
    ).toThrow(
      /duplicate Stamped At value in this file\. Import multiple dates for the same record in separate chronological batches\./,
    );
    expect(() =>
      prepareRecordImport(dtDefinition, {
        ...input,
        matchBy: "linked_item",
        rows: [
          {
            effectiveStart: "2024-01-01",
            values: { linked_item: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", owner: "Ada" },
          },
          {
            effectiveStart: "2025-01-01",
            values: {
              linked_item: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee".toUpperCase(),
              owner: "Ben",
            },
          },
        ],
      }),
    ).toThrow(
      /duplicate Linked Item value in this file\. Import multiple dates for the same record in separate chronological batches\./,
    );

    // Mixed explicit recordId + matchBy batch rejects duplicate supplied match key,
    // while allowing explicit updates that omit the match field.
    expect(() =>
      prepareRecordImport(numericDefinition, {
        ...input,
        matchBy: "score",
        rows: [
          {
            effectiveStart: "2024-01-01",
            recordId: "11111111-1111-4111-8111-111111111111",
            values: { score: "700", owner: "Ada" },
          },
          {
            effectiveStart: "2025-01-01",
            values: { score: "7e2", owner: "Ben" },
          },
        ],
      }),
    ).toThrow(
      /duplicate Score value in this file\. Import multiple dates for the same record in separate chronological batches\./,
    );
    expect(() =>
      prepareRecordImport(numericDefinition, {
        ...input,
        matchBy: "score",
        rows: [
          {
            effectiveStart: "2024-01-01",
            recordId: "11111111-1111-4111-8111-111111111111",
            values: { owner: "Ada" },
          },
          {
            effectiveStart: "2025-01-01",
            values: { score: "700", owner: "Ben" },
          },
        ],
      }),
    ).not.toThrow();

    expect(() =>
      prepareRecordImport(uniqueDefinition, {
        ...input,
        matchBy: "code",
        rows: [
          { effectiveStart: "2024-01-01", values: { code: "E1", owner: "Ada" } },
          { effectiveStart: "2025-01-01", values: { code: "E1", owner: "Ada" } },
        ],
      }),
    ).toThrow(/Import multiple dates for the same record in separate chronological batches\./);

    expect(() =>
      prepareRecordImport(definition, {
        ...input,
        rows: [{ effectiveStart: "2024-02-30", values: { owner: "Ada" } }],
      }),
    ).toThrow(/effectiveStart/);

    expect(() =>
      prepareRecordImport(definition, {
        ...input,
        asOf: "0000-01-01",
        rows: [{ values: { owner: "Ada" } }],
      }),
    ).toThrow(/valid date/);

    expect(() =>
      prepareRecordImport(definition, {
        ...input,
        rows: [{ effectiveStart: "0000-01-01", values: { owner: "Ada" } }],
      }),
    ).toThrow(/effectiveStart/);

    const perRow = prepareRecordImport(definition, {
      ...input,
      asOf: "2026-12-25",
      rows: [
        { effectiveStart: "2024-03-15", values: { owner: "Ada" } },
        { values: { owner: "Ben" } },
      ],
    });
    expect(perRow.writes.map((write) => write.effective_start)).toEqual([
      "2024-03-15",
      "2026-12-25",
    ]);
    expect(perRow.input.rows.map((row) => row.effectiveStart)).toEqual(["2024-03-15", undefined]);

    // Post-enrichment 768 KiB failure occurs inside preview BEFORE kernel_validate_change_set_dry_run.
    const count = 400;
    const pad = "x".repeat(1845);
    const ids = Array.from(
      { length: count },
      (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    );
    const nearLimitInput = {
      model: "Item",
      asOf: "2026-12-25",
      requestId: "01234567-0123-4012-8012-012345678902",
      rows: ids.map((recordId) => ({ recordId, values: { owner: pad } })),
    };
    const rawBytes = new TextEncoder().encode(JSON.stringify(nearLimitInput)).length;
    expect(rawBytes).toBeLessThanOrEqual(768 * 1024);
    expect(rawBytes + count * 52).toBeGreaterThan(768 * 1024);
    const fakeLimit = fakeContext(({ operation, input: callInput }) => {
      if (operation === "kernel_read_active_schema_revision") return { schema_revision_id: "12" };
      if (operation === "kernel_data_query") {
        const requested = (callInput.where as { value: string[] }[])[0]!.value;
        return requested.map((record_id) => ({ record_id, version_id: version }));
      }
      return { id: 99 };
    });
    await expect(
      applyRecordImport(definition, fakeLimit.context, nearLimitInput, { preview: true }),
    ).rejects.toThrow("Import exceeds 768 KiB.");
    expect(
      fakeLimit.calls.some(({ operation }) => operation === "kernel_validate_change_set_dry_run"),
    ).toBe(false);
  });

  test("refuses legacy externalKey, non-unique matchBy, duplicate and empty match values, duplicate destinations and malformed dates", () => {
    expect(() =>
      prepareRecordImport(uniqueDefinition, {
        ...input,
        rows: [{ externalKey: "legacy-1", values: { Owner: "Jane" } } as never],
      }),
    ).toThrow(/externalKey has been retired/);
    expect(() =>
      prepareRecordImport(uniqueDefinition, {
        ...input,
        matchBy: "owner",
        rows: [{ values: { Owner: "Jane" } }],
      }),
    ).toThrow(/is_unique/);
    expect(() =>
      prepareRecordImport(uniqueDefinition, {
        ...input,
        matchBy: "code",
        rows: [{ values: { code: "a", owner: "Jane" } }, { values: { code: "a", owner: "Joe" } }],
      }),
    ).toThrow(/duplicate/i);
    expect(() =>
      prepareRecordImport(uniqueDefinition, {
        ...input,
        matchBy: "code",
        rows: [{ values: { owner: "Jane" } }],
      }),
    ).toThrow(/empty/i);
    expect(() => mapImportCsv("one,two\na,b", { one: "owner", two: "owner" })).toThrow(/only once/);
    expect(() => prepareRecordImport(definition, { ...input, asOf: "2026-02-30" })).toThrow();
    expect(() =>
      prepareRecordImport(definition, { ...input, rows: [{ values: { Owner: "a", owner: "b" } }] }),
    ).toThrow(/more than once/);
  });
  test("accepts CSV rows at and above the 500-row recommendation", () => {
    const csv = "name\n" + "Jane\n".repeat(500);
    expect(readImportCsv(csv).rows).toHaveLength(500);
    expect(readImportCsv(csv + "Joe\n").rows).toHaveLength(501);
  });
  test("preview and apply share writes, actor and reviewed schema; input never supplies trusted scope", async () => {
    const fake = fakeContext(({ operation }) =>
      operation === "kernel_read_active_schema_revision"
        ? { schema_revision_id: "12" }
        : { id: 42 },
    );
    await applyRecordImport(definition, fake.context, input, { preview: true });
    await applyRecordImport(definition, fake.context, input, { schemaRevisionId: "12" });
    const calls = fake.calls.filter(
      (call) => call.operation !== "kernel_read_active_schema_revision",
    );
    expect(calls.map((call) => call.operation)).toEqual([
      "kernel_validate_change_set_dry_run",
      "kernel_apply_change_set",
    ]);
    expect(calls[0]?.input).toEqual(calls[1]?.input);
    expect(calls[1]?.input).toMatchObject({
      actor_id: "human",
      source_kind: "agent",
      schema_revision_id: "12",
      mode: "mainline",
    });
    expect(fake.capabilities).toEqual(["item.create", "item.create"]);
  });
});

test("MCP proposals return review input and never invoke a canonical write", async () => {
  const { createWorkSessionToolCore } = await import("../core");
  const { header, sessionId } = await import("./fixture");
  const fake = fakeContext(() => ({ ...header, as_of: "2026-11-19" }));
  const core = createWorkSessionToolCore(uniqueDefinition);
  for (const [id, args] of [
    ["propose_records", { rows: [{ values: { Owner: "Jane" } }] }],
    [
      "import_csv",
      {
        csv: "person,code\nJane,key-1",
        mapping: { person: "Owner", code: "Code" },
        match_by: "Code",
      },
    ],
  ] as const) {
    const result = await core.call(
      id,
      { session_id: sessionId, model: "Item", ...args },
      { context: fake.context, conversationId: "chat", callId: id },
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        persisted: false,
        proposal: { model: "item", asOf: "2026-11-19", rows: [{ values: { owner: "Jane" } }] },
      },
    });
  }
  expect(
    fake.calls.every(
      (call) =>
        call.operation === "kernel_work_session" &&
        call.input.operation === "get" &&
        call.input.overlay === false &&
        call.input.include_deletions !== true,
    ),
  ).toBe(true);
});

test("record tools resolve a renamed table by its primary name and retained alias", () => {
  const renamed = {
    ...definition,
    models: [{ ...definition.models[0], name: "task", label: "Task", aliases: ["ticket"] }],
  };
  for (const model of ["Task", "task", "ticket", "item"]) {
    expect(prepareRecordImport(renamed, { ...input, model }).model.id).toBe("item");
  }
});
