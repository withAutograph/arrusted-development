// @vitest-environment node
// Owned-PostgreSQL round trips through the canvas host with app-managed
// authentication. Test adapters supply roles from app assignments.
// A member creates a session, stages and Saves it as a draft; every member
// reads the drafts, diffs, activity and authors and replies on its threads,
// only its author resolves and no member acts on it; an approver lists,
// reads, notes, threads and approves it, and reads a discarded one on the
// Rejected tab; the events route streams the session's revision and closes its
// listener on abort. MCP tools use the app's bearer verification with agent
// limits and one turn per call. They refuse browser sessions and cut off
// agents when an assignment is removed. Reuses the work-session acceptance
// fixture's private cluster and test-owned app.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, test, vi } from "vitest";
import {
  createDataClient,
  type DraftChangeSetDiff,
  type WorkSession,
} from "@autograph/generated-app-runtime/data";
import {
  createPostgresDataContext,
  type PostgresDataContext,
} from "@autograph/generated-app-runtime/postgres";
import type { WorkSessionListener } from "../work-session-events";
import { Client } from "pg";
import {
  human,
  install,
  runtimeOf,
  startPostgres,
  stopPostgres,
  type InstalledApp,
} from "../../work-session-tools/__tests__/postgres-fixture";
import {
  createCanvasHost,
  createCanvasAgentSession,
  createCanvasPerson,
  runtimeFromDatabaseUrl,
  type CanvasActionResult,
  type CanvasDataOptions,
  type CanvasHostData,
  type CanvasPersonData,
  type CanvasViewer,
} from "../server";
type Who = {
  actorId: string;
  customerId: string;
  grants: readonly { role: string; fenceGeneration: number }[];
};

/** Edits are last-write-wins: sent with no revision or request id. */
const isEdit = (request: Record<string, unknown>) =>
  ["update", "stage", "unstage", "discard_source", "discard_turn"].includes(
    String(request.operation),
  );

const editor = [{ role: "editor", fenceGeneration: 1 }];
/** The session's author. */
const author: Who = { actorId: "person", customerId: "tenant", grants: editor };
/** Another member of the same customer. */
const colleague: Who = { actorId: "colleague", customerId: "tenant", grants: editor };
/** An approver of the same customer. */
const boss: Who = {
  actorId: "boss",
  customerId: "tenant",
  grants: [{ role: "approver", fenceGeneration: 1 }],
};
/** A member of another customer, which the runtime does not serve. */
const outsider: Who = { actorId: "outsider", customerId: "elsewhere", grants: editor };

const ok = async <T>(result: Promise<CanvasActionResult<unknown>>): Promise<T> => {
  const settled = await result;
  assert.ok(settled.ok, `action failed: ${JSON.stringify(settled)}`);
  return settled.value as T;
};
const refused = async (result: Promise<CanvasActionResult<unknown>>, code: string) => {
  const settled = await result;
  assert.equal(settled.ok, false, `expected a refusal: ${JSON.stringify(settled)}`);
  if (!settled.ok) assert.equal(settled.error.code, code, JSON.stringify(settled.error));
};

async function bind(app: InstalledApp, request: Record<string, unknown>, operation: string) {
  const result = (
    await app.owner.query(`select ${operation}($1::jsonb) result`, [
      JSON.stringify({ principal_name: app.runtimeRole, app_id: app.app, ...request }),
    ])
  ).rows[0].result;
  assert.equal(result.ok, true, `${operation}: ${JSON.stringify(result)}`);
}

/** Headers and signed-in user for the next test request. */
type RequestState = { headers: Headers; who: Who | null; ended: number };

/** Current app assignments. */
const assignments: Record<string, string[]> = {
  "tenant:person": ["editor"],
  "tenant:colleague": ["editor"],
  "tenant:boss": ["approver"],
  "elsewhere:outsider": ["editor"],
};
/** Issued agent tokens: the grant and the user it acts for. */
const agentTokens: Record<
  string,
  { grantId: string; actorId: string; customerId: string; canReviseDraft?: boolean }
> = {
  "revision-token": {
    grantId: "grant-revision",
    actorId: "boss",
    customerId: "tenant",
    canReviseDraft: true,
  },
  "legacy-agent-token": { grantId: "grant-legacy", actorId: "person", customerId: "tenant" },
};
const denied = (code: string, status: number) => Object.assign(new Error(code), { code, status });

/**
 * The app's session scope and roles, and a runtime context that rechecks
 * the session before each transaction.
 */
function appData(
  app: InstalledApp,
  state: RequestState,
  issuedTokens = agentTokens,
): CanvasHostData {
  const session = async (options: CanvasDataOptions = {}): Promise<CanvasViewer> => {
    if (state.who === null) throw denied("auth_required", 401);
    const roles = assignments[`${state.who.customerId}:${state.who.actorId}`] ?? [];
    if (roles.length === 0 || (options.requiredRole && !roles.includes(options.requiredRole)))
      throw denied("app_access_required", 403);
    return { scope: { actorId: state.who.actorId, customerId: state.who.customerId }, roles };
  };
  const context = async (options: CanvasDataOptions) => {
    const { scope, roles } = await session(options);
    return createPostgresDataContext({
      pool: app.runtime,
      appId: app.app,
      customerId: scope.customerId,
      actorId: scope.actorId,
      sourceKind: "human",
      authorize: async () => {
        const current = await session(options);
        if (
          current.scope.actorId !== scope.actorId ||
          current.scope.customerId !== scope.customerId ||
          roles.some((role) => !current.roles.includes(role))
        )
          throw new Error("Authenticated scope or app role changed during operation");
      },
      verifyRelease: () => {},
    });
  };
  return {
    session,
    read: async (options, run) => await run({ context: await context(options) }),
    action: async (_payload, options, run) => {
      const ctx = await context(options);
      return await ctx.requestTransaction(() => run({ context: ctx }));
    },
    events: () => ({ runtime: runtimeFromDatabaseUrl(runtimeOf(app).databaseUrl) }),
    // The app's own bearer verification (the real one is Auth's
    // requireAgentGrantContext): a known grant whose user still holds an
    // assignment opens an agent session, re-checked per transaction.
    agent: () => ({
      open: async (request) => {
        const grant = issuedTokens[(request.headers.get("authorization") ?? "").slice(7)];
        const challenge =
          'Bearer resource_metadata="https://zone.test/.well-known/oauth-protected-resource/x/api/mcp", scope="work_session"';
        if (grant === undefined)
          return new Response(null, { status: 401, headers: { "www-authenticate": challenge } });
        const held = () => (assignments[`${grant.customerId}:${grant.actorId}`] ?? []).length > 0;
        if (!held()) return new Response(null, { status: 403 });
        return createCanvasAgentSession({
          pool: app.runtime,
          appId: app.app,
          definition: app.definition,
          grant: {
            grantId: grant.grantId,
            canSubmitDraft: true,
            canReviseDraft: grant.canReviseDraft === true,
            actorId: grant.actorId,
            organizationId: grant.customerId,
          },
          recheck: async () => {
            if (!held()) throw new Error("authorization_denied: the agent grant was revoked");
            return assignments[`${grant.customerId}:${grant.actorId}`];
          },
          verifyRelease: () => {},
        });
      },
    }),
    actorNames:
      () =>
      async ({ organizationId, actorIds }): Promise<Record<string, string>> =>
        organizationId === "tenant" && actorIds.includes("person") ? { person: "Pat Person" } : {},
  };
}

async function roundTrip(app: InstalledApp) {
  const state: RequestState = { headers: new Headers(), who: null, ended: 0 };
  const foundation = appData(app, state);
  const host = createCanvasHost({
    appId: app.app,
    definition: app.definition,
    roles: { member: "editor", approver: "approver", viewer: "viewer" },
    data: {
      ...foundation,
      // The real listener, observed: the route must end it when the browser leaves.
      events: () => ({
        runtime: foundation.events().runtime,
        connect: async (runtime) => {
          const client = new Client({ connectionString: runtime.databaseUrl });
          client.on("error", (error: Error & { code?: string }) => {
            if (error.code !== "57P01") throw error;
          });
          await client.connect();
          const end = client.end.bind(client);
          return Object.assign(client as unknown as WorkSessionListener, {
            end: async () => {
              state.ended += 1;
              await end();
            },
          });
        },
      }),
    },
  });
  /** The next server action, as `who`. */
  const as = (who: Who) => {
    state.who = who;
    state.headers = new Headers();
  };
  const page = (who: Who) => {
    state.who = who;
    state.headers = new Headers();
  };
  /**
   * One read through the read route, as the last `as` user: the Gateway
   * signs the POST and its body, and the app's proxy verifies both.
   */
  const readPath = `/${app.app}/api/read`;
  const readRoute = async (body: unknown): Promise<CanvasActionResult<unknown>> => {
    const text = JSON.stringify(body);
    const headers = new Headers(state.headers);
    headers.set("content-type", "application/json");
    const response = await host.routes.read(
      new Request(`https://zone.test${readPath}`, { method: "POST", headers, body: text }),
    );
    return (await response.json()) as CanvasActionResult<unknown>;
  };
  const reads = {
    session: (input: unknown) => readRoute({ read: "session", input }),
    list: (model: string, query: unknown) => readRoute({ read: "list", model, query }),
    drafts: (path: string, body: unknown = null) => readRoute({ read: "drafts", path, body }),
    threads: (operation: string, input: unknown) =>
      readRoute({ read: "threads", operation, input }),
    authors: (actorIds: string[]) => readRoute({ read: "authors", actor_ids: actorIds }),
  };
  /** A thread operation on its surface: `get` and `by_session` read, the rest are actions. */
  const threadCall = (operation: string, input: unknown) =>
    operation === "get" || operation === "by_session"
      ? reads.threads(operation, input)
      : host.mutations.threads(operation, input);

  // Published data the session works over, written before the installation
  // is protected; then the other actors' bindings and protection.
  const data = createDataClient(app.definition, human(app)) as unknown as Record<
    string,
    { create(values: unknown, options: unknown): Promise<unknown> }
  >;
  for (const [index, score] of ["10", "20"].entries())
    await data.item!.create(
      { owner: "person", score, phase: "draft" },
      { effectiveStart: "2026-01-01", idempotencyKey: `host-seed-${index}` },
    );
  for (const [actor, role] of [
    ["colleague", "editor"],
    ["boss", "approver"],
  ])
    await bind(
      app,
      { customer_id: "tenant", actor_id: actor, role, actor_kind: "human", fence_generation: 1 },
      "kernel_bind_actor_membership",
    );
  // New session: the browser names the session, the gesture and its as-of
  // date once and keeps all three across a retry, so a retry whose first
  // answer was lost replays (protected: the same signed request, or a new
  // one) and never creates a second session, even after midnight; other
  // content under the same ids is refused. The gesture here began
  // yesterday (UTC): the retries run "after midnight" with its date.
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const creation = {
    title: "Comp plan",
    models: ["item"],
    session_id: randomUUID(),
    request_id: randomUUID(),
    as_of: yesterday,
  };
  as(author);
  const { sessionId } = await ok<{ sessionId: string }>(host.mutations.createSession(creation));
  assert.equal(sessionId, creation.session_id);
  as(author);
  assert.deepEqual(await ok(host.mutations.createSession(creation)), { sessionId });
  as(author);
  await refused(
    host.mutations.createSession({ ...creation, title: "Other plan" }),
    "idempotency_conflict",
  );
  page(author);
  const listed = await host.sessions.list();
  assert.deepEqual(
    listed.map((s) => [s.id, s.title, s.models]),
    [[sessionId, "Comp plan", ["item"]]],
  );
  assert.equal(listed[0]!.asOf, yesterday);
  page(colleague);
  assert.equal(await host.sessions.get(sessionId), null);

  as(author);
  const rows = await ok<{ id: string; score: string }[]>(
    reads.list("item", {
      asOf: listed[0]!.asOf,
      orderBy: [{ field: "score", direction: "asc" }],
      select: ["id", "score"],
    }),
  );
  assert.deepEqual(
    rows.map((row) => row.score),
    ["10", "20"],
  );
  const header = async () => {
    as(author);
    return await ok<WorkSession>(
      reads.session({ operation: "get", session_id: sessionId, overlay: false }),
    );
  };
  const guard = async () => ({
    session_id: sessionId,
    expected_revision: (await header()).revision,
    request_id: randomUUID(),
  });
  const session = async (request: Record<string, unknown>) => {
    const body = isEdit(request)
      ? { session_id: sessionId, ...request }
      : { ...(await guard()), ...request };
    as(author);
    return await host.mutations.session(body);
  };
  const stageRequest = async (recordId: string, score: string) => ({
    operation: "stage",
    session_id: sessionId,
    changes: [
      {
        model_id: "item",
        record_id: recordId,
        field_id: "score",
        value: { type: "number", value: score },
      },
    ],
  });

  // Replaying the same request ID returns its receipt with no second effect.
  as(author);
  const staged = { operation: "pin", ...(await guard()), pinned: true };
  as(author);
  const replayHeaders = state.headers;
  const first = await ok<{ revision: number }>(host.mutations.session(staged));
  state.headers = replayHeaders;
  const again = await ok<{ revision: number }>(host.mutations.session(staged));
  assert.equal(again.revision, first.revision);
  assert.equal((await header()).revision, first.revision);
  // Staging is last-write-wins: no revision or request id; a repeat applies again.
  as(author);
  const stagedOnce = await ok<{ revision: number }>(
    host.mutations.session(await stageRequest(rows[0]!.id, "15")),
  );
  as(author);
  const stagedTwice = await ok<{ revision: number }>(
    host.mutations.session(await stageRequest(rows[0]!.id, "15")),
  );
  assert.equal(stagedTwice.revision, stagedOnce.revision + 1);

  // The host forwards a full page of requested IDs and the work-session overlay.
  const boundedIds = {
    where: [
      {
        field: "id",
        op: "in",
        value: [rows[0]!.id, ...Array.from({ length: 99 }, () => randomUUID())],
      },
    ],
    limit: 100,
  };
  const named = await ok<{ id: string; score: string }[]>(
    reads.list("item", { ...boundedIds, asOf: listed[0]!.asOf, work: { sessionId } }),
  );
  assert.deepEqual(
    named.map(({ id, score }) => ({ id, score })),
    [{ id: rows[0]!.id, score: "15" }],
  );

  // Each surface refuses the other's: a mutation sent to the read route and
  // a read sent to an action, with no effect.
  as(author);
  await refused(
    readRoute({ read: "session", input: await stageRequest(rows[0]!.id, "99") }),
    "contract_validation_failed",
  );
  as(author);
  await refused(
    host.mutations.session({ operation: "get", session_id: sessionId, overlay: false }),
    "contract_validation_failed",
  );
  assert.equal((await header()).revision, stagedTwice.revision);

  // Open a thread and Save as a draft (mainline is refused).
  const threadId = randomUUID();
  await ok(
    session({
      operation: "thread_open",
      thread_id: threadId,
      anchor: { model_id: "item", record_id: rows[0]!.id, field_id: "score" },
    }),
  );
  await ok(session({ operation: "thread_reply", thread_id: threadId, message: "Raise to 15?" }));
  // Save always writes a draft.
  const saved = await ok<{ change_set: { id: number } }>(session({ operation: "save" }));
  assert.equal("mode" in saved, false);
  const draftId = Number(saved.change_set.id);

  // The read route passes Show drafts through: every member reads the pending
  // draft's value over mainline when asked; published data stays as it was.
  for (const who of [author, colleague]) {
    as(who);
    for (const [includePendingDrafts, scores] of [
      [true, ["15", "20"]],
      [false, ["10", "20"]],
      [undefined, ["10", "20"]],
    ] as const) {
      const shown = await ok<{ score: string }[]>(
        reads.list("item", {
          asOf: listed[0]!.asOf,
          orderBy: [{ field: "score", direction: "asc" }],
          where: [{ field: "id", op: "in", value: rows.map(({ id }) => id) }],
          select: ["id", "score"],
          ...(includePendingDrafts === undefined ? {} : { includePendingDrafts }),
        }),
      );
      assert.deepEqual(
        shown.map((row) => row.score),
        scores,
      );
    }
  }

  // Every member reads the workspace's drafts, diffs, activity and authors.
  for (const who of [author, colleague]) {
    as(who);
    const listed = await ok<{ id: number; actor_id: string }[]>(reads.drafts("/api/drafts"));
    assert.deepEqual(
      listed.map((draft) => [Number(draft.id), draft.actor_id]),
      [[draftId, "person"]],
    );
    as(who);
    const diff = await ok<{ records: { fields: { field_id: string; proposed?: boolean }[] }[] }>(
      reads.drafts("/api/diff", { change_set_id: draftId }),
    );
    assert.equal(diff.records.length, 1);
    assert.deepEqual(
      diff.records[0]!.fields.filter((field) => field.proposed).map((field) => field.field_id),
      ["score"],
    );
    as(who);
    await ok(reads.drafts("/api/activity", { limit: 25 }));
    as(who);
    assert.deepEqual(await ok(reads.drafts("/api/drafts/rejected")), []);
    as(who);
    assert.deepEqual(await ok(reads.authors(["person"])), { person: "Pat Person" });
  }
  page(colleague);
  assert.deepEqual(await host.viewer(), {
    canApprove: false,
    canDraft: true,
    authors: true,
  });
  // The author lists the drafts their session saved; nobody else does.
  as(author);
  const fromSession = await ok<{ id: number; threads: Record<string, unknown> }[]>(
    reads.threads("by_session", { session_id: sessionId }),
  );
  assert.deepEqual(
    fromSession.map((draft) => [Number(draft.id), Object.keys(draft.threads)]),
    [[draftId, [threadId]]],
  );
  as(colleague);
  await refused(reads.threads("by_session", { session_id: sessionId }), "authorization_denied");
  // Any member reads a draft's threads and whether they may resolve them,
  // never which session it came from.
  for (const [who, canResolve] of [
    [author, true],
    [colleague, false],
  ] as const) {
    as(who);
    const draft = await ok<Record<string, unknown>>(
      reads.threads("get", { change_set_id: draftId }),
    );
    assert.equal(draft.can_resolve, canResolve);
    assert.equal(draft.actor_id, "person");
    assert.equal("source_ref" in draft, false);
    // Nor do the drafts list and the activity feed name the session.
    as(who);
    for (const row of await ok<Record<string, unknown>[]>(reads.drafts("/api/drafts")))
      assert.equal("source_ref" in row, false);
    as(who);
    for (const row of await ok<Record<string, unknown>[]>(
      reads.drafts("/api/activity", { limit: 25 }),
    ))
      if (row.source_kind === "work_session") assert.equal("source_ref" in row, false);
  }
  // The author and a colleague both reply.
  for (const [who, message] of [
    [author, "Market rate"],
    [colleague, "Agreed"],
  ] as const) {
    as(who);
    await ok(
      host.mutations.threads("reply", {
        change_set_id: draftId,
        thread_id: threadId,
        message,
        request_id: randomUUID(),
      }),
    );
  }
  // A colleague may not resolve another's thread, nor act on the draft.
  as(colleague);
  await refused(
    host.mutations.threads("resolve", {
      change_set_id: draftId,
      thread_id: threadId,
      request_id: randomUUID(),
    }),
    "authorization_denied",
  );
  for (const [path, body] of [
    ["/api/draft/approve", { change_set_id: draftId }],
    ["/api/draft/discard", { change_set_id: draftId, reason: "No." }],
    ["/api/draft/notes", { change_set_id: draftId, notes: "Mine now" }],
    ["/api/revert", { change_set_id: draftId }],
  ] as const) {
    as(colleague);
    await refused(host.mutations.drafts(path, body), "authorization_denied");
  }
  // A member of another customer uses none of the four thread operations.
  for (const [operation, input] of [
    ["by_session", { session_id: sessionId }],
    ["get", { change_set_id: draftId }],
    [
      "reply",
      { change_set_id: draftId, thread_id: threadId, message: "Hi", request_id: randomUUID() },
    ],
    ["resolve", { change_set_id: draftId, thread_id: threadId, request_id: randomUUID() }],
  ] as const) {
    as(outsider);
    await refused(threadCall(operation, input), "authorization_denied");
  }
  // Drafts are no secret within the app: a missing one is missing to anyone.
  const missingId = draftId + 10_000;
  const missing = [
    ["get", { change_set_id: missingId }],
    [
      "reply",
      { change_set_id: missingId, thread_id: threadId, message: "Hi", request_id: randomUUID() },
    ],
    ["resolve", { change_set_id: missingId, thread_id: threadId, request_id: randomUUID() }],
  ] as const;
  for (const [operation, input] of missing)
    for (const who of [colleague, boss]) {
      as(who);
      await refused(threadCall(operation, input), "record_target_missing");
    }

  // The approver reviews: list, authors, diff, note, reply, resolve, approve.
  page(boss);
  // Protected mode has no author-name source, so the browser never asks.
  assert.deepEqual(await host.viewer(), {
    canApprove: true,
    canDraft: true,
    authors: true,
  });
  as(boss);
  const drafts = await ok<{ id: number; source_kind: string; actor_id: string }[]>(
    reads.drafts("/api/drafts"),
  );
  assert.deepEqual(
    drafts.map((draft) => [Number(draft.id), draft.source_kind, draft.actor_id]),
    [[draftId, "work_session", "person"]],
  );
  as(boss);
  assert.deepEqual(await ok(reads.authors(["person", "stranger"])), { person: "Pat Person" });
  as(boss);
  const diff = await ok<{ records: unknown[] }>(
    reads.drafts("/api/diff", {
      // The review module repeats a scope the host ignores.
      app_id: "canvas",
      customer_id: "canvas",
      change_set_id: draftId,
    }),
  );
  assert.equal(diff.records.length, 1);
  as(boss);
  await ok(
    host.mutations.drafts("/api/draft/notes", {
      app_id: "other-app",
      customer_id: "other-customer",
      change_set_id: draftId,
      notes: "Looks right",
    }),
  );
  as(boss);
  assert.equal(
    (await ok<{ notes: string }[]>(reads.drafts("/api/drafts")))[0]!.notes,
    "Looks right",
  );
  // The session is the author's alone, even to an approver.
  as(boss);
  await refused(reads.threads("by_session", { session_id: sessionId }), "authorization_denied");
  // Two clients: the author's canvas stays open (its events stream, which
  // feeds the Comments pane) while the approver replies; the author hears it.
  const authorEvents = new AbortController();
  const authorEventsPath = `/${app.app}/api/events/${sessionId}`;
  state.who = author;
  state.headers = new Headers();
  const authorStream = await host.routes.events(
    new Request(`https://zone.test${authorEventsPath}`, {
      headers: state.headers,
      signal: authorEvents.signal,
    }),
    sessionId,
  );
  assert.equal(authorStream.status, 200);
  const authorReader = authorStream.body!.getReader();
  assert.match(new TextDecoder().decode((await authorReader.read()).value), /^event: revision/u);
  // A repeated gesture (same request id, a new signed request) adds one message.
  const gesture = {
    change_set_id: draftId,
    thread_id: threadId,
    message: "Yes",
    request_id: randomUUID(),
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    as(boss);
    const reply = await ok<{ message: { message: string } }>(
      host.mutations.threads("reply", gesture),
    );
    assert.equal(reply.message.message, "Yes");
    if (attempt === 0) {
      // The reply reaches the author's open canvas as a data event, no data in it.
      const heard = await Promise.race([
        authorReader.read().then(({ value }) => new TextDecoder().decode(value)),
        new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 5_000)),
      ]);
      assert.equal(heard, "event: data\ndata: \n\n");
      as(author);
      type AuthorDraft = { threads: Record<string, { messages: { message: string }[] }> };
      const authorDrafts: AuthorDraft[] = await ok<AuthorDraft[]>(
        reads.threads("by_session", { session_id: sessionId }),
      );
      assert.equal(authorDrafts[0]!.threads[threadId]!.messages.at(-1)!.message, "Yes");
    }
  }
  authorEvents.abort();
  await authorReader.closed;
  const endedBefore = state.ended;
  // The draft's author resolves the thread; an approver may too.
  for (const who of [author, boss]) {
    as(who);
    await ok(
      host.mutations.threads("resolve", {
        change_set_id: draftId,
        thread_id: threadId,
        request_id: randomUUID(),
      }),
    );
  }
  as(boss);
  const threaded = await ok<{
    threads: Record<string, { resolved: boolean; messages: unknown[] }>;
  }>(reads.threads("get", { change_set_id: draftId }));
  assert.equal(threaded.threads[threadId]!.resolved, true);
  // The author's question, the author's and a colleague's replies, and one approver reply.
  assert.equal(threaded.threads[threadId]!.messages.length, 4);
  as(boss);
  await ok(host.mutations.drafts("/api/draft/approve", { change_set_id: draftId }));
  as(author);
  const published = await ok<{ score: string }[]>(
    reads.list("item", {
      asOf: listed[0]!.asOf,
      orderBy: [{ field: "score", direction: "asc" }],
      select: ["score"],
    }),
  );
  assert.deepEqual(
    published.map((row) => row.score),
    ["15", "20"],
  );

  // A second draft is discarded, listed as rejected, and its rows stay readable.
  const second = await ok<{ change_set: { id: number } }>(
    (async () => {
      const request = await stageRequest(rows[1]!.id, "30");
      as(author);
      await ok(host.mutations.session(request));
      return await session({ operation: "save" });
    })(),
  );
  // A rejection's note lands only with its discard: rejecting the draft that
  // was already published is refused and leaves its note as it was.
  as(boss);
  await refused(
    host.mutations.drafts("/api/draft/discard", { change_set_id: draftId, reason: "Too late." }),
    "draft_status_conflict",
  );
  as(boss);
  const stillPublished = await ok<{ status: string; notes: string | null }>(
    reads.threads("get", { change_set_id: draftId }),
  );
  assert.equal(stillPublished.status, "mainline");
  assert.equal(stillPublished.notes, "Looks right");
  as(boss);
  await ok(
    host.mutations.drafts("/api/draft/discard", {
      change_set_id: second.change_set.id,
      reason: "Not this quarter.",
    }),
  );
  as(boss);
  const rejected = await ok<{ id: number; notes: string | null; discard_reason?: string | null }[]>(
    reads.drafts("/api/drafts/rejected"),
  );
  assert.deepEqual(
    rejected.map((draft) => Number(draft.id)),
    [Number(second.change_set.id)],
  );
  assert.equal(rejected[0]!.discard_reason, "Not this quarter.");
  as(boss);
  const rejectedDiff = await ok<{ records: unknown[] }>(
    reads.drafts("/api/diff", { change_set_id: second.change_set.id }),
  );
  assert.equal(rejectedDiff.records.length, 1);

  // The events route streams the session's current revision first, and ends
  // its listener when the browser leaves.
  const eventsPath = `/${app.app}/api/events/${sessionId}`;
  const abort = new AbortController();
  const expectedRevision = (await header()).revision;
  state.who = author;
  state.headers = new Headers();
  const response = await host.routes.events(
    new Request(`https://zone.test${eventsPath}`, {
      headers: state.headers,
      signal: abort.signal,
    }),
    sessionId,
  );
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const opening = new TextDecoder().decode((await reader.read()).value);
  assert.equal(opening, `event: revision\ndata: ${expectedRevision}\n\n`);
  assert.equal(state.ended, endedBefore);
  abort.abort();
  await reader.closed;
  assert.equal(state.ended, endedBefore + 1);

  // The MCP route requires the app's agent bearer. A browser session is refused.
  const mcpPath = `/${app.app}/api/mcp`;
  let mcpSession: string | null = null;
  type RpcBody = {
    result?: { content: { text: string }[]; isError?: boolean; tools?: { name: string }[] };
    error?: unknown;
  } | null;
  /** One JSON-RPC call through the MCP route, as the agent: its status and answer. */
  const rpcStatus = async (
    id: number | null,
    method: string,
    params: unknown,
    who: "legacy-agent-token" | "revision-token" | "human" = "legacy-agent-token",
  ): Promise<{ status: number; body: RpcBody; headers: Headers }> => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params });
    const headers = new Headers(who === "human" ? {} : { authorization: `Bearer ${who}` });
    state.who = who === "human" ? author : null;
    headers.set("content-type", "application/json");
    headers.set("accept", "application/json, text/event-stream");
    headers.set("mcp-protocol-version", "2025-06-18");
    if (mcpSession !== null) headers.set("mcp-session-id", mcpSession);
    const response = await host.routes.mcp(
      new Request(`https://zone.test${mcpPath}`, { method: "POST", headers, body }),
    );
    mcpSession = response.headers.get("mcp-session-id") ?? mcpSession;
    const text = await response.text();
    if (id === null || text === "")
      return { status: response.status, body: null, headers: response.headers };
    if (response.status >= 300 && !text.includes("jsonrpc"))
      return {
        status: response.status,
        body: JSON.parse(text) as RpcBody,
        headers: response.headers,
      };
    // A JSON body, or one Server-Sent Event carrying the JSON-RPC response.
    const json = text.trimStart().startsWith("{")
      ? text
      : text
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5))
          .join("");
    return {
      status: response.status,
      body: JSON.parse(json) as RpcBody,
      headers: response.headers,
    };
  };
  const rpc = async (id: number | null, method: string, params: unknown) => {
    const { status, body } = await rpcStatus(id, method, params);
    assert.ok(status < 300, `${method}: ${status} ${JSON.stringify(body)}`);
    return body;
  };
  let rpcId = 10;
  /** One tool call; its decoded result (failing the test on a tool error). */
  const tool = async (name: string, args: Record<string, unknown>) => {
    const called = await rpc(rpcId++, "tools/call", { name, arguments: args });
    assert.ok(called?.result && !called.result.isError, `${name}: ${JSON.stringify(called)}`);
    return JSON.parse(called.result.content[0]!.text) as Record<string, unknown>;
  };
  const refusedTool = async (name: string, args: Record<string, unknown>, code: string) => {
    const called = await rpc(rpcId++, "tools/call", { name, arguments: args });
    assert.ok(called?.result?.isError, `${name}: ${JSON.stringify(called)}`);
    assert.equal(JSON.parse(called.result.content[0]!.text).code, code);
  };
  // A browser session (a human principal, or a cookie-only request) is refused.
  const browser = await rpcStatus(1, "initialize", {}, "human");
  assert.equal(browser.status, 401, JSON.stringify(browser.body));
  assert.match(browser.headers.get("www-authenticate") ?? "", /resource_metadata/u);
  await rpc(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "canvas-host-test", version: "1.0.0" },
  });
  await rpc(null, "notifications/initialized", {});
  const tools = (await rpc(2, "tools/list", {}))?.result?.tools?.map((t) => t.name) ?? [];
  for (const name of [
    "stage_changes",
    "read_deletions",
    "stage_delete",
    "unstage_delete",
    "submit_draft",
    "submission_outcome",
  ])
    assert.ok(tools.includes(name), JSON.stringify(tools));
  // Submission creates a draft. Publishing and approval stay separate.
  for (const name of tools.filter((tool) => tool !== "request_save"))
    assert.doesNotMatch(
      name,
      /save|publish|approve|discard_draft|setting|create_record|update_record/u,
    );
  const agentListed = await tool("list_sessions", {});
  assert.ok(JSON.stringify(agentListed).includes(sessionId), JSON.stringify(agentListed));

  // The agent works in a fresh session the author created.
  as(author);
  const { sessionId: work } = await ok<{ sessionId: string }>(
    host.mutations.createSession({
      title: "Agent legacy",
      models: ["item"],
      session_id: randomUUID(),
      request_id: randomUUID(),
      as_of: yesterday,
    }),
  );
  const described = await tool("describe_workspace", { session_id: work });
  let revision = (described.session as { revision: number }).revision;
  const found = await tool("find_records", { session_id: work, model: "Item", columns: ["Score"] });
  const [agentFirst, agentSecond] = (found.records as { record_id: string }[]).map(
    (r) => r.record_id,
  );
  assert.ok(agentFirst && agentSecond, JSON.stringify(found));

  const deletionTarget = { session_id: work, model: "Item", record_id: agentFirst };
  await refusedTool(
    "stage_delete",
    { ...deletionTarget, expected_revision: revision - 1 },
    "revision_conflict",
  );
  const stagedDeletion = await tool("stage_delete", {
    ...deletionTarget,
    expected_revision: revision,
    note: "Removes a duplicate",
  });
  assert.deepEqual(stagedDeletion, { revision: ++revision, pending_deletion: true });
  const readDeletions = () => tool("read_deletions", { session_id: work });
  const pending = await readDeletions();
  assert.equal(pending.revision, revision);
  const deletions = pending.deletions as (Record<string, unknown> & { turn_id: string })[];
  assert.equal(deletions.length, 1);
  const { turn_id, ...deletion } = deletions[0]!;
  assert.match(turn_id, /^[0-9a-f-]{36}$/u);
  assert.deepEqual(deletion, {
    model: "Item",
    record_id: agentFirst,
    as_of: yesterday,
    source: "agent",
    note: "Removes a duplicate",
    stale: false,
  });
  assert.deepEqual((await tool("read_entries", { session_id: work })).entries, []);

  // The same live grant may still inspect removals after an app role downgrade.
  // Keep the fixture's DB membership at editor so this proves the host's check.
  assignments["tenant:person"] = ["viewer"];
  try {
    assert.deepEqual(await readDeletions(), pending);
    await refusedTool(
      "stage_delete",
      { ...deletionTarget, record_id: agentSecond, expected_revision: revision },
      "authorization_denied",
    );
    await refusedTool(
      "unstage_delete",
      { ...deletionTarget, expected_revision: revision },
      "authorization_denied",
    );
    assert.deepEqual(await readDeletions(), pending);
  } finally {
    assignments["tenant:person"] = ["editor"];
  }
  assert.deepEqual(
    await tool("unstage_delete", { ...deletionTarget, expected_revision: revision }),
    {
      revision: ++revision,
      pending_deletion: false,
    },
  );
  assert.deepEqual(await readDeletions(), { revision, deletions: [] });

  // The browser still doesn't stage removals. Seed a human-authored removal
  // directly through a trusted test context and undo it through the browser action.
  await human(app).transaction((db) =>
    db.call("kernel_work_session", {
      operation: "stage_delete",
      schema_version: app.definition.schemaVersion,
      session_id: work,
      model_id: "item",
      record_id: agentFirst,
      expected_revision: revision,
      request_id: randomUUID(),
    }),
  );
  revision++;
  await refusedTool(
    "unstage_delete",
    { ...deletionTarget, expected_revision: revision },
    "authorization_denied",
  );
  as(author);
  const humanUndo = await ok<{ revision: number }>(
    host.mutations.session({
      operation: "unstage_delete",
      session_id: work,
      model_id: "item",
      record_id: agentFirst,
      expected_revision: revision,
      request_id: randomUUID(),
    }),
  );
  assert.equal(humanUndo.revision, ++revision);
  assert.deepEqual(await readDeletions(), { revision, deletions: [] });

  const agentStaged = await tool("stage_changes", {
    session_id: work,
    changes: [{ model: "Item", record_id: agentFirst, column: "Score", value: "17" }],
  });
  revision = agentStaged.revision as number;
  const agentAgain = await tool("stage_changes", {
    session_id: work,
    changes: [{ model: "Item", record_id: agentSecond, column: "Score", value: "27" }],
  });
  revision = agentAgain.revision as number;
  // One turn per tool call: the two stagings carry different turns.
  const entries = await tool("read_entries", { session_id: work });
  const turns = new Set((entries.entries as { turn_id: string }[]).map((e) => e.turn_id));
  assert.equal(turns.size, 2, JSON.stringify(entries));
  revision = (
    await tool("unstage", {
      session_id: work,
      model: "Item",
      record_id: agentSecond,
      column: "Score",
    })
  ).revision as number;
  const opened = await tool("open_thread", {
    session_id: work,
    expected_revision: revision,
    anchor: { model: "Item", record_id: agentFirst },
  });
  revision = opened.revision as number;
  revision = (
    await tool("reply", {
      session_id: work,
      expected_revision: revision,
      thread_id: opened.thread_id,
      message: "Raising the lower score",
    })
  ).revision as number;
  revision = (
    await tool("propose_changes", {
      session_id: work,
      expected_revision: revision,
      thread_id: opened.thread_id,
      changes: [{ model: "Item", record_id: agentSecond, column: "Phase", value: "Done" }],
    })
  ).revision as number;
  revision = (
    await tool("create_rule", {
      session_id: work,
      expected_revision: revision,
      model: "Item",
      column: "Score",
      value: {
        type: "multiply",
        left: { type: "field", field: "Score" },
        right: { type: "parameter", parameter: "factor" },
      },
      parameters: { factor: { type: "number", value: "2" } },
    })
  ).revision as number;
  const added = await tool("add_unit", {
    session_id: work,
    kind: "chart",
    model: "Item",
    group_by: "Phase",
  });
  assert.ok(typeof added.unit_id === "string", JSON.stringify(added));
  // The author sees the agent's staged work; the agent cannot Save it.
  as(author);
  const agentHeader = await ok<{ revision: number }>(
    reads.session({ operation: "get", session_id: work, overlay: false }),
  );
  assert.ok(agentHeader.revision > revision - 1, JSON.stringify(agentHeader));

  // An approver's Save and approve: the canvas Saves the approver's session
  // (a draft, like every Save), then approves that draft through the
  // ordinary approval, which a member is refused.
  const bossCreation = {
    title: "Boss plan",
    models: ["item"],
    session_id: randomUUID(),
    request_id: randomUUID(),
    as_of: "2026-01-01",
  };
  as(boss);
  await ok(host.mutations.createSession(bossCreation));
  const bossRevision = async () => {
    as(boss);
    return (
      await ok<WorkSession>(
        reads.session({ operation: "get", session_id: bossCreation.session_id, overlay: false }),
      )
    ).revision;
  };
  const bossCall = async (request: Record<string, unknown>) => {
    const body = isEdit(request)
      ? { session_id: bossCreation.session_id, ...request }
      : {
          session_id: bossCreation.session_id,
          expected_revision: await bossRevision(),
          request_id: randomUUID(),
          ...request,
        };
    as(boss);
    return await ok<{ change_set: { id: number } | null }>(host.mutations.session(body));
  };
  await bossCall({
    operation: "stage",
    changes: [
      {
        model_id: "item",
        record_id: rows[1]!.id,
        field_id: "score",
        value: { type: "number", value: "25" },
      },
    ],
  });
  const bossSaved = await bossCall({ operation: "save" });
  const bossDraft = Number(bossSaved.change_set!.id);
  as(colleague);
  await refused(
    host.mutations.drafts("/api/draft/approve", { change_set_id: bossDraft }),
    "authorization_denied",
  );
  // A revision-only grant replaces the named draft once, even across MCP turns.
  // The human still has to approve the successor.
  const correction = {
    change_set_id: bossDraft,
    request_key: randomUUID(),
    corrections: [
      {
        modelId: "item",
        recordId: rows[1]!.id,
        effectiveStart: "2026-01-01",
        values: { score: "26" },
      },
    ],
  };
  const revise = async () => {
    const { body } = await rpcStatus(
      rpcId++,
      "tools/call",
      {
        name: "revise_draft",
        arguments: correction,
      },
      "revision-token",
    );
    assert.ok(body?.result && !body.result.isError, JSON.stringify(body));
    return JSON.parse(body.result.content[0]!.text);
  };
  const successor = await revise();
  assert.equal(successor.discarded_change_set_id, bossDraft);
  assert.equal(successor.outcome, "submitted");
  assert.deepEqual(await revise(), successor);
  as(boss);
  await ok(host.mutations.drafts("/api/draft/approve", { change_set_id: successor.change_set_id }));
  as(colleague);
  const approved = await ok<{ id: string; score: string }[]>(
    reads.list("item", { asOf: "2026-01-01", select: ["id", "score"] }),
  );
  assert.equal(approved.find((row) => row.id === rows[1]!.id)?.score, "26");

  // The agent context refuses Save and canonical writes before any
  // kernel call, whatever the tool surface.
  const agentSession = createCanvasAgentSession({
    pool: app.runtime,
    appId: app.app,
    definition: app.definition,
    grant: { grantId: "grant-legacy", actorId: "person", organizationId: "tenant" },
    recheck: async () => {},
    verifyRelease: () => {},
  });
  const context = agentSession.contextForTurn(randomUUID());
  const workSessions = createDataClient(app.definition, context).workSessions;
  await assert.rejects(
    workSessions.request({ operation: "get", session_id: work }),
    /authorization_denied.*work_session\.get/u,
  );
  await assert.rejects(
    workSessions.request({
      operation: "get",
      session_id: work,
      overlay: false,
      include_deletions: true,
    }),
    /authorization_denied.*work_session\.get/u,
  );
  for (const capability of [
    "work_session.save",
    "item.create",
    "item.update",
    "drafts.kernel_approve_draft_change_set",
  ])
    await assert.rejects(context.authorize(capability), /authorization_denied/u, capability);
  // Removing the assignment cuts the agent off on its next call.
  delete assignments["tenant:person"];
  const removed = await rpcStatus(rpcId++, "tools/call", {
    name: "list_sessions",
    arguments: {},
  });
  assert.equal(removed.status, 403);
  assignments["tenant:person"] = ["editor"];
}

/** Issued canvas tokens: the person each acts as (the real verifier is Auth's). */
const canvasTokens: Record<string, { actorId: string; customerId: string }> = {
  "canvas-person": { actorId: "person", customerId: "tenant" },
  "canvas-boss": { actorId: "boss", customerId: "tenant" },
  "canvas-colleague": { actorId: "colleague", customerId: "tenant" },
};

/**
 * The canvas API (the canvas in a chat): the person comes
 * from the canvas bearer only, through `createCanvasPerson`, and every
 * operation goes through the web canvas's own calls and checks.
 */
async function canvasApi(app: InstalledApp) {
  const state: RequestState = { headers: new Headers(), who: null, ended: 0 };
  const foundation = appData(app, state);
  const host = createCanvasHost({
    appId: app.app,
    definition: app.definition,
    roles: { member: "editor", approver: "approver" },
    data: {
      ...foundation,
      person: async (request) => {
        const token = /^Bearer (.+)$/u.exec(request.headers.get("authorization") ?? "")?.[1];
        const grant = token === undefined ? undefined : canvasTokens[token];
        if (grant === undefined)
          return Response.json(
            { ok: false, error: { code: "auth_required", message: "Sign in." } },
            { status: 401 },
          );
        const roles = () => assignments[`${grant.customerId}:${grant.actorId}`] ?? [];
        return createCanvasPerson({
          pool: app.runtime,
          appId: app.app,
          grant: { actorId: grant.actorId, organizationId: grant.customerId },
          recheck: async () => roles(),
          verifyRelease: () => {},
        });
      },
    },
  });
  const seed = createDataClient(app.definition, human(app)) as unknown as Record<
    string,
    { create(values: unknown, options: unknown): Promise<unknown> }
  >;
  await seed.item!.create(
    { owner: "person", score: "10", phase: "draft" },
    { effectiveStart: "2026-01-01", idempotencyKey: "chat-seed" },
  );
  for (const [actor, role] of [
    ["colleague", "editor"],
    ["boss", "approver"],
  ])
    await bind(
      app,
      { customer_id: "tenant", actor_id: actor, role, actor_kind: "human", fence_generation: 1 },
      "kernel_bind_actor_membership",
    );
  const call = async (token: string | null, body: unknown, cookieUser: Who | null = null) => {
    // A signed-in browser session alongside never stands in for the bearer.
    state.who = cookieUser;
    const headers = new Headers({ "content-type": "application/json" });
    if (token !== null) headers.set("authorization", `Bearer ${token}`);
    const response = await host.routes.canvas(
      new Request(`https://zone.test/${app.app}/api/canvas`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
    );
    return {
      status: response.status,
      result: (await response.json()) as CanvasActionResult<unknown>,
    };
  };
  const value = async <T>(token: string, body: unknown): Promise<T> => {
    const { result } = await call(token, body);
    assert.ok(result.ok, JSON.stringify(result));
    return result.value as T;
  };

  // No bearer, an unknown one, or only a browser session: nothing.
  assert.equal((await call(null, { call: "viewer" }, author)).status, 401);
  assert.equal((await call("agent-token", { call: "viewer" })).status, 401);
  assert.deepEqual(await value("canvas-person", { call: "viewer" }), {
    canApprove: false,
    canDraft: true,
    authors: true,
  });
  assert.equal(
    (await value<{ canApprove: boolean }>("canvas-boss", { call: "viewer" })).canApprove,
    true,
  );

  // The person creates a session, stages a value and Saves it, as themselves.
  const sessionId = randomUUID();
  await value("canvas-person", {
    call: "create_session",
    input: {
      title: "Chat plan",
      models: ["item"],
      session_id: sessionId,
      request_id: randomUUID(),
      as_of: "2026-06-01",
    },
  });
  const rows = await value<{ id: string }[]>("canvas-person", {
    call: "read",
    request: { read: "list", model: "item", query: { asOf: "2026-06-01", select: ["id"] } },
  });
  const header = () =>
    value<WorkSession>("canvas-person", {
      call: "read",
      request: {
        read: "session",
        input: { operation: "get", session_id: sessionId, overlay: false },
      },
    });
  const guard = async () => ({
    session_id: sessionId,
    expected_revision: (await header()).revision,
    request_id: randomUUID(),
  });
  await value("canvas-person", {
    call: "session",
    input: {
      operation: "stage",
      session_id: sessionId,
      changes: [
        {
          model_id: "item",
          record_id: rows[0]!.id,
          field_id: "score",
          value: { type: "number", value: "42" },
        },
      ],
    },
  });
  const entries = await value<WorkSession>("canvas-person", {
    call: "read",
    request: { read: "session", input: { operation: "get", session_id: sessionId } },
  });
  assert.deepEqual(
    entries.overlay.map((entry) => [entry.field_id, entry.author_kind]),
    [["score", "human"]],
  );
  // The person's selection, as presence: no revision, and the agent reads it.
  const unchanged = (await header()).revision;
  await value("canvas-person", {
    call: "session",
    input: {
      operation: "presence",
      session_id: sessionId,
      selection: [{ model_id: "item", record_id: rows[0]!.id, field_id: "score" }],
    },
  });
  assert.equal((await header()).revision, unchanged);
  assert.deepEqual((await header()).presence?.selection, [
    { model_id: "item", record_id: rows[0]!.id, field_id: "score" },
  ]);
  // A colleague's canvas never reads the person's session.
  const peek = await call("canvas-colleague", {
    call: "read",
    request: { read: "session", input: { operation: "get", session_id: sessionId } },
  });
  assert.equal(peek.result.ok, false);
  // Save always writes a draft.
  const saved = await value<{ change_set: { id: number } }>("canvas-person", {
    call: "session",
    input: { operation: "save", ...(await guard()) },
  });
  const draftId = Number(saved.change_set.id);

  // Review: every member reads the drafts; only an approver approves.
  const drafts = await value<{ id: number }[]>("canvas-colleague", {
    call: "read",
    request: { read: "drafts", path: "/api/drafts", body: null },
  });
  assert.deepEqual(
    drafts.map((draft) => Number(draft.id)),
    [draftId],
  );
  const notApprover = await call("canvas-person", {
    call: "drafts",
    path: "/api/draft/approve",
    body: { change_set_id: draftId },
  });
  assert.equal(notApprover.status, 403);
  // A read sent as a write, or a write as a read, is refused.
  assert.equal(
    (
      await call("canvas-boss", {
        call: "read",
        request: { read: "drafts", path: "/api/draft/approve", body: { change_set_id: draftId } },
      })
    ).result.ok,
    false,
  );
  await value("canvas-boss", {
    call: "drafts",
    path: "/api/draft/approve",
    body: { change_set_id: draftId },
  });

  // The stream accepts the bearer, and only the bearer.
  const eventsUrl = `https://zone.test/${app.app}/api/canvas/events?session_id=${sessionId}`;
  const refusedStream = await host.routes.canvasEvents(new Request(eventsUrl));
  assert.equal(refusedStream.status, 401);
  const abort = new AbortController();
  const stream = await host.routes.canvasEvents(
    new Request(eventsUrl, {
      headers: { authorization: "Bearer canvas-person" },
      signal: abort.signal,
    }),
  );
  assert.equal(stream.status, 200);
  const reader = stream.body!.getReader();
  const opening = new TextDecoder().decode((await reader.read()).value);
  assert.equal(opening, `event: revision\ndata: ${(await header()).revision}\n\n`);
  abort.abort();
  await reader.closed.catch(() => {});

  // A removed assignment stops the canvas on its next call.
  const held = assignments["tenant:person"];
  assignments["tenant:person"] = [];
  try {
    assert.equal((await call("canvas-person", { call: "viewer" })).status, 403);
  } finally {
    assignments["tenant:person"] = held!;
  }
}

const POLICY_CUE = ` authorization: {
  roles:[
   {id:"editor",label:"Editor"},
   {id:"approver",label:"Approver"},
   {id:"blind_writer",label:"Blind Writer"},
   {id:"limited_viewer",label:"Limited Viewer"},
  ]
  grants:[
   {role:"editor",model:"item",operations:["read","create","update","history"],read_fields:["$id","$version","owner","score","phase"],write_fields:["owner","score","phase"],record:{kind:"all"}},
   {role:"approver",model:"item",operations:["read","create","update","history"],read_fields:["$id","$version","$historyActorId","$historyNotes","owner","score","phase"],write_fields:["owner","score","phase"],record:{kind:"all"}},
   {role:"blind_writer",model:"item",operations:["read","update"],read_fields:["$id","$version","owner"],write_fields:["owner","score"],record:{kind:"all"}},
   {role:"limited_viewer",model:"item",operations:["read"],read_fields:["$id","$version","owner"],record:{kind:"all"}},
  ]
 }`;

/** Policy-enabled Canvas Save, thread scoping, write ⊆ read, agent draft -> human approve, and metadata redaction. */
async function policyCanvasRoundTrip(app: InstalledApp) {
  const people: Record<"editor" | "approver" | "blind" | "viewer", Who> = {
    editor: author,
    approver: boss,
    blind: {
      actorId: "blind",
      customerId: "tenant",
      grants: [{ role: "blind_writer", fenceGeneration: 1 }],
    },
    viewer: {
      actorId: "viewer",
      customerId: "tenant",
      grants: [{ role: "limited_viewer", fenceGeneration: 1 }],
    },
  };
  const personDataFor = (who: Who): CanvasPersonData => {
    const roles = who.grants.map((g) => g.role);
    const open = (readOnly: boolean, options: CanvasDataOptions): PostgresDataContext => {
      const grant =
        options.requiredRole === undefined
          ? who.grants[0]!
          : who.grants.find((g) => g.role === options.requiredRole);
      if (!grant) throw Object.assign(new Error("forbidden"), { status: 403 });
      return createPostgresDataContext({
        pool: app.runtime,
        appId: app.app,
        customerId: who.customerId,
        actorId: who.actorId,
        actorBinding: { role: grant.role, fenceGeneration: grant.fenceGeneration },
        readOnly,
        sourceKind: "human",
        authorize: async () => {},
        verifyRelease: () => {},
      });
    };
    return {
      session: async () => ({
        scope: { actorId: who.actorId, customerId: who.customerId },
        roles,
      }),
      read: async (options, run) => await run({ context: open(true, options) }),
      action: async (_payload, options, run) => {
        const context = open(false, options);
        return await context.requestTransaction(() => run({ context }));
      },
    };
  };
  const hostFor = (member: string) =>
    createCanvasHost({
      appId: app.app,
      definition: app.definition,
      roles: { member, approver: "approver" },
      data: {
        ...appData(app, { headers: new Headers(), who: null, ended: 0 }),
        person: async (request) => {
          const whoKey = request.headers.get("x-test-who") as keyof typeof people | null;
          if (!whoKey || !people[whoKey]) return new Response(null, { status: 401 });
          return personDataFor(people[whoKey]);
        },
      },
    });
  const hosts = {
    editor: hostFor("editor"),
    approver: hostFor("editor"),
    blind: hostFor("blind_writer"),
    viewer: hostFor("limited_viewer"),
  };
  const seed = createDataClient(app.definition, human(app)) as unknown as Record<
    string,
    { create(values: unknown, options: unknown): Promise<{ id: string }> }
  >;
  await seed.item!.create(
    { owner: "person", score: "10", phase: "draft" },
    { effectiveStart: "2026-01-01", idempotencyKey: "policy-canvas-seed" },
  );
  for (const membership of [
    { actor_id: "boss", role: "approver", actor_kind: "human" },
    { actor_id: "blind", role: "blind_writer", actor_kind: "human" },
    { actor_id: "viewer", role: "limited_viewer", actor_kind: "human" },
    { actor_id: "agent-bot", role: "editor", actor_kind: "agent" },
  ] as const) {
    await bind(
      app,
      { customer_id: "tenant", fence_generation: 1, ...membership },
      "kernel_bind_actor_membership",
    );
  }
  await bind(
    app,
    { capability: "runtime", customer_id: "tenant", actor_binding_required: true },
    "kernel_bind_principal_scope",
  );
  const canvasPath = `/${app.app}/api/canvas`;
  const call = async (whoKey: keyof typeof people, body: unknown) => {
    const bytes = JSON.stringify(body);
    const headers = new Headers({ "content-type": "application/json", "x-test-who": whoKey });
    const response = await hosts[whoKey].routes.canvas(
      new Request(`https://zone.test${canvasPath}`, { method: "POST", headers, body: bytes }),
    );
    return {
      status: response.status,
      result: (await response.json().catch(() => null)) as CanvasActionResult<unknown> | null,
    };
  };
  const value = async <T>(whoKey: keyof typeof people, body: unknown): Promise<T> => {
    const answer = await call(whoKey, body);
    assert.ok(answer.result?.ok, JSON.stringify(answer));
    return (answer.result as { value: T }).value;
  };

  // 1. Authorized human stages a change on Canvas, adds open threads, and clicks Save -> creates draft.
  const rows = await value<{ id: string; values: { score?: { value: string } } }[]>("editor", {
    call: "read",
    request: {
      read: "list",
      model: "item",
      query: { asOf: "2026-06-01", select: ["id", "score"] },
    },
  });
  assert.equal(rows.length, 1);
  const recordId = rows[0]!.id;
  const sessionId = randomUUID();
  await value("editor", {
    call: "create_session",
    input: {
      title: "Policy Save",
      models: ["item"],
      session_id: sessionId,
      request_id: randomUUID(),
      as_of: "2026-06-01",
    },
  });
  await value("editor", {
    call: "session",
    input: {
      operation: "stage",
      session_id: sessionId,
      changes: [
        {
          model_id: "item",
          record_id: recordId,
          field_id: "score",
          value: { type: "number", value: "42" },
        },
      ],
    },
  });
  const getSession = async (whoKey: keyof typeof people = "editor", sid = sessionId) =>
    await value<WorkSession>(whoKey, {
      call: "read",
      request: { read: "session", input: { operation: "get", session_id: sid, overlay: false } },
    });
  const guard = async (whoKey: keyof typeof people = "editor", sid = sessionId) => ({
    expected_revision: (await getSession(whoKey, sid)).revision,
    request_id: randomUUID(),
  });
  const openThreadId = randomUUID();
  const anchoredThreadId = randomUUID();
  const uneditedAnchorThreadId = randomUUID();
  await value("editor", {
    call: "session",
    input: {
      operation: "thread_open",
      session_id: sessionId,
      thread_id: openThreadId,
      ...(await guard()),
    },
  });
  await value("editor", {
    call: "session",
    input: {
      operation: "thread_reply",
      session_id: sessionId,
      thread_id: openThreadId,
      message: "Ready for review",
      ...(await guard()),
    },
  });
  await value("editor", {
    call: "session",
    input: {
      operation: "thread_open",
      session_id: sessionId,
      thread_id: anchoredThreadId,
      anchor: { model_id: "item", record_id: recordId, field_id: "score" },
      ...(await guard()),
    },
  });
  await value("editor", {
    call: "session",
    input: {
      operation: "thread_reply",
      session_id: sessionId,
      thread_id: anchoredThreadId,
      message: "Adjusted score",
      ...(await guard()),
    },
  });
  await value("editor", {
    call: "session",
    input: {
      operation: "thread_open",
      session_id: sessionId,
      thread_id: uneditedAnchorThreadId,
      anchor: { model_id: "item", record_id: recordId, field_id: "phase" },
      ...(await guard()),
    },
  });
  await value("editor", {
    call: "session",
    input: {
      operation: "thread_reply",
      session_id: sessionId,
      thread_id: uneditedAnchorThreadId,
      message: "Unstaged phase note",
      ...(await guard()),
    },
  });
  const saved = await value<{ change_set: { id: number } | null }>("editor", {
    call: "session",
    input: {
      operation: "save",
      session_id: sessionId,
      ...(await guard()),
    },
  });
  assert.ok(saved.change_set);
  const draftId = Number(saved.change_set!.id);

  await value("approver", {
    call: "drafts",
    path: "/api/draft/notes",
    body: { change_set_id: draftId, notes: "Policy Canvas Save" },
  });

  // 2. Metadata redaction: editor lacks $historyActorId/$historyNotes -> redacted; approver sees both.
  const editorDrafts = await value<{ id: number; actor_id: string | null; notes: string | null }[]>(
    "editor",
    { call: "read", request: { read: "drafts", path: "/api/drafts", body: null } },
  );
  assert.equal(editorDrafts.length, 1);
  assert.equal(Number(editorDrafts[0]!.id), draftId);
  assert.equal(editorDrafts[0]!.actor_id, null);
  assert.equal(editorDrafts[0]!.notes, null);

  const approverDrafts = await value<
    { id: number; actor_id: string | null; notes: string | null }[]
  >("approver", { call: "read", request: { read: "drafts", path: "/api/drafts", body: null } });
  assert.equal(approverDrafts.length, 1);
  assert.equal(approverDrafts[0]!.actor_id, "person");
  assert.equal(approverDrafts[0]!.notes, "Policy Canvas Save");

  const draftThreads = await value<{ threads: Record<string, unknown> }>("approver", {
    call: "read",
    request: { read: "threads", operation: "get", input: { change_set_id: draftId } },
  });
  assert.ok(openThreadId in draftThreads.threads);
  assert.ok(anchoredThreadId in draftThreads.threads);
  assert.equal(uneditedAnchorThreadId in draftThreads.threads, false);

  // 3. Unauthorized viewer (cannot read score) sees no draft in list and is denied diff.
  const viewerDrafts = await value<unknown[]>("viewer", {
    call: "read",
    request: { read: "drafts", path: "/api/drafts", body: null },
  });
  assert.deepEqual(viewerDrafts, []);
  const viewerDiff = await call("viewer", {
    call: "read",
    request: { read: "drafts", path: "/api/diff", body: { change_set_id: draftId } },
  });
  assert.equal(viewerDiff.result?.ok, false);
  assert.equal(
    (viewerDiff.result as { error: { code: string } }).error.code,
    "authorization_denied",
  );

  // 4. Approver approves the draft -> score lands on mainline.
  await value("approver", {
    call: "drafts",
    path: "/api/draft/approve",
    body: { change_set_id: draftId },
  });
  const canvasDiff = (
    who: "editor" | "approver",
    options: { include_decision?: boolean; project?: string[] } = {},
  ) =>
    value<DraftChangeSetDiff>(who, {
      call: "read",
      request: { read: "drafts", path: "/api/diff", body: { change_set_id: draftId, ...options } },
    });
  const unrequestedDiff = await canvasDiff("approver");
  assert.equal(Object.hasOwn(unrequestedDiff, "decision"), false);
  assert.deepEqual(
    unrequestedDiff.records[0]?.fields.map((field) => field.field_id),
    ["score"],
  );
  const { decision, ...approvedDiff } = await canvasDiff("approver", { include_decision: true });
  assert.deepEqual(approvedDiff, unrequestedDiff);
  assert.equal(decision?.outcome, "approved");
  assert.equal(decision?.actor_id, "boss");
  assert.ok(decision?.decided_at && Number.isFinite(Date.parse(decision.decided_at)));
  const projected = await canvasDiff("approver", { include_decision: true, project: ["phase"] });
  assert.deepEqual(projected.decision, decision);
  assert.deepEqual(projected.records[0]?.fields, []);
  const redacted = { ...decision, actor_id: null };
  assert.deepEqual((await canvasDiff("editor", { include_decision: true })).decision, redacted);

  for (const [who, expected] of [
    ["approver", decision],
    ["editor", redacted],
  ] as const) {
    await personDataFor(people[who]).read({}, async ({ context }) => {
      const { drafts } = createDataClient(app.definition, context);
      assert.equal(Object.hasOwn(await drafts.diff(draftId), "decision"), false);
      assert.deepEqual((await drafts.diff(draftId, { includeDecision: true })).decision, expected);
    });
  }

  const afterApprove = await value<{ id: string; score: string | number }[]>("editor", {
    call: "read",
    request: {
      read: "list",
      model: "item",
      query: { asOf: "2026-06-01", select: ["id", "score"] },
    },
  });
  assert.equal(String(afterApprove[0]!.score), "42");

  // 5. write ⊆ read: blind_writer has write on score without read on score -> both Canvas stage and draft apply are refused.
  const blindSessionId = randomUUID();
  await value("blind", {
    call: "create_session",
    input: {
      title: "Blind write",
      models: ["item"],
      session_id: blindSessionId,
      request_id: randomUUID(),
      as_of: "2026-06-01",
    },
  });
  const blindStage = await call("blind", {
    call: "session",
    input: {
      operation: "stage",
      session_id: blindSessionId,
      changes: [
        {
          model_id: "item",
          record_id: recordId,
          field_id: "score",
          value: { type: "number", value: "99" },
        },
      ],
    },
  });
  assert.equal(blindStage.result?.ok, false);
  assert.equal(
    (blindStage.result as { error: { code: string } }).error.code,
    "authorization_denied",
  );
  const withVerifiedClient = async <T>(
    who: Who,
    role: string,
    sourceKind: "human" | "agent",
    run: (client: {
      item: { writes: { update(id: string, values: Record<string, unknown>): unknown } };
      apply(input: unknown): Promise<{ id: number }>;
      drafts: { approve(id: number): Promise<unknown> };
      agentRuns: {
        record(input: unknown): Promise<{ run_id: string }>;
      };
    }) => Promise<T>,
  ): Promise<T> => {
    const context = createPostgresDataContext({
      pool: app.runtime,
      appId: app.app,
      customerId: who.customerId,
      actorId: who.actorId,
      actorBinding: { role, fenceGeneration: 1 },
      sourceKind,
      authorize: async () => {},
      verifyRelease: () => {},
    });
    const client = createDataClient(app.definition, context) as unknown as Parameters<
      typeof run
    >[0];
    return await context.requestTransaction(() => run(client));
  };
  await assert.rejects(
    () =>
      withVerifiedClient(
        {
          actorId: "blind",
          customerId: "tenant",
          grants: [{ role: "blind_writer", fenceGeneration: 1 }],
        },
        "blind_writer",
        "human",
        (blindClient) =>
          blindClient.apply({
            mode: "draft",
            effectiveStart: "2026-06-01",
            idempotencyKey: "policy-blind-draft",
            writes: [blindClient.item.writes.update(recordId, { score: "99" })],
          }),
      ),
    (error: { envelope?: { code?: string; details?: { code?: string }[] } }) =>
      error.envelope?.code === "authorization_denied" &&
      error.envelope?.details?.[0]?.code !== "http_request_required",
  );

  // 6. Agent actor records an agent_run, creates a draft (write + read), agent approve is refused, human approver approves it.
  const agentWho: Who = {
    actorId: "agent-bot",
    customerId: "tenant",
    grants: [{ role: "editor", fenceGeneration: 1 }],
  };
  const agentRun = await withVerifiedClient(agentWho, "editor", "human", (agentClient) =>
    agentClient.agentRuns.record({
      agentIdentityId: "agent-bot",
      status: "completed",
      sourceArtifacts: [{ sourceId: "policy-e2e" }],
      finalOutputs: { proposed: 1 },
    }),
  );
  const agentContext = (_target: string, sourceRef?: string) =>
    createPostgresDataContext({
      pool: app.runtime,
      appId: app.app,
      customerId: "tenant",
      actorId: "agent-bot",
      actorBinding: { role: "editor", fenceGeneration: 1 },
      sourceKind: "agent",
      ...(sourceRef === undefined ? {} : { sourceRef }),
      authorize: async () => {},
      verifyRelease: () => {},
    });
  const agentDraftContext = agentContext(`/${app.app}/api/apply`, agentRun.run_id);
  const agentDraftClient = createDataClient(app.definition, agentDraftContext) as unknown as {
    item: { writes: { update(id: string, values: Record<string, unknown>): unknown } };
    apply(input: unknown): Promise<{ id: number }>;
  };
  const agentDraft = await agentDraftContext.requestTransaction(() =>
    agentDraftClient.apply({
      mode: "draft",
      effectiveStart: "2026-06-01",
      idempotencyKey: "policy-agent-draft",
      notes: "Agent proposal",
      writes: [agentDraftClient.item.writes.update(recordId, { score: "77" })],
    }),
  );
  const agentDraftId = Number(agentDraft.id);
  const agentApproveContext = createPostgresDataContext({
    pool: app.runtime,
    appId: app.app,
    customerId: "tenant",
    actorId: people.approver.actorId,
    actorBinding: { role: "approver", fenceGeneration: 1 },
    agent: { turnId: "00000000-0000-0000-0000-000000000001" },
    sourceKind: "agent",
    sourceRef: agentRun.run_id,
    authorize: async () => {},
    verifyRelease: () => {},
  });
  const agentApproveClient = createDataClient(app.definition, agentApproveContext) as unknown as {
    drafts: { approve(id: number): Promise<unknown> };
  };
  await assert.rejects(
    () =>
      agentApproveContext.requestTransaction(() => agentApproveClient.drafts.approve(agentDraftId)),
    (error: { envelope?: { code?: string; details?: { code?: string }[] } }) =>
      error.envelope?.code === "authorization_denied" &&
      error.envelope?.details?.[0]?.code === "agent_canonical_write_forbidden",
  );
  await value("approver", {
    call: "drafts",
    path: "/api/draft/approve",
    body: { change_set_id: agentDraftId },
  });
  const afterAgentApprove = await value<{ id: string; score: string | number }[]>("editor", {
    call: "read",
    request: {
      read: "list",
      model: "item",
      query: { asOf: "2026-06-01", select: ["id", "score"] },
    },
  });
  assert.equal(String(afterAgentApprove[0]!.score), "77");
}

async function retrySessionCreation(app: InstalledApp) {
  const sessionOwner = { actorId: "person", customerId: "tenant" };
  const tokens: typeof agentTokens = {
    first: { ...sessionOwner, grantId: "first-consent" },
    second: { ...sessionOwner, grantId: "second-consent" },
  };
  const host = createCanvasHost({
    appId: app.app,
    definition: app.definition,
    roles: { member: "editor", approver: "approver" },
    data: appData(app, { headers: new Headers(), who: null, ended: 0 }, tokens),
  });
  const sessions = createDataClient(app.definition, human(app)).workSessions;
  const currentSessions = () => sessions.request({ operation: "list" });
  let rpcId = 0;
  const send = (method: string, params: unknown, token = "first") =>
    host.routes.mcp(
      new Request(`https://zone.test/${app.app}/api/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
      }),
    );
  const sendCreate = (args: Record<string, unknown>, token?: string) =>
    send("tools/call", { name: "create_session", arguments: args }, token);
  const read = async (response: Response) => {
    const body = (await response.text()).trim();
    assert.equal(response.status, 200, body);
    const json = body.startsWith("{")
      ? body
      : body
          .split("\n")
          .find((line) => line.startsWith("data:"))
          ?.slice(5);
    assert.ok(json, body);
    return JSON.parse(json) as {
      result?: {
        content: { text: string }[];
        isError?: boolean;
        structuredContent?: { session_id: string };
        tools?: { name: string; inputSchema: { properties: Record<string, unknown> } }[];
      };
      error?: unknown;
    };
  };
  const created = async (response: Promise<Response>) => {
    const reply = await read(await response);
    assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
    assert.ok(reply.result.structuredContent?.session_id, JSON.stringify(reply));
    return { id: reply.result.structuredContent.session_id, text: reply.result.content[0]!.text };
  };
  const rejectChange = async (args: Record<string, unknown>) => {
    const reply = await read(await sendCreate(args));
    assert.ok(reply.result?.isError, JSON.stringify(reply));
    assert.equal(JSON.parse(reply.result.content[0]!.text).code, "idempotency_conflict");
    assert.equal(reply.result.structuredContent, undefined);
  };

  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-12-20T23:59:00Z"));
    const tools = (await read(await send("tools/list", {}))).result?.tools;
    const create = tools?.find((tool) => tool.name === "create_session");
    assert.ok(create?.inputSchema.properties.request_key);

    const intent = { title: "Retry after a lost reply", request_key: randomUUID() };
    // Let the first HTTP request finish, then discard the response without
    // reading its session ID. Every call uses a new RPC ID and no MCP session.
    const lost = await sendCreate(intent);
    assert.equal(lost.status, 200);
    await lost.arrayBuffer();
    const [existing] = await currentSessions();
    assert.ok(existing);
    assert.equal(existing.as_of, "2026-12-20");
    const retry = await created(sendCreate(intent));
    assert.equal(retry.id, existing.id);
    assert.equal((await currentSessions()).length, 1);
    await rejectChange({ ...intent, title: "Different title" });
    await rejectChange({ ...intent, as_of: "2026-12-20" });

    const edit = await sessions.request({
      operation: "update",
      session_id: retry.id,
      patch: { title: "Edited after creation", as_of: "2026-12-12" },
    });
    assert.ok(edit.revision > existing.revision);
    const sameDay = await created(sendCreate(intent));
    assert.equal(sameDay.id, retry.id);
    assert.match(sameDay.text, /"Edited after creation".*as of 2026-12-12/);

    vi.setSystemTime(new Date("2026-12-21T00:01:00Z"));
    assert.deepEqual(await created(sendCreate(intent)), sameDay);
    assert.equal((await currentSessions()).length, 1);

    const next = { ...intent, request_key: randomUUID() };
    const concurrent = await Promise.all([created(sendCreate(next)), created(sendCreate(next))]);
    assert.deepEqual(concurrent[0], concurrent[1]);
    assert.notEqual(concurrent[0].id, retry.id);
    assert.equal((await currentSessions()).length, 2);

    const dated = { title: intent.title, request_key: randomUUID(), as_of: "2026-12-20" };
    await created(sendCreate(dated));
    await rejectChange({ ...dated, as_of: "2026-12-21" });
    assert.equal((await currentSessions()).length, 3);

    const freshGrant = await created(sendCreate(intent, "second"));
    assert.notEqual(freshGrant.id, retry.id);
    assert.match(freshGrant.text, /"Retry after a lost reply".*as of 2026-12-21/);
    assert.equal((await currentSessions()).length, 4);

    const forged = await read(
      await sendCreate({ ...intent, request_key: randomUUID(), grantId: tokens.first!.grantId }),
    );
    assert.ok(forged.error || forged.result?.isError, JSON.stringify(forged));
    assert.equal((await currentSessions()).length, 4);

    const keyless = await created(sendCreate({ title: "Keyless" }));
    assert.match(keyless.text, /^Started "Keyless"/);
    assert.notEqual((await created(sendCreate({ title: "Keyless" }))).id, keyless.id);
    assert.equal((await currentSessions()).length, 6);

    delete tokens.first;
    const expired = await sendCreate(intent);
    assert.equal(expired.status, 401);
    assert.equal((await currentSessions()).length, 6);
  } finally {
    vi.useRealTimers();
  }
}

// Needs PostgreSQL binaries and the schema compiler; the package test script sets the flag.
describe.skipIf(process.env.CANVAS_HOST_POSTGRES !== "1")("canvas host over PostgreSQL", () => {
  beforeAll(startPostgres, 120_000);
  afterAll(async () => {
    await stopPostgres();
  }, 120_000);
  test("app-managed authentication: session, draft Save, threads, review, approve, reject, replay, revoke, events; MCP", async () => {
    await roundTrip(await install("canvas-host-legacy", false));
  }, 600_000);
  test.each([
    ["open", false],
    ["policy", true],
  ] as const)(
    "MCP session creation retries after a lost reply with %s authorization",
    async (mode, policy) => {
      await retrySessionCreation(await install(`canvas-host-create-retry-${mode}`, policy));
    },
    600_000,
  );
  test("canvas API: the bearer's person, the web canvas's checks, Save names its mode, the stream", async () => {
    await canvasApi(await install("canvas-host-chat", false));
  }, 600_000);
  test("policy-enabled schema: Canvas Save, policy threads, write subset read, agent draft to human approve, and metadata redaction", async () => {
    await policyCanvasRoundTrip(await install("canvas-host-policy", POLICY_CUE));
  }, 600_000);
});
