import { act, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { ToastProvider } from "@autograph/components";
import type { KernelClient } from "@contracts";

import { useDraftReview } from "../index";

function reviewClient(id: number) {
  const getJson = vi.fn(async () => []);
  const postJson = vi.fn(async (path: string, _body: unknown) => {
    if (path === "/api/activity") {
      return [
        { change_set_id: id, created_at: "2026-01-01", source_kind: "user", actor_id: "author" },
      ];
    }
    return { records: [] };
  });
  return { getJson, postJson, client: { getJson, postJson } as KernelClient };
}

function readPublished(mock: ReturnType<typeof reviewClient>) {
  return mock.postJson.mock.calls.filter(([path]) => path === "/api/activity").length;
}

describe("deferred Review history", () => {
  it("clears visited history on a scope or client change and ignores an old response", async () => {
    const first = reviewClient(11);
    const next = reviewClient(22);
    let scopeResolve: (value: { records: [] }) => void = () => {};
    const firstDiff = new Promise<{ records: [] }>((resolve) => {
      scopeResolve = resolve;
    });
    const read = first.postJson.getMockImplementation()!;
    first.postJson.mockImplementation(async (path, body) =>
      path === "/api/diff" && (body as { customer_id: string }).customer_id === "original"
        ? firstDiff
        : read(path, body),
    );

    const historyOnNewClientRender: number[][] = [];
    const { result, rerender } = renderHook(
      ({ client, customerId }: { client: KernelClient; customerId: string }) => {
        const controller = useDraftReview({
          client,
          scope: { appId: "app", customerId },
          schema: null,
          primaryModel: "",
          defaultChangeTypeId: "",
          rejected: true,
          deferHistory: true,
        });
        if (client === next.client) {
          historyOnNewClientRender.push(controller.published.data.map(({ draft }) => draft.id));
        }
        return controller;
      },
      {
        initialProps: { client: first.client, customerId: "original" },
        wrapper: ({ children }: { children: ReactNode }) => (
          <ToastProvider>{children}</ToastProvider>
        ),
      },
    );

    act(() => result.current.setTab("published"));
    await waitFor(() =>
      expect(first.postJson).toHaveBeenCalledWith("/api/diff", {
        app_id: "app",
        customer_id: "original",
        change_set_id: 11,
      }),
    );
    expect(result.current.historyCountsKnown?.published).toBe(false);

    rerender({ client: first.client, customerId: "new-scope" });
    expect(result.current.tab).toBe("drafts");
    await act(async () => scopeResolve({ records: [] }));
    expect(result.current.published.data).toEqual([]);
    expect(readPublished(first)).toBe(1);

    act(() => result.current.setTab("published"));
    await waitFor(() => {
      expect(result.current.published.data.map(({ draft }) => draft.id)).toEqual([11]);
    });
    expect(readPublished(first)).toBe(2);
    expect(result.current.historyCountsKnown?.published).toBe(true);

    rerender({ client: next.client, customerId: "new-scope" });
    expect(result.current.tab).toBe("drafts");
    expect(result.current.historyCountsKnown?.published).toBe(false);
    expect(historyOnNewClientRender).not.toHaveLength(0);
    expect(historyOnNewClientRender.every((ids) => ids.length === 0)).toBe(true);
    expect(readPublished(next)).toBe(0);

    act(() => result.current.setTab("published"));
    await waitFor(() => {
      expect(result.current.published.data.map(({ draft }) => draft.id)).toEqual([22]);
    });
    expect(readPublished(next)).toBe(1);
  });
});
