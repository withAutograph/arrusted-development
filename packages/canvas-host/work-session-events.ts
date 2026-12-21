import { Client } from "pg";
import type { PostgresDataContext } from "@autograph/generated-app-runtime/postgres";
import type { DataDefinition } from "@autograph/generated-app-runtime/data";
import { createWorkSessionClient } from "@autograph/generated-app-runtime/data";

export type ProtectedDataPayload =
  | null
  | boolean
  | number
  | string
  | readonly ProtectedDataPayload[]
  | { readonly [key: string]: ProtectedDataPayload };

export type VerifiedDataRuntime = {
  databaseUrl: string;
  database: string;
  hostname: string;
  port: number;
  runtimeRole: string;
  environment: "local" | "hosted";
};

const rejectRuntime = () => new Error("Runtime database configuration is invalid");

const assertRuntime = (runtime: VerifiedDataRuntime) => {
  const url = new URL(runtime.databaseUrl);
  const checks = [
    ["postgres:", "postgresql:"].includes(url.protocol),
    url.hostname === runtime.hostname,
    Number(url.port || 5432) === runtime.port,
    decodeURIComponent(url.pathname.slice(1)) === runtime.database,
    decodeURIComponent(url.username) === runtime.runtimeRole,
    url.password.length > 0,
    url.hash.length === 0,
    url.searchParams.getAll("sslmode").length === 1,
    url.searchParams.get("sslmode") ===
      (runtime.environment === "local" ? "disable" : "verify-full"),
    runtime.environment !== "local" ||
      ["127.0.0.1", "localhost", "[::1]", "::1"].includes(runtime.hostname.toLowerCase()),
    [...url.searchParams.keys()].every((key) => ["sslmode", "channel_binding"].includes(key)),
    url.searchParams.getAll("channel_binding").length <= 1,
    !url.searchParams.has("channel_binding") ||
      url.searchParams.get("channel_binding") === "require",
  ];
  if (!checks.every(Boolean)) throw rejectRuntime();
};

const agentWorkOperations = new Set([
  "list",
  // A new session for the person the agent acts for (theirs, like `git checkout -b`).
  "create",
  "get_without_overlay",
  "entries",
  "read_deletions",
  "read_creations",
  "stage",
  "unstage",
  "stage_delete",
  "unstage_delete",
  "stage_create",
  "unstage_create",
  "discard_source",
  "discard_turn",
  "thread_open",
  // The agent asks the person to Save; the person answers in the canvas.
  "save_request",
  "submit_draft",
  "submission_outcome",
  "thread_reply",
  "thread_resolve",
  "propose",
  "dismiss",
  "rule_create",
  "rule_parameters",
  "rule_remove",
  // Layout and as-of only: the kernel refuses any other session patch from an agent.
  "update",
]);
const agentModelReads = new Set(["get", "list", "count", "aggregate", "history"]);

/**
 * The agent context's capability list: the generated data clients' reads and
 * the agent work-session operations, including starting a session and a
 * layout update. Never get with the overlay, writes, or human-only session
 * operations.
 */
export function agentCapabilityAllowed(
  definition: Pick<DataDefinition, "models">,
  capability: string,
): boolean {
  if (capability.startsWith("work_session."))
    return agentWorkOperations.has(capability.slice("work_session.".length));
  return definition.models.some((model) => {
    if (!capability.startsWith(`${model.id}.`)) return false;
    const rest = capability.slice(model.id.length + 1);
    if (agentModelReads.has(rest)) return true;
    return model.relations.some(
      (relation) => relation.id !== undefined && rest === `relations.${relation.id}.list`,
    );
  });
}

/** The connection a work-session event stream listens on. */
export type WorkSessionListener = {
  query(sql: string): Promise<unknown>;
  on(
    event: "notification",
    listener: (message: { channel: string; payload?: string }) => void,
  ): unknown;
  on(event: "error" | "end", listener: () => void): unknown;
  end(): Promise<void>;
};

async function connectListener(runtime: VerifiedDataRuntime): Promise<WorkSessionListener> {
  assertRuntime(runtime);
  // Its own direct connection: LISTEN outlives any data-context transaction.
  const client = new Client({ connectionString: runtime.databaseUrl });
  client.on("error", () => {
    /* The stream ends through its own error listener; errors carry private connection data. */
  });
  await client.connect();
  return client;
}

/**
 * Server-Sent Events carrying one work session's revisions, for a verified
 * human data context. The session is read (without its overlay) as that
 * human, so a session they cannot read never streams. `revision` events carry
 * only the revision, and a `data` event says published data of this app and
 * customer changed; the browser re-reads through its own authorized reads. The context
 * is used only before the response returns; the stream ends when `signal`
 * aborts, the reader cancels or the connection fails or closes, and the
 * browser reconnects.
 */
export async function workSessionEventsResponse(input: {
  context: PostgresDataContext;
  schemaVersion: string;
  runtime: VerifiedDataRuntime;
  sessionId: string;
  signal: AbortSignal;
  /** Tests substitute the listening connection. */
  connect?: (runtime: VerifiedDataRuntime) => Promise<WorkSessionListener>;
}): Promise<Response> {
  // Set from the session the read returns: notifications carry its canonical id.
  let prefix: string | undefined;
  const heard: string[] = [];
  const encoder = new TextEncoder();
  // Revisions heard before the stream starts wait here, so none committed
  // between LISTEN and the stream's start is lost.
  const pending: string[] = [];
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let open = true;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  const send = (text: string) => {
    if (!open) return;
    if (controller === undefined) pending.push(text);
    else controller.enqueue(encoder.encode(text));
  };
  const listener = await (input.connect ?? connectListener)(input.runtime);
  // One idempotent teardown for abort, cancel, connection error and close.
  const finish = () => {
    if (!open) return;
    open = false;
    clearInterval(keepAlive);
    input.signal.removeEventListener("abort", finish);
    void listener.end().catch(() => {});
    try {
      controller?.close();
    } catch {
      /* The reader already cancelled the stream. */
    }
  };
  // A disconnect while the session is read ends the listener then, not after.
  if (input.signal.aborted) finish();
  else input.signal.addEventListener("abort", finish, { once: true });
  const hear = (payload: string) => {
    if (prefix !== undefined && payload.startsWith(prefix))
      send(`event: revision\ndata: ${payload.slice(prefix.length)}\n\n`);
  };
  // Published data of this app and customer changed: the browser re-reads.
  const scope = `${input.context.scope.appId}:${input.context.scope.customerId}`;
  let dataHeard = false;
  listener.on("notification", ({ channel, payload }) => {
    if (payload === undefined) return;
    if (channel === "kernel_canonical" && payload === scope) {
      if (prefix === undefined) dataHeard = true;
      else send("event: data\ndata: \n\n");
      return;
    }
    if (channel !== "kernel_work_session") return;
    if (prefix === undefined) heard.push(payload);
    else hear(payload);
  });
  listener.on("error", finish);
  listener.on("end", finish);
  let revision: number;
  try {
    // Listen before reading, so no revision committed after the read is missed.
    await listener.query("listen kernel_work_session; listen kernel_canonical");
    const session = await createWorkSessionClient(input.context, input.schemaVersion).request({
      operation: "get",
      session_id: input.sessionId,
      overlay: false,
    });
    revision = session.revision;
    prefix = `${input.context.scope.customerId}:${session.id}:`;
    for (const payload of heard.splice(0)) hear(payload);
    if (dataHeard) send("event: data\ndata: \n\n");
  } catch (error) {
    // The browser left first: its stream simply ends.
    if (!open) return new Response(null, { status: 204 });
    finish();
    throw error;
  }
  const stream = new ReadableStream<Uint8Array>({
    start(started) {
      started.enqueue(encoder.encode(`event: revision\ndata: ${revision}\n\n`));
      controller = started;
      for (const text of pending.splice(0)) send(text);
      if (!open) {
        started.close();
        return;
      }
      // Proxies close idle streams; a comment line keeps this one open.
      keepAlive = setInterval(() => send(": keep-alive\n\n"), 25_000);
    },
    cancel() {
      controller = undefined;
      finish();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" },
  });
}
