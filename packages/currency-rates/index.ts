import { createHash } from "node:crypto";
import type { AppliedChangeSet, FieldValue, RowVersionWrite, VisibleRecord } from "../contracts";
import type { DataContext } from "../generated-app-runtime/data";
import {
  currencyPairKey,
  validateCurrencyDate,
  validateCurrencyPair,
  validateCurrencyRate,
  type CurrencyRate,
  type CurrencyRateRequest,
} from "../engines/currency/rates";
import { fetchFrankfurterMonthlyRate } from "./frankfurter";

export { convertCurrency, resolveCurrencyRate } from "../engines/currency/rates";
export type {
  CurrencyRate,
  CurrencyRateRequest,
  CurrencyRateResolution,
  CurrencyConversion,
} from "../engines/currency/rates";

export type CustomRateInput = {
  sourceCurrency: string;
  targetCurrency: string;
  rate: string;
  effectiveStart: string;
  effectiveEnd: string | null;
  /** Existing finite boundary when correcting a period; omitted for a new period. */
  previousEffectiveEnd?: string | null;
};
type WriteOptions = { idempotencyKey: string; expectedVersionId?: string };

export function exchangeRateRecordId(
  scope: { app_id: string; customer_id: string },
  rate: Pick<CurrencyRate, "sourceCurrency" | "targetCurrency" | "origin">,
): string {
  const bytes = createHash("sha256")
    .update(
      JSON.stringify([
        "currency-rate-v1",
        scope.app_id,
        scope.customer_id,
        currencyPairKey(rate),
        rate.origin,
      ]),
    )
    .digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Use the host's authenticated context for scope, capabilities and attribution. */
export function createCurrencyRateStore(context: DataContext) {
  const scope = { app_id: context.scope.appId, customer_id: context.scope.customerId };
  async function queryRates(
    ids: string[],
    asOf: string,
    select: string[],
  ): Promise<VisibleRecord[]> {
    await context.authorize("exchange_rate.list");
    return context.transaction(async (db) => {
      await db.lockSchemaActivation?.();
      const active = (await db.call("kernel_read_active_schema_revision", {})) as {
        schema: { version: string };
      };
      return (await db.call("kernel_data_query", {
        model_id: "exchange_rate",
        kind: "list",
        schema_version: active.schema.version,
        as_of: asOf,
        where: [{ field: "$id", op: "in", value: ids }],
        select,
        limit: ids.length,
      })) as VisibleRecord[];
    });
  }
  function visibleRates(
    pair: Pick<CurrencyRateRequest, "sourceCurrency" | "targetCurrency">,
    asOf: string,
  ) {
    // Both origins must come from one statement snapshot, even at READ COMMITTED.
    const ids = (["custom", "frankfurter"] as const).map((origin) =>
      exchangeRateRecordId(scope, { ...pair, origin }),
    );
    return queryRates(ids, asOf, [
      "$id",
      "$version",
      "$effectiveStart",
      "$effectiveEnd",
      "source_currency",
      "target_currency",
      "origin",
      "rate",
      "observation_date",
    ]);
  }
  function validateWriteOptions(options: WriteOptions) {
    if (!options.idempotencyKey.trim()) throw new Error("An idempotency key is required");
  }
  function kernelErrorCode(error: unknown): string | undefined {
    if (!error || typeof error !== "object") return undefined;
    if ("envelope" in error) {
      const envelope = (error as { envelope?: { code?: unknown } }).envelope;
      if (typeof envelope?.code === "string") return envelope.code;
    }
    if ("code" in error && typeof (error as { code?: unknown }).code === "string") {
      return (error as { code: string }).code;
    }
    return undefined;
  }
  async function apply(
    planned: { recordId: string; write: Omit<RowVersionWrite, "record_key" | "new_record_id"> }[],
    options: WriteOptions,
  ) {
    validateWriteOptions(options);
    const submit = async (asNew: boolean) => {
      await context.authorize(asNew ? "exchange_rate.create" : "exchange_rate.update");
      return context.transaction(
        async (db) =>
          (await db.call("kernel_apply_change_set", {
            ...scope,
            actor_id: db.actorId,
            source_kind: db.sourceKind,
            ...(db.sourceRef ? { source_ref: db.sourceRef } : {}),
            idempotency_key: options.idempotencyKey,
            mode: "mainline",
            writes: planned.map(({ recordId, write }, index) => ({
              ...write,
              ...(asNew
                ? { new_record_id: recordId }
                : { record_key: { type: "record_id" as const, value: recordId } }),
              // A correction guard belongs to the period being corrected. Boundary
              // writes in the same atomic change set are derived from that correction.
              ...(index === 0 && options.expectedVersionId
                ? { expected_version_id: options.expectedVersionId }
                : {}),
            })),
          })) as AppliedChangeSet,
      );
    };
    try {
      return await submit(false);
    } catch (error) {
      const code = kernelErrorCode(error);
      if (
        !options.expectedVersionId &&
        (code === "record_target_missing" || code === "idempotency_conflict")
      ) {
        try {
          return await submit(true);
        } catch (createError) {
          if (kernelErrorCode(createError) === "record_key_conflict") {
            return await submit(false);
          }
          throw createError;
        }
      }
      throw error;
    }
  }
  return {
    /** Reads kernel-selected versions. No network calls or cached conversion results. */
    async read(request: CurrencyRateRequest): Promise<CurrencyRate[]> {
      validateCurrencyPair(request.sourceCurrency, request.targetCurrency);
      validateCurrencyDate(request.asOf);
      if (request.sourceCurrency === request.targetCurrency) return [];
      const rows = await visibleRates(request, request.asOf);
      return rows.flatMap((row) => {
        if (!matchesPair(row, request)) return [];
        if (!hasCanonicalRateIdentity(scope, row)) return [];
        const rate = decodeRate(row);
        return rate &&
          currencyPairKey(rate) === currencyPairKey(request) &&
          rate.effectiveStart <= request.asOf &&
          (rate.effectiveEnd === null || rate.effectiveEnd >= request.asOf)
          ? [rate]
          : [];
      });
    },
    /** Live effective history of this store's open-ended identities, not deleted-record audit history. */
    async history(
      pair: Pick<CurrencyRateRequest, "sourceCurrency" | "targetCurrency">,
    ): Promise<CurrencyRate[]> {
      validateCurrencyPair(pair.sourceCurrency, pair.targetCurrency);
      if (pair.sourceCurrency === pair.targetCurrency) return [];
      await context.authorize("exchange_rate.history");
      let cursor = "9999-12-31";
      const periods: CurrencyRate[] = [];
      const seen = new Set<string>();
      while (true) {
        const rows = await visibleRates(pair, cursor);
        let latestStart: string | undefined;
        for (const row of rows) {
          if (!matchesPair(row, pair)) continue;
          if (!hasCanonicalRateIdentity(scope, row)) continue;
          validateCurrencyDate(row.effective_start);
          if (row.effective_start < "0001-01-01" || row.effective_start > cursor)
            throw new Error("Invalid persisted exchange rate period");
          if (row.effective_end != null) {
            validateCurrencyDate(row.effective_end);
            if (row.effective_end < cursor)
              throw new Error("Invalid persisted exchange rate period");
          }
          // Empty custom versions also mark a boundary: returning to automatic must not hide earlier rates.
          if (!latestStart || row.effective_start > latestStart) latestStart = row.effective_start;
          const rate = decodeRate(row);
          const identity = row.version_id ?? `${row.record_id}/${row.effective_start}`;
          if (rate && !seen.has(identity)) {
            seen.add(identity);
            periods.push(rate);
          }
        }
        if (!latestStart || latestStart === "0001-01-01") break;
        const previous = new Date(`${latestStart}T00:00:00.000Z`);
        previous.setUTCDate(previous.getUTCDate() - 1);
        cursor = previous.toISOString().slice(0, 10);
      }
      return periods.sort(
        (left, right) =>
          right.effectiveStart.localeCompare(left.effectiveStart) ||
          left.origin.localeCompare(right.origin),
      );
    },
    saveCustom(rate: CustomRateInput, options: WriteOptions) {
      validateCurrencyRate({ ...rate, origin: "custom" });
      if (rate.sourceCurrency === rate.targetCurrency)
        throw new Error("Same-currency conversion always uses 1");
      if (rate.previousEffectiveEnd !== undefined && rate.previousEffectiveEnd !== null) {
        validateCurrencyDate(rate.previousEffectiveEnd);
        if (rate.previousEffectiveEnd < rate.effectiveStart)
          throw new Error("Previous currency rate ends before it starts");
      }
      const custom = { ...rate, origin: "custom" as const };
      const writes = [rateWrite(scope, custom)];
      if (
        rate.previousEffectiveEnd &&
        (rate.effectiveEnd === null || rate.effectiveEnd > rate.previousEffectiveEnd)
      ) {
        writes.push(
          rateWrite(scope, { ...custom, effectiveStart: dayAfter(rate.previousEffectiveEnd) }),
        );
      }
      if (rate.effectiveEnd !== null) {
        writes.push(automaticBoundary(scope, rate, dayAfter(rate.effectiveEnd)));
      }
      return apply(writes, options);
    },
    useAutomatic(rate: Omit<CustomRateInput, "rate" | "effectiveEnd">, options: WriteOptions) {
      validateCurrencyPair(rate.sourceCurrency, rate.targetCurrency);
      validateCurrencyDate(rate.effectiveStart);
      if (rate.sourceCurrency === rate.targetCurrency)
        throw new Error("Same-currency conversion always uses 1");
      return apply([automaticBoundary(scope, rate, rate.effectiveStart)], options);
    },
    /** Explicit host-invoked preparation, once per needed pair/month; never invoked by read. */
    async importMonthly(
      request: { sourceCurrency: string; targetCurrency: string; month: string },
      options: WriteOptions & { fetch?: typeof fetch; today?: string; signal?: AbortSignal },
    ) {
      validateCurrencyPair(request.sourceCurrency, request.targetCurrency);
      validateWriteOptions(options);
      // Refuse unauthorized imports before contacting the provider.
      await context.authorize("exchange_rate.update");
      const [sourceCurrency, targetCurrency] = currencyPairKey(request).split("/");
      // A guarded correction cannot fall back to creation. For unguarded
      // imports check the open provider identity even when backfilling a month
      // before its first quote. The write still rechecks the actual operation.
      if (!options.expectedVersionId && sourceCurrency !== targetCurrency) {
        const id = exchangeRateRecordId(scope, { ...request, origin: "frankfurter" });
        const existing = await queryRates([id], "9999-12-31", ["$id"]);
        if (existing.length === 0) await context.authorize("exchange_rate.create");
      }
      const rate = await fetchFrankfurterMonthlyRate(
        { ...request, sourceCurrency: sourceCurrency!, targetCurrency: targetCurrency! },
        options,
      );
      if (!rate) return { status: "unavailable" as const };
      const receipt = await apply([rateWrite(scope, rate)], options);
      return { status: "imported" as const, rate, receipt };
    },
  };
}

function matchesPair(
  row: VisibleRecord,
  pair: Pick<CurrencyRateRequest, "sourceCurrency" | "targetCurrency">,
): boolean {
  const source = row.values.source_currency?.value;
  const target = row.values.target_currency?.value;
  return (
    (source === pair.sourceCurrency && target === pair.targetCurrency) ||
    (source === pair.targetCurrency && target === pair.sourceCurrency)
  );
}

function hasCanonicalRateIdentity(
  scope: { app_id: string; customer_id: string },
  row: VisibleRecord,
): boolean {
  const source = row.values.source_currency;
  const target = row.values.target_currency;
  const origin = row.values.origin;
  if (
    source?.type !== "text" ||
    target?.type !== "text" ||
    origin?.type !== "enum" ||
    (origin.value !== "custom" && origin.value !== "frankfurter")
  ) {
    // Let decodeRate validate malformed field payloads on matching rows.
    return true;
  }
  return (
    row.record_id.toLowerCase() ===
    exchangeRateRecordId(scope, {
      sourceCurrency: source.value,
      targetCurrency: target.value,
      origin: origin.value,
    })
  );
}

function rateWrite(
  scope: { app_id: string; customer_id: string },
  rate: CurrencyRate,
): { recordId: string; write: Omit<RowVersionWrite, "record_key" | "new_record_id"> } {
  const values: Record<string, FieldValue> = {
    source_currency: { type: "text", value: rate.sourceCurrency },
    target_currency: { type: "text", value: rate.targetCurrency },
    origin: { type: "enum", value: rate.origin },
    rate: { type: "number", value: rate.rate },
  };
  const clear = ["observation_date"];
  if (rate.observationDate) {
    values.observation_date = { type: "date", value: rate.observationDate };
    clear.splice(clear.indexOf("observation_date"), 1);
  }
  return {
    recordId: exchangeRateRecordId(scope, rate),
    write: {
      model_id: "exchange_rate",
      effective_start: rate.effectiveStart,
      values,
      clear_fields: clear,
      provenance: {
        source: rate.origin,
        ...(rate.observationDate ? { observation_date: rate.observationDate } : {}),
      },
    },
  };
}

function automaticBoundary(
  scope: { app_id: string; customer_id: string },
  pair: Pick<CustomRateInput, "sourceCurrency" | "targetCurrency">,
  effectiveStart: string,
) {
  const planned = rateWrite(scope, {
    ...pair,
    rate: "1",
    effectiveStart,
    effectiveEnd: null,
    origin: "custom",
  });
  delete planned.write.values!.rate;
  planned.write.clear_fields = ["rate", "observation_date"];
  return planned;
}

function dayAfter(value: string): string {
  validateCurrencyDate(value);
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  const result = date.toISOString().slice(0, 10);
  validateCurrencyDate(result);
  if (result <= value) throw new Error("Currency rate end is outside the supported date range");
  return result;
}

function decodeRate(row: VisibleRecord): CurrencyRate | null {
  function value(name: string, type: FieldValue["type"], optional = false): string | undefined {
    const field = row.values[name];
    if (field === undefined && optional) return undefined;
    if (!field || field.type !== type || typeof field.value !== "string")
      throw new Error(`Invalid persisted exchange rate ${name}`);
    return field.value;
  }
  const origin = value("origin", "enum");
  if (origin !== "custom" && origin !== "frankfurter")
    throw new Error("Invalid persisted exchange rate origin");
  const amount = value("rate", "number", origin === "custom");
  if (amount === undefined) return null;
  const versionEnd = row.effective_end ?? null;
  const rate: CurrencyRate = {
    sourceCurrency: value("source_currency", "text")!,
    targetCurrency: value("target_currency", "text")!,
    origin,
    rate: amount,
    ...(row.version_id ? { versionId: row.version_id } : {}),
    effectiveStart: row.effective_start,
    effectiveEnd: versionEnd,
    ...(row.values.observation_date ? { observationDate: value("observation_date", "date")! } : {}),
  };
  validateCurrencyRate(rate);
  return rate;
}
