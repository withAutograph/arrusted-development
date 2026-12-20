// usePublished — load the recent-mainline activity list + fan out per-id
// to /api/diff. Returns the same `DraftWithDiff` shape as useDrafts so the
// card-grouping helpers handle both lists with one code path.
//
import { useCallback, useMemo } from "react";

import type { AppId, CustomerId, KernelClient, RecentActivityEntry } from "@contracts";

import {
  readReviewDiffs,
  useReviewAuthorLoader,
  type ReviewHistoryDecisions,
} from "./review-diffs";
import type { DraftsLoadState } from "./useDrafts";
import { useReviewLoad } from "./useReviewLoad";

// Business writes, including the historical human-source spelling. Omit installer seeds.
const DEFAULT_SOURCE_KINDS = [
  "user",
  "human",
  "agent",
  "work_session",
  "integration",
  "builder-import",
  "revert",
];

export function usePublished(args: {
  client: KernelClient;
  scope: { appId: AppId; customerId: CustomerId };
  limit?: number;
  sourceKinds?: ReadonlyArray<string>;
  models?: ReadonlyArray<string>;
  enabled?: boolean;
  /** Opt in to recorded decisions on the published history diffs. */
  historyDecisions?: ReviewHistoryDecisions;
}): DraftsLoadState {
  const {
    client,
    limit = 25,
    sourceKinds = DEFAULT_SOURCE_KINDS,
    enabled = true,
    historyDecisions,
  } = args;
  const { appId, customerId } = args.scope;
  const includeDecision = historyDecisions !== undefined;
  const authorLoader = useReviewAuthorLoader(historyDecisions?.loadAuthorNames);
  // Equivalent sets should not reload when a parent recreates or reorders arrays.
  const filters = JSON.stringify({
    source_kinds: sourceKinds.toSorted(),
    model_ids: args.models?.toSorted(),
  });
  const read = useCallback(async () => {
    const { source_kinds, model_ids } = JSON.parse(filters) as {
      source_kinds: string[];
      model_ids?: string[];
    };
    if (model_ids?.length === 0) return [];
    const loadAuthorNames = authorLoader.current;
    const entries = await client.postJson<RecentActivityEntry[]>("/api/activity", {
      app_id: appId,
      customer_id: customerId,
      limit,
      statuses: ["mainline"],
      source_kinds,
      ...(model_ids && { model_ids }),
    });
    const diffs = await readReviewDiffs({
      client,
      scope: { appId, customerId },
      ids: entries.map((entry) => entry.change_set_id),
      includeDecision,
      loadAuthorNames,
    });
    return entries.map((entry, idx) => ({
      // Activity does not carry a schema revision id. The card builder accepts
      // the shared draft shape with that field omitted for published entries.
      draft: {
        id: entry.change_set_id,
        actor_id: entry.actor_id,
        source_kind: entry.source_kind,
        source_ref: entry.source_ref,
        change_type_id: entry.change_type_id,
        notes: entry.notes,
        created_at: entry.created_at,
      },
      ...diffs[idx]!,
    }));
  }, [client, appId, customerId, limit, filters, includeDecision, authorLoader]);

  // Avoid showing the previous scope while a different page loads.
  const source = useMemo(() => ({}), [client, appId, customerId, includeDecision, filters]);
  return useReviewLoad(read, enabled, source);
}
