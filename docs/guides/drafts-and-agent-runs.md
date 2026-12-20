# Drafts and Agent Runs

Staging an edit in a Canvas work session keeps it out of the review queue.
Submitting with `mode: "draft"` creates a durable proposal that authorized
reviewers can see immediately. A registered background job can submit a draft
directly and attach its run ID as `sourceRef`. A person can inspect the diff,
approve the proposal, replace it or discard it.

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

## Follow a replacement after a restart

Keep the proposal ID from the original receipt. Replaying the same request
returns that receipt even when a reviewer has replaced the proposal. A
filter for pending agent drafts can miss the correction because the person
who made it is the new author.

With the job's authorized `agentOps` client and the stored `proposalId`,
follow one replacement at a time. The original diff records the outcome.
Its discarded summary points to the next proposal.

```ts
const original = await agentOps.drafts.diff(proposalId, { includeDecision: true });
if (original.decision?.outcome === "replaced") {
  const discarded = await agentOps.drafts.list({ status: "discarded" });
  const nextId = discarded.find((item) => item.id === proposalId)?.replaced_by_change_set_id;
  if (nextId == null) throw new Error("Replacement unavailable");
  const next = await agentOps.drafts.diff(nextId, { includeDecision: true });
  // Inspect next.records and next.decision. If replaced again, follow nextId.
}
```

Each read uses current permissions. If the summary is missing or a read
is denied, report the outcome as unknown to the job. Starting a new write
with another key could duplicate the work. An absent decision alone does
not establish that a proposal is pending. Check the current drafts list
before offering an action.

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
