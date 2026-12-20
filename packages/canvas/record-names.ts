import { useEffect, useMemo, useState } from "react";

import type { DataDefinition } from "@autograph/generated-app-runtime/data";
import { createLabelIndex } from "@autograph/work-session-tools/labels";

import type { CanvasClient, CanvasListInput } from "./client";
import { threadAnchor } from "./comment-mode";
import {
  isCanonicalRecordId,
  RECORD_ID_FILTER_LIMIT,
  recordTitle,
  relationKey,
  relationKeyFilter,
  relationKeyId,
  titleField,
  type RelationKey,
} from "./record-values";
import type { CanvasThread } from "./threads";
import type { CanvasSession } from "./use-canvas-session";

/** A record to name: its model and its key. */
export type RecordRef = readonly [modelId: string, key: RelationKey];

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
  session: Pick<CanvasSession, "session" | "generation">,
  refs: readonly RecordRef[],
  { overlay = true }: { overlay?: boolean } = {},
) {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  /** Keys the last completed read covered: named or not, they are no longer loading. */
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const wanted = JSON.stringify([...new Set(refs.map((ref) => JSON.stringify(ref)))].toSorted());
  const sessionId = session.session?.id ?? null;
  const asOf = session.session?.as_of ?? null;
  useEffect(() => {
    if (sessionId === null || asOf === null) return;
    const parsed = (JSON.parse(wanted) as string[]).map(
      (ref) => JSON.parse(ref) as [string, RelationKey],
    );
    if (parsed.length === 0) return;
    let live = true;
    const labels = createLabelIndex(client.definition);
    const byModel = new Map<string, RelationKey[]>();
    for (const [modelId, key] of parsed) {
      const keys = byModel.get(modelId);
      if (keys === undefined) byModel.set(modelId, [key]);
      else keys.push(key);
    }
    const reads = Array.from(byModel, async ([modelId, keys]) => {
      const model = labels.modelById(modelId);
      if (model === undefined) return [];
      const title = titleField(model);
      const read = async (filter: NonNullable<CanvasListInput["where"]>[number], limit: number) => {
        try {
          const records = await client.data.list(modelId, {
            asOf,
            select: title === undefined ? ["id"] : ["id", title.name],
            ...(overlay ? { work: { sessionId } } : {}),
            where: [filter],
            limit,
          });
          return records.map(
            (record) =>
              [
                `${modelId}:${relationKeyId({ type: "record_id", value: record.id })}`,
                recordTitle(model, record),
              ] as const,
          );
        } catch {
          return [];
        }
      };
      const ids: string[] = [];
      const batches: ReturnType<typeof read>[] = [];
      for (const key of keys) {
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
    void Promise.all(reads).then((found) => {
      if (!live) return;
      setNames(new Map(found.flat()));
      setSettled(new Set(parsed.map(([modelId, key]) => `${modelId}:${relationKeyId(key)}`)));
    });
    return () => {
      live = false;
    };
  }, [client, sessionId, asOf, wanted, overlay, session.generation]);
  return useMemo(
    () =>
      Object.assign(
        (modelId: string, value: string, type: RelationKey["type"] = "record_id") =>
          names.get(`${modelId}:${relationKeyId({ type, value })}`),
        {
          settled: (modelId: string, value: string, type: RelationKey["type"] = "record_id") =>
            settled.has(`${modelId}:${relationKeyId({ type, value })}`),
        },
      ),
    [names, settled],
  );
}
