// usePublished — load the recent-mainline activity list + fan out per-id
// to /api/diff. Returns the same `DraftWithDiff` shape as useDrafts so the
// card-grouping helpers handle both lists with one code path.
//
// Layer rules:
//   - Module hook; injects a `KernelClient` rather than importing one.
//   - Apps thread their own `source_kinds` filter (defaults below to the
//     human/agent UI-originated subset — see comment) so seed/import traffic
//     doesn't drown the real user history.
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

// Stable default for `sourceKinds`. Defining inline in the destructure
// would mint a fresh array per render — `reload`'s useCallback dep
// would see a new identity each render, the `useEffect(..., [reload])`
// would fire perpetually, and the loader would loop. Module-level
// constant keeps identity stable across renders.
const DEFAULT_SOURCE_KINDS: ReadonlyArray<string> = ["user", "agent", "revert"];

export function usePublished(args: {
  client: KernelClient;
  scope: { appId: AppId; customerId: CustomerId };
  // Cap on the recent_activity response. The kernel default returns the
  // full history; review surfaces are not audit logs. Defaults to 25.
  limit?: number;
  // Provenance INCLUDE filter forwarded to /api/activity (`source_kinds`).
  // The kernel writes seed imports with `source_kind: "seed"` style
  // values; leaving them in drowns user-originated history. Apps thread
  // the values they DO want to surface here. Defaults to `["user",
  // "agent", "revert"]` to cover human grid saves, agent-staged saves,
  // and `/api/revert`.
  //
  // CONTRACT: the hook internally memoizes `sourceKinds` by stringified
  // contents, so callers do NOT need to wrap their array in `useMemo`.
  // A fresh array literal each render is fine — the `useCallback` deps
  // below see a stable identity until the CONTENTS actually change. This
  // prevents the perpetual-reload loop that would otherwise fire when a
  // parent component re-renders for unrelated reasons.
  sourceKinds?: ReadonlyArray<string>;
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
  // Stabilize `sourceKinds` against caller-supplied reference churn —
  // see the prop-doc above for the rationale. The dep is the JSON
  // stringification of a SORTED copy so callers swapping element order
  // (e.g. `["ui","revert"]` vs `["revert","ui"]`) collapse to the same
  // memo key — order doesn't affect the kernel filter (`source_kinds`
  // is a set on the wire), so a spurious reload from a reorder would
  // burn an unnecessary round-trip. The wire payload still uses the
  // sorted form for the same reason (deterministic request bodies →
  // friendlier to any future request-fingerprint cache).
  //
  // `toSorted()` preserves the caller's array while giving the wire path
  // deterministic ordering.
  const sourceKindsKey = JSON.stringify(sourceKinds.toSorted());
  const sourceKindsStable = useMemo(
    // The returned reference is the SORTED copy, not the caller's
    // original, so downstream `reload`'s body sees a stable
    // element-order across renders too.
    () => sourceKinds.toSorted(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sourceKindsKey],
  );
  const read = useCallback(async () => {
    const loadAuthorNames = authorLoader.current;
    const entries = await client.postJson<RecentActivityEntry[]>("/api/activity", {
      app_id: appId,
      customer_id: customerId,
      limit,
      statuses: ["mainline"],
      source_kinds: sourceKindsStable,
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
  }, [client, appId, customerId, limit, sourceKindsStable, includeDecision, authorLoader]);

  // Keep rows during a filter refresh, but never carry them across workspaces.
  const source = useMemo(() => ({}), [client, appId, customerId, includeDecision]);
  return useReviewLoad(read, enabled, source);
}
