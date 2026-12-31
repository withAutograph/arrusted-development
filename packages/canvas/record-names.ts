import { useEffect, useMemo, useState } from "react";

import type { DataDefinition, DataModel } from "@autograph/generated-app-runtime/data";
import {
  readLabelRows,
  identifyingFieldsOf,
  titleFieldOf,
  createLabelIndex,
  type LabelIndex,
} from "@autograph/work-session-tools/labels";

import {
  kernelErrorCode,
  type CanvasClient,
  type CanvasListInput,
  type CanvasRecord,
} from "./client";
import { threadAnchor } from "./comment-mode";
import {
  isCanonicalRecordId,
  RECORD_ID_FILTER_LIMIT,
  recordTitle,
  relationKey,
  relationKeyFilter,
  relationKeyId,
  type RelationKey,
} from "./record-values";
import type { CanvasThread } from "./threads";
import type { CanvasSession } from "./use-canvas-session";
import { todayEffectiveDate } from "@autograph/generated-app-runtime/calendar";

/** A record to name: its model and its key. */
export type RecordRef = readonly [modelId: string, key: RelationKey];

/** The map key for one record reference: its model, key type and value. */
export const recordNameKey = (modelId: string, key: RelationKey) =>
  `${modelId}:${relationKeyId(key)}`;

export async function listLabelRecords(
  client: CanvasClient,
  model: DataModel,
  query: Omit<CanvasListInput, "select">,
): Promise<CanvasRecord[]> {
  return readLabelRows(
    model,
    query,
    (input) => client.data.list(model.id, input),
    (error) => kernelErrorCode(error) === "authorization_denied",
  );
}

/** Search each label column separately. Requiring access to every column
 * in a single search would hide otherwise readable title matches. */
export async function listPickerPage(
  client: CanvasClient,
  model: DataModel,
  text: string,
  page: Pick<CanvasListInput, "asOf" | "work" | "offset"> & { limit: number },
) {
  const title = titleFieldOf(model);
  const query = text.trim();
  const orderBy = title ? [{ field: title.name, direction: "asc" as const }] : undefined;
  let hasMore: boolean | undefined;
  const denied = (error: unknown) => kernelErrorCode(error) === "authorization_denied";
  const records = await readLabelRows(
    model,
    { ...page, orderBy, ...(query && title ? { search: { query, fields: [title.name] } } : {}) },
    async (input) => {
      const rows = await client.data.list(model.id, input);
      if (!input.search) return rows;
      // Each field advances by one page, even when their hits overlap.
      hasMore = rows.length === page.limit;
      const matches = new Map(rows.map((row) => [row.id, row]));
      for (const field of identifyingFieldsOf(model)) {
        if (field.type !== "text" || field.storage === "custom") continue;
        try {
          const extra = await client.data.list(model.id, {
            ...input,
            search: { query, fields: [field.name] },
          });
          if (extra.length === page.limit) hasMore = true;
          for (const row of extra) matches.set(row.id, row);
        } catch (error) {
          if (!denied(error)) throw error;
        }
      }
      return [...matches.values()];
    },
    denied,
  );
  return { records, hasMore: hasMore ?? records.length === page.limit };
}

/**
 * Reads names of records by their title and permitted identifying columns in
 * bounded ID batches, grouped by model. Canonical IDs use `id in [...]` pages
 * of at most `RECORD_ID_FILTER_LIMIT`; noncanonical keys are read individually
 * so a malformed key never hides its readable neighbors. Missing or unreadable
 * targets are omitted.
 */
export async function readRecordNames(
  client: CanvasClient,
  scope: { asOf: string; work?: { sessionId: string } },
  refs: readonly RecordRef[],
  labels: LabelIndex = createLabelIndex(client.definition),
): Promise<ReadonlyMap<string, string>> {
  const byModel = new Map<string, Map<string, RelationKey>>();
  for (const [modelId, key] of refs) {
    const id = relationKeyId(key);
    let keys = byModel.get(modelId);
    if (keys === undefined) {
      keys = new Map();
      byModel.set(modelId, keys);
    }
    if (!keys.has(id)) keys.set(id, key);
  }
  if (byModel.size === 0) return new Map();
  const reads = Array.from(byModel, async ([modelId, keys]) => {
    const model = labels.modelById(modelId);
    if (model === undefined) return [];
    const read = async (filter: NonNullable<CanvasListInput["where"]>[number], limit: number) => {
      try {
        const records = await listLabelRecords(client, model, {
          asOf: scope.asOf,
          ...(scope.work === undefined ? {} : { work: scope.work }),
          // Published labels must also exclude pending renames when Show drafts is on.
          ...(scope.work === undefined && client.readsPendingDrafts
            ? { includePendingDrafts: false }
            : {}),
          where: [filter],
          limit,
        });
        return records.map(
          (record) =>
            [
              recordNameKey(modelId, { type: "record_id", value: record.id }),
              recordTitle(model, record),
            ] as const,
        );
      } catch {
        return [];
      }
    };
    const ids: string[] = [];
    const batches: ReturnType<typeof read>[] = [];
    for (const key of keys.values()) {
      if (isCanonicalRecordId(key.value)) ids.push(key.value);
      // A noncanonical ID must not make the kernel reject the rest of the batch.
      else batches.push(read(relationKeyFilter(key), 1));
    }
    for (let i = 0; i < ids.length; i += RECORD_ID_FILTER_LIMIT) {
      const page = ids.slice(i, i + RECORD_ID_FILTER_LIMIT);
      batches.push(read({ field: "id", op: "in", value: page }, page.length));
    }
    return (await Promise.all(batches)).flat();
  });
  return new Map((await Promise.all(reads)).flat());
}

/**
 * The records threads name: what they are anchored to, the records their
 * proposals change and the records those proposed values link to.
 */
export function threadRefs(
  definition: DataDefinition,
  threads: readonly CanvasThread[],
): RecordRef[] {
  return threads.flatMap((thread) => {
    const refs: RecordRef[] = [];
    const anchor = threadAnchor(thread);
    if (anchor.model_id !== undefined && anchor.record_id !== undefined)
      refs.push([anchor.model_id, { type: "record_id", value: anchor.record_id }]);
    for (const change of thread.proposal?.changes ?? []) {
      refs.push([change.model_id, { type: "record_id", value: change.record_id }]);
      const target = definition.models
        .find((model) => model.id === change.model_id)
        ?.fields.find((field) => field.id === change.field_id)?.target_model;
      const key = change.value?.type === "relation" ? relationKey(change.value.value) : null;
      if (typeof target === "string" && key !== null) refs.push([target, key]);
    }
    return refs;
  });
}

/**
 * Names of records by their title column, read over the session, e.g. for
 * the thread popover, the Comments pane and draft cards. With `overlay`
 * false they are read from published data at the session's as-of instead,
 * so a review card is never named by a value the reviewer has only staged.
 * A record the read does not return has no name here.
 */
export function useRecordNames(
  client: CanvasClient,
  session: Pick<CanvasSession, "session" | "generation"> | undefined,
  refs: readonly RecordRef[],
  { overlay = true, snapshot }: { overlay?: boolean; snapshot?: object } = {},
) {
  const wanted = JSON.stringify([...new Set(refs.map((ref) => JSON.stringify(ref)))].toSorted());
  const sessionId = session?.session?.id ?? null;
  const asOf =
    session?.session?.as_of ??
    (session === undefined && !overlay
      ? todayEffectiveDate(client.definition.defaultTimeZone)
      : null);
  const scope = useMemo(
    () => ({ client, sessionId, asOf, overlay, snapshot }),
    [client, sessionId, asOf, overlay, snapshot],
  );
  const [read, setRead] = useState<{
    scope: typeof scope;
    names: ReadonlyMap<string, string>;
    settled: ReadonlySet<string>;
  }>();
  useEffect(() => {
    const { client, sessionId, asOf, overlay } = scope;
    if (asOf === null || (overlay && sessionId === null)) return;
    const parsed = (JSON.parse(wanted) as string[]).map(
      (ref) => JSON.parse(ref) as [string, RelationKey],
    );
    if (parsed.length === 0) return;
    let live = true;
    void readRecordNames(
      client,
      { asOf, ...(overlay && sessionId !== null ? { work: { sessionId } } : {}) },
      parsed,
    ).then((found) => {
      if (!live) return;
      setRead({
        scope,
        names: found,
        settled: new Set(parsed.map(([modelId, key]) => recordNameKey(modelId, key))),
      });
    });
    return () => {
      live = false;
    };
  }, [scope, wanted, session?.generation]);
  // Retain names during refreshes within the same scope. A new scope starts loading on render.
  const current = read?.scope === scope ? read : undefined;
  return useMemo(
    () =>
      Object.assign(
        (modelId: string, value: string, type: RelationKey["type"] = "record_id") =>
          current?.names.get(recordNameKey(modelId, { type, value })),
        {
          settled: (modelId: string, value: string, type: RelationKey["type"] = "record_id") =>
            current?.settled.has(recordNameKey(modelId, { type, value })) ?? false,
        },
      ),
    [current],
  );
}
