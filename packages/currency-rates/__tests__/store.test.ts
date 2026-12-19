import { expect, test, vi } from "vite-plus/test";
import type { AppliedChangeSet, RowVersionWrite, VisibleRecord } from "../../contracts";
import { createCurrencyRateStore, exchangeRateRecordId, resolveCurrencyRate } from "../index";
const request = { sourceCurrency: "EUR", targetCurrency: "USD", asOf: "2026-03-15" };
const custom = {
  sourceCurrency: "EUR",
  targetCurrency: "USD",
  rate: "1.25",
  effectiveStart: "2026-03-01",
  effectiveEnd: "2026-03-20",
};
function setup(rows: VisibleRecord[] = []) {
  const kernel = {
    query: vi.fn().mockResolvedValue(rows),
    applyChangeSet: vi.fn().mockResolvedValue({ id: 1 } as AppliedChangeSet),
  };
  const authorize = vi.fn(async (_capability: string) => {});
  const store = createCurrencyRateStore({
    scope: { appId: "fx-test", customerId: "tenant-a" },
    authorize,
    transaction: async (run) =>
      run({
        actorId: "editor",
        sourceKind: "human",
        sourceRef: "rate-entry",
        call: async (operation, input) => {
          if (operation === "kernel_read_active_schema_revision")
            return { schema: { version: "fixture-v1" } };
          if (operation === "kernel_apply_change_set") return kernel.applyChangeSet(input);
          if (operation !== "kernel_data_query") throw new Error(operation);
          const [{ value }] = input.where as [{ value: string[] }];
          return ((await kernel.query(input)) as VisibleRecord[]).filter((row) =>
            value.includes(row.record_id),
          );
        },
      }),
  });
  return { kernel, store, authorize };
}
function row(origin: "custom" | "frankfurter", rate?: string): VisibleRecord {
  const id = exchangeRateRecordId(
    { app_id: "fx-test", customer_id: "tenant-a" },
    { sourceCurrency: "EUR", targetCurrency: "USD", origin },
  );
  return {
    record_id: id,
    effective_start: "2026-03-01",
    effective_end: origin === "custom" && rate ? "2026-03-20" : null,
    custom_fields: [],
    values: {
      source_currency: { type: "text", value: "EUR" },
      target_currency: { type: "text", value: "USD" },
      origin: { type: "enum", value: origin },
      ...(rate ? { rate: { type: "number" as const, value: rate } } : {}),
    },
  };
}
test("denied access stops before querying, writing or contacting a provider", async () => {
  const { store, kernel, authorize } = setup();
  authorize.mockRejectedValue(new Error("denied"));
  const fetch = vi.fn<typeof globalThis.fetch>();
  await expect(store.read(request)).rejects.toThrow("denied");
  await expect(store.history(request)).rejects.toThrow("denied");
  await expect(store.saveCustom(custom, { idempotencyKey: "edit" })).rejects.toThrow("denied");
  await expect(
    store.importMonthly({ ...request, month: "2026-03" }, { fetch, idempotencyKey: "import" }),
  ).rejects.toThrow("denied");
  expect(authorize.mock.calls.flat()).toEqual([
    "exchange_rate.list",
    "exchange_rate.history",
    "exchange_rate.update",
    "exchange_rate.update",
  ]);
  expect(kernel.query).not.toHaveBeenCalled();
  expect(kernel.applyChangeSet).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
test("a missing rate cannot turn update permission into create permission", async () => {
  const { store, kernel, authorize } = setup();
  authorize.mockResolvedValueOnce(undefined).mockRejectedValue(new Error("create denied"));
  kernel.applyChangeSet.mockRejectedValueOnce({ code: "record_target_missing" });
  await expect(store.saveCustom(custom, { idempotencyKey: "first" })).rejects.toThrow(
    "create denied",
  );
  expect(authorize.mock.calls.flat()).toEqual(["exchange_rate.update", "exchange_rate.create"]);
  expect(kernel.applyChangeSet).toHaveBeenCalledTimes(1);
});
test("custom writes use stable identity, tenant/actor scope and kernel versioning", async () => {
  const { store, kernel } = setup();
  await store.saveCustom(custom, { idempotencyKey: "save-1", expectedVersionId: "previous" });
  const call = kernel.applyChangeSet.mock.calls[0]![0];
  expect(call).toMatchObject({
    app_id: "fx-test",
    customer_id: "tenant-a",
    actor_id: "editor",
    source_kind: "human",
    source_ref: "rate-entry",
    mode: "mainline",
    idempotency_key: "save-1",
  });
  const customId = exchangeRateRecordId(
    { app_id: "fx-test", customer_id: "tenant-a" },
    { sourceCurrency: "EUR", targetCurrency: "USD", origin: "custom" },
  );
  expect(call.writes[0]).toMatchObject({
    record_key: { type: "record_id", value: customId },
    expected_version_id: "previous",
    effective_start: "2026-03-01",
    values: {
      rate: { type: "number", value: "1.25" },
    },
  });
  expect(call.writes[1]).toMatchObject({
    record_key: { type: "record_id", value: customId },
    effective_start: "2026-03-21",
    clear_fields: ["rate", "observation_date"],
  });
  expect(call.writes[1]).not.toHaveProperty("expected_version_id");
});
test("returning to automatic clears the custom value through an ordinary version", async () => {
  const { store, kernel } = setup();
  await store.useAutomatic(
    { ...request, effectiveStart: "2026-03-10" },
    { idempotencyKey: "auto-1" },
  );
  const write = kernel.applyChangeSet.mock.calls[0]![0].writes[0];
  expect(write.clear_fields).toEqual(["rate", "observation_date"]);
  expect(write.values).not.toHaveProperty("rate");
});
test("live reads respect custom expiry, automatic fallback, and open-ended future dates", async () => {
  const { store, kernel } = setup([row("custom", "1.25"), row("frankfurter", "1.10")]);
  expect(resolveCurrencyRate(await store.read(request), request)).toMatchObject({
    rate: "1.25",
    origin: "custom",
  });
  const future = { ...request, asOf: "2027-01-01" };
  expect(resolveCurrencyRate(await store.read(future), future)).toMatchObject({
    rate: "1.10",
    origin: "frankfurter",
  });
  kernel.query.mockResolvedValue([row("custom"), row("frankfurter", "1.15")]);
  expect(resolveCurrencyRate(await store.read(request), request)).toMatchObject({
    rate: "1.15",
    origin: "frankfurter",
  });
  expect(kernel.query).toHaveBeenLastCalledWith(
    expect.objectContaining({
      schema_version: "fixture-v1",
      model_id: "exchange_rate",
      as_of: "2026-03-15",
    }),
  );
});
test("failed provider preparation never writes; successful preparation uses a separate stable provider record", async () => {
  const { store, kernel } = setup();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response("{}", { status: 503 }))
    .mockResolvedValueOnce(
      new Response('{"base":"EUR","quote":"USD","date":"2026-03-01","rate":1.1}'),
    );
  const options = { fetch, today: "2026-03-15", idempotencyKey: "import-1" };
  await expect(store.importMonthly({ ...request, month: "2026-03" }, options)).rejects.toThrow();
  expect(kernel.applyChangeSet).not.toHaveBeenCalled();
  await store.importMonthly({ ...request, month: "2026-03" }, options);
  expect(kernel.applyChangeSet.mock.calls[0]![0]).toMatchObject({
    actor_id: "editor",
    source_kind: "human",
    source_ref: "rate-entry",
  });
  const frankfurterId = exchangeRateRecordId(
    { app_id: "fx-test", customer_id: "tenant-a" },
    { sourceCurrency: "EUR", targetCurrency: "USD", origin: "frankfurter" },
  );
  expect(kernel.applyChangeSet.mock.calls[0]![0].writes[0].record_key).toEqual({
    type: "record_id",
    value: frankfurterId,
  });
});
test("an update-only importer cannot fetch a new provider pair even when a custom rate exists", async () => {
  const { store, kernel, authorize } = setup([row("custom", "1.20")]);
  authorize.mockImplementation(async (capability) => {
    if (capability === "exchange_rate.create") throw new Error("create denied");
  });
  const fetch = vi.fn<typeof globalThis.fetch>();
  await expect(
    store.importMonthly({ ...request, month: "2026-03" }, { fetch, idempotencyKey: "new" }),
  ).rejects.toThrow("create denied");
  expect(fetch).not.toHaveBeenCalled();
  expect(kernel.applyChangeSet).not.toHaveBeenCalled();
});

test("an update-only importer may backfill before an existing provider rate", async () => {
  const { store, kernel, authorize } = setup([row("frankfurter", "1.10")]);
  authorize.mockImplementation(async (capability) => {
    if (capability === "exchange_rate.create") throw new Error("create denied");
  });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response('{"base":"EUR","quote":"USD","date":"2026-02-01","rate":1.2}'));
  await store.importMonthly(
    { ...request, month: "2026-02" },
    { fetch, today: "2026-03-15", idempotencyKey: "backfill" },
  );
  expect(kernel.query.mock.calls[0]![0]).toMatchObject({
    as_of: "9999-12-31",
    select: ["$id"],
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(kernel.applyChangeSet).toHaveBeenCalledTimes(1);
});

test("monthly imports reject an empty idempotency key before contacting the provider", async () => {
  const { store, kernel } = setup();
  const fetch = vi.fn<typeof globalThis.fetch>();
  await expect(
    store.importMonthly(
      { ...request, month: "2026-03" },
      { fetch, today: "2026-03-15", idempotencyKey: " " },
    ),
  ).rejects.toThrow("idempotency");
  expect(fetch).not.toHaveBeenCalled();
  expect(kernel.applyChangeSet).not.toHaveBeenCalled();
});

test("extending a finite correction atomically replaces its old automatic boundary", async () => {
  const { store, kernel } = setup();
  await store.saveCustom(
    { ...custom, effectiveEnd: "2026-03-25", previousEffectiveEnd: "2026-03-20" },
    { idempotencyKey: "extend", expectedVersionId: "current" },
  );
  const writes = kernel.applyChangeSet.mock.calls[0]![0].writes;
  expect(writes.map((write: RowVersionWrite) => write.effective_start)).toEqual([
    "2026-03-01",
    "2026-03-21",
    "2026-03-26",
  ]);
  expect(writes[1].values.rate).toEqual({ type: "number", value: "1.25" });
  expect(writes[2].values).not.toHaveProperty("rate");
  expect(writes[0].expected_version_id).toBe("current");
});
test("invalid custom rates never reach persistence", () => {
  const { store, kernel } = setup();
  expect(() => store.saveCustom({ ...custom, rate: "-1" }, { idempotencyKey: "bad" })).toThrow();
  expect(kernel.applyChangeSet).not.toHaveBeenCalled();
});

test("history jumps visible version boundaries, including empty custom transitions, and deduplicates", async () => {
  const oldAutomatic = {
    ...row("frankfurter", "1.1"),
    version_id: "auto-old",
    effective_start: "2000-01-01",
    effective_end: "2026-02-28",
  };
  const latestAutomatic = { ...row("frankfurter", "1.2"), version_id: "auto-new" };
  const oldCustom = {
    ...row("custom", "1.3"),
    version_id: "custom-old",
    effective_start: "2026-02-01",
    effective_end: "2026-03-09",
  };
  const automaticTransition = {
    ...row("custom"),
    version_id: "custom-off",
    effective_start: "2026-03-10",
  };
  const { store, kernel } = setup();
  kernel.query.mockImplementation(async ({ as_of }: { as_of: string }) =>
    [oldAutomatic, latestAutomatic, oldCustom, automaticTransition].filter(
      (version) =>
        version.effective_start <= as_of &&
        (!version.effective_end || version.effective_end >= as_of),
    ),
  );
  const periods = await store.history(request);
  expect(
    periods.map(({ rate, effectiveStart, effectiveEnd }) => [rate, effectiveStart, effectiveEnd]),
  ).toEqual([
    ["1.2", "2026-03-01", null],
    ["1.3", "2026-02-01", "2026-03-09"],
    ["1.1", "2000-01-01", "2026-02-28"],
  ]);
  expect(kernel.query.mock.calls.map(([query]) => query.as_of)).toEqual([
    "9999-12-31",
    "2026-03-09",
    "2026-02-28",
    "2026-01-31",
    "1999-12-31",
  ]);
  expect(kernel.query.mock.calls[0]![0].where[0].value).toEqual([
    row("custom").record_id,
    row("frankfurter").record_id,
  ]);
  expect(kernel.applyChangeSet).not.toHaveBeenCalled();
});

test("history handles missing pairs, identity, minimum dates, and malformed kernel periods", async () => {
  const { store, kernel } = setup();
  expect(await store.history(request)).toEqual([]);
  kernel.query.mockClear();
  expect(await store.history({ sourceCurrency: "USD", targetCurrency: "USD" })).toEqual([]);
  expect(kernel.query).not.toHaveBeenCalled();
  kernel.query.mockResolvedValue([{ ...row("frankfurter", "1.1"), effective_start: "0001-01-01" }]);
  expect(await store.history(request)).toHaveLength(1);
  expect(kernel.query).toHaveBeenCalledTimes(1);
  kernel.query.mockResolvedValue([{ ...row("custom"), effective_start: "2026-02-30" }]);
  await expect(store.history(request)).rejects.toThrow(/date/);
});

test("reads ignore malformed unrelated pairs but reject malformed matching rows", async () => {
  const malformed = row("frankfurter");
  malformed.values.source_currency = { type: "text", value: "GBP" };
  const { store, kernel } = setup([malformed, row("frankfurter", "1.1")]);
  expect(resolveCurrencyRate(await store.read(request), request)).toMatchObject({ rate: "1.1" });
  kernel.query.mockResolvedValue([row("frankfurter")]);
  await expect(store.read(request)).rejects.toThrow("Invalid persisted exchange rate rate");
});

test("returning an identity pair to automatic never persists a custom record", () => {
  const { store, kernel } = setup();
  expect(() =>
    store.useAutomatic(
      { sourceCurrency: "USD", targetCurrency: "USD", effectiveStart: "2026-03-01" },
      { idempotencyKey: "identity" },
    ),
  ).toThrow("Same-currency conversion always uses 1");
  expect(kernel.applyChangeSet).not.toHaveBeenCalled();
});

test("opposite quotes share one record identity and are readable in both directions", async () => {
  const { store, kernel } = setup();
  await store.saveCustom(custom, { idempotencyKey: "direct" });
  await store.saveCustom(
    { ...custom, sourceCurrency: "USD", targetCurrency: "EUR", rate: "0.8" },
    { idempotencyKey: "inverse" },
  );
  const customId = exchangeRateRecordId(
    { app_id: "fx-test", customer_id: "tenant-a" },
    { sourceCurrency: "EUR", targetCurrency: "USD", origin: "custom" },
  );
  const writes = kernel.applyChangeSet.mock.calls.map(([call]) => call.writes[0]);
  expect(writes.map((write) => write.record_key)).toEqual([
    { type: "record_id", value: customId },
    { type: "record_id", value: customId },
  ]);
  expect(writes[1].values).toMatchObject({
    source_currency: { value: "USD" },
    target_currency: { value: "EUR" },
    rate: { value: "0.8" },
  });
  const inverse = row("custom", "0.8");
  inverse.values.source_currency = { type: "text", value: "USD" };
  inverse.values.target_currency = { type: "text", value: "EUR" };
  kernel.query.mockResolvedValue([inverse, row("frankfurter", "1.1")]);
  expect(resolveCurrencyRate(await store.read(request), request)).toMatchObject({
    rate: "0.8",
    operation: "divide",
    origin: "custom",
  });
  const reverse = { ...request, sourceCurrency: "USD", targetCurrency: "EUR" };
  expect(resolveCurrencyRate(await store.read(reverse), reverse)).toMatchObject({
    rate: "0.8",
    operation: "multiply",
    origin: "custom",
  });
});
test("monthly imports use the same provider direction regardless of the requested direction", async () => {
  const { store, kernel } = setup();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response('{"base":"EUR","quote":"USD","date":"2026-03-01","rate":1.1}'));
  await store.importMonthly(
    { sourceCurrency: "USD", targetCurrency: "EUR", month: "2026-03" },
    { fetch, today: "2026-03-15", idempotencyKey: "inverse-import" },
  );
  expect(fetch.mock.calls[0]![0]).toBeInstanceOf(URL);
  expect((fetch.mock.calls[0]![0] as URL).pathname).toBe("/v2/rate/EUR/USD");
  const frankfurterId = exchangeRateRecordId(
    { app_id: "fx-test", customer_id: "tenant-a" },
    { sourceCurrency: "EUR", targetCurrency: "USD", origin: "frankfurter" },
  );
  expect(kernel.applyChangeSet.mock.calls[0]![0].writes[0].record_key).toEqual({
    type: "record_id",
    value: frankfurterId,
  });
});

test("monthly imports reject the original malformed pair before canonicalizing", async () => {
  const { store, kernel } = setup();
  const fetch = vi.fn<typeof globalThis.fetch>();
  await expect(
    store.importMonthly(
      { sourceCurrency: "EUR/USD", targetCurrency: "ZZZ", month: "2026-03" },
      { fetch, today: "2026-03-15", idempotencyKey: "invalid-pair" },
    ),
  ).rejects.toThrow("Invalid currency pair");
  expect(fetch).not.toHaveBeenCalled();
  expect(kernel.applyChangeSet).not.toHaveBeenCalled();
});

test("reads and history ignore stray rows written under a non-canonical UUID", async () => {
  const stray: VisibleRecord = {
    ...row("custom", "9.99"),
    record_id: "00000000-0000-4000-8000-000000000999",
    version_id: "stray-v1",
  };
  const canonical = { ...row("frankfurter", "1.10"), version_id: "canonical-v1" };
  const { store, kernel } = setup([stray, canonical]);
  const readRates = await store.read(request);
  expect(readRates).toHaveLength(1);
  expect(resolveCurrencyRate(readRates, request)).toMatchObject({
    rate: "1.10",
    origin: "frankfurter",
  });
  kernel.query.mockResolvedValueOnce([stray, canonical]).mockResolvedValue([]);
  const historyRates = await store.history(request);
  expect(historyRates).toHaveLength(1);
  expect(historyRates[0]).toMatchObject({ rate: "1.10", origin: "frankfurter" });
});
