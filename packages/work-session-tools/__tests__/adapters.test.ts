import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, test, vi } from "vitest";
import { createWorkSessionChatTools, workSessionToolLabels } from "../chat";
import { workSessionRequestId, workSessionToolSpecs } from "../core";
import {
  CANVAS_RESOURCE_URI,
  createWorkSessionMcpHandler,
  mcpConversationId,
  type InstructedAction,
} from "../mcp";
import { KernelFailure } from "../../kernel-client/postgres";
import {
  definition,
  deletion,
  entry,
  fakeContext,
  header,
  otherRecordId,
  recordId,
  sessionId,
} from "./fixture";

test("MCP: a verified agent lists and calls the tools over Streamable HTTP", async () => {
  const h = fakeContext(({ input }) =>
    input.operation === "stage"
      ? { revision: 4, entries: [], removed: [] }
      : input.operation === "thread_resolve"
        ? { revision: 5 }
        : header,
  );
  const turns: string[] = [];
  const handler = createWorkSessionMcpHandler({
    definition,
    conversationId: "mcp-connection",
    contextForTurn: (turnId) => {
      turns.push(turnId);
      return h.context;
    },
  });
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  try {
    expect(client.getInstructions()).not.toMatch(
      /open_canvas|open_importer|revise_draft|publish_staged/,
    );
    expect(client.getInstructions()).toContain("web Canvas");
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(
      workSessionToolSpecs
        .filter((spec) => spec.id !== "submit_draft" && spec.id !== "submission_outcome")
        .map((spec) => spec.id),
    );
    const create = tools.find((tool) => tool.name === "create_session");
    await expect(
      client.callTool({
        name: "revise_draft",
        arguments: { change_set_id: 17, request_key: "revision-17", corrections: [] },
      }),
    ).rejects.toThrow("Tool revise_draft not found");
    expect(turns).toEqual([]);
    expect(create?.inputSchema.properties).toBeDefined();
    expect(create?.inputSchema.properties).not.toHaveProperty("request_key");
    expect(tools.find((tool) => tool.name === "list_sessions")?.annotations?.readOnlyHint).toBe(
      true,
    );
    const readDeletions = tools.find((tool) => tool.name === "read_deletions")!;
    expect(readDeletions.annotations?.readOnlyHint).toBe(true);
    expect(readDeletions.inputSchema.required).toEqual(["session_id"]);
    expect(Object.keys(readDeletions.inputSchema.properties ?? {})).toEqual(["session_id"]);
    for (const name of ["stage_delete", "unstage_delete"]) {
      const tool = tools.find((tool) => tool.name === name)!;
      const required = ["expected_revision", "model", "record_id", "session_id"];
      expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
      expect(tool.inputSchema.required?.toSorted()).toEqual(required);
      expect(Object.keys(tool.inputSchema.properties ?? {}).toSorted()).toEqual(
        name === "stage_delete" ? [...required, "note"].toSorted() : required,
      );
    }
    const readCreations = tools.find((tool) => tool.name === "read_creations")!;
    expect(readCreations.annotations?.readOnlyHint).toBe(true);
    expect(readCreations.inputSchema.required).toEqual(["session_id"]);
    const stageCreate = tools.find((tool) => tool.name === "stage_create")!;
    expect(stageCreate.annotations?.readOnlyHint).toBe(false);
    expect(stageCreate.inputSchema.required?.toSorted()).toEqual([
      "expected_revision",
      "model",
      "session_id",
      "values",
    ]);
    expect(stageCreate.inputSchema.properties).not.toHaveProperty("record_id");
    const undoCreation = tools.find((tool) => tool.name === "unstage_create")!;
    expect(undoCreation.annotations?.readOnlyHint).toBe(false);
    expect(undoCreation.inputSchema.required?.toSorted()).toEqual([
      "expected_revision",
      "model",
      "record_id",
      "session_id",
    ]);
    for (const name of ["describe_workspace", "find_records", "aggregate"]) {
      const tool = tools.find((tool) => tool.name === name)!;
      expect(tool.description).toContain("pending drafts");
      expect(tool.description).toContain("default");
      expect(tool.inputSchema.properties?.include_pending_drafts).toMatchObject({
        type: "boolean",
        description: expect.stringContaining("Show drafts"),
      });
      expect(tool.inputSchema.required).not.toContain("include_pending_drafts");
    }
    const described = await client.callTool({
      name: "describe_workspace",
      arguments: { session_id: sessionId, include_pending_drafts: false },
    });
    expect(described.isError).toBeFalsy();
    const text = (described.content as { type: string; text: string }[])[0]!.text;
    expect(JSON.parse(text)).toMatchObject({
      session: { session_id: sessionId, revision: 3 },
      view: { include_pending_drafts: false },
    });
    const staged = await client.callTool({
      name: "stage_changes",
      arguments: {
        session_id: sessionId,
        changes: [{ model: "Item", record_id: recordId, column: "Score", value: "4" }],
      },
    });
    expect(staged.isError).toBeFalsy();
    const failed = await client.callTool({
      name: "stage_changes",
      arguments: {
        session_id: sessionId,
        changes: [{ model: "Item", record_id: recordId, column: "Salary", value: "4" }],
      },
    });
    expect(failed.isError).toBe(true);
    const resolved = await client.callTool({
      name: "resolve_thread",
      arguments: { session_id: sessionId, expected_revision: 4, thread_id: "t" },
    });
    expect(resolved.isError).toBeFalsy();
    // One turn per tool call, each a fresh UUID.
    expect(turns).toHaveLength(4);
    expect(new Set(turns).size).toBe(4);
    // Staging is last-write-wins: no request id.
    expect(h.calls.find((call) => call.input.operation === "stage")!.input).not.toHaveProperty(
      "request_id",
    );
    const stage = h.calls.find((call) => call.input.operation === "thread_resolve")!;
    expect(String(stage.input.request_id)).toMatch(/^agent:/u);
    // The client numbers its JSON-RPC ids; the request ID derives from the
    // numeric id, never its string form.
    const ids = Array.from({ length: 50 }, (_, id) => id);
    const numeric = ids.find(
      (id) =>
        workSessionRequestId(
          mcpConversationId("mcp-connection", undefined),
          id,
          "resolve_thread",
        ) === stage.input.request_id,
    );
    expect(numeric).toBeDefined();
    expect(stage.input.request_id).not.toBe(
      workSessionRequestId(
        mcpConversationId("mcp-connection", undefined),
        String(numeric),
        "resolve_thread",
      ),
    );
  } finally {
    await client.close();
    await handler.close();
  }
});

test("chat: tools run the same core with the turn's context and the call id", async () => {
  const h = fakeContext(() => ({ revision: 4, entries: [], removed: [] }));
  const tools = createWorkSessionChatTools({
    definition,
    conversationId: "chat-thread",
    context: h.context,
  });
  expect(tools.map((tool) => tool.definition.id)).toEqual(
    workSessionToolSpecs
      .filter((spec) => spec.id !== "submit_draft" && spec.id !== "submission_outcome")
      .map((spec) => spec.id),
  );
  expect(tools.every((tool) => tool.definition.groupId === "work_session")).toBe(true);
  const stage = tools.find((tool) => tool.definition.id === "resolve_thread")!;
  const args = { session_id: sessionId, expected_revision: 3, thread_id: "t" };
  await stage.execute(args, { toolCallId: "tool-1", messages: [], context: undefined });
  await stage.execute(args, { toolCallId: "tool-1", messages: [], context: undefined });
  expect(h.calls[0]!.input.request_id).toBe(h.calls[1]!.input.request_id);
  expect(workSessionToolLabels.stage_changes).toBe("Staging changes");
});

test("MCP: the same JSON-RPC id under two MCP sessions gives distinct request ids", () => {
  const first = mcpConversationId("route-connection", "session-a");
  const second = mcpConversationId("route-connection", "session-b");
  expect(workSessionRequestId(first, 1, "stage_changes")).not.toBe(
    workSessionRequestId(second, 1, "stage_changes"),
  );
  expect(mcpConversationId("route-connection", undefined)).not.toBe(first);
});

/** One schema-valid input per tool, with the kernel operation it must reach. */
const validInputs: Record<string, [Record<string, unknown>, string | null]> = {
  list_sessions: [{}, "list"],
  describe_workspace: [{ session_id: sessionId }, "get"],
  read_entries: [
    {
      session_id: sessionId,
      after: { model: "Item", record_id: recordId, column: "Score" },
      limit: 5,
    },
    "entries",
  ],
  read_deletions: [{ session_id: sessionId }, "get"],
  read_creations: [{ session_id: sessionId }, "get"],
  find_records: [
    {
      session_id: sessionId,
      model: "Item",
      columns: ["Score"],
      where: [{ column: "Stage", op: "eq", value: "Done" }],
      search: { query: "a", columns: ["Owner"] },
      order_by: [{ column: "Score", direction: "desc" }],
      limit: 5,
      offset: 0,
    },
    "kernel_data_query",
  ],
  aggregate: [
    {
      session_id: sessionId,
      model: "Item",
      group_by: ["Stage", { column: "Score", edges: ["0", "10"] }],
      metrics: [{ fn: "count" }, { fn: "percentile", column: "Score", p: 0.5 }],
    },
    "kernel_data_query",
  ],
  field_options: [{ model: "Item", column: "Stage" }, null],
  record_history: [{ model: "Item", record_id: recordId, limit: 5 }, "kernel_field_history"],
  propose_records: [
    { session_id: sessionId, model: "Item", rows: [{ values: { Owner: "Jane" } }] },
    "get",
  ],
  import_csv: [
    { session_id: sessionId, model: "Item", csv: "owner\nJane", mapping: { owner: "Owner" } },
    "get",
  ],
  stage_changes: [
    {
      session_id: sessionId,
      changes: [{ model: "Item", record_id: recordId, column: "Notes", value: { any: ["json"] } }],
    },
    "stage",
  ],
  stage_delete: [
    {
      session_id: sessionId,
      expected_revision: 3,
      model: "Item",
      record_id: recordId,
      note: deletion.note,
    },
    "stage_delete",
  ],
  unstage_delete: [
    { session_id: sessionId, expected_revision: 3, model: "Item", record_id: recordId },
    "unstage_delete",
  ],
  stage_create: [
    {
      session_id: sessionId,
      expected_revision: 3,
      model: "Item",
      values: [{ column: "Owner", value: "Pat" }],
    },
    "stage_create",
  ],
  unstage_create: [
    { session_id: sessionId, expected_revision: 3, model: "Item", record_id: recordId },
    "unstage_create",
  ],
  unstage: [
    {
      session_id: sessionId,
      model: "Item",
      record_id: recordId,
      column: "Score",
    },
    "unstage",
  ],
  discard_mine: [{ session_id: sessionId }, "discard_source"],
  revert_turn: [
    {
      session_id: sessionId,
      turn_id: "00000000-0000-4000-8000-0000000000a1",
    },
    "discard_turn",
  ],
  open_thread: [
    {
      session_id: sessionId,
      expected_revision: 3,
      anchor: { model: "Item", record_id: recordId, column: "Score" },
    },
    "thread_open",
  ],
  propose_changes: [
    {
      session_id: sessionId,
      expected_revision: 3,
      thread_id: "t",
      changes: [{ model: "Item", record_id: recordId, column: "Related items", value: [recordId] }],
    },
    "propose",
  ],
  reply: [
    { session_id: sessionId, expected_revision: 3, thread_id: "t", message: "hi" },
    "thread_reply",
  ],
  dismiss_proposal: [{ session_id: sessionId, expected_revision: 3, thread_id: "t" }, "dismiss"],
  create_rule: [
    {
      session_id: sessionId,
      expected_revision: 3,
      model: "Item",
      column: "Score",
      description: "double",
      value: {
        type: "multiply",
        left: { type: "field", field: "Score" },
        right: { type: "parameter", parameter: "k" },
      },
      condition: {
        type: "compare",
        op: "gt",
        left: { type: "field", field: "Score" },
        right: { type: "literal", value: { type: "number", value: "1" } },
      },
      parameters: { k: { type: "number", value: "2" } },
    },
    "rule_create",
  ],
  set_rule_parameters: [
    {
      session_id: sessionId,
      expected_revision: 3,
      rule_id: "r",
      parameters: { k: { type: "number", value: "3" } },
    },
    "rule_parameters",
  ],
  remove_rule: [{ session_id: sessionId, expected_revision: 3, rule_id: "r" }, "rule_remove"],
  resolve_thread: [
    { session_id: sessionId, expected_revision: 3, thread_id: "t" },
    "thread_resolve",
  ],
  submit_draft: [
    { session_id: sessionId, expected_revision: 3, request_key: "quarterly-update" },
    "submit_draft",
  ],
  submission_outcome: [
    { session_id: sessionId, request_key: "quarterly-update" },
    "submission_outcome",
  ],
  request_save: [
    { session_id: sessionId, expected_revision: 3, reason: "Ready to Save" },
    "save_request",
  ],
  set_as_of: [{ session_id: sessionId, as_of: "2026-02-01" }, "update"],
  add_unit: [{ session_id: sessionId, kind: "grid", model: "Item" }, "update"],
  update_unit: [{ session_id: sessionId, unit_id: "u", model: "Item" }, "get"],
  move_unit: [{ session_id: sessionId, unit_id: "u", x: 10, w: 200 }, "update"],
  remove_unit: [{ session_id: sessionId, unit_id: "u" }, "update"],
  create_session: [{ title: "Started by the agent", as_of: "2028-02-29" }, "create"],
  arrange_layout: [{ session_id: sessionId, mode: "auto" }, "update"],
};

test("MCP: every tool's schema-valid input passes validation and dispatches", async () => {
  expect(Object.keys(validInputs).toSorted()).toEqual(
    workSessionToolSpecs.map((spec) => spec.id).toSorted(),
  );
  const touched = { revision: 4, entries: [], removed: [] };
  const receipt = { change_set_id: 17, submitted_revision: 4 };
  const h = fakeContext(({ operation, input }) => {
    if (operation === "kernel_data_query")
      return input.kind === "list"
        ? []
        : { as_of: "2026-01-01", units: [null, null], groups: [], total: { metrics: ["0", null] } };
    if (operation === "kernel_field_history") return [];
    switch (input.operation) {
      case "list":
        return [header];
      case "get":
        return {
          ...header,
          layout: {
            units: [
              { id: "u", kind: "grid", config: { model_id: "item" }, x: 0, y: 0, w: 9, h: 9 },
            ],
          },
        };
      case "entries":
        return { revision: 3, entries: [], has_more: false, next: null };
      case "stage_delete":
        return { revision: 4, deletion };
      case "unstage_delete":
        return { revision: 4, removed: [{ model_id: "item", record_id: recordId }] };
      case "stage_create":
      case "unstage_create":
        return { revision: 4 };
      case "create":
        return { revision: 1, session_id: input.session_id };
      case "submit_draft":
        return { ...receipt, revision: 4 };
      case "submission_outcome":
        return {
          ...receipt,
          current_change_set_id: 19,
          status: "draft",
          decision_outcome: null,
          decided_at: null,
        };
      case "save_request":
        return { revision: 4, thread: { id: input.thread_id, kind: "save_request" } };
      case "thread_open":
        return {
          revision: 4,
          thread: { id: input.thread_id, anchor: {}, resolved: false, messages: [] },
        };
      case "propose":
        return { revision: 4, proposal: { changes: [], author_kind: "agent" } };
      case "thread_reply":
        return { revision: 4, message: { id: "m" } };
      case "dismiss":
        return { revision: 4 };
      case "rule_create":
      case "rule_parameters":
        return { ...touched, rule: null, overlaps: [] };
      default:
        return touched;
    }
  });
  const handler = createWorkSessionMcpHandler({
    definition,
    conversationId: "dispatch",
    canvas: {
      webLink: (id) => `https://apps.test/canvas/${id}`,
      reviewLink: (id) => `https://apps.test/review/${id}`,
    },
    createSessionRetryScope: "verified-grant",
    canSubmitDraft: true,
    contextForTurn: () => h.context,
  });
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  try {
    const { tools } = await client.listTools();
    for (const [name, readOnlyHint, required] of [
      ["submit_draft", false, ["expected_revision", "request_key", "session_id"]],
      ["submission_outcome", true, ["request_key", "session_id"]],
    ] as const) {
      const tool = tools.find((item) => item.name === name);
      expect(tool?.inputSchema.required?.toSorted()).toEqual(required);
      expect(Object.keys(tool?.inputSchema.properties ?? {}).toSorted()).toEqual(required);
      expect(tool?.annotations).toMatchObject({ readOnlyHint });
    }
    for (const [tool, [args, reaches]] of Object.entries(validInputs)) {
      const before = h.calls.length;
      const result = await client.callTool({ name: tool, arguments: args });
      expect(result.isError, `${tool}: ${JSON.stringify(result.content)}`).toBeFalsy();
      if (tool === "submit_draft" || tool === "submission_outcome") {
        const target = tool === "submit_draft" ? 17 : 19;
        const content = result.content as { text: string }[];
        expect(JSON.parse(content[0]!.text)).toMatchObject({
          ...receipt,
          ...(tool === "submission_outcome" ? { current_change_set_id: 19 } : {}),
          review_url: `https://apps.test/review/${target}`,
        });
      }
      const made = h.calls.slice(before);
      if (reaches === null) expect(made, tool).toEqual([]);
      else
        expect(
          made.some((call) => call.operation === reaches || call.input.operation === reaches),
          tool,
        ).toBe(true);
    }
  } finally {
    await client.close();
    await handler.close();
  }
});

test("MCP: the canvas resource and open_canvas, standing alone as text", async () => {
  let twin = false;
  const h = fakeContext(({ input }) =>
    input.operation === "create"
      ? { revision: 1, session_id: input.session_id }
      : input.operation === "list"
        ? twin
          ? [header, { ...header, id: "00000000-0000-4000-8000-0000000000aa" }]
          : [header]
        : {
            // The agent reads entries in pages, as its context allows.
            revision: 3,
            has_more: false,
            next: null,
            entries: [
              entry("stage", { type: "enum", value: "open" }),
              entry("stage", { type: "enum", value: "done" }),
            ],
          },
  );
  const read = async () => ({
    uri: CANVAS_RESOURCE_URI,
    mimeType: "text/html;profile=mcp-app",
    text: "<html><head></head><body></body></html>",
    _meta: {
      ui: { csp: { connectDomains: ["https://apps.test"] }, domain: "x.claudemcpcontent.com" },
    },
  });
  const handler = createWorkSessionMcpHandler({
    definition: { ...definition, defaultTimeZone: "America/New_York" },
    conversationId: "mcp-connection",
    contextForTurn: () => h.context,
    canvas: { read, webLink: (id) => `https://apps.test/app/${id}` },
  });
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  try {
    expect(client.getInstructions()).toContain("Call open_canvas");
    expect(client.getInstructions()).toContain("prefer open_importer");
    expect(client.getInstructions()).not.toContain("paste");
    const { tools } = await client.listTools();
    const open = tools.find((tool) => tool.name === "open_canvas");
    expect(open?._meta).toMatchObject({ ui: { resourceUri: CANVAS_RESOURCE_URI } });
    const importer = tools.find((tool) => tool.name === "open_importer");
    expect(importer?._meta).toMatchObject({ ui: { resourceUri: CANVAS_RESOURCE_URI } });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T02:00:00Z"));
    const rows = [{ Owner: "Ada", Date: "", Change: "New owner", Source: "Roster" }];
    const mapping = {
      columns: { Owner: "owner" },
      effectiveStartColumn: "Date",
      useImportDateForBlanks: true,
      changeLabelColumn: "Change",
      dateSourceColumn: "Source",
    };
    const preview = await client.callTool({
      name: "open_importer",
      arguments: { model: "item", rows, mapping },
    });
    expect(preview.isError).toBeFalsy();
    expect(preview.structuredContent).toMatchObject({
      mode: "import",
      as_of: "2025-12-31",
      rows,
      mapping: { model: "item", ...mapping },
      save_mode: "draft",
    });
    const largeRows = Array.from({ length: 501 }, (_, i) => ({ Owner: String(i) }));
    const large = await client.callTool({
      name: "open_importer",
      arguments: { model: "item", rows: largeRows, as_of: "2025-08-01" },
    });
    expect(large.isError).toBeFalsy();
    expect(large.structuredContent).toMatchObject({ rows: largeRows, as_of: "2025-08-01" });
    expect(large.content).toMatchObject([
      { type: "text", text: expect.stringContaining("may take longer") },
    ]);
    const { resources } = await client.listResources();
    expect(resources.map((resource) => resource.uri)).toEqual([CANVAS_RESOURCE_URI]);
    const contents = (await client.readResource({ uri: CANVAS_RESOURCE_URI })).contents[0]!;
    expect(contents.mimeType).toBe("text/html;profile=mcp-app");
    expect(contents._meta).toMatchObject({ ui: { domain: "x.claudemcpcontent.com" } });
    for (const session of [sessionId, header.title.toUpperCase()]) {
      const opened = await client.callTool({ name: "open_canvas", arguments: { session } });
      expect(opened.isError, JSON.stringify(opened.content)).toBeFalsy();
      expect(opened.structuredContent).toEqual({ session_id: sessionId });
      const text = (opened.content as { text: string }[])[0]!.text;
      expect(text).toContain(header.title);
      expect(text).toContain("field edits: 2, new records: 0, deletions: 0");
      expect(text).toContain(`https://apps.test/app/${sessionId}`);
    }
    expect(h.capabilities).toContain("work_session.read_creations");
    expect(h.capabilities).toContain("work_session.read_deletions");
    expect(h.capabilities).not.toContain("work_session.get");
    const missing = await client.callTool({ name: "open_canvas", arguments: { session: "nope" } });
    expect(missing.isError).toBe(true);
    // Two sessions share a title: an error naming the ambiguity, never the first.
    twin = true;
    const ambiguous = await client.callTool({
      name: "open_canvas",
      arguments: { session: header.title },
    });
    expect(ambiguous.isError).toBe(true);
    expect((ambiguous.content as { text: string }[])[0]!.text).toContain(
      `2 active sessions are titled "${header.title}"`,
    );
    expect(ambiguous.structuredContent).toBeUndefined();
    // By id it still opens.
    const byId = await client.callTool({ name: "open_canvas", arguments: { session: sessionId } });
    expect(byId.structuredContent).toEqual({ session_id: sessionId });
    // A session the agent starts shows in the chat too; its text stands alone.
    expect(client.getInstructions()).toContain("create_session");
    const create = tools.find((tool) => tool.name === "create_session");
    expect(create?._meta).toMatchObject({ ui: { resourceUri: CANVAS_RESOURCE_URI } });
    const started = await client.callTool({
      name: "create_session",
      arguments: { title: "Q3 merit", as_of: "2026-07-01" },
    });
    expect(started.isError, JSON.stringify(started.content)).toBeFalsy();
    const created = h.calls.find((call) => call.input.operation === "create")!.input;
    expect(started.structuredContent).toEqual({ session_id: created.session_id });
    const startedText = (started.content as { text: string }[])[0]!.text;
    expect(startedText).toContain('"Q3 merit"');
    expect(startedText).toContain(String(created.session_id));
    expect(startedText).toContain("as of 2026-07-01");
    expect(startedText).toContain(`https://apps.test/app/${String(created.session_id)}`);
  } finally {
    vi.useRealTimers();
    await client.close();
    await handler.close();
  }
});

test("MCP: recent_activity bounds a read-only summary without exposing private metadata", async () => {
  const entry = {
    status: "draft",
    source_kind: "agent",
    created_at: "2026-12-17T10:00:00Z",
    applied_at: null,
    touched_record_count: 3,
  };
  const rows = Array.from({ length: 100 }, (_, i) => ({
    ...entry,
    change_set_id: 100 - i,
    actor_id: "private",
    source_ref: "private",
    notes: "private",
  }));
  const h = fakeContext(() => rows);
  const handler = createWorkSessionMcpHandler({
    definition,
    conversationId: "activity",
    canReadRecentActivity: true,
    contextForTurn: (_turn, action) => {
      expect(action).toEqual({ kind: "activity" });
      return h.context;
    },
  });
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  try {
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === "recent_activity")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.some((t) => t.name === "inspect_draft")).toBe(false);
    const read = async () => {
      const reply = await client.callTool({ name: "recent_activity", arguments: {} });
      expect(reply.isError).toBeFalsy();
      return JSON.parse((reply.content as { text: string }[])[0]!.text);
    };
    const full = await read();
    expect(full.entries).toHaveLength(100);
    expect(full.entries[0]).toEqual({ ...entry, change_set_id: 100 });
    expect(full.older_changes_possible).toBe(true);
    rows.splice(1);
    expect(await read()).toEqual({
      entries: [{ ...entry, change_set_id: 100 }],
      older_changes_possible: false,
    });
  } finally {
    await client.close();
  }
});

test("MCP: inspect_draft reads the authorized diff for just one pending proposal", async () => {
  const changeSetId = 17;
  const record = {
    model_id: "item",
    record_id: recordId,
    version_id: "00000000-0000-4000-8000-000000000012",
    change_set_id: changeSetId,
    stage: "draft",
    effective_start: "2026-12-17",
    before_tombstones_record: false,
    after_tombstones_record: false,
    before_untombstones_record: false,
    after_untombstones_record: false,
    fields: [{ field_id: "owner", before: null, after: { type: "text", value: "Pat" } }],
    custom_fields: [],
  };
  let diff: unknown = {
    change_set_id: changeSetId,
    source_change_set_id: changeSetId,
    records: [record],
  };
  let canRead = true;
  const h = fakeContext(() => diff);
  const handler = createWorkSessionMcpHandler({
    definition,
    conversationId: "read-draft",
    canInspectDraft: true,
    contextForTurn: (_turnId, action) => {
      expect(action).toEqual({ kind: "inspect" });
      return {
        ...h.context,
        authorize: async (capability) => {
          await h.context.authorize(capability);
          if (!canRead) throw new Error("authorization_denied: private membership details");
        },
      };
    },
  });
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  const inspect = () =>
    client.callTool({
      name: "inspect_draft",
      arguments: { change_set_id: changeSetId },
    });
  const payload = (result: Awaited<ReturnType<typeof inspect>>) =>
    JSON.parse((result.content as { text: string }[])[0]!.text);
  try {
    const { tools } = await client.listTools();
    const inspectTool = tools.find((tool) => tool.name === "inspect_draft");
    expect(inspectTool?.annotations?.readOnlyHint).toBe(true);
    expect(inspectTool?.inputSchema.required).toEqual(["change_set_id"]);
    expect(tools.map((tool) => tool.name)).not.toContain("recent_activity");
    expect(tools.map((tool) => tool.name)).not.toContain("approve_draft");
    expect(tools.map((tool) => tool.name)).not.toContain("submit_draft");
    const opened = await inspect();
    expect(opened.isError).toBeFalsy();
    expect(payload(opened)).toMatchObject({ change_set_id: changeSetId, records: [record] });
    expect(h.calls).toEqual([
      { operation: "kernel_change_set_diff", input: { change_set_id: changeSetId } },
    ]);

    // A decision on this ID does not expose a replacement or another diff.
    for (const stage of ["discarded", "mainline"]) {
      diff = {
        change_set_id: changeSetId,
        source_change_set_id: changeSetId,
        records: [{ ...record, stage }],
      };
      const decided = await inspect();
      expect(decided.isError).toBe(true);
      expect(payload(decided)).toEqual({
        code: "draft_status_conflict",
        message: "No pending changes are available for the requested draft.",
      });
    }
    diff = { change_set_id: changeSetId, source_change_set_id: changeSetId, records: [] };
    const empty = await inspect();
    expect(empty.isError).toBe(true);
    expect(payload(empty)).toMatchObject({ code: "draft_status_conflict" });
    expect(h.calls.map(({ input }) => input.change_set_id)).toEqual([17, 17, 17, 17]);

    canRead = false;
    const refused = await inspect();
    expect(refused.isError).toBe(true);
    expect(payload(refused)).toEqual({
      code: "authorization_denied",
      message: "The requested draft could not be inspected.",
    });
    expect(h.calls).toHaveLength(4);
    expect(h.capabilities).toEqual(Array(5).fill("drafts.diff"));
  } finally {
    await client.close();
    await handler.close();
  }
});

test("MCP: an explicit publication stays bound to its session and replays across connections", async () => {
  const receipt = { change_set_id: 17, submitted_revision: 4, status: "mainline" };
  let replyLost = true;
  const h = fakeContext(({ input }) => {
    if (input.operation === "publish_staged") {
      if (replyLost) {
        replyLost = false;
        return new Error("Connection closed before receiving the publication receipt");
      }
      return { ...receipt, revision: 4 };
    }
    if (input.operation === "save_request")
      return { revision: 4, thread: { id: input.thread_id, kind: "save_request" } };
    return { revision: 4, entries: [], removed: [] };
  });
  const actions: (InstructedAction | undefined)[] = [];
  let canPublish = true;
  const handlerFor = (conversationId: string) =>
    createWorkSessionMcpHandler({
      definition,
      conversationId,
      createSessionRetryScope: "verified-grant",
      canPublishStaged: true,
      contextForTurn: (_turnId, action) => {
        actions.push(action);
        return {
          ...h.context,
          authorize: async (capability) => {
            await h.context.authorize(capability);
            if (capability === "work_session.publish_staged" && !canPublish) {
              throw new KernelFailure({
                code: "authorization_denied",
                message: "Private role details",
                details: [{ code: "denied", message: "Private record details" }],
              });
            }
          },
        };
      },
    });
  const original = handlerFor("first-connection");
  const reconnect = handlerFor("second-connection");
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  const retryClient = new Client({ name: "tools-test", version: "1.0.0" });
  const connect = (target: Client, handler: typeof original) =>
    target.connect(
      new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
        fetch: (url, init) => handler.fetch(new Request(url, init)),
      }),
    );
  const publish = (target: Client) =>
    target.callTool({
      name: "publish_staged",
      arguments: { session_id: sessionId, expected_revision: 3, request_key: "publish-once" },
    });
  const payload = (result: Awaited<ReturnType<typeof publish>>) =>
    JSON.parse((result.content as { text: string }[])[0]!.text);
  try {
    await connect(client, original);
    const { tools } = await client.listTools();
    expect(
      tools.find((tool) => tool.name === "publish_staged")?.inputSchema.required?.toSorted(),
    ).toEqual(["expected_revision", "request_key", "session_id"]);
    for (const name of ["approve_draft", "revise_draft", "submit_draft", "submission_outcome"])
      expect(tools.some((tool) => tool.name === name)).toBe(false);
    expect(client.getInstructions()).toContain("publish_staged only when explicitly asked");
    for (const name of ["stage_changes", "request_save"] as const) {
      const result = await client.callTool({ name, arguments: validInputs[name]![0] });
      expect(result.isError).toBeFalsy();
    }
    expect(h.calls.map(({ input }) => input.operation)).toEqual(["stage", "save_request"]);
    expect(actions).toEqual([undefined, undefined]);

    const first = await publish(client);
    expect(first.isError).toBe(true);
    expect(payload(first)).toEqual({
      code: "tool_failed",
      message: "Publication was not confirmed. Retry only with the same key and original revision.",
    });
    await connect(retryClient, reconnect);
    const replay = await publish(retryClient);
    expect(replay.isError).toBeFalsy();
    expect(payload(replay)).toEqual(receipt);
    expect(h.calls[2]).toEqual({
      operation: "kernel_work_session",
      input: {
        operation: "publish_staged",
        session_id: sessionId,
        expected_revision: 3,
        request_id: expect.any(String),
        schema_version: definition.schemaVersion,
      },
    });
    expect(h.calls[3]).toEqual(h.calls[2]);

    canPublish = false;
    const refused = await publish(retryClient);
    expect(refused.isError).toBe(true);
    expect(payload(refused)).toEqual({
      code: "authorization_denied",
      message: "Cannot publish. Check current permissions and leave mixed changes for human Save.",
    });
    expect(h.calls).toHaveLength(4);
    expect(actions.slice(2)).toEqual(Array(3).fill({ kind: "publish", sessionId }));
  } finally {
    await client.close();
    await retryClient.close();
    await original.close();
    await reconnect.close();
  }
});

test("MCP: find_records reports the boundary for the same filtered session view", async () => {
  const ids = Array.from(
    { length: 101 },
    (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  );
  let matchCount = 0;
  const h = fakeContext(({ operation, input }) => {
    if (operation === "kernel_work_session") return header;
    const offset = Number(input.offset ?? 0);
    return ids.slice(offset, Math.min(matchCount, offset + Number(input.limit))).map((id) => ({
      record_id: id,
      values: { score: { type: "number", value: "5" } },
    }));
  });
  const handler = createWorkSessionMcpHandler({
    definition,
    conversationId: "mcp-find-records",
    contextForTurn: () => h.context,
  });
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  try {
    // An exact page and a truncated page return the same records.
    const pages = [
      { matches: 26, offset: 1, limit: undefined, count: 25, more: false },
      { matches: 27, offset: 1, limit: undefined, count: 25, more: true },
      { matches: 99, offset: 0, limit: 100, count: 99, more: false },
      { matches: 100, offset: 0, limit: 100, count: 100, more: null },
      { matches: 101, offset: 0, limit: 100, count: 100, more: null },
    ];
    for (const { matches, offset, limit, count, more } of pages) {
      matchCount = matches;
      const reply = await client.callTool({
        name: "find_records",
        arguments: {
          session_id: sessionId,
          model: "Item",
          include_pending_drafts: false,
          columns: ["Score"],
          where: [{ column: "Stage", op: "eq", value: "Done" }],
          order_by: [{ column: "Score", direction: "desc" }],
          search: { query: "a", columns: ["Owner"] },
          offset,
          ...(limit === undefined ? {} : { limit }),
        },
      });
      expect(reply.isError).toBeFalsy();
      expect(JSON.parse((reply.content as { text: string }[])[0]!.text)).toMatchObject({
        view: { include_pending_drafts: false },
        records: ids.slice(offset, offset + count).map((id) => ({
          record_id: id,
          values: { Score: "5" },
        })),
        has_more: more,
      });
      expect(h.calls.at(-1)).toMatchObject({
        operation: "kernel_data_query",
        input: {
          as_of: header.as_of,
          work: { session_id: sessionId },
          include_pending_drafts: false,
          select: ["$id", "score"],
          search: { query: "a", fields: ["owner"] },
          where: [{ field: "stage", op: "eq", value: "done" }],
          order_by: [{ field: "score", direction: "desc" }],
          offset,
          limit: limit ?? 26,
        },
      });
    }
    expect(h.calls.filter(({ operation }) => operation === "kernel_data_query")).toHaveLength(
      pages.length,
    );
  } finally {
    await client.close();
    await handler.close();
  }
});

test("MCP: publication distinguishes a confirmed refusal from an uncertain outcome", async () => {
  let failure: Error;
  const h = fakeContext(() => failure);
  const handler = createWorkSessionMcpHandler({
    definition,
    conversationId: "mcp-publication-outcomes",
    createSessionRetryScope: "verified-grant",
    canPublishStaged: true,
    canApproveDraft: true,
    canInspectDraft: true,
    contextForTurn: () => h.context,
  });
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  try {
    const { tools } = await client.listTools();
    expect(tools.find((tool) => tool.name === "approve_draft")?.description).toContain(
      "Use inspect_draft on the same change_set_id",
    );
    const unique = "unique_field_conflict";
    const cases = [
      {
        error: new KernelFailure({
          code: "contract_validation_failed",
          message: "Contract validation failed",
          details: [
            {
              path: "writes[0].values.owner",
              code: "required_field_missing",
              message: "private write diagnostics",
            },
          ],
        }),
        code: "contract_validation_failed",
        guidance: "missing required fields and invalid values",
      },
      {
        error: new KernelFailure({
          code: "contract_validation_failed",
          message: "nothing to Save",
          details: [],
        }),
        code: "contract_validation_failed",
        guidance: "There are no staged changes to publish. Stage changes first.",
      },
      {
        error: new KernelFailure({
          code: "record_target_missing",
          message: "record key `private write diagnostics` did not resolve",
        }),
        code: "record_target_missing",
        guidance: "A staged record or a related record is unavailable.",
      },
      {
        error: new KernelFailure({
          code: "lookup_alias_reserved",
          message: "Lookup alias is permanently reserved",
          details: [
            { code: "lookup_alias_reserved", path: "values.alias", message: "hidden record value" },
          ],
        }),
        code: "lookup_alias_reserved",
        guidance: "A staged lookup alias is reserved.",
      },
      {
        error: new KernelFailure({
          code: "tombstoned_record",
          message: "record `private write diagnostics` is tombstoned as of 2026-12-17",
        }),
        code: "tombstoned_record",
        guidance: "A staged record or a related record was deleted.",
      },
      {
        error: new KernelFailure({
          code: "schema_drift",
          message: "Schema drift detected",
          details: [{ code: "schema_drift", path: "object", message: "private write diagnostics" }],
        }),
        code: "schema_drift",
        guidance: "The record schema changed.",
      },
      {
        error: new KernelFailure({
          code: "timeline_conflict",
          message:
            "tombstone for record `private write diagnostics` would precede a later mainline version",
        }),
        code: "timeline_conflict",
        guidance: "A staged change conflicts with the record history.",
      },
      {
        error: new KernelFailure({
          code: "constraint_violation",
          message: "A required rule was not satisfied",
          details: [
            { code: "constraint_violation", path: "record", message: "hidden record value" },
          ],
        }),
        code: "constraint_violation",
        guidance: "a staged change violates an app rule",
      },
      {
        error: new KernelFailure({
          code: unique,
          message: "Unique field value already exists",
          details: [
            { path: "model", code: unique, message: "item" },
            { path: "field", code: unique, message: "owner" },
            { path: "field", code: unique, message: "score" },
            { path: "value", code: unique, message: "hidden record value" },
          ],
        }),
        code: unique,
        guidance: "Item (Owner, Score)",
      },
      {
        error: new Error("connection reset while returning receipt from internal database"),
        code: "tool_failed",
        guidance:
          "Publication was not confirmed. Retry only with the same key and original revision.",
      },
    ];
    for (const { error, code, guidance } of cases) {
      failure = error;
      const reply = await client.callTool({
        name: "publish_staged",
        arguments: { session_id: sessionId, expected_revision: 3, request_key: "publish-once" },
      });
      const content = (reply.content as { text: string }[])[0]!.text;
      expect(reply.isError).toBe(true);
      expect(JSON.parse(content)).toEqual({ code, message: expect.stringContaining(guidance) });
      expect(content).not.toMatch(
        /private write diagnostics|hidden record value|internal database/u,
      );
    }
  } finally {
    await client.close();
    await handler.close();
  }
});

test("MCP: revise_draft forwards exact corrections, conflict choices and retries under live authority", async () => {
  const changeSetId = 17;
  const successorId = 27;
  const conflicts = [
    { modelId: "item", recordId, observedOrder: 21 },
    { modelId: "item", recordId: otherRecordId, observedOrder: 23 },
  ];
  const h = fakeContext(({ input }) => {
    const replacement = input.replacement as { resolutions?: unknown };
    if (replacement.resolutions === undefined) {
      const details = conflicts.map((conflict) => ({
        code: "record_changed",
        message: "Private metadata.",
        model_id: conflict.modelId,
        record_id: conflict.recordId,
        observed_order: conflict.observedOrder,
      }));
      return new KernelFailure({ code: "stale_draft", message: "Private error details.", details });
    }
    return { id: successorId, discarded_change_set_id: changeSetId, schema_revision_id: 1 };
  });
  const turns: string[] = [];
  let canRevise = true;
  const handler = createWorkSessionMcpHandler({
    definition,
    conversationId: "revise-draft",
    canReviseDraft: true,
    contextForTurn: (turnId, action) => {
      turns.push(turnId);
      expect(action).toEqual({ kind: "revise", draftId: changeSetId });
      return {
        ...h.context,
        authorize: async (capability) => {
          await h.context.authorize(capability);
          if (capability === "drafts.approve" && !canRevise) {
            throw Object.assign(new Error("private membership details"), {
              code: "authorization_denied",
            });
          }
        },
      };
    },
    canvas: {
      webLink: () => {
        throw new Error("A draft revision must link to standalone Review.");
      },
      reviewLink: (id) => `/review?change_set_id=${id}`,
    },
  });
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  const args = {
    change_set_id: changeSetId,
    request_key: "revision-17",
    corrections: [
      {
        modelId: "item",
        recordId,
        effectiveStart: "2026-12-17",
        values: { owner: "Kim", score: null },
      },
    ],
  };
  const revise = (extra: Record<string, unknown> = {}) =>
    client.callTool({ name: "revise_draft", arguments: { ...args, ...extra } });
  const payload = (result: Awaited<ReturnType<typeof revise>>) =>
    JSON.parse((result.content as { text: string }[])[0]!.text);
  try {
    const { tools } = await client.listTools();
    expect(tools.find((tool) => tool.name === "revise_draft")?.inputSchema.required).toEqual([
      "change_set_id",
      "request_key",
      "corrections",
    ]);
    expect(tools.map((tool) => tool.name)).not.toContain("approve_draft");
    expect(client.getInstructions()).toContain("revise_draft");

    const stale = await revise();
    expect(stale.isError).toBe(true);
    expect(payload(stale)).toEqual({
      code: "stale_draft",
      message: expect.stringContaining("keep or drop"),
      conflicts,
    });
    const choices = {
      resolutions: [
        { ...conflicts[0], choice: "keep" },
        { ...conflicts[1], choice: "drop" },
      ],
    };
    canRevise = false;
    const refused = await revise(choices);
    expect(refused.isError).toBe(true);
    expect(payload(refused)).toEqual({
      code: "authorization_denied",
      message: "The connection cannot revise this draft with the current permissions.",
    });
    expect(h.calls).toHaveLength(1);

    canRevise = true;
    const submitted = await revise(choices);
    expect(submitted.isError).toBeFalsy();
    expect(payload(submitted)).toEqual({
      change_set_id: successorId,
      discarded_change_set_id: changeSetId,
      outcome: "submitted",
      request_key: args.request_key,
      review_url: `/review?change_set_id=${successorId}`,
    });
    const replay = await revise(choices);
    expect(replay.isError).toBeFalsy();
    expect(payload(replay)).toEqual(payload(submitted));
    expect(h.calls[1]).toEqual({
      operation: "kernel_replace_draft_change_set",
      input: {
        change_set_id: changeSetId,
        replacement: {
          idempotency_key: args.request_key,
          actor_id: "human",
          source_kind: "agent",
          corrections: [
            {
              model_id: "item",
              record_id: recordId,
              effective_start: "2026-12-17",
              values: { owner: { type: "text", value: "Kim" }, score: null },
            },
          ],
          resolutions: [
            { model_id: "item", record_id: recordId, observed_order: 21, choice: "keep" },
            { model_id: "item", record_id: otherRecordId, observed_order: 23, choice: "drop" },
          ],
        },
      },
    });
    expect(h.calls[2]).toEqual(h.calls[1]);
    expect(new Set(turns).size).toBe(4);
  } finally {
    await client.close();
    await handler.close();
  }
});

test("MCP: without a built view, open_canvas answers in text and no resource is offered", async () => {
  let revision = 3;
  const h = fakeContext(({ input }) => {
    if (input.operation === "list") return [header];
    if (input.include_deletions) return { revision, deletions: [deletion] };
    if (input.include_creations)
      return { revision, creations: [{ ...deletion, record_id: otherRecordId }] };
    return {
      revision: 3,
      has_more: false,
      next: null,
      entries: ["owner", "score"].map((id) => ({
        ...entry(id, null),
        record_id: otherRecordId,
        base_version: null,
      })),
    };
  });
  const handler = createWorkSessionMcpHandler({
    definition,
    conversationId: "mcp-connection",
    contextForTurn: () => h.context,
    canvas: { webLink: (id) => `https://apps.test/app/${id}` },
  });
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  try {
    expect(client.getServerCapabilities()?.resources).toBeUndefined();
    const { tools } = await client.listTools();
    const open = tools.find((tool) => tool.name === "open_canvas");
    expect(open).toBeDefined();
    expect(open?._meta).toBeUndefined();
    expect(tools.find((tool) => tool.name === "create_session")?._meta).toBeUndefined();
    const opened = await client.callTool({
      name: "open_canvas",
      arguments: { session: sessionId },
    });
    expect(opened.isError).toBeFalsy();
    expect((opened.content as { text: string }[])[0]!.text).toContain(
      `https://apps.test/app/${sessionId}`,
    );

    expect(opened.content).toMatchObject([
      { text: expect.stringContaining("field edits: 0, new records: 1, deletions: 1") },
    ]);
    revision++;
    const changed = await client.callTool({
      name: "open_canvas",
      arguments: { session: sessionId },
    });
    expect(changed.content).toMatchObject([
      { text: expect.stringContaining("Staged counts unavailable") },
    ]);
    const openImporter = tools.find((tool) => tool.name === "open_importer");
    expect(openImporter).toBeDefined();
    expect(openImporter?._meta).toBeUndefined();
    expect(client.getInstructions()).not.toContain("open_importer");
    expect(client.getInstructions()).toContain("web link");
    expect(openImporter?.description).toContain("no interactive importer");
    const imported = await client.callTool({
      name: "open_importer",
      arguments: {
        model: "item",
        as_of: "2026-12-17",
        rows: [{ Owner: "Ada", Score: "10" }],
        mapping: { columns: { Owner: "owner", Score: "score" } },
      },
    });
    expect(imported.isError).toBeFalsy();
    expect(imported.content).toEqual([
      expect.objectContaining({ text: expect.stringContaining("unavailable") }),
    ]);
    expect(imported.structuredContent).toEqual({
      mode: "import",
      model: "item",
      as_of: "2026-12-17",
      save_mode: "draft",
      file_name: "agent-import.csv",
      headers: ["Owner", "Score"],
      rows: [{ Owner: "Ada", Score: "10" }],
      mapping: { model: "item", columns: { Owner: "owner", Score: "score" } },
    });

    const badModel = await client.callTool({
      name: "open_importer",
      arguments: { model: "nonexistent" },
    });
    expect(badModel.isError).toBe(true);
  } finally {
    await client.close();
    await handler.close();
  }
});

test("MCP: continue_session prompt and list_sessions updated_at distinguish newer unpinned from older pinned", async () => {
  const olderPinned = {
    ...header,
    id: sessionId,
    title: "Pinned Q1",
    pinned: true,
    updated_at: "2026-01-01T00:00:00Z",
  };
  const newerUnpinned = {
    ...header,
    id: "00000000-0000-4000-8000-0000000000bb",
    title: "Active Q2",
    pinned: false,
    updated_at: "2026-02-01T00:00:00Z",
  };
  const h = fakeContext(() => [olderPinned, newerUnpinned]);
  const handler = createWorkSessionMcpHandler({
    definition,
    conversationId: "mcp-continue",
    contextForTurn: () => h.context,
    canvas: { webLink: (id) => `https://apps.test/app/${id}` },
  });
  const client = new Client({ name: "tools-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  try {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toContain("continue_session");
    const omitted = await client.getPrompt({ name: "continue_session" });
    const omittedText = (omitted.messages[0]!.content as { text: string }).text;
    expect(omittedText).toContain("list_sessions");
    expect(omittedText).toContain("updated_at");
    expect(omittedText).toContain("open_canvas");
    expect(omittedText).toContain("describe_workspace");
    expect(omittedText).toContain("read_entries");
    const named = await client.getPrompt({
      name: "continue_session",
      arguments: { session: newerUnpinned.id },
    });
    expect((named.messages[0]!.content as { text: string }).text).toContain(newerUnpinned.id);

    const listed = await client.callTool({ name: "list_sessions", arguments: {} });
    expect(listed.isError).toBeFalsy();
    const sessions = JSON.parse((listed.content as { type: string; text: string }[])[0]!.text) as {
      session_id: string;
      pinned: boolean;
      updated_at?: string;
    }[];
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({
      session_id: olderPinned.id,
      pinned: true,
      updated_at: "2026-01-01T00:00:00Z",
    });
    expect(sessions[1]).toMatchObject({
      session_id: newerUnpinned.id,
      pinned: false,
      updated_at: "2026-02-01T00:00:00Z",
    });
  } finally {
    await client.close();
    await handler.close();
  }
});

test("chat history keeps event labels and restoration facts without exposing withheld details", async () => {
  const row = {
    version_id: recordId,
    change_set_id: 11,
    stage: "mainline",
    effective_start: "2026-01-01",
    source_kind: "user",
    field_id: "stage",
    withheld: false,
    tombstones_record: false,
    untombstones_record: false,
    notes: "private change note",
    source_ref: "private source reference",
    value: { type: "enum", value: "draft" },
    enum_value: {
      option_id: "draft",
      event_schema_revision_id: "1",
      event_label: "Planned",
      current_label: "Draft",
    },
  };
  const h = fakeContext(() => [
    row,
    { ...row, field_id: "retired", enum_value: { ...row.enum_value, current_label: null } },
    { ...row, field_id: "hidden", withheld: true },
    { ...row, field_id: "owner", value: null, enum_value: null, untombstones_record: true },
  ]);
  const tool = createWorkSessionChatTools({
    definition,
    conversationId: "chat-history",
    context: h.context,
  }).find((item) => item.definition.id === "record_history")!;
  const result = await tool.execute(
    { model: "Item", record_id: recordId, limit: 1 },
    { toolCallId: "history-1" },
  );
  const event = {
    version_id: recordId,
    change_set_id: 11,
    stage: "mainline",
    effective_start: "2026-01-01",
    source_kind: "user",
  };
  expect(result).toEqual({
    ok: true,
    data: [
      {
        ...event,
        column: "Stage",
        value: "Planned",
        enum_value: { option_id: "draft", event_label: "Planned", current_label: "Draft" },
      },
      {
        ...event,
        column: "retired",
        value: "Planned",
        enum_value: { option_id: "draft", event_label: "Planned", current_label: null },
      },
      { ...event, column: "hidden", withheld: true, value: null },
      { ...event, column: "Owner", untombstones_record: true, value: null },
    ],
  });
  expect(h.calls).toHaveLength(1);
  expect(h.capabilities).toEqual(["item.history"]);
});

test.each(["missing", "throwing"])(
  "MCP: a %s link builder preserves a successful receipt",
  async (mode) => {
    const receipt = { change_set_id: 17, submitted_revision: 4 };
    const h = fakeContext(() => ({ ...receipt, revision: 4 }));
    const handler = createWorkSessionMcpHandler({
      definition,
      conversationId: "receipt",
      canvas: {
        webLink: (id) => `https://apps.test/canvas/${id}`,
        ...(mode === "throwing"
          ? {
              reviewLink() {
                throw new Error("unconfigured");
              },
            }
          : {}),
      },
      createSessionRetryScope: "verified-grant",
      canSubmitDraft: true,
      contextForTurn: () => h.context,
    });
    const client = new Client({ name: "tools-test", version: "1.0.0" });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), {
          fetch: (url, init) => handler.fetch(new Request(url, init)),
        }),
      );
      const result = await client.callTool({
        name: "submit_draft",
        arguments: validInputs.submit_draft![0],
      });
      expect(result.isError).toBeFalsy();
      expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toEqual({
        ...receipt,
        revision: 4,
      });
    } finally {
      await client.close();
      await handler.close();
    }
  },
);
