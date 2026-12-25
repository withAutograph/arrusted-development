import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { kernelCall, KernelFailure } from "../kernel-client/postgres";
import { setTimeout as delay } from "node:timers/promises";
import type { DataContext, DataSession } from "./data";

export type PostgresDataContext = DataContext & {
  /** One verified Server Action may perform multiple generated operations in this DB transaction. */
  requestTransaction<T>(
    run: () => Promise<T>,
    options?: { isolationLevel?: "repeatable read" },
  ): Promise<T>;
};
export type PostgresDataContextInput = {
  /** null binds explicit app admission, never a synthetic business role. */
  actorBinding?: { role: string | null; fenceGeneration: number };
  actorId: string;
  /**
   * The platform agent context: every transaction is marked as agent work for
   * one turn (`kernel.actor_kind`, `kernel.turn_id`). The kernel then treats the
   * caller as an agent. Connected submission requires explicit host authority; calls rely on
   * session revisions and request IDs.
   */
  agent?: {
    turnId: string;
    /** Stable identifier from the host's verified connection, never a tool argument or bearer token. */
    grantId?: string;
    /** Host-verified authority for submitting this connection’s own draft and reading its outcome. */
    canSubmitDraft?: boolean;
    /** Host permits instructed submission of the entire working set, including human edits. */
    canSubmitWholeSession?: boolean;
    /** Exact draft the host permits this agent to approve on the person's instruction. */
    approveDraftId?: number;
    /** Exact draft this agent may correct without approving it. */
    reviseDraftId?: number;
    /** Exact session the host permits this connection to publish on the person's instruction. */
    publishSessionId?: string;
  };
  appId: string;
  authorize: DataContext["authorize"];
  customerId: string;
  pool: Pool;
  /** Closed read entrypoint surface; preserves the kernel actor-binding SHARE locks. */
  readOnly?: boolean;
  sourceKind: string;
  /** Default provenance reference (e.g. an agent run ID) carried on writes through this context. */
  sourceRef?: string;
  verifyRelease: () => void;
};

const readOperations = new Set([
  "kernel_list_draft_change_sets",
  "kernel_read_draft_change_set",
  "kernel_read_active_schema_revision",
  "kernel_read_runtime_release_observability",
  "kernel_read_actor_binding",
  "kernel_read_actor_access",
  "kernel_read_visible_records",
  "kernel_read_visible_record",
  "kernel_read_visible_records_by_text_fields",
  "kernel_read_visible_records_by_model",
  "kernel_data_query",
  "kernel_change_set_diff",
  "kernel_field_history",
  "kernel_recent_activity",
  "kernel_lookup_list",
  "kernel_lookup_resolve_batch",
  "kernel_lookup_hydrate",
  "kernel_lookup_reference_count",
  "kernel_schema_revision_is_active_with_materialized_tables",
]);

/** Verified host context is bound on one connection for the entire operation. */
export function createPostgresDataContext(input: PostgresDataContextInput): PostgresDataContext {
  const { pool, appId, customerId, actorId, sourceKind, sourceRef, authorize, verifyRelease } =
    input;
  const readOnly = input.readOnly === true;
  if (sourceRef !== undefined && (typeof sourceRef !== "string" || !sourceRef.trim())) {
    throw new Error("sourceRef must be a non-empty string");
  }
  if (sourceKind === "agent" && input.agent === undefined && sourceRef === undefined) {
    throw new Error("Agent data context requires a non-empty sourceRef");
  }
  const actorBinding =
    input.actorBinding === undefined
      ? undefined
      : Object.freeze({
          fenceGeneration: input.actorBinding.fenceGeneration,
          role: input.actorBinding.role,
        });
  const agentTurn = input.agent?.turnId;
  if (input.agent !== undefined) {
    if (
      typeof agentTurn !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(agentTurn)
    )
      throw new Error("The agent turn must be a lowercase UUID");
  }
  // Keep the provider's identifier out of stored work and transaction settings.
  const grantId = input.agent?.grantId;
  if (grantId !== undefined && (typeof grantId !== "string" || !grantId.trim()))
    throw new Error("An agent grant identifier must be nonempty");
  const grantScope =
    grantId === undefined ? "" : createHash("sha256").update(grantId).digest("hex");
  const canSubmitDraft = grantId !== undefined && input.agent?.canSubmitDraft === true;
  const canSubmitWholeSession = canSubmitDraft && input.agent?.canSubmitWholeSession === true;
  const approveDraftId = input.agent?.approveDraftId;
  const reviseDraftId = input.agent?.reviseDraftId;
  if (reviseDraftId !== undefined && approveDraftId !== undefined)
    throw new Error("Choose one instructed action per transaction");
  const draftId = approveDraftId ?? reviseDraftId;
  if (draftId !== undefined && (!grantId || !Number.isSafeInteger(draftId) || draftId <= 0))
    throw new Error("An instructed action requires a verified connection and a positive draft ID");
  const publishSessionId = input.agent?.publishSessionId;
  if (
    publishSessionId !== undefined &&
    (!grantId ||
      typeof publishSessionId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(publishSessionId))
  )
    throw new Error(
      "Instructed publication requires a verified connection and a lowercase session UUID",
    );
  const activeTransaction = new AsyncLocalStorage<{
    session: DataSession;
    isolationLevel: "read committed" | "repeatable read";
  }>();
  const context: PostgresDataContext = {
    scope: Object.freeze({ appId, customerId }),
    authorize,
    createRecordId: () => randomUUID(),
    requestTransaction: (run, options) => context.transaction(async () => await run(), options),
    async transaction(run, options) {
      if (options?.isolationLevel !== undefined && options.isolationLevel !== "repeatable read")
        throw new Error("Unsupported transaction isolation level");
      const existing = activeTransaction.getStore();
      if (existing !== undefined) {
        if (
          options?.isolationLevel === "repeatable read" &&
          existing.isolationLevel !== "repeatable read"
        ) {
          throw new Error(
            'Repeatable-read transaction cannot run inside an active read-committed transaction; call listAll outside requestTransaction or open requestTransaction with { isolationLevel: "repeatable read" }',
          );
        }
        return await run(existing.session);
      }
      // Only an aborted PostgreSQL serialization transaction is replayed. The
      // callback performs kernel database operations; outward effects belong
      // after this transaction. Keep the same request/idempotency key on retry.
      const isolationLevel = options?.isolationLevel ?? "read committed";
      const execute = async (attempt: number): Promise<Awaited<ReturnType<typeof run>>> => {
        verifyRelease();
        const connection = await pool.connect();
        let released = false;
        let rolledBack = false;
        try {
          await connection.query(
            isolationLevel === "repeatable read"
              ? "begin isolation level repeatable read"
              : "begin",
          );
          await connection.query(
            "select set_config('kernel.app_id',$1,true),set_config('kernel.customer_id',$2,true),set_config('kernel.actor_id',$3,true),set_config('kernel.actor_role','',true),set_config('kernel.actor_fence_generation','',true),set_config('statement_timeout','10000',true),set_config('lock_timeout','5000',true)",
            [appId, customerId, actorId],
          );
          if (actorBinding) {
            if (
              (actorBinding.role !== null && !actorBinding.role) ||
              !Number.isSafeInteger(actorBinding.fenceGeneration) ||
              actorBinding.fenceGeneration <= 0
            )
              throw new Error("A current actor binding is required");
            await connection.query(
              "select set_config('kernel.actor_role',$1,true),set_config('kernel.actor_fence_generation',$2,true)",
              [actorBinding.role ?? "", String(actorBinding.fenceGeneration)],
            );
          }
          await connection.query(
            "select set_config('platform.caller_owned_transaction','true',true),set_config('kernel.actor_kind',$1,true),set_config('kernel.turn_id',$2,true),set_config('kernel.agent_grant_scope',$3,true),set_config('kernel.agent_submit_draft',$4,true),set_config('kernel.agent_submit_whole_session',$5,true),set_config('kernel.agent_approve_draft_id',$6,true),set_config('kernel.agent_revise_draft_id',$7,true),set_config('kernel.agent_publish_session_id',$8,true)",
            [
              agentTurn === undefined ? "" : "agent",
              agentTurn ?? "",
              grantScope,
              canSubmitDraft ? "true" : "",
              canSubmitWholeSession ? "true" : "",
              approveDraftId?.toString() ?? "",
              reviseDraftId?.toString() ?? "",
              publishSessionId ?? "",
            ],
          );
          let schemaActivationLock: Promise<void> | undefined;
          const session: DataSession = {
            actorId,
            sourceKind,
            ...(sourceRef === undefined ? {} : { sourceRef }),
            lockSchemaActivation: () => {
              schemaActivationLock ??= connection
                .query(
                  "select pg_advisory_xact_lock_shared(hashtext('postgres-schema:' || current_schema() || ':materialize-tenant:' || $1 || ':' || $2 || ':schema-activation')::bigint)",
                  [appId, customerId],
                )
                .then(() => {});
              return schemaActivationLock;
            },
            call: async (operation, payload) => {
              // Validate the same plain data envelope that will be dispatched.
              const request: Record<string, unknown> = {
                ...payload,
                app_id: appId,
                customer_id: customerId,
              };
              if (typeof request.toJSON === "function")
                throw new Error("Kernel requests must use a plain data envelope");
              if (request.actor_id !== undefined && request.actor_id !== actorId)
                throw new Error("Actor provenance does not match trusted context");
              if (request.source_kind !== undefined && request.source_kind !== sourceKind)
                throw new Error("Source provenance does not match trusted context");
              if (operation !== "kernel_read_runtime_release_observability")
                request.actor_id = actorId;
              const action = request.operation;
              const workRead =
                typeof action === "string" &&
                ((operation === "kernel_work_session" &&
                  ["get", "list", "entries", "submission_outcome"].includes(action)) ||
                  (operation === "kernel_draft_threads" && ["get", "by_session"].includes(action)));
              if (readOnly && !readOperations.has(operation) && !workRead)
                throw new Error("Read-only data context rejects this operation");
              return await kernelCall(connection, operation, request);
            },
          };
          const result = await activeTransaction.run(
            { session, isolationLevel },
            async () => await run(session),
          );
          const commit = await connection.query("commit");
          if (commit.command !== "COMMIT") {
            // PostgreSQL rolls back an aborted transaction on COMMIT without raising an error.
            rolledBack = commit.command === "ROLLBACK";
            throw new Error(
              rolledBack
                ? "Transaction rolled back instead of committing"
                : `Unexpected commit result: ${commit.command || "unknown"}`,
            );
          }
          return result;
        } catch (error) {
          if (!rolledBack) {
            try {
              await connection.query("rollback");
            } catch {
              // Preserve the operation failure; discard a connection that could not roll back.
              connection.release(true);
              released = true;
            }
          }
          if (!released && error instanceof Error && "code" in error && error.code === "40001") {
            connection.release();
            released = true;
            if (attempt < 3) {
              await delay(10 * (attempt + 1));
              return execute(attempt + 1);
            }
            throw new KernelFailure({
              code: "serialization_retry_required",
              message: "Concurrent changes require retrying the same request.",
            });
          }
          throw error;
        } finally {
          if (!released) connection.release();
        }
      };
      return execute(0);
    },
  };
  return context;
}

export { KernelFailure };

export async function withPostgresDataContext<T>(
  input: PostgresDataContextInput,
  run: (context: PostgresDataContext) => Promise<T>,
  options?: { isolationLevel?: "repeatable read" },
): Promise<T> {
  const context = createPostgresDataContext(input);
  return await context.requestTransaction(async () => await run(context), options);
}
