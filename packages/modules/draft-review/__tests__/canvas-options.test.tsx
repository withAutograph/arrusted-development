// The public Review defaults and options the Canvas Review mode uses.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { ToastProvider } from "@autograph/components";
import type {
  ChangeSetDiff,
  DraftSummary,
  FieldValue,
  KernelClient,
  MoneyRatePeriod,
  Schema,
} from "@contracts";

import {
  DraftReviewSurface,
  useDraftReview,
  type UseDraftReviewConfig,
  type DraftReviewController,
  type DraftReviewSurfaceProps,
  type RenderDiffCell,
} from "../index";

const schema: Schema = {
  app_id: "canvas",
  customer_id: "canvas",
  version: "test",
  change_types: [],
  models: [
    {
      id: "m_project",
      kind: "entity",
      label: "Project",
      fields: [
        { id: "f_budget", label: "Budget", type: "number", required: false },
        { id: "f_status", label: "Status", type: "text", required: false },
        { id: "f_rate", label: "Rate", type: "money_rate", required: false },
        { id: "f_labels", label: "Labels", type: "text_list", required: false },
      ],
    },
    {
      id: "m_person",
      temporal: "timeless",
      kind: "entity",
      label: "Person",
      fields: [{ id: "f_role", label: "Role", type: "text", required: false }],
    },
  ],
};

const summary = (id: number, actor: string, notes: string | null = null): DraftSummary => ({
  id,
  schema_revision_id: "1",
  actor_id: actor,
  source_kind: "work_session",
  source_ref: null,
  change_type_id: null,
  notes,
  created_at: "2026-10-29T14:05:00Z",
});

const diff = (id: number, model: string, field: string, after: string): ChangeSetDiff => ({
  change_set_id: id,
  source_change_set_id: id,
  records: [
    {
      model_id: model,
      record_id: `r-${id}`,
      version_id: `v-${id}`,
      change_set_id: id,
      stage: "draft",
      effective_start: "2026-10-01",
      before_tombstones_record: false,
      after_tombstones_record: false,
      before_untombstones_record: false,
      after_untombstones_record: false,
      fields: [
        {
          field_id: field,
          before: null,
          after:
            field === "f_role" ? { type: "text", value: after } : { type: "number", value: after },
        },
      ],
      custom_fields: [],
    },
  ],
});

function fakeClient(overrides: Record<number, ChangeSetDiff> = {}) {
  const drafts = [summary(1, "ravi"), summary(2, "mei"), summary(3, "mei")];
  const rejected = [{ ...summary(4, "ravi"), discard_reason: "Too big for this quarter." }];
  const diffs: Record<number, ChangeSetDiff> = {
    1: diff(1, "m_project", "f_budget", "120000"),
    2: diff(2, "m_project", "f_budget", "90000"),
    3: diff(3, "m_person", "f_role", "Lead"),
    4: diff(4, "m_project", "f_budget", "500000"),
    ...overrides,
  };
  const get = async (path: string) => {
    if (path === "/api/drafts") return drafts;
    if (path === "/api/drafts/rejected") return rejected;
    throw new Error(`unexpected ${path}`);
  };
  const post = async (path: string, body: unknown) => {
    const id = (body as { change_set_id: number }).change_set_id;
    if (path === "/api/diff") return diffs[id] ?? diff(id, "m_project", "f_budget", "1");
    if (path === "/api/activity")
      // As the kernel: only the source kinds asked for.
      return [
        {
          change_set_id: 5,
          status: "mainline",
          actor_id: "ravi",
          source_kind: "work_session",
          source_ref: null,
          change_type_id: null,
          notes: null,
          created_at: "2026-10-28T10:00:00Z",
          applied_at: "2026-10-28T11:00:00Z",
          touched_record_count: 1,
        },
      ].filter((entry) =>
        ((body as { source_kinds?: string[] }).source_kinds ?? []).includes(entry.source_kind),
      );
    return { ok: true };
  };
  return { getJson: vi.fn(get), postJson: vi.fn(post), get, post } as KernelClient & {
    get: typeof get;
    post: typeof post;
    getJson: ReturnType<typeof vi.fn>;
    postJson: ReturnType<typeof vi.fn>;
  };
}

function Harness(props: {
  client: KernelClient;
  config?: Partial<UseDraftReviewConfig>;
  surface?: Partial<DraftReviewSurfaceProps>;
  showReview?: boolean;
  wrapController?: (controller: DraftReviewController) => DraftReviewController;
}) {
  const controller = useDraftReview({
    client: props.client,
    scope: { appId: "canvas", customerId: "canvas" },
    schema,
    primaryModel: "m_project",
    defaultChangeTypeId: "",
    // As the canvas: canvas Saves publish as work_session change sets.
    publishedSourceKinds: ["work_session", "user", "agent", "revert"],
    ...props.config,
  });
  return (
    <div>
      <span data-pending={controller.pendingDrafts} />
      {props.showReview !== false ? (
        <DraftReviewSurface
          controller={props.wrapController?.(controller) ?? controller}
          relationLabel={() => null}
          renderPrimaryCell={(row) => `${row.model_id}:${row.record_id}`}
          {...props.surface}
        />
      ) : null}
    </div>
  );
}

const mount = (client: KernelClient, props: Omit<Parameters<typeof Harness>[0], "client"> = {}) =>
  render(
    <ToastProvider>
      <Harness client={client} {...props} />
    </ToastProvider>,
  );
const cards = () => [...document.querySelectorAll<HTMLElement>("[data-card]")];

function proposalControls(id: number, wholeProposal = false) {
  const record = screen.getByText(`m_project:r-${id}`);
  return within(record.closest<HTMLElement>(wholeProposal ? "[data-card]" : "tr")!);
}

function decisionCalls(client: ReturnType<typeof fakeClient>) {
  return client.postJson.mock.calls.filter(
    ([path]) => path.startsWith("/api/draft/") || path === "/api/revert",
  );
}

describe("pending Review decisions", () => {
  it.each([true, false])(
    "guards overridden actions with inherited pending state = %s",
    async (inherit) => {
      const approval = Promise.withResolvers<boolean>();
      const publish = vi.fn(() => approval.promise);
      mount(fakeClient(), {
        config: { compactActions: true, cardPerDraft: true },
        wrapController: ({ pendingDecisions, ...controller }) => ({
          ...controller,
          ...(inherit ? { pendingDecisions } : {}),
          onPublish: publish,
        }),
      });
      await screen.findByText("m_project:r-1");
      const card = proposalControls(1, true);
      fireEvent.click(card.getByRole("button", { name: "Approve draft" }));
      const confirm = card.getByRole("button", { name: "Confirm approve" });
      fireEvent.click(confirm);
      expect(confirm).toBeDisabled();
      fireEvent.click(confirm);
      expect(publish).toHaveBeenCalledTimes(1);
      await act(async () => approval.resolve(false));
      expect(confirm).toBeEnabled();
    },
  );

  it.each(["Confirm approve", "Reject", "Discard draft"])(
    "disables open %s when a competing decision starts from the host",
    async (label) => {
      const client = fakeClient();
      const hold = Promise.withResolvers<{ ok: true }>();
      const { post } = client;
      const approving = label === "Confirm approve";
      const dialog = label === "Discard draft";
      client.postJson.mockImplementation((path, body) =>
        path.startsWith("/api/draft/") ? hold.promise : post(path, body),
      );
      let actions!: DraftReviewController;
      mount(client, {
        config: { compactActions: !dialog, cardPerDraft: true },
        surface: { discardNote: dialog },
        wrapController: (controller) => (actions = controller),
      });
      await screen.findByText("m_project:r-1");
      const card = proposalControls(1, true);
      const initial = approving ? "Approve draft" : dialog ? "Discard" : "Reject draft";
      fireEvent.click(card.getByRole("button", { name: initial }));
      const form = dialog ? within(await screen.findByRole("dialog")) : card;
      const confirm = form.getByRole("button", { name: label });
      let result!: Promise<boolean>;
      act(() => {
        result = approving ? actions.onDiscard(1) : actions.onPublish(1);
      });
      expect(confirm).toBeDisabled();
      fireEvent.click(confirm);
      expect(form.queryByRole("alert")).toBeNull();
      expect(decisionCalls(client)).toHaveLength(1);
      await act(async () => {
        hold.reject(new Error("Synthetic failure"));
        await result;
      });
      expect(confirm).toBeEnabled();
    },
  );

  it("reports a thrown host action without logging record data", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    mount(fakeClient(), {
      wrapController: (controller) => ({
        ...controller,
        onPublish: async () => {
          throw new Error("private record detail");
        },
      }),
    });
    await screen.findByText("m_project:r-1");
    const card = proposalControls(1);
    fireEvent.click(card.getByRole("button", { name: "Publish" }));
    fireEvent.click(card.getByRole("button", { name: /^Confirm publish/ }));
    await waitFor(() =>
      expect(report).toHaveBeenCalledWith(
        "Review publish callback threw. Check the result before retrying.",
      ),
    );
    expect(report.mock.calls.flat().join(" ")).not.toContain("private record detail");
    expect(card.getByRole("button", { name: "Publish" })).toBeEnabled();
  });

  it("also excludes competing decisions through the built-in controller before a rerender", async () => {
    const client = fakeClient();
    let actions!: DraftReviewController;
    mount(client, { wrapController: (controller) => (actions = controller) });
    await screen.findByText("m_project:r-1");
    await act(async () => {
      const first = actions.onPublish(1);
      expect(await actions.onDiscard(1)).toBe(false);
      expect(await first).toBe(true);
    });
    expect(decisionCalls(client)).toEqual([["/api/draft/approve", { change_set_id: 1 }]]);
  });

  it("keeps a built-in controller's pending decision across Review remounts and isolates workspaces", async () => {
    const client = fakeClient();
    const approval = Promise.withResolvers<{ ok: true }>();
    const { post } = client;
    client.postJson.mockImplementation((path, body) =>
      path === "/api/draft/approve" ? approval.promise : post(path, body),
    );
    const workspace = (customerId: string, showReview = true) => (
      <ToastProvider>
        <Harness
          client={client}
          config={{ scope: { appId: "canvas", customerId } }}
          showReview={showReview}
        />
      </ToastProvider>
    );
    const view = render(workspace("first"));
    await screen.findByText("m_project:r-1");
    fireEvent.click(proposalControls(1).getByRole("button", { name: "Publish" }));
    fireEvent.click(proposalControls(1).getByRole("button", { name: /^Confirm publish/ }));
    expect(proposalControls(1).getByRole("button", { name: "Publish" })).toBeDisabled();

    view.rerender(workspace("first", false));
    view.rerender(workspace("first"));
    expect(proposalControls(1).getByRole("button", { name: "Publish" })).toBeDisabled();

    view.rerender(workspace("other"));
    await screen.findByText("m_project:r-1");
    expect(proposalControls(1).getByRole("button", { name: "Publish" })).toBeEnabled();

    view.rerender(workspace("first"));
    await screen.findByText("m_project:r-1");
    expect(proposalControls(1).getByRole("button", { name: "Publish" })).toBeDisabled();
    await act(async () => approval.resolve({ ok: true }));
    expect(proposalControls(1).getByRole("button", { name: "Publish" })).toBeEnabled();
  });

  it.each(["grouped row", "whole proposal"])(
    "holds both actions for a %s through reload",
    async (layout) => {
      const whole = layout === "whole proposal";
      const client = fakeClient(
        whole
          ? {
              1: {
                ...diff(1, "m_project", "f_budget", "120000"),
                records: [
                  ...diff(1, "m_project", "f_budget", "120000").records,
                  ...diff(1, "m_person", "f_role", "Lead").records,
                ],
              },
            }
          : {},
      );
      const approval = Promise.withResolvers<{ ok: true }>();
      const reload = Promise.withResolvers<void>();
      const { get, post } = client;
      client.postJson.mockImplementation((path, body) =>
        path === "/api/draft/approve" && body.change_set_id === 1
          ? approval.promise
          : post(path, body),
      );
      mount(client);
      await screen.findByText("m_project:r-1");
      const target = proposalControls(1, whole);
      const other = proposalControls(2);
      fireEvent.click(target.getByRole("button", { name: "Publish" }));
      expect(decisionCalls(client)).toHaveLength(0);
      fireEvent.click(target.getByRole("button", { name: /^Confirm publish/ }));

      const publish = target.getByRole("button", { name: "Publish" });
      const discard = target.getByRole("button", { name: "Discard" });
      expect(publish).toBeDisabled();
      expect(publish).toHaveAttribute("aria-busy", "true");
      expect(discard).toBeDisabled();
      fireEvent.click(publish);
      fireEvent.click(discard);
      expect(decisionCalls(client)).toEqual([["/api/draft/approve", { change_set_id: 1 }]]);

      fireEvent.click(other.getByRole("button", { name: "Discard" }));
      fireEvent.click(other.getByRole("button", { name: /^Confirm discard/ }));
      await waitFor(() => expect(other.getByRole("button", { name: "Discard" })).toBeEnabled());
      expect(decisionCalls(client)).toEqual([
        ["/api/draft/approve", { change_set_id: 1 }],
        ["/api/draft/discard", { change_set_id: 2 }],
      ]);

      let reloadStarted = false;
      client.getJson.mockImplementation(async (path) => {
        reloadStarted = true;
        await reload.promise;
        return get(path);
      });
      await act(async () => approval.resolve({ ok: true }));
      expect(reloadStarted).toBe(true);
      expect(publish).toBeDisabled();
      expect(discard).toBeDisabled();
      await act(async () => reload.resolve());
      expect(target.getByRole("button", { name: "Publish" })).toBeEnabled();
      expect(target.getByRole("button", { name: "Discard" })).toBeEnabled();
    },
  );

  it.each(["grouped row", "whole proposal"])(
    "disables Revert for a %s published by an overlapping refresh",
    async (layout) => {
      const whole = layout === "whole proposal";
      const client = fakeClient();
      const approval = Promise.withResolvers<{ ok: true }>();
      const { get, post } = client;
      let committed = false;
      client.getJson.mockImplementation(async (path) => {
        const drafts = await get(path);
        return path === "/api/drafts" && committed
          ? drafts.filter((draft: DraftSummary) => draft.id !== 1)
          : drafts;
      });
      client.postJson.mockImplementation(async (path, body) => {
        if (path === "/api/draft/approve" && body.change_set_id === 1) {
          committed = true;
          return approval.promise;
        }
        const response = await post(path, body);
        if (path !== "/api/activity" || !committed || !Array.isArray(response)) return response;
        return [
          ...response,
          {
            ...summary(1, "ravi"),
            change_set_id: 1,
            status: "mainline",
            applied_at: "2026-10-29T14:06:00Z",
            touched_record_count: 1,
          },
        ];
      });
      mount(client, { config: { cardPerDraft: whole } });
      const published = await screen.findByRole("radio", { name: "Published (1)" });
      await screen.findByText("m_project:r-1");
      const target = proposalControls(1, whole);
      const other = proposalControls(2, whole);
      fireEvent.click(target.getByRole("button", { name: "Publish" }));
      fireEvent.click(target.getByRole("button", { name: /^Confirm publish/ }));
      fireEvent.click(other.getByRole("button", { name: "Discard" }));
      fireEvent.click(other.getByRole("button", { name: /^Confirm discard/ }));
      await screen.findByRole("radio", { name: "Published (2)" });

      fireEvent.click(published);
      await screen.findByText("m_project:r-1");
      const revert = proposalControls(1, whole).getByRole("button", { name: "Revert" });
      expect(revert).toBeDisabled();
      expect(proposalControls(5, whole).getByRole("button", { name: "Revert" })).toBeEnabled();
      fireEvent.click(revert);
      expect(
        proposalControls(1, whole).queryByRole("button", { name: /^Confirm revert/ }),
      ).toBeNull();
      expect(decisionCalls(client)).toHaveLength(2);

      await act(async () => approval.resolve({ ok: true }));
      expect(revert).toBeEnabled();
      fireEvent.click(revert);
      fireEvent.click(proposalControls(1, whole).getByRole("button", { name: /^Confirm revert/ }));
      expect(decisionCalls(client)).toEqual([
        ["/api/draft/approve", { change_set_id: 1 }],
        ["/api/draft/discard", { change_set_id: 2 }],
        ["/api/revert", { app_id: "canvas", customer_id: "canvas", change_set_id: 1 }],
      ]);
      await waitFor(() => expect(revert).toBeEnabled());
    },
  );

  it("keeps a published Revert pending across tab changes and allows a retry", async () => {
    const client = fakeClient();
    const reversal = Promise.withResolvers<{ ok: true }>();
    const { post } = client;
    client.postJson.mockImplementation((path, body) =>
      path === "/api/revert" ? reversal.promise : post(path, body),
    );
    mount(client);
    const published = await screen.findByRole("radio", { name: "Published (1)" });
    fireEvent.click(published);
    fireEvent.click(await screen.findByRole("button", { name: "Revert" }));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm revert/ }));
    expect(screen.getByRole("button", { name: "Revert" })).toHaveAttribute("aria-busy", "true");

    fireEvent.click(screen.getByRole("radio", { name: /^Drafts/ }));
    fireEvent.click(published);
    const revert = await screen.findByRole("button", { name: "Revert" });
    expect(revert).toBeDisabled();
    fireEvent.click(revert);
    expect(decisionCalls(client)).toHaveLength(1);

    await act(async () => reversal.reject(new Error("Temporary failure")));
    expect(revert).toBeEnabled();
    client.postJson.mockImplementation(post);
    fireEvent.click(revert);
    fireEvent.click(screen.getByRole("button", { name: /^Confirm revert/ }));
    const expected = ["/api/revert", { app_id: "canvas", customer_id: "canvas", change_set_id: 5 }];
    expect(decisionCalls(client)).toEqual([expected, expected]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Revert" })).toBeEnabled());
  });

  it.each(["mainline", "discarded"] as const)(
    "closes a linked rejection dialog when recovery finds the proposal is %s",
    async (outcome) => {
      const client = fakeClient();
      let status: "draft" | typeof outcome = "draft";
      client.postJson.mockImplementation(async (path, body) => {
        if (path !== "/api/draft/discard") return client.post(path, body);
        status = outcome;
        throw new Error("Could not confirm the result");
      });
      mount(client, {
        config: { proposal: { id: 1, get: async (id) => ({ ...summary(id, "alice"), status }) } },
        surface: { discardNote: true },
      });
      fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Discard draft" }));
      await waitFor(() =>
        expect(cards()[0]).toHaveAttribute(
          "data-card-status",
          outcome === "mainline" ? "published" : "rejected",
        ),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(decisionCalls(client)).toHaveLength(1);
    },
  );

  it.each(["dialog", "compact", "linked dialog", "linked compact"])(
    "keeps a rejection note during an unresolved %s submission and allows retry",
    async (mode) => {
      const compact = mode.endsWith("compact");
      const linked = mode.startsWith("linked");
      const client = fakeClient();
      const rejection = Promise.withResolvers<{ ok: true }>();
      const { post } = client;
      client.postJson.mockImplementation((path, body) =>
        path === "/api/draft/discard" ? rejection.promise : post(path, body),
      );
      mount(client, {
        config: {
          cardPerDraft: true,
          compactActions: compact,
          proposal: linked
            ? { id: 1, get: async (id) => ({ ...summary(id, "alice"), status: "draft" as const }) }
            : undefined,
        },
        surface: { discardNote: !compact },
      });
      await screen.findByText("m_project:r-1");
      if (linked) {
        expect(screen.queryByRole("radio")).toBeNull();
        expect(screen.getByText("Awaiting review")).toBeVisible();
      }
      const card = proposalControls(1, true);
      const otherAction = compact ? "Approve draft" : "Publish";
      fireEvent.click(card.getByRole("button", { name: compact ? "Reject draft" : "Discard" }));
      const form = compact ? card : within(await screen.findByRole("dialog"));
      const textbox = form.getByRole("textbox");
      fireEvent.change(textbox, { target: { value: "Still needs review" } });
      expect(decisionCalls(client)).toHaveLength(0);
      const submit = form.getByRole("button", { name: compact ? "Reject" : "Discard draft" });
      fireEvent.click(submit);
      expect(submit).toHaveAttribute("aria-busy", "true");
      expect(textbox).toBeDisabled();
      if (compact) expect(form.getByRole("button", { name: "Cancel" })).toBeDisabled();
      expect(card.getByRole("button", { name: otherAction, hidden: true })).toBeDisabled();
      fireEvent.click(submit);
      expect(decisionCalls(client)).toHaveLength(1);

      if (!compact) {
        fireEvent.click(form.getByRole("button", { name: "Hide dialog" }));
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(card.getByRole("button", { name: "Publish" })).toBeDisabled();
        if (!linked)
          expect(proposalControls(2, true).getByRole("button", { name: "Publish" })).toBeEnabled();
      }
      await act(async () => rejection.reject(new Error("Temporary failure")));
      if (!compact) fireEvent.click(card.getByRole("button", { name: "Discard" }));
      const retry = compact ? card : within(await screen.findByRole("dialog"));
      expect(retry.getByRole("textbox")).toHaveValue("Still needs review");
      const retryButton = retry.getByRole("button", { name: compact ? "Reject" : "Discard draft" });
      expect(retryButton).toBeEnabled();
      client.postJson.mockImplementation(post);
      fireEvent.click(retryButton);
      const expected = ["/api/draft/discard", { change_set_id: 1, reason: "Still needs review" }];
      expect(decisionCalls(client)).toEqual([expected, expected]);
      await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    },
  );
});

it.each(["grouped row", "whole proposal"])(
  "shows an original publication as reverted in the %s even when its reversal is filtered out",
  async (layout) => {
    const whole = layout === "whole proposal";
    const publication = diff(5, "m_project", "f_budget", "120000");
    const record = publication.records[0]!;
    const client = fakeClient();
    const { post } = client;
    let reversed = false;
    client.postJson.mockImplementation(async (path, body) => {
      if (path === "/api/revert") {
        reversed = true;
        return { ok: true };
      }
      if (path === "/api/diff" && body.change_set_id === 5) {
        return {
          ...publication,
          records: [{ ...record, stage: reversed ? "reverted" : "mainline" }],
        };
      }
      const response = await post(path, body);
      if (path === "/api/activity" && Array.isArray(response)) {
        return [...response, { ...response[0], change_set_id: 6 }];
      }
      return response;
    });
    const config = {
      pending: false,
      cardPerDraft: whole,
      publishedSourceKinds: ["work_session"],
    } as const;
    const view = mount(client, { config });
    await screen.findByText("m_project:r-5");
    const before = proposalControls(5, whole);
    expect(before.queryByText("Reverted")).toBeNull();
    fireEvent.click(before.getByRole("button", { name: "Revert" }));
    fireEvent.click(before.getByRole("button", { name: /^Confirm revert/ }));

    const status = await screen.findByText("Reverted");
    const after = proposalControls(5, whole);
    expect(after.getByText("Reverted")).toBe(status);
    expect(after.queryByRole("button", { name: /Revert/ })).toBeNull();
    expect(after.getByText("120000")).toBeTruthy();
    expect(proposalControls(6, whole).getByRole("button", { name: "Revert" })).toBeEnabled();
    expect(decisionCalls(client)).toEqual([
      ["/api/revert", { app_id: "canvas", customer_id: "canvas", change_set_id: 5 }],
    ]);
    view.unmount();

    mount(client, { config, surface: { readOnly: true } });
    await screen.findByText("Reverted");
    expect(proposalControls(5, whole).getByText("120000")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Revert" })).toBeNull();
  },
);

describe("draft-review canvas options", () => {
  it.each([true, false])(
    "keeps agent credit with the human author and separate from approval (per draft %s)",
    async (cardPerDraft) => {
      const client = fakeClient({
        1: { ...diff(1, "m_project", "f_budget", "50"), agent_involvement: "contributed" },
        2: { ...diff(2, "m_project", "f_budget", "60"), agent_involvement: "submitted" },
        5: {
          ...diff(5, "m_project", "f_budget", "70"),
          agent_involvement: "contributed",
          decision: {
            outcome: "approved",
            actor_id: "mei",
            decided_at: "2026-10-28T12:00:00Z",
            agent_run_id: "private-run",
          },
        },
      });
      mount(client, {
        config: { cardPerDraft, historyDecisions: {} },
        surface: { authorLabel: (id) => (id === "ravi" ? "Ravi" : "Mei") },
      });
      await screen.findByText("Includes agent contributions");
      expect(proposalControls(1, true).getByText("Draft by Ravi")).toBeVisible();
      expect(proposalControls(2, true).getByText("Submitted via agent")).toBeVisible();
      expect(screen.queryByText(/Approved by/)).toBeNull();
      fireEvent.click(screen.getByRole("radio", { name: /^Published/ }));
      expect(await screen.findByText("Approved by Mei via agent")).toBeVisible();
      expect(screen.getByText("Includes agent contributions")).toBeVisible();
      expect(screen.getByText("Change by Ravi")).toBeVisible();
      expect(screen.queryByText(/private-run/)).toBeNull();
    },
  );

  it("has no Rejected tab and never reads rejected drafts unless asked", async () => {
    const client = fakeClient();
    mount(client);
    await screen.findByRole("radio", { name: /^Drafts/ });
    expect(screen.queryByRole("radio", { name: /^Rejected/ })).toBeNull();
    expect(client.getJson.mock.calls.map((call) => call[0])).not.toContain("/api/drafts/rejected");
  });

  it("groups unnamed drafts by type by default, and one card per draft when asked", async () => {
    const grouped = fakeClient();
    const view = mount(grouped);
    await waitFor(() => expect(cards().length).toBeGreaterThan(0));
    // One type-group card holds all three unnamed drafts.
    expect(cards()).toHaveLength(1);
    view.unmount();

    mount(fakeClient(), {
      config: { cardPerDraft: true, models: ["m_project", "m_person"] },
      surface: { authorLabel: (id) => (id === "mei" ? "Mei Chen" : null) },
    });
    await waitFor(() => expect(cards()).toHaveLength(3));
    // Newest first; each record's columns are labelled from its own model.
    expect(cards()[0]!.textContent).toContain("Person");
    expect(cards()[0]!.textContent).toContain("Role");
    expect(cards()[0]!.textContent).toContain("Mei Chen");
    // An author the app cannot name is left out, never shown by id.
    expect(cards()[2]!.textContent).not.toContain("ravi");
    expect(document.body.textContent).not.toContain("f_budget");
  });

  it.each([
    { layout: "grouped", cardPerDraft: false },
    { layout: "one card per proposal", cardPerDraft: true },
  ])(
    "shows standalone versions without visible changes in $layout Review",
    async ({ cardPerDraft }) => {
      const noVisibleFields = (
        id: number,
        stage: "draft" | "mainline" | "discarded",
      ): ChangeSetDiff => {
        const entry = diff(id, "m_project", "f_budget", "1");
        entry.records = [{ ...entry.records[0]!, stage, fields: [] }];
        return entry;
      };
      mount(
        fakeClient({
          1: noVisibleFields(1, "draft"),
          4: noVisibleFields(4, "discarded"),
          5: noVisibleFields(5, "mainline"),
        }),
        {
          config: { cardPerDraft, rejected: true },
          surface: { renderPrimaryCell: (row) => `Project ${row.change_set_id}` },
        },
      );

      const row = (label: string) =>
        screen.findByRole("row", {
          name: new RegExp(`${label}.*No visible field differences.*Oct 1, 2026`),
        });
      await screen.findByRole("radio", { name: "Drafts (3)" });
      expect(await row("Project 1")).toBeTruthy();
      expect(screen.getAllByRole("button", { name: "Publish" })).toHaveLength(3);
      fireEvent.click(screen.getByRole("radio", { name: /^Published/ }));
      expect(await row("Project 5")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Revert" })).toBeTruthy();
      fireEvent.click(screen.getByRole("radio", { name: /^Rejected/ }));
      expect(await row("Project 4")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^(Publish|Revert)$/ })).toBeNull();
      expect(screen.queryByText(/Create |Update |Delete record|Restore record/)).toBeNull();
    },
  );

  it.each([
    { layout: "grouped", cardPerDraft: false },
    { layout: "one card per proposal", cardPerDraft: true },
  ])("shows supplied publication effects in $layout Review", async ({ cardPerDraft }) => {
    const create = diff(1, "m_project", "f_budget", "1");
    const update = diff(2, "m_person", "f_role", "Lead");
    const unlabelledModel = diff(3, "m_unknown", "f_budget", "1");
    const newProject = { ...create.records[0]!, record_effect: "create" as const, fields: [] };
    const changedPerson = { ...update.records[0]!, record_effect: "update" as const };
    const unknown = { ...unlabelledModel.records[0]!, record_effect: "update" as const };
    mount(
      fakeClient({
        1: { ...create, records: [newProject] },
        2: { ...update, records: [changedPerson] },
        3: { ...unlabelledModel, records: [unknown] },
      }),
      { config: { cardPerDraft } },
    );

    expect(
      await screen.findByRole("row", {
        name: /m_project:r-1.*Create Project.*No visible field differences.*Oct 1, 2026/,
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("row", { name: /m_person:r-2.*Update Person.*All dates.*Lead/ }),
    ).toBeVisible();
    expect(screen.getByRole("row", { name: /m_unknown:r-3.*Update record/ })).toBeVisible();
  });

  it("counts a multi-record draft once in the one-card-per-draft layout", async () => {
    const proposal = diff(1, "m_project", "f_budget", "120000");
    proposal.records.push({ ...proposal.records[0]!, record_id: "another-project" });
    mount(fakeClient({ 1: proposal }), { config: { cardPerDraft: true } });
    await screen.findByRole("radio", { name: "Drafts (3)" });
    expect(cards()).toHaveLength(3);
    expect(screen.getByText("m_project:another-project")).toBeTruthy();
  });

  it("labels every model's columns one card per draft with no scope", async () => {
    mount(fakeClient(), { config: { cardPerDraft: true } });
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(cards()[0]!.textContent).toContain("Role");
    expect(document.body.textContent).not.toContain("f_role");
  });

  it("lists and counts only drafts touching the scope models", async () => {
    mount(fakeClient(), { config: { cardPerDraft: true, models: ["m_project"] } });
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(document.querySelector("[data-pending]")!.getAttribute("data-pending")).toBe("2");
  });

  it.each([
    ["Mei", "private-run", "Approved by Mei via agent"],
    [null, "private-run", "Approved via agent"],
    ["Mei", undefined, "Approved by Mei"],
  ] as const)("labels approval with name %s and run %s", async (name, run, expected) => {
    const client = fakeClient({
      5: {
        ...diff(5, "m_project", "f_budget", "500000"),
        decision: {
          outcome: "approved",
          actor_id: "private-actor",
          decided_at: "2026-10-30T10:00:00Z",
          ...(run ? { agent_run_id: run } : {}),
        },
      },
    });
    mount(client, {
      config: { historyDecisions: {} },
      surface: { authorLabel: (id) => (id === "ravi" ? "Ravi" : name) },
    });
    fireEvent.click(await screen.findByRole("radio", { name: "Published (1)" }));
    const decision = (await screen.findByText(expected)).closest("[data-recorded-decision]")!;
    expect(decision.textContent).not.toContain("private-");
    expect(decision.querySelector("time")).toBeTruthy();
  });

  it.each([
    [false, "Over budget"],
    [false, null],
    [true, "Over budget"],
    [true, null],
  ] as const)(
    "keeps author and rejection notes separate (cardPerDraft %s, reason %s)",
    async (cardPerDraft, reason) => {
      const client = fakeClient({
        4: {
          ...diff(4, "m_project", "f_budget", "500000"),
          agent_involvement: "contributed",
          decision: { outcome: "discarded", actor_id: "mei", decided_at: "2026-10-30T10:00:00Z" },
        },
      });
      client.getJson.mockImplementation(async (path: string) =>
        path === "/api/drafts/rejected"
          ? [{ ...summary(4, "ravi", "New equipment"), discard_reason: reason }]
          : [],
      );
      mount(client, {
        config: { cardPerDraft, rejected: true, historyDecisions: {} },
        surface: { authorLabel: (id) => (id === "ravi" ? "Ravi" : "Mei") },
      });
      fireEvent.click(await screen.findByRole("radio", { name: "Rejected (1)" }));
      const card = (await screen.findByText("Rejected by Mei")).closest("[data-card]")!;
      expect(card.textContent).toContain("New equipment");
      expect(card.textContent).toContain("Includes agent contributions");
      if (reason) expect(card.textContent).toContain("Rejection note: Over budget");
      else expect(card.textContent).not.toContain("Rejection note:");
      expect(card.textContent).toContain("Draft by Ravi");
    },
  );

  it("shows rejected drafts read-only with their note on the Rejected tab", async () => {
    mount(fakeClient(), { config: { cardPerDraft: true, rejected: true } });
    fireEvent.click(await screen.findByRole("radio", { name: "Rejected (1)" }));
    await waitFor(() => expect(cards()).toHaveLength(1));
    const card = cards()[0]!;
    expect(card.getAttribute("data-card-status")).toBe("rejected");
    expect(card.textContent).toContain("Rejection note: Too big for this quarter.");
    expect(within(card).queryByRole("button")).toBeNull();
  });

  it("asks before Discard and sends the note with the discard", async () => {
    const client = fakeClient();
    mount(client, { config: { cardPerDraft: true }, surface: { discardNote: true } });
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(within(cards()[2]!).getByRole("button", { name: "Discard" }));
    const dialog = await screen.findByRole("dialog", { name: "Discard this draft?" });
    expect(client.postJson.mock.calls.map((call) => call[0])).not.toContain("/api/draft/discard");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Use Mei's." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard draft" }));
    await waitFor(() =>
      expect(client.postJson.mock.calls.map((call) => call[0])).toContain("/api/draft/discard"),
    );
    const posts = client.postJson.mock.calls.filter((call) => call[0].startsWith("/api/draft/"));
    // One call, so the note is saved only if the discard lands.
    expect(posts).toEqual([["/api/draft/discard", { change_set_id: 1, reason: "Use Mei's." }]]);
  });

  it("shows a row's rule note under the value it set", async () => {
    const client = fakeClient();
    const drafts = [
      {
        ...summary(1, "ravi"),
        entry_notes: { "m_project:r-1:f_budget": "Raise to the band floor" },
      },
    ];
    client.getJson.mockImplementation(async (path: string) => {
      if (path === "/api/drafts") return drafts;
      throw new Error(`unexpected ${path}`);
    });
    mount(client, { config: { cardPerDraft: true } });
    await waitFor(() => expect(cards()).toHaveLength(1));
    const note = await within(cards()[0]!).findByText("By rule: Raise to the band floor");
    expect(note.closest("td")!.textContent).toMatch(/120,?000/u);
  });

  it("discards without a note in the plain body hc's API takes", async () => {
    const client = fakeClient();
    mount(client, { config: { cardPerDraft: true }, surface: { discardNote: true } });
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(within(cards()[2]!).getByRole("button", { name: "Discard" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard draft" }));
    await waitFor(() =>
      expect(client.postJson.mock.calls.map((call) => call[0])).toContain("/api/draft/discard"),
    );
    const posts = client.postJson.mock.calls.filter((call) => call[0].startsWith("/api/draft/"));
    expect(posts).toEqual([["/api/draft/discard", { change_set_id: 1 }]]);
  });

  it("keeps the dialog open with its note when the discard fails, and closes once it lands", async () => {
    const client = fakeClient();
    let discardFails = true;
    client.postJson.mockImplementation(async (path: string, body: unknown) => {
      const id = (body as { change_set_id: number }).change_set_id;
      if (path === "/api/diff") return diff(id, "m_project", "f_budget", "1");
      if (path === "/api/activity") return [];
      if (path === "/api/draft/discard" && discardFails) throw new Error("discard unavailable");
      return { ok: true };
    });
    mount(client, { config: { cardPerDraft: true }, surface: { discardNote: true } });
    await waitFor(() => expect(cards()).toHaveLength(3));
    fireEvent.click(within(cards()[0]!).getByRole("button", { name: "Discard" }));
    const dialog = await screen.findByRole("dialog", { name: "Discard this draft?" });
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Not yet." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard draft" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "The draft was not discarded.",
    );
    expect(screen.getByRole("dialog", { name: "Discard this draft?" })).toBeTruthy();
    expect((within(dialog).getByRole("textbox") as HTMLTextAreaElement).value).toBe("Not yet.");
    // A retry that lands closes the dialog.
    discardFails = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard draft" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Discard this draft?" })).toBeNull(),
    );
    const discards = client.postJson.mock.calls.filter((call) => call[0] === "/api/draft/discard");
    expect(discards).toHaveLength(2);
  });

  it("shows exact money rates, including clears and record deletions", async () => {
    const rate = (
      amount: string,
      currency = "USD",
      period: MoneyRatePeriod = "monthly",
    ): FieldValue => ({ type: "money_rate", value: { amount, currency, period } });
    const draft = diff(1, "m_project", "f_budget", "120000");
    const base = draft.records[0]!;
    const change = (recordId: string, before: FieldValue, after: FieldValue | null) => ({
      ...base,
      record_id: recordId,
      version_id: `v-${recordId}`,
      fields: [{ field_id: "f_rate", before, after }],
    });
    draft.records = [
      change("cent", rate("10000.00"), rate("10000.01")),
      change("nearby", rate("10000.01"), rate("10025.00")),
      change("currency", rate("10025.00"), rate("10025.00", "CAD")),
      change(
        "precision",
        rate("9007199254740993.00001", "USD", "annual"),
        rate("-0.00000100", "USD", "hourly"),
      ),
      change("clear", rate("0.0100", "AUD", "weekly"), null),
      { ...change("delete", rate("10025.00", "CAD"), null), after_tombstones_record: true },
    ];

    mount(fakeClient({ 1: draft }), { config: { cardPerDraft: true } });
    const row = async (id: string) =>
      within((await screen.findByText(`m_project:${id}`)).closest("tr")!);
    for (const [id, before, after] of [
      ["cent", "10000.00 USD monthly", "10000.01 USD monthly"],
      ["nearby", "10000.01 USD monthly", "10025.00 USD monthly"],
      ["currency", "10025.00 USD monthly", "10025.00 CAD monthly"],
      ["precision", "9007199254740993.00001 USD annual", "-0.00000100 USD hourly"],
      ["clear", "0.0100 AUD weekly", "(cleared)"],
    ] as const) {
      const rendered = await row(id);
      expect(rendered.getByText(before).tagName).toBe("S");
      expect(rendered.getByText(after)).toBeTruthy();
    }

    const deleted = await row("delete");
    expect(deleted.getByText("Delete record")).toBeTruthy();
    expect(
      deleted.getByRole("cell", { name: "10025.00 CAD monthly" }).querySelector("s"),
    ).toBeNull();
    expect(deleted.queryByText("(cleared)")).toBeNull();
    expect(deleted.queryByText("→")).toBeNull();
  });

  it("keeps text list item boundaries in comparisons, clears and deletions", async () => {
    const labels = (...value: string[]): FieldValue => ({ type: "text_list", value });
    const draft = diff(1, "m_project", "f_budget", "120000");
    const base = draft.records[0]!;
    const change = (recordId: string, before: FieldValue, after: FieldValue | null) => ({
      ...base,
      record_id: recordId,
      version_id: `v-${recordId}`,
      fields: [{ field_id: "f_labels", before, after }],
    });
    draft.records = [
      change("comma", labels("North, South"), labels("North", "South")),
      change(
        "escapes",
        labels('A "quote"'),
        labels("two  spaces", "back\\slash", "\tline\n", "\u00a0"),
      ),
      change("empty", labels(""), labels()),
      change("clear", labels("Label"), null),
      { ...change("delete", labels("North, South", ""), null), after_tombstones_record: true },
    ];

    mount(fakeClient({ 1: draft }), { config: { cardPerDraft: true } });
    const row = async (id: string) =>
      within((await screen.findByText(`m_project:${id}`)).closest("tr")!);
    const cases = [
      ["comma", '"North, South"', '"North", "South"'],
      [
        "escapes",
        String.raw`"A \"quote\""`,
        String.raw`"two  spaces", "back\\slash", "\tline\n", "\u00a0"`,
      ],
      ["empty", '""', "·"],
      ["clear", '"Label"', "(cleared)"],
    ] as const;
    for (const [id, before, after] of cases) {
      const rendered = await row(id);
      expect(rendered.getByText(before, { normalizer: (text) => text }).tagName).toBe("S");
      expect(rendered.getByText(after, { normalizer: (text) => text })).toBeTruthy();
    }
    expect((await row("escapes")).getByText("→").parentElement?.style.whiteSpace).toBe("pre");

    const deleted = await row("delete");
    expect(deleted.getByText("Delete record")).toBeTruthy();
    expect(deleted.getByRole("cell", { name: '"North, South", ""' }).querySelector("s")).toBeNull();
    expect(deleted.queryByText("(cleared)")).toBeNull();
    expect(deleted.queryByText("→")).toBeNull();
  });

  it("reports dated deletion and restoration operations beside one whole-proposal decision", async () => {
    const proposal = diff(1, "m_project", "f_budget", "120000");
    const base = proposal.records[0]!;
    const prior = { type: "number" as const, value: "120000" };
    const remove = {
      ...base,
      after_tombstones_record: true,
      fields: [{ field_id: "f_budget", before: prior, after: null }],
    };
    const restore = {
      ...base,
      before_tombstones_record: true,
      after_untombstones_record: true,
    };
    proposal.records = [
      ...Array.from({ length: 97 }, (_, index) => ({
        ...base,
        record_id: `r-${String(index + 1).padStart(3, "0")}`,
        version_id: `v-${index + 1}`,
        fields: index === 0 ? remove.fields : index === 1 ? [] : base.fields,
      })),
      { ...remove, record_id: "r-098", version_id: "v-98" },
      { ...restore, record_id: "r-098", version_id: "v-99", effective_start: "2026-11-01" },
      { ...remove, record_id: "r-098", version_id: "v-100", effective_start: "2026-12-01" },
    ];

    const single = diff(2, "m_project", "f_budget", "90000");
    single.records[0]!.after_tombstones_record = true;
    const rejected = diff(4, "m_project", "f_budget", "500000");
    rejected.records[0]!.after_tombstones_record = true;
    const published = diff(5, "m_project", "f_budget", "600000");
    published.records.push({
      ...published.records[0]!,
      version_id: "v-published-delete",
      after_tombstones_record: true,
    });
    const client = fakeClient({ 1: proposal, 2: single, 4: rejected, 5: published });
    mount(client, { config: { rejected: true } });

    const summary = await screen.findByText("2 deletions · 1 restoration");
    const whole = within(summary.closest<HTMLElement>("[data-card]")!);
    expect(whole.getByText("100 changes")).toBeTruthy();
    expect(whole.getAllByRole("row")).toHaveLength(101);
    expect(whole.getAllByText("Delete record")).toHaveLength(2);
    expect(whole.getByRole("row", { name: /r-098.*Delete record.*Dec 1, 2026/ })).toBeTruthy();
    expect(whole.getByRole("row", { name: /r-098.*Restore record.*Nov 1, 2026/ })).toBeTruthy();
    expect(whole.getByRole("row", { name: /r-001.*cleared/ })).toBeTruthy();
    expect(whole.getByRole("row", { name: /r-002.*No visible field differences/ })).toBeTruthy();
    expect(whole.getByRole("button", { name: "Publish" }).closest("tr")).toBeNull();
    const grouped = within(document.querySelector<HTMLElement>('[data-card="unnamed-by-type"]')!);
    expect(grouped.getByText("Delete record")).toBeTruthy();
    expect(grouped.queryByText(/^[0-9]+ deletion/)).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /^Published/ }));
    expect(await screen.findByText("Delete record")).toBeTruthy();
    expect(screen.queryByText(/^[0-9]+ deletion/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /^Rejected/ }));
    expect(await screen.findByText("Delete record")).toBeTruthy();
    expect(screen.queryByText(/^[0-9]+ deletion/)).toBeNull();
  });

  it("shows dated versions, field clears, deletions and restorations separately", async () => {
    const draft = diff(1, "m_project", "f_budget", "120000");
    const clear = draft.records[0]!;
    const deletion = {
      ...clear,
      version_id: "v-1-delete",
      effective_start: "2026-11-01",
      after_tombstones_record: true,
      fields: [
        {
          field_id: "f_status",
          before: { type: "text" as const, value: "Ready for review" },
          after: null,
        },
      ],
    };
    draft.records = [
      {
        ...clear,
        effective_end: "2026-10-31",
        fields: [{ field_id: "f_budget", before: { type: "number", value: "42" }, after: null }],
      },
      deletion,
      { ...deletion, record_id: "r-fieldless", version_id: "v-fieldless", fields: [] },
    ];
    const restored = {
      change_set_id: 5,
      source_change_set_id: 1,
      records: [
        {
          ...deletion,
          stage: "reverted" as const,
          before_tombstones_record: true,
          after_tombstones_record: false,
          fields: [],
        },
      ],
    };

    const consoleError = vi.spyOn(console, "error");
    try {
      mount(fakeClient({ 1: draft, 5: restored }), { config: { cardPerDraft: true } });
      const deleteRow = await screen.findByRole("row", {
        name: /m_project:r-1.*Delete record.*Nov 1, 2026/,
      });
      expect(screen.getByRole("row", { name: /r-fieldless.*Delete record/ })).toBeTruthy();
      const clearRow = screen.getByRole("row", { name: /Oct 1, 2026.*Through Oct 31, 2026/ });
      expect(within(clearRow).getByText("(cleared)")).toBeTruthy();
      expect(within(clearRow).getByText("→")).toBeTruthy();
      expect(within(clearRow).queryByText("Delete record")).toBeNull();
      expect(within(deleteRow).getByText("Ready for review")).toBeTruthy();
      expect(within(deleteRow).queryByText("(cleared)")).toBeNull();
      expect(within(deleteRow).queryByText("→")).toBeNull();
      expect(deleteRow.querySelector("s")).toBeNull();

      fireEvent.click(screen.getByRole("radio", { name: /^Published/ }));
      const restoredRow = await screen.findByRole("row", { name: /Restore record.*Nov 1, 2026/ });
      const reversal = within(restoredRow.closest<HTMLElement>("[data-card]")!);
      expect(reversal.getByText("Reversal")).toBeTruthy();
      expect(reversal.queryByRole("button", { name: /Revert/ })).toBeNull();
      expect(
        consoleError.mock.calls.some(([message]) => String(message).includes("same key")),
      ).toBe(false);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("allows a custom renderer to format unchanged cells on single-model cards", async () => {
    const draft = diff(1, "m_project", "f_budget", "120000");
    draft.records.push({
      ...diff(1, "m_project", "f_budget", "90000").records[0]!,
      record_id: "r-unchanged",
      version_id: "v-unchanged",
      fields: [],
      after_tombstones_record: true,
    });
    const renderDiffCell = vi.fn<RenderDiffCell>((column, field) =>
      field ? null : `No ${column.label} change`,
    );
    mount(fakeClient({ 1: draft }), {
      config: { cardPerDraft: true },
      surface: { renderDiffCell },
    });

    const row = await screen.findByRole("row", { name: /m_project:r-unchanged.*Delete record/ });
    expect(within(row).getByText("No Budget change")).toBeTruthy();
    expect(renderDiffCell).toHaveBeenCalledWith(
      expect.objectContaining({ field_id: "f_budget" }),
      null,
      { operation: "delete" },
    );
    expect(renderDiffCell.mock.calls.every(([column]) => column.model_id === undefined)).toBe(true);
  });

  it("lets a custom renderer mask a deletion's previous value", async () => {
    const draft = diff(1, "m_project", "f_budget", "120000");
    const ordinary = draft.records[0]!;
    const privateDiff = {
      field_id: "f_budget",
      before: { type: "number" as const, value: "74321" },
      after: null,
    };
    draft.records = [
      ordinary,
      {
        ...ordinary,
        version_id: "v-1-delete",
        effective_start: "2026-11-01",
        after_tombstones_record: true,
        fields: [privateDiff],
      },
    ];
    const renderDiffCell = vi.fn<RenderDiffCell>((_column, _diff, context) =>
      context?.operation === "delete" ? "Masked previous budget" : "Custom budget diff",
    );

    mount(fakeClient({ 1: draft }), {
      config: { cardPerDraft: true },
      surface: { renderDiffCell },
    });
    const deletion = await screen.findByRole("row", { name: /Delete record.*Nov 1, 2026/ });
    expect(within(deletion).getByText("Masked previous budget")).toBeTruthy();
    expect(deletion.textContent).not.toContain("74,321");
    expect(renderDiffCell).toHaveBeenCalledWith(
      expect.objectContaining({ field_id: "f_budget" }),
      privateDiff,
      { operation: "delete" },
    );
    expect(renderDiffCell).toHaveBeenCalledWith(
      expect.objectContaining({ field_id: "f_budget" }),
      ordinary.fields[0],
    );
  });

  it("keeps Publish, Discard and Revert by default, as hc's Approvals page uses it", async () => {
    mount(fakeClient());
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(within(cards()[0]!).getAllByRole("button", { name: "Publish" }).length).toBe(3);
    expect(within(cards()[0]!).getAllByRole("button", { name: "Discard" }).length).toBe(3);
    fireEvent.click(screen.getByRole("radio", { name: /^Published/ }));
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(within(cards()[0]!).getByRole("button", { name: "Revert" })).toBeTruthy();
  });

  it.each([
    { action: "Publish", confirm: "Confirm publish?", endpoint: "/api/draft/approve" },
    { action: "Discard", confirm: "Confirm discard?", endpoint: "/api/draft/discard" },
  ])(
    "confirms $action for the whole unnamed proposal in the default Review",
    async ({ action, confirm, endpoint }) => {
      const proposal = diff(1, "m_project", "f_budget", "120000");
      const person = diff(1, "m_person", "f_role", "Reviewer").records[0]!;
      proposal.records.push(
        { ...person, record_id: "r-reviewer", version_id: "v-reviewer" },
        {
          ...proposal.records[0]!,
          version_id: "v-later",
          effective_start: "2026-11-01",
          fields: [],
        },
      );
      const unrelated = diff(2, "m_project", "f_budget", "90000");
      const client = fakeClient({ 1: proposal, 2: unrelated });
      mount(client, {
        config: {
          schema: {
            ...schema,
            change_types: [
              {
                id: "budget_update",
                label: "Budget update",
                target_model: "m_project",
                touches: ["f_budget", "f_status"],
                required: [],
              },
            ],
          },
          defaultChangeTypeId: "budget_update",
        },
      });

      // Three decisions across five rows in two cards.
      await screen.findByRole("radio", { name: "Drafts (3)" });
      const [wholeChange, singleRows] = cards();
      expect(cards()).toHaveLength(2);
      const whole = within(wholeChange!);
      const single = within(singleRows!);
      expect(whole.getByRole("row", { name: /m_project:r-1.*120,?000/ })).toBeTruthy();
      expect(whole.getByRole("row", { name: /m_person:r-reviewer.*Reviewer/ })).toBeTruthy();
      expect(
        whole.getByRole("row", {
          name: /m_project:r-1.*No visible field differences.*Nov 1, 2026/,
        }),
      ).toBeTruthy();
      expect(whole.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
        "Record",
        "Effective",
        "Budget",
        "Status",
        "Role",
      ]);
      expect(whole.getByRole("button", { name: action }).closest("tr")).toBeNull();
      expect(single.getByRole("row", { name: /m_project:r-2/ })).toBeTruthy();
      expect(single.getAllByRole("button", { name: action })).toHaveLength(2);

      const actionPosts = () => client.postJson.mock.calls.filter(([path]) => path === endpoint);
      fireEvent.click(whole.getByRole("button", { name: action }));
      expect(actionPosts()).toEqual([]);
      const matchingConfirm = { name: (name: string) => name.startsWith(confirm) };
      expect(single.queryByRole("button", matchingConfirm)).toBeNull();
      fireEvent.click(whole.getByRole("button", matchingConfirm));
      await waitFor(() => expect(actionPosts()).toEqual([[endpoint, { change_set_id: 1 }]]));

      const unrelatedRow = within(single.getByRole("row", { name: /m_project:r-2/ }));
      fireEvent.click(unrelatedRow.getByRole("button", { name: action }));
      fireEvent.click(unrelatedRow.getByRole("button", matchingConfirm));
      await waitFor(() =>
        expect(actionPosts()).toEqual([
          [endpoint, { change_set_id: 1 }],
          [endpoint, { change_set_id: 2 }],
        ]),
      );
    },
  );

  it.each([
    { mode: "default", config: {}, grouped: false },
    { mode: "named", config: {}, grouped: false, notes: "Release readiness" },
    { mode: "scoped", config: { models: ["m_project"] }, grouped: false },
    { mode: "Canvas", config: { cardPerDraft: true }, grouped: false },
    { mode: "grouped", config: {}, grouped: true },
  ])(
    "renders all changed fields and preserves proposal actions in $mode Review",
    async ({ config, grouped, notes }) => {
      const project = diff(1, "m_project", "f_role", "Ready");
      const projectStatus = { ...project.records[0]!.fields[0]!, field_id: "f_status" };
      const budget = diff(1, "m_project", "f_budget", "120000").records[0]!.fields[0]!;
      project.records[0]!.fields = [budget, projectStatus];
      const person = diff(grouped ? 2 : 1, "m_person", "f_status", "42");
      const score = {
        field_id: "f_status",
        before: null,
        after: { type: "number" as const, value: "42" },
      };
      if (config.cardPerDraft) {
        person.records[0]!.fields = [];
        person.records[0]!.custom_fields = [score];
      }
      if (!grouped) project.records.push(person.records[0]!);

      const client = fakeClient({ 1: project, 2: person });
      const projectSummary = {
        ...summary(1, "ravi", notes),
        entry_notes: { "m_project:r-1:f_status": "Milestone reached" },
      };
      client.getJson.mockResolvedValue(
        grouped ? [projectSummary, summary(2, "mei")] : [projectSummary],
      );
      const renderDiffCell = vi.fn<RenderDiffCell>((column, field) =>
        field?.after ? `${column.type}: ${field.after.value}` : `No ${column.label} change`,
      );
      mount(client, {
        config: {
          ...config,
          schema: {
            ...schema,
            ...(config.cardPerDraft
              ? {
                  custom_fields: [
                    {
                      id: "d_score",
                      model_id: "m_person",
                      field_id: "f_status",
                      label: "Score",
                      type: "number",
                      lifecycle: "retired",
                    },
                  ],
                }
              : {
                  models: schema.models.map((model) =>
                    model.id === "m_person"
                      ? {
                          ...model,
                          fields: [
                            ...model.fields,
                            { id: "f_status", label: "Score", type: "number", required: false },
                          ],
                        }
                      : model,
                  ),
                }),
            change_types: [
              {
                id: "status_update",
                label: "Status update",
                target_model: "m_project",
                touches: ["f_status"],
                required: [],
              },
            ],
          },
          defaultChangeTypeId: "status_update",
        },
        surface: { renderDiffCell },
      });

      expect(await screen.findByRole("columnheader", { name: "Status (Project)" })).toBeTruthy();
      expect(screen.getByRole("columnheader", { name: "Score (Person)" })).toBeTruthy();
      const projectRow = screen.getByRole("row", { name: /m_project:r-1/ });
      const personRow = screen.getByRole("row", { name: /m_person:r-/ });
      expect(
        within(cards()[0]!)
          .getAllByRole("columnheader")
          .map((header) => header.textContent),
      ).toEqual([
        "Record",
        "Effective",
        "Status (Project)",
        "Score (Person)",
        "Budget",
        ...(grouped ? ["Actions"] : []),
      ]);
      expect(within(projectRow).getByText("number: 120000")).toBeTruthy();
      expect(within(personRow).queryByText("No Budget change")).toBeNull();
      expect(renderDiffCell).toHaveBeenCalledWith(
        expect.objectContaining({ field_id: "f_budget", model_id: "m_project" }),
        budget,
      );
      expect(within(projectRow).getByText("text: Ready")).toBeTruthy();
      expect(within(projectRow).getByText("By rule: Milestone reached")).toBeTruthy();
      expect(within(projectRow).queryByText("number: Ready")).toBeNull();
      expect(within(personRow).getByText("number: 42")).toBeTruthy();
      expect(within(personRow).queryByText("text: 42")).toBeNull();
      expect(renderDiffCell).toHaveBeenCalledWith(
        expect.objectContaining({ field_id: "f_status", model_id: "m_person", type: "number" }),
        score,
      );
      expect(renderDiffCell).toHaveBeenCalledWith(
        expect.objectContaining({ field_id: "f_status", model_id: "m_project", type: "text" }),
        projectStatus,
      );
      const statusCells = renderDiffCell.mock.calls.filter(
        ([column]) => column.field_id === "f_status",
      );
      for (const [column, field] of statusCells) {
        expect(field).toEqual(column.model_id === "m_person" ? score : projectStatus);
      }

      const targets = grouped
        ? [
            { element: projectRow, id: 1 },
            { element: personRow, id: 2 },
          ]
        : [{ element: cards()[0]!, id: 1 }];
      for (const { action, confirm, endpoint } of [
        { action: "Publish", confirm: /^Confirm publish/, endpoint: "/api/draft/approve" },
        { action: "Discard", confirm: /^Confirm discard/, endpoint: "/api/draft/discard" },
      ]) {
        for (const { element } of targets) {
          const scope = within(element);
          const button = scope.getByRole("button", { name: action });
          expect(button.closest("tr")).toBe(grouped ? element : null);
          fireEvent.click(button);
          fireEvent.click(scope.getByRole("button", { name: confirm }));
        }
        await waitFor(() =>
          expect(client.postJson.mock.calls.filter(([path]) => path === endpoint)).toEqual(
            targets.map(({ id }) => [endpoint, { change_set_id: id }]),
          ),
        );
      }
    },
  );

  it("confirms Revert once for an unnamed published change with two dates on the same record", async () => {
    const published = diff(5, "m_project", "f_budget", "90000");
    const dated = diff(5, "m_project", "f_budget", "120000").records[0]!;
    published.records.push({ ...dated, version_id: "v-5-nov", effective_start: "2026-11-01" });
    const client = fakeClient({ 5: published });
    mount(client);

    fireEvent.click(await screen.findByRole("radio", { name: "Published (2)" }));
    expect(await screen.findByText("2 changes")).toBeTruthy();
    expect(screen.getByRole("row", { name: /m_project:r-5.*Oct 1, 2026.*90,?000/ })).toBeTruthy();
    expect(screen.getByRole("row", { name: /m_project:r-5.*Nov 1, 2026.*120,?000/ })).toBeTruthy();
    const revert = screen.getByRole("button", { name: "Revert" });
    expect(revert.closest("tr")).toBeNull();
    const reverts = () => client.postJson.mock.calls.filter(([path]) => path === "/api/revert");
    fireEvent.click(revert);
    expect(reverts()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /^Confirm revert/ }));
    await waitFor(() =>
      expect(reverts()).toEqual([
        ["/api/revert", { app_id: "canvas", customer_id: "canvas", change_set_id: 5 }],
      ]),
    );
  });

  it("read-only shows the same cards and footers without Publish, Discard or Revert", async () => {
    for (const config of [{}, { cardPerDraft: true }]) {
      const view = mount(fakeClient(), {
        config,
        surface: {
          readOnly: true,
          discardNote: true,
          renderCardFooter: (card) => (card.kind === "named" ? <span>Threads</span> : null),
        },
      });
      await waitFor(() => expect(cards().length).toBeGreaterThan(0));
      expect(screen.queryByRole("button", { name: /^(Publish|Discard|Revert)$/ })).toBeNull();
      fireEvent.click(screen.getByRole("radio", { name: /^Published/ }));
      await waitFor(() => expect(cards()[0]!.getAttribute("data-card-status")).toBe("published"));
      expect(screen.queryByRole("button", { name: /^(Publish|Discard|Revert)$/ })).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      view.unmount();
    }
  });

  it("without pending drafts is the published history alone, and never reads drafts", async () => {
    const client = fakeClient();
    mount(client, { config: { cardPerDraft: true, pending: false } });
    await waitFor(() => expect(cards()).toHaveLength(1));
    const tabs = screen.getByRole("radiogroup", { name: "Approval status" });
    expect(
      within(tabs)
        .getAllByRole("radio")
        .map((radio) => radio.textContent),
    ).toEqual(["Published (1)"]);
    expect(cards()[0]!.getAttribute("data-card-status")).toBe("published");
    expect(document.querySelector("[data-pending]")!.getAttribute("data-pending")).toBe("0");
    expect(client.getJson).not.toHaveBeenCalled();
  });

  it("renders app content under each card", async () => {
    mount(fakeClient(), {
      config: { cardPerDraft: true },
      surface: {
        renderCardFooter: (card) =>
          card.kind === "named" ? <span>Threads for draft {card.change_set_id}</span> : null,
      },
    });
    await screen.findByText("Threads for draft 3");
    expect(document.querySelectorAll("[data-card-footer]")).toHaveLength(3);
  });

  it("renders a status loading state before transitioning to EmptyState for empty drafts and load errors", async () => {
    let resolveDrafts!: (rows: unknown[]) => void;
    const emptyClient = fakeClient();
    emptyClient.getJson.mockImplementation((path: string) => {
      if (path === "/api/drafts") {
        return new Promise((resolve) => {
          resolveDrafts = resolve;
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    const onCta = vi.fn();
    const view = mount(emptyClient, {
      surface: {
        emptyStateDrafts: {
          title: "Nothing to review",
          body: "Stage edits first.",
          cta: { label: "Back to work", onClick: onCta },
        },
      },
    });

    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Loading…");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(document.querySelector("[data-empty-state]")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();

    resolveDrafts([]);

    await screen.findByRole("heading", { name: "Nothing to review" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(document.querySelector("[data-empty-state]")).toHaveAttribute("data-tone", "neutral");
    expect(screen.getByText("Stage edits first.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to work" }));
    expect(onCta).toHaveBeenCalledOnce();
    view.unmount();

    const failingClient = fakeClient();
    failingClient.getJson.mockRejectedValueOnce(new Error("Network down"));
    mount(failingClient);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveAttribute("data-tone", "danger");
    expect(alert.textContent).toContain("Could not load: Network down");
  });
});
