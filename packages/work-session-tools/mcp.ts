import { todayEffectiveDate } from "@autograph/generated-app-runtime/calendar";
import { randomUUID } from "node:crypto";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import {
  createDataClient,
  getDraftCorrectionConflicts,
  readWorkCreations,
  readWorkDeletions,
  type DataContext,
  type DataDefinition,
  type WorkTarget,
} from "@autograph/generated-app-runtime/data";
import { z } from "zod";
import {
  createSessionInputSchema,
  createWorkSessionToolCore,
  mintedId,
  requiresSubmission,
  submitDraftInputSchema,
  toolError,
} from "./core";
import { largeImportWarning, maxImportBytes, recommendedImportRows } from "./import/csv";
import { fieldHeader, modelLabel } from "./labels";

/** The requested operation when a turn needs a narrower context. */
export type InstructedAction =
  | { kind: "submit_all" }
  | { kind: "publish"; sessionId: string }
  | { kind: "approve"; draftId: number }
  | { kind: "revise"; draftId: number }
  | { kind: "inspect" }
  | { kind: "activity" };

/** An already verified agent: the route authenticates the user before building this. */
export type WorkSessionMcpInput = {
  definition: DataDefinition;
  /**
   * Identity of the client connection, unique per connection: JSON-RPC ids
   * restart with each client session, and with the call id this derives each
   * call's request ID. The authenticated MCP route supplies it (item 3b, from
   * the OAuth grant); the MCP session id is folded in when there is one.
   */
  conversationId: string;
  /** Verified caller identity for keyed session creation across connections. */
  createSessionRetryScope?: string;
  /** Expose draft tools only on a verified connection with submission authority. */
  canSubmitDraft?: boolean;
  canSubmitWholeSession?: boolean;
  canApproveDraft?: boolean;
  /** Publish this connection's staged changes only on the person's instruction. */
  canPublishStaged?: boolean;
  /** Expose revision only on a verified connection explicitly allowed to revise drafts. */
  canReviseDraft?: boolean;
  /** The turn context enforces the person's current draft read access. */
  canInspectDraft?: boolean;
  /** Opt in only when the turn context enforces current activity read access. */
  canReadRecentActivity?: boolean;
  /** Opens the platform agent context for one turn (one turn per tool call). */
  contextForTurn: (turnId: string, action?: InstructedAction) => DataContext;
  server?: { name: string; version: string };
  /** The canvas as an MCP App: its resource and `open_canvas` (item 5b). */
  canvas?: WorkSessionMcpCanvas;
};

/** The canvas resource an app serves to MCP hosts that render views. */
export type WorkSessionMcpCanvas = {
  /**
   * The `ui://` resource's contents, read when the host asks (HTML, MIME
   * type, `_meta.ui`). Absent (the app has no built view): no resources
   * capability and no `resourceUri`; `open_canvas` answers in text only.
   */
  read?(): Promise<{
    uri: string;
    mimeType: string;
    text: string;
    _meta?: Record<string, unknown>;
  }>;
  /** The web canvas address of one session, for clients without views. */
  webLink(sessionId: string): string;
  /** Optional standalone Review address. Never link the author's session as a fallback. */
  reviewLink?(changeSetId: number): string;
};

/** The canvas's MCP Apps resource URI; `open_canvas` names it. */
export const CANVAS_RESOURCE_URI = "ui://autograph/canvas";

export const WORK_SESSION_MCP_INSTRUCTIONS =
  "When the person asks to continue a canvas or work session (by title, recency, or session_id), call list_sessions to find it. When the person asks for a new canvas, you may start one for them with create_session. When the person has no canvas yet, offer them two or three starting canvases (for example a chart of a model by an option column, totals of a money column, a graph following a link) and create the one they pick: create_session, then describe_workspace and add_unit for its units. Work in a canvas session: read records and aggregates through the session, stage values, propose changes in threads, manage your own rules and arrange the canvas's grids, charts and graphs. For one new record in the session, use stage_create, then use its record ID to stage further edits. When asked to submit your own staged work for Review, use submit_draft if available. Choose a unique request_key before submitting and retain it. If the reply is lost, check submission_outcome or retry with the same key and original revision. Never use a fresh key to retry. For mixed work, leave Save to the person unless they explicitly ask you to submit the entire working set and submit_draft offers whole_session. Never broaden a failed request automatically. If submission is unavailable, ask the person to Save from Unsaved changes. Use approve_draft only when available and explicitly instructed to approve the exact proposal. A submission request alone never means approval. For field edits alone you may also use request_save. propose_records and import_csv only prepare JSON proposals for the web Canvas. They do not save or stage records. Name models and columns as describe_workspace does. Field edits, unstaging fields, discarding edits, the as-of date and the canvas layout are last-write-wins and take no revision. For whole-record creations, deletions, Undo and other guarded changes, pass the latest observed session revision. On revision_conflict, re-read the affected changes and retry with the new revision only if the intended action still applies.";
/** The instructions' sentence when the server shows the canvas in the chat. */
export const OPEN_CANVAS_INSTRUCTION =
  "Call open_canvas when the person wants to see or continue working in a session. For batch or CSV imports, prefer open_importer. Follow app conventions or propose one date per row for confirmation. For mixed changes preload effectiveStartColumn, changeLabelColumn and dateSourceColumn. Flag ambiguous identities and moved event dates. Allow repeated keys only for a confirmed changelog with distinct dates. Report counts only from the current preview. The person previews and saves. If the chat cannot display the importer, offer a web Canvas proposal instead.";
const WEB_IMPORT_INSTRUCTION =
  "For batch or CSV imports, offer the person a proposal to paste into Claude proposal in the web Canvas, then preview and save.";

const continueSessionArgs = z.object({
  session: z
    .string()
    .optional()
    .describe("Optional session_id or title; omit to resume your most recent session."),
});

const openCanvasInput = z.object({
  session: z
    .string()
    .min(1)
    .max(200)
    .describe("The session to show: its session_id, or its title."),
});

const reviseDraftInput = z.strictObject({
  change_set_id: z.number().int().positive().describe("Exact saved draft ID named by the person."),
  request_key: z
    .string()
    .refine((key) => key.trim().length > 0, "Choose a nonblank request key.")
    .describe(
      "Unique key for this revision. Retain it and replay the exact request after a lost reply.",
    ),
  corrections: z
    .array(
      z.strictObject({
        modelId: z.string().min(1).describe("model_id from the draft diff."),
        recordId: z.guid().describe("record_id from the draft diff."),
        effectiveStart: z.iso.date().describe("effective_start from the draft diff."),
        values: z
          .record(z.string().min(1), z.unknown())
          .describe(
            "Corrected values keyed by existing proposed field_id. Use null to clear an optional field.",
          ),
      }),
    )
    .describe(
      "Field corrections to the original proposal. Use [] to resolve conflicts without field edits.",
    ),
  resolutions: z
    .array(
      z.strictObject({
        modelId: z.string().min(1),
        recordId: z.guid(),
        observedOrder: z.number().int().positive(),
        choice: z.enum(["keep", "drop"]),
      }),
    )
    .optional()
    .describe(
      "Copy each conflict's modelId, recordId and observedOrder. Choose keep to retain the proposed changes with your corrections, or drop to exclude that record's proposed changes.",
    ),
});

// Canvas host refusals carry a typed code without a prefix in the message.
function instructedErrorCode(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "authorization_denied"
    ? "authorization_denied"
    : toolError(error).error.code;
}

const publicationEnvelope = z.object({
  code: z.string(),
  message: z.string().optional(),
  details: z
    .array(z.object({ code: z.string(), path: z.string().optional(), message: z.string() }))
    .optional()
    .catch(undefined),
});

function publicationRefusal(error: unknown, definition: DataDefinition) {
  const failure =
    error !== null && typeof error === "object" && "envelope" in error
      ? publicationEnvelope.safeParse(error.envelope).data
      : { code: instructedErrorCode(error), message: undefined, details: undefined };
  const code = failure?.code ?? "tool_failed";
  if (code === "contract_validation_failed" && failure?.message === "nothing to Save") {
    return { code, message: "There are no staged changes to publish. Stage changes first." };
  }
  const messages: Record<string, string> = {
    active_schema_missing:
      "The record schema is unavailable. Check the workspace before publishing.",
    authorization_denied:
      "Cannot publish. Check current permissions and leave mixed changes for human Save.",
    schema_drift: "The record schema changed. Reload Canvas and review the staged changes.",
    stale_base: "A staged record changed. Review it before publishing.",
    version_conflict: "A staged record changed. Review it before publishing.",
    record_target_missing:
      "A staged record or a related record is unavailable. Review the affected changes in Canvas.",
    tombstoned_record:
      "A staged record or a related record was deleted. Review the affected changes in Canvas.",
    timeline_conflict:
      "A staged change conflicts with the record history. Review its effective date in Canvas.",
    revision_conflict: "Review the current session before publishing.",
    idempotency_conflict: "The key was already used. Check the original request before proceeding.",
    contract_validation_failed:
      "Publication was refused. Review the staged records for missing required fields and invalid values.",
    constraint_violation:
      "Publication was refused because a staged change violates an app rule. Check the staged values in Canvas.",
    immutable_field:
      "Publication was refused because a staged change edits a field that cannot change after creation.",
    lookup_alias_collision:
      "A staged lookup alias conflicts. Review the staged lookup values in Canvas.",
    lookup_alias_reserved:
      "A staged lookup alias is reserved. Choose another value before publishing.",
    record_key_conflict:
      "Publication was refused because a record identifier conflicts. Review the staged creations in Canvas.",
  };
  if (code === "unique_field_conflict") {
    // Use only public schema labels. Kernel diagnostics can also contain conflicting values.
    const details = failure?.details?.filter((detail) => detail.code === code) ?? [];
    const modelId = details.find((detail) => detail.path === "model")?.message;
    const model = definition.models.find((candidate) => candidate.id === modelId);
    const columns = model?.fields
      .filter((field) => details.some((d) => d.path === "field" && d.message === field.id))
      .map(fieldHeader);
    return {
      code,
      message:
        model && columns?.length
          ? `Publication was refused. Review the staged values for ${modelLabel(model)} (${columns.join(", ")}). The value or combination is already in use.`
          : "Publication was refused because a unique value is already in use. Review the staged values in Canvas.",
    };
  }
  return Object.hasOwn(messages, code)
    ? { code, message: messages[code] }
    : {
        code: "tool_failed",
        message:
          "Publication was not confirmed. Retry only with the same key and original revision.",
      };
}

function draftRevisionError(error: unknown) {
  const code = instructedErrorCode(error);
  const copy: Record<string, string> = {
    authorization_denied: "The connection cannot revise this draft with the current permissions.",
    record_target_missing: "The requested draft or a record in it is unavailable.",
    draft_status_conflict: "The exact draft cannot be revised. Check its current status in Review.",
    contract_validation_failed:
      "Use the original proposal's model, record, date and field IDs. Supply each correction or conflict choice once and retain at least one proposed change.",
    idempotency_conflict:
      "This request key was used for a different request. A retry must match the original request.",
    stale_draft: "The draft has changed records. Check the current proposal in Review.",
  };
  const conflicts = getDraftCorrectionConflicts(error);
  const failure = Object.hasOwn(copy, code)
    ? { code, message: copy[code] }
    : { code: "tool_failed", message: "The requested draft could not be revised." };
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          conflicts.length === 0
            ? failure
            : {
                code,
                message:
                  "Keep your corrections, request key and choices for other records. A conflict marked deleted cannot be kept. Drop it with permission or restore the record separately first. Use the person's instructions on which changed records to keep or drop. Ask for any missing choices, then retry with the latest observed orders.",
                conflicts,
              },
        ),
      },
    ],
  };
}

const openImporterInput = z.object({
  model: z.string().min(1).max(200).describe("Target table id or name to import records into."),
  as_of: z.iso.date().optional().describe("Effective date (YYYY-MM-DD). Defaults to today."),
  save_mode: z
    .enum(["mainline", "draft"])
    .optional()
    .describe('Default save mode ("draft" for review, or "mainline"). Defaults to "draft".'),
  file_name: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Optional source filename label when preloading rows."),
  rows: z
    .array(z.record(z.string(), z.string()))
    .min(1)
    .optional()
    .describe(`Optional pre-parsed rows (512 KiB including mapping). ${largeImportWarning}`),
  mapping: z
    .object({
      model: z.string().min(1).optional(),
      columns: z.record(z.string(), z.string()),
      enumValues: z.record(z.string(), z.record(z.string(), z.string())).optional(),
      relationLookup: z.record(z.string(), z.string()).optional(),
      recordIdColumn: z
        .string()
        .optional()
        .describe(
          "Column of existing Arrusted record UUIDs. Use instead of matchBy for backfills.",
        ),
      history: z
        .boolean()
        .optional()
        .describe(
          "Only for a confirmed changelog with distinct dates and stable IDs or unique text keys.",
        ),
      effectiveStartColumn: z
        .string()
        .optional()
        .describe("Source header with one YYYY-MM-DD effective date per row."),
      useImportDateForBlanks: z
        .boolean()
        .optional()
        .describe("Use the import date for blank cells in the effective date column."),
      changeLabelColumn: z
        .string()
        .optional()
        .describe("Source header with descriptive change labels for preview."),
      dateSourceColumn: z
        .string()
        .optional()
        .describe("Source header with descriptions of where each effective date came from."),
      matchBy: z.string().optional(),
    })
    .optional()
    .describe("Optional proposed ImportMapping for the preloaded rows."),
});

/** The conversation identity for one MCP call: the route's id plus the MCP session, if any. */
export function mcpConversationId(conversationId: string, sessionId: string | undefined): string {
  return JSON.stringify([conversationId, sessionId ?? null]);
}

/** One MCP server exposing the work-session tools to a verified agent. */
export function createWorkSessionMcpServer(input: WorkSessionMcpInput): McpServer {
  const core = createWorkSessionToolCore(input.definition);
  const publicationScope = input.canPublishStaged === true && input.createSessionRetryScope;
  const showsCanvas = input.canvas?.read !== undefined;
  const server = new McpServer(
    input.server ?? { name: "autograph-work-session", version: "1.0.0" },
    {
      capabilities: {
        tools: {},
        prompts: {},
        ...(input.canvas?.read === undefined ? {} : { resources: {} }),
      },
      instructions: [
        WORK_SESSION_MCP_INSTRUCTIONS,
        publicationScope
          ? "Use publish_staged only when explicitly asked to publish your own staged work directly. Never infer publication from a request to save or submit for review. If the reply is lost, repeat the exact request with the original key and revision."
          : "",
        input.canInspectDraft === true
          ? "When asked what a specific saved draft would change, call inspect_draft with its exact change_set_id."
          : "",
        input.canReviseDraft === true
          ? "Use revise_draft only when instructed to correct the exact saved draft. If it returns conflicts, retain your corrections and request_key and resolve them using the person's keep or drop choices. Use the returned Review link for current status."
          : "",
        showsCanvas ? OPEN_CANVAS_INSTRUCTION : WEB_IMPORT_INSTRUCTION,
        input.canvas && !showsCanvas ? "Call open_canvas for a web link to the session." : "",
      ]
        .filter(Boolean)
        .join(" "),
    },
  );
  const openAction =
    input.canvas !== undefined
      ? "call open_canvas to open it, then call describe_workspace, read_entries, read_creations and read_deletions"
      : "call describe_workspace, read_entries, read_creations and read_deletions";
  server.registerPrompt(
    "continue_session",
    {
      title: "Continue a Canvas session",
      description:
        "Resume an existing working session by session_id, title, or most recently updated.",
      argsSchema: continueSessionArgs,
    },
    ({ session }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text:
              session && session.trim().length > 0
                ? `Continue work session "${session.trim()}". Call list_sessions if needed, then ${openAction} to summarize any staged changes and open threads.`
                : `Call list_sessions (note: pinned sessions appear first, so pick the session with the latest updated_at), then ${openAction} to summarize any staged changes and open threads.`,
          },
        },
      ],
    }),
  );
  if (input.canvas !== undefined) registerCanvas(server, input, input.canvas);
  for (const spec of core.tools) {
    if (
      (!input.createSessionRetryScope || input.canSubmitDraft !== true) &&
      requiresSubmission(spec.id)
    )
      continue;
    server.registerTool(
      spec.id,
      {
        title: spec.label,
        description: spec.description,
        inputSchema: fromJsonSchema<Record<string, unknown>>(
          spec.id === "create_session" && input.createSessionRetryScope
            ? createSessionInputSchema(true)
            : spec.id === "submit_draft" && input.canSubmitWholeSession
              ? submitDraftInputSchema(true)
              : spec.inputSchema,
        ),
        annotations: { readOnlyHint: spec.capability === "read_only", destructiveHint: false },
        // A started session shows in the chat, as open_canvas shows one.
        ...(spec.id === "create_session" && showsCanvas
          ? {
              _meta: {
                ui: { resourceUri: CANVAS_RESOURCE_URI },
                "ui/resourceUri": CANVAS_RESOURCE_URI,
              },
            }
          : {}),
      },
      async (args, ctx) => {
        const result = await core.call(spec.id, args, {
          context: input.contextForTurn(
            randomUUID(),
            spec.id === "submit_draft" &&
              input.canSubmitWholeSession === true &&
              args.whole_session === true
              ? { kind: "submit_all" }
              : undefined,
          ),
          conversationId: mcpConversationId(input.conversationId, ctx.sessionId),
          // The JSON-RPC id keeps its type: `1` and `"1"` are different calls.
          callId: ctx.mcpReq.id,
          createSessionRetryScope: input.createSessionRetryScope,
        });
        let payload = result.ok ? result.data : result.error;
        if (result.ok && requiresSubmission(spec.id) && input.canvas?.reviewLink) {
          const receipt = result.data as { change_set_id: number; current_change_set_id?: number };
          const id = receipt.current_change_set_id ?? receipt.change_set_id;
          // Link formatting happens after a successful write. A host error
          // must never make that write look unsuccessful to a caller.
          try {
            payload = { ...receipt, review_url: input.canvas.reviewLink(id) };
          } catch {
            // Return the unmodified receipt.
          }
        }
        if (spec.id === "create_session" && result.ok) {
          const created = result.data as { session_id: string; title: string; as_of: string };
          // Keyed calls can return a session that already exists.
          const action = args.request_key === undefined ? "Started" : "Canvas";
          // The text stands alone for clients without views.
          const link =
            input.canvas === undefined
              ? ""
              : ` Open it on the web: ${input.canvas.webLink(created.session_id)}`;
          return {
            content: [
              {
                type: "text",
                text: `${action} "${created.title}" (session ${created.session_id}), as of ${created.as_of}.${link}`,
              },
            ],
            structuredContent: { session_id: created.session_id },
          };
        }
        const content = [{ type: "text" as const, text: JSON.stringify(payload) }];
        if (spec.id === "record_history" && result.ok) {
          // The limit applies before field expansion and permission checks.
          content.push({
            type: "text",
            text: `History covers up to ${args.limit ?? 50} recent snapshots. Older or restricted history may be absent. The first visible entry need not be the creation.`,
          });
        }
        return { content, ...(result.ok ? {} : { isError: true }) };
      },
    );
  }
  if (input.canReadRecentActivity === true) {
    server.registerTool(
      "recent_activity",
      {
        title: "Recent changes",
        description:
          "List up to 100 recent published changes and pending drafts you can read, newest first. These are change sets, not unique records. If older_changes_possible is true, disclose that older activity may be missing. No private staging or field values.",
        inputSchema: z.strictObject({}),
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
      async () => {
        try {
          const client = createDataClient(
            input.definition,
            input.contextForTurn(randomUUID(), { kind: "activity" }),
          );
          const limit = 100;
          const rows = await client.drafts.recentActivity({
            limit,
            statuses: ["mainline", "draft"],
          });
          const entries = rows.map((row) => ({
            change_set_id: row.change_set_id,
            status: row.status,
            source_kind: row.source_kind,
            created_at: row.created_at,
            applied_at: row.applied_at,
            touched_record_count: row.touched_record_count,
          }));
          const text = JSON.stringify({ entries, older_changes_possible: entries.length >= limit });
          return { content: [{ type: "text", text }] };
        } catch (error) {
          const denied = toolError(error).error.code === "authorization_denied";
          const text = JSON.stringify({
            code: denied ? "authorization_denied" : "tool_failed",
            message: "Recent activity could not be read.",
          });
          return { isError: true, content: [{ type: "text", text }] };
        }
      },
    );
  }
  if (input.canInspectDraft === true) {
    server.registerTool(
      "inspect_draft",
      {
        title: "Inspect one saved draft",
        description:
          "Read the permitted changes in one pending draft by its exact change_set_id. A replacement must be requested by its own ID.",
        inputSchema: { change_set_id: z.number().int().positive() },
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
      async ({ change_set_id }) => {
        const failure = (code: string, message: string) => ({
          isError: true,
          content: [{ type: "text" as const, text: JSON.stringify({ code, message }) }],
        });
        try {
          const client = createDataClient(
            input.definition,
            input.contextForTurn(randomUUID(), { kind: "inspect" }),
          );
          const diff = await client.drafts.diff(change_set_id);
          if (
            diff.change_set_id !== change_set_id ||
            diff.source_change_set_id !== change_set_id ||
            diff.records.length === 0 ||
            diff.records.some((record) => record.stage !== "draft")
          )
            return failure(
              "draft_status_conflict",
              "No pending changes are available for the requested draft.",
            );
          return {
            content: [
              { type: "text", text: JSON.stringify({ change_set_id, records: diff.records }) },
            ],
          };
        } catch (error) {
          const { code } = toolError(error).error;
          return failure(
            code === "authorization_denied" || code === "record_target_missing"
              ? code
              : "tool_failed",
            "The requested draft could not be inspected.",
          );
        }
      },
    );
  }
  if (publicationScope) {
    server.registerTool(
      "publish_staged",
      {
        title: "Publish staged changes",
        description:
          "On explicit instruction only, apply all changes you staged in this session directly, including deletions. This skips Review. Leave mixed work for human Save. Never use as a fallback for a failed submission.",
        inputSchema: z.strictObject({
          session_id: z.guid(),
          expected_revision: z.number().int().nonnegative(),
          request_key: z
            .string()
            .min(1)
            .max(128)
            .regex(/\S/)
            .describe(
              "Choose a unique key before publishing. Retry only with this key and the original revision.",
            ),
        }),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      },
      async ({ session_id, expected_revision, request_key }) => {
        try {
          const context = input.contextForTurn(randomUUID(), {
            kind: "publish",
            sessionId: session_id,
          });
          const { appId, customerId } = context.scope;
          const { change_set_id, submitted_revision, status } = await createDataClient(
            input.definition,
            context,
          ).workSessions.request({
            operation: "publish_staged",
            session_id,
            expected_revision,
            request_id: mintedId(
              JSON.stringify([appId, customerId, publicationScope, session_id]),
              request_key,
              "publish-staged",
            ),
          });
          return {
            content: [
              { type: "text", text: JSON.stringify({ change_set_id, submitted_revision, status }) },
            ],
          };
        } catch (error) {
          return {
            isError: true,
            content: [
              { type: "text", text: JSON.stringify(publicationRefusal(error, input.definition)) },
            ],
          };
        }
      },
    );
  }
  if (input.canApproveDraft === true) {
    server.registerTool(
      "approve_draft",
      {
        title: "Approve one draft",
        description: `Only on the person's explicit instruction, approve this exact draft and apply all its changes.${input.canInspectDraft === true ? " Use inspect_draft on the same change_set_id to review its changes before approval." : ""} Never follow a replacement or infer approval from a request to submit. Success means the draft is approved, including after a retry.`,
        inputSchema: { change_set_id: z.number().int().positive() },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      },
      async ({ change_set_id }) => {
        try {
          const client = createDataClient(
            input.definition,
            input.contextForTurn(randomUUID(), { kind: "approve", draftId: change_set_id }),
          );
          const result = await client.drafts.approve(change_set_id);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({ change_set_id: result.id, status: "approved" }),
              },
            ],
          };
        } catch (error) {
          return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(toolError(error).error) }],
          };
        }
      },
    );
  }
  if (input.canReviseDraft === true) {
    server.registerTool(
      "revise_draft",
      {
        title: "Revise one saved draft",
        description:
          "On the person's instruction, correct fields in this exact saved draft and submit its replacement for Review. The replacement requires its own decision. After a lost reply, retry the exact original request with the same request_key.",
        inputSchema: reviseDraftInput,
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      },
      async ({ change_set_id, request_key, corrections, resolutions }) => {
        try {
          const client = createDataClient(
            input.definition,
            input.contextForTurn(randomUUID(), { kind: "revise", draftId: change_set_id }),
          );
          const result = await client.drafts.replace(change_set_id, {
            idempotencyKey: request_key,
            corrections,
            ...(resolutions === undefined ? {} : { resolutions }),
          });
          const receipt = {
            change_set_id: result.id,
            discarded_change_set_id: result.discarded_change_set_id,
            outcome: "submitted",
            request_key,
          };
          let reviewUrl: string | undefined;
          try {
            reviewUrl = input.canvas?.reviewLink?.(result.id);
          } catch {
            // A host link error must not hide a successful write.
          }
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  ...receipt,
                  ...(reviewUrl === undefined ? {} : { review_url: reviewUrl }),
                }),
              },
            ],
          };
        } catch (error) {
          return draftRevisionError(error);
        }
      },
    );
  }
  return server;
}

/**
 * The canvas resource and `open_canvas`: the tool shows one session in the
 * chat (`_meta.ui.resourceUri`; `structuredContent` names the session for
 * the canvas) and its text stands alone for clients without views. The
 * canvas itself signs in as the person; nothing here carries a token.
 */
function registerCanvas(
  server: McpServer,
  input: WorkSessionMcpInput,
  canvas: WorkSessionMcpCanvas,
) {
  const read = canvas.read;
  if (read !== undefined)
    server.registerResource(
      "canvas",
      CANVAS_RESOURCE_URI,
      {
        title: "Canvas",
        description: "The working-session canvas, acting as the signed-in person.",
        mimeType: "text/html;profile=mcp-app",
      },
      async () => ({ contents: [await read()] }),
    );
  server.registerTool(
    "open_canvas",
    {
      title: "Opening the canvas",
      description:
        read === undefined
          ? "Return a web link and staged change count for a session by id or title."
          : "Show a working session's canvas in the chat, where the person edits, Saves and reviews as themselves. Name the session by id or title.",
      inputSchema: openCanvasInput,
      annotations: { readOnlyHint: true, destructiveHint: false },
      ...(read === undefined
        ? {}
        : {
            _meta: {
              ui: { resourceUri: CANVAS_RESOURCE_URI },
              "ui/resourceUri": CANVAS_RESOURCE_URI,
            },
          }),
    },
    async ({ session }) => {
      const context = input.contextForTurn(randomUUID());
      const work = createDataClient(input.definition, context).workSessions;
      const sessions = await work.request({ operation: "list" });
      const wanted = session.trim().toLowerCase();
      const titled = sessions.filter(
        (candidate) => candidate.title.trim().toLowerCase() === wanted,
      );
      const byId = sessions.find((candidate) => candidate.id === session.trim());
      // Several sessions share the title: never guess; the agent asks for the id.
      if (byId === undefined && titled.length > 1)
        return {
          content: [
            {
              type: "text",
              text: `${titled.length} active sessions are titled "${session}". Ask the person which one, then open it by its id from list_sessions.`,
            },
          ],
          isError: true,
        };
      const found = byId ?? titled[0];
      if (found === undefined)
        return {
          content: [
            {
              type: "text",
              text: `No active session is named "${session}". list_sessions lists them.`,
            },
          ],
          isError: true,
        };
      const summary = await stagedSummary(context, input.definition.schemaVersion, work, found);
      return {
        content: [
          {
            type: "text",
            text: `${found.title}, as of ${String(found.as_of).slice(0, 10)}: ${summary}. Open it on the web: ${canvas.webLink(found.id)}`,
          },
        ],
        structuredContent: { session_id: found.id },
      };
    },
  );
  server.registerTool(
    "open_importer",
    {
      title: "Opening the data importer",
      description:
        read === undefined
          ? "Return import details only. This server has no interactive importer. Use propose_records or import_csv for a web Canvas proposal."
          : "Open the interactive importer with optional rows and a mapping. The person previews and saves. Opening the importer does not stage or save records.",
      inputSchema: openImporterInput,
      annotations: { readOnlyHint: true, destructiveHint: false },
      ...(read === undefined
        ? {}
        : {
            _meta: {
              ui: { resourceUri: CANVAS_RESOURCE_URI },
              "ui/resourceUri": CANVAS_RESOURCE_URI,
            },
          }),
    },
    async ({ model, as_of, save_mode, file_name, rows, mapping }) => {
      const wanted = model.trim().toLowerCase();
      const targetModel = input.definition.models.find(
        (candidate) =>
          candidate.id.toLowerCase() === wanted || candidate.name.trim().toLowerCase() === wanted,
      );
      if (targetModel === undefined) {
        const available = input.definition.models.map((candidate) => candidate.id).join(", ");
        return {
          content: [
            {
              type: "text",
              text: `Unknown table "${model}". Available tables: ${available}.`,
            },
          ],
          isError: true,
        };
      }
      if (rows !== undefined || mapping !== undefined) {
        const payloadBytes = new TextEncoder().encode(JSON.stringify({ rows, mapping })).length;
        if (payloadBytes > maxImportBytes) {
          return {
            content: [
              {
                type: "text",
                text: "Preloaded import payload (rows and mapping) exceeds the 512 KiB limit. Split into smaller batches.",
              },
            ],
            isError: true,
          };
        }
      }
      const effectiveDate = as_of ?? todayEffectiveDate(input.definition.defaultTimeZone ?? "UTC");
      const saveMode = save_mode ?? "draft";
      const headerSet = new Set<string>();
      if (rows !== undefined) {
        for (const row of rows) {
          for (const key of Object.keys(row)) headerSet.add(key);
        }
      }
      const headers = [...headerSet];
      const fileName = file_name ?? "agent-import.csv";
      const summary =
        read === undefined
          ? `Interactive importer view is unavailable in this client. Open the web app to import into ${targetModel.name}, or use propose_records / import_csv to return a proposal JSON.`
          : rows !== undefined
            ? `Opened importer for ${targetModel.name} (${rows.length} preloaded ${rows.length === 1 ? "row" : "rows"}, as of ${effectiveDate}, default mode: ${saveMode}).`
            : `Opened importer for ${targetModel.name} (as of ${effectiveDate}, default mode: ${saveMode}). Upload a CSV file to map and preview.`;
      return {
        content: [
          {
            type: "text",
            text:
              rows && rows.length > recommendedImportRows
                ? summary + " " + largeImportWarning
                : summary,
          },
        ],
        structuredContent: {
          mode: "import",
          model: targetModel.id,
          as_of: effectiveDate,
          save_mode: saveMode,
          ...(rows !== undefined ? { file_name: fileName, headers, rows } : {}),
          ...(mapping !== undefined ? { mapping: { ...mapping, model: targetModel.id } } : {}),
        },
      };
    },
  );
}

/** A Streamable HTTP handler (web-standard fetch) for the app-mounted MCP route. */
export function createWorkSessionMcpHandler(input: WorkSessionMcpInput) {
  return createMcpHandler(() => createWorkSessionMcpServer(input));
}

// Use the same narrow reads as the agent. A new row can be empty or
// have many field entries. Count it once, independently of those entries.
async function stagedSummary(
  context: DataContext,
  schemaVersion: string,
  work: ReturnType<typeof createDataClient>["workSessions"],
  { id: sessionId, revision }: { id: string; revision: number },
) {
  const unavailable =
    "Staged counts unavailable. Check read_entries, read_creations and read_deletions";
  try {
    const created = await readWorkCreations(context, schemaVersion, sessionId);
    const deleted = await readWorkDeletions(context, schemaVersion, sessionId);
    if (created.revision !== revision || deleted.revision !== revision) return unavailable;
    let edits = 0;
    let after: WorkTarget | undefined;
    for (;;) {
      const page = await work.request({
        operation: "entries",
        session_id: sessionId,
        limit: 1000,
        ...(after === undefined ? {} : { after }),
      });
      if (page.revision !== revision) return unavailable;
      for (const entry of page.entries) if (entry.base_version !== null) edits++;
      if (!page.has_more) break;
      if (!page.next) return unavailable;
      after = page.next;
    }
    return `Visible staged changes — field edits: ${edits}, new records: ${created.creations.length}, deletions: ${deleted.deletions.length}`;
  } catch {
    // A restricted connection may still open the session it listed.
    return unavailable;
  }
}
