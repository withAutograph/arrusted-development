// useDrafts — load the pending drafts list + fan out per-id to /api/diff.
//
// Layer rules:
//   - Module hook; injects a `KernelClient` rather than importing one.
//   - Parameterized over the app's wire-type aliases (we don't bind to
//     app-narrowed `Schema`, `ChangeSetDiff`, etc. — the substrate shapes
//     in @contracts are sufficient).
//
// Promise.all keeps the round-trip count visible (and lets pages render
// the loading shell without a per-card waterfall once the diffs arrive).

import { useCallback } from "react";

import type { AppId, ChangeSetDiff, CustomerId, DraftSummary, KernelClient } from "@contracts";

import type { DraftWithDiff } from "../helpers/cards";
import { useReviewLoad } from "./useReviewLoad";

export type DraftsLoadState = {
  data: ReadonlyArray<DraftWithDiff>;
  loading: boolean;
  error: unknown | null;
  reload: () => Promise<void>;
  /** A read for the current client and scope succeeded. */
  loaded?: boolean;
};

export function useDrafts(args: {
  client: KernelClient;
  scope: { appId: AppId; customerId: CustomerId };
  // The summary list to read. Defaults to the pending drafts; the Rejected
  // tab reads `/api/drafts/rejected`, which answers the same shape.
  path?: string;
  // When false nothing loads (an app that does not serve `path`).
  enabled?: boolean;
}): DraftsLoadState {
  const { client, scope, path = "/api/drafts", enabled = true } = args;
  const read = useCallback(async () => {
    const summaries = await client.getJson<DraftSummary[]>(path);
    const diffs = await Promise.all(
      summaries.map((summary) =>
        client.postJson<ChangeSetDiff>("/api/diff", {
          app_id: scope.appId,
          customer_id: scope.customerId,
          change_set_id: summary.id,
        }),
      ),
    );
    return summaries.map((draft, idx) => ({ draft, records: diffs[idx]!.records }));
  }, [client, scope.appId, scope.customerId, path]);

  return useReviewLoad(read, enabled);
}
