import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  WorkDeletion,
  WorkSessionRequest,
  WorkSessionResult,
} from "@autograph/generated-app-runtime/data";
import { expect, test, vi } from "vite-plus/test";

import { Canvas } from "../canvas";
import { useCanvasSession } from "../use-canvas-session";
import type { CanvasClient } from "../client";
import { edit, ids, memory, num, text } from "./fixture";

const asOf = "2026-10-01";
const modelId = "m_person";
const cyScore = { model_id: modelId, record_id: ids.cy, field_id: "f_score", value: num("42") };

function deletion(recordId: string, note: string, stale = false): WorkDeletion {
  return {
    model_id: modelId,
    record_id: recordId,
    base_version: ids.turn1,
    as_of: asOf,
    source: "agent",
    actor_id: "agent",
    author_principal: "agent",
    author_kind: "agent",
    turn_id: ids.turn1,
    note,
    created_at: "2026-10-02T12:00:00Z",
    updated_at: "2026-10-02T12:00:00Z",
    stale,
    current_version: stale ? ids.turn2 : ids.turn1,
  };
}

/** Adds the deletion wire projection around the unchanged memory client. */
function pendingDeletions(
  initial: WorkDeletion[],
  failure?: "deletion denied" | "session denied" | "offline",
  recoveryDelay?: Promise<void>,
) {
  const scenario = memory({ drafts: true, canApprove: false });
  const base = scenario.client;
  const header = () => base.session.request({ operation: "get", ...edit(), overlay: false });
  const calls: WorkSessionRequest[] = [];
  let pending = initial;
  const client: CanvasClient = {
    ...base,
    session: {
      async request<R extends WorkSessionRequest>(input: R): Promise<WorkSessionResult<R>> {
        calls.push(input);
        if (input.operation === "get" && input.overlay === false) {
          if (input.include_deletions && failure === "offline") throw new Error("Connection lost");
          if (
            failure === "session denied" ||
            (failure === "deletion denied" && input.include_deletions && pending.length > 0)
          ) {
            const message = `Read denied: ${pending[0]?.record_id}, ${pending[0]?.note}`;
            throw Object.assign(new Error(message), {
              envelope: { code: "authorization_denied", message },
            });
          }
          if (input.include_deletions) {
            const snapshot = await header();
            return { ...snapshot, deletions: pending } as WorkSessionResult<R>;
          }
        }
        if (input.operation === "unstage_delete" || input.operation === "discard_deletions") {
          if (input.operation === "discard_deletions") await recoveryDelay;
          const removed =
            input.operation === "unstage_delete"
              ? { model_id: input.model_id, record_id: input.record_id }
              : null;
          const previous = pending;
          pending =
            removed === null
              ? []
              : pending.filter(
                  (row) => row.model_id !== removed.model_id || row.record_id !== removed.record_id,
                );
          try {
            // Advance the real session so its guard and paged edits share the projection's revision.
            const { revision } = await base.session.request({
              operation: "pin",
              session_id: input.session_id,
              expected_revision: input.expected_revision,
              request_id: input.request_id,
              pinned: false,
            });
            return (
              removed === null ? { revision } : { revision, removed: [removed] }
            ) as WorkSessionResult<R>;
          } catch (error) {
            pending = previous;
            throw error;
          }
        }
        if (input.operation === "save" && pending.length > 0) {
          expect(input.include_deletions).toBe(true);
          const previous = pending;
          pending = [];
          try {
            return await base.session.request(input);
          } catch (error) {
            pending = previous;
            throw error;
          }
        }
        return base.session.request(input);
      },
    },
  };
  return { ...scenario, client, calls, header, base };
}

const paneName = "Unsaved changes";
const saveCalls = (calls: readonly WorkSessionRequest[]) =>
  calls.filter((input) => input.operation === "save");
const recoveryCalls = (calls: readonly WorkSessionRequest[]) =>
  calls.filter((input) => input.operation === "discard_deletions");
const recoveryAction = "Undo all pending deletions";
const privateNote = "Restricted deletion reason";

test("a writer can reopen a session after recovering inaccessible deletions and keeps the field edit", async () => {
  let finish!: () => void;
  const delay = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { base, client, calls, header } = pendingDeletions(
    [deletion(ids.ada, privateNote)],
    "deletion denied",
    delay,
  );
  await base.session.request({ operation: "stage", ...edit(), changes: [cyScore] });
  const { revision } = await header();
  const user = userEvent.setup();
  render(<Canvas client={client} sessionId={ids.session} />);

  const undo = await screen.findByRole("button", { name: recoveryAction });
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(document.body).not.toHaveTextContent(privateNote);
  expect(document.body).not.toHaveTextContent(ids.ada);
  expect(calls.filter((input) => input.operation === "get").slice(-3)).toEqual([
    {
      operation: "get",
      ...edit(),
      overlay: false,
      include_deletions: true,
      include_creations: true,
    },
    { operation: "get", ...edit(), overlay: false, include_deletions: true },
    { operation: "get", ...edit(), overlay: false },
  ]);
  expect(recoveryCalls(calls)).toEqual([]);

  await user.dblClick(undo);
  expect(undo).toBeDisabled();
  expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
  finish();
  const changes = await screen.findByRole("button", { name: "Unsaved changes, 1" });
  expect(recoveryCalls(calls)).toEqual([
    {
      operation: "discard_deletions",
      session_id: ids.session,
      expected_revision: revision,
      request_id: expect.any(String),
    },
  ]);
  expect(screen.queryByRole("button", { name: recoveryAction })).toBeNull();
  expect((await base.session.request({ operation: "entries", ...edit() })).entries).toMatchObject([
    cyScore,
  ]);
  await user.click(changes);
  const pane = within(await screen.findByRole("dialog", { name: paneName }));
  expect(await pane.findByText("Cy")).toBeVisible();
  expect(pane.queryByRole("list", { name: "Pending deletions" })).toBeNull();
});

test.each([
  ["deletion denied", false],
  ["session denied", true],
  ["offline", true],
] as const)("keeps recovery read-only after %s with canDraft=%s", async (failure, canDraft) => {
  const { client, calls } = pendingDeletions([deletion(ids.ada, privateNote)], failure);
  render(
    <Canvas
      client={{ ...client, drafts: { ...client.drafts!, canDraft } }}
      sessionId={ids.session}
    />,
  );

  expect(await screen.findByRole("button", { name: "Try again" })).toBeVisible();
  expect(screen.queryByRole("button", { name: recoveryAction })).toBeNull();
  expect(document.body).not.toHaveTextContent(privateNote);
  expect(document.body).not.toHaveTextContent(ids.ada);
  expect(recoveryCalls(calls)).toEqual([]);
});

test("undoes only the stale deletion and saves the reviewed deletion with the unrelated edit", async () => {
  const { base, client, calls, header, saves } = pendingDeletions([
    deletion(ids.ada, "Duplicate entry", true),
    deletion(ids.bo, "Superseded entry"),
  ]);
  await base.session.request({ operation: "stage", ...edit(), changes: [cyScore] });
  const beforeUndo = (await header()).revision;
  const user = userEvent.setup();
  render(<Canvas client={client} sessionId={ids.session} />);

  const pill = await screen.findByRole("button", { name: "Unsaved changes, 3" });
  expect(screen.getByRole("button", { name: "Save 3 changes" })).toBeDisabled();
  expect(saveCalls(calls)).toEqual([]);

  await user.click(pill);
  const pane = within(await screen.findByRole("dialog", { name: paneName }));
  const deletions = within(pane.getByRole("list", { name: "Pending deletions" }));
  expect(pane.getByText("Delete record")).toBeVisible();
  expect(deletions.getByText("Changed since staging")).toBeVisible();
  expect(deletions.getByText("Duplicate entry")).toBeVisible();
  await user.click(await deletions.findByRole("button", { name: /Undo deletion for Ada/u }));

  expect(calls.filter((input) => input.operation === "unstage_delete")).toEqual([
    {
      operation: "unstage_delete",
      session_id: ids.session,
      expected_revision: beforeUndo,
      request_id: expect.any(String),
      model_id: modelId,
      record_id: ids.ada,
    },
  ]);
  const remaining = await screen.findByRole("button", { name: "Unsaved changes, 2" });
  expect(deletions.queryByText("Duplicate entry")).toBeNull();
  expect(deletions.getByText("Superseded entry")).toBeVisible();
  const { entries } = await base.session.request({ operation: "entries", ...edit() });
  expect(entries).toMatchObject([cyScore]);

  await user.click(remaining);
  expect(screen.queryByRole("dialog", { name: paneName })).toBeNull();
  const save = screen.getByRole("button", { name: "Save 2 changes" });
  await user.click(save);
  expect(await screen.findByRole("dialog", { name: paneName })).toBeVisible();
  expect(await screen.findByText(/2 unsaved changes not shown on canvas/u)).toBeVisible();
  expect(saveCalls(calls)).toEqual([]);
  await user.click(save);

  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saveCalls(calls)).toMatchObject([
    {
      operation: "save",
      expected_revision: beforeUndo + 1,
      include_deletions: true,
      expected_change_count: 2,
    },
  ]);
  expect(saves[0]?.entries).toMatchObject([cyScore]);
  await screen.findByRole("button", { name: paneName });
});

test("an unseen revision between Save clicks needs another inspection", async () => {
  const { base, client, calls, header, saves } = pendingDeletions([
    deletion(ids.bo, "Superseded entry"),
  ]);
  const user = userEvent.setup();
  render(<Canvas client={client} sessionId={ids.session} />);

  await screen.findByRole("button", { name: "Unsaved changes, 1" });
  await user.click(screen.getByRole("button", { name: "Save 1 change" }));
  const pane = within(await screen.findByRole("dialog", { name: paneName }));
  expect(await pane.findByText(/1 unsaved change not shown on canvas/u)).toBeVisible();
  expect(saveCalls(calls)).toEqual([]);

  await act(() => base.session.request({ operation: "stage", ...edit(), changes: [cyScore] }));
  const save = await screen.findByRole("button", { name: "Save 2 changes" });
  const reviewed = (await header()).revision;
  await user.click(save);
  expect(await screen.findByText(/2 unsaved changes not shown on canvas/u)).toBeVisible();
  expect(saveCalls(calls)).toEqual([]);

  await user.click(save);
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saveCalls(calls)).toMatchObject([
    { expected_revision: reviewed, include_deletions: true },
  ]);
  await screen.findByRole("button", { name: paneName });
});

test("a viewer can inspect a deletion-only proposal and its published record name", async () => {
  const { client, calls, seedDraft } = pendingDeletions([deletion(ids.bo, "Superseded entry")]);
  seedDraft({
    actorId: "another-person",
    changes: [
      { model_id: modelId, record_id: ids.bo, field_id: "f_name", value: text("Pending Bo") },
    ],
  });
  const list = vi.spyOn(client.data, "list");
  render(
    <Canvas
      client={{ ...client, drafts: { ...client.drafts!, canDraft: false } }}
      sessionId={ids.session}
    />,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Unsaved changes, 1" }));

  const pane = within(await screen.findByRole("dialog", { name: paneName }));
  const deletions = within(pane.getByRole("list", { name: "Pending deletions" }));
  expect(await deletions.findByText("Bo")).toBeVisible();
  expect(deletions.getByText("Person")).toBeVisible();
  expect(deletions.getByText("By the agent")).toBeVisible();
  expect(deletions.getByText(asOf)).toBeVisible();
  expect(deletions.getByText("Superseded entry")).toBeVisible();
  expect(deletions.queryByText("Pending Bo")).toBeNull();
  expect(deletions.queryByRole("button", { name: /Undo/u })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Save/u })).toBeNull();
  expect(list).toHaveBeenCalledWith(modelId, {
    includePendingDrafts: false,
    asOf,
    select: ["id", "name"],
    where: [{ field: "id", op: "in", value: [ids.bo] }],
    limit: 1,
  });
  expect(calls).toContainEqual({
    operation: "get",
    ...edit(),
    overlay: false,
    include_deletions: true,
    include_creations: true,
  });
});

test("same-name deletions can be distinguished without hovering", async () => {
  const { client } = pendingDeletions([deletion(ids.ada, ""), deletion(ids.bo, "")]);
  vi.spyOn(client.data, "list").mockResolvedValue([
    { id: ids.ada, name: "Sam" },
    { id: ids.bo, name: "Sam" },
  ]);
  render(<Canvas client={client} sessionId={ids.session} />);
  await userEvent.setup().click(await screen.findByRole("button", { name: "Unsaved changes, 2" }));
  const list = within(await screen.findByRole("list", { name: "Pending deletions" }));
  expect(await list.findAllByText("Sam")).toHaveLength(2);
  for (const id of [ids.ada, ids.bo]) {
    const row = within(list.getByText(id).closest("li")!);
    expect(row.getByRole("button", { name: `Undo deletion for Sam (${id})` })).toBeVisible();
  }
});

test("a Viewer sees the record reference when the published title is empty", async () => {
  const { client } = pendingDeletions([deletion(ids.ada, "")]);
  vi.spyOn(client.data, "list").mockResolvedValue([{ id: ids.ada, name: "" }]);
  render(
    <Canvas
      client={{ ...client, drafts: { ...client.drafts!, canDraft: false } }}
      sessionId={ids.session}
    />,
  );
  await userEvent.setup().click(await screen.findByRole("button", { name: "Unsaved changes, 1" }));
  const list = within(await screen.findByRole("list", { name: "Pending deletions" }));
  expect(await list.findByText("Untitled Person")).toBeVisible();
  expect(list.getByText(ids.ada)).toBeVisible();
});

test("a queued offline reload cannot bring back a denied deletion snapshot", async () => {
  const { client, header } = pendingDeletions([deletion(ids.ada, privateNote)]);
  const { result } = renderHook(() => useCanvasSession(client, ids.session));
  await waitFor(() => expect(result.current.deletions[0]?.note).toBe(privateNote));
  const plain = await header();
  let finish!: () => void;
  const delay = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const request = vi.spyOn(client.session, "request");
  request
    .mockRejectedValueOnce(
      Object.assign(new Error("Denied"), {
        envelope: { code: "authorization_denied" },
      }),
    )
    .mockImplementationOnce(async () => {
      await delay;
      return plain;
    })
    .mockRejectedValueOnce(new Error("Offline"));
  let pending!: Promise<void[]>;
  await act(async () => {
    pending = Promise.all([result.current.reload(), result.current.reload()]);
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(result.current.session).toBeNull();
  expect(result.current.deletions).toEqual([]);
  await act(async () => {
    finish();
    await pending;
  });
  expect(request).toHaveBeenCalledTimes(3);
  expect(result.current.error).toMatchObject({ message: "Offline" });
  expect(result.current.session).toBeNull();
  expect(result.current.deletions).toEqual([]);
  await act(() => result.current.reload());
  expect(result.current.deletions[0]?.note).toBe(privateNote);
});

test.each(["app_access_required", "auth_required", "tenant_required"])(
  "host refusal %s clears the snapshot without offering deletion recovery",
  async (code) => {
    const { client } = pendingDeletions([deletion(ids.ada, privateNote)]);
    const { result } = renderHook(() => useCanvasSession(client, ids.session));
    await waitFor(() => expect(result.current.deletions[0]?.note).toBe(privateNote));
    const request = vi
      .spyOn(client.session, "request")
      .mockRejectedValueOnce(Object.assign(new Error("Access required"), { envelope: { code } }));
    await act(() => result.current.reload());
    expect(request).toHaveBeenCalledTimes(1);
    expect(result.current.session).toBeNull();
    expect(result.current.deletions).toEqual([]);
    expect(result.current.undoAllDeletions).toBeNull();
  },
);
