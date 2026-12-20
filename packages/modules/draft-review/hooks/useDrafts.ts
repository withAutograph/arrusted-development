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

import type { AppId, CustomerId, DraftSummary, KernelClient } from "@contracts";

import type { DraftWithDiff } from "../helpers/cards";
import {
  readReviewDiffs,
  useReviewAuthorLoader,
  type ReviewHistoryDecisions,
} from "./review-diffs";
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
  /** Opt in for the historical list read by the Rejected tab. */
  historyDecisions?: ReviewHistoryDecisions;
}): DraftsLoadState {
  const { client, path = "/api/drafts", enabled = true, historyDecisions } = args;
  const { appId, customerId } = args.scope;
  const includeDecision = historyDecisions !== undefined;
  const authorLoader = useReviewAuthorLoader(historyDecisions?.loadAuthorNames);
  const read = useCallback(async () => {
    const loadAuthorNames = authorLoader.current;
    const summaries = await client.getJson<DraftSummary[]>(path);
    const diffs = await readReviewDiffs({
      client,
      scope: { appId, customerId },
      ids: summaries.map((summary) => summary.id),
      includeDecision,
      loadAuthorNames,
    });
    return summaries.map((draft, idx) => ({ draft, ...diffs[idx]! }));
  }, [client, appId, customerId, path, includeDecision, authorLoader]);

  return useReviewLoad(read, enabled);
}
