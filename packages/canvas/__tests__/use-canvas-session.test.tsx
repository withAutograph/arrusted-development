import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Canvas } from "../canvas";
import { describe, expect, test } from "vite-plus/test";
import type {
  WorkCreation,
  WorkSessionRequest,
  WorkSessionResult,
} from "@autograph/generated-app-runtime/data";
import type { CanvasClient } from "../client";
import type { CanvasLayout } from "@autograph/work-session-tools/layout";
import type { CanvasThread } from "../threads";
import { connectGraceMs, useCanvasSession } from "../use-canvas-session";
import { guard, ids, memory, num, recording, text, edit } from "./fixture";

const score = (record_id: string, value: string) => ({
  model_id: "m_person",
  record_id,
  field_id: "f_score",
  value: num(value),
});
// A free layout: the hook shows it as stored (a grid layout is placed).
const layout = (x: number): CanvasLayout => ({
  mode: "free",
  units: [{ id: "u1", kind: "grid", config: { model_id: "m_person" }, x, y: 24, w: 400, h: 300 }],
});

async function mount(client: CanvasClient, pageSize?: number) {
  const hook = renderHook(() =>
    useCanvasSession(client, ids.session, pageSize === undefined ? {} : { pageSize }),
  );
  await waitFor(() => expect(hook.result.current.status).toBe("ready"));
  return hook;
}
const ops = (calls: Record<string, unknown>[], operation: string) =>
  calls.filter((call) => call.operation === operation);

describe("useCanvasSession: reading", () => {
  test("follows every entries page and groups agent turns by time, then your edits", async () => {
    const m = memory();
    await m
      .asAgent(ids.turn2)
      .request({ operation: "stage", ...edit(), changes: [score(ids.cy, "9")] });
    await m.asAgent(ids.turn1).request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9"), score(ids.bo, "9")],
    });
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [{ model_id: "m_person", record_id: ids.ada, field_id: "f_name", value: text("A") }],
    });
    const { client, calls } = recording(m.client);
    const { result } = await mount(client, 2);
    expect(result.current.entries).toHaveLength(4);
    expect(ops(calls, "entries").length).toBeGreaterThanOrEqual(2);
    expect(ops(calls, "get")[0]).toMatchObject({ overlay: false });
    expect(result.current.groups.map((g) => [g.turn_id, g.entries.length])).toEqual([
      [ids.turn2, 1],
      [ids.turn1, 2],
      [null, 1],
    ]);
  });

  test("never settles a mixed snapshot: it keeps the last coherent one and says the refresh failed", async () => {
    const m = memory();
    let mix = false;
    const client: CanvasClient = {
      ...m.client,
      session: {
        request: async (input) => {
          const result = await m.client.session.request(input);
          // Every entries page answers from a later revision.
          return (
            mix && input.operation === "entries" ? { ...(result as object), revision: 99 } : result
          ) as never;
        },
      },
      subscribe: () => () => {},
    };
    const { result } = await mount(client, 1);
    mix = true;
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9")],
    });
    await act(() => result.current.reload());
    expect(result.current.revision).toBe(1);
    expect(result.current.entries).toEqual([]);
    expect(result.current.error).toBeTruthy();
    mix = false;
    await act(() => result.current.reload());
    expect(result.current.revision).toBe(2);
    expect(result.current.entries).toHaveLength(1);
    expect(result.current.error).toBeNull();
  });

  test("re-reads on a push at the revision shown: canonical changes alter stale without a bump", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9")],
    });
    const { result } = await mount(m.client);
    expect(result.current.entries[0]!.stale).toBe(false);
    const generation = result.current.generation;
    m.writeCanonical("m_person", ids.ada, { f_name: text("Ada L") });
    act(() => m.reconnect(ids.session));
    await waitFor(() => expect(result.current.entries[0]!.stale).toBe(true));
    expect(result.current.revision).toBe(2);
    // Units re-read on the generation, which a same-revision read still bumps.
    expect(result.current.generation).toBeGreaterThan(generation);
  });

  test("reads once the stream connects, so a change before that is in the first read", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9")],
    });
    let listener: Parameters<CanvasClient["subscribe"]>[1] | null = null;
    const { client, calls } = recording({
      ...m.client,
      subscribe: (_sessionId, heard) => {
        listener = heard;
        return () => {};
      },
    });
    const hook = renderHook(() => useCanvasSession(client, ids.session));
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Nothing is read before the stream connects.
    expect(ops(calls, "get")).toHaveLength(0);
    m.writeCanonical("m_person", ids.ada, { f_name: text("Ada L") });
    act(() => {
      listener!.onConnect?.();
      listener!.onRevision(2);
    });
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    expect(hook.result.current.entries[0]!.stale).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // One read of the session: the first connect re-reads nothing more.
    expect(ops(calls, "get")).toHaveLength(1);
    expect(hook.result.current.generation).toBe(1);
  });

  test("a stream slow to connect does not hold the canvas; its late connect re-reads once", async () => {
    const m = memory();
    let listener: Parameters<CanvasClient["subscribe"]>[1] | null = null;
    const { client, calls } = recording({
      ...m.client,
      subscribe: (_sessionId, heard) => {
        listener = heard;
        return () => {};
      },
    });
    const hook = renderHook(() => useCanvasSession(client, ids.session));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"), {
      timeout: connectGraceMs + 2000,
    });
    expect(hook.result.current.generation).toBe(1);
    act(() => {
      listener!.onConnect?.();
      listener!.onRevision(hook.result.current.revision!);
    });
    await waitFor(() => expect(hook.result.current.generation).toBe(2));
    expect(ops(calls, "get")).toHaveLength(2);
  });

  test("re-reads when published data changes, with no revision bump", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9")],
    });
    const { client, calls } = recording(m.client);
    const { result } = await mount(client);
    const gets = ops(calls, "get").length;
    await act(async () => m.removeRecord("m_person", ids.ada));
    await waitFor(() => expect(result.current.entries[0]!.gone).toBe("record_gone"));
    expect(result.current.revision).toBe(2);
    expect(ops(calls, "get").length).toBeGreaterThan(gets);
  });

  test("another session discards the last one's state and reads, and mutates nothing until it loads", async () => {
    const m = memory();
    const other = "00000000-0000-4000-8000-0000000000bb";
    await m.client.session.request({
      operation: "create",
      session_id: other,
      expected_revision: 0,
      request_id: "create-other",
      title: "Other",
      as_of: "2026-10-01",
    });
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9")],
    });
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const client: CanvasClient = {
      ...m.client,
      session: {
        request: async (input) => {
          if (input.operation === "get" && input.session_id === other) await gate;
          return m.client.session.request(input);
        },
      },
    };
    const hook = renderHook(({ id }) => useCanvasSession(client, id), {
      initialProps: { id: ids.session },
    });
    await waitFor(() => expect(hook.result.current.entries).toHaveLength(1));
    hook.rerender({ id: other });
    expect(hook.result.current.session).toBeNull();
    expect(hook.result.current.entries).toEqual([]);
    expect(await act(() => hook.result.current.stage([score(ids.bo, "9")]))).toMatchObject({
      ok: false,
      code: "not_loaded",
    });
    release();
    await waitFor(() => expect(hook.result.current.session?.id).toBe(other));
    expect(hook.result.current.entries).toEqual([]);
  });

  test("re-reads when the client pushes a new revision", async () => {
    const m = memory();
    const { result } = await mount(m.client);
    await act(() =>
      m
        .asAgent(ids.turn1)
        .request({ operation: "stage", ...edit(), changes: [score(ids.ada, "9")] }),
    );
    await waitFor(() => expect(result.current.revision).toBe(2));
    expect(result.current.entries).toHaveLength(1);
  });

  test("discards in-flight reads and revision callbacks after unmount", async () => {
    const m = memory();
    let releaseReload: (() => void) | null = null;
    let getCalls = 0;
    let pushRevision: ((revision: number) => void) | undefined;
    const client: CanvasClient = {
      ...m.client,
      subscribe: (session, events) => {
        pushRevision = events.onRevision;
        return m.client.subscribe(session, events);
      },
      session: {
        request: async (input) => {
          if (input.operation === "get") {
            getCalls += 1;
            if (getCalls === 2) {
              await new Promise<void>((resolve) => {
                releaseReload = resolve;
              });
            }
          }
          return m.client.session.request(input);
        },
      },
    };
    const hook = renderHook(() => useCanvasSession(client, ids.session));
    await waitFor(() => expect(hook.result.current.revision).toBe(1));

    const pendingReload = hook.result.current.reload();
    await waitFor(() => expect(releaseReload).not.toBeNull());
    pushRevision?.(3);

    hook.unmount();
    releaseReload!();
    await pendingReload;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getCalls).toBe(2);
  });
});

describe("useCanvasSession: reverting", () => {
  test("per change, per turn and all agent changes, last-write-wins, patched without a re-read", async () => {
    const m = memory();
    await m
      .asAgent(ids.turn1)
      .request({ operation: "stage", ...edit(), changes: [score(ids.ada, "9")] });
    await m
      .asAgent(ids.turn2)
      .request({ operation: "stage", ...edit(), changes: [score(ids.bo, "9")] });
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.cy, "9")],
    });
    const { client, calls } = recording(m.client);
    const { result } = await mount(client);

    expect(await act(() => result.current.discardTurn(ids.turn1))).toMatchObject({ ok: true });
    expect(result.current.entries.map((e) => e.record_id)).toEqual([ids.bo, ids.cy]);
    expect(await act(() => result.current.discardAgent())).toMatchObject({ ok: true });
    expect(result.current.entries.map((e) => e.record_id)).toEqual([ids.cy]);
    expect(await act(() => result.current.unstage(result.current.entries[0]!))).toMatchObject({
      ok: true,
    });
    expect(result.current.entries).toEqual([]);

    const mutations = calls.filter((c) => c.operation !== "get" && c.operation !== "entries");
    expect(mutations.map((c) => c.operation)).toEqual([
      "discard_turn",
      "discard_source",
      "unstage",
    ]);
    for (const mutation of mutations) {
      expect(mutation).not.toHaveProperty("expected_revision");
      expect(mutation).not.toHaveProperty("request_id");
    }
    // Each answer was applied to what is shown: only the first read re-read.
    expect(ops(calls, "get")).toHaveLength(1);
    expect(result.current.revision).toBe(7);
  });

  test("a stage answer patches the entries and generation without a session get", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.bo, "8")],
    });
    const { client, calls } = recording(m.client);
    const { result } = await mount(client);
    const generation = result.current.generation;
    const reads = calls.length;
    expect(await act(() => result.current.stage([score(ids.ada, "9")]))).toEqual({
      ok: true,
      revision: 3,
    });
    // The stage itself is the only call: no get, no entries page.
    expect(calls.slice(reads).map((c) => c.operation)).toEqual(["stage"]);
    expect(result.current.revision).toBe(3);
    // Units re-read on the new generation.
    expect(result.current.generation).toBe(generation + 1);
    expect(result.current.entries.map((e) => [e.record_id, e.value])).toEqual([
      [ids.ada, num("9")],
      [ids.bo, num("8")],
    ]);
    // A new entry is not stale; its current value is the saved one.
    expect(result.current.entries[0]).toMatchObject({ stale: false, current_value: num("1") });
    // What is shown matches a fresh read.
    const fresh = await m.client.session.request({ operation: "get", session_id: ids.session });
    expect(result.current.entries).toEqual(fresh.overlay);
  });

  test("an edit that met another change since the read re-reads instead of patching", async () => {
    const m = memory();
    const { client, calls } = recording(m.client, { silent: true });
    const { result } = await mount(client);
    await m
      .asAgent(ids.turn1)
      .request({ operation: "stage", ...edit(), changes: [score(ids.bo, "8")] });
    const reads = ops(calls, "get").length;
    await act(() => result.current.stage([score(ids.ada, "9")]));
    expect(ops(calls, "get").length).toBe(reads + 1);
    expect(result.current.revision).toBe(3);
    expect(result.current.entries.map((e) => e.record_id)).toEqual([ids.ada, ids.bo]);
  });
});

describe("useCanvasSession: layout", () => {
  test("a drop that meets an agent's stage lands at once: layout updates are last-write-wins", async () => {
    const m = memory();
    const { client, calls } = recording(m.client, { silent: true });
    const { result } = await mount(client);
    await m
      .asAgent(ids.turn1)
      .request({ operation: "stage", ...edit(), changes: [score(ids.ada, "9")] });

    act(() => {
      result.current.beginLayoutGesture();
      result.current.moveLayout(layout(200));
    });
    expect(result.current.layout).toEqual(layout(200));
    const outcome = await act(() => result.current.commitLayout(() => layout(200)));
    expect(outcome).toEqual({ ok: true, revision: 3 });
    const updates = ops(calls, "update");
    expect(updates).toHaveLength(1);
    expect(updates[0]).not.toHaveProperty("expected_revision");
    expect(updates[0]).not.toHaveProperty("request_id");
    expect(result.current.session?.layout).toEqual(layout(200));
    expect(result.current.layout).toEqual(layout(200));
  });

  test("inbound layout is ignored while a gesture is live", async () => {
    const m = memory();
    const { result } = await mount(m.client);
    act(() => {
      result.current.beginLayoutGesture();
      result.current.moveLayout(layout(100));
    });
    // Another tab saves a different layout.
    await act(() =>
      m.client.session.request({
        operation: "update",
        ...edit(),
        patch: { layout: layout(900) },
      }),
    );
    await waitFor(() => expect(result.current.revision).toBe(2));
    expect(result.current.layout).toEqual(layout(100));
    await act(() => result.current.commitLayout(() => layout(100)));
    expect(result.current.session?.layout).toEqual(layout(100));
  });

  test("an invalid session layout shows no units and says why", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "update",
      ...edit(),
      patch: { layout: { units: [{ id: "x" }] } },
    });
    const { result } = await mount(m.client);
    expect(result.current.layout.units).toEqual([]);
    expect(result.current.layoutError).toBeTruthy();
    // A move never replaces it; adding a unit starts a new layout.
    const moved = await act(() => result.current.commitLayout(() => layout(1)));
    expect(moved).toMatchObject({ ok: false, code: "layout_invalid" });
    const added = await act(() =>
      result.current.commitLayout(() => layout(2), { startOver: true }),
    );
    expect(added.ok).toBe(true);
    await waitFor(() => expect(result.current.layoutError).toBeNull());
    expect(result.current.layout).toEqual(layout(2));
  });
});

/** A creation projection shares the existing memory client's revision. */
function pendingCreation(
  recordIds?: string[],
  threads: Readonly<Record<string, CanvasThread>> = {},
  unavailable = false,
) {
  const scenario = memory({ drafts: true, canApprove: false });
  const base = scenario.client;
  const creation: WorkCreation = {
    model_id: "m_person",
    record_id: "00000000-0000-4000-8000-0000000000cc",
    as_of: "2026-10-01",
    source: "agent",
    actor_id: "agent",
    author_kind: "agent",
    author_principal: "agent",
    created_at: "2026-10-01T12:00:00Z",
  };
  let creations = recordIds?.map((record_id) => ({ ...creation, record_id })) ?? [creation];
  let denied = false;
  const recorded = recording({
    ...base,
    session: {
      async request<R extends WorkSessionRequest>(input: R): Promise<WorkSessionResult<R>> {
        if (input.operation === "get" && input.include_creations) {
          if (denied)
            throw Object.assign(new Error("Creation read refused"), {
              envelope: { code: "authorization_denied" },
            });
          const header = await base.session.request({ ...input, operation: "get" });
          return {
            ...header,
            creations,
            threads: { ...header.threads, ...threads },
            ...(unavailable ? { has_unavailable_creations: true } : {}),
          } as WorkSessionResult<R>;
        }
        if (input.operation === "unstage_create") {
          const result = await base.session.request({
            operation: "pin",
            session_id: input.session_id,
            expected_revision: input.expected_revision,
            request_id: input.request_id,
            pinned: false,
          });
          creations = creations.filter(
            (row) => row.model_id !== input.model_id || row.record_id !== input.record_id,
          );
          return result as WorkSessionResult<R>;
        }
        if (input.operation === "discard_unavailable_creations") {
          const visible = creations.map(({ model_id, record_id }) => ({ model_id, record_id }));
          if (JSON.stringify(input.visible_creations) !== JSON.stringify(visible))
            throw Object.assign(new Error("Visible creations changed"), {
              envelope: {
                code: "revision_conflict",
                message: "Visible new records changed. Check Pending changes and try again.",
              },
            });
          const result = await base.session.request({
            operation: "pin",
            session_id: input.session_id,
            expected_revision: input.expected_revision,
            request_id: input.request_id,
            pinned: false,
          });
          unavailable = false;
          return result as WorkSessionResult<R>;
        }
        const result = await base.session.request(input);
        if (input.operation === "save" && input.include_creations) creations = [];
        return result;
      },
    },
  });
  return {
    ...scenario,
    ...recorded,
    base,
    creation,
    restoreAccess: () => {
      unavailable = false;
      scenario.removeRecord("m_person", ids.cy);
    },
    revealAnother: () => {
      creations = [...creations, { ...creation, record_id: ids.bo }];
      scenario.removeRecord("m_person", ids.cy);
    },
    denyRead: () => (denied = true),
  };
}

const commentThread = (
  id: string,
  anchor: CanvasThread["anchor"],
  { empty = false, resolved = false } = {},
): CanvasThread => ({
  id,
  anchor,
  resolved,
  messages: empty
    ? []
    : [
        {
          id: id + "-message",
          actor_id: "person",
          author_kind: "human",
          message: "Can we keep this?",
          created_at: "2026-10-01T12:00:00Z",
        },
      ],
});

describe("useCanvasSession: staged creations", () => {
  const discardUnavailable = "Discard unavailable new records";

  test("discards unavailable creations only after confirmation and keeps visible work", async () => {
    const { client, base, calls } = pendingCreation([ids.ada], {}, true);
    await base.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "71"), score(ids.bo, "83")],
    });
    const { revision } = await base.session.request({ operation: "get", session_id: ids.session });
    const user = userEvent.setup();
    render(<Canvas client={client} sessionId={ids.session} />);
    expect(await screen.findByRole("button", { name: "Save 3 changes" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Unsaved changes, Save blocked, 3" }));
    const discard = screen.getByRole("button", { name: discardUnavailable });
    await user.click(discard);
    const dialog = within(screen.getByRole("dialog", { name: discardUnavailable + "?" }));
    expect(dialog.getByText(/permanently removes/u)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(ops(calls, "discard_unavailable_creations")).toEqual([]);

    await user.click(discard);
    await user.click(
      within(screen.getByRole("dialog", { name: discardUnavailable + "?" })).getByRole("button", {
        name: discardUnavailable,
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save 3 changes" })).toBeEnabled(),
    );
    expect(ops(calls, "discard_unavailable_creations")).toEqual([
      {
        operation: "discard_unavailable_creations",
        session_id: ids.session,
        expected_revision: revision,
        request_id: expect.any(String),
        visible_creations: [{ model_id: "m_person", record_id: ids.ada }],
      },
    ]);
    expect(screen.queryByText(/Some new records are unavailable/u)).toBeNull();
    expect(screen.getByRole("list", { name: "Pending creations" })).toBeVisible();
    expect(screen.getByText("71")).toBeVisible();
    expect(screen.getByText("83")).toBeVisible();
    expect(ops(calls, "save")).toEqual([]);
  });

  test("does not retry a discard when the visible creation set changes at the same revision", async () => {
    const { client, calls, revealAnother } = pendingCreation([ids.ada], {}, true);
    const user = userEvent.setup();
    render(<Canvas client={{ ...client, subscribe: () => () => {} }} sessionId={ids.session} />);
    await user.click(
      await screen.findByRole("button", { name: "Unsaved changes, Save blocked, 1" }),
    );
    await user.click(screen.getByRole("button", { name: discardUnavailable }));
    const dialog = within(screen.getByRole("dialog", { name: discardUnavailable + "?" }));
    await act(async () => revealAnother());
    await user.click(dialog.getByRole("button", { name: discardUnavailable }));

    expect(await screen.findByText(/Visible new records changed/u)).toBeVisible();
    expect(ops(calls, "discard_unavailable_creations")).toMatchObject([
      { visible_creations: [{ model_id: "m_person", record_id: ids.ada }] },
    ]);
    const list = within(screen.getByRole("list", { name: "Pending creations" }));
    expect(list.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Save 2 changes" })).toBeDisabled();
  });

  test("explains a hidden creation and blocks Save without losing visible edits", async () => {
    const { client, base, calls, restoreAccess } = pendingCreation([], {}, true);
    await base.session.request({ operation: "stage", ...edit(), changes: [score(ids.ada, "71")] });
    const user = userEvent.setup();
    render(<Canvas client={client} sessionId={ids.session} />);
    expect(await screen.findByRole("button", { name: "Save 1 change" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Unsaved changes/ }));
    expect(await screen.findByText(/Some new records are unavailable/)).toBeVisible();
    await act(async () => restoreAccess());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save 1 change" })).toBeEnabled(),
    );
    expect(screen.queryByText(/Some new records are unavailable/)).toBeNull();
    expect(ops(calls, "save")).toHaveLength(0);
  });

  test("a hidden creation alone never looks like an empty session", async () => {
    const { client } = pendingCreation([], {}, true);
    const user = userEvent.setup();
    render(<Canvas client={client} sessionId={ids.session} />);
    await user.click(await screen.findByRole("button", { name: "Unsaved changes, Save blocked" }));
    expect(await screen.findByText(/Some new records are unavailable/)).toBeVisible();
    expect(screen.queryByText(/No unsaved changes/)).toBeNull();
  });

  test("Save explains a blank new row and Unsaved changes still lets the person undo it", async () => {
    const { client, calls, creation } = pendingCreation();
    const user = userEvent.setup();
    render(<Canvas client={client} sessionId={ids.session} />);
    expect(await screen.findByRole("button", { name: "Save 1 change" })).toBeDisabled();
    expect(screen.getByText("Fill in or undo empty new records before saving")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Unsaved changes, 1" }));
    const list = within(await screen.findByRole("list", { name: "Pending creations" }));
    expect(list.getByText(creation.record_id)).toBeVisible();
    expect(list.getByText("By the agent")).toBeVisible();
    expect(ops(calls, "save")).toHaveLength(0);
    await user.click(list.getByRole("button", { name: /Undo creation for/u }));
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "Pending creations" })).toBeNull(),
    );
    expect(ops(calls, "unstage_create")).toHaveLength(1);
    expect(ops(calls, "save")).toHaveLength(0);
  });

  test.each([
    { target: "suggestion", fieldId: null, resolved: false },
    { target: "row", fieldId: null, resolved: false },
    { target: "field", fieldId: "f_score", resolved: true },
  ])(
    "warns about $target comments before Undo (resolved: $resolved)",
    async ({ target, fieldId, resolved }) => {
      const anchor = {
        model_id: "m_person",
        record_id: ids.ada,
        ...(fieldId === null ? {} : { field_id: fieldId }),
      };
      const { client, base, calls } = pendingCreation([ids.ada], {
        discussion: {
          ...commentThread("discussion", anchor, { resolved, empty: target === "suggestion" }),
          ...(target === "suggestion"
            ? {
                proposal: {
                  id: "suggestion",
                  changes: [score(ids.bo, "20")],
                  actor_id: "person",
                  author_kind: "human" as const,
                  author_principal: "person",
                  created_at: "2026-10-01T12:00:00Z",
                },
              }
            : {}),
        },
      });
      const { revision } = await base.session.request({
        operation: "get",
        session_id: ids.session,
      });
      const user = userEvent.setup();
      render(<Canvas client={client} sessionId={ids.session} />);
      await user.click(await screen.findByRole("button", { name: "Unsaved changes, 1" }));
      const undo = await screen.findByRole("button", { name: /Undo creation for/u });
      await user.click(undo);
      const dialog = screen.getByRole("dialog", { name: /Undo creation of/u });
      expect(dialog).toHaveTextContent("all comments and suggestions on the record and its fields");
      expect(ops(calls, "unstage_create")).toHaveLength(0);
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(undo).toBeVisible();
      expect(ops(calls, "unstage_create")).toHaveLength(0);

      await user.click(undo);
      await user.click(
        within(screen.getByRole("dialog", { name: /Undo creation of/u })).getByRole("button", {
          name: "Undo creation",
        }),
      );
      await waitFor(() =>
        expect(screen.queryByRole("list", { name: "Pending creations" })).toBeNull(),
      );
      expect(ops(calls, "unstage_create")).toMatchObject([
        {
          model_id: anchor.model_id,
          record_id: anchor.record_id,
          expected_revision: revision,
          discard_comments: true,
        },
      ]);
    },
  );

  test("undoes immediately when only empty and unrelated threads exist", async () => {
    const { client, calls } = pendingCreation([ids.ada], {
      empty: commentThread("empty", { model_id: "m_person", record_id: ids.ada }, { empty: true }),
      otherModel: commentThread("otherModel", { model_id: "m_project", record_id: ids.ada }),
      otherRow: commentThread("otherRow", { model_id: "m_person", record_id: ids.bo }),
      unit: commentThread("unit", { unit_id: "u1", model_id: "m_person" }),
    });
    const user = userEvent.setup();
    render(<Canvas client={client} sessionId={ids.session} />);
    await user.click(await screen.findByRole("button", { name: "Unsaved changes, 1" }));
    await user.click(await screen.findByRole("button", { name: /Undo creation for/u }));
    expect(screen.queryByRole("dialog", { name: /Undo creation of/u })).toBeNull();
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "Pending creations" })).toBeNull(),
    );
    expect(ops(calls, "unstage_create")).toHaveLength(1);
    expect(ops(calls, "unstage_create")[0]).not.toHaveProperty("discard_comments");
  });

  test("does not retry confirmed Undo when the reviewed revision has changed", async () => {
    const { client, base, calls } = pendingCreation([ids.ada], {
      discussion: commentThread("discussion", { model_id: "m_person", record_id: ids.ada }),
    });
    const { revision } = await base.session.request({ operation: "get", session_id: ids.session });
    const user = userEvent.setup();
    render(<Canvas client={{ ...client, subscribe: () => () => {} }} sessionId={ids.session} />);
    await user.click(await screen.findByRole("button", { name: "Unsaved changes, 1" }));
    await user.click(await screen.findByRole("button", { name: /Undo creation for/u }));
    const dialog = screen.getByRole("dialog", { name: /Undo creation of/u });
    await base.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.bo, "17")],
    });
    await user.click(within(dialog).getByRole("button", { name: "Undo creation" }));
    await screen.findByText(/session changed while reverting/u);
    expect(dialog).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Pending creations" })).toBeVisible();
    expect(ops(calls, "unstage_create")).toMatchObject([
      {
        expected_revision: revision,
        discard_comments: true,
      },
    ]);
  });

  test("requires another review when access reveals a creation without a revision bump", async () => {
    const { client, base, calls, revealAnother } = pendingCreation([ids.ada]);
    await base.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "71"), score(ids.bo, "83")],
    });
    const user = userEvent.setup();
    render(<Canvas client={client} sessionId={ids.session} />);
    await user.click(await screen.findByRole("button", { name: "Save 3 changes" }));
    await screen.findByRole("list", { name: "Pending creations" });
    await act(async () => revealAnother());
    await user.click(await screen.findByRole("button", { name: "Save 4 changes" }));
    expect(ops(calls, "save")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Save 4 changes" }));
    expect(ops(calls, "save")).toMatchObject([{ expected_change_count: 4 }]);
  });

  test("rechecks the reviewed targets when confirming a stale edit", async () => {
    const { client, base, calls, revealAnother, removeRecord } = pendingCreation([ids.ada]);
    await base.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "71"), score(ids.bo, "83"), score(ids.cy, "9")],
    });
    removeRecord("m_person", ids.cy);
    const user = userEvent.setup();
    render(<Canvas client={client} sessionId={ids.session} />);
    await user.click(await screen.findByRole("button", { name: "Save 4 changes" }));
    await user.click(screen.getByRole("button", { name: "Save 4 changes" }));
    const dialog = await screen.findByRole("dialog", { name: "Check 1 change before you Save" });
    await act(async () => revealAnother());
    await screen.findByLabelText("Save 5 changes");
    await user.click(within(dialog).getByRole("button", { name: "Save 4 changes" }));
    expect(ops(calls, "save")).toHaveLength(0);
    expect(dialog).not.toBeInTheDocument();
    expect(await screen.findByRole("list", { name: "Pending creations" })).toBeVisible();
  });

  test("ties each unnamed creation to its field changes by the same ID", async () => {
    const { client, base } = pendingCreation([ids.ada, ids.bo]);
    await base.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "71"), score(ids.bo, "83")],
    });
    const user = userEvent.setup();
    render(
      <Canvas
        client={{ ...client, data: { ...client.data, list: async () => [] } }}
        sessionId={ids.session}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Save 4 changes" }));
    const list = within(await screen.findByRole("list", { name: "Pending creations" }));
    for (const [id, value] of [
      [ids.ada, "71"],
      [ids.bo, "83"],
    ] as const) {
      expect(list.getByText(id)).toBeVisible();
      expect(screen.getByText(value).closest("li")).toHaveTextContent(id);
    }
  });

  test("does not carry creation review across an in-flight local edit", async () => {
    const { client, calls } = pendingCreation();
    const { result } = await mount(client);
    const reviewed = result.current.revision!;
    const outcome = await act(async () => {
      const staging = result.current.stage([score(ids.bo, "7")]);
      const saving = result.current.save(reviewed);
      await staging;
      return saving;
    });
    expect(outcome).toMatchObject({ ok: false, code: "revision_conflict" });
    expect(ops(calls, "save")).toHaveLength(0);
    expect(result.current.revision).toBe(reviewed + 1);
    expect(result.current.creations).toHaveLength(1);
  });

  test.each(["relation", "relation_list"] as const)(
    "Undo waits for a visible incoming %s link to be removed",
    async (relationType) => {
      const { client, base, creation, calls } = pendingCreation();
      const key = { type: "record_id", value: creation.record_id } as const;
      await base.session.request({
        operation: "stage",
        ...edit(),
        changes: [
          {
            model_id: "m_person",
            record_id: ids.bo,
            ...(relationType === "relation"
              ? { field_id: "f_manager", value: { type: relationType, value: key } }
              : { field_id: "f_reviewers", value: { type: relationType, value: [key] } }),
          },
        ],
      });
      const user = userEvent.setup();
      render(<Canvas client={client} sessionId={ids.session} />);
      await user.click(await screen.findByRole("button", { name: "Unsaved changes, 2" }));
      const list = within(await screen.findByRole("list", { name: "Pending creations" }));
      expect(list.getByText(/Remove the unsaved link from .*(Manager|Reviewers)/u)).toBeVisible();
      expect(list.getByRole("button", { name: /Undo creation for/u })).toBeDisabled();
      expect(ops(calls, "unstage_create")).toHaveLength(0);
    },
  );

  test("a Viewer sees the pending creation without an Undo action", async () => {
    const { client } = pendingCreation();
    const user = userEvent.setup();
    render(
      <Canvas
        client={{ ...client, drafts: { ...client.drafts!, canDraft: false } }}
        sessionId={ids.session}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Unsaved changes, 1" }));
    const list = within(await screen.findByRole("list", { name: "Pending creations" }));
    expect(list.queryByRole("button")).toBeNull();
  });

  test("counts a blank creation and narrows Undo to its target at the rendered revision", async () => {
    const { client, base, calls, creation } = pendingCreation();
    await base.session.request({ operation: "stage", ...edit(), changes: [score(ids.ada, "9")] });
    const { result } = await mount(client);
    expect(ops(calls, "get")[0]).toMatchObject({
      overlay: false,
      include_deletions: true,
      include_creations: true,
    });
    expect(result.current.creations).toEqual([creation]);
    expect(result.current.stagedCount).toBe(2);

    const revision = result.current.revision!;
    const outcome = await act(() => result.current.undoCreation(creation));
    expect(outcome).toEqual({ ok: true, revision: revision + 1 });
    expect(ops(calls, "unstage_create")).toEqual([
      {
        operation: "unstage_create",
        session_id: ids.session,
        expected_revision: revision,
        request_id: expect.any(String),
        model_id: creation.model_id,
        record_id: creation.record_id,
      },
    ]);
    expect(result.current.creations).toEqual([]);
    expect(result.current.stagedCount).toBe(1);
    expect(result.current.entries[0]?.record_id).toBe(ids.ada);
  });

  test("confirms a retired field on a creation with an explicit null version", async () => {
    const { client, calls, creation } = pendingCreation();
    const { result } = await mount(client);
    await act(() =>
      result.current.save(result.current.revision!, [
        {
          ...creation,
          field_id: "peers",
          value: null,
          baseline: null,
          base_version: null,
          current_version: null,
          gone: "field_archived",
          updated_at: creation.created_at,
        },
      ]),
    );
    expect(ops(calls, "save")[0]).toMatchObject({
      confirmed_stale: [
        {
          record_id: creation.record_id,
          field_id: "peers",
          current_version: null,
          gone: "field_archived",
        },
      ],
    });
  });

  test("only acknowledges creations on Save from their reviewed snapshot", async () => {
    const { client, base, calls, saves } = pendingCreation();
    const { result } = await mount(client);
    const older = result.current.revision!;
    await act(() =>
      base.session.request({ operation: "stage", ...edit(), changes: [score(ids.ada, "9")] }),
    );
    await waitFor(() => expect(result.current.revision).toBe(older + 1));

    expect(await act(() => result.current.save(older))).toMatchObject({
      ok: false,
      code: "revision_conflict",
    });
    expect(ops(calls, "save")[0]).not.toHaveProperty("include_creations");
    expect(saves).toEqual([]);
    expect(result.current.creations).toHaveLength(1);

    expect(await act(() => result.current.save(older + 1))).toMatchObject({ ok: true });
    expect(ops(calls, "save")[1]).toMatchObject({
      expected_revision: older + 1,
      include_creations: true,
      expected_change_count: 2,
    });
    expect(result.current.creations).toEqual([]);
  });

  test("a creation read refusal clears the snapshot without offering deletion recovery", async () => {
    const { client, calls, creation, denyRead } = pendingCreation();
    const { result } = await mount(client);
    expect(result.current.creations).toEqual([creation]);

    denyRead();
    await act(() => result.current.reload());
    expect(result.current.status).toBe("error");
    expect(result.current.creations).toEqual([]);
    expect(result.current.undoAllDeletions).toBeNull();
    expect(ops(calls, "get").at(-1)).toEqual({
      operation: "get",
      session_id: ids.session,
      overlay: false,
      include_deletions: true,
    });
  });
});

describe("useCanvasSession: Save", () => {
  test("passes the revision shown and the confirmed stale entries, never a mode, and reads how it saved", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9"), score(ids.bo, "9")],
    });
    m.writeCanonical("m_person", ids.ada, { f_name: text("Ada L") });
    const { client, calls } = recording(m.client);
    const { result } = await mount(client);
    const stale = result.current.entries.find((e) => e.stale)!;
    expect(stale.record_id).toBe(ids.ada);

    const outcome = await act(() => result.current.save(result.current.revision!, [stale]));
    expect(outcome).toMatchObject({ ok: true, changeSetId: 1, published: false });
    expect(ops(calls, "save")[0]).not.toHaveProperty("mode");
    expect(ops(calls, "save")[0]).not.toHaveProperty("expected_mode");
    expect(ops(calls, "save")[0]).not.toHaveProperty("include_creations");
    expect(ops(calls, "save")).toEqual([
      expect.objectContaining({
        expected_revision: 2,
        confirmed_stale: [
          {
            model_id: "m_person",
            record_id: ids.ada,
            field_id: "f_score",
            current_version: stale.current_version,
          },
        ],
      }),
    ]);
    expect(result.current.entries).toEqual([]);
  });

  test("Save at the revision the user reviewed is refused once anything changed, and nothing is saved", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9")],
    });
    const { result } = await mount(m.client);
    const reviewed = result.current.revision!;
    // While the confirmation is open, the agent stages more and the canvas re-reads.
    await act(() =>
      m
        .asAgent(ids.turn1)
        .request({ operation: "stage", ...edit(), changes: [score(ids.bo, "9")] }),
    );
    await waitFor(() => expect(result.current.revision).toBe(3));
    expect(await act(() => result.current.save(reviewed))).toMatchObject({
      ok: false,
      code: "revision_conflict",
    });
    expect(m.saves).toEqual([]);
  });

  test("Save waits for the person's own stage in flight and saves it at the revision it settled at", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9")],
    });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client: CanvasClient = {
      ...m.client,
      session: {
        request: async (input) => {
          if (input.operation === "stage") await held;
          return m.client.session.request(input);
        },
      },
    };
    const recorded = recording(client);
    const { result } = await mount(recorded.client);
    const reviewed = result.current.revision!;
    let staging!: Promise<unknown>;
    let saving!: Promise<unknown>;
    act(() => {
      // A blur commits a stage; Save is clicked in the same tick.
      staging = result.current.stage([score(ids.bo, "7")]);
      saving = result.current.save(reviewed);
    });
    expect(m.saves).toEqual([]);
    release();
    const outcome = await act(async () => {
      await staging;
      return saving;
    });
    expect(outcome).toMatchObject({ ok: true, changeSetId: 1 });
    expect(ops(recorded.calls, "save")).toMatchObject([{ expected_change_count: 2 }]);
    expect(m.saves).toHaveLength(1);
    expect(m.saves[0]!.revision).toBe(reviewed + 1);
    expect(m.saves[0]!.entries.map((entry) => entry.record_id).sort()).toEqual(
      [ids.ada, ids.bo].sort(),
    );
    expect(result.current.entries).toEqual([]);
  });

  test("a stage of the person's that fails while an agent stages saves nothing and shows the change", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9")],
    });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client: CanvasClient = {
      ...m.client,
      session: {
        request: async (input) => {
          if (input.operation === "stage") {
            await held;
            throw Object.assign(new Error("refused"), {
              envelope: { code: "contract_validation_failed", message: "refused" },
            });
          }
          return m.client.session.request(input);
        },
      },
      subscribe: () => () => {},
    };
    const { result } = await mount(client);
    const reviewed = result.current.revision!;
    let staging!: Promise<unknown>;
    let saving!: Promise<unknown>;
    act(() => {
      staging = result.current.stage([score(ids.bo, "7")]);
      saving = result.current.save(reviewed);
    });
    // The agent's stage commits the next revision; the person's fails.
    await m
      .asAgent(ids.turn1)
      .request({ operation: "stage", ...edit(), changes: [score(ids.cy, "5")] });
    release();
    const outcome = await act(async () => {
      await staging;
      return saving;
    });
    expect(outcome).toMatchObject({ ok: false, code: "revision_conflict" });
    expect(m.saves).toEqual([]);
    // Refreshed: the agent's change is shown for review.
    expect(result.current.revision).toBe(reviewed + 1);
    expect(result.current.entries.map((entry) => entry.record_id).sort()).toEqual(
      [ids.ada, ids.cy].sort(),
    );
  });

  test("a conflict re-reads and is not re-applied", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9")],
    });
    const { client, calls } = recording(m.client, { silent: true });
    const { result } = await mount(client);
    await m
      .asAgent(ids.turn1)
      .request({ operation: "stage", ...edit(), changes: [score(ids.bo, "9")] });

    const outcome = await act(() => result.current.save(result.current.revision!));
    expect(outcome).toMatchObject({ ok: false, code: "revision_conflict" });
    expect(ops(calls, "save")).toHaveLength(1);
    expect(result.current.revision).toBe(3);
    expect(result.current.entries).toHaveLength(2);
    expect(m.saves).toEqual([]);
  });

  test("an unanswered Save is outcome-unknown and re-reads", async () => {
    const m = memory();
    await m.client.session.request({
      operation: "stage",
      ...edit(),
      changes: [score(ids.ada, "9")],
    });
    const { client, calls } = recording({
      ...m.client,
      session: {
        request: (input) =>
          input.operation === "save"
            ? Promise.reject(new TypeError("network"))
            : m.client.session.request(input),
      },
    });
    const { result } = await mount(client);
    const reads = ops(calls, "get").length;
    expect(await act(() => result.current.save(result.current.revision!))).toMatchObject({
      ok: false,
      code: "outcome_unknown",
    });
    expect(ops(calls, "get").length).toBe(reads + 1);
    expect(ops(calls, "save")).toHaveLength(1);
  });
});

describe("useCanvasSession: Pull and Dismiss", () => {
  async function proposed() {
    const m = memory();
    await m.client.session.request({
      operation: "thread_open",
      ...guard(1),
      thread_id: "t",
      anchor: { unit_id: "u1" },
    });
    await m.asAgent(ids.turn1).request({
      operation: "propose",
      ...guard(2),
      thread_id: "t",
      changes: [score(ids.ada, "8")],
    });
    const recorded = recording(m.client, { silent: true });
    const hook = await mount(recorded.client);
    return { m, ...recorded, ...hook };
  }

  test("after an unrelated revision, an unchanged proposal is pulled again with a new request id", async () => {
    const { m, calls, result } = await proposed();
    expect(result.current.threads[0]?.proposal?.changes).toHaveLength(1);
    await m
      .asAgent(ids.turn1)
      .request({ operation: "stage", ...edit(), changes: [score(ids.bo, "9")] });

    expect(await act(() => result.current.pull("t"))).toMatchObject({ ok: true });
    const pulls = ops(calls, "pull");
    expect(pulls.map((p) => p.expected_revision)).toEqual([3, 4]);
    expect(pulls[0]!.request_id).not.toBe(pulls[1]!.request_id);
    expect(result.current.entries.find((e) => e.record_id === ids.ada)).toMatchObject({
      thread_id: "t",
    });
  });

  test("a changed proposal is reported, not resolved", async () => {
    const { m, calls, result } = await proposed();
    await m.asAgent(ids.turn1).request({
      operation: "propose",
      ...guard(3),
      thread_id: "t",
      changes: [score(ids.ada, "7")],
    });

    expect(await act(() => result.current.dismiss("t"))).toMatchObject({
      ok: false,
      code: "proposal_changed",
    });
    expect(ops(calls, "dismiss")).toHaveLength(1);
    expect(result.current.threads[0]?.proposal?.changes[0]?.value).toEqual(num("7"));
  });
});
