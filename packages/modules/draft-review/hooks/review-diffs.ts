import { useLayoutEffect, useRef } from "react";
import type { AppId, ChangeSetDiff, CustomerId, KernelClient } from "@contracts";

import type { DraftWithDiff } from "../helpers/cards";

/** Opt in to recorded decisions on historical diffs. */
export type ReviewHistoryDecisions = {
  /** Resolve visible decision actor IDs through the app's existing name source. */
  loadAuthorNames?: (actorIds: readonly string[]) => Promise<void>;
};

/** Name lookup follows the last committed callback without changing the diff reader. */
export function useReviewAuthorLoader(load: ReviewHistoryDecisions["loadAuthorNames"]) {
  const loader = useRef(load);
  useLayoutEffect(() => {
    loader.current = load;
  }, [load]);
  return loader;
}

export async function readReviewDiffs({
  client,
  scope,
  ids,
  includeDecision,
  loadAuthorNames,
}: {
  client: KernelClient;
  scope: { appId: AppId; customerId: CustomerId };
  ids: readonly number[];
  includeDecision: boolean;
  loadAuthorNames?: ReviewHistoryDecisions["loadAuthorNames"];
}): Promise<Pick<DraftWithDiff, "records" | "decision" | "agent_involvement" | "reversal">[]> {
  const diffs = await Promise.all(
    ids.map((id) =>
      client.postJson<ChangeSetDiff>("/api/diff", {
        app_id: scope.appId,
        customer_id: scope.customerId,
        change_set_id: id,
        ...(includeDecision ? { include_decision: true } : {}),
      }),
    ),
  );
  if (includeDecision && loadAuthorNames) {
    const actorIds = new Set<string>();
    for (const { decision } of diffs) {
      if (decision?.actor_id) actorIds.add(decision.actor_id);
    }
    if (actorIds.size > 0) {
      try {
        await loadAuthorNames([...actorIds]);
      } catch {
        // A name source failure must leave the recorded outcome and time readable.
      }
    }
  }
  return diffs.map(
    ({ records, decision, agent_involvement, change_set_id, source_change_set_id }) => {
      // The kernel marks all target rows reverted together. The separate reversal
      // diff reads those same rows through its source change set.
      const reversal =
        source_change_set_id !== change_set_id
          ? "reversal"
          : records.length > 0 && records.every((record) => record.stage === "reverted")
            ? "reverted"
            : undefined;
      return {
        ...(agent_involvement ? { agent_involvement } : {}),
        records,
        ...(includeDecision && decision ? { decision } : {}),
        ...(reversal ? { reversal } : {}),
      };
    },
  );
}
