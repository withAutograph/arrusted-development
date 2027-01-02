import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  createDataClient,
  createWorkSessionClient,
  getDraftCorrectionConflicts,
  type DataContext,
  type DataDefinition,
  type WorkSessionRequest,
} from "@autograph/generated-app-runtime/data";
import {
  createPostgresDataContext,
  type PostgresDataContext,
} from "@autograph/generated-app-runtime/postgres";
import {
  agentCapabilityAllowed,
  workSessionEventsResponse,
  type ProtectedDataPayload,
  type VerifiedDataRuntime,
  type WorkSessionListener,
} from "./work-session-events";
import { mainModelOrder } from "@autograph/work-session-tools/labels";
import { newSessionLayout } from "@autograph/work-session-tools/layout";
import {
  applyRecordImport,
  previewMappedImport,
  WorkSessionToolInputError,
  type RecordImport,
} from "@autograph/work-session-tools/import/server";
import type { ImportMapping } from "@autograph/work-session-tools/import";
import {
  createWorkSessionMcpHandler,
  type InstructedAction,
} from "@autograph/work-session-tools/mcp";

import { canvasResourceContents, type CanvasChat } from "./mcp-app/resource";
import {
  authorLookupLimit,
  draftPaths,
  sessionReadOperations,
  threadReadOperations,
  threadWriteOperations,
  type CanvasActionResult,
  type CanvasHostFailure,
  type CanvasHostMutations,
  type CanvasSessionSummary,
} from "./protocol";

export type * from "./protocol";
export type { CanvasChat } from "./mcp-app/resource";

/** The app's roles for viewing, working in sessions and approving drafts. */
export type CanvasRoles = { member: string; approver: string; viewer?: string };

function canvasAccess(roles: CanvasRoles, assigned: readonly string[]) {
  const approver = assigned.includes(roles.approver);
  if (approver) return { role: roles.approver, approver, writable: true };
  if (assigned.includes(roles.member)) return { role: roles.member, approver, writable: true };
  if (roles.viewer !== undefined && assigned.includes(roles.viewer))
    return { role: roles.viewer, approver, writable: false };
  return undefined;
}

/** The current viewer, as the app's data foundation authenticated them. */
export type CanvasViewer = {
  scope: { actorId: string; customerId: string };
  /** The viewer's current app roles. */
  roles: readonly string[];
};
/** The role a data context binds (and re-checks before each transaction). */
export type CanvasDataOptions = { requiredRole?: string };
/** One request's data context from the app's foundation. */
export type CanvasData = { context: PostgresDataContext };

/**
 * Who a canvas request acts as and how its data contexts open: the app's
 * foundation for the web canvas, or one canvas API request's person.
 */
export type CanvasPersonData = Pick<CanvasHostData, "session" | "read" | "action">;

/**
 * The app's data foundation, as the canvas host uses it. The app passes thin
 * adapters over its generated `getAppSession`, `withAppDataContext` and
 * `withAppActionDataContext`, which own authentication, credentials, pools,
 * and the checked release.
 */
export type CanvasHostData = {
  /** The authenticated viewer; throws (status 401/403) when there is none. */
  session(options?: CanvasDataOptions): Promise<CanvasViewer>;
  /** A read-only request context, closed after `run`. */
  read<T>(options: CanvasDataOptions, run: (data: CanvasData) => Promise<T>): Promise<T>;
  /**
   * A mutation's request context bound to `payload`, the validated and
   * normalized JSON DTO. All of `run`'s writes share one request transaction,
   * which closes after `run`.
   */
  action<T>(
    payload: ProtectedDataPayload,
    options: CanvasDataOptions,
    run: (data: CanvasData) => Promise<T>,
  ): Promise<T>;
  /** Where the events stream listens: the app's runtime database, and its own connection when the platform's checked one does not apply. */
  events(): {
    runtime: VerifiedDataRuntime;
    connect?: (runtime: VerifiedDataRuntime) => Promise<WorkSessionListener>;
  };
  /**
   * How the MCP route authenticates an agent through the app's bearer
   * verification. Returns undefined when the app serves no agents.
   */
  agent(): CanvasAgentBinding | undefined;
  /**
   * The source of draft authors' display names in the current mode, or
   * undefined when this mode has none (the browser then never asks).
   */
  actorNames?(): CanvasActorNames | undefined;
  /**
   * The canvas in a chat (MCP Apps): what serving its resource needs, or
   * undefined when this deployment does not offer it.
   */
  chat?(): Promise<CanvasChat | undefined>;
  /**
   * The canvas API's person (the canvas in a chat): resolved once from the
   * app-verified canvas bearer token. Answers the refusal as a Response.
   * Omit when the app serves no canvas API.
   */
  person?(request: Request): Promise<CanvasPersonData | Response>;
};

/** Display names of actor ids in the organization; ids it omits show no author. */
export type CanvasActorNames = (input: {
  organizationId: string;
  actorIds: readonly string[];
}) => Promise<Readonly<Record<string, string>>>;

/** One authenticated agent request: its grant and per-turn contexts. */
export type CanvasAgentSession = {
  /** The OAuth grant (consent) id: the conversation identity. */
  grantId: string;
  /** The verified connection may submit its own draft and look up the result. */
  canSubmitDraft?: boolean;
  canSubmitWholeSession?: boolean;
  canApproveDraft?: boolean;
  canPublishStaged?: boolean;
  canReviseDraft?: boolean;
  /** An inspect turn enforces current draft read access using the supplied roles. */
  canInspectDraft?: boolean;
  canReadRecentActivity?: boolean;
  contextForTurn: (turnId: string, roles?: CanvasRoles, action?: InstructedAction) => DataContext;
  /** This binding enforces the supplied roles for every operation. */
  supportsViewer?: true;
  close: () => Promise<void>;
};

export type CanvasAgentBinding = {
  /** @deprecated Omit this compatibility marker in new bindings. */
  kind?: "legacy";
  /**
   * The app verifies the bearer itself. Answers the agent's
   * session, or the refusal (401 with the challenge, or 403) as a Response.
   */
  open(request: Request): Promise<CanvasAgentSession | Response>;
};

/**
 * An agent session over the app's own pool for a grant the app just verified.
 * Each transaction checks the agent capability, is marked as agent work for
 * one turn and re-reads the grant, membership and assignment (`recheck`).
 */
export function createCanvasAgentSession(input: {
  pool: Parameters<typeof createPostgresDataContext>[0]["pool"];
  appId: string;
  definition: Pick<DataDefinition, "models">;
  grant: {
    grantId: string;
    actorId: string;
    organizationId: string;
    canSubmitDraft?: boolean;
    canSubmitWholeSession?: boolean;
    canApproveDraft?: boolean;
    canPublishStaged?: boolean;
    canReviseDraft?: boolean;
    canInspectDraft?: boolean;
    canReadRecentActivity?: boolean;
  };
  /** Return current roles for viewer-aware hosts, draft inspection and approval. */
  recheck: (capability: string) => Promise<void | readonly string[]>;
  verifyRelease: () => void;
}): CanvasAgentSession {
  const { grantId, actorId, organizationId, canSubmitDraft = false } = input.grant;
  const canSubmitWholeSession = canSubmitDraft && input.grant.canSubmitWholeSession === true;
  const canPublishStaged = input.grant.canPublishStaged === true;
  const canApproveDraft = input.grant.canApproveDraft === true;
  const canReviseDraft = input.grant.canReviseDraft === true;
  const canInspectDraft = input.grant.canInspectDraft === true;
  const canReadRecentActivity = input.grant.canReadRecentActivity === true;
  const contextForTurn: CanvasAgentSession["contextForTurn"] = (turnId, roles, action) => {
    if (action?.kind === "approve" && !canApproveDraft) throw approverRequired();
    if (action?.kind === "revise" && !canReviseDraft) throw approverRequired();
    const publishSessionId = action?.kind === "publish" ? action.sessionId : undefined;
    if (action?.kind === "publish" && !canPublishStaged)
      throw new Error("authorization_denied: this connection cannot publish staged changes");
    const reviseDraftId = action?.kind === "revise" ? action.draftId : undefined;
    const approveDraftId = action?.kind === "approve" ? action.draftId : undefined;
    const wholeSession = action?.kind === "submit_all";
    const readsActivity = action?.kind === "activity";
    if (readsActivity && !canReadRecentActivity)
      throw new Error("authorization_denied: this connection cannot read recent activity");
    const readsDraft = action?.kind === "inspect";
    if (readsDraft && !canInspectDraft)
      throw new Error("authorization_denied: this connection cannot inspect drafts");
    if (wholeSession && !canSubmitWholeSession)
      throw new Error("authorization_denied: this connection cannot submit the whole session");
    return createPostgresDataContext({
      pool: input.pool,
      appId: input.appId,
      customerId: organizationId,
      actorId,
      sourceKind: "agent",
      readOnly: readsDraft || readsActivity,
      agent: {
        turnId,
        grantId,
        canSubmitDraft,
        canSubmitWholeSession: wholeSession,
        ...(publishSessionId === undefined ? {} : { publishSessionId }),
        ...(reviseDraftId === undefined ? {} : { reviseDraftId }),
        ...(approveDraftId === undefined ? {} : { approveDraftId }),
      },
      authorize: async (capability) => {
        if (publishSessionId !== undefined) {
          if (!roles || capability !== "work_session.publish_staged")
            throw new Error("authorization_denied: only instructed publication is available");
          const assigned = await input.recheck(capability);
          if (!assigned || !canvasAccess(roles, assigned)?.approver)
            throw new Error("authorization_denied: current role cannot publish changes");
          return;
        }
        if (approveDraftId !== undefined || reviseDraftId !== undefined) {
          // The correction client checks both replacement and approval authority.
          // Only the requested action is enabled in the database transaction.
          const revising = reviseDraftId !== undefined;
          if (
            !roles ||
            (capability !== "drafts.approve" && !(revising && capability === "drafts.replace"))
          )
            throw approverRequired();
          const assigned = await input.recheck(revising ? "drafts.revise" : capability);
          if (!assigned || !canvasAccess(roles, assigned)?.approver) throw approverRequired();
          return;
        }
        const readCapability = readsActivity
          ? "drafts.recentActivity"
          : readsDraft
            ? "drafts.diff"
            : undefined;
        if (
          readCapability
            ? capability !== readCapability
            : !agentCapabilityAllowed(input.definition, capability)
        )
          throw new Error(`authorization_denied: the agent context does not allow ${capability}`);
        if (
          !canSubmitDraft &&
          (capability === "work_session.submit_draft" ||
            capability === "work_session.submission_outcome")
        )
          throw new Error("authorization_denied: this connection cannot submit drafts");
        const assigned = await input.recheck(
          wholeSession && capability === "work_session.submit_draft"
            ? "work_session.submit_all"
            : capability,
        );
        if (roles === undefined && !readCapability) return;
        const access = roles && assigned ? canvasAccess(roles, assigned) : undefined;
        // An agent update can change the date and rerun rules, staging edits.
        const workWrite =
          capability.startsWith("work_session.") && !viewerAgentWorkOperations.has(capability);
        if (access === undefined || (workWrite && !access.writable))
          throw new Error(
            "authorization_denied: the current Canvas role does not allow this action",
          );
      },
      verifyRelease: input.verifyRelease,
    });
  };
  return {
    grantId,
    canSubmitDraft,
    canSubmitWholeSession,
    canApproveDraft,
    canPublishStaged,
    canReviseDraft,
    canInspectDraft,
    canReadRecentActivity,
    contextForTurn,
    supportsViewer: true,
    close: async () => {},
  };
}

/** @deprecated Use `createCanvasAgentSession`. This alias is supported in 0.3. */
export const createLegacyAgentSession = createCanvasAgentSession;

/**
 * The canvas API's person, for a canvas grant the app just verified: a human
 * context (`sourceKind` human) on the app's own pool. `recheck` reads the
 * grant, membership, assignment and current app roles for each viewer read
 * and before every transaction. A revoked grant or a removed role stops the
 * canvas on its next call.
 */
export function createCanvasPerson(input: {
  pool: Parameters<typeof createPostgresDataContext>[0]["pool"];
  appId: string;
  grant: { actorId: string; organizationId: string };
  recheck: () => Promise<readonly string[]>;
  verifyRelease: () => void;
}): CanvasPersonData {
  const rolesNow = async (requiredRole: string | undefined) => {
    const roles = await input.recheck();
    if (roles.length === 0 || (requiredRole !== undefined && !roles.includes(requiredRole)))
      throw Object.assign(new Error("Access to this app is required."), {
        code: "app_access_required",
        status: 403,
      });
    return roles;
  };
  const contextFor = (options: CanvasDataOptions) =>
    createPostgresDataContext({
      pool: input.pool,
      appId: input.appId,
      customerId: input.grant.organizationId,
      actorId: input.grant.actorId,
      sourceKind: "human",
      authorize: async () => {
        try {
          await rolesNow(options.requiredRole);
        } catch {
          throw new Error("authorization_denied: the canvas grant or app role changed");
        }
      },
      verifyRelease: input.verifyRelease,
    });
  return {
    session: async (options) => ({
      scope: { actorId: input.grant.actorId, customerId: input.grant.organizationId },
      roles: await rolesNow(options?.requiredRole),
    }),
    read: async (options, run) => await run({ context: contextFor(options) }),
    action: async (_payload, options, run) => {
      const context = contextFor(options);
      return await context.requestTransaction(() => run({ context }));
    },
  };
}

/** @deprecated Use `createCanvasPerson`. This alias is supported in 0.3. */
export const createLegacyCanvasPerson = createCanvasPerson;

export type CanvasHostConfig = {
  appId: string;
  definition: DataDefinition;
  roles: CanvasRoles;
  data: CanvasHostData;
};

/** A refused request: authentication, app access or a role the actor lacks. */
export class CanvasHostDenied extends Error {
  constructor(
    readonly code:
      | "auth_required"
      | "app_access_required"
      | "tenant_required"
      | "authorization_denied",
    message: string,
    readonly status: 401 | 403,
  ) {
    super(message);
    this.name = "CanvasHostDenied";
  }
}

/** Browser input that is not a valid request. */
class CanvasHostInvalid extends Error {
  readonly code = "contract_validation_failed";
  constructor(message: string) {
    super(message);
    this.name = "CanvasHostInvalid";
  }
}

/** A route this mode does not serve. */
class CanvasHostUnavailable extends Error {
  readonly code = "unavailable";
  constructor(message: string) {
    super(message);
    this.name = "CanvasHostUnavailable";
  }
}

/** A coded refusal one read passes on to the read route's answer. */
class CanvasHostRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "CanvasHostRefused";
  }
}

const authRequired = () =>
  new CanvasHostDenied("auth_required", "Authentication is required.", 401);
const accessRequired = () =>
  new CanvasHostDenied("app_access_required", "Access to this app is required.", 403);
const approverRequired = () =>
  new CanvasHostDenied(
    "authorization_denied",
    "Only an approver may publish, discard, revert or correct drafts.",
    403,
  );
const memberRequired = () =>
  new CanvasHostDenied(
    "authorization_denied",
    "This Canvas action requires a role that can edit.",
    403,
  );
const resolveRefused = () =>
  new CanvasHostDenied(
    "authorization_denied",
    "Only the draft's author or an approver may resolve its threads.",
    403,
  );
const invalid = (message: string) => new CanvasHostInvalid(message);

const statusOf = (error: unknown): unknown =>
  error !== null && typeof error === "object" && "status" in error
    ? (error as { status?: unknown }).status
    : undefined;

/**
 * The foundation's coded session refusal as the host's: 401 needs sign-in,
 * 403 is access, 5xx is the platform's (`unavailable`). An uncoded failure is
 * unexpected and stays itself.
 */
function sessionDenial(error: unknown): unknown {
  if (error instanceof CanvasHostDenied) return error;
  const status = statusOf(error);
  if (status === 401) return authRequired();
  // Several organizations open the app and none is active: the person chooses one.
  if (status === 403 && (error as { code?: unknown }).code === "tenant_required")
    return new CanvasHostDenied("tenant_required", "Choose an organization first.", 403);
  if (status === 403) return accessRequired();
  if (typeof status === "number" && status >= 500)
    return new CanvasHostUnavailable("Sign-in verification is unavailable; try again shortly.");
  return error;
}

/** An Auth boundary refusal (`{ code, status }`) the browser may read. */
const authBoundaryCodes = new Set(["auth_required", "app_access_required", "tenant_required"]);
const isAuthBoundary = (
  error: unknown,
): error is { code: string; message: string; status: number } =>
  error instanceof Error &&
  "code" in error &&
  typeof error.code === "string" &&
  authBoundaryCodes.has(error.code) &&
  "status" in error &&
  (error.status === 401 || error.status === 403);

/** Work-session operations a person may send through the session action. */
const humanOperations = new Set([
  "get",
  "list",
  "entries",
  "duplicate",
  "update",
  "pin",
  "archive",
  "unarchive",
  "stage",
  "unstage",
  "unstage_delete",
  "unstage_create",
  "discard_source",
  "discard_turn",
  "discard_deletions",
  "discard_unavailable_creations",
  "rule_create",
  "rule_parameters",
  "rule_remove",
  "thread_open",
  // The person's selection (presence): no revision, no notification.
  "presence",
  "thread_reply",
  "thread_resolve",
  "propose",
  "pull",
  "dismiss",
  "save",
]);
/** The canvas API's body: one call, each field checked again by the operation it names. */
const canvasApiRequest = z.discriminatedUnion("call", [
  z.strictObject({ call: z.literal("read"), request: z.unknown() }),
  z.strictObject({ call: z.literal("session"), input: z.unknown() }),
  z.strictObject({ call: z.literal("drafts"), path: z.unknown(), body: z.unknown() }),
  z.strictObject({ call: z.literal("threads"), operation: z.unknown(), input: z.unknown() }),
  z.strictObject({ call: z.literal("create_session"), input: z.unknown() }),
  z.strictObject({ call: z.literal("import_preview"), input: z.unknown() }),
  z.strictObject({ call: z.literal("import_save"), input: z.unknown() }),
  z.strictObject({ call: z.literal("viewer") }),
]);

const importSaveRequest = z.strictObject({
  input: z.unknown(),
  mode: z.enum(["mainline", "draft"]),
  schemaRevisionId: z.string().regex(/^\d+$/u),
});

/** Request keys only the server sets. */
const scopeKeys = ["app_id", "customer_id", "actor_id", "owner_id", "schema_version"];

const uuid = z.uuid();
const changeSetId = z.number().int().positive();
/** The review module repeats a scope in its bodies; the host ignores it. */
const ignoredScope = { app_id: z.unknown().optional(), customer_id: z.unknown().optional() };
const draftAction = z.strictObject({ ...ignoredScope, change_set_id: changeSetId });
const correctionSubject = { modelId: z.string(), recordId: z.string() };
const draftCorrection = z.strictObject({
  change_set_id: changeSetId,
  idempotencyKey: z.string(),
  corrections: z.array(
    z.strictObject({
      ...correctionSubject,
      effectiveStart: z.string(),
      values: z.record(z.string(), z.json()),
    }),
  ),
  resolutions: z
    .array(
      z.strictObject({
        ...correctionSubject,
        observedOrder: z.int().positive(),
        choice: z.enum(["keep", "drop"]),
      }),
    )
    .optional(),
});
const draftBodies = {
  "/api/diff": z.strictObject({
    ...ignoredScope,
    change_set_id: changeSetId,
    project: z.array(z.string().min(1)).optional(),
    include_decision: z.boolean().optional(),
  }),
  "/api/activity": z.strictObject({
    ...ignoredScope,
    limit: z.number().int().positive().max(500).nullable().optional(),
    statuses: z.array(z.enum(["draft", "mainline", "discarded", "reverted"])).optional(),
    source_kinds: z.array(z.string().min(1)).optional(),
    model_ids: z.array(z.string().min(1)).min(1).optional(),
  }),
  "/api/revert": draftAction,
  // A rejection may carry a `reason`, stored in `change_set.discard_reason`
  // without overwriting the draft author's `notes`.
  "/api/draft/discard": z.strictObject({
    ...ignoredScope,
    change_set_id: changeSetId,
    reason: z.string().max(4000).optional(),
  }),
  "/api/draft/approve": draftAction,
  "/api/draft/notes": z.strictObject({
    ...ignoredScope,
    change_set_id: changeSetId,
    notes: z.string().max(4000).nullable(),
  }),
} as const;
const threadId = z.string().min(1).max(200);
const threadInputs = {
  get: z.strictObject({
    change_set_id: changeSetId,
    include_revision_changes: z.boolean().optional(),
  }),
  by_session: z.strictObject({ session_id: uuid }),
  // The browser names each gesture once, so a retried action replays it.
  reply: z.strictObject({
    change_set_id: changeSetId,
    thread_id: threadId,
    message: z.string().trim().min(1).max(10_000),
    request_id: uuid,
  }),
  resolve: z.strictObject({ change_set_id: changeSetId, thread_id: threadId, request_id: uuid }),
} as const;
const actorIds = z.array(z.string().min(1).max(200)).max(authorLookupLimit);
/** Session operations that only read; every other one is a protected mutation. */
const sessionReads = new Set<string>(sessionReadOperations);
const viewerAgentWorkOperations = new Set([
  "work_session.create",
  "work_session.list",
  "work_session.get_without_overlay",
  "work_session.entries",
  "work_session.read_deletions",
  "work_session.read_creations",
  "work_session.submission_outcome",
]);
const threadReads = new Set<string>(threadReadOperations);
const threadWrites = new Set<string>(threadWriteOperations);
const draftReadGets = new Set<unknown>(draftPaths.read.get);

/**
 * The read route's body. Each field is checked again by the read it names;
 * a mutation named here is refused before any data call.
 */
/** A batch of reads: each item is one read request (never another batch). */
const readBatch = z.array(z.unknown()).min(1).max(40);
/** How many of a batch's reads run at once. */
const batchConcurrency = 4;
const readRequest = z.discriminatedUnion("read", [
  z.strictObject({ read: z.literal("session"), input: z.unknown() }),
  z.strictObject({ read: z.literal("list"), model: z.unknown(), query: z.unknown() }),
  z.strictObject({ read: z.literal("aggregate"), model: z.unknown(), query: z.unknown() }),
  z.strictObject({ read: z.literal("drafts"), path: z.unknown(), body: z.unknown().optional() }),
  z.strictObject({ read: z.literal("threads"), operation: z.unknown(), input: z.unknown() }),
  z.strictObject({ read: z.literal("authors"), actor_ids: z.unknown() }),
]);

/** The validated request as plain JSON: the DTO a protected mutation is bound to. */
const normalized = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const dto = (value: unknown) => value as ProtectedDataPayload;
/**
 * A session's as-of date: any valid calendar date. The browser picks it and
 * keeps it across a retry of the same gesture, so a retry replays.
 */
const asOfDate = z.iso.date();
// The browser names the new session, the gesture and its as-of date once, and
// keeps all three across a retry of the same submit: every creation input is
// stable, so a retry replays and never creates twice.
const newSession = z.strictObject({
  title: z.string().trim().min(1).max(200),
  /** Omitted: every model of the app. */
  models: z.array(z.string().min(1)).min(1).max(50).optional(),
  session_id: uuid,
  request_id: uuid,
  as_of: asOfDate,
});

function plainObject(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw invalid(`${what} must be an object`);
  return value as Record<string, unknown>;
}

/** The failure a browser may read, or null when the outcome is unknown. */
function readableFailure(error: unknown): CanvasHostFailure | null {
  if (
    error instanceof CanvasHostDenied ||
    error instanceof CanvasHostInvalid ||
    error instanceof CanvasHostUnavailable ||
    error instanceof CanvasHostRefused ||
    isAuthBoundary(error)
  )
    return { code: error.code, message: error.message };
  if (error instanceof WorkSessionToolInputError)
    return { code: "invalid_request", message: error.message };
  if (error instanceof z.ZodError)
    return { code: "contract_validation_failed", message: "The request is not valid." };
  if (error !== null && typeof error === "object" && "envelope" in error) {
    const envelope = (
      error as { envelope?: { code?: unknown; message?: unknown; details?: unknown } }
    ).envelope;
    if (typeof envelope?.code === "string")
      return {
        code: envelope.code,
        message: typeof envelope.message === "string" ? envelope.message : envelope.code,
      };
  }
  if (error instanceof Error) {
    // Runtime contract and authorization refusals carry their code as a prefix.
    const match =
      /^(contract_validation_failed|authorization_denied|revision_conflict):\s*(.*)$/su.exec(
        error.message,
      );
    if (match) return { code: match[1]!, message: error.message };
  }
  return null;
}

/** A read's value, or its coded refusal thrown for the enclosing answer. */
async function settled<T>(result: Promise<CanvasActionResult<T>>): Promise<T> {
  const done = await result;
  if (!done.ok) throw new CanvasHostRefused(done.error.code, done.error.message);
  return done.value;
}

async function answer<T>(run: () => Promise<T>): Promise<CanvasActionResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    const failure = readableFailure(error);
    // An unknown outcome stays a thrown (transport) failure.
    if (failure === null) throw error;
    return { ok: false, error: failure };
  }
}

/** The coded failure's HTTP status: sign-in, access, invalid input, unavailable, or a kernel refusal. */
function failureStatus(failure: CanvasHostFailure): number {
  switch (failure.code) {
    case "auth_required":
      return 401;
    case "app_access_required":
    case "tenant_required":
    case "authorization_denied":
      return 403;
    case "contract_validation_failed":
      return 400;
    case "unavailable":
      return 503;
    default:
      // A refusal the kernel coded: the outcome is known, the request was not served.
      return 422;
  }
}

const noStore = { "cache-control": "no-store" };

function failureResponse(error: unknown): Response {
  const failure = readableFailure(error);
  if (failure === null)
    return Response.json(
      { ok: false, error: { code: "unavailable", message: "The request could not be completed." } },
      { status: 500, headers: noStore },
    );
  const status =
    error instanceof CanvasHostDenied || isAuthBoundary(error)
      ? error.status
      : failureStatus(failure);
  return Response.json({ ok: false, error: failure }, { status, headers: noStore });
}

/** Close `close` once the response body is fully read or cancelled. */
function closeAfter(response: Response, close: () => Promise<void>): Response {
  if (response.body === null) {
    void close().catch(() => {});
    return response;
  }
  let closed = false;
  const done = () => {
    if (closed) return;
    closed = true;
    void close().catch(() => {});
  };
  const reader = response.body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done: finished, value } = await reader.read();
        if (finished) {
          done();
          controller.close();
        } else controller.enqueue(value);
      } catch (error) {
        done();
        controller.error(error);
      }
    },
    cancel(reason) {
      done();
      return reader.cancel(reason);
    },
  });
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** The verified data runtime facts of a PostgreSQL URL. */
export function runtimeFromDatabaseUrl(databaseUrl: string): VerifiedDataRuntime {
  const url = new URL(databaseUrl);
  const isLoopback = LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  if (isLoopback) {
    if (!url.searchParams.has("sslmode")) {
      url.searchParams.set("sslmode", "disable");
    }
  } else if (
    !url.searchParams.has("sslmode") ||
    (url.searchParams.getAll("sslmode").length === 1 &&
      url.searchParams.get("sslmode") === "require")
  ) {
    // Match arrusted migrate: upgrade missing sslmode or Neon's default ?sslmode=require strictly to verify-full.
    url.searchParams.set("sslmode", "verify-full");
  }
  const normalizedUrl = url.toString();
  return {
    databaseUrl: normalizedUrl,
    database: decodeURIComponent(url.pathname.slice(1)),
    hostname: url.hostname,
    port: Number(url.port || 5432),
    runtimeRole: decodeURIComponent(url.username),
    environment: url.searchParams.get("sslmode") === "disable" ? "local" : "hosted",
  };
}

export type CanvasHost = ReturnType<typeof createCanvasHost>;

/**
 * The canvas host for one app. The app's data foundation authenticates each
 * page read, action and route and supplies its data context. The host
 * validates browser input, keeps scope server-owned, and maps each call to
 * the kernel. Viewers can read and arrange their own sessions. Members can
 * stage changes and reply on threads, and approvers can decide drafts.
 */
export function createCanvasHost(config: CanvasHostConfig) {
  // Server entry: credentials and verified scope never reach a browser bundle.
  if (typeof window !== "undefined") throw new Error("The canvas host runs on the server only");
  const { appId, definition, roles, data } = config;
  const modelIds = new Set(definition.models.map((model) => model.id));
  const modelNames = new Map(definition.models.map((model) => [model.id, model.name]));

  /**
   * The canvas operations for one identity binding: the web canvas's app
   * session or one canvas API request's person resolved from its bearer. The
   * binding is carried explicitly through access, read and write: no fallback to another
   * identity and no shared mutable state.
   */
  const bind = (binding: CanvasPersonData) => {
    /** The viewer now, with the role their data context binds. */
    type Access = { viewer: CanvasViewer; approver: boolean; writable: boolean; role: string };

    const viewerNow = async (options?: CanvasDataOptions): Promise<CanvasViewer> => {
      try {
        return await binding.session(options);
      } catch (error) {
        throw sessionDenial(error);
      }
    };

    /**
     * The viewer's strongest current role. The foundation rechecks that role
     * before each operation in the bound context.
     */
    const access = async (needsApprover = false): Promise<Access> => {
      const viewer = await viewerNow();
      const allowed = canvasAccess(roles, viewer.roles);
      if (allowed === undefined) throw accessRequired();
      if (needsApprover && !allowed.approver) throw approverRequired();
      return { viewer, ...allowed };
    };

    /** A read as `role`; the foundation's denials become the host's. */
    const read = <T>(now: Access, run: (context: PostgresDataContext) => Promise<T>) =>
      binding.read({ requiredRole: now.role }, ({ context }) => run(context));
    /** A mutation bound to its normalized DTO, as `role`. */
    const write = <T>(
      now: Access,
      payload: ProtectedDataPayload,
      run: (context: PostgresDataContext) => Promise<T>,
      viewerAllowed = false,
    ) => {
      if (!viewerAllowed && !now.writable) throw memberRequired();
      return binding.action(payload, { requiredRole: now.role }, ({ context }) => run(context));
    };

    const sessionClient = (context: PostgresDataContext) =>
      createWorkSessionClient(context, definition.schemaVersion);

    const dataClient = (context: PostgresDataContext, modelId: string) => {
      const client = createDataClient(definition, context) as unknown as Record<
        string,
        {
          list(input: unknown): Promise<unknown>;
          aggregate(input: unknown): Promise<unknown>;
        }
      >;
      return client[modelNames.get(modelId)!]!;
    };
    const knownModel = (modelId: unknown): string => {
      if (typeof modelId !== "string" || !modelIds.has(modelId)) throw invalid("unknown model");
      return modelId;
    };

    /** A browser work-session request, checked before it reaches the kernel. */
    const sessionRequest = (input: unknown): WorkSessionRequest => {
      const request = plainObject(input, "request");
      if (scopeKeys.some((key) => Object.hasOwn(request, key)))
        throw invalid("work session scope is server-owned");
      const operation = request.operation;
      if (typeof operation !== "string" || !humanOperations.has(operation))
        throw invalid("unsupported work session operation");
      if (operation === "update") {
        const patch = plainObject(request.patch, "patch");
        if (Object.keys(patch).some((key) => !["layout", "title", "as_of"].includes(key)))
          throw invalid("a session's scope is fixed at creation");
        if (Object.hasOwn(patch, "as_of")) asOfDate.parse(patch.as_of);
      }
      return request as WorkSessionRequest;
    };

    const sessionSummary = (header: Record<string, unknown>): CanvasSessionSummary => {
      const scope = header.scope as { models?: unknown } | null;
      return {
        id: String(header.id),
        title: String(header.title),
        asOf: String(header.as_of).slice(0, 10),
        models: Array.isArray(scope?.models)
          ? scope.models.filter((model): model is string => typeof model === "string")
          : [],
        pinned: header.pinned === true,
        revision: typeof header.revision === "number" ? header.revision : 0,
        updatedAt: typeof header.updated_at === "string" ? header.updated_at : null,
      };
    };

    /**
     * A listed change set or activity entry without the work session it was
     * saved from: the session is its owner's, even once its changes are sent.
     * Other provenance (a revert's published entry) is kept.
     */
    const withoutSessionRef = (row: unknown): unknown => {
      if (row === null || typeof row !== "object") return row;
      const entry = row as Record<string, unknown>;
      if (entry.source_kind !== "work_session") return row;
      const { source_ref: _sessionId, ...rest } = entry;
      return rest;
    };

    /** The validated drafts call: its kernel function, request and whether it writes. */
    const draftRequest = (
      method: unknown,
      path: unknown,
      body: unknown,
    ): {
      operation: string;
      payload: Record<string, unknown>;
      /** Kernel calls made first, in the same transaction (a rejection's note). */
      before?: { operation: string; payload: Record<string, unknown> }[];
      write: boolean;
      wrap: boolean;
    } => {
      if (method === "GET") {
        if (path === "/api/drafts")
          return {
            operation: "kernel_list_draft_change_sets",
            payload: {},
            write: false,
            wrap: false,
          };
        if (path === "/api/drafts/rejected")
          return {
            operation: "kernel_list_draft_change_sets",
            payload: { status: "discarded" },
            write: false,
            wrap: false,
          };
        throw invalid("unknown drafts path");
      }
      if (method !== "POST") throw invalid("unknown drafts method");
      switch (path) {
        case "/api/diff": {
          const { change_set_id, project, include_decision } = draftBodies[path].parse(body);
          return {
            operation: "kernel_change_set_diff",
            payload: {
              change_set_id,
              include_agent_involvement: true,
              include_record_effect: true,
              include_proposed_fields: true,
              ...(project === undefined ? {} : { project }),
              ...(include_decision === undefined ? {} : { include_decision }),
            },
            write: false,
            wrap: false,
          };
        }
        case "/api/activity": {
          const { limit, statuses, source_kinds, model_ids } = draftBodies[path].parse(body);
          return {
            operation: "kernel_recent_activity",
            payload: {
              ...(limit === undefined ? {} : { limit }),
              ...(statuses === undefined ? {} : { statuses }),
              ...(source_kinds === undefined ? {} : { source_kinds }),
              ...(model_ids === undefined ? {} : { model_ids }),
            },
            write: false,
            wrap: false,
          };
        }
        case "/api/draft/discard": {
          const { change_set_id, reason } = draftBodies[path].parse(body);
          const discardReason = reason?.trim() ?? "";
          return {
            operation: "kernel_discard_draft_change_set",
            payload: {
              change_set_id,
              ...(discardReason === "" ? {} : { reason: discardReason }),
            },
            write: true,
            wrap: true,
          };
        }
        case "/api/revert":
        case "/api/draft/approve": {
          const { change_set_id } = draftBodies[path].parse(body);
          const operation = {
            "/api/revert": "kernel_revert_change_set",
            "/api/draft/approve": "kernel_approve_draft_change_set",
          }[path];
          return { operation, payload: { change_set_id }, write: true, wrap: true };
        }
        case "/api/draft/notes": {
          const { change_set_id, notes } = draftBodies[path].parse(body);
          return {
            operation: "kernel_update_draft_notes",
            payload: { change_set_id, notes },
            write: true,
            wrap: false,
          };
        }
        default:
          throw invalid("unknown drafts path");
      }
    };

    /**
     * Whether the viewer saved `draft`: they own the session it was saved from
     * (read as that owner, as `by_session` does). Runs inside the call's
     * transaction.
     */
    const ownsDraft = async (
      context: PostgresDataContext,
      draft: { source_kind?: unknown; source_ref?: unknown },
    ): Promise<boolean> => {
      if (
        draft.source_kind !== "work_session" ||
        typeof draft.source_ref !== "string" ||
        !uuid.safeParse(draft.source_ref).success
      )
        return false;
      try {
        await sessionClient(context).request({
          operation: "get",
          session_id: draft.source_ref,
          overlay: false,
        });
        return true;
      } catch (error) {
        if (readableFailure(error)?.code === "authorization_denied") return false;
        throw error;
      }
    };

    /** A browser work-session request that is (or, for a mutation, is not) a read. */
    const sessionCall = (input: unknown, reads: boolean) =>
      answer(async () => {
        const request = normalized(sessionRequest(input));
        if (sessionReads.has(String(request.operation)) !== reads)
          throw invalid(
            reads
              ? "this work session operation is a mutation; use its action"
              : "this work session operation is a read; use the read route",
          );
        const now = await access();
        const client = (context: PostgresDataContext) => sessionClient(context).request(request);
        if (reads) return await read(now, client);
        // The kernel reruns rules on date changes. Layout and title alone do
        // not affect the working data.
        const personal =
          request.operation === "presence" ||
          (request.operation === "update" && !Object.hasOwn(request.patch, "as_of"));
        return await write(now, dto(request), client, personal);
      });

    /** A drafts call the surface serves: reads on the read route, writes as actions. */
    const draftsCall = (method: unknown, path: unknown, body: unknown, reads: boolean) =>
      answer(async () => {
        if (path === "/api/draft/correct") {
          if (reads || method !== "POST") throw invalid("this drafts path writes; use its action");
          const { change_set_id, ...input } = draftCorrection.parse(body);
          const now = await access(true);
          try {
            const { id, discarded_change_set_id } = await write(
              now,
              dto(
                normalized({
                  operation: "kernel_replace_draft_change_set",
                  change_set_id,
                  ...input,
                }),
              ),
              (context) =>
                createDataClient(definition, context).drafts.replace(change_set_id, input),
            );
            return { ok: true, change_set: { id, discarded_change_set_id } };
          } catch (error) {
            const conflicts = getDraftCorrectionConflicts(error);
            if (conflicts.length === 0) throw error;
            return { ok: false, conflicts };
          }
        }
        const {
          operation,
          payload,
          before = [],
          write: writes,
          wrap,
        } = draftRequest(method, path, body);
        if (writes === reads)
          throw invalid(
            reads
              ? "this drafts path writes; use its action"
              : "this drafts path reads; use the read route",
          );
        // Every member reads the workspace's drafts; only an approver acts on them.
        const now = await access(writes);
        const run = async (context: PostgresDataContext) => {
          for (const call of [...before, { operation, payload }])
            await context.authorize(`drafts.${call.operation}`);
          // One transaction: a rejection's note lands only if the discard does.
          const result = await context.transaction(async (db) => {
            for (const call of before) await db.call(call.operation, call.payload);
            return await db.call(operation, payload);
          });
          if (operation === "kernel_update_draft_notes") return { ok: true };
          if (wrap) return { ok: true, change_set: result };
          return Array.isArray(result) ? result.map(withoutSessionRef) : result;
        };
        return writes
          ? await write(
              now,
              dto(normalized({ operation, ...payload, ...(before.length > 0 ? { before } : {}) })),
              run,
            )
          : await read(now, run);
      });

    /** A draft-thread call the surface serves: `get`/`by_session` read, `reply`/`resolve` write. */
    const threadsCall = (operation: unknown, input: unknown, reads: boolean) =>
      answer(async () => {
        if (typeof operation !== "string" || !Object.hasOwn(threadInputs, operation))
          throw invalid("unknown thread operation");
        if (!(reads ? threadReads : threadWrites).has(operation))
          throw invalid(
            reads
              ? "this thread operation is a mutation; use its action"
              : "this thread operation is a read; use the read route",
          );
        const op = operation as keyof typeof threadInputs;
        const parsed: Record<string, unknown> = normalized({
          operation: op,
          ...(threadInputs[op].parse(input) as Record<string, unknown>),
        });
        const now = await access();
        const run = async (context: PostgresDataContext) => {
          await context.authorize(`drafts.threads.${op}`);
          // The kernel lists a session's drafts for its owner only.
          if (op === "by_session")
            return await context.transaction((db) => db.call("kernel_draft_threads", parsed));
          // The write path requires Drafter (member) or Approver access to reply.
          if (op === "reply")
            return await context.transaction((db) => db.call("kernel_draft_threads", parsed));
          // Only its author or an approver resolves, checked and used in one
          // transaction; `get` says which, without where the draft came from.
          return await context.transaction(async (db) => {
            const draft = (await db.call("kernel_draft_threads", {
              operation: "get",
              change_set_id: parsed.change_set_id,
              ...(op === "get" && parsed.include_revision_changes === true
                ? { include_revision_changes: true }
                : {}),
            })) as Record<string, unknown>;
            const canResolve = now.writable && (now.approver || (await ownsDraft(context, draft)));
            if (op === "get") {
              // Where a draft came from (a private session) stays server-side.
              const shown = Object.entries(draft).filter(
                ([key]) => key !== "source_kind" && key !== "source_ref",
              );
              return { ...Object.fromEntries(shown), can_resolve: canResolve };
            }
            if (!canResolve) throw resolveRefused();
            return await db.call("kernel_draft_threads", parsed);
          });
        };
        return reads ? await read(now, run) : await write(now, dto(parsed), run);
      });

    /**
     * One read-route request, dispatched to its read; nothing here writes. A
     * `{ batch }` of reads answers each in order, each with its own result.
     */
    const readCall = (input: unknown): Promise<CanvasActionResult<unknown>> =>
      typeof input === "object" && input !== null && "batch" in input
        ? answer(async () => {
            const batch = readBatch.parse((input as { batch: unknown }).batch);
            // A few reads at a time (each opens a data context), each settled
            // on its own: one failure never fails the others.
            const results: CanvasActionResult<unknown>[] = Array.from({ length: batch.length });
            let next = 0;
            const worker = async () => {
              while (next < batch.length) {
                const index = next++;
                results[index] = await readOne(batch[index]).catch(
                  (): CanvasActionResult<unknown> => ({
                    ok: false,
                    error: { code: "read_failed", message: "This read could not be answered." },
                  }),
                );
              }
            };
            await Promise.all(
              Array.from({ length: Math.min(batchConcurrency, batch.length) }, worker),
            );
            return results;
          })
        : readOne(input);
    const readOne = (input: unknown): Promise<CanvasActionResult<unknown>> =>
      answer(async () => {
        const request = readRequest.parse(input);
        switch (request.read) {
          case "session":
            return await settled(sessionCall(request.input, true));
          case "list":
          case "aggregate": {
            const query = plainObject(request.query, "query");
            const model = knownModel(request.model);
            const now = await access();
            return await read(now, (context) =>
              request.read === "list"
                ? dataClient(context, model).list(query)
                : dataClient(context, model).aggregate(query),
            );
          }
          case "drafts":
            return await settled(
              draftsCall(
                draftReadGets.has(request.path) ? "GET" : "POST",
                request.path,
                request.body ?? null,
                true,
              ),
            );
          case "threads":
            return await settled(threadsCall(request.operation, request.input, true));
          case "authors": {
            const ids = [...new Set(actorIds.parse(request.actor_ids))];
            // Authors show on review cards, which every member sees.
            const now = await access();
            const source = data.actorNames?.();
            if (source === undefined || ids.length === 0) return {};
            const names = await source({
              organizationId: now.viewer.scope.customerId,
              actorIds: ids,
            });
            return Object.fromEntries(ids.flatMap((id) => (names[id] ? [[id, names[id]]] : [])));
          }
        }
      });

    const mutations: CanvasHostMutations = {
      session: (input) => sessionCall(input, false),
      drafts: (path, body) => draftsCall("POST", path, body, false),
      threads: (operation, input) => threadsCall(operation, input, false),
      createSession: (input) =>
        answer(async () => {
          const { title, models, session_id, request_id, as_of } = newSession.parse(input);
          // One grid per model (named, or every model of the app), main model first, arranged.
          const { models: scoped, layout } = newSessionLayout(
            mainModelOrder(definition).map((model) => model.id),
            models,
          );
          // The effective scope is this app's models.
          if (scoped.some((model) => !modelIds.has(model))) throw invalid("unknown model");
          const request = normalized({
            operation: "create" as const,
            session_id,
            expected_revision: 0 as const,
            request_id,
            title,
            // Fixed by the browser's gesture, so a retry after midnight sends
            // the same date; the session's as-of may change later.
            as_of,
            scope: { models: scoped },
            layout,
          });
          const now = await access();
          await write(
            now,
            dto(request),
            (context) => sessionClient(context).request(request),
            true,
          );
          return { sessionId: request.session_id };
        }),
    };

    const importPreviewCall = (rawInput: unknown) =>
      answer(async () => {
        const input = plainObject(rawInput, "import preview");
        const now = await access();
        return await write(now, dto(normalized(input)), async (context) => {
          const result = await previewMappedImport(definition, context, {
            mapping: input.mapping as ImportMapping,
            rows: input.rows as readonly Record<string, unknown>[],
            asOf: input.asOf as string,
            ...(input.mode !== undefined ? { mode: input.mode as "mainline" | "draft" } : {}),
          });
          if (!result.ok) {
            return {
              ok: false as const,
              error: result.transform.issues[0]?.message ?? "Check the column mapping.",
              issues: result.transform.issues,
            };
          }
          return {
            ok: true as const,
            schemaRevisionId: result.preview.schemaRevisionId,
            rows: result.preview.previewRows,
            writeRowNumbers: result.preview.writeRowNumbers,
            frozenInput: result.preview.input,
            ...(result.resolvedLabels ? { resolvedLabels: result.resolvedLabels } : {}),
            ...(result.resolvedLabelsByDate
              ? { resolvedLabelsByDate: result.resolvedLabelsByDate }
              : {}),
          };
        });
      });

    const importSaveCall = (rawInput: unknown) =>
      answer(async () => {
        const parsed = importSaveRequest.parse(rawInput);
        const now = await access(parsed.mode === "mainline");
        return await write(now, dto(normalized(parsed)), (context) =>
          applyRecordImport(definition, context, parsed.input as RecordImport, {
            mode: parsed.mode,
            schemaRevisionId: parsed.schemaRevisionId,
          }),
        );
      });

    return {
      access,
      read,
      write,
      sessionClient,
      sessionSummary,
      sessionCall,
      draftsCall,
      threadsCall,
      readCall,
      importPreviewCall,
      importSaveCall,
      mutations,
    };
  };
  /** One session's live revisions, as the binding's viewer. */
  const sessionEvents = async (
    ops: ReturnType<typeof bind>,
    request: Request,
    sessionId: string,
  ): Promise<Response> => {
    if (request.method !== "GET") throw invalid("events are read with GET");
    if (!uuid.safeParse(sessionId).success) throw invalid("unknown session");
    const now = await ops.access();
    const { runtime, connect } = data.events();
    // The context only reads the session before the stream starts; the
    // stream's own listener ends when the request aborts.
    return await ops.read(now, (context) =>
      workSessionEventsResponse({
        context,
        schemaVersion: definition.schemaVersion,
        runtime,
        sessionId,
        signal: request.signal,
        ...(connect === undefined ? {} : { connect }),
      }),
    );
  };

  /** The canvas API request's person, or the refusal; this mode may serve none. */
  const personOf = async (request: Request): Promise<CanvasPersonData | Response> => {
    if (data.person === undefined)
      throw new CanvasHostUnavailable("This app serves no canvas API in this mode.");
    return await data.person(request);
  };

  /** The web canvas: the app's own foundation. */
  const web = bind(data);
  const { access, read, sessionClient, sessionSummary, readCall, mutations } = web;

  return {
    appId,
    definition,
    /**
     * Page read: whether the viewer may approve (and so also sees Save and
     * approve) and whether draft authors can be named in this mode (for every
     * member). Refuses a viewer without access.
     */
    async viewer(): Promise<{ canApprove: boolean; canDraft: boolean; authors: boolean }> {
      const now = await access();
      return {
        canApprove: now.approver,
        canDraft: now.writable,
        authors: data.actorNames?.() !== undefined,
      };
    },
    /** Check the same change and current role as Review without forwarding any discussion. */
    async canReadChange(id: number): Promise<boolean> {
      const result = await readCall({
        read: "threads",
        operation: "get",
        input: { change_set_id: id },
      });
      return result.ok;
    },
    sessions: {
      /** Page read: the viewer's active sessions, most recently updated first. */
      async list(): Promise<CanvasSessionSummary[]> {
        const headers = await read(await access(), (context) =>
          sessionClient(context).request({ operation: "list" }),
        );
        return headers.map((header) => sessionSummary(header as Record<string, unknown>));
      },
      /** Page read: one of the viewer's sessions, or null when it is not theirs or not there. */
      async get(sessionId: string): Promise<CanvasSessionSummary | null> {
        if (!uuid.safeParse(sessionId).success) return null;
        const now = await access();
        try {
          const header = await read(now, (context) =>
            sessionClient(context).request({
              operation: "get",
              session_id: sessionId,
              overlay: false,
            }),
          );
          return sessionSummary(header as unknown as Record<string, unknown>);
        } catch (error) {
          if (readableFailure(error)?.code === "authorization_denied") return null;
          throw error;
        }
      },
    },
    /** The browser's mutations, for the app's `"use server"` module to re-export. */
    mutations,
    routes: {
      /**
       * `POST <mount>/api/read`: one canvas read (`CanvasReadRequest`, JSON),
       * answered as a `CanvasActionResult`. It opens only the foundation's
       * read context and refuses any mutation.
       */
      async read(request: Request): Promise<Response> {
        try {
          if (request.method !== "POST") throw invalid("canvas reads are sent with POST");
          if (!/^application\/json\b/iu.test(request.headers.get("content-type") ?? ""))
            throw invalid("canvas reads are JSON");
          let body: unknown;
          try {
            body = await request.json();
          } catch {
            throw invalid("the read request is not JSON");
          }
          const result = await readCall(body);
          return Response.json(result, {
            status: result.ok ? 200 : failureStatus(result.error),
            headers: noStore,
          });
        } catch (error) {
          return failureResponse(error);
        }
      },
      /** `GET <mount>/api/events/[sessionId]`: one session's live revisions, in either mode. */
      async events(request: Request, sessionId: string): Promise<Response> {
        try {
          return await sessionEvents(web, request, sessionId);
        } catch (error) {
          return failureResponse(error);
        }
      },
      /**
       * `POST <mount>/api/canvas`: the canvas in a chat, as the person its
       * bearer names (`CanvasApiRequest`, JSON). Every operation the web
       * canvas performs through its server actions and read route, through
       * the same calls and their member and approver checks. Bearer only: no
       * cookie identity, and an agent's token is refused.
       */
      async canvas(request: Request): Promise<Response> {
        try {
          if (request.method !== "POST") throw invalid("canvas calls are sent with POST");
          if (!/^application\/json\b/iu.test(request.headers.get("content-type") ?? ""))
            throw invalid("canvas calls are JSON");
          const person = await personOf(request);
          if (person instanceof Response) return person;
          let body: unknown;
          try {
            body = await request.json();
          } catch {
            throw invalid("the canvas call is not JSON");
          }
          const call = canvasApiRequest.parse(body);
          const ops = bind(person);
          const result = await (async (): Promise<CanvasActionResult<unknown>> => {
            switch (call.call) {
              case "read":
                return await ops.readCall(call.request);
              case "session": {
                const input = plainObject(call.input, "request");
                return await ops.sessionCall(input, sessionReads.has(String(input.operation)));
              }
              case "drafts":
                return await ops.draftsCall("POST", call.path, call.body, false);
              case "threads":
                return await ops.threadsCall(call.operation, call.input, false);
              case "create_session":
                return await ops.mutations.createSession(call.input);
              case "import_preview":
                return await ops.importPreviewCall(call.input);
              case "import_save":
                return await ops.importSaveCall(call.input);
              case "viewer":
                return await answer(async () => {
                  const now = await ops.access();
                  return {
                    canApprove: now.approver,
                    canDraft: now.writable,
                    authors: data.actorNames?.() !== undefined,
                  };
                });
            }
          })();
          return Response.json(result, {
            status: result.ok ? 200 : failureStatus(result.error),
            headers: noStore,
          });
        } catch (error) {
          return failureResponse(error);
        }
      },
      /**
       * `GET <mount>/api/canvas/events?session_id=…`: one session's live
       * revisions for the canvas in a chat, as the person its bearer names.
       */
      async canvasEvents(request: Request): Promise<Response> {
        try {
          if (request.method !== "GET") throw invalid("events are read with GET");
          const person = await personOf(request);
          if (person instanceof Response) return person;
          const sessionId = new URL(request.url).searchParams.get("session_id") ?? "";
          return await sessionEvents(bind(person), request, sessionId);
        } catch (error) {
          return failureResponse(error);
        }
      },
      /**
       * `<mount>/api/mcp`: the work-session tools for an MCP agent holding an
       * OAuth grant for this app. The route requires an app-verified bearer. The agent
       * context allows reads, staging, layout, threads, proposals and rules;
       * the kernel refuses Save and every canonical write. One conversation
       * per grant and MCP session; one turn per tool call.
       */
      async mcp(request: Request): Promise<Response> {
        try {
          const binding = data.agent();
          if (binding === undefined)
            throw new CanvasHostUnavailable("This app serves no MCP agents in this mode.");
          const opened = await binding.open(request);
          if (opened instanceof Response) return opened;
          const session = opened;
          const forwarded: Request = request;
          try {
            if (roles.viewer !== undefined && !session.supportsViewer) throw accessRequired();
            const chat = await data.chat?.();
            // Without the built document the route offers no view: text only.
            const document = chat === undefined ? null : await chat.html();
            const handler = createWorkSessionMcpHandler({
              definition,
              ...(chat === undefined
                ? {}
                : {
                    canvas: {
                      ...(document === null
                        ? {}
                        : {
                            read: async () =>
                              canvasResourceContents(chat, { appId, definition }, document),
                          }),
                      reviewLink: chat.reviewLink,
                      webLink: (sessionId: string) =>
                        `${new URL(chat.publicOrigin).origin}/${appId}/${encodeURIComponent(sessionId)}`,
                    },
                  }),
              // One conversation per grant and MCP session; a request without
              // an MCP session is its own.
              conversationId: JSON.stringify([
                session.grantId,
                request.headers.get("mcp-session-id") ?? randomUUID(),
              ]),
              createSessionRetryScope: session.grantId,
              canSubmitDraft: session.canSubmitDraft === true,
              canSubmitWholeSession: session.canSubmitWholeSession === true,
              canPublishStaged: session.canPublishStaged === true,
              canReviseDraft: session.canReviseDraft === true,
              canApproveDraft: session.canApproveDraft === true,
              canInspectDraft: session.canInspectDraft === true,
              canReadRecentActivity: session.canReadRecentActivity === true,
              contextForTurn: (turnId, action) =>
                session.contextForTurn(
                  turnId,
                  roles.viewer !== undefined ||
                    action?.kind === "publish" ||
                    action?.kind === "revise" ||
                    action?.kind === "approve" ||
                    action?.kind === "inspect" ||
                    action?.kind === "activity"
                    ? roles
                    : undefined,
                  action,
                ),
            });
            return closeAfter(await handler.fetch(forwarded), session.close);
          } catch (error) {
            await session.close();
            throw error;
          }
        } catch (error) {
          return failureResponse(error);
        }
      },
    },
  };
}
