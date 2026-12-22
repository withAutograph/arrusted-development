// Correcting a pending proposal in Review: selected values, conflict choices
// and the replacement, without approving anything.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

import { ToastProvider } from "@autograph/components";
import type { DraftSummary, FieldValue, KernelClient, RecordDiff, Schema } from "@contracts";

import {
  DraftReviewSurface,
  useDraftReview,
  type DraftReviewSurfaceProps,
  type UseDraftReviewConfig,
} from "../index";

const schema: Schema = {
  app_id: "starter",
  customer_id: "starter",
  version: "v1",
  change_types: [],
  models: [
    {
      id: "note",
      kind: "entity",
      label: "Note",
      fields: [
        { id: "title", label: "Title", type: "text", required: true },
        { id: "body", label: "Body", type: "text", required: false },
        { id: "due", label: "Due", type: "date", required: false },
        { id: "tags", label: "Tags", type: "text_list", required: false },
      ],
    },
  ],
};

const text = (value: string): FieldValue => ({ type: "text", value });

function note(n: number, overrides: Partial<RecordDiff> = {}): RecordDiff {
  return {
    model_id: "note",
    record_id: `note-${n}`,
    version_id: `v-${n}-${overrides.effective_start ?? "jan"}`,
    change_set_id: 42,
    stage: "draft",
    effective_start: "2026-01-01",
    before_tombstones_record: false,
    after_tombstones_record: false,
    before_untombstones_record: false,
    after_untombstones_record: false,
    fields: [
      { field_id: "title", before: text(`Old ${n}`), after: text(`Title ${n}`) },
      { field_id: "body", before: null, after: text(`Body ${n}`) },
    ],
    custom_fields: [],
    ...overrides,
  };
}

/** Fifty notes: one also changes at a later date, one has tags and one is deleted. */
const proposal = [
  ...Array.from({ length: 49 }, (_, index) => note(index + 1)),
  note(1, { effective_start: "2026-02-01" }),
  note(50, { after_tombstones_record: true }),
];
proposal[5]!.fields.push({
  field_id: "due",
  before: null,
  after: { type: "date", value: "2026-02-01" },
});
proposal[4]!.fields.push({
  field_id: "tags",
  before: null,
  after: { type: "text_list", value: ["Quarterly"] },
});

const replacement = note(3, {
  fields: [{ field_id: "title", before: text("Old 3"), after: text("Corrected 3") }],
});

type CorrectionBody = { idempotencyKey: string; corrections: unknown[]; resolutions?: unknown[] };

function host(correct: (attempt: number) => unknown, visible = () => proposal) {
  let id = 42;
  const sent: CorrectionBody[] = [];
  const summary = (): DraftSummary => ({
    id,
    schema_revision_id: "1",
    actor_id: "author",
    source_kind: "work_session",
    source_ref: null,
    change_type_id: null,
    notes: null,
    created_at: "2026-01-01T00:00:00Z",
  });
  const postJson = vi.fn(async (path: string, body: unknown) => {
    if (path === "/api/diff")
      return {
        change_set_id: id,
        source_change_set_id: id,
        records: (id === 42 ? visible() : [replacement]).map((record) => ({
          ...record,
          fields: record.fields.map((field) => ({ proposed: true, ...field })),
        })),
      };
    if (path === "/api/activity") return [];
    if (path === "/api/draft/correct") {
      sent.push(body as CorrectionBody);
      const result = correct(sent.length) as { ok: boolean; change_set?: { id: number } };
      if (result.ok) id = result.change_set!.id;
      return result;
    }
    throw new Error(`Unexpected POST ${path}`);
  });
  const client = { getJson: vi.fn(async () => [summary()]), postJson } as unknown as KernelClient;
  return { client, sent, paths: () => postJson.mock.calls.map(([path]) => path) };
}

function Review({
  client,
  config,
  surface,
}: {
  client: KernelClient;
  config?: Partial<UseDraftReviewConfig>;
  surface?: Partial<DraftReviewSurfaceProps>;
}) {
  const controller = useDraftReview({
    client,
    scope: { appId: "starter", customerId: "starter" },
    schema,
    primaryModel: "note",
    defaultChangeTypeId: "",
    cardPerDraft: true,
    compactActions: true,
    canCorrectField: () => true,
    ...config,
  });
  return (
    <>
      <button onClick={() => void controller.reload()}>Refresh Review</button>
      <DraftReviewSurface
        controller={controller}
        relationLabel={() => null}
        renderPrimaryCell={(row) => <span>{row.record_id}</span>}
        {...surface}
      />
    </>
  );
}

const mount = (props: Parameters<typeof Review>[0]) =>
  render(
    <ToastProvider>
      <Review {...props} />
    </ToastProvider>,
  );

/** A note's row; `at` picks among its dates. */
const row = (n: number, at = 0) =>
  within(screen.getAllByText(`note-${n}`).flatMap((cell) => cell.closest("tr") ?? [])[at]!);
const input = (n: number, label: string, at = 0) =>
  row(n, at).getByRole("textbox", { name: new RegExp(`Correct ${label}`) });
const type = (n: number, label: string, value: string, at = 0) =>
  fireEvent.change(input(n, label, at), { target: { value } });
const submit = () => screen.getByRole("button", { name: "Submit for review" });
const startEditing = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "Edit proposal" }));
const clearBody = (n: number) => {
  const cell = input(n, "Body").closest<HTMLElement>("[data-correction]")!;
  fireEvent.click(within(cell).getByRole("button", { name: "Clear" }));
};

const accepted = { ok: true, change_set: { id: 43, discarded_change_set_id: 42 } };
const conflict = (observedOrder: number) => ({
  ok: false,
  conflicts: [{ modelId: "note", recordId: "note-4", observedOrder }],
});

describe("proposal corrections", () => {
  it("corrects three of fifty records, resolves a fourth and shows the replacement", async () => {
    const { client, sent, paths } = host((attempt) =>
      attempt === 1 ? conflict(7) : attempt === 2 ? conflict(9) : accepted,
    );
    mount({ client });
    await startEditing();
    // The unrevised proposal cannot be decided while it has open edits.
    expect(screen.queryByRole("button", { name: /Approve|Reject/ })).toBeNull();
    expect(submit()).toBeDisabled();
    // Unsupported values and deletions stay visible without a control.
    expect(row(5).getByText('"Quarterly"')).toBeVisible();
    expect(row(5).getAllByRole("textbox")).toHaveLength(2);
    expect(row(50).getByText("Delete record")).toBeVisible();
    expect(row(50).queryByRole("textbox")).toBeNull();

    type(1, "Title", "Corrected February", 1);
    clearBody(2);
    type(3, "Title", "Corrected 3");
    type(4, "Title", "Corrected 4");
    fireEvent.click(submit());

    const three = [
      {
        modelId: "note",
        recordId: "note-1",
        effectiveStart: "2026-02-01",
        values: { title: "Corrected February" },
      },
      {
        modelId: "note",
        recordId: "note-2",
        effectiveStart: "2026-01-01",
        values: { body: null },
      },
      {
        modelId: "note",
        recordId: "note-3",
        effectiveStart: "2026-01-01",
        values: { title: "Corrected 3" },
      },
    ];
    const fourth = {
      modelId: "note",
      recordId: "note-4",
      effectiveStart: "2026-01-01",
      values: { title: "Corrected 4" },
    };
    const keep = await screen.findByRole("radio", { name: "Keep the proposed changes" });
    expect(sent[0]).toEqual({
      change_set_id: 42,
      idempotencyKey: expect.any(String),
      corrections: [...three, fourth],
    });
    // Edits stay, nothing is chosen for the reviewer, and a choice is required.
    await waitFor(() => expect(input(4, "Title")).toBeEnabled());
    expect(input(4, "Title")).toHaveValue("Corrected 4");
    expect(input(1, "Title", 1)).toHaveValue("Corrected February");
    expect(input(1, "Title")).toHaveValue("Title 1");
    expect(keep).not.toBeChecked();
    expect(submit()).toBeDisabled();

    // The record changes again, which withdraws the earlier choice.
    fireEvent.click(keep);
    fireEvent.click(submit());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.resolutions).toEqual([
      { modelId: "note", recordId: "note-4", observedOrder: 7, choice: "keep" },
    ]);
    await waitFor(() => expect(input(4, "Title")).toBeEnabled());
    expect(screen.getByRole("radio", { name: "Keep the proposed changes" })).not.toBeChecked();
    expect(submit()).toBeDisabled();

    // A dropped record leaves the replacement along with its corrections.
    fireEvent.click(screen.getByRole("radio", { name: "Drop this record from the proposal" }));
    expect(input(4, "Title")).toBeDisabled();
    fireEvent.click(submit());
    expect(await screen.findByText("Submitted draft #43 for review.")).toBeVisible();
    expect(sent[2]).toMatchObject({
      corrections: three,
      resolutions: [{ modelId: "note", recordId: "note-4", observedOrder: 9, choice: "drop" }],
    });
    expect(new Set(sent.map((body) => body.idempotencyKey)).size).toBe(3);

    // The replacement is the pending card, still waiting for a decision.
    expect(row(3).getByText("Corrected 3")).toBeVisible();
    expect(screen.queryByText("note-1")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Approve draft" })).toBeEnabled();
    expect(paths()).not.toContain("/api/draft/approve");
  });

  it("waits for the newest comparison when a reload overtakes the conflict read", async () => {
    const { client } = host(() => conflict(7));
    mount({ client });
    await startEditing();
    type(3, "Title", "Corrected 3");
    const get = vi.mocked(client.getJson);
    const read = get.getMockImplementation()!;
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    get.mockClear();
    get.mockImplementationOnce(async (...args) => {
      await first.promise;
      return read(...args);
    });
    get.mockImplementationOnce(async (...args) => {
      await second.promise;
      return read(...args);
    });
    fireEvent.click(submit());
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Refresh Review" }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await act(async () => {
      first.resolve();
    });
    expect(screen.queryByRole("radio", { name: "Keep the proposed changes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Submit for review" })).toBeNull();
    second.resolve();
    await screen.findByRole("radio", { name: "Keep the proposed changes" });
    expect(input(3, "Title")).toHaveValue("Corrected 3");
  });

  it("withholds conflict choices until the latest values load", async () => {
    const { client, sent } = host(() => conflict(7));
    mount({ client });
    await startEditing();
    type(3, "Title", "Corrected 3");
    vi.mocked(client.getJson).mockRejectedValueOnce(new Error("Offline"));
    fireEvent.click(submit());
    await screen.findByText(/Could not load: Offline/);
    fireEvent.click(screen.getByRole("button", { name: "Refresh Review" }));
    await screen.findByText(/Could not load the latest values/);
    expect(screen.queryByRole("radio", { name: "Keep the proposed changes" })).toBeNull();
    expect(input(3, "Title")).toHaveValue("Corrected 3");
    fireEvent.click(screen.getByRole("button", { name: "Retry loading values" }));
    await screen.findByRole("radio", { name: "Keep the proposed changes" });
    expect(sent).toHaveLength(1);
    expect(submit()).toBeDisabled();
  });

  it("keeps a confirmed replacement closed through a failed refresh", async () => {
    const { client, sent } = host(() => accepted);
    mount({ client });
    await startEditing();
    type(3, "Title", "Corrected 3");
    vi.mocked(client.getJson).mockRejectedValueOnce(new Error("Offline"));
    fireEvent.click(submit());
    await screen.findByText(/Submitted draft #43 for review, but failed to refresh/);
    expect(
      screen.queryByRole("button", { name: /Approve draft|Reject draft|Edit proposal/ }),
    ).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("shows intervening changes read-only and never fills in missing fields after refresh", async () => {
    const inherited = {
      field_id: "body",
      before: text("Published later"),
      after: text("Old body"),
      proposed: false,
    };
    let visible = [note(3, { fields: [note(3).fields[0]!, inherited] })];
    const { client, sent } = host(
      () => accepted,
      () => visible,
    );
    mount({ client });
    await startEditing();
    expect(row(3).getByText("Published later")).toBeVisible();
    expect(row(3).queryByLabelText(/Correct Body/)).toBeNull();
    type(3, "Title", "Private correction");
    visible = [note(3, { fields: [inherited] })];
    fireEvent.click(screen.getByRole("button", { name: "Refresh Review" }));
    await screen.findByText(/The visible fields changed/);
    expect(screen.queryByText("Title 3")).toBeNull();
    expect(screen.queryByRole("button", { name: "Submit for review" })).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("keeps corrections visible for a since-deleted record until the reviewer drops it", async () => {
    let deleted = false;
    const { client, sent } = host(
      (attempt) => {
        deleted = true;
        return attempt === 1
          ? { ok: false, conflicts: [{ ...conflict(7).conflicts[0]!, deleted: true }] }
          : accepted;
      },
      () => [note(3), note(4, { before_tombstones_record: deleted })],
    );
    mount({ client });
    await startEditing();
    type(3, "Title", "Corrected 3");
    type(4, "Title", "Corrected 4");
    fireEvent.click(submit());
    await screen.findByText(/This record was deleted/);
    expect(screen.queryByRole("radio", { name: "Keep the proposed changes" })).toBeNull();
    expect(input(4, "Title")).toHaveValue("Corrected 4");
    fireEvent.click(row(4).getByRole("button", { name: "Undo" }));
    expect(input(4, "Title")).toHaveValue("Title 4");
    fireEvent.click(
      await screen.findByRole("radio", { name: "Drop this record from the proposal" }),
    );
    expect(input(3, "Title")).toHaveValue("Corrected 3");
    fireEvent.click(submit());
    await screen.findByText("Submitted draft #43 for review.");
    expect(sent[1]?.resolutions).toEqual([
      { modelId: "note", recordId: "note-4", observedOrder: 7, choice: "drop" },
    ]);
    expect(sent[1]).toMatchObject({
      corrections: [{ recordId: "note-3", values: { title: "Corrected 3" } }],
      resolutions: [{ recordId: "note-4", choice: "drop" }],
    });
  });

  it("reopens on a changed set of visible fields before Undo and Clear", async () => {
    let visible = [note(3, { fields: note(3).fields.slice(0, 1) })];
    const { client, sent } = host(
      () => accepted,
      () => visible,
    );
    mount({ client });
    await startEditing();
    visible = [note(3)];
    fireEvent.click(screen.getByRole("button", { name: "Refresh Review" }));
    await screen.findByText(/The visible fields changed/);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel edits" }));
    await startEditing();
    await screen.findByRole("textbox", { name: /Correct Body/ });
    clearBody(3);
    fireEvent.click(row(3).getByRole("button", { name: "Undo" }));
    expect(input(3, "Body")).toHaveValue("Body 3");
    expect(submit()).toBeDisabled();
    clearBody(3);
    fireEvent.click(submit());
    await screen.findByText("Submitted draft #43 for review.");
    expect(sent[0]!.corrections).toMatchObject([{ recordId: "note-3", values: { body: null } }]);
  });

  it("can retry only the original request when visibility changes after a lost reply", async () => {
    let visible = [note(3)];
    const { client, sent } = host(
      (attempt) => {
        if (attempt === 1) {
          visible = [note(3, { fields: note(3).fields.slice(0, 1) })];
          throw new TypeError("Reply lost");
        }
        return accepted;
      },
      () => visible,
    );
    mount({ client });
    await startEditing();
    clearBody(3);
    fireEvent.click(submit());
    await screen.findByText(/check the original request/);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel edits" })).toBeDisabled();
    fireEvent.click(submit());
    await screen.findByText("Submitted draft #43 for review.");
    expect(sent[1]).toEqual(sent[0]);
  });

  it("keeps edits after a lost reply and retries with the same key", async () => {
    const { client, sent } = host((attempt) => {
      if (attempt === 1) throw new TypeError("Reply lost");
      return accepted;
    });
    mount({ client });
    await startEditing();
    type(3, "Title", "Corrected 3");
    fireEvent.click(submit());
    expect(
      await screen.findByText(
        "Could not confirm the result. Your edits are kept. Submit again to check.",
      ),
    ).toBeVisible();
    expect(input(3, "Title")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel edits" })).toBeDisabled();
    type(3, "Title", "Another edit");
    expect(input(3, "Title")).toHaveValue("Corrected 3");
    fireEvent.click(submit());
    await screen.findByText("Submitted draft #43 for review.");
    expect(sent[1]).toEqual(sent[0]);
  });

  it("clears an optional date only with an explicit Clear", async () => {
    const { client, sent } = host(() => accepted);
    mount({ client });
    await startEditing();
    const date = row(6).getByLabelText(/Correct Due/);
    fireEvent.change(date, { target: { value: "" } });
    expect(row(6).getByText("Enter a date or choose Clear.")).toBeVisible();
    expect(submit()).toBeDisabled();
    const cell = date.closest<HTMLElement>("[data-correction]")!;
    fireEvent.click(within(cell).getByRole("button", { name: "Clear" }));
    fireEvent.click(submit());
    await screen.findByText("Submitted draft #43 for review.");
    expect(sent[0]!.corrections).toMatchObject([{ recordId: "note-6", values: { due: null } }]);
  });

  it("requires a title and sends nothing for a value put back", async () => {
    const { client, sent } = host(() => accepted);
    mount({ client });
    await startEditing();
    const title = input(3, "Title").closest<HTMLElement>("[data-correction]")!;
    expect(within(title).queryByRole("button", { name: "Clear" })).toBeNull();
    type(3, "Title", "");
    expect(within(title).getByText("Enter a value.")).toBeVisible();
    expect(submit()).toBeDisabled();
    type(3, "Title", "Title 3");
    expect(screen.getByText("Change at least one value.")).toBeVisible();
    expect(submit()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel edits" }));
    expect(screen.getByRole("button", { name: "Approve draft" })).toBeEnabled();
    expect(sent).toEqual([]);
  });

  it("restores standalone edits through the load error and keeps the lost reply key", async () => {
    const { client, sent } = host((attempt) => {
      if (attempt === 1) throw new TypeError("Reply lost");
      return accepted;
    });
    const get = vi.fn<NonNullable<UseDraftReviewConfig["proposal"]>["get"]>(async (id) => ({
      id,
      status: sent.length === 2 ? "discarded" : "draft",
      created_at: "2026-01-01T00:00:00Z",
    }));
    mount({ client, config: { proposal: { id: 42, get } } });
    await startEditing();
    type(3, "Title", "Corrected 3");
    get.mockRejectedValueOnce(new Error("Offline"));
    fireEvent.click(submit());

    const loadError = within(await screen.findByRole("alert", { name: "" }));
    expect(loadError.getByRole("heading", { name: "Could not load: Offline" })).toBeVisible();
    expect(screen.queryByText("note-3")).toBeNull();
    expect(screen.queryByRole("button", { name: /Approve|Reject|Submit for review/ })).toBeNull();
    fireEvent.click(loadError.getByRole("button", { name: "Retry loading proposal" }));

    const submitAgain = await screen.findByRole("button", { name: "Submit for review" });
    expect(input(3, "Title")).toHaveValue("Corrected 3");
    expect(sent).toHaveLength(1);
    expect(get.mock.calls).toEqual([[42], [42], [42]]);

    fireEvent.click(submitAgain);
    await screen.findByText("Submitted draft #43 for review.");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it.each<[string, Omit<Parameters<typeof Review>[0], "client">]>([
    ["a viewer", { surface: { readOnly: true } }],
    ["a host that has not opted in", { config: { canCorrectField: undefined } }],
    ["a proposal without an editable field", { config: { canCorrectField: () => false } }],
    ["a custom cell renderer", { surface: { renderDiffCell: () => "Masked" } }],
  ])("offers no editing to %s", async (_, props) => {
    mount({ client: host(() => accepted).client, ...props });
    await screen.findByText("note-3");
    expect(screen.queryByRole("button", { name: "Edit proposal" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
