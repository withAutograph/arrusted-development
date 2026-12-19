# Drafts and Agent Runs

Arrusted separates **staging** a proposed change (`mode: "draft"`) from **committing** it to mainline (`drafts.approve`). Agents default to draft-only writes and attach provenance via `sourceRef` (an agent run ID), while people inspect typed diffs, refine or replace pending drafts, and approve or discard them.

> **Note:** Draft staging, approval/discard/replace, revert, diffs, recent activity, Canvas Save, and agent-run recording work on both policy-absent and policy-enabled schemas. On policy-enabled schemas, every write, draft management, approve, and revert enforces `write ⊆ read`, approval and revert require human authority, and `$historyActorId` / `$historyNotes` on `'history'` grants gate change-set and thread metadata.

## Immutable Draft Replacement Model

Pending drafts are **immutable** in their writes so every proposal remains auditable:

- You can update a pending draft's review notes with `ops.drafts.updateNotes(changeSetId, notes)`.
- To change a pending draft's writes before approval, **replace** it with `ops.drafts.replace(changeSetId, { writes, reason, notes, effectiveStart, idempotencyKey })`.
- Under the hood, `kernel_replace_draft_change_set` runs in a single atomic transaction:
  1. Discards the original draft, preserving its `notes`, recording `discard_reason`, and linking `replaced_by_change_set_id` to the new draft.
  2. Stages the replacement draft with `mode: "draft"`.
  3. If the replacement fails validation or conflicts, rolls back the discard completely so the original draft remains pending and untouched.
  4. Exact retries with the same `idempotencyKey` return the original replacement receipt.
- Discarding a draft with `ops.drafts.discard(changeSetId, { reason })` stores `discard_reason` on `change_set` without overwriting the draft's original `notes`.

## When the schema changes before approval

Approval uses the current permissions and schema. A draft that explicitly
sets a retired option needs correction, even if it sets the same value the
record already held. An unrelated edit can carry that historical value
forward. New required fields and uniqueness rules apply to the proposed
records as a whole. A retired model cannot accept writes, including
pending deletions.

If any write fails validation, the entire draft stays pending with its
original diff. Use the reported field and effective date to prepare a
replacement or discard the draft.

If the draft lacks written-field history, compare the diff with the
original request to identify the intended edits. A diff alone can miss
an explicit choice that matched the old value. Use `ops.drafts.replace`
with just the intended writes and the original effective dates, then
review the replacement before approval. If intent is unclear, leave the
draft pending until the author confirms it.

## End-to-End Example: Agent Proposes, Person Reviews & Approves

```ts
import { randomUUID } from "node:crypto";
import { createOperations } from "./.generated/data-operations";
import { runtime } from "./runtime";

const asOf = new Date().toISOString().slice(0, 10);

// 1. Agent records a run and proposes a typed draft using the generated write builders.
const runId = randomUUID();
const agentOps = createOperations(
  runtime.dataContext({
    actorId: "triage-agent",
    sourceKind: "agent",
    sourceRef: runId,
    authorize: async (capability) => {
      // Enforce your app's agent capability policy (e.g. allow read + draft writes).
      assertAgentCapability(capability);
    },
  }),
);

const run = await agentOps.agentRuns.record({
  runId,
  status: "recorded",
  sourceArtifacts: [{ messageId: "msg-123" }],
});

const existingOrder = await agentOps.order.get({
  key: { type: "record_id", value: orderId },
  asOf,
});

const draft = await agentOps.apply({
  writes: [
    agentOps.order.writes.update(existingOrder!, {
      status: "confirmed",
    }),
  ],
  mode: "draft",
  sourceRef: run.run_id,
  notes: "Customer confirmed via message msg-123",
  effectiveStart: asOf,
  idempotencyKey: `agent-draft-${runId}`,
});

await agentOps.agentRuns.updateStatus({
  runId: run.run_id,
  status: "completed",
  finalOutputs: { draftChangeSetId: draft.id },
});

// 2. Person lists pending agent drafts and inspects the typed, labeled diff.
const reviewerOps = createOperations(
  runtime.dataContext({
    actorId: currentUser.id,
    sourceKind: "human",
    authorize: async (capability) => {
      // Enforce your app's reviewer capability policy (e.g. allow drafts.* + writes).
      assertReviewerCapability(currentUser, capability);
    },
  }),
);

const pending = await reviewerOps.drafts.list({ sourceKind: "agent" });
const diff = await reviewerOps.drafts.diff(draft.id);
// Returns the canonical snake_case ChangeSetDiff enriched with enum
// `before_label`/`after_label` and relation `target_model`.

// 3. Choose one review outcome for the pending draft:

// Option A — Approve as-is:
await reviewerOps.drafts.approve(draft.id);
```

```ts
// Option B — Atomically replace with corrected writes before approving:
const replaced = await reviewerOps.drafts.replace(draft.id, {
  writes: [
    reviewerOps.order.writes.update(existingOrder!, {
      status: "confirmed",
      notes: "Confirmed with updated delivery date",
    }),
  ],
  reason: "Added delivery note",
  notes: "Reviewed and adjusted by operator",
  effectiveStart: asOf,
  idempotencyKey: `replace-${draft.id}`,
});
await reviewerOps.drafts.approve(replaced.id);
```

```ts
// Option C — Discard with a reason (preserving the agent's original `notes`):
await reviewerOps.drafts.discard(draft.id, { reason: "Wrong customer record" });
```
