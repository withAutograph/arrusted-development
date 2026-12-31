// @vitest-environment node
// Owned-PostgreSQL acceptance for the work-session tool core and the platform
// agent context, over test-owned generated apps with and without a declared
// authorization policy. Never uses a configured application database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, test } from "vitest";
import { createPostgresDataContext } from "@autograph/generated-app-runtime/postgres";
import { createDataClient, readWorkCreations } from "@autograph/generated-app-runtime/data";
import { workSessionEventsResponse } from "../../canvas-host/work-session-events";
import { createWorkSessionToolCore } from "../index";
import { importRecords } from "../import/integrations";
import { applyRecordImport, previewMappedImport } from "../import/server";
import { createWorkSessionMcpHandler } from "../mcp";
import {
  agent,
  human,
  install,
  runtimeOf,
  startPostgres,
  stopPostgres,
  type InstalledApp,
} from "./postgres-fixture";

async function exercise(app: InstalledApp) {
  const people = human(app);
  const data = createDataClient(app.definition, people) as unknown as Record<
    string,
    {
      create(values: unknown, options: unknown): Promise<unknown>;
      list(input: unknown): Promise<{ id: string }[]>;
    }
  > & { workSessions: ReturnType<typeof createDataClient>["workSessions"] };
  await data.item!.create(
    { owner: "person", score: "10", phase: "draft" },
    { effectiveStart: "2026-01-01", idempotencyKey: `${app.app}-seed-1` },
  );
  await data.item!.create(
    { owner: "person", score: "20", phase: "draft" },
    { effectiveStart: "2026-01-01", idempotencyKey: `${app.app}-seed-2` },
  );
  const [first, second] = (
    await data.item!.list({
      asOf: "2026-01-01",
      orderBy: [{ field: "score", direction: "asc" }],
      select: ["id", "score"],
    })
  ).map((row) => row.id);
  const sessionId = randomUUID();
  await data.workSessions.request({
    operation: "create",
    session_id: sessionId,
    expected_revision: 0,
    request_id: "create",
    title: "Plan",
    as_of: "2026-01-01",
  });

  const handle = await agent(app);
  try {
    const core = createWorkSessionToolCore(app.definition);
    const turn: string = randomUUID();
    const call = (callId: string, turnId: string = turn) => ({
      context: handle.contextForTurn(turnId),
      conversationId: "conversation",
      callId,
    });
    const ok = async (
      tool: string,
      args: Record<string, unknown>,
      callId: string,
      turnId?: string,
    ) => {
      const result = await core.call(tool, args, call(callId, turnId ?? turn));
      assert.equal(result.ok, true, `${app.app} ${tool}: ${JSON.stringify(result)}`);
      return (result as { data: Record<string, unknown> }).data;
    };

    const sessions = (await ok("list_sessions", {}, "list")) as unknown as { session_id: string }[];
    assert.deepEqual(
      sessions.map((session) => session.session_id),
      [sessionId],
    );
    const described = await ok("describe_workspace", { session_id: sessionId }, "describe");
    assert.equal((described.session as { revision: number }).revision, 1);

    // An open canvas hears the agent's new revision on its event stream.
    const closeEvents = new AbortController();
    const events = await workSessionEventsResponse({
      context: people,
      schemaVersion: app.definition.schemaVersion,
      runtime: runtimeOf(app),
      sessionId,
      signal: closeEvents.signal,
    });
    const reader = events.body!.getReader();
    const revisions: string[] = [];
    const nextRevision = async () => {
      let text = "";
      while (!text.includes("\n\n")) text += new TextDecoder().decode((await reader.read()).value);
      revisions.push(/data: (\d+)/.exec(text)![1]!);
    };
    await nextRevision();

    // Staging stamps the turn and takes no revision: it is last-write-wins.
    const stage = {
      session_id: sessionId,
      changes: [{ model: "Item", record_id: first, column: "Score", value: "15" }],
    };
    const staged = await ok("stage_changes", stage, "stage");
    assert.equal(staged.revision, 2);
    assert.equal((staged.entries as { turn_id: string }[])[0]!.turn_id, turn);
    await nextRevision();
    assert.deepEqual(revisions, ["1", "2"]);
    closeEvents.abort();
    // A human's write and a retried agent write both land, last one wins,
    // with no revision conflict.
    await data.workSessions.request({
      operation: "stage",
      session_id: sessionId,
      changes: [
        {
          model_id: "item",
          record_id: first!,
          field_id: "score",
          value: { type: "number", value: "16" },
        },
      ],
    });
    const retried = await ok("stage_changes", stage, "stage");
    assert.equal(retried.revision, 4);
    assert.equal((retried.entries as { value: string }[])[0]!.value, "15");

    const found = await ok(
      "find_records",
      {
        session_id: sessionId,
        model: "Item",
        columns: ["Score"],
        where: [{ column: "Phase", op: "eq", value: "Draft" }],
      },
      "find",
    );
    assert.deepEqual(
      (found.records as { values: { Score: string } }[]).map((row) => row.values.Score).toSorted(),
      ["15", "20"],
    );
    const summed = await ok(
      "aggregate",
      { session_id: sessionId, model: "Item", metrics: [{ fn: "sum", column: "Score" }] },
      "sum",
    );
    assert.deepEqual((summed.total as { metrics: string[] }).metrics, ["35"]);

    // Threads, proposals and rules with minted ids.
    const opened = await ok(
      "open_thread",
      { session_id: sessionId, expected_revision: 4, anchor: { model: "Item", record_id: first } },
      "thread",
    );
    const threadId = opened.thread_id as string;
    await ok(
      "reply",
      {
        session_id: sessionId,
        expected_revision: 5,
        thread_id: threadId,
        message: "Raising the lower score",
      },
      "reply",
    );
    await ok(
      "propose_changes",
      {
        session_id: sessionId,
        expected_revision: 6,
        thread_id: threadId,
        changes: [{ model: "Item", record_id: second, column: "Phase", value: "Done" }],
      },
      "propose",
    );
    await ok(
      "dismiss_proposal",
      { session_id: sessionId, expected_revision: 7, thread_id: threadId },
      "dismiss",
    );
    const ruleTurn = randomUUID();
    const rule = await ok(
      "create_rule",
      {
        session_id: sessionId,
        expected_revision: 8,
        model: "Item",
        column: "Score",
        value: {
          type: "multiply",
          left: { type: "field", field: "Score" },
          right: { type: "parameter", parameter: "factor" },
        },
        condition: {
          type: "compare",
          op: "gte",
          left: { type: "field", field: "Score" },
          right: { type: "literal", value: { type: "number", value: "20" } },
        },
        parameters: { factor: { type: "number", value: "2" } },
      },
      "rule",
      ruleTurn,
    );
    const ruleId = rule.rule_id as string;
    assert.deepEqual(
      (rule.entries as { record_id: string; value: string; turn_id: string }[]).map((e) => [
        e.record_id,
        e.value,
        e.turn_id,
      ]),
      [[second, "40", ruleTurn]],
    );
    await ok(
      "set_rule_parameters",
      {
        session_id: sessionId,
        expected_revision: 9,
        rule_id: ruleId,
        parameters: { factor: { type: "number", value: "3" } },
      },
      "reparam",
      ruleTurn,
    );
    const page = await ok("read_entries", { session_id: sessionId, turn_id: ruleTurn }, "entries");
    assert.deepEqual(
      (page.entries as { value: string }[]).map((e) => e.value),
      ["60"],
    );
    await ok(
      "remove_rule",
      { session_id: sessionId, expected_revision: 10, rule_id: ruleId },
      "remove-rule",
    );
    // Revert the first turn, then stage again and discard everything mine.
    const reverted = await ok("revert_turn", { session_id: sessionId, turn_id: turn }, "revert");
    // The turn's entry held the human's 16 it replaced: reverting gives it back.
    assert.equal((reverted.removed as unknown[]).length, 0);
    assert.deepEqual(
      (reverted.entries as { value: string }[]).map((e) => e.value),
      ["16"],
    );
    await ok(
      "stage_changes",
      {
        session_id: sessionId,
        changes: [{ model: "Item", record_id: second, column: "Phase", value: "Done" }],
      },
      "restage",
    );
    await ok(
      "unstage",
      {
        session_id: sessionId,
        model: "Item",
        record_id: second,
        column: "Phase",
      },
      "unstage",
    );
    await ok(
      "stage_changes",
      {
        session_id: sessionId,
        changes: [{ model: "Item", record_id: second, column: "Score", value: "25" }],
      },
      "restage-2",
    );
    const history = await ok("record_history", { model: "Item", record_id: first }, "history");
    assert.ok(Array.isArray(history));
    assert.deepEqual(
      (
        (await ok("field_options", { model: "Item", column: "Phase" }, "options")).options as {
          label: string;
        }[]
      ).map((o) => o.label),
      ["Draft", "Done"],
    );

    // The agent arranges the canvas: the kernel takes a layout-only update from it.
    const added = await ok(
      "add_unit",
      { session_id: sessionId, kind: "chart", model: "Item", group_by: "Phase" },
      "add-unit",
    );
    assert.equal(added.revision, 16);
    const moved = await ok(
      "move_unit",
      { session_id: sessionId, unit_id: added.unit_id, x: 900 },
      "move-unit",
    );
    assert.equal(moved.x, 900);
    const arranged = await ok("describe_workspace", { session_id: sessionId }, "arranged");
    assert.deepEqual(
      (arranged.units as { unit_id: string; group_by: string; x: number }[]).map((unit) => [
        unit.unit_id,
        unit.group_by,
        unit.x,
      ]),
      [[added.unit_id, "Phase", 900]],
    );
    await ok("remove_unit", { session_id: sessionId, unit_id: added.unit_id }, "remove-unit");
    assert.deepEqual(
      (await ok("describe_workspace", { session_id: sessionId }, "cleared")).units,
      [],
    );

    // The agent context refuses what is outside its list, and the kernel refuses
    // canonical writes from the marked context on every app.
    const context = handle.contextForTurn(randomUUID());
    await assert.rejects(context.authorize("item.create"), /authorization_denied/u);
    await assert.rejects(context.authorize("work_session.save"), /authorization_denied/u);
    await assert.rejects(context.authorize("work_session.get"), /authorization_denied/u);
    await assert.rejects(
      context.transaction((session) =>
        session.call("kernel_apply_change_set", {
          source_kind: "agent",
          mode: "mainline",
          idempotency_key: randomUUID(),
          writes: [
            {
              model_id: "item",
              record_key: { type: "record_id", value: first },
              effective_start: "2026-01-01",
              values: { score: { type: "number", value: "99" } },
            },
          ],
        }),
      ),
      /Agent context cannot write canonical data/u,
    );
    // A staging connection has no instruction to approve this draft.
    await assert.rejects(
      context.transaction((session) =>
        session.call("kernel_approve_draft_change_set", { change_set_id: 1 }),
      ),
      /Approval requires direction for this draft/u,
    );
    await assert.rejects(
      context.transaction((session) =>
        session.call("kernel_work_session", {
          operation: "save",
          schema_version: app.definition.schemaVersion,
          session_id: sessionId,
          expected_revision: 15,
          request_id: "agent-save",
        }),
      ),
      (error: unknown) =>
        (error as { envelope?: { code?: string; details?: { message?: string }[] } }).envelope
          ?.details?.[0]?.message === "operation requires a human",
    );

    // One MCP round trip over Streamable HTTP for the same verified agent.
    const mcp = createWorkSessionMcpHandler({
      definition: app.definition,
      conversationId: "mcp",
      contextForTurn: handle.contextForTurn,
    });
    const client = new Client({ name: "acceptance", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
        fetch: (target, init) => mcp.fetch(new Request(target, init)),
      }),
    );
    try {
      const result = await client.callTool({
        name: "read_entries",
        arguments: { session_id: sessionId, source: "agent" },
      });
      assert.notEqual(result.isError, true);
      const text = (result.content as { text: string }[])[0]!.text;
      assert.deepEqual(
        (JSON.parse(text).entries as { value: string }[]).map((e) => e.value),
        ["25"],
      );
    } finally {
      await client.close();
      await mcp.close();
    }

    // The agent changes a human's staged edit with a rule note; the human's
    // value stays for Restore.
    await data.workSessions.request({
      operation: "stage",
      session_id: sessionId,
      changes: [
        {
          model_id: "item",
          record_id: first!,
          field_id: "score",
          value: { type: "number", value: "11" },
        },
      ],
    });
    const replaced = await ok(
      "stage_changes",
      {
        session_id: sessionId,
        changes: [{ model: "Item", record_id: first, column: "Score", value: "12" }],
        rule: { description: "Raise to the floor" },
      },
      "over-human",
    );
    assert.deepEqual(
      (replaced.entries as { value: string; rule_note: string; replaced: { value: string } }[]).map(
        (e) => [e.value, e.rule_note, e.replaced.value],
      ),
      [["12", "Raise to the floor", "11"]],
    );
    // It resolves a thread, moves the as-of date and edits a note unit.
    const second_thread = await ok(
      "open_thread",
      { session_id: sessionId, expected_revision: 20 },
      "thread-2",
    );
    await ok(
      "resolve_thread",
      { session_id: sessionId, expected_revision: 21, thread_id: second_thread.thread_id },
      "resolve",
    );
    await ok("set_as_of", { session_id: sessionId, as_of: "2026-01-02" }, "as-of");
    const note = await ok(
      "add_unit",
      { session_id: sessionId, kind: "note", text: "Check the floor" },
      "note",
    );
    const edited = await ok(
      "update_unit",
      { session_id: sessionId, unit_id: note.unit_id, text: "Floor checked" },
      "note-edit",
    );
    assert.equal(edited.text, "Floor checked");
    const moved_on = await ok("describe_workspace", { session_id: sessionId }, "described");
    const header = moved_on.session as { as_of: string; revision: number };
    assert.equal(header.as_of, "2026-01-02");
    assert.equal(header.revision, 25);
  } finally {
    await handle.close();
  }

  // The human reviews and Saves: Save always writes a draft (including under a
  // declared policy); published data stays as it was until an approver
  // approves the draft.
  const saved = await data.workSessions.request({
    operation: "save",
    session_id: sessionId,
    expected_revision: 25,
    request_id: "save",
  });
  assert.notEqual(saved.change_set, null);
  assert.equal("mode" in saved, false);
  const after = await data.item!.list({
    asOf: "2026-01-02",
    orderBy: [{ field: "score", direction: "asc" }],
    select: ["id", "score"],
  });
  assert.deepEqual(
    after.map((row) => (row as unknown as { score: string }).score),
    ["10", "20"],
  );
}

/**
 * An agent never removes a human's staged edit: unstaging it is refused, and
 * staging the saved value over it keeps an agent entry with the human's value
 * as `replaced`, so the person can Restore it.
 */
async function agentKeepsHumanEdit(app: InstalledApp) {
  const people = human(app);
  const data = createDataClient(app.definition, people) as unknown as Record<
    string,
    {
      create(values: unknown, options: unknown): Promise<unknown>;
      update(target: unknown, values: unknown, options: unknown): Promise<unknown>;
      list(input: unknown): Promise<{ id: string }[]>;
    }
  > & { workSessions: ReturnType<typeof createDataClient>["workSessions"] };
  await data.item!.create(
    { owner: "person", score: "10", phase: "draft" },
    { effectiveStart: "2026-01-01", idempotencyKey: `${app.app}-cleared-seed` },
  );
  const [record] = (await data.item!.list({ asOf: "2026-01-01", select: ["id"] })).map(
    (row) => row.id,
  );
  const sessionId = randomUUID();
  await data.workSessions.request({
    operation: "create",
    session_id: sessionId,
    expected_revision: 0,
    request_id: "create",
    title: "Cleared",
    as_of: "2026-01-01",
  });
  await data.workSessions.request({
    operation: "stage",
    session_id: sessionId,
    changes: [
      {
        model_id: "item",
        record_id: record!,
        field_id: "score",
        value: { type: "number", value: "12" },
      },
    ],
  });
  const handle = await agent(app);
  try {
    const core = createWorkSessionToolCore(app.definition);
    const turn = randomUUID();
    const ok = async (tool: string, args: Record<string, unknown>, callId: string) => {
      const result = await core.call(tool, args, {
        context: handle.contextForTurn(turn),
        conversationId: "cleared",
        callId,
      });
      assert.equal(result.ok, true, `${app.app} ${tool}: ${JSON.stringify(result)}`);
      return (result as { data: Record<string, unknown> }).data;
    };
    const target = { model: "Item", record_id: record, column: "Score" };
    // An agent may not unstage the person's edit.
    const refused = await core.call(
      "unstage",
      { session_id: sessionId, ...target },
      { context: handle.contextForTurn(turn), conversationId: "cleared", callId: "clear" },
    );
    assert.equal(refused.ok, false);
    assert.equal(
      (refused as { error: { code: string } }).error.code,
      "authorization_denied",
      JSON.stringify(refused),
    );
    // Staging the saved value over it keeps the person's value for Restore.
    const staged = await ok(
      "stage_changes",
      { session_id: sessionId, changes: [{ ...target, value: "10" }] },
      "back",
    );
    assert.deepEqual(staged.removed, []);
    const [entry] = staged.entries as {
      value: string;
      author_kind: string;
      replaced?: { value: string; author_kind: string };
    }[];
    assert.equal(entry!.author_kind, "agent");
    assert.equal(entry!.value, "10");
    assert.deepEqual(entry!.replaced, { value: "12", author_kind: "human" });
    const page = await ok("read_entries", { session_id: sessionId }, "read");
    assert.equal((page.entries as unknown[]).length, 1);
  } finally {
    await handle.close();
  }
}

/**
 * The agent starts a session for the person over MCP (like `git checkout -b`):
 * it is the person's, one grid per model, arranged; the agent goes
 * on to build the canvas, and Save stays the person's.
 */
async function agentStartsSession(app: InstalledApp) {
  const data = createDataClient(app.definition, human(app));
  const handle = await agent(app);
  const mcp = createWorkSessionMcpHandler({
    definition: app.definition,
    conversationId: "start",
    contextForTurn: handle.contextForTurn,
  });
  const client = new Client({ name: "acceptance", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (target, init) => mcp.fetch(new Request(target, init)),
    }),
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    assert.notEqual(result.isError, true, `${name}: ${text}`);
    return { result, text };
  };
  try {
    const { result, text } = await call("create_session", {
      title: "Agent canvas",
      as_of: "2026-03-01",
    });
    const sessionId = (result.structuredContent as { session_id: string }).session_id;
    assert.match(text, /Started "Agent canvas" \(session [0-9a-f-]{36}\), as of 2026-03-01\./u);
    // The person owns it and reads it: one grid per model, arranged; no app layout.
    const [listed] = await data.workSessions.request({ operation: "list" });
    assert.equal(listed!.id, sessionId);
    assert.equal(listed!.owner_id, "person");
    assert.deepEqual(listed!.scope, { models: ["item"] });
    const layout = listed!.layout as {
      mode: string;
      units: { kind: string; x: number; y: number; w: number }[];
    };
    assert.equal(layout.mode, "grid");
    assert.deepEqual(
      layout.units.map((unit) => [unit.kind, unit.x, unit.y, unit.w]),
      [["grid", 80, 24, 1560]],
    );
    // A retried call (same JSON-RPC id is not reachable here; same core call id is) replays.
    const core = createWorkSessionToolCore(app.definition);
    const again = { context: handle.contextForTurn(randomUUID()), conversationId: "c", callId: 7 };
    const first = await core.call("create_session", { title: "Twice" }, again);
    const second = await core.call("create_session", { title: "Twice" }, again);
    assert.deepEqual(second, first);
    // The agent builds the canvas, then tidies it.
    await call("add_unit", {
      session_id: sessionId,
      kind: "chart",
      model: "Item",
      group_by: "Phase",
    });
    await call("add_unit", { session_id: sessionId, kind: "note", text: "Read me" });
    const arranged = JSON.parse(
      (await call("arrange_layout", { session_id: sessionId, mode: "auto" })).text,
    ) as { mode: string; units: { kind: string; y: number; span: number }[] };
    assert.equal(arranged.mode, "grid");
    assert.deepEqual(
      arranged.units.map((unit) => [unit.kind, unit.span]),
      [
        ["grid", 12],
        ["chart", 6],
        ["note", 6],
      ],
    );
    assert.equal(arranged.units[1]!.y, arranged.units[2]!.y);
    // Save stays the person's.
    const work = createDataClient(app.definition, handle.contextForTurn(randomUUID())).workSessions;
    await assert.rejects(
      work.request({
        operation: "save",
        session_id: sessionId,
        expected_revision: 3,
        request_id: "agent-save",
      }),
      /authorization_denied|does not allow/u,
    );
  } finally {
    await client.close();
    await mcp.close();
    await handle.close();
  }
}

// Needs PostgreSQL binaries and the schema compiler; `mise run test:work-session-tools` runs it.
describe.skipIf(process.env.WORK_SESSION_TOOLS_POSTGRES !== "1")(
  "work-session tools over PostgreSQL",
  () => {
    beforeAll(startPostgres, 120_000);
    afterAll(stopPostgres, 120_000);
    test.each([
      ["tools-policy", true],
      ["tools-open", false],
    ] as const)(
      "%s: each tool, retries, conflicts, the agent context and a human Save",
      async (app, policy) => {
        await exercise(await install(app, policy));
      },
      600_000,
    );
    test("an instructed connection approves only its target and a read-only client recovers the outcome", async () => {
      const app = await install("tools-receipts", true);
      const connect = (readOnly: boolean, approveDraftId?: number) =>
        createDataClient(
          app.definition,
          createPostgresDataContext({
            pool: app.runtime,
            appId: app.app,
            customerId: "tenant",
            actorId: "person",
            actorBinding: { role: "editor", fenceGeneration: 1 },
            sourceKind: "agent",
            agent: {
              turnId: randomUUID(),
              grantId: "verified-connection",
              canSubmitDraft: true,
              ...(approveDraftId === undefined ? {} : { approveDraftId }),
            },
            readOnly,
            authorize: async () => {},
            verifyRelease: () => {},
          }),
        );
      const session_id = randomUUID();
      const writer = connect(false).workSessions;
      await writer.request({
        operation: "create",
        session_id,
        title: "Receipts",
        as_of: "2026-01-01",
        request_id: "new",
        expected_revision: 0,
      });
      await writer.request({
        operation: "stage_create",
        session_id,
        model_id: "item",
        record_id: randomUUID(),
        values: { owner: { type: "text", value: "person" } },
        request_id: "item",
        expected_revision: 1,
      });
      const key = { session_id, request_id: "submit" };
      const submit = { operation: "submit_draft", ...key, expected_revision: 2 } as const;
      const receipt = await writer.request(submit);
      const reader = connect(true).workSessions;
      await assert.rejects(reader.request(submit), /Read-only data context/);
      const outcome = await reader.request({ operation: "submission_outcome", ...key });
      assert.equal(outcome.change_set_id, receipt.change_set_id);
      assert.equal(outcome.status, "draft");
      assert.equal(outcome.submitted_revision, receipt.submitted_revision);
      const id = receipt.change_set_id;
      await assert.rejects(
        connect(false).drafts.approve(id),
        /authorization_denied|Approval requires direction/,
      );
      await assert.rejects(
        connect(false, id + 1).drafts.approve(id),
        /authorization_denied|Approval requires direction/,
      );
      await assert.rejects(connect(true, id).drafts.approve(id), /Read-only data context/);
      assert.equal((await connect(false, id).drafts.approve(id)).id, id);
      const approved = await reader.request({ operation: "submission_outcome", ...key });
      assert.equal(approved.decision_outcome, "approved");
    }, 600_000);
    test("the typed client can find, undo and save private creations", async () => {
      const app = await install("tools-creations", true);
      const context = human(app);
      const sessions = createDataClient(app.definition, context).workSessions;
      const session_id = randomUUID();
      const target = { session_id, model_id: "item", record_id: randomUUID() };
      const read = () => readWorkCreations(context, app.definition.schemaVersion, session_id);
      await sessions.request({
        operation: "create",
        session_id,
        title: "Working records",
        as_of: "2026-01-01",
        request_id: "start",
        expected_revision: 0,
      });
      const blank = await sessions.request({
        operation: "stage_create",
        ...target,
        values: {},
        request_id: "blank",
        expected_revision: 1,
      });
      const pending = await read();
      assert.equal(pending.revision, blank.revision);
      assert.deepEqual(
        pending.creations.map((c) => c.record_id),
        [target.record_id],
      );
      const undone = await sessions.request({
        operation: "unstage_create",
        ...target,
        request_id: "undo",
        expected_revision: blank.revision,
      });
      assert.deepEqual(await read(), { revision: undone.revision, creations: [] });
      const staged = await sessions.request({
        operation: "stage_create",
        ...target,
        values: { owner: { type: "text", value: "person" } },
        request_id: "filled",
        expected_revision: undone.revision,
      });
      const full = await sessions.request({ operation: "get", session_id });
      assert.equal(full.creations?.[0]?.record_id, target.record_id);
      assert.deepEqual(full.overlay[0]?.value, { type: "text", value: "person" });
      const saved = await sessions.request({
        operation: "save",
        session_id,
        request_id: "save",
        expected_revision: staged.revision,
        include_creations: true,
      });
      assert.ok(saved.change_set);
      const stored = await app.owner.query(
        "select owner from item_version where record_id = $1 and change_set_id = $2 and stage = 'draft'",
        [target.record_id, saved.change_set.id],
      );
      assert.deepEqual(stored.rows, [{ owner: "person" }]);
      assert.deepEqual(await read(), { revision: saved.revision, creations: [] });
    }, 120_000);

    test("an agent starts a session for the person and builds its canvas", async () => {
      await agentStartsSession(await install("tools-start", true));
    }, 600_000);
    test("an agent may not remove a human edit; staging mainline over it keeps it", async () => {
      await agentKeepsHumanEdit(await install("tools-cleared", false));
    }, 600_000);
    test("an additional data role changes the next human and MCP read", async () => {
      const app = await install(
        "tools-live-roles",
        ` authorization: {
          roles:[{id:"editor",label:"Editor"},{id:"score_reader",label:"Score reader"}]
          grants:[
            {role:"editor",model:"item",operations:["read","create"],read_fields:["$id","owner"],write_fields:["owner","score"],record:{kind:"all"}},
            {role:"score_reader",model:"item",operations:["read"],read_fields:["score"],record:{kind:"all"}},
          ]
        }`,
      );
      const bindScoreReader = async (active: boolean, fenceGeneration: number) => {
        const { rows } = await app.owner.query(
          "select kernel_bind_actor_membership($1::jsonb) result",
          [
            JSON.stringify({
              principal_name: app.runtimeRole,
              app_id: app.app,
              customer_id: "tenant",
              actor_id: "person",
              actor_kind: "human",
              role: "score_reader",
              active,
              fence_generation: fenceGeneration,
            }),
          ],
        );
        return rows[0].result;
      };
      const data = createDataClient(app.definition, human(app)) as unknown as {
        item: {
          create(values: unknown, options: unknown): Promise<unknown>;
          list(input: unknown): Promise<unknown[]>;
        };
        workSessions: ReturnType<typeof createDataClient>["workSessions"];
      };
      const asOf = "2026-01-01";
      const itemId = randomUUID();
      const sessionId = randomUUID();
      // Seed a real score before revoking the extra read permission.
      assert.equal((await bindScoreReader(true, 1)).ok, true);
      await data.item.create(
        { owner: "person", score: "10" },
        { id: itemId, effectiveStart: asOf, idempotencyKey: "seed-role-test" },
      );
      assert.equal((await bindScoreReader(false, 2)).ok, true);
      await data.workSessions.request({
        operation: "create",
        session_id: sessionId,
        expected_revision: 0,
        request_id: "create",
        title: "Role changes",
        as_of: asOf,
      });

      const handle = await agent(app);
      const mcp = createWorkSessionMcpHandler({
        definition: app.definition,
        conversationId: "mcp-live-roles",
        contextForTurn: handle.contextForTurn,
      });
      const client = new Client({ name: "acceptance", version: "1.0.0" });
      const humanRead = (select: string[]) => data.item.list({ asOf, select: ["id", ...select] });
      const agentRead = async (columns: string[]) => {
        const result = await client.callTool({
          name: "find_records",
          arguments: { model: "Item", session_id: sessionId, columns },
        });
        return {
          isError: result.isError,
          payload: JSON.parse((result.content as { text: string }[])[0]!.text),
        };
      };
      const assertDenied = async (field: string, column: string) => {
        await assert.rejects(
          humanRead(["owner", field]),
          (error: unknown) =>
            (error as { envelope?: { code?: string } }).envelope?.code === "authorization_denied",
        );
        const result = await agentRead(["Owner", column]);
        assert.equal(result.isError, true, JSON.stringify(result.payload));
        assert.equal(result.payload.code, "authorization_denied");
      };
      const assertReadable = async (includeScore: boolean) => {
        const humanFields = includeScore ? ["owner", "score"] : ["owner"];
        const agentColumns = includeScore ? ["Owner", "Score"] : ["Owner"];
        assert.deepEqual(await humanRead(humanFields), [
          { id: itemId, owner: "person", ...(includeScore ? { score: "10" } : {}) },
        ]);
        const result = await agentRead(agentColumns);
        assert.notEqual(result.isError, true, JSON.stringify(result.payload));
        assert.deepEqual(result.payload.records, [
          {
            record_id: itemId,
            values: { Owner: "person", ...(includeScore ? { Score: "10" } : {}) },
          },
        ]);
      };

      try {
        await client.connect(
          new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
            fetch: (target, init) => mcp.fetch(new Request(target, init)),
          }),
        );
        await assertDenied("score", "Score");
        await assertReadable(false);
        assert.equal((await bindScoreReader(true, 3)).ok, true);
        await assertReadable(true);
        await assertDenied("code", "Code");
        assert.equal((await bindScoreReader(false, 4)).ok, true);
        await assertDenied("score", "Score");
        await assertReadable(false);

        const stale = await bindScoreReader(true, 3);
        assert.equal(stale.ok, false, JSON.stringify(stale));
        assert.equal(stale.error.details[0].code, "stale_or_conflicting_generation");
        await assertDenied("score", "Score");
        await assertReadable(false);
        assert.equal((await bindScoreReader(true, 5)).ok, true);
        await assertReadable(true);
      } finally {
        await client.close();
        await mcp.close();
        await handle.close();
      }
    }, 600_000);
    test("record, aggregate and selection reads agree on pending drafts and persisted edits", async () => {
      const app = await install("tools-view", true);
      const context = human(app);
      const data = createDataClient(app.definition, context) as unknown as {
        item: { list(input: unknown): Promise<{ id: string; $version: string }[]> };
        workSessions: ReturnType<typeof createDataClient>["workSessions"];
      };
      const asOf = "2026-01-02";
      const sessionId = randomUUID();
      await applyRecordImport(app.definition, context, {
        model: "Item",
        asOf: "2026-01-01",
        requestId: randomUUID(),
        rows: [
          { values: { Owner: "Ada", Score: "10" } },
          { values: { Owner: "Grace", Score: "20" } },
        ],
      });
      const [ada, grace] = await data.item.list({
        asOf,
        select: ["id", "$version"],
        orderBy: [{ field: "score", direction: "asc" }],
      });
      await applyRecordImport(
        app.definition,
        context,
        {
          model: "Item",
          asOf,
          requestId: randomUUID(),
          rows: [
            { recordId: ada!.id, ifVersion: ada!.$version, values: { Score: "100" } },
            {
              recordId: grace!.id,
              ifVersion: grace!.$version,
              values: { Owner: "Grace from draft", Score: "25" },
            },
            { values: { Owner: "Linus", Score: "5" } },
          ],
        },
        { mode: "draft" },
      );
      await data.workSessions.request({
        operation: "create",
        session_id: sessionId,
        expected_revision: 0,
        request_id: randomUUID(),
        title: "Draft visibility",
        as_of: asOf,
      });
      const staged = await data.workSessions.request({
        operation: "stage",
        session_id: sessionId,
        changes: [
          {
            model_id: "item",
            record_id: ada!.id,
            field_id: "owner",
            value: { type: "text", value: "Ada from session" },
          },
          {
            model_id: "item",
            record_id: ada!.id,
            field_id: "score",
            value: { type: "number", value: "15" },
          },
        ],
      });
      await data.workSessions.request({
        operation: "presence",
        session_id: sessionId,
        selection: [
          { model_id: "item", record_id: grace!.id, field_id: "score" },
          { model_id: "item", record_id: randomUUID() },
          { model_id: "item", record_id: ada!.id },
          { model_id: "item", record_id: grace!.id, field_id: "owner" },
        ],
      });

      const handle = await agent(app);
      try {
        const core = createWorkSessionToolCore(app.definition);
        const call = (tool: string, args: Record<string, unknown>) =>
          core.call(tool, args, {
            context: handle.contextForTurn(randomUUID()),
            conversationId: "view-scope",
            callId: randomUUID(),
          });
        for (const includePendingDrafts of [undefined, true, false]) {
          const scope = {
            session_id: sessionId,
            ...(includePendingDrafts === undefined
              ? {}
              : { include_pending_drafts: includePendingDrafts }),
          };
          const include = includePendingDrafts ?? true;
          const view = {
            session_id: sessionId,
            as_of: asOf,
            include_pending_drafts: include,
            includes_persisted_session_edits: true,
          };
          const listInput = { ...scope, model: "Item", columns: ["Score"] };
          const found = await call("find_records", {
            ...listInput,
            order_by: [{ column: "Score", direction: "asc" }],
          });
          assert.equal(found.ok, true, JSON.stringify(found));
          const results = found.data as { view: unknown; records: { values: unknown }[] };
          assert.deepEqual(results.view, view);
          assert.deepEqual(
            results.records.map((row) => row.values),
            include
              ? [{ Score: "5" }, { Score: "15" }, { Score: "25" }]
              : [{ Score: "15" }, { Score: "20" }],
          );
          const denied = await call("find_records", {
            ...listInput,
            order_by: [{ column: "Code", direction: "asc" }],
          });
          assert.equal(denied.ok, false, JSON.stringify(denied));
          assert.equal(denied.error.code, "authorization_denied");

          const aggregate = await call("aggregate", {
            ...scope,
            model: "Item",
            metrics: [{ fn: "count" }, { fn: "sum", column: "Score" }],
          });
          assert.equal(aggregate.ok, true, JSON.stringify(aggregate));
          const totals = aggregate.data as { view: unknown; total: { metrics: string[] } };
          assert.deepEqual(totals.view, view);
          assert.deepEqual(totals.total.metrics, include ? ["3", "45"] : ["2", "35"]);

          const described = await call("describe_workspace", scope);
          assert.equal(described.ok, true, JSON.stringify(described));
          const workspace = described.data as { view: unknown; selection: { records: unknown[] } };
          assert.deepEqual(workspace.view, view);
          assert.deepEqual(workspace.selection.records, [
            {
              model: "Item",
              record_id: grace!.id,
              record: include ? "Grace from draft" : "Grace",
              columns: ["Score", "Owner"],
            },
            { model: "Item", record_id: ada!.id, record: "Ada from session" },
          ]);
        }

        // A custom report pins the discussion to a real record. The
        // person specifies the calculated metric and period in the question.
        const thread_id = randomUUID();
        const thread = { session_id: sessionId, thread_id };
        const opened = await data.workSessions.request({
          ...thread,
          operation: "thread_open",
          expected_revision: staged.revision,
          request_id: randomUUID(),
          anchor: { model_id: "item", record_id: ada!.id },
        });
        const message =
          "Share of total score on 2026-01-02, including drafts. Why did this change?";
        const asked = await data.workSessions.request({
          ...thread,
          operation: "thread_reply",
          expected_revision: opened.revision,
          request_id: randomUUID(),
          message,
        });
        const described = await call("describe_workspace", { session_id: sessionId });
        assert.equal(described.ok, true);
        const [question] = (
          described.data as {
            open_threads: { thread_id: string; anchor: unknown; messages: { message: string }[] }[];
          }
        ).open_threads;
        assert.equal(question!.thread_id, thread_id);
        assert.deepEqual(question!.anchor, { model: "Item", record_id: ada!.id });
        assert.equal(question!.messages[0]!.message, message);
        const reply = await call("reply", {
          ...thread,
          expected_revision: asked.revision,
          message: "The pending draft includes a third item.",
        });
        assert.equal(reply.ok, true, JSON.stringify(reply));
        const current = await data.workSessions.request({
          operation: "get",
          session_id: sessionId,
          overlay: false,
        });
        const messages = (current.threads[thread_id] as { messages: { author_kind: string }[] })
          .messages;
        assert.deepEqual(
          messages.map((m) => m.author_kind),
          ["human", "agent"],
        );
      } finally {
        await handle.close();
      }
    }, 600_000);
    test("previewMappedImport previews, saves, and replays idempotently over PostgreSQL", async () => {
      const app = await install("tools-import", false);
      const ctx = human(app);
      const previewResult = await previewMappedImport(app.definition, ctx, {
        mapping: {
          model: "item",
          columns: { Owner: "owner", Score: "score", Phase: "phase" },
        },
        rows: [
          { Owner: "Ada", Score: "15", Phase: "Draft" },
          { Owner: "Grace", Score: "25", Phase: "Done" },
        ],
        asOf: "2026-03-01",
        mode: "draft",
      });
      assert.equal(previewResult.ok, true);
      if (!previewResult.ok) return;
      assert.equal(previewResult.preview.count, 2);
      const saved = await applyRecordImport(app.definition, ctx, previewResult.preview.input, {
        mode: "draft",
        schemaRevisionId: previewResult.preview.schemaRevisionId,
      });
      assert.equal(saved.count, 2);
      // Replaying the frozen request with the same requestId is idempotent.
      const replayed = await applyRecordImport(app.definition, ctx, previewResult.preview.input, {
        mode: "draft",
        schemaRevisionId: previewResult.preview.schemaRevisionId,
      });
      assert.equal(replayed.changeSetId, saved.changeSetId);

      // importRecords commits cleanly and pauses on unmapped-column drift over live PostgreSQL.
      const syncReqId = randomUUID();
      const synced = await importRecords(app.definition, ctx, {
        table: "item",
        source: "external_sync",
        records: [{ Owner: "Linus", Score: "30", Phase: "Done" }],
        mapping: {
          model: "item",
          columns: { Owner: "owner", Score: "score", Phase: "phase" },
        },
        asOf: "2026-03-01",
        mode: "mainline",
        requestId: syncReqId,
      });
      assert.equal(synced.status, "imported");
      if (synced.status === "imported") {
        assert.equal(synced.count, 1);
        assert.equal(synced.requestId, syncReqId);
      }
      const drifted = await importRecords(app.definition, ctx, {
        table: "item",
        source: "external_sync",
        records: [{ Owner: "Linus", Score: "30", UnexpectedCol: "drift" }],
        mapping: {
          model: "item",
          columns: { Owner: "owner", Score: "score" },
        },
        asOf: "2026-03-01",
      });
      assert.equal(drifted.status, "needs_mapping");
      if (drifted.status === "needs_mapping") {
        assert.deepEqual(drifted.unmappedColumns, ["UnexpectedCol"]);
      }
    }, 600_000);
    test("deletion history uses the published predecessor and current grants", async () => {
      const app = await install(
        "tools-delete-history",
        `authorization: {
        roles: [{id:"editor",label:"Editor"}]
        grants: [
          {role:"editor",model:"item",operations:["read","create","update","delete"],read_fields:["$id","$version","owner","score"],write_fields:["owner","score"],record:{kind:"all"}},
          {role:"editor",model:"item",operations:["history"],read_fields:["score"],record:{kind:"actor_equals_field",field:"owner"}},
          {role:"editor",model:"task",operations:["read","create","delete"],read_fields:["$id","$version","project","score","links"],write_fields:["project","score","links"],record:{kind:"all"}},
          {role:"editor",model:"task",operations:["history"],read_fields:["score","links"],record:{kind:"member_of",field:"project",membership_model:"enrollment",membership_field:"project",actor_field:"user_id"}},
          {role:"editor",model:"enrollment",operations:["read","create","delete"],read_fields:["$id","$version","project","user_id"],write_fields:["project","user_id"],record:{kind:"all"}},
        ]
      }`,
        `{id:"task",label:"Task",kind:"entity",fields:[
        {id:"project",type:"relation",target_model:"item",label:"Project",required:true},
        {id:"score",type:"number",label:"Score"}],many_relations:[{id:"links",label:"Links",target_model:"item"}]},
        {id:"enrollment",label:"Enrollment",kind:"entity",fields:[
        {id:"project",type:"relation",target_model:"item",label:"Project",required:true},
        {id:"user_id",type:"text",label:"User",required:true}]}`,
      );
      const data = createDataClient(app.definition, human(app));
      const item = data.item!;
      // The fixture compiles these relation fields dynamically.
      type Linked = Omit<typeof item, "create"> & {
        create(
          values: {
            project: { type: "record_id"; value: string };
            links?: { type: "record_id"; value: string }[];
            userId?: string;
            score?: string;
          },
          options: { id: string; effectiveStart: string; idempotencyKey: string },
        ): Promise<unknown>;
      };
      const { task, enrollment } = data as unknown as { task: Linked; enrollment: Linked };
      const opts = (idempotencyKey: string, effectiveStart = "2025-01-01") => ({
        idempotencyKey,
        effectiveStart,
      });
      const id = randomUUID();
      await item.create({ owner: "person", score: "10" }, { id, ...opts("item") });
      const deletion = await item.delete(id, opts("delete", "2025-01-03"));
      const [entry] = await item.history({ id, limit: 1 });
      assert.equal(entry?.tombstones_record, true);
      assert.equal(entry?.value ?? null, null);
      assert.equal(entry?.actor_id ?? null, null);
      await data.drafts.revert(deletion.id, { idempotencyKey: "restore" });
      assert.equal(
        (await item.fieldHistory({ id, field: "score" })).origin?.change_set_id,
        (await item.history({ id }))[0]?.change_set_id,
      );
      // A later backfill cannot change who could see the deletion itself.
      await item.update(id, { owner: "other" }, opts("transfer", "2025-01-02"));
      assert.equal((await item.history({ id, limit: 1 }))[0]?.change_set_id, deletion.id);
      await assert.rejects(item.history({ id }), /not authorized/);
      await assert.rejects(item.fieldHistory({ id, field: "score" }), /not authorized/);

      const project = { type: "record_id" as const, value: id };
      const memberId = randomUUID();
      const taskId = randomUUID();
      await enrollment.create({ project, userId: "person" }, { id: memberId, ...opts("join") });
      await task.create(
        { project, score: "20", links: [project] },
        { id: taskId, ...opts("task") },
      );
      const removed = await task.delete(taskId, opts("remove-task", "2025-01-02"));
      await data.drafts.revert(removed.id, { idempotencyKey: "restore-task" });
      const links = (await task.history({ id: taskId })).filter((row) => row.field_id === "links");
      assert.deepEqual(links[0]?.value, { type: "relation_list", value: [project] });
      assert.equal(links[1]?.tombstones_record, true);
      assert.equal(links[1]?.value ?? null, null);
      assert.ok((await task.fieldHistory({ id: taskId, field: "score" })).origin);
      await enrollment.delete(memberId, opts("leave", "2025-01-03"));
      await assert.rejects(task.history({ id: taskId, limit: 1 }), /not authorized/);
      await assert.rejects(task.fieldHistory({ id: taskId, field: "score" }), /not authorized/);
      const other = randomUUID();
      await item.create({ owner: "person" }, { id: other, ...opts("second") });
      await item.delete(other, opts("one", "2025-01-02"));
      await item.delete(other, opts("two", "2025-01-03"));
      await assert.rejects(item.history({ id: other, limit: 1 }), /not authorized/);
    }, 120_000);
    test("record_history preserves same-day identity, deletion, restoration, reversals and withheld values over PostgreSQL", async () => {
      const policy = ` authorization: {
        roles:[{id:"editor",label:"Editor"}]
        grants:[
          {role:"editor",model:"item",operations:["read","create","update","delete"],read_fields:["$id","$version","owner","score","phase"],write_fields:["owner","score","phase"],record:{kind:"all"}},
          {role:"editor",model:"item",operations:["history"],read_fields:["owner","phase"],record:{kind:"all"}},
          {role:"editor",model:"item",operations:["history"],read_fields:["score"],record:{kind:"actor_equals_field",field:"owner"}}
        ]
      }`;
      const app = await install("tools-history", policy);
      const data = createDataClient(app.definition, human(app)) as unknown as {
        item: {
          create(values: unknown, options: Record<string, unknown>): Promise<{ id: number }>;
          update(
            target: unknown,
            values: unknown,
            options: Record<string, unknown>,
          ): Promise<{ id: number }>;
          delete(target: unknown, options: Record<string, unknown>): Promise<{ id: number }>;
        };
        drafts: ReturnType<typeof createDataClient>["drafts"];
      };
      const itemId = randomUUID();
      const cs1 = await data.item.create(
        { owner: "person", score: "10", phase: "draft" },
        {
          id: itemId,
          effectiveStart: "2026-01-01",
          idempotencyKey: "history-create",
          notes: "private author note",
          sourceRef: "private-source-ref",
        },
      );
      const cs2 = await data.item.update(
        itemId,
        { owner: "other", score: "20", phase: "done" },
        { effectiveStart: "2026-01-01", idempotencyKey: "history-same-day-update" },
      );
      const cs3 = await data.item.delete(itemId, {
        effectiveStart: "2026-01-02",
        idempotencyKey: "history-delete-restored",
      });
      const cs4 = await data.drafts.revert(cs3.id, { idempotencyKey: "history-revert-delete" });
      const cs5 = await data.item.update(
        itemId,
        { score: "30" },
        { effectiveStart: "2026-01-03", idempotencyKey: "history-update-reverted" },
      );
      const cs6 = await data.drafts.revert(cs5.id, { idempotencyKey: "history-revert-update" });
      const cs7 = await data.item.delete(itemId, {
        effectiveStart: "2026-01-04",
        idempotencyKey: "history-delete-active",
      });

      const handle = await agent(app);
      const mcp = createWorkSessionMcpHandler({
        definition: app.definition,
        conversationId: "mcp-history",
        contextForTurn: handle.contextForTurn,
      });
      const client = new Client({ name: "acceptance", version: "1.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
          fetch: (target, init) => mcp.fetch(new Request(target, init)),
        }),
      );
      try {
        type HistoryRow = {
          column: string;
          value: unknown;
          enum_value?: { option_id: string; event_label: string; current_label: string | null };
          effective_start: string;
          effective_end?: string | null;
          stage: string;
          change_set_id: number;
          version_id?: string;
          reverted_by?: number;
          tombstones_record?: boolean;
          untombstones_record?: boolean;
          actor_id?: string | null;
          source_kind: string;
          applied_at?: string;
          withheld?: boolean;
        };
        const core = createWorkSessionToolCore(app.definition);
        const coreResult = await core.call(
          "record_history",
          { model: "Item", record_id: itemId },
          {
            context: handle.contextForTurn(randomUUID()),
            conversationId: "history-core",
            callId: "history-all",
          },
        );
        assert.equal(coreResult.ok, true, JSON.stringify(coreResult));
        const rows = (coreResult as { ok: true; data: HistoryRow[] }).data;

        const mcpResult = await client.callTool({
          name: "record_history",
          arguments: { model: "Item", record_id: itemId },
        });
        assert.notEqual(mcpResult.isError, true, JSON.stringify(mcpResult.content));
        const mcpText = (mcpResult.content as { text: string }[])[0]!.text;
        assert.deepEqual(JSON.parse(mcpText), rows);
        assert.match(
          (mcpResult.content as { text: string }[])[1]!.text,
          /up to 50 recent snapshots/,
        );
        assert.equal(mcpText.includes("private author note"), false);
        assert.equal(mcpText.includes("private-source-ref"), false);

        const rowFor = (changeSetId: number, column: string) =>
          rows.find((row) => row.change_set_id === changeSetId && row.column === column);

        // Policy omits unreadable columns (Code) and withholds actor_id and notes.
        assert.equal(
          rows.some((row) => row.column === "Code"),
          false,
        );
        for (const row of rows) {
          assert.equal(row.actor_id, null);
          assert.equal("notes" in row, false);
          assert.equal("source_ref" in row, false);
          assert.equal(typeof row.version_id, "string");
          assert.equal(typeof row.applied_at, "string");
        }

        // Same-day snapshots keep distinct version_id and change_set_id, plus enum labels.
        const cs1Phase = rowFor(cs1.id, "Phase")!;
        const cs2Phase = rowFor(cs2.id, "Phase")!;
        assert.equal(cs1Phase.effective_start, "2026-01-01");
        assert.equal(cs2Phase.effective_start, "2026-01-01");
        assert.notEqual(cs1Phase.version_id, cs2Phase.version_id);
        assert.equal(cs1Phase.value, "Draft");
        assert.deepEqual(cs1Phase.enum_value, {
          option_id: "draft",
          event_label: "Draft",
          current_label: "Draft",
        });
        assert.equal(cs2Phase.value, "Done");
        assert.deepEqual(cs2Phase.enum_value, {
          option_id: "done",
          event_label: "Done",
          current_label: "Done",
        });

        // Owner-conditioned grant reads Score on cs1 (owner="person") and withholds it on cs2 (owner="other").
        const cs1Score = rowFor(cs1.id, "Score")!;
        const cs2Score = rowFor(cs2.id, "Score")!;
        assert.equal(cs1Score.value, "10");
        assert.equal(cs1Score.withheld, undefined);
        assert.equal("enum_value" in cs1Score, false);
        assert.equal(cs2Score.value, null);
        assert.equal(cs2Score.withheld, true);
        assert.equal("enum_value" in cs2Score, false);

        // Deletion restored by reverting the tombstone carries tombstones_record, stage="reverted", reverted_by.
        const restoredDelete = rowFor(cs3.id, "Owner")!;
        assert.equal(restoredDelete.tombstones_record, true);
        assert.equal(restoredDelete.stage, "reverted");
        assert.equal(restoredDelete.reverted_by, cs4.id);
        assert.equal(restoredDelete.value, null);

        // Ordinary reverted edit carries stage="reverted" and reverted_by without tombstone flags.
        const revertedEdit = rowFor(cs5.id, "Owner")!;
        assert.equal(revertedEdit.stage, "reverted");
        assert.equal(revertedEdit.reverted_by, cs6.id);
        assert.equal(revertedEdit.tombstones_record, undefined);
        assert.equal(revertedEdit.untombstones_record, undefined);

        // Active deletion carries tombstones_record and stage="mainline" without reverted_by.
        const activeDelete = rowFor(cs7.id, "Owner")!;
        assert.equal(activeDelete.tombstones_record, true);
        assert.equal(activeDelete.stage, "mainline");
        assert.equal(activeDelete.reverted_by, undefined);

        // A limited window returns the latest snapshots without inferring creation on its first visible row.
        const windowed = await core.call(
          "record_history",
          { model: "Item", record_id: itemId, limit: 2 },
          {
            context: handle.contextForTurn(randomUUID()),
            conversationId: "history-core",
            callId: "history-window",
          },
        );
        assert.equal(windowed.ok, true, JSON.stringify(windowed));
        const windowedRows = (windowed as { ok: true; data: HistoryRow[] }).data;
        assert.deepEqual(
          [...new Set(windowedRows.map((row) => row.change_set_id))],
          [cs5.id, cs7.id],
        );
      } finally {
        await client.close();
        await mcp.close();
        await handle.close();
      }
    }, 600_000);
  },
);
