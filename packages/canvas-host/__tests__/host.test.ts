// The canvas host over fake data adapters: refusals before any data call
// (no session, no app role, a member's draft actions, browser-supplied scope),
// re-authorization before each transaction, the draft
// review access matrix (every member reads and replies; the author or an
// approver resolves; an approver acts), request ids passed through in the
// action payload, and the events and MCP routes in each mode.
import { describe, expect, test, vi } from "vitest";
import type { DataDefinition } from "@autograph/generated-app-runtime/data";
import { KernelFailure, type PostgresDataContext } from "@autograph/generated-app-runtime/postgres";
import type { WorkSessionListener } from "../work-session-events";
import {
  createCanvasAgentSession,
  createCanvasHost,
  runtimeFromDatabaseUrl,
  type CanvasAgentBinding,
  type CanvasDataOptions,
  type CanvasViewer,
} from "../server";
import type { CanvasChat } from "../mcp-app/resource";

const definition = {
  formatVersion: 1,
  schemaVersion: "canvas-host-v1",
  models: [
    {
      id: "item",
      name: "item",
      fields: [
        {
          id: "owner",
          name: "owner",
          label: "Owner",
          type: "text",
          required: false,
          readOnly: false,
        },
      ],
      relations: [],
    },
  ],
} as unknown as DataDefinition;

const sessionId = "11111111-1111-4111-8111-111111111111";
const requestId = "22222222-2222-4222-8222-222222222222";
const deletionTarget = { model_id: "item", record_id: "33333333-3333-4333-8333-333333333333" };
const runtime = runtimeFromDatabaseUrl(
  "postgresql://runtime:secret@127.0.0.1:1/canvas_host?sslmode=disable",
);

/** An Auth boundary refusal, as the app's session throws it. */
const boundary = (code: string, status: number) => Object.assign(new Error(code), { code, status });

/** A work session header as the kernel answers `get` without the overlay. */
const header = (owner: string) => ({
  id: sessionId,
  owner_id: owner,
  title: "Plan",
  as_of: "2026-10-01",
  scope: { models: ["item"] },
  layout: { units: [] },
  pinned: false,
  status: "active",
  revision: 3,
  rules: {},
  threads: {},
});

type Call = { kind: "read" | "action"; options: CanvasDataOptions; payload?: unknown };

/** A host over fake adapters whose viewer, roles and kernel answers the test sets. */
function harness(options: { agent?: CanvasAgentBinding; chat?: CanvasChat; viewer?: string } = {}) {
  const state = {
    actorId: "person" as string | null,
    roles: new Map<string, string[]>([
      ["person", ["member"]],
      ["colleague", ["member"]],
      ["boss", ["approver"]],
    ]),
    /** Session reads that answer before the approver role is revoked. */
    revokeApproverAfter: Number.POSITIVE_INFINITY,
    rolesAfterFirstRead: undefined as string[] | undefined,
    sessionReads: 0,
    calls: [] as Call[],
    kernel: [] as { operation: string; input: Record<string, unknown> }[],
    /** The draft the kernel returns for `kernel_draft_threads get`; null when there is none. */
    draft: { source_kind: "work_session", source_ref: sessionId, threads: {} } as Record<
      string,
      unknown
    > | null,
    sessionOwner: "person",
    sessionMutationRevision: undefined as number | undefined,
    replacementFailure: undefined as (Error & Pick<KernelFailure, "envelope">) | undefined,
    listenersEnded: 0,
  };
  const session = async (options: CanvasDataOptions = {}): Promise<CanvasViewer> => {
    state.sessionReads += 1;
    if (state.actorId === null) throw boundary("auth_required", 401);
    let roles = state.roles.get(state.actorId) ?? [];
    if (state.sessionReads === 1 && state.rolesAfterFirstRead !== undefined)
      state.roles.set(state.actorId, state.rolesAfterFirstRead);
    if (state.sessionReads > state.revokeApproverAfter)
      roles = roles.filter((role) => role !== "approver");
    if (roles.length === 0) throw boundary("app_access_required", 403);
    if (options.requiredRole !== undefined && !roles.includes(options.requiredRole))
      throw boundary("app_access_required", 403);
    return { scope: { actorId: state.actorId, customerId: "tenant" }, roles };
  };
  const context = (options: CanvasDataOptions): PostgresDataContext => {
    const actorId = state.actorId ?? "nobody";
    return {
      scope: { appId: "canvas-host", customerId: "tenant" },
      // As the foundation does: the bound role is re-checked before each data call.
      authorize: async () => {
        await session(options);
      },
      transaction: async (run) =>
        await run({
          actorId,
          sourceKind: "human",
          call: async (operation, input) => {
            state.kernel.push({ operation, input });
            if (operation === "kernel_draft_threads" && input.operation !== "by_session") {
              if (state.draft === null)
                throw Object.assign(new Error("change_set `5` did not resolve"), {
                  envelope: { code: "record_target_missing", message: "did not resolve" },
                });
              if (input.operation === "get") return state.draft;
            }
            // As the kernel: a session's drafts list for its owner only.
            if (operation === "kernel_draft_threads" && input.operation === "by_session") {
              if (actorId !== state.sessionOwner)
                throw new Error("authorization_denied: session is unavailable");
              return [];
            }
            if (operation === "kernel_work_session" && input.operation === "get") {
              if (actorId !== state.sessionOwner)
                throw new Error("authorization_denied: the session is its owner's");
              return input.overlay === false
                ? header(actorId)
                : { ...header(actorId), overlay: [] };
            }
            if (operation === "kernel_data_query") return [];
            if (operation === "kernel_read_active_schema_revision") {
              return { schema_revision_id: "5" };
            }
            if (operation === "kernel_replace_draft_change_set") {
              if (state.replacementFailure) throw state.replacementFailure;
              return {
                id: 77,
                schema_revision_id: "5",
                discarded_change_set_id: input.change_set_id,
              };
            }
            if (
              operation === "kernel_validate_change_set_dry_run" ||
              operation === "kernel_apply_writes" ||
              operation === "kernel_apply_change_set"
            ) {
              return { id: 77, change_set_id: 77 };
            }
            if (operation === "kernel_work_session" && input.operation === "list") return [];
            if (operation === "kernel_work_session" && input.operation === "create")
              return { revision: 1, session_id: input.session_id };
            if (
              operation === "kernel_work_session" &&
              (input.operation === "save" ||
                input.operation === "unstage_delete" ||
                input.operation === "unstage_create" ||
                input.operation === "discard_deletions")
            ) {
              if (
                state.sessionMutationRevision !== undefined &&
                input.expected_revision !== state.sessionMutationRevision
              )
                throw new Error("revision_conflict: session changed");
              const revision = (state.sessionMutationRevision ?? 1) + 1;
              if (input.operation === "discard_deletions" || input.operation === "unstage_create")
                return { revision };
              return input.operation === "save"
                ? { revision, change_set: null, cleared: true }
                : { revision, removed: [{ model_id: input.model_id, record_id: input.record_id }] };
            }
            if (operation === "kernel_work_session" && input.operation === "update")
              return { revision: 3 };
            if (operation === "kernel_work_session" && input.operation === "stage")
              return { revision: 4, entries: [], removed: [] };
            if (operation === "kernel_work_session" && input.operation === "presence")
              return { targets: 0 };
            return { ok: true };
          },
        }),
      requestTransaction: async (run) => await run(),
    };
  };
  const host = createCanvasHost({
    appId: "canvas-host",
    definition,
    roles: { member: "member", approver: "approver", viewer: options.viewer },
    data: {
      session,
      read: async (options, run) => {
        state.calls.push({ kind: "read", options });
        return await run({ context: context(options) });
      },
      action: async (payload, options, run) => {
        state.calls.push({ kind: "action", options, payload });
        return await run({ context: context(options) });
      },
      person: async () => ({
        session,
        read: async (options, run) => {
          state.calls.push({ kind: "read", options });
          return await run({ context: context(options) });
        },
        action: async (payload, options, run) => {
          state.calls.push({ kind: "action", options, payload });
          return await run({ context: context(options) });
        },
      }),
      events: () => ({
        runtime,
        connect: async () =>
          ({
            query: async () => undefined,
            on: () => undefined,
            end: async () => {
              state.listenersEnded += 1;
            },
          }) as WorkSessionListener,
      }),
      agent: () => options.agent,
      ...(options.chat === undefined ? {} : { chat: async () => options.chat }),
      actorNames:
        () =>
        async ({ actorIds }) =>
          Object.fromEntries(actorIds.filter((id) => id === "person").map((id) => [id, "Pat"])),
    },
  });
  return { host, state };
}

const refusal = (code: string) => ({ ok: false, error: expect.objectContaining({ code }) });

type Host = ReturnType<typeof harness>["host"];
/** One read through the read route, as the browser client sends it. */
const readRoute = async (host: Host, body: unknown): Promise<Response> =>
  await host.routes.read(
    new Request("https://zone.test/canvas-host/api/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
/** The read route's answer, as the client reads it. */
const readOf = async (host: Host, body: unknown): Promise<unknown> =>
  await (await readRoute(host, body)).json();
/** The canvas's reads, each through the read route. */
const reads = (host: Host) => ({
  session: (input: unknown) => readOf(host, { read: "session", input }),
  list: (model: unknown, query: unknown) => readOf(host, { read: "list", model, query }),
  drafts: (path: string, body: unknown = null) => readOf(host, { read: "drafts", path, body }),
  threads: (operation: string, input: unknown) =>
    readOf(host, { read: "threads", operation, input }),
  authors: (actorIds: unknown) => readOf(host, { read: "authors", actor_ids: actorIds }),
});
/** A thread operation on its surface: `get` reads, `reply` and `resolve` are actions. */
const threadCall = (host: Host, operation: string, input: unknown) =>
  operation === "get" || operation === "by_session"
    ? reads(host).threads(operation, input)
    : host.mutations.threads(operation, input);
/** A New session submit: the browser names the session and the gesture. */
const newSession = () => ({
  title: "Plan",
  models: ["item"],
  session_id: sessionId,
  request_id: requestId,
  as_of: "2026-10-30",
});

describe("refusals", () => {
  test("refuse a request without a session, before any data call", async () => {
    const { host, state } = harness();
    state.actorId = null;
    await expect(reads(host).session({ operation: "list" })).resolves.toEqual(
      refusal("auth_required"),
    );
    await expect(host.viewer()).rejects.toMatchObject({ code: "auth_required" });
    expect(state.calls).toEqual([]);
  });

  test("coded session failures: 401 needs sign-in, 403 is access, 503 is unavailable; uncoded stays thrown", async () => {
    const failing = (failure: unknown) =>
      createCanvasHost({
        appId: "canvas-host",
        definition,
        roles: { member: "member", approver: "approver" },
        data: {
          session: async () => {
            throw failure;
          },
          read: async () => {
            throw new Error("unreachable");
          },
          action: async () => {
            throw new Error("unreachable");
          },
          events: () => ({ runtime }),
          agent: () => undefined,
        },
      });
    const cases: [failure: unknown, code: string, status: number][] = [
      // No verified request or principal.
      [boundary("auth_required", 401), "auth_required", 401],
      // Signed in, but without the member or approver grant.
      [boundary("app_access_required", 403), "app_access_required", 403],
      // The verifier, its JWKS or its configuration failed.
      [boundary("auth_unavailable", 503), "unavailable", 503],
      [boundary("auth_not_configured", 500), "unavailable", 503],
    ];
    for (const [failure, code, status] of cases) {
      const host = failing(failure);
      await expect(reads(host).session({ operation: "list" })).resolves.toEqual(refusal(code));
      const response = await host.routes.events(
        new Request(`https://zone.test/canvas-host/api/events/${sessionId}`),
        sessionId,
      );
      expect(response.status, code).toBe(status);
      expect(await response.json()).toMatchObject({ error: { code } });
    }
    // An uncoded failure is unexpected: never a sign-in prompt. An action
    // throws it (its outcome is unknown); the read route answers 500.
    const uncoded = failing(new Error("Protected app session is unavailable"));
    await expect(
      uncoded.mutations.session({ operation: "archive", session_id: sessionId }),
    ).rejects.toThrow("Protected app session is unavailable");
    const response = await readRoute(uncoded, { read: "session", input: { operation: "list" } });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(refusal("unavailable"));
  });

  test("refuse a user with neither the member nor the approver role", async () => {
    const { host, state } = harness();
    state.roles.set("viewer", ["viewer"]);
    state.actorId = "viewer";
    for (const result of [
      reads(host).session({ operation: "list" }),
      reads(host).list("item", { asOf: "2026-01-01" }),
      host.mutations.createSession(newSession()),
      reads(host).threads("get", { change_set_id: 1 }),
    ])
      await expect(result).resolves.toEqual(refusal("app_access_required"));
    // An organization without the app at all.
    state.actorId = "stranger";
    await expect(reads(host).session({ operation: "list" })).resolves.toEqual(
      refusal("app_access_required"),
    );
    expect(state.calls).toEqual([]);
  });

  test("a configured viewer reads and arranges an owned session without changing its working data", async () => {
    const { host, state } = harness({ viewer: "viewer" });
    state.roles.set("person", ["viewer"]);
    await expect(host.viewer()).resolves.toMatchObject({ canApprove: false, canDraft: false });
    await expect(host.sessions.get(sessionId)).resolves.toMatchObject({ id: sessionId });
    await expect(reads(host).list("item", { asOf: "2026-01-01" })).resolves.toMatchObject({
      ok: true,
    });
    await expect(reads(host).threads("get", { change_set_id: 1 })).resolves.toMatchObject({
      ok: true,
      value: { can_resolve: false },
    });
    await expect(host.mutations.createSession(newSession())).resolves.toMatchObject({ ok: true });
    for (const input of [
      { operation: "update", patch: { layout: { units: [] } } },
      { operation: "presence", selection: [] },
    ])
      await expect(
        host.mutations.session({ ...input, session_id: sessionId }),
      ).resolves.toMatchObject({
        ok: true,
      });
    expect(state.calls.every((call) => call.options.requiredRole === "viewer")).toBe(true);

    state.calls = [];
    state.kernel = [];
    for (const input of [
      { operation: "stage", changes: [] },
      {
        operation: "unstage_delete",
        ...deletionTarget,
        expected_revision: 3,
        request_id: requestId,
      },
      {
        operation: "unstage_create",
        ...deletionTarget,
        expected_revision: 3,
        request_id: requestId,
      },
      { operation: "save", expected_revision: 3, request_id: requestId },
      { operation: "thread_reply", thread_id: "t", message: "Hi" },
      { operation: "update", patch: { layout: { units: [] }, as_of: "2026-01-01" } },
    ])
      await expect(host.mutations.session({ ...input, session_id: sessionId })).resolves.toEqual(
        refusal("authorization_denied"),
      );
    const thread = { change_set_id: 1, thread_id: "t", request_id: requestId };
    await expect(host.mutations.threads("reply", { ...thread, message: "Hi" })).resolves.toEqual(
      refusal("authorization_denied"),
    );
    await expect(host.mutations.threads("resolve", thread)).resolves.toEqual(
      refusal("authorization_denied"),
    );
    await expect(
      host.mutations.drafts("/api/draft/approve", { change_set_id: 1 }),
    ).resolves.toEqual(refusal("authorization_denied"));
    expect(state.calls).toEqual([]);
    expect(state.kernel).toEqual([]);
  });

  test("a member downgraded after initial authorization cannot finish the write or retry it as viewer", async () => {
    const { host, state } = harness({ viewer: "viewer" });
    state.rolesAfterFirstRead = ["viewer"];
    const stage = { operation: "stage", session_id: sessionId, changes: [] };
    await expect(host.mutations.session(stage)).resolves.toEqual(refusal("app_access_required"));
    await expect(host.mutations.session(stage)).resolves.toEqual(refusal("authorization_denied"));
    expect(state.kernel).toEqual([]);
    await expect(host.sessions.get(sessionId)).resolves.toMatchObject({ id: sessionId });

    state.roles.set("person", ["viewer", "member"]);
    await expect(host.mutations.session(stage)).resolves.toMatchObject({ ok: true });
    expect(state.calls.at(-1)?.options.requiredRole).toBe("member");
  });

  test("a member reads every draft, diff, activity and author, but may not act on drafts", async () => {
    const { host, state } = harness();
    for (const path of ["/api/drafts", "/api/drafts/rejected"])
      await expect(reads(host).drafts(path), path).resolves.toMatchObject({ ok: true });
    for (const [path, body] of [
      ["/api/diff", { change_set_id: 1 }],
      ["/api/activity", {}],
    ] as const)
      await expect(reads(host).drafts(path, body), path).resolves.toMatchObject({ ok: true });
    await expect(reads(host).authors(["person", "colleague"])).resolves.toEqual({
      ok: true,
      value: { person: "Pat" },
    });
    // Each read binds the member role; none opens an action.
    expect(state.calls.every((call) => call.kind === "read")).toBe(true);
    expect(new Set(state.calls.map((call) => call.options.requiredRole))).toEqual(
      new Set(["member"]),
    );
    await expect(host.viewer()).resolves.toEqual({
      canApprove: false,
      canDraft: true,
      authors: true,
    });
    state.calls = [];
    for (const [path, body] of [
      ["/api/draft/approve", { change_set_id: 1 }],
      ["/api/draft/discard", { change_set_id: 1 }],
      ["/api/draft/notes", { change_set_id: 1, notes: "no" }],
      ["/api/revert", { change_set_id: 1 }],
    ] as const)
      await expect(host.mutations.drafts(path, body), path).resolves.toEqual(
        refusal("authorization_denied"),
      );
    expect(state.calls).toEqual([]);
  });

  test("browser input never carries scope; a Save's own mode is ignored", async () => {
    const { host, state } = harness();
    for (const input of [
      { operation: "list", app_id: "other" },
      { operation: "list", customer_id: "other" },
      { operation: "list", actor_id: "someone" },
      { operation: "list", schema_version: "other" },
      { operation: "get", session_id: "s", owner_id: "someone" },
      { operation: "create", session_id: "s", expected_revision: 0, request_id: "r" },
      {
        operation: "update",
        session_id: "s",
        patch: { scope: {} },
      },
      {
        operation: "update",
        session_id: "s",
        patch: { as_of: "2026-02-30" },
      },
      "list",
    ]) {
      await expect(reads(host).session(input)).resolves.toEqual(
        refusal("contract_validation_failed"),
      );
      await expect(host.mutations.session(input)).resolves.toEqual(
        refusal("contract_validation_failed"),
      );
    }
    await expect(reads(host).list("other_model", { asOf: "2026-01-01" })).resolves.toEqual(
      refusal("contract_validation_failed"),
    );
    await expect(
      host.mutations.createSession({ ...newSession(), owner_id: "someone" }),
    ).resolves.toEqual(refusal("contract_validation_failed"));
    await expect(
      reads(host).threads("get", { change_set_id: 1, customer_id: "other" }),
    ).resolves.toEqual(refusal("contract_validation_failed"));
    expect(state.calls).toEqual([]);
  });
});

describe("reads and mutations keep to their own surfaces", () => {
  const stage = {
    operation: "stage",
    session_id: sessionId,
    changes: [],
  };

  test("the read route refuses every mutation before any data call", async () => {
    const { host, state } = harness();
    state.actorId = "boss";
    for (const body of [
      { read: "session", input: stage },
      { read: "session", input: { operation: "unstage_delete", session_id: sessionId } },
      { read: "session", input: { operation: "save", session_id: sessionId } },
      { read: "drafts", path: "/api/draft/approve", body: { change_set_id: 1 } },
      { read: "drafts", path: "/api/draft/discard", body: { change_set_id: 1 } },
      { read: "drafts", path: "/api/draft/notes", body: { change_set_id: 1, notes: null } },
      { read: "drafts", path: "/api/revert", body: { change_set_id: 1 } },
      {
        read: "threads",
        operation: "reply",
        input: { change_set_id: 1, thread_id: "t", message: "Hi", request_id: requestId },
      },
      {
        read: "threads",
        operation: "resolve",
        input: { change_set_id: 1, thread_id: "t", request_id: requestId },
      },
      { read: "createSession", input: newSession() },
      { read: "list", model: "item", query: {}, app_id: "other" },
      "list",
    ]) {
      const response = await readRoute(host, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json()).toEqual(refusal("contract_validation_failed"));
    }
    expect(state.calls).toEqual([]);
    expect(state.kernel).toEqual([]);
  });

  test("the read route takes JSON by POST and answers uncached", async () => {
    const { host, state } = harness();
    const get = await host.routes.read(new Request("https://zone.test/canvas-host/api/read"));
    expect(get.status).toBe(400);
    const form = await host.routes.read(
      new Request("https://zone.test/canvas-host/api/read", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "read=session",
      }),
    );
    expect(form.status).toBe(400);
    const broken = await host.routes.read(
      new Request("https://zone.test/canvas-host/api/read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
    );
    expect(broken.status).toBe(400);
    expect(state.calls).toEqual([]);
    const answered = await readRoute(host, { read: "session", input: { operation: "list" } });
    expect(answered.status).toBe(200);
    expect(answered.headers.get("cache-control")).toBe("no-store");
    expect(await answered.json()).toEqual({ ok: true, value: [] });
    // Refusals carry their status: sign-in, access, a kernel code.
    state.actorId = null;
    expect((await readRoute(host, { read: "session", input: { operation: "list" } })).status).toBe(
      401,
    );
    state.actorId = "boss";
    state.draft = null;
    const missing = await readRoute(host, {
      read: "threads",
      operation: "get",
      input: { change_set_id: 5 },
    });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toEqual(refusal("record_target_missing"));
  });

  test("every read the route serves opens the read context, never an action", async () => {
    const { host, state } = harness();
    state.actorId = "boss";
    state.sessionOwner = "boss";
    for (const body of [
      { read: "session", input: { operation: "list" } },
      { read: "session", input: { operation: "get", session_id: sessionId, overlay: false } },
      { read: "list", model: "item", query: { asOf: "2026-01-01" } },
      { read: "aggregate", model: "item", query: { asOf: "2026-01-01" } },
      { read: "drafts", path: "/api/drafts", body: null },
      { read: "drafts", path: "/api/drafts/rejected", body: null },
      { read: "drafts", path: "/api/diff", body: { change_set_id: 1 } },
      { read: "drafts", path: "/api/activity", body: { limit: 5 } },
      { read: "threads", operation: "get", input: { change_set_id: 5 } },
    ])
      // (The fake context cannot run a model query; the context it opened is what counts.)
      await readRoute(host, body);
    expect(state.calls.length).toBe(9);
    expect(state.calls.every((call) => call.kind === "read")).toBe(true);
    await expect(reads(host).authors(["person"])).resolves.toEqual({
      ok: true,
      value: { person: "Pat" },
    });
  });

  test("activity scopes the page without forwarding caller identity", async () => {
    const { host, state } = harness();
    const input = {
      model_ids: ["item", "owner"],
      limit: 25,
      source_kinds: ["human", "work_session"],
    };
    await expect(
      reads(host).drafts("/api/activity", { ...input, app_id: "ignored" }),
    ).resolves.toMatchObject({ ok: true });
    expect(state.kernel).toEqual([{ operation: "kernel_recent_activity", input }]);
  });

  test("Review requests agent involvement independently of the decision flag", async () => {
    const { host, state } = harness();
    const read = reads(host);
    await expect(read.drafts("/api/diff", { change_set_id: 1 })).resolves.toMatchObject({
      ok: true,
    });
    await expect(
      read.drafts("/api/diff", {
        change_set_id: 1,
        app_id: "ignored-app",
        customer_id: "ignored-customer",
        project: ["owner"],
        include_decision: true,
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(state.kernel).toEqual([
      {
        operation: "kernel_change_set_diff",
        input: {
          change_set_id: 1,
          include_agent_involvement: true,
          include_record_effect: true,
          include_proposed_fields: true,
        },
      },
      {
        operation: "kernel_change_set_diff",
        input: {
          change_set_id: 1,
          project: ["owner"],
          include_decision: true,
          include_agent_involvement: true,
          include_record_effect: true,
          include_proposed_fields: true,
        },
      },
    ]);
    const readsOpened = state.calls.length;
    for (const options of [
      { include_decision: "true" },
      { include_decision: 1 },
      { include_decision: null },
      { includeDecision: true },
      { actor_id: "other", include_decision: true },
    ]) {
      await expect(read.drafts("/api/diff", { change_set_id: 1, ...options })).resolves.toEqual(
        refusal("contract_validation_failed"),
      );
    }
    expect(state.calls).toHaveLength(readsOpened);
    expect(state.kernel).toHaveLength(2);
  });

  test("an action refuses every read before any data call", async () => {
    const { host, state } = harness();
    state.actorId = "boss";
    for (const operation of ["get", "list", "entries"])
      await expect(host.mutations.session({ operation, session_id: sessionId })).resolves.toEqual(
        refusal("contract_validation_failed"),
      );
    for (const [path, body] of [
      ["/api/drafts", null],
      ["/api/drafts/rejected", null],
      ["/api/diff", { change_set_id: 1 }],
      ["/api/activity", {}],
    ] as const)
      await expect(host.mutations.drafts(path, body)).resolves.toEqual(
        refusal("contract_validation_failed"),
      );
    for (const [operation, input] of [
      ["get", { change_set_id: 1 }],
      ["by_session", { session_id: sessionId }],
    ] as const)
      await expect(host.mutations.threads(operation, input)).resolves.toEqual(
        refusal("contract_validation_failed"),
      );
    expect(state.calls).toEqual([]);
    expect(state.kernel).toEqual([]);
    // The mutations module has no reads to offer.
    expect(Object.keys(host.mutations).sort()).toEqual([
      "createSession",
      "drafts",
      "session",
      "threads",
    ]);
  });
});

describe("roles and binding", () => {
  test("a member reads and writes as member; an approver binds approver", async () => {
    const { host, state } = harness();
    await expect(reads(host).session({ operation: "list" })).resolves.toMatchObject({ ok: true });
    state.actorId = "boss";
    await expect(reads(host).drafts("/api/drafts")).resolves.toMatchObject({
      ok: true,
    });
    await expect(
      host.mutations.drafts("/api/draft/approve", {
        app_id: "ignored",
        change_set_id: 7,
      }),
    ).resolves.toEqual({ ok: true, value: { ok: true, change_set: { ok: true } } });
    await expect(host.viewer()).resolves.toEqual({
      canApprove: true,
      canDraft: true,
      authors: true,
    });
    expect(state.calls).toEqual([
      { kind: "read", options: { requiredRole: "member" } },
      { kind: "read", options: { requiredRole: "approver" } },
      // The mutation's DTO: the validated request, without the ignored scope.
      {
        kind: "action",
        options: { requiredRole: "approver" },
        payload: { operation: "kernel_approve_draft_change_set", change_set_id: 7 },
      },
    ]);
    await expect(reads(host).authors(["person", "boss"])).resolves.toEqual({
      ok: true,
      value: { person: "Pat" },
    });
  });

  test("re-authorize before the data call: an approver revoked mid-action is refused", async () => {
    const { host, state } = harness();
    state.actorId = "boss";
    // The action's own check passes; the transaction's re-check finds the role gone.
    state.revokeApproverAfter = 1;
    await expect(reads(host).drafts("/api/drafts")).resolves.toEqual(
      refusal("app_access_required"),
    );
    expect(state.kernel).toEqual([]);
    // Then the next action is refused at its own check.
    await expect(reads(host).drafts("/api/drafts")).resolves.toEqual(
      refusal("app_access_required"),
    );
  });
});

describe("draft corrections", () => {
  const path = "/api/draft/correct";
  const subject = { modelId: "item", recordId: deletionTarget.record_id };
  const request = {
    change_set_id: 7,
    idempotencyKey: requestId,
    corrections: [
      { ...subject, effectiveStart: "2026-12-20", values: { owner: "Ada" } },
      { ...subject, effectiveStart: "2026-12-21", values: { owner: null } },
    ],
  };

  test("replaces a proposal as the bound approver without approving or copying discussion", async () => {
    const { host, state } = harness();
    state.actorId = "boss";
    const body = { ...request, resolutions: [{ ...subject, observedOrder: 12, choice: "keep" }] };
    await expect(host.mutations.drafts(path, body)).resolves.toEqual({
      ok: true,
      value: { ok: true, change_set: { id: 77, discarded_change_set_id: 7 } },
    });
    expect(state.calls).toEqual([
      {
        kind: "action",
        options: { requiredRole: "approver" },
        payload: { operation: "kernel_replace_draft_change_set", ...body },
      },
    ]);
    expect(state.kernel).toEqual([
      {
        operation: "kernel_replace_draft_change_set",
        input: {
          change_set_id: 7,
          replacement: {
            idempotency_key: requestId,
            actor_id: "boss",
            source_kind: "human",
            corrections: [
              {
                ...deletionTarget,
                effective_start: "2026-12-20",
                values: { owner: { type: "text", value: "Ada" } },
              },
              { ...deletionTarget, effective_start: "2026-12-21", values: { owner: null } },
            ],
            resolutions: [{ ...deletionTarget, observed_order: 12, choice: "keep" }],
          },
        },
      },
    ]);
  });

  test("returns only typed conflict subjects and surfaces other refusals as errors", async () => {
    const { host, state } = harness();
    state.actorId = "boss";
    const detail = {
      ...deletionTarget,
      code: "record_changed",
      message: "Kernel detail",
      observed_order: 12,
      deleted: true,
      internal_value: "Private value",
    };
    // The starter imports its database and Canvas host from separate bundles.
    state.replacementFailure = Object.assign(new Error("Kernel message"), {
      envelope: { code: "stale_draft", message: "Kernel message", details: [detail] },
    });
    await expect(host.mutations.drafts(path, request)).resolves.toEqual({
      ok: true,
      value: { ok: false, conflicts: [{ ...subject, observedOrder: 12, deleted: true }] },
    });
    state.replacementFailure = new KernelFailure({
      code: "draft_status_conflict",
      message: "This draft was replaced.",
    });
    await expect(host.mutations.drafts(path, request)).resolves.toEqual(
      refusal("draft_status_conflict"),
    );
  });

  test("refuses reads, viewers, members, and an approver whose grant was revoked", async () => {
    const { host, state } = harness({ viewer: "viewer" });
    await expect(reads(host).drafts(path, request)).resolves.toEqual(
      refusal("contract_validation_failed"),
    );
    await expect(host.mutations.drafts(path, request)).resolves.toEqual(
      refusal("authorization_denied"),
    );
    state.roles.set("person", ["viewer"]);
    await expect(host.mutations.drafts(path, request)).resolves.toEqual(
      refusal("authorization_denied"),
    );
    state.actorId = "boss";
    await expect(host.mutations.drafts(path, { ...request, actor_id: "person" })).resolves.toEqual(
      refusal("contract_validation_failed"),
    );
    expect(state.calls).toEqual([]);

    state.revokeApproverAfter = state.sessionReads + 1;
    await expect(host.mutations.drafts(path, request)).resolves.toEqual(
      refusal("app_access_required"),
    );
    expect(state.kernel).toEqual([]);
  });
});

describe("draft threads", () => {
  test("history links require access to the whole change under the current role", async () => {
    const { host, state } = harness();
    state.draft = { id: 5, status: "mainline", threads: {} };
    expect(await host.canReadChange(5)).toBe(true);
    expect(state.kernel[0]?.input).toMatchObject({ operation: "get", change_set_id: 5 });
    state.draft = null;
    expect(await host.canReadChange(5)).toBe(false);
    state.draft = { id: 5, status: "mainline", threads: {} };
    state.roles.clear();
    expect(await host.canReadChange(5)).toBe(false);
  });

  const reply = () => ({
    change_set_id: 5,
    thread_id: "t",
    message: "Hi",
    request_id: requestId,
  });

  test("access: every member reads and replies; the author or an approver resolves", async () => {
    const resolve = { change_set_id: 5, thread_id: "t", request_id: requestId };
    // [actor, the draft's source, whether they may resolve]
    const cases: [actor: string, source: Record<string, unknown>, resolves: boolean][] = [
      ["boss", { source_kind: "work_session", source_ref: sessionId }, true],
      ["boss", { source_kind: "user", source_ref: null }, true],
      ["person", { source_kind: "work_session", source_ref: sessionId }, true],
      ["colleague", { source_kind: "work_session", source_ref: sessionId }, false],
      ["person", { source_kind: "user", source_ref: null }, false],
      ["person", { source_kind: "work_session", source_ref: "not-a-uuid" }, false],
    ];
    for (const [actor, source, resolves] of cases) {
      const { host, state } = harness();
      state.actorId = actor;
      state.draft = { id: 5, status: "draft", ...source, threads: {} };
      // `get` says whether this viewer may resolve, never where the draft came from.
      await expect(threadCall(host, "get", { change_set_id: 5 }), actor).resolves.toEqual({
        ok: true,
        value: { id: 5, status: "draft", threads: {}, can_resolve: resolves },
      });
      await expect(threadCall(host, "reply", reply()), actor).resolves.toMatchObject({ ok: true });
      const result = await threadCall(host, "resolve", resolve);
      if (resolves) expect(result, actor).toMatchObject({ ok: true });
      else expect(result, actor).toEqual(refusal("authorization_denied"));
      // A refused resolve never reaches the thread write.
      const writes = state.kernel
        .filter((call) => call.operation === "kernel_draft_threads")
        .map((call) => call.input.operation)
        .filter((operation) => operation !== "get");
      expect(writes, actor).toEqual(resolves ? ["reply", "resolve"] : ["reply"]);
    }
  });

  test("by_session passes the session through; the kernel lists it for its owner only", async () => {
    for (const [actor, allowed] of [
      ["person", true],
      ["colleague", false],
      // An approver reviews drafts, but a session is still its owner's.
      ["boss", false],
    ] as const) {
      const { host, state } = harness();
      state.actorId = actor;
      const result = await reads(host).threads("by_session", { session_id: sessionId });
      if (allowed) expect(result, actor).toEqual({ ok: true, value: [] });
      else expect(result, actor).toEqual(refusal("authorization_denied"));
      expect(state.kernel, actor).toEqual([
        {
          operation: "kernel_draft_threads",
          input: { operation: "by_session", session_id: sessionId },
        },
      ]);
      expect(state.calls, actor).toEqual([
        { kind: "read", options: { requiredRole: actor === "boss" ? "approver" : "member" } },
      ]);
    }
  });

  test("a missing draft is missing to every member: drafts are no secret within the app", async () => {
    for (const actor of ["colleague", "boss"])
      for (const operation of ["get", "reply", "resolve"] as const) {
        const input =
          operation === "get"
            ? { change_set_id: 5 }
            : operation === "reply"
              ? reply()
              : { change_set_id: 5, thread_id: "t", request_id: requestId };
        const { host, state } = harness();
        state.actorId = actor;
        state.draft = null;
        expect(await threadCall(host, operation, input), `${actor} ${operation}`).toEqual(
          refusal("record_target_missing"),
        );
      }
  });

  test("a gesture names itself with a UUID request id, passed through in its payload", async () => {
    const { host, state } = harness();
    for (const input of [
      { change_set_id: 1, thread_id: "t", message: "Hi" },
      { change_set_id: 1, thread_id: "t", message: "Hi", request_id: "not-a-uuid" },
    ])
      await expect(host.mutations.threads("reply", input)).resolves.toEqual(
        refusal("contract_validation_failed"),
      );
    await expect(
      host.mutations.threads("resolve", { change_set_id: 1, thread_id: "t" }),
    ).resolves.toEqual(refusal("contract_validation_failed"));
    expect(state.calls).toEqual([]);
    await expect(host.mutations.threads("reply", reply())).resolves.toMatchObject({ ok: true });
    expect(state.calls.at(-1)).toEqual({
      kind: "action",
      options: { requiredRole: "member" },
      payload: { operation: "reply", ...reply() },
    });
    expect(state.kernel.at(-1)).toEqual({
      operation: "kernel_draft_threads",
      input: { operation: "reply", ...reply() },
    });
  });

  test("session mutations and a new session carry their request ids to the kernel", async () => {
    const { host, state } = harness();
    const pin = {
      operation: "pin",
      session_id: sessionId,
      expected_revision: 3,
      request_id: requestId,
      pinned: true,
    };
    await host.mutations.session(pin);
    expect(state.calls.at(-1)).toEqual({
      kind: "action",
      options: { requiredRole: "member" },
      payload: pin,
    });
    expect(state.kernel.at(-1)?.input).toMatchObject({ request_id: requestId });
    // An edit is last-write-wins: no revision or request id reaches the kernel,
    // and one that names them is refused before it.
    const stage = { operation: "stage", session_id: sessionId, changes: [] };
    await host.mutations.session(stage);
    expect(state.kernel.at(-1)?.input).not.toHaveProperty("request_id");
    expect(state.kernel.at(-1)?.input).not.toHaveProperty("expected_revision");
    const kernelCalls = state.kernel.length;
    expect(
      await host.mutations.session({ ...stage, expected_revision: 3, request_id: requestId }),
    ).toMatchObject({ ok: false, error: { code: "contract_validation_failed" } });
    expect(state.kernel).toHaveLength(kernelCalls);
    const created = await host.mutations.createSession({
      ...newSession(),
      title: " Plan ",
      models: ["item", "item"],
    });
    expect(created).toEqual({ ok: true, value: { sessionId } });
    const payload = state.calls.at(-1)!.payload as Record<string, unknown>;
    expect(payload).toMatchObject({
      operation: "create",
      session_id: sessionId,
      request_id: requestId,
      expected_revision: 0,
      title: "Plan",
      scope: { models: ["item"] },
    });
    // The kernel receives exactly the payload the action was bound to.
    const { schema_version: _, ...sent } = state.kernel.at(-1)!.input;
    expect(sent).toEqual(payload);
  });

  test("a new session's ids come from the browser, so a retried submit sends the same request", async () => {
    const { host, state } = harness();
    for (const input of [
      { title: "Plan", models: ["item"] },
      { title: "Plan", models: ["item"], session_id: sessionId },
      { ...newSession(), request_id: "not-a-uuid" },
    ])
      await expect(host.mutations.createSession(input)).resolves.toEqual(
        refusal("contract_validation_failed"),
      );
    expect(state.calls).toEqual([]);
    await host.mutations.createSession(newSession());
    await host.mutations.createSession(newSession());
    const [first, retry] = state.calls.map((call) => call.payload);
    // Identical, layout unit ids included: the kernel replays the second.
    expect(retry).toEqual(first);
    expect((first as { layout: { units: { id: string }[] } }).layout.units[0]!.id).toBe("unit-1");
  });

  test("a new session's as-of date comes from the gesture: any calendar date, kept across a retry past midnight", async () => {
    const { host, state } = harness();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-10-30T23:59:30Z"));
      // Not a calendar date is refused.
      for (const as_of of ["2026-10-3", "2026-02-30", "today", undefined])
        await expect(host.mutations.createSession({ ...newSession(), as_of })).resolves.toEqual(
          refusal("contract_validation_failed"),
        );
      expect(state.calls).toEqual([]);
      // A future date, such as next 1 January, is accepted.
      await expect(
        host.mutations.createSession({ ...newSession(), as_of: "2027-01-01" }),
      ).resolves.toMatchObject({ ok: true });
      await host.mutations.createSession(newSession());
      vi.setSystemTime(new Date("2026-10-31T00:00:30Z"));
      await host.mutations.createSession(newSession());
    } finally {
      vi.useRealTimers();
    }
    const [future, first, retry] = state.calls.map((call) => call.payload);
    expect(future).toMatchObject({ as_of: "2027-01-01" });
    expect(first).toMatchObject({ as_of: "2026-10-30" });
    expect(retry).toEqual(first);
  });
});

describe("routes", () => {
  const events = (signal?: AbortSignal) =>
    new Request(`https://zone.test/canvas-host/api/events/${sessionId}`, {
      ...(signal ? { signal } : {}),
    });

  test("the events route refuses without a session or access, and streams in either mode", async () => {
    const { host, state } = harness();
    state.actorId = null;
    expect((await host.routes.events(events(), sessionId)).status).toBe(401);
    state.actorId = "stranger";
    expect((await host.routes.events(events(), sessionId)).status).toBe(403);
    state.actorId = "person";
    expect((await host.routes.events(events(), "not-a-uuid")).status).toBe(400);
    const abort = new AbortController();
    const response = await host.routes.events(events(abort.signal), sessionId);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(
      "event: revision\ndata: 3\n\n",
    );
    expect(state.calls).toEqual([{ kind: "read", options: { requiredRole: "member" } }]);
    abort.abort();
    await reader.closed;
    expect(state.listenersEnded).toBe(1);
  });

  const mcp = (host: ReturnType<typeof harness>["host"], headers = new Headers()) =>
    host.routes.mcp(
      new Request("https://zone.test/canvas-host/api/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );

  test("the MCP route is unavailable when the mode serves no agents", async () => {
    const { host } = harness();
    const response = await mcp(host);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "unavailable" } });
  });

  test("an MCP binding without role checks is refused on a viewer-configured host", async () => {
    const close = vi.fn(async () => {});
    const contextForTurn = vi.fn(() => {
      throw new Error("unexpected context");
    });
    const { host } = harness({
      viewer: "viewer",
      agent: { open: async () => ({ grantId: "g", contextForTurn, close }) },
    });
    const response = await mcp(host);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "app_access_required" } });
    expect(close).toHaveBeenCalledOnce();
    expect(contextForTurn).not.toHaveBeenCalled();
  });

  test("the app's bearer verification answers refusals and opens the grant", async () => {
    const opened: string[] = [];
    let refusal: Response | null = new Response(null, {
      status: 401,
      headers: { "www-authenticate": 'Bearer resource_metadata="x", scope="work_session"' },
    });
    const { host } = harness({
      agent: {
        open: async (request) => {
          opened.push(request.headers.get("authorization") ?? "");
          if (refusal) return refusal;
          return {
            grantId: "grant-1",
            contextForTurn: () => {
              throw new Error("tools/list opens no context");
            },
            close: async () => {
              opened.push("closed");
            },
          };
        },
      },
    });
    const refused = await mcp(host, new Headers({ authorization: "Bearer a.b.c" }));
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain("resource_metadata");
    refusal = null;
    const listed = await mcp(
      host,
      new Headers({
        authorization: "Bearer a.b.c",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      }),
    );
    expect(listed.status).toBe(200);
    const listedTools = await listed.text();
    expect(listedTools).toContain("stage_changes");
    expect(listedTools).not.toContain("inspect_draft");
    expect(listedTools).not.toContain("recent_activity");
    expect(opened).toEqual(["Bearer a.b.c", "Bearer a.b.c", "closed"]);
  });

  test.each([undefined, "viewer"])(
    "MCP draft inspection and activity check current read access with viewer role %s",
    async (viewer) => {
      let assigned: readonly string[] = [viewer ?? "member"];
      const version = {
        model_id: "item",
        record_id: deletionTarget.record_id,
        version_id: requestId,
        change_set_id: 17,
        stage: "draft",
        effective_start: "2026-12-17",
        before_tombstones_record: false,
        after_tombstones_record: true,
        before_untombstones_record: false,
        after_untombstones_record: false,
        fields: [],
        custom_fields: [],
      };
      const kernelRead = vi.fn();
      const connection = {
        query: async (sql: string, args: string[] = []) => {
          if (sql === "commit") return { command: "COMMIT", rows: [] };
          if (!sql.startsWith("with response")) return { rows: [] };
          kernelRead(sql, JSON.parse(args[0]!));
          return {
            rows: [
              {
                result: {
                  ok: true,
                  data: sql.includes("kernel_recent_activity")
                    ? []
                    : { change_set_id: 17, source_change_set_id: 17, records: [version] },
                },
              },
            ],
          };
        },
        release: () => {},
      };
      const recheck = vi.fn(async () => assigned);
      const session = createCanvasAgentSession({
        pool: {
          connect: async () => connection,
        } as unknown as Parameters<typeof createCanvasAgentSession>[0]["pool"],
        appId: "canvas-host",
        definition,
        grant: {
          grantId: "g",
          actorId: "person",
          organizationId: "tenant",
          canInspectDraft: true,
          canReadRecentActivity: true,
        },
        recheck,
        verifyRelease: () => {},
      });
      const { host } = harness({ viewer, agent: { open: async () => session } });
      const read = async (name: "inspect_draft" | "recent_activity") => {
        const response = await host.routes.mcp(
          new Request("https://zone.test/canvas-host/api/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2025-06-18",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name, arguments: name === "inspect_draft" ? { change_set_id: 17 } : {} },
            }),
          }),
        );
        expect(response.status).toBe(200);
        return await response.text();
      };
      expect(await read("inspect_draft")).toContain("after_tombstones_record");
      expect(kernelRead).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("kernel_change_set_diff"),
        { app_id: "canvas-host", customer_id: "tenant", actor_id: "person", change_set_id: 17 },
      );
      expect(await read("recent_activity")).toContain("older_changes_possible");
      expect(kernelRead).toHaveBeenLastCalledWith(
        expect.stringContaining("kernel_recent_activity"),
        {
          app_id: "canvas-host",
          customer_id: "tenant",
          actor_id: "person",
          limit: 100,
          statuses: ["mainline", "draft"],
        },
      );
      assigned = [];
      expect(await read("inspect_draft")).toContain("authorization_denied");
      expect(await read("recent_activity")).toContain("authorization_denied");
      expect(kernelRead).toHaveBeenCalledTimes(2);
      expect(recheck.mock.calls).toEqual([
        ["drafts.diff"],
        ["drafts.recentActivity"],
        ["drafts.diff"],
        ["drafts.recentActivity"],
      ]);
    },
  );
});

describe("the canvas view in the MCP route", () => {
  const chat = (html: string | null): CanvasChat => ({
    publicOrigin: "https://apps.test",
    title: "Canvas host",
    claudeDomain: "x.claudemcpcontent.com",
    html: async () => html,
    agGridLicenseKey: null,
    agChartsLicenseKey: null,
  });
  const agent: CanvasAgentBinding = {
    kind: "legacy",
    open: async () => ({
      grantId: "grant-1",
      contextForTurn: () => {
        throw new Error("initialize opens no context");
      },
      close: async () => {},
    }),
  };
  const rpc = async (host: Host, method: string) => {
    const response = await host.routes.mcp(
      new Request("https://zone.test/canvas-host/api/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer a.b.c",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params:
            method === "initialize"
              ? {
                  protocolVersion: "2025-06-18",
                  capabilities: {},
                  clientInfo: { name: "host-test", version: "1.0.0" },
                }
              : {},
        }),
      }),
    );
    const text = await response.text();
    const json = text.trimStart().startsWith("{")
      ? text
      : text
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5))
          .join("");
    return JSON.parse(json) as {
      result: {
        capabilities?: { resources?: unknown };
        tools?: { name: string; _meta?: unknown }[];
      };
    };
  };

  test("an existing custom connection can stage without gaining draft submission", async () => {
    const { host } = harness({ agent });
    const tools = (await rpc(host, "tools/list")).result.tools?.map((tool) => tool.name);
    expect(tools).toContain("stage_create");
    expect(tools).not.toContain("submit_draft");
    expect(tools).not.toContain("submission_outcome");
  });

  test("with the built document: the resource and open_canvas's view", async () => {
    const { host } = harness({ agent, chat: chat("<html><head></head><body></body></html>") });
    expect((await rpc(host, "initialize")).result.capabilities?.resources).toBeDefined();
    const tools = (await rpc(host, "tools/list")).result.tools ?? [];
    const open = tools.find((tool) => tool.name === "open_canvas");
    expect(open?._meta).toMatchObject({ ui: { resourceUri: "ui://autograph/canvas" } });
    const openImporter = tools.find((tool) => tool.name === "open_importer");
    expect(openImporter?._meta).toMatchObject({ ui: { resourceUri: "ui://autograph/canvas" } });
  });

  test("without it: text only, no resources capability and no resourceUri", async () => {
    const { host } = harness({ agent, chat: chat(null) });
    expect((await rpc(host, "initialize")).result.capabilities?.resources).toBeUndefined();
    const open = (await rpc(host, "tools/list")).result.tools?.find(
      (tool) => tool.name === "open_canvas",
    );
    expect(open).toBeDefined();
    expect(open?._meta).toBeUndefined();
  });
});

describe("Save and as-of are the kernel's", () => {
  test("Save names no mode (it always drafts) and an update may move the as-of date", async () => {
    const { host, state } = harness();
    const save = {
      operation: "save",
      session_id: sessionId,
      expected_revision: 1,
      request_id: requestId,
    };
    await expect(host.mutations.session(save)).resolves.toMatchObject({ ok: true });
    const update = {
      operation: "update",
      session_id: sessionId,
      patch: { as_of: "2026-01-15" },
    };
    await expect(host.mutations.session(update)).resolves.toMatchObject({ ok: true });
    const sent = state.kernel.filter((call) => call.operation === "kernel_work_session");
    expect(sent.map(({ input: { schema_version: _version, ...input } }) => input)).toEqual([
      { operation: "save", session_id: sessionId, expected_revision: 1, request_id: requestId },
      update,
    ]);
  });
});

test("the human action forwards guarded deletion Undo, recovery and Save requests to the kernel", async () => {
  const { host, state } = harness();
  state.sessionMutationRevision = 3;
  const session = { session_id: sessionId, request_id: requestId };
  const undo = { operation: "unstage_delete", ...session, ...deletionTarget };
  const save = { operation: "save", ...session, include_deletions: true };
  const recover = { operation: "discard_deletions", ...session };

  for (const input of [undo, save, recover])
    await expect(host.mutations.session(input)).resolves.toEqual(
      refusal("contract_validation_failed"),
    );
  await expect(
    host.mutations.session({ ...undo, operation: "stage_delete", expected_revision: 3 }),
  ).resolves.toEqual(refusal("contract_validation_failed"));
  await expect(reads(host).session({ ...recover, expected_revision: 3 })).resolves.toEqual(
    refusal("contract_validation_failed"),
  );
  expect(state.kernel).toEqual([]);

  const staleUndo = { ...undo, expected_revision: 2 };
  const staleSave = { ...save, expected_revision: 2 };
  const staleRecovery = { ...recover, expected_revision: 2 };
  for (const input of [staleUndo, staleSave, staleRecovery])
    await expect(host.mutations.session(input)).resolves.toEqual(refusal("revision_conflict"));

  const currentUndo = { ...undo, expected_revision: 3 };
  const currentSave = { ...save, expected_revision: 3 };
  const currentRecovery = { ...recover, expected_revision: 3 };
  await expect(host.mutations.session(currentUndo)).resolves.toEqual({
    ok: true,
    value: { revision: 4, removed: [deletionTarget] },
  });
  await expect(host.mutations.session(currentSave)).resolves.toEqual({
    ok: true,
    value: { revision: 4, change_set: null, cleared: true },
  });
  await expect(host.mutations.session(currentRecovery)).resolves.toEqual({
    ok: true,
    value: { revision: 4 },
  });
  expect(state.kernel).toEqual(
    [staleUndo, staleSave, staleRecovery, currentUndo, currentSave, currentRecovery].map(
      (input) => ({
        operation: "kernel_work_session",
        input: { ...input, schema_version: definition.schemaVersion },
      }),
    ),
  );
});

test("the human action forwards guarded creation Undo through the existing session route", async () => {
  const { host, state } = harness();
  state.sessionMutationRevision = 3;
  const undo = {
    operation: "unstage_create",
    session_id: sessionId,
    model_id: "item",
    record_id: deletionTarget.record_id,
    request_id: requestId,
  };
  const inspected = { ...undo, expected_revision: 3 };
  await expect(host.mutations.session(undo)).resolves.toEqual(
    refusal("contract_validation_failed"),
  );
  await expect(
    host.mutations.session({ ...inspected, operation: "stage_create", values: {} }),
  ).resolves.toEqual(refusal("contract_validation_failed"));
  await expect(reads(host).session(inspected)).resolves.toEqual(
    refusal("contract_validation_failed"),
  );
  expect(state.kernel).toEqual([]);

  const stale = { ...undo, expected_revision: 2 };
  await expect(host.mutations.session(stale)).resolves.toEqual(refusal("revision_conflict"));
  await expect(host.mutations.session(inspected)).resolves.toEqual({
    ok: true,
    value: { revision: 4 },
  });
  expect(state.kernel).toEqual(
    [stale, inspected].map((input) => ({
      operation: "kernel_work_session",
      input: { ...input, schema_version: definition.schemaVersion },
    })),
  );
});

describe("batched reads", () => {
  test("a batch answers each read in order with its own result; one failure fails no other", async () => {
    const { host } = harness();
    const answer = (await readOf(host, {
      batch: [
        { read: "authors", actor_ids: ["person"] },
        { read: "list", model: "other_model", query: { asOf: "2026-01-01" } },
        { read: "authors", actor_ids: [] },
      ],
    })) as { ok: boolean; value: unknown[] };
    expect(answer.ok).toBe(true);
    expect(answer.value).toEqual([
      { ok: true, value: { person: "Pat" } },
      refusal("contract_validation_failed"),
      { ok: true, value: {} },
    ]);
    // More than one request's worth is refused whole.
    expect(
      await readOf(host, {
        batch: Array.from({ length: 41 }, () => ({ read: "authors", actor_ids: [] })),
      }),
    ).toEqual(refusal("contract_validation_failed"));
  });
});

describe("/api/canvas import_preview and import_save", () => {
  test("the connected Canvas applies viewer restrictions to its imports and session calls", async () => {
    const { host, state } = harness({ viewer: "viewer" });
    state.roles.set("person", ["viewer"]);
    const post = async (call: string, input: unknown) =>
      await host.routes.canvas(
        new Request("https://app.test/api/canvas", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ call, input }),
        }),
      );
    expect((await post("session", { operation: "get", session_id: sessionId })).status).toBe(200);
    expect((await post("create_session", newSession())).status).toBe(200);
    state.calls = [];
    state.kernel = [];
    const preview = {
      mapping: { model: "item", columns: { Owner: "owner" } },
      rows: [{ Owner: "Ada" }],
      asOf: "2026-12-17",
      mode: "draft",
    };
    const save = {
      input: { model: "item", asOf: "2026-12-17", requestId, rows: [{ values: { owner: "Ada" } }] },
      mode: "draft",
      schemaRevisionId: "5",
    };
    for (const [call, input] of [
      ["import_preview", preview],
      ["import_save", save],
      ["session", { operation: "stage", session_id: sessionId, changes: [] }],
      [
        "session",
        {
          operation: "discard_deletions",
          session_id: sessionId,
          expected_revision: 3,
          request_id: requestId,
        },
      ],
    ] as const) {
      const response = await post(call, input);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(refusal("authorization_denied"));
    }
    expect(state.calls).toEqual([]);
    expect(state.kernel).toEqual([]);
  });

  test("member can preview and save drafts, mainline import_save requires approver", async () => {
    const { host, state } = harness();
    const postApi = async (call: string, input: unknown) => {
      const response = await host.routes.canvas(
        new Request("https://app.test/api/canvas", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ call, input }),
        }),
      );
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };

    // Member is refused on mainline import_save before touching the kernel.
    state.actorId = "person";
    state.roles.set("person", ["member"]);
    const denied = await postApi("import_save", {
      input: {
        model: "item",
        asOf: "2026-12-17",
        requestId,
        rows: [{ values: { owner: "Ada" } }],
      },
      mode: "mainline",
      schemaRevisionId: "5",
    });
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ ok: false, error: { code: "authorization_denied" } });
    expect(state.kernel).toHaveLength(0);

    // Invalid import_preview input returns 400 invalid_request without querying the kernel.
    const invalidPreview = await postApi("import_preview", {
      mapping: { model: "item", columns: { Owner: "owner" } },
      rows: [],
      asOf: "2026-12-17",
    });
    expect(invalidPreview.status).toBe(422);
    expect(invalidPreview.body).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(state.kernel).toHaveLength(0);

    // Member can preview and save drafts.
    const previewed = await postApi("import_preview", {
      mapping: { model: "item", columns: { Owner: "owner" } },
      rows: [{ Owner: "Ada" }],
      asOf: "2026-12-17",
      mode: "draft",
    });
    expect(previewed.status).toBe(200);
    expect(previewed.body).toMatchObject({
      ok: true,
      value: { ok: true, schemaRevisionId: "5" },
    });
    const frozenInput = (previewed.body.value as { frozenInput: unknown }).frozenInput;

    const draftSaved = await postApi("import_save", {
      input: frozenInput,
      mode: "draft",
      schemaRevisionId: "5",
    });
    expect(draftSaved.status).toBe(200);
    expect(draftSaved.body).toMatchObject({ ok: true, value: { count: 1, changeSetId: 77 } });

    // Approver can save directly to mainline.
    state.roles.set("person", ["member", "approver"]);
    const mainlineSaved = await postApi("import_save", {
      input: frozenInput,
      mode: "mainline",
      schemaRevisionId: "5",
    });
    expect(mainlineSaved.status).toBe(200);
    expect(mainlineSaved.body).toMatchObject({ ok: true, value: { count: 1, changeSetId: 77 } });
  });
});

test("the MCP agent rechecks current roles for every operation on an opted-in host", async () => {
  let assigned: readonly string[] | undefined = ["member"];
  const agent = createCanvasAgentSession({
    pool: {} as Parameters<typeof createCanvasAgentSession>[0]["pool"],
    appId: "canvas-host",
    definition,
    grant: { grantId: "g", actorId: "person", organizationId: "tenant", canSubmitDraft: true },
    recheck: async () => assigned,
    verifyRelease: () => {},
  });
  const context = agent.contextForTurn(requestId, {
    member: "member",
    approver: "approver",
    viewer: "viewer",
  });
  const recordWrites = [
    "work_session.submit_draft",
    "work_session.stage_delete",
    "work_session.unstage_delete",
    "work_session.stage_create",
    "work_session.unstage_create",
  ];
  for (const capability of ["work_session.stage", "work_session.read_creations", ...recordWrites])
    await expect(context.authorize(capability)).resolves.toBeUndefined();
  for (const capability of [
    "work_session.get",
    "work_session.save",
    "drafts.kernel_approve_draft_change_set",
  ])
    await expect(context.authorize(capability)).rejects.toThrow("authorization_denied");
  assigned = ["viewer"];
  for (const capability of [
    "item.list",
    "work_session.list",
    "work_session.create",
    "work_session.get_without_overlay",
    "work_session.read_deletions",
    "work_session.read_creations",
    "work_session.submission_outcome",
  ])
    await expect(context.authorize(capability)).resolves.toBeUndefined();
  for (const capability of [
    "work_session.get",
    "work_session.stage",
    ...recordWrites,
    "work_session.update",
    "work_session.thread_reply",
    "work_session.save_request",
  ])
    await expect(context.authorize(capability)).rejects.toThrow("authorization_denied");
  assigned = undefined;
  await expect(context.authorize("item.list")).rejects.toThrow("authorization_denied");
  await expect(
    agent.contextForTurn(requestId).authorize("work_session.stage"),
  ).resolves.toBeUndefined();
  await expect(
    agent.contextForTurn(requestId).authorize("work_session.discard_deletions"),
  ).rejects.toThrow("authorization_denied");
});

test("an instructed approval requires live approver access and the ordinary context stays limited", async () => {
  let assigned = ["approver"];
  const roles = { member: "member", approver: "approver", viewer: "viewer" };
  const capabilities: string[] = [];
  const options = {
    pool: {} as Parameters<typeof createCanvasAgentSession>[0]["pool"],
    appId: "canvas-host",
    definition,
    grant: { grantId: "g", actorId: "person", organizationId: "tenant", canSubmitDraft: true },
    recheck: async (capability: string) => {
      capabilities.push(capability);
      return assigned;
    },
    verifyRelease: () => {},
  };
  const limited = createCanvasAgentSession(options);
  expect(limited.canApproveDraft).toBe(false);
  const legacy = createCanvasAgentSession({ ...options, recheck: async () => {} });
  expect(legacy.canInspectDraft).toBe(false);
  expect(() => legacy.contextForTurn(requestId, roles, { kind: "inspect" })).toThrow(
    "authorization_denied",
  );
  const instruction = { kind: "approve", draftId: 12 } as const;
  expect(() => limited.contextForTurn(requestId, roles, instruction)).toThrow("Only an approver");
  expect(() => limited.contextForTurn(requestId, roles, { kind: "submit_all" })).toThrow(
    "authorization_denied",
  );
  const enabled = createCanvasAgentSession({
    ...options,
    grant: { ...options.grant, canApproveDraft: true, canSubmitWholeSession: true },
  });
  await expect(
    enabled.contextForTurn(requestId, roles).authorize("drafts.approve"),
  ).rejects.toThrow("authorization_denied");
  const revision = { kind: "revise", draftId: 12 } as const;
  expect(() => enabled.contextForTurn(requestId, roles, revision)).toThrow("Only an approver");
  const revisionOnly = createCanvasAgentSession({
    ...options,
    grant: { ...options.grant, canReviseDraft: true },
  });
  expect(() => revisionOnly.contextForTurn(requestId, roles, instruction)).toThrow(
    "Only an approver",
  );
  const revise = revisionOnly.contextForTurn(requestId, roles, revision);
  await revise.authorize("drafts.replace");
  await revise.authorize("drafts.approve");
  await expect(revise.authorize("drafts.discard")).rejects.toThrow("Only an approver");
  const approval = enabled.contextForTurn(requestId, roles, instruction);
  await approval.authorize("drafts.approve");
  await expect(approval.authorize("drafts.discard")).rejects.toThrow("Only an approver");
  assigned = ["member"];
  await expect(revise.authorize("drafts.replace")).rejects.toThrow("Only an approver");
  await expect(approval.authorize("drafts.approve")).rejects.toThrow("Only an approver");
  const submit = enabled.contextForTurn(requestId, roles, { kind: "submit_all" });
  await submit.authorize("work_session.submit_draft");
  assigned = ["viewer"];
  await expect(submit.authorize("work_session.submit_draft")).rejects.toThrow(
    "authorization_denied",
  );
  expect(capabilities).toEqual([
    "drafts.revise",
    "drafts.revise",
    "drafts.approve",
    "drafts.revise",
    "drafts.approve",
    "work_session.submit_all",
    "work_session.submit_all",
  ]);
});
