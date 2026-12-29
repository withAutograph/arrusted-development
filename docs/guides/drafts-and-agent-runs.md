# Drafts and Agent Runs

Staging an edit in a Canvas work session keeps it out of the review queue.
Submitting with `mode: "draft"` creates a durable proposal that authorized
reviewers can see immediately. A registered background job can submit a draft
directly and attach its run ID as `sourceRef`. A person can inspect the diff,
approve the proposal, replace it or discard it.

> **Note:** Draft staging, approval/discard/replace, revert, diffs, recent activity, Canvas Save, and agent-run recording work on both policy-absent and policy-enabled schemas. On policy-enabled schemas, every write, draft management, approve, and revert enforces `write ⊆ read`, approval and revert require human authority, and `$historyActorId` / `$historyNotes` on `'history'` grants gate change-set and thread metadata.

## Immutable Draft Replacement Model

A pending draft’s writes are immutable so the original proposal remains auditable.

- You can update a pending draft's review notes with `ops.drafts.updateNotes(changeSetId, notes)`.
- Use [targeted corrections](#correct-one-field-in-a-saved-proposal) to change previously proposed fields while carrying forward the rest of the writes. Use `ops.drafts.replace(changeSetId, { writes, effectiveStart, idempotencyKey })` when you need to supply the entire replacement proposal.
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

## Example using the starter’s Note model

Supply your app’s server runtime and authorizers, a readable existing
note ID, the delivery date and the current reviewer. Save the original
write and its key with the task so a new run can retry it unchanged.

```ts
import { randomUUID } from "node:crypto";
import { createOperations } from "./.generated/release/data-operations";
import { runtime } from "./runtime";

const asOf = deliveryDate;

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

const existingNote = await agentOps.note.get({
  key: { type: "record_id", value: noteId },
  asOf,
});
if (!existingNote) throw new Error("Note unavailable");

const draft = await agentOps.apply({
  writes: [
    agentOps.note.writes.update(existingNote, {
      title: "Delivery confirmed",
      body: "Delivery confirmed for Tuesday",
    }),
  ],
  mode: "draft",
  sourceRef: run.run_id,
  notes: "Delivery confirmed via message msg-123",
  effectiveStart: asOf,
  idempotencyKey: `delivery-msg-123-${noteId}`,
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
const diff = await reviewerOps.drafts.diff(draft.id, { includeProposedFields: true });
// Returns the canonical snake_case ChangeSetDiff enriched with enum
// `before_label`/`after_label` and relation `target_model`.
```

A diff can include edits published since submission. Use `proposed: true` to
identify the draft's own declared field changes. Keep `relation_list` and
custom-field changes visible because those diffs have no proposed marker.

For an unchanged proposal, call `reviewerOps.drafts.approve(draft.id)`
after review. To discard it, call
`reviewerOps.drafts.discard(draft.id, { reason: "Wrong note" })`.

If `approve` fails with `stale_draft` because a record changed after the draft
was saved, extract the conflicts with `getDraftCorrectionConflicts(error)`, let
the reviewer choose `"keep"` or `"drop"` for each changed record, and pass
`corrections: []` with `resolutions` to `drafts.replace` (or call
`drafts.discard` if every proposed record is dropped, since empty replacements
are rejected with `contract_validation_failed`). Inspect the replacement diff
using the same proposed-field markers before approving `replacement.id`.

```ts
import { getDraftCorrectionConflicts, type DraftCorrectionConflict } from "arrusted/data";

declare function chooseResolution(conflict: DraftCorrectionConflict): "keep" | "drop";

const idempotencyKey = randomUUID(); // persist before calling if retrying a lost response

try {
  await reviewerOps.drafts.approve(draft.id);
} catch (error) {
  const conflicts = getDraftCorrectionConflicts(error);
  if (conflicts.length === 0) throw error;
  const resolutions = conflicts.map((conflict) => ({
    ...conflict,
    choice: conflict.deleted ? ("drop" as const) : chooseResolution(conflict),
  }));
  // If every record in the draft is dropped, discard the original draft instead.
  const droppedKeys = new Set(
    resolutions
      .filter((resolution) => resolution.choice === "drop")
      .map((resolution) => `${resolution.modelId}:${resolution.recordId}`),
  );
  const allDropped =
    diff.records.length > 0 &&
    diff.records.every((record) => droppedKeys.has(`${record.model_id}:${record.record_id}`));
  if (allDropped) {
    await reviewerOps.drafts.discard(draft.id, { reason: "All proposed records dropped" });
  } else {
    const replacement = await reviewerOps.drafts.replace(draft.id, {
      idempotencyKey,
      corrections: [],
      resolutions,
    });
    const replacementDiff = await reviewerOps.drafts.diff(replacement.id, {
      includeProposedFields: true,
    });
    // After confirming replacementDiff.records, approve replacement.id separately.
  }
}
```

> **After `arrusted migrate`:** Each recorded agent run is pinned to the
> active `schema_revision_id`. If a migration activates a new schema while a job
> is running, record a new agent run with a new `runId`, then recreate the
> `agentOps` context (or pass the new `runId` as `sourceRef` on each write).
> A matching replay of `agentRuns.record` with the old `runId` retains the old
> revision; a conflicting payload fails with `agent_run_conflict`.

## Add information from the same evidence

Suppose the delivery note above was approved and a later pass finds a tracking
number in the same message. Record a new run with the same
`sourceArtifacts: [{ messageId: "msg-123" }]` and use its run ID as `sourceRef`.
Read the note at the intended date. Propose the revised body with
`agentOps.note.writes.update(note.id, { body }, { ifVersion: note.$version })` on the
agent's operations client, using `apply` in draft mode with a new key for this
correction. Preserve the existing text when adding the number.

Retry that correction with the same key and original inputs. If someone
edited the note in the meantime and the version check fails, reread the note
and reconcile the edits before proposing a new change. If the first draft
is still pending, revise that proposal instead.

## Correct one field in a saved proposal

After reviewing the draft above, use its model ID, record ID, effective
start, and field ID to correct the body. The proposed title carries forward.

```ts
import type { CorrectDraftInput } from "arrusted/data";

const correction: CorrectDraftInput = {
  idempotencyKey: `correct-body-${draft.id}`,
  corrections: [{
    modelId: "note",
    recordId: existingNote.id,
    effectiveStart: asOf,
    values: { body: "Delivery confirmed for Wednesday" },
  }],
};
const replacement = await reviewerOps.drafts.replace(draft.id, correction);
const replacementDiff = await reviewerOps.drafts.diff(replacement.id, { includeProposedFields: true });
```

Targeted correction requires proposals with explicit record IDs and fixed
`YYYY-MM-DD` effective dates. Use writable standard fields already present in
the proposal. To edit a custom field, supply the full replacement through
`drafts.replace` with `writes`. For targeted corrections, use application
values such as a boolean, a decimal string for a number, or a record ID
key such as `{ type: "record_id", value: companyId }` for a relation.
Use `null` to clear an optional field. Targeted corrections carry forward
the original change type and custom fields. The original proposal retains
its notes. The host authorizes both `drafts.replace` and `drafts.approve`,
and the kernel checks all reconstructed writes. Review the replacement
and approve its ID only after a separate decision.

If `drafts.replace` fails, use `getDraftCorrectionConflicts(error)` from
`arrusted/data` to read any changed records. Let the reviewer choose
`keep` or `drop` for each record. For each entry in `resolutions`, pass only
`modelId`, `recordId`, `observedOrder` from the conflict and the reviewer’s
`choice`. Omit edits for dropped records and retain at least one proposed write. If no conflicts
are returned, handle the original error. After a lost response, retry
with the same key and the exact input, including any resolutions you sent.

### Correct a proposal through MCP

On an explicit instruction to revise an exact pending proposal, a connection
with revision permission can use the discovered `revise_draft` tool.
Pass the saved proposal ID and a new request key. For a proposal with this
Note record and date, the tool arguments look like this.

```json
{
  "change_set_id": 42,
  "request_key": "correct-body-42",
  "corrections": [
    {
      "modelId": "note",
      "recordId": "912cf278-f14e-4e78-8814-28ad6704f0ea",
      "effectiveStart": "2026-01-15",
      "values": { "body": "Delivery confirmed for Wednesday" }
    }
  ]
}
```

If the tool returns conflicts, use the person’s `keep` or `drop` choices
and pass each conflict’s `modelId`, `recordId`, and `observedOrder` with
its `choice` in `resolutions`. After a lost response, retry the exact
arguments with the same `request_key`. The receipt gives the replacement
`change_set_id` and, when the host supplies it, a Review link. The
replacement is pending. Delegated approval requires separate permission
and a separate instruction for that proposal.

## Expose an app save as a domain MCP tool

Use the packaged Canvas MCP route (`/<appId>/api/mcp`) for general table
exploration, private workspace staging, draft inspection/revision, and
interactive CSV imports. Mount a **separate** app-owned route beneath the
Canvas MCP resource path (for example `app/starter/api/mcp/domain/route.ts`,
i.e. `/<appId>/api/mcp/domain`) so `agentBearerChallenge()`'s advertised OAuth
resource (`<origin>/<appId>/api/mcp`) is a path prefix of the route and standard
MCP clients accept it. Use this when you want typed domain tools that reuse the
same save functions and `zod` input validation as your custom pages.

Install `@modelcontextprotocol/server` and `zod` (`bun add @modelcontextprotocol/server zod`).
The example below uses the starter app's `@/app/data/auth`, `@/app/data/pool`, and `@/schema`
modules directly:

```ts
// app/starter/api/mcp/domain/route.ts
import { createHash } from "node:crypto";
import path from "node:path";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { agentBearerChallenge } from "arrusted/auth/agent";
import {
  createPostgresDataContext,
  KernelFailure,
  verifyCheckedRelease,
} from "arrusted/server";
import { createOperations } from "@/schema";
import { appId, getIdentity, requiredEnv } from "@/app/data/auth";
import { ResilientPool } from "@/app/data/pool";

let pool: ResilientPool | undefined;
function dataPool() {
  return (pool ??= new ResilientPool({
    connectionString: requiredEnv("APP_DATABASE_URL"),
    max: 10,
  }));
}
function verifyRelease() {
  verifyCheckedRelease(
    path.resolve(process.cwd(), ".generated/release"),
    path.resolve(process.cwd(), "schema/app.cue"),
  );
}

const saveNoteInput = z.object({
  requestKey: z.string().min(16).max(128),
  effectiveDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => {
      const [year, month, day] = value.split("-").map(Number);
      const parsed = new Date(Date.UTC(year!, month! - 1, day!));
      return (
        parsed.getUTCFullYear() === year &&
        parsed.getUTCMonth() === month! - 1 &&
        parsed.getUTCDate() === day
      );
    }, "Must be a valid calendar date (YYYY-MM-DD)."),
  title: z.string().min(1),
  body: z.string().optional(),
});

function stableNoteId(customerId: string, actorId: string, requestKey: string): string {
  const bytes = createHash("sha256")
    .update(JSON.stringify([customerId, actorId, "domain-note", requestKey]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function createDomainMcpHandler(
  scope: { actorId: string; customerId: string },
  authorize: (capability: string) => Promise<void>,
) {
  return createMcpHandler(() => {
    const server = new McpServer(
      { name: `${appId}-domain-tools`, version: "1.0.0" },
      { capabilities: { tools: {} } },
    );

    server.registerTool(
      "propose_note",
      {
        title: "Propose a note",
        description:
          "Save a new note as a draft for human review. Reuse requestKey and effectiveDate on retry to avoid duplicates.",
        inputSchema: saveNoteInput,
      },
      async ({ requestKey, effectiveDate, ...input }) => {
        // Reuse the caller's requestKey, derived record UUID, and explicit effectiveDate so a retry recovers the same run and draft.
        const runId = requestKey;
        const noteId = stableNoteId(scope.customerId, scope.actorId, requestKey);
        try {
          const ops = createOperations(
            createPostgresDataContext({
              pool: dataPool(),
              appId,
              customerId: scope.customerId,
              actorId: scope.actorId,
              sourceKind: "agent",
              sourceRef: runId,
              verifyRelease,
              authorize,
            }),
          );
          await ops.agentRuns.record({ runId, status: "recorded", sourceArtifacts: [] });
          const draft = await ops.apply({
            writes: [ops.note.writes.create(input, { id: noteId })],
            mode: "draft",
            sourceRef: runId,
            effectiveStart: effectiveDate,
            idempotencyKey: `domain-note-${requestKey}`,
          });
          // Best-effort completion marker: never hide a committed draft receipt on replay,
          // and leave failed attempts in "recorded" so retrying the same requestKey succeeds.
          await ops.agentRuns.updateStatus({ runId, status: "completed" }).catch(() => {});
          return {
            content: [{ type: "text", text: `Draft #${draft.id} submitted for review.` }],
          };
        } catch (error) {
          if (error instanceof KernelFailure) {
            return {
              isError: true,
              content: [{ type: "text", text: error.message }],
            };
          }
          console.error("Domain MCP tool failed", { tool: "propose_note", requestKey, error });
          return {
            isError: true,
            content: [{ type: "text", text: "Unable to save draft. Please try again later." }],
          };
        }
      },
    );

    return server;
  });
}

export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/iu)?.[1];
  if (!token) {
    return Response.json(
      { error: "auth_required" },
      {
        status: 401,
        headers: {
          "cache-control": "no-store",
          "www-authenticate": agentBearerChallenge({
            publicOrigin: requiredEnv("BETTER_AUTH_URL"),
            appId,
          }),
        },
      },
    );
  }
  let grant: Awaited<ReturnType<ReturnType<typeof getIdentity>["grant"]>>;
  try {
    grant = await getIdentity().grant(token, "work_session");
  } catch (error) {
    const status =
      error !== null && typeof error === "object" && "status" in error ? error.status : undefined;
    if (status === 401 || status === 403) {
      return Response.json(
        { error: status === 401 ? "auth_required" : "forbidden" },
        {
          status,
          headers: {
            "cache-control": "no-store",
            ...(status === 401
              ? {
                  "www-authenticate": agentBearerChallenge({
                    publicOrigin: requiredEnv("BETTER_AUTH_URL"),
                    appId,
                  }),
                }
              : {}),
          },
        },
      );
    }
    throw error;
  }
  if (grant.canSubmitDraft !== true) {
    return Response.json(
      { error: "forbidden", message: "This grant does not allow draft submission." },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }
  const ALLOWED_DOMAIN_MCP_CAPABILITIES = new Set([
    "agentRuns.record",
    "agentRuns.updateStatus",
    "note.create",
  ]);
  const handler = createDomainMcpHandler(
    { actorId: grant.actor.actorId, customerId: grant.organizationId },
    async (capability) => {
      if (!ALLOWED_DOMAIN_MCP_CAPABILITIES.has(capability)) {
        throw new Error(`Capability not permitted for domain MCP route: ${capability}`);
      }
      // Recheck membership and OAuth consent before every data operation.
      const currentGrant = await getIdentity().grant(token, "work_session");
      if (
        currentGrant.actor.actorId !== grant.actor.actorId ||
        currentGrant.organizationId !== grant.organizationId ||
        currentGrant.canSubmitDraft !== true
      ) {
        throw new Error("Grant no longer permits draft submission.");
      }
    },
  );
  return handler.fetch(request);
}
```

Use the same `saveNoteInput` schema and write builder in your custom page's
server action so both doors share validation, authorization, and kernel audit
history. Do not leak raw database errors from tool handlers; return
`KernelFailure.message` for refused writes.
