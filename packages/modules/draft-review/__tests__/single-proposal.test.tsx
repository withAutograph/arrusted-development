import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { ToastProvider } from "@autograph/components";
import type { ChangeSetDiff, KernelClient } from "@contracts";

import { useDraftReview } from "../index";

type Status = "draft" | "mainline" | "discarded";

function summary(id: number, status: Status = "draft") {
  return {
    id,
    status,
    actor_id: "another-author",
    source_kind: "work_session",
    created_at: "2026-01-01T00:00:00Z",
    notes: `Proposal ${id}`,
    ...(status === "discarded" ? { replaced_by_change_set_id: id + 1 } : {}),
  };
}

function diff(id: number): ChangeSetDiff {
  return {
    change_set_id: id,
    source_change_set_id: id,
    records: [
      {
        model_id: "equipment",
        record_id: `record-${id}`,
        version_id: `version-${id}`,
        change_set_id: id,
        stage: "draft",
        effective_start: "2026-01-01",
        before_tombstones_record: false,
        after_tombstones_record: false,
        before_untombstones_record: false,
        after_untombstones_record: false,
        fields: [],
        custom_fields: [],
      },
    ],
  };
}

function setup(
  get = vi.fn(async (id: number) => summary(id)),
  decision?: ChangeSetDiff["decision"],
) {
  const getJson = vi.fn(async (path: string) => {
    throw new Error(`Unexpected GET ${path}`);
  });
  const postJson = vi.fn(async (path: string, body: { change_set_id: number }) => {
    if (path === "/api/diff") return { ...diff(body.change_set_id), decision };
    if (path === "/api/draft/approve" || path === "/api/draft/discard") return { ok: true };
    throw new Error(`Unexpected POST ${path}`);
  });
  const client = { getJson, postJson } as KernelClient;
  const rendered = renderHook(
    ({ id }) =>
      useDraftReview({
        client,
        scope: { appId: "app", customerId: "customer" },
        schema: null,
        primaryModel: "equipment",
        defaultChangeTypeId: "update",
        rejected: true,
        ...(decision ? { historyDecisions: {} } : {}),
        proposal: { id, get: (target) => get(target) },
      }),
    { initialProps: { id: 42 }, wrapper: ToastProvider },
  );
  const requests = () => postJson.mock.calls.map(([path, body]) => [path, body.change_set_id]);
  return { ...rendered, get, getJson, postJson, requests };
}

describe("single-proposal Review", () => {
  it("refreshes a pending summary if the diff already records a decision", async () => {
    const get = vi.fn(async (id: number) => summary(id, "mainline"));
    get.mockResolvedValueOnce(summary(42));
    const { result } = setup(get, {
      actor_id: "jamie",
      decided_at: "2026-01-02T00:00:00Z",
      outcome: "approved",
    });
    await waitFor(() => expect(result.current.cards).toHaveLength(1));
    expect(result.current.cards[0]?.status).toBe("published");
    expect(get.mock.calls).toEqual([[42], [42]]);
  });

  it.each([
    ["onPublish", "/api/draft/approve", "mainline", "published"],
    ["onDiscard", "/api/draft/discard", "discarded", "rejected"],
  ] as const)(
    "refreshes only this proposal once after %s",
    async (action, path, status, outcome) => {
      const { result, get, getJson, postJson, requests } = setup();
      await waitFor(() =>
        expect(result.current.cards).toMatchObject([
          {
            status: "draft",
            author_id: "another-author",
            rows: [{ record_id: "record-42" }],
          },
        ]),
      );
      expect(postJson).toHaveBeenCalledWith(
        "/api/diff",
        expect.objectContaining({ app_id: "app", customer_id: "customer", change_set_id: 42 }),
      );

      get.mockResolvedValueOnce(summary(42, status));
      await act(async () => expect(await result.current[action](42)).toBe(true));

      expect(result.current.cards).toMatchObject([
        { status: outcome, rows: [{ record_id: "record-42" }] },
      ]);
      expect(get.mock.calls).toEqual([[42], [42]]);
      expect(getJson).not.toHaveBeenCalled();
      expect(requests()).toEqual([
        ["/api/diff", 42],
        [path, 42],
        ["/api/diff", 42],
      ]);
    },
  );

  it("clears the old target while loading and ignores a late response for it", async () => {
    const { result, rerender, get, getJson, requests } = setup();
    await waitFor(() => expect(result.current.cards).toHaveLength(1));

    const old = Promise.withResolvers<ReturnType<typeof summary>>();
    const next = Promise.withResolvers<ReturnType<typeof summary>>();
    get.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    let reload!: Promise<void>;
    act(() => {
      reload = result.current.reload();
    });
    rerender({ id: 50 });
    expect(result.current.cards).toEqual([]);

    await act(async () => next.resolve(summary(50, "discarded")));
    await act(async () => {
      old.resolve(summary(42));
      await reload;
    });
    expect(result.current.cards).toMatchObject([
      { status: "rejected", rows: [{ record_id: "record-50" }] },
    ]);
    expect(get.mock.calls).toEqual([[42], [42], [50]]);
    expect(getJson).not.toHaveBeenCalled();
    expect(requests()).toContainEqual(["/api/diff", 50]);
    expect(requests().every(([path, id]) => path === "/api/diff" && (id === 42 || id === 50))).toBe(
      true,
    );
  });

  it("clears an existing card when a reload loses access to the diff", async () => {
    const { result, get, getJson, postJson, requests } = setup();
    await waitFor(() => expect(result.current.cards).toHaveLength(1));

    const denied = new Error("Diff unavailable");
    postJson.mockRejectedValueOnce(denied);
    await act(async () => result.current.reload());

    expect(result.current.cards).toEqual([]);
    expect(result.current[result.current.tab].error).toBe(denied);
    expect(get.mock.calls).toEqual([[42], [42]]);
    expect(getJson).not.toHaveBeenCalled();
    expect(requests()).toEqual([
      ["/api/diff", 42],
      ["/api/diff", 42],
    ]);
  });
});
