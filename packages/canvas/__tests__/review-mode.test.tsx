// Review mode and draft threads over the in-memory drafts client: no drafts
// client means no Work/Review toggle; every member gets it and reads the same
// cards, threads and authors, but only an approver acts and only a draft's
// author or an approver resolves; the toggle swaps the plane for the review
// and back without losing the staged view; Publish and Discard confirm first,
// Discard saves an optional note; card threads take replies; the author's
// Comments pane shows threads on drafts this session saved; with mainline
// Saves Review is the published changelog.
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";

import { bootstrapAdvancedGrid } from "@modules/editable-grid/grid-advanced";
import type {
  ChangeSetDecision,
  ChangeSetDiff,
  DraftSummary,
  RecentActivityEntry,
} from "@contracts";

import { Canvas } from "../canvas";
import { ProposalReview } from "../review-mode";
import { useSessionDrafts } from "../draft-threads";
import type { CanvasDrafts, CanvasSessionDraft } from "../client";
import { createMemoryCanvasClient, type MemoryCanvas } from "../memory-client";
import {
  approveMemory,
  authors,
  draftThreadId,
  seedDrafts,
  seedPublished,
  seedRejected,
} from "../stories/fixtures/approve";
import {
  canvasDefinition,
  canvasMemory,
  send,
  sessionId,
  typicalLayout,
  unitIds,
} from "../stories/fixtures/canvas";
import { change, gridRows, personId, projectId, stageAs } from "../stories/fixtures/grid";

bootstrapAdvancedGrid({ allowMissingLicense: true });

function mount(memory: MemoryCanvas) {
  return render(
    <div style={{ width: 1400, height: 900 }}>
      <Canvas client={memory.client} sessionId={sessionId} />
    </div>,
  );
}

/** Review, with the count of drafts waiting on the viewer in its name. */
const review = () => screen.findByRole("radio", { name: /^Review/ });
const modeRadio = (name: "Work" | "Review") =>
  within(screen.getByRole("radiogroup", { name: "Canvas mode" })).getByRole("radio", {
    name: name === "Review" ? /^Review/ : name,
  });
const cards = () => [...document.querySelectorAll<HTMLElement>("[data-card]")];
const ownThreadId = "e0000000-0000-4000-8000-000000000002";

const threadOf = () =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-draft-thread="${draftThreadId}"]`);
    expect(found).not.toBeNull();
    return found!;
  });

describe("Review mode", () => {
  it("refreshes the published name after approving a rename through a link", async () => {
    const memory = approveMemory();
    const id = memory.seedDraft({
      actorId: authors.ravi,
      sessionId: "rename",
      changes: [change(2, "f_name", { type: "text", value: "Renamed project" })],
    });
    const read = vi.spyOn(memory.client.session, "request");
    memory.client.drafts!.threads.list = async () => ({
      threads: [],
      canResolve: false,
      ruleNotes: { [`m_project:${projectId(2)}:f_budget`]: "Check estimate" },
    });
    let pending = true;
    memory.client.drafts!.get = async () => ({
      id,
      actor_id: authors.ravi,
      created_at: "2026-01-01T00:00:00Z",
      status: pending ? "draft" : "mainline",
      notes: null,
    });
    render(<ProposalReview client={memory.client} id={id} href={(next) => `/review/${next}`} />);
    const title = () => document.querySelector(`[data-record-cell="${projectId(2)}"]`);
    await waitFor(() => expect(title()).toHaveTextContent("Customer portal"));
    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Notes behind these changes" })).toHaveTextContent(
        "Customer portal · Budget",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Approve draft" }));
    pending = false;
    fireEvent.click(screen.getByRole("button", { name: "Confirm approve" }));
    await waitFor(() => expect(title()).toHaveTextContent("Renamed project"));
    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Notes behind these changes" })).toHaveTextContent(
        "Renamed project · Budget",
      ),
    );
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps three corrections separate from the full proposal before and after approval", async () => {
    const memory = canvasMemory(typicalLayout, 50, { canApprove: true });
    const id = memory.seedDraft({
      actorId: authors.ravi,
      sessionId: "revised",
      changes: [
        ...Array.from({ length: 50 }, (_, index) =>
          change(index + 1, "f_estimate", { type: "number", value: "62" }),
        ),
        change(1, "f_status", { type: "enum", value: "planned" }),
        change(3, "f_owner", null),
      ],
    });
    let pending = true;
    memory.client.drafts!.get = async () => ({
      id,
      actor_id: authors.ravi,
      created_at: "2026-01-01T00:00:00Z",
      status: pending ? "draft" : "mainline",
      notes: "Updated delivery estimates",
      replaces_change_set_id: 13,
      revision_changes: [
        {
          model_id: "m_project",
          record_id: projectId(1),
          effective_start: "2026-03-01",
          field_id: "f_status",
          before: { type: "enum", value: "on_hold" },
          after: { type: "enum", value: "planned" },
          before_enum: {
            option_id: "on_hold",
            event_schema_revision_id: "1",
            event_label: "Paused",
            current_label: "On hold",
          },
          after_enum: {
            option_id: "planned",
            event_schema_revision_id: "1",
            event_label: "Scheduled",
            current_label: "Planned",
          },
        },
        {
          model_id: "m_project",
          record_id: projectId(2),
          effective_start: "2026-03-01",
          field_id: "f_client",
          before: { type: "text", value: "Revised client" },
        },
        {
          model_id: "m_project",
          record_id: projectId(3),
          effective_start: "2026-03-01",
          field_id: "f_owner",
          before: { type: "relation", value: { type: "record_id", value: personId(1) } },
          after: null,
        },
      ],
    });
    render(<ProposalReview client={memory.client} id={id} href={(next) => `/review/${next}`} />);
    const comparison = await screen.findByRole("region", { name: "Changes from previous version" });
    expect(within(comparison).getAllByRole("row")).toHaveLength(4);
    expect(await within(comparison).findByText("Billing migration")).toBeVisible();
    const status = within(comparison).getByRole("row", { name: /Status/ });
    expect(within(status).getByText("Mar 1, 2026")).toBeVisible();
    expect(within(status).getByText("Paused")).toBeVisible();
    expect(within(status).getByText("Scheduled")).toBeVisible();
    expect(status).not.toHaveTextContent("on_hold");
    expect(within(comparison).getByRole("row", { name: /Revised client/ })).toHaveTextContent(
      "Revised client → Withdrawn",
    );
    await waitFor(() =>
      expect(within(comparison).getByRole("row", { name: /Owner/ })).toHaveTextContent(
        "Maya Okafor → Cleared",
      ),
    );
    expect(within(comparison).queryByText("62")).toBeNull();
    expect(await screen.findByText("Updated delivery estimates")).toBeVisible();
    expect(cards()).toHaveLength(1);
    expect(within(cards()[0]!).getAllByText("62")).toHaveLength(50);
    expect(screen.getByRole("link", { name: "View previous version" })).toHaveAttribute(
      "href",
      "/review/13",
    );

    fireEvent.click(screen.getByRole("button", { name: "Approve draft" }));
    pending = false;
    fireEvent.click(screen.getByRole("button", { name: "Confirm approve" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Approve draft" })).toBeNull());
    expect(
      within(screen.getByRole("region", { name: "Changes from previous version" })).getAllByRole(
        "row",
      ),
    ).toHaveLength(4);
    expect(within(cards()[0]!).getAllByText("62")).toHaveLength(50);
  });

  it.each([
    { previous: 13, json: false, copy: "The visible field edits are unchanged." },
    { previous: 13, json: true, copy: "Open the previous version to compare these proposals." },
    { previous: undefined, json: true, copy: undefined },
  ])(
    "keeps comparison visibility and fallback tied to the previous version ($previous, $json)",
    async ({ previous, json, copy }) => {
      const memory = approveMemory(false);
      const { ravi: id } = seedDrafts(memory);
      const changes: Awaited<ReturnType<NonNullable<CanvasDrafts["get"]>>>["revision_changes"] =
        json
          ? [
              {
                model_id: "m_project",
                record_id: projectId(2),
                effective_start: "2026-03-01",
                field_id: "f_budget",
                before: { type: "json", value: { raw: "unrendered payload" } },
                after: null,
              },
            ]
          : [];
      memory.client.drafts!.get = async () => ({
        id,
        actor_id: authors.ravi,
        created_at: "2026-01-01T00:00:00Z",
        status: "draft",
        notes: "Full proposal remains reviewable",
        replaces_change_set_id: previous,
        revision_changes: changes,
      });
      render(<ProposalReview client={memory.client} id={id} href={(next) => `/review/${next}`} />);
      expect(await screen.findByText("Full proposal remains reviewable")).toBeVisible();
      if (copy) {
        const comparison = screen.getByRole("region", { name: "Changes from previous version" });
        expect(within(comparison).getByText(copy)).toBeVisible();
        expect(screen.getByRole("link", { name: "View previous version" })).toBeVisible();
      } else {
        expect(screen.queryByRole("region", { name: "Changes from previous version" })).toBeNull();
        expect(screen.queryByRole("link", { name: "View previous version" })).toBeNull();
      }
      expect(screen.queryByText(/unrendered payload/)).toBeNull();
    },
  );

  it("keeps a replaced proposal in place without opening anyone's Canvas", async () => {
    const memory = approveMemory(false);
    const id = await seedRejected(memory);
    const client = memory.client;
    const subscribe = vi.spyOn(client, "subscribe");
    const read = vi.spyOn(client.session, "request");
    const get = vi.fn(async (target: number) => ({
      id: target,
      status: "discarded" as const,
      actor_id: authors.ravi,
      created_at: "2026-01-01T00:00:00Z",
      notes: "Previous estimate",
      discard_reason: "Split estimate",
      replaces_change_set_id: 13,
      replaced_by_change_set_id: 99,
    }));
    client.drafts!.get = get;
    render(<ProposalReview client={client} id={id} href={(next) => `/review/${next}`} />);
    expect(await screen.findByRole("link", { name: "View its revision" })).toHaveAttribute(
      "href",
      "/review/99",
    );
    expect(screen.getByRole("link", { name: "View previous version" })).toHaveAttribute(
      "href",
      "/review/13",
    );
    expect(screen.getByText("Open the previous version to compare these proposals.")).toBeVisible();
    expect(screen.getByText("Split estimate")).toBeVisible();
    expect(cards()).toHaveLength(1);
    expect(within(cards()[0]!).getByText("Replaced")).toBeVisible();
    expect(within(cards()[0]!).queryByText("Rejected")).toBeNull();
    expect(get.mock.calls).toEqual([[id]]);
    expect(subscribe).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  /** A pending draft whose host accepts corrections and records the replacement. */
  function correctable(canApprove = true) {
    const memory = approveMemory(canApprove);
    const drafts = memory.client.drafts!;
    drafts.supportsCorrection = true;
    const seed = (value: string) =>
      memory.seedDraft({
        actorId: authors.ravi,
        sessionId: "correctable",
        changes: [change(2, "f_client", { type: "text", value })],
      });
    const id = seed("Proposed client");
    let next: number | undefined;
    const original = drafts.kernel.postJson;
    const post = vi.fn(async (path: string, body: unknown) => {
      if (path === "/api/diff") {
        const diff = await original<ChangeSetDiff>(path, body);
        for (const row of diff.records)
          for (const field of row.fields) Object.assign(field, { proposed: true });
        return diff;
      }
      if (path !== "/api/draft/correct") return original(path, body);
      await original("/api/draft/discard", { change_set_id: id });
      next = seed("Corrected client");
      return { ok: true, change_set: { id: next, discarded_change_set_id: id } };
    });
    drafts.kernel.postJson = post as typeof original;
    drafts.get = async (target) => ({
      id: target,
      actor_id: authors.ravi,
      created_at: "2026-01-01T00:00:00Z",
      status: target === id && next !== undefined ? "discarded" : "draft",
      notes: null,
      ...(target === id
        ? { replaced_by_change_set_id: next }
        : {
            replaces_change_set_id: id,
            revision_changes: [
              {
                model_id: "m_project",
                record_id: projectId(2),
                effective_start: "2026-10-01",
                field_id: "f_client",
                before: { type: "text", value: "Proposed client" },
                after: { type: "text", value: "Corrected client" },
              },
            ],
          }),
    });
    return { memory, id, next: () => next, posts: () => post.mock.calls.map(([path]) => path) };
  }

  async function correctClient() {
    fireEvent.click(await screen.findByRole("button", { name: "Edit proposal" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Correct Client/ }), {
      target: { value: "Corrected client" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
  }

  it("links a corrected proposal to its successor and closes the old one", async () => {
    const { memory, id, next, posts } = correctable();
    render(<ProposalReview client={memory.client} id={id} href={(to) => `/review/${to}`} />);
    await correctClient();
    const link = await screen.findByRole("link", { name: "View its revision" });
    expect(link).toHaveAttribute("href", `/review/${next()}`);
    await waitFor(() => expect(cards()[0]).toHaveAttribute("data-card-status", "rejected"));
    expect(
      screen.queryByRole("button", { name: /Approve draft|Reject draft|Edit proposal/ }),
    ).toBeNull();
    expect(posts()).not.toContain("/api/draft/approve");
  });

  it("compares a replacement with its original above the Canvas queue", async () => {
    const { memory, id, next, posts } = correctable();
    mount(memory);
    fireEvent.click(await review());
    await correctClient();
    await waitFor(() => expect(next()).toBeDefined());
    expect(await screen.findByText(`Draft #${next()} replaces draft #${id}`)).toBeVisible();
    const comparison = await screen.findByRole("region", { name: "Changes from previous version" });
    expect(within(comparison).getByText("Proposed client")).toBeVisible();
    expect(within(comparison).getByText("Corrected client")).toBeVisible();
    expect(await screen.findByRole("button", { name: "Approve draft" })).toBeEnabled();
    expect(posts()).not.toContain("/api/draft/approve");
  });

  it("offers a member who cannot approve no corrections", async () => {
    const { memory, id } = correctable(false);
    render(<ProposalReview client={memory.client} id={id} href={(to) => `/review/${to}`} />);
    expect(await screen.findByText("Proposed client")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Edit proposal" })).toBeNull();
  });

  it("has no Work/Review toggle without a drafts client", async () => {
    mount(canvasMemory(typicalLayout));
    await screen.findByRole("button", { name: /^Unsaved changes/ });
    expect(screen.queryByRole("radiogroup", { name: "Canvas mode" })).toBeNull();
  });

  it("shows deletion reasons alongside field notes even without a discussion", async () => {
    const memory = approveMemory(false);
    const { ravi } = seedDrafts(memory);
    // Pending and private edits must not rename the records in a saved proposal.
    memory.seedDraft({
      actorId: authors.mei,
      sessionId: "rename",
      changes: [change(4, "f_name", { type: "text", value: "Pending rename" })],
    });
    await stageAs(memory.client.session, [
      change(2, "f_name", { type: "text", value: "Private rename" }),
    ]);
    memory.client.drafts!.threads.list = async (id) => ({
      threads: [],
      canResolve: false,
      ruleNotes:
        id === ravi
          ? {
              [`m_project:${projectId(4)}`]: "Duplicate project",
              [`m_project:${projectId(2)}:f_budget`]: "Match revised estimate",
            }
          : {},
    });
    mount(memory);
    fireEvent.click(await review());
    const notes = await screen.findByRole("list", { name: "Notes behind these changes" });
    await waitFor(() => {
      const items = within(notes).getAllByRole("listitem");
      expect(items).toHaveLength(2);
      expect(items[0]).toHaveTextContent("Mobile onboarding · Delete record: Duplicate project");
      expect(items[1]).toHaveTextContent(
        "Customer portal · Budget: By rule: Match revised estimate",
      );
    });
  });

  it("shows a member the same cards, authors and threads, read-only but for replies", async () => {
    const memory = approveMemory(false);
    const ids = seedDrafts(memory);
    await seedRejected(memory);
    mount(memory);
    // Review counts what waits on the viewer: a member's own pending drafts
    // (these three are other people's), an approver's every pending draft.
    await waitFor(async () => expect(await review()).toBeTruthy());
    expect((await review()).getAttribute("aria-label")).toBe("Review");
    fireEvent.click(modeRadio("Review"));
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(screen.getByText("Draft by Ravi Patel")).toBeTruthy();
    // No merge actions and no discard dialog for a member.
    expect(screen.queryByRole("button", { name: /^(Publish|Discard|Revert)$/ })).toBeNull();
    // Another person's thread: the member replies but may not resolve it.
    const thread = await threadOf();
    expect(within(thread).queryByRole("button", { name: "Resolve" })).toBeNull();
    await userEvent.setup().type(within(thread).getByRole("textbox"), "Which scope?{Enter}");
    await within(thread).findByText("Which scope?");
    const { threads } = await memory.client.drafts!.threads.list(ids.ravi);
    expect(threads[0]!.messages.map((m) => m.message)).toContain("Which scope?");
    // Rejected drafts and their notes are the workspace's too.
    fireEvent.click(screen.getByRole("radio", { name: /^Rejected/ }));
    await screen.findByText(/Split it into two phases/);
    fireEvent.click(screen.getByRole("radio", { name: /^Published/ }));
    expect(screen.queryByRole("button", { name: /^(Publish|Discard|Revert)$/ })).toBeNull();
    // Their own draft Save waits on them.
    await act(async () => {
      await stageAs(memory.client.session, [
        change(5, "f_status", { type: "enum", value: "on_hold" }),
      ]);
      await send(memory.client.session, { operation: "save" });
    });
    await waitFor(async () =>
      expect((await review()).getAttribute("aria-label")).toBe("Review, 1 draft waiting"),
    );
  });

  it("lets a draft's author resolve its threads; nobody else but an approver", async () => {
    const memory = approveMemory(false);
    // Hana (this member) saved one draft with a thread; Ravi saved another.
    const own = memory.seedDraft({
      actorId: authors.hana,
      sessionId: "s-hana",
      changes: [change(5, "f_status", { type: "enum", value: "on_hold" })],
      threads: [
        {
          id: ownThreadId,
          anchor: { unit_id: unitIds.grid, model_id: "m_project", record_id: projectId(5) },
          messages: [{ actor_id: authors.ravi, message: "Why on hold?" }],
        },
      ],
    });
    const ids = seedDrafts(memory);
    mount(memory);
    fireEvent.click(await review());
    const ownThread = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-draft-thread="${ownThreadId}"]`);
      expect(found).not.toBeNull();
      return found!;
    });
    expect(within(await threadOf()).queryByRole("button", { name: "Resolve" })).toBeNull();
    fireEvent.click(within(ownThread).getByRole("button", { name: "Resolve" }));
    await within(ownThread).findByText("Resolved");
    expect((await memory.client.drafts!.threads.list(own)).threads[0]!.resolved).toBe(true);
    // The host refuses the gesture regardless of what the card shows.
    await expect(
      memory.client.drafts!.threads.resolve(ids.ravi, draftThreadId),
    ).rejects.toMatchObject({ envelope: { code: "authorization_denied" } });
  });

  it("limits Published to the session models before loading diffs", async () => {
    const memory = approveMemory();
    const visible = await seedPublished(memory);
    for (let i = 0; i < 26; i++) {
      const id = memory.seedDraft({
        actorId: authors.mei,
        sessionId: "other",
        changes: [
          {
            model_id: "m_person",
            record_id: personId(1),
            field_id: "f_person_name",
            value: { type: "text", value: "Other " + i },
          },
        ],
      });
      memory.seedApproval(id);
    }
    const post = vi.spyOn(memory.client.drafts!.kernel, "postJson");
    mount(memory);
    fireEvent.click(await review());
    fireEvent.click(await screen.findByRole("radio", { name: /^Published/ }));
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(screen.getByText("Change by Ravi Patel")).toBeTruthy();
    const diffs = post.mock.calls.filter(([path]) => path === "/api/diff");
    expect(diffs).toHaveLength(1);
    expect(diffs[0]![1]).toMatchObject({ change_set_id: visible });
  });

  it("labels a full Published page without claiming it is the complete history", async () => {
    const memory = approveMemory();
    for (let i = 0; i < 26; i++) {
      const id = memory.seedDraft({
        actorId: authors.ravi,
        sessionId: "published",
        changes: [change(1, "f_estimate", { type: "number", value: String(200 + i) })],
      });
      memory.seedApproval(id);
    }
    mount(memory);
    fireEvent.click(await review());
    fireEvent.click(await screen.findByRole("radio", { name: /^Published/ }));
    expect(await screen.findByText("Latest 25 changes")).toBeTruthy();
    expect(cards()).toHaveLength(25);
  });

  it("lists published changes in Review; only an approver reverts", async () => {
    for (const canApprove of [true, false]) {
      const memory = approveMemory(canApprove);
      await seedPublished(memory);
      const view = mount(memory);
      await screen.findByRole("button", { name: /^Unsaved changes/ });
      fireEvent.click(modeRadio("Review"));
      fireEvent.click(await screen.findByRole("radio", { name: /^Published/ }));
      await waitFor(() => expect(cards()).toHaveLength(1));
      expect(screen.getByText("Change by Ravi Patel")).toBeTruthy();
      expect(Boolean(within(cards()[0]!).queryByRole("button", { name: "Revert" }))).toBe(
        canApprove,
      );
      view.unmount();
    }
  });

  it("shows recorded history decisions independently and looks up only visible reviewer IDs", async () => {
    const memory = approveMemory(false);
    const pending = seedDrafts(memory);
    const knownApproval = await seedPublished(memory);
    const seedHistory = (index: number, status: "published" | "rejected") => {
      const id = memory.seedDraft({
        actorId: authors.ravi,
        sessionId: `historical-${index}`,
        changes: [change(index, "f_estimate", { type: "number", value: String(200 + index) })],
      });
      if (status === "published") memory.seedApproval(id);
      return id;
    };
    const secondApproval = seedHistory(2, "published");
    const hiddenApproval = seedHistory(3, "published");
    const legacy = seedHistory(4, "published");
    const direct = seedHistory(5, "published");
    const directWithoutName = seedHistory(8, "published");
    const reversal = seedHistory(6, "published");
    const rejected = await seedRejected(memory);
    const replaced = seedHistory(7, "rejected");
    await memory.client.drafts!.kernel.postJson("/api/draft/discard", { change_set_id: replaced });

    const approver = "id-of-reviewer";
    const unknownPublisher = "id-of-unknown-publisher";
    const unresolved = "id-without-a-name";
    const createdAt = "2026-01-01T02:10:00Z";
    const decidedAt = "2026-01-01T10:31:00Z";
    const localTime = (value: string) =>
      new Date(value).toLocaleString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      });
    const decisions = new Map<number, ChangeSetDecision>([
      [knownApproval, { actor_id: approver, outcome: "approved", decided_at: decidedAt }],
      [secondApproval, { actor_id: approver, outcome: "approved", decided_at: decidedAt }],
      [hiddenApproval, { actor_id: null, outcome: "approved", decided_at: decidedAt }],
      [rejected, { actor_id: null, outcome: "discarded", decided_at: decidedAt }],
      [replaced, { actor_id: unresolved, outcome: "replaced", decided_at: decidedAt }],
    ]);
    const names = new Map<string, string>();
    const loadAuthorNames = vi.fn(async (ids: readonly string[]) => {
      for (const id of ids) names.set(id, id === approver ? "Jamie Lee" : id);
    });
    const drafts = memory.client.drafts!;
    drafts.historyDecisions = { loadAuthorNames };
    const originalAuthorName = drafts.authorName;
    drafts.authorName = (id) => names.get(id) ?? originalAuthorName?.(id);
    const originalGet = drafts.kernel.getJson.bind(drafts.kernel);
    vi.spyOn(drafts.kernel, "getJson").mockImplementation(async <T,>(path: string) => {
      const result = await originalGet<T>(path);
      return path === "/api/drafts/rejected"
        ? ((result as DraftSummary[]).map((entry) => ({ ...entry, created_at: createdAt })) as T)
        : result;
    });
    const originalPost = drafts.kernel.postJson.bind(drafts.kernel);
    const post = vi
      .spyOn(drafts.kernel, "postJson")
      .mockImplementation(async <T,>(path: string, body: unknown) => {
        const result = await originalPost<T>(path, body);
        if (path === "/api/activity") {
          return (result as RecentActivityEntry[]).map((entry) => ({
            ...entry,
            created_at: createdAt,
            actor_id: entry.change_set_id === directWithoutName ? unknownPublisher : entry.actor_id,
            source_kind:
              entry.change_set_id === direct || entry.change_set_id === directWithoutName
                ? "agent"
                : entry.change_set_id === reversal
                  ? "revert"
                  : entry.source_kind,
          })) as T;
        }
        if (path !== "/api/diff") return result;
        const input = body as { change_set_id: number; include_decision?: boolean };
        if (input.change_set_id === direct || input.change_set_id === directWithoutName) {
          return { ...(result as ChangeSetDiff), agent_involvement: "published" } as T;
        }
        const decision = input.include_decision ? decisions.get(input.change_set_id) : undefined;
        return decision ? ({ ...(result as ChangeSetDiff), decision } as T) : result;
      });
    const requestsFor = (id: number) =>
      post.mock.calls
        .filter(
          ([path, body]) =>
            path === "/api/diff" && (body as { change_set_id: number }).change_set_id === id,
        )
        .map(([, body]) => body);
    const outcomes = () => document.querySelectorAll("[data-recorded-decision]");

    mount(memory);
    fireEvent.click(await review());
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(loadAuthorNames).not.toHaveBeenCalled();
    expect(outcomes()).toHaveLength(0);
    const pendingRequests = requestsFor(pending.ravi);
    expect(pendingRequests.length).toBeGreaterThan(0);
    for (const request of pendingRequests) {
      expect(request).toEqual({
        app_id: "canvas",
        customer_id: "canvas",
        change_set_id: pending.ravi,
      });
    }
    const publishedIds = [
      knownApproval,
      secondApproval,
      hiddenApproval,
      legacy,
      direct,
      directWithoutName,
      reversal,
    ];
    for (const id of [...publishedIds, rejected, replaced]) expect(requestsFor(id)).toEqual([]);

    fireEvent.click(screen.getByRole("radio", { name: "Published" }));
    const namesShown = await screen.findAllByText("Approved by Jamie Lee");
    expect(namesShown).toHaveLength(2);
    const namedCard = namesShown[0]!.closest<HTMLElement>("[data-card]")!;
    expect(within(namedCard).getByText("Change by Ravi Patel")).toBeTruthy();
    for (const card of cards()) {
      expect(within(card).getByText(localTime(createdAt))).toBeTruthy();
    }
    expect(within(namedCard).getByText(localTime(decidedAt))).toBeTruthy();
    expect(namedCard.querySelector("[data-recorded-decision] time")?.getAttribute("datetime")).toBe(
      decidedAt,
    );
    expect(screen.getByText("Approved", { exact: true })).toBeTruthy();
    const directCards = screen
      .getAllByText("Published via agent")
      .map((marker) => marker.closest<HTMLElement>("[data-card]")!);
    expect(directCards).toHaveLength(2);
    expect(directCards.some((card) => within(card).queryByText("Change by Ravi Patel"))).toBe(true);
    expect(screen.queryByText(unknownPublisher)).toBeNull();
    expect(
      directCards.every((card) => card.querySelector("[data-recorded-decision]") === null),
    ).toBe(true);
    expect(within(namedCard).queryByText("Published via agent")).toBeNull();
    expect(cards()).toHaveLength(7);
    expect(outcomes()).toHaveLength(3);
    expect(loadAuthorNames.mock.calls).toEqual([[[approver]]]);
    for (const id of publishedIds) {
      expect(requestsFor(id)).toEqual([
        { app_id: "canvas", customer_id: "canvas", change_set_id: id, include_decision: true },
      ]);
    }
    expect(requestsFor(rejected)).toHaveLength(0);

    fireEvent.click(screen.getByRole("radio", { name: "Rejected" }));
    const replacedLabel = await screen.findByText("Replaced", { exact: true });
    const replacedCard = replacedLabel.closest<HTMLElement>("[data-card]")!;
    expect(within(replacedCard).queryByText("Rejected")).toBeNull();
    expect(within(replacedCard).getByText(localTime(createdAt))).toBeTruthy();
    expect(within(replacedCard).getByText(localTime(decidedAt))).toBeTruthy();
    expect(replacedLabel.parentElement?.querySelector("time")?.getAttribute("datetime")).toBe(
      decidedAt,
    );
    expect(Array.from(outcomes(), (row) => row.firstElementChild?.textContent)).toEqual(
      expect.arrayContaining(["Rejected", "Replaced"]),
    );
    expect(outcomes()).toHaveLength(2);
    expect(loadAuthorNames.mock.calls).toEqual([[[approver]], [[unresolved]]]);
    for (const id of [rejected, replaced]) {
      expect(requestsFor(id)).toEqual([
        { app_id: "canvas", customer_id: "canvas", change_set_id: id, include_decision: true },
      ]);
    }
    expect(screen.queryByText(new RegExp(`${approver}|${unresolved}`))).toBeNull();
    expect(screen.queryByRole("button", { name: /Approve draft|Reject draft|Revert/ })).toBeNull();
  });

  it("loads Canvas history on demand and refreshes only opened tabs", async () => {
    const memory = approveMemory();
    const { status, mei } = seedDrafts(memory);
    const publishedId = await seedPublished(memory);
    const rejectedId = await seedRejected(memory);
    const kernel = memory.client.drafts!.kernel;
    const postJson = kernel.postJson.bind(kernel);
    const get = vi.spyOn(kernel, "getJson");
    const post = vi.spyOn(kernel, "postJson");
    const counts = () => ({
      drafts: get.mock.calls.filter(([path]) => path === "/api/drafts").length,
      published: post.mock.calls.filter(([path]) => path === "/api/activity").length,
      rejected: get.mock.calls.filter(([path]) => path === "/api/drafts/rejected").length,
    });
    const historyDiffs = (id: number) =>
      post.mock.calls.filter(
        ([path, body]) =>
          path === "/api/diff" && (body as { change_set_id: number }).change_set_id === id,
      ).length;

    mount(memory);
    await screen.findByRole("radio", { name: "Review, 3 drafts waiting" });
    expect(counts()).toMatchObject({ published: 0, rejected: 0 });

    fireEvent.click(modeRadio("Review"));
    await waitFor(() => expect(cards()).toHaveLength(3));
    const published = await screen.findByRole("radio", { name: "Published" });
    expect(screen.getByRole("radio", { name: "Rejected" })).toBeTruthy();
    expect(counts()).toMatchObject({ published: 0, rejected: 0 });
    expect(historyDiffs(publishedId)).toBe(0);
    expect(historyDiffs(rejectedId)).toBe(0);

    // Reconnect still refreshes the pending badge but has no history to refresh.
    const beforeReconnect = counts();
    memory.disconnect(sessionId);
    await act(async () => memory.reconnect(sessionId));
    expect(counts()).toEqual({ drafts: beforeReconnect.drafts + 1, published: 0, rejected: 0 });

    // Test the action's own refresh separately from the workspace notification.
    memory.disconnect(sessionId);
    const beforeApprove = counts();
    fireEvent.click(within(cards()[0]!).getByRole("button", { name: "Approve draft" }));
    fireEvent.click(within(cards()[0]!).getByRole("button", { name: "Confirm approve" }));
    await screen.findByText("Approved draft.");
    expect(memory.changeSetStatus(status)).toBe("mainline");
    expect(counts()).toEqual({ drafts: beforeApprove.drafts + 1, published: 0, rejected: 0 });
    expect(screen.getByRole("radio", { name: "Drafts (2)" })).toBeTruthy();

    fireEvent.click(published);
    await screen.findByRole("radio", { name: "Published (2)" });
    expect(counts()).toMatchObject({ published: 1, rejected: 0 });
    expect(historyDiffs(publishedId)).toBe(1);
    expect(historyDiffs(rejectedId)).toBe(0);

    fireEvent.click(screen.getByRole("radio", { name: "Rejected" }));
    await screen.findByRole("radio", { name: "Rejected (1)" });
    expect(counts()).toMatchObject({ published: 1, rejected: 1 });
    expect(historyDiffs(rejectedId)).toBe(1);

    fireEvent.click(screen.getByRole("radio", { name: "Drafts (2)" }));
    const beforeFailure = counts();
    post.mockRejectedValueOnce({ code: "authorization_denied", message: "approval refused" });
    fireEvent.click(within(cards()[0]!).getByRole("button", { name: "Approve draft" }));
    fireEvent.click(within(cards()[0]!).getByRole("button", { name: "Confirm approve" }));
    await screen.findByText(/Approve failed:.*approval refused/);
    expect(memory.changeSetStatus(mei)).toBe("draft");
    const afterFailure = {
      drafts: beforeFailure.drafts + 1,
      published: beforeFailure.published + 1,
      rejected: beforeFailure.rejected + 1,
    };
    expect(counts()).toEqual(afterFailure);

    // A successful action still refreshes both visited histories. If one
    // refresh fails, the toast reports the write as completed with a warning.
    post.mockImplementation((path, body) =>
      path === "/api/activity"
        ? Promise.reject(new Error("history unavailable"))
        : postJson(path, body),
    );
    fireEvent.click(within(cards()[0]!).getByRole("button", { name: "Confirm approve" }));
    await screen.findByText(/Approved, but failed to refresh/);
    expect(memory.changeSetStatus(mei)).toBe("mainline");
    expect(screen.queryByRole("button", { name: "Confirm approve" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Drafts (1)" })).toBeTruthy();
    const afterAction = {
      drafts: afterFailure.drafts + 1,
      published: afterFailure.published + 1,
      rejected: afterFailure.rejected + 1,
    };
    expect(counts()).toEqual(afterAction);
    post.mockImplementation(postJson);

    // Both opened histories continue to refresh even with Drafts active.
    await act(async () => memory.reconnect(sessionId));
    expect(counts()).toEqual({
      drafts: afterAction.drafts + 1,
      published: afterAction.published + 1,
      rejected: afterAction.rejected + 1,
    });
    expect(screen.getByRole("radio", { name: "Published (3)" })).toBeTruthy();
  });

  it("counts pending drafts on Review and lists each draft as its own card", async () => {
    const memory = approveMemory();
    seedDrafts(memory);
    mount(memory);
    await waitFor(async () =>
      expect((await review()).getAttribute("aria-label")).toBe("Review, 3 drafts waiting"),
    );
    fireEvent.click(await review());
    await waitFor(() => expect(cards()).toHaveLength(3));
    // Two drafts change Atlas's budget; each is its own card, named by author.
    const budgetCards = cards().filter((card) => card.textContent?.includes("Budget"));
    expect(budgetCards.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Draft by Ravi Patel")).toBeTruthy();
    // Records are named by their title column, never by id.
    expect(document.body.textContent).not.toContain(projectId(2));
    expect(document.body.textContent).not.toContain("f_budget");
    // Save and plane controls hide in Review mode.
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
  });

  it("names a draft card's record and the related record, never an id while names load", async () => {
    const memory = approveMemory();
    // Project 3, Data warehouse refresh, moves from Priya Natarajan to Hannah Weiss.
    memory.seedDraft({
      actorId: authors.ravi,
      sessionId: "s-ravi-owner",
      changes: [
        {
          model_id: "m_project",
          record_id: projectId(3),
          field_id: "f_owner",
          value: { type: "relation", value: { type: "record_id", value: personId(5) } },
        },
      ],
    });
    // Name reads (one record by key) wait until released, as over a slow network.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const list = memory.client.data.list.bind(memory.client.data);
    const client = {
      ...memory.client,
      data: {
        ...memory.client.data,
        list: async (...args: Parameters<typeof list>) => {
          if (args[1].limit === 1 && args[1].where?.length === 1) await released;
          return await list(...args);
        },
      },
    };
    render(
      <div style={{ width: 1400, height: 900 }}>
        <Canvas client={client} sessionId={sessionId} />
      </div>,
    );
    await review();
    fireEvent.click(modeRadio("Review"));
    const card = await waitFor(() => {
      const found = cards().find((item) => item.textContent?.includes("Owner"));
      expect(found).toBeDefined();
      return found!;
    });
    const machinery = [projectId(3), personId(3), personId(5), "f_owner", "m_person"];
    const noMachinery = () => {
      for (const id of machinery) expect(document.body.textContent).not.toContain(id);
      expect(document.body.textContent).not.toContain("outside this view");
    };
    // While names load the card shows a placeholder, never an id or an unknown.
    expect(card.textContent).toContain("…");
    noMachinery();
    act(() => release());
    await waitFor(() => expect(card.textContent).toContain("Hannah Weiss"));
    expect(card.textContent).toContain("Data warehouse refresh");
    expect(card.textContent).toContain("Priya Natarajan");
    noMachinery();
  });

  it.each([
    { proposal: "single-model", mixed: false },
    { proposal: "mixed-model", mixed: true },
  ])("uses the source record's relation target in a $proposal proposal", async ({ mixed }) => {
    const sharedId = personId(5);
    const missingProjectId = personId(6);
    const relation = (id: string) => ({
      type: "relation" as const,
      value: { type: "record_id" as const, value: id },
    });
    const definition = {
      ...canvasDefinition,
      models: canvasDefinition.models.map((model) =>
        model.id === "m_person"
          ? {
              ...model,
              fields: [
                ...model.fields,
                {
                  id: "f_owner",
                  name: "project",
                  label: "Project",
                  type: "relation" as const,
                  target_model: "m_project",
                  required: false,
                  readOnly: false,
                },
              ],
            }
          : model,
      ),
    };
    const rows = gridRows(3);
    const [billing, ...projects] = rows.m_project!;
    const memory = createMemoryCanvasClient({
      definition,
      rows: {
        m_project: [{ ...billing!, id: sharedId }, ...projects],
        m_person: rows.m_person!.map((row) =>
          row.id === personId(2)
            ? { ...row, values: { ...row.values, f_owner: relation(sharedId) } }
            : row,
        ),
      },
      session: { id: sessionId, title: "Q4 planning", as_of: "2026-10-01" },
      drafts: { canApprove: true },
    });
    memory.seedDraft({
      actorId: authors.ravi,
      changes: [
        {
          model_id: "m_person",
          record_id: personId(2),
          field_id: "f_owner",
          value: relation(missingProjectId),
        },
        ...(mixed ? [change(3, "f_owner", relation(sharedId))] : []),
      ],
    });

    mount(memory);
    fireEvent.click(await review());
    await waitFor(() => expect(cards()).toHaveLength(1));
    const [card] = cards();
    const historical = await within(card!).findByText("Billing migration");
    expect(historical.tagName).toBe("S");
    expect(await within(card!).findByText("a Project record")).toBeTruthy();
    expect(within(card!).queryByText("Kwame Mensah")).toBeNull();
    if (mixed) {
      expect(await within(card!).findByText("Hannah Weiss")).toBeTruthy();
    } else {
      expect(within(card!).queryByText("Hannah Weiss")).toBeNull();
    }
    expect(card!.textContent).not.toContain(sharedId);
    expect(card!.textContent).not.toContain(missingProjectId);
  });

  it("loads both sides of related-record lists using each source model's target", async () => {
    const links = (...ids: string[]) => ({
      type: "relation_list" as const,
      value: ids.map((id) => ({ type: "record_id" as const, value: id })),
    });
    const definition = {
      ...canvasDefinition,
      models: canvasDefinition.models.map((model) => ({
        ...model,
        fields: [
          ...model.fields,
          {
            id: "f_members",
            name: "members",
            label: "Members",
            type: "relation_list",
            target_model: model.id === "m_project" ? "m_person" : "m_project",
            required: false,
            readOnly: false,
          },
        ],
      })),
    };
    const rows = gridRows(3);
    const missingPerson = personId(7);
    const memory = createMemoryCanvasClient({
      definition,
      rows: {
        m_project: rows.m_project!.map((row) =>
          row.id === projectId(3)
            ? { ...row, values: { ...row.values, f_members: links(personId(1), personId(5)) } }
            : row,
        ),
        m_person: rows.m_person!.map((row) =>
          row.id === personId(2)
            ? { ...row, values: { ...row.values, f_members: links(projectId(1)) } }
            : row,
        ),
      },
      session: { id: sessionId, title: "Q4 planning", as_of: "2026-10-01" },
      drafts: { canApprove: true },
    });
    memory.seedDraft({
      actorId: authors.ravi,
      changes: [
        change(3, "f_members", links(personId(5), missingPerson)),
        {
          model_id: "m_person",
          record_id: personId(2),
          field_id: "f_members",
          value: links(),
        },
      ],
    });
    const list = vi.spyOn(memory.client.data, "list");

    mount(memory);
    fireEvent.click(await review());
    const projectRow = await screen.findByRole("row", { name: /Data warehouse refresh/ });
    const personRow = await screen.findByRole("row", { name: /Daniel Reyes/ });
    await within(projectRow).findByRole("cell", {
      name: "Maya Okafor, Hannah Weiss → Hannah Weiss, a Person record",
    });
    await within(personRow).findByRole("cell", { name: "Billing migration → ·" });

    const personReads = list.mock.calls.filter(
      ([model, request]) => model === "m_person" && request.where?.[0]?.op === "in",
    );
    expect(personReads).toHaveLength(1);
    expect(personReads[0]![1]).toMatchObject({
      asOf: "2026-10-01",
      where: [
        {
          field: "id",
          op: "in",
          value: [personId(1), personId(2), personId(5), missingPerson],
        },
      ],
    });
    expect(personReads[0]![1].work).toBeUndefined();
    expect(projectRow.textContent).not.toContain(missingPerson);
  });

  it("hears drafts saved and discarded elsewhere while it is open", async () => {
    const memory = approveMemory();
    const { mei } = seedDrafts(memory);
    mount(memory);
    await waitFor(async () =>
      expect((await review()).getAttribute("aria-label")).toBe("Review, 3 drafts waiting"),
    );
    // Another approver rejects one: the count re-reads without a reload.
    await act(async () => {
      await memory.client.drafts!.kernel.postJson("/api/draft/discard", { change_set_id: mei });
    });
    await waitFor(async () =>
      expect((await review()).getAttribute("aria-label")).toBe("Review, 2 drafts waiting"),
    );
    // This session's own draft Save reaches its approver too.
    await act(async () => {
      await stageAs(memory.client.session, [
        change(5, "f_status", { type: "enum", value: "on_hold" }),
      ]);
      await send(memory.client.session, { operation: "save" });
    });
    await waitFor(async () =>
      expect((await review()).getAttribute("aria-label")).toBe("Review, 3 drafts waiting"),
    );
  });

  it("refreshes the Review count on reconnect after a discard it missed", async () => {
    const memory = approveMemory();
    const { mei } = seedDrafts(memory);
    mount(memory);
    await waitFor(async () =>
      expect((await review()).getAttribute("aria-label")).toBe("Review, 3 drafts waiting"),
    );
    // The stream drops; another approver discards a draft unannounced.
    memory.disconnect(sessionId);
    await act(async () => {
      await memory.client.drafts!.kernel.postJson("/api/draft/discard", { change_set_id: mei });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await review()).getAttribute("aria-label")).toBe("Review, 3 drafts waiting");
    act(() => memory.reconnect(sessionId));
    await waitFor(async () =>
      expect((await review()).getAttribute("aria-label")).toBe("Review, 2 drafts waiting"),
    );
  });

  it("hides the plane and brings the staged view back unchanged", async () => {
    const memory = approveMemory();
    await stageAs(memory.client.session, [
      change(1, "f_status", { type: "enum", value: "active" }),
    ]);
    mount(memory);
    const unit = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-canvas-unit="${unitIds.grid}"]`);
      expect(found).not.toBeNull();
      return found!;
    });
    const staged = await screen.findByRole("button", { name: "Unsaved changes, 1" });
    expect(staged).toBeTruthy();
    fireEvent.click(modeRadio("Review"));
    await waitFor(() =>
      expect(document.querySelector("[data-work-plane]")!.className).toContain("hidden"),
    );
    expect(document.querySelector("[data-review-surface]")).not.toBeNull();
    // Review has no unsaved changes or Save bar.
    expect(document.querySelector("[data-changes-bar]")).toBeNull();
    fireEvent.click(modeRadio("Work"));
    await waitFor(() => expect(document.querySelector("[data-review-surface]")).toBeNull());
    // The same unit element: the plane was never remounted.
    expect(document.querySelector(`[data-canvas-unit="${unitIds.grid}"]`)).toBe(unit);
    expect(screen.getByRole("button", { name: "Unsaved changes, 1" })).toBeTruthy();
    expect(document.querySelector("[data-changes-bar]")).not.toBeNull();
  });

  it("approves with compact inline confirm and rejects with an inline one-line reason", async () => {
    const memory = approveMemory();
    const ids = seedDrafts(memory);
    mount(memory);
    fireEvent.click(await review());
    await waitFor(() => expect(cards()).toHaveLength(3));

    // Newest first: Mei's status draft, Mei's budget, Ravi's budget.
    const [statusCard] = cards();
    fireEvent.click(within(statusCard!).getByRole("button", { name: "Approve draft" }));
    expect(memory.changeSetStatus(ids.status)).toBe("draft");
    fireEvent.click(within(statusCard!).getByRole("button", { name: "Confirm approve" }));
    await waitFor(() => expect(memory.changeSetStatus(ids.status)).toBe("mainline"));
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(await screen.findByText("Approved draft.")).toBeTruthy();

    const [meiCard] = cards();
    fireEvent.click(within(meiCard!).getByRole("button", { name: "Reject draft" }));
    expect(memory.changeSetStatus(ids.mei)).toBe("draft");
    const reasonInput = within(meiCard!).getByRole("textbox", {
      name: "Rejection reason (optional)",
    });
    fireEvent.change(reasonInput, {
      target: { value: "Ravi's figure is the signed one." },
    });
    fireEvent.click(within(meiCard!).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(memory.changeSetStatus(ids.mei)).toBe("discarded"));
    expect(memory.changeSetDiscardReason(ids.mei)).toBe("Ravi's figure is the signed one.");
    expect(await screen.findByText("Rejected draft.")).toBeTruthy();

    // The rejected draft stays readable on the Rejected tab, with its note.
    fireEvent.click(await screen.findByRole("radio", { name: /^Rejected/ }));
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(screen.getByText("Ravi's figure is the signed one.")).toBeTruthy();
    expect(
      within(cards()[0]!).queryByRole("button", {
        name: /Publish|Discard|Approve draft|Reject draft/,
      }),
    ).toBeNull();
  });

  it("shows a seeded rejected draft with its note", async () => {
    const memory = approveMemory();
    await seedRejected(memory);
    mount(memory);
    fireEvent.click(await review());
    fireEvent.click(await screen.findByRole("radio", { name: /^Rejected/ }));
    await screen.findByText(/Split it into two phases/);
    expect(screen.getByText("Rejected")).toBeTruthy();
  });

  it("shows a draft's threads on its card and takes a reply", async () => {
    const memory = approveMemory();
    const ids = seedDrafts(memory);
    mount(memory);
    fireEvent.click(await review());
    const thread = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-draft-thread="${draftThreadId}"]`);
      expect(found).not.toBeNull();
      return found!;
    });
    expect(thread.textContent).toContain("The client signed the larger scope");
    await userEvent
      .setup()
      .type(within(thread).getByRole("textbox"), "Approving with the signed figure.{Enter}");
    await waitFor(async () => {
      const [found] = (await memory.client.drafts!.threads.list(ids.ravi)).threads;
      expect(found!.messages.map((m) => m.message)).toContain("Approving with the signed figure.");
    });
    await within(thread).findByText("Approving with the signed figure.");
  });

  it("refreshes a card's threads when someone else replies while it is open", async () => {
    const memory = approveMemory();
    const ids = seedDrafts(memory);
    mount(memory);
    fireEvent.click(await review());
    const thread = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-draft-thread="${draftThreadId}"]`);
      expect(found).not.toBeNull();
      return found!;
    });
    // Another approver's reply, from their own client.
    act(() => memory.replyOnDraft(ids.ravi, draftThreadId, "user:mei", "Signed copy is in."));
    await within(thread).findByText("Signed copy is in.");
  });

  it("refreshes an open card on reconnect after a reply it missed, at the same revision", async () => {
    const memory = approveMemory();
    const ids = seedDrafts(memory);
    mount(memory);
    fireEvent.click(await review());
    const thread = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-draft-thread="${draftThreadId}"]`);
      expect(found).not.toBeNull();
      return found!;
    });
    // The stream drops; a reply lands unannounced and the session does not move.
    memory.disconnect(sessionId);
    act(() =>
      memory.replyOnDraft(ids.ravi, draftThreadId, "user:mei", "Sent while you were away."),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(within(thread).queryByText("Sent while you were away.")).toBeNull();
    act(() => memory.reconnect(sessionId));
    await within(thread).findByText("Sent while you were away.");
  });
});

describe("Draft discussion permissions", () => {
  it.each([false, true])("preserves discussion with canDraft=%s", async (canDraft) => {
    const memory = approveMemory(false);
    memory.seedDraft({
      actorId: authors.hana,
      sessionId,
      changes: [change(2, "f_status", { type: "enum", value: "done" })],
      threads: [
        {
          id: ownThreadId,
          anchor: { unit_id: unitIds.grid, model_id: "m_project", record_id: projectId(2) },
          messages: [{ actor_id: authors.ravi, message: "Where is the sign-off?" }],
        },
      ],
    });
    mount({
      ...memory,
      client: { ...memory.client, drafts: { ...memory.client.drafts!, canDraft } },
    });
    fireEvent.click(await review());
    const reviewThread = within(
      await screen.findByRole("region", { name: "Comments on this draft" }),
    );
    await reviewThread.findByText("Where is the sign-off?");
    expect(Boolean(reviewThread.queryByRole("textbox", { name: "Reply" }))).toBe(canDraft);
    expect(Boolean(reviewThread.queryByRole("button", { name: "Resolve" }))).toBe(canDraft);

    fireEvent.click(modeRadio("Work"));
    fireEvent.click(await screen.findByRole("button", { name: /^Comments/ }));
    const sessionThreads = within(await screen.findByRole("region", { name: "On your drafts" }));
    await sessionThreads.findByText("Where is the sign-off?");
    expect(Boolean(sessionThreads.queryByRole("button", { name: "Reply" }))).toBe(canDraft);
    expect(Boolean(sessionThreads.queryByRole("button", { name: "Resolve" }))).toBe(canDraft);
    if (canDraft) {
      fireEvent.click(sessionThreads.getByRole("button", { name: "Reply" }));
      expect(sessionThreads.getByRole("textbox", { name: "Reply" })).toBeInTheDocument();
    }
  });
});

describe("Draft threads in the author's Comments pane", () => {
  it("lists threads on drafts saved from this session, with replies", async () => {
    const memory = approveMemory(false);
    await stageAs(memory.client.session, [change(2, "f_status", { type: "enum", value: "done" })]);
    await send(memory.client.session, {
      operation: "thread_open",
      thread_id: "f0000000-0000-4000-8000-000000000001",
      anchor: {
        unit_id: unitIds.grid,
        model_id: "m_project",
        record_id: projectId(2),
        field_id: "f_status",
      },
    });
    await send(memory.client.session, {
      operation: "thread_reply",
      thread_id: "f0000000-0000-4000-8000-000000000001",
      message: "Marking this done; the client signed off.",
    });
    const header = await memory.client.session.request({
      operation: "get",
      session_id: sessionId,
      overlay: false,
    });
    await memory.client.session.request({
      operation: "save",
      session_id: sessionId,
      expected_revision: header.revision,
      request_id: crypto.randomUUID(),
    });
    const [saved] = await memory.client.drafts!.threads.forSession(sessionId);
    await memory.client.drafts!.threads.reply(
      saved!.change_set_id,
      "f0000000-0000-4000-8000-000000000001",
      "Can you attach the sign-off?",
    );
    mount(memory);
    const comments = await screen.findByRole("button", { name: /^Comments/ });
    await act(async () => fireEvent.click(comments));
    const group = await screen.findByRole("region", { name: "On your drafts" });
    await within(group).findByText("Can you attach the sign-off?");
    expect(within(group).getByText("Waiting for review")).toBeTruthy();
    // In the narrow pane the reply box opens from Reply.
    const user = userEvent.setup();
    await user.click(within(group).getByRole("button", { name: "Reply" }));
    await user.type(within(group).getByRole("textbox"), "Attached in the folder.{Enter}");
    await within(group).findByText("Attached in the folder.");
  });

  it("hears the author's own Save and a reviewer's reply and resolve while Comments stays open", async () => {
    const threadId = "f0000000-0000-4000-8000-000000000002";
    const memory = approveMemory(false);
    await stageAs(memory.client.session, [change(2, "f_status", { type: "enum", value: "done" })]);
    await send(memory.client.session, {
      operation: "thread_open",
      thread_id: threadId,
      anchor: {
        unit_id: unitIds.grid,
        model_id: "m_project",
        record_id: projectId(2),
        field_id: "f_status",
      },
    });
    await send(memory.client.session, {
      operation: "thread_reply",
      thread_id: threadId,
      message: "Done per the client.",
    });
    mount(memory);
    const comments = await screen.findByRole("button", { name: /^Comments/ });
    await act(async () => fireEvent.click(comments));
    await screen.findByText("Done per the client.");
    expect(screen.queryByRole("region", { name: "On your drafts" })).toBeNull();
    // The author Saves as a draft with Comments open: the Save's result
    // re-reads, and the draft's group appears.
    const button = document.querySelector<HTMLButtonElement>("[data-save-button]")!;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    const group = await screen.findByRole("region", { name: "On your drafts" });
    const [saved] = await memory.client.drafts!.threads.forSession(sessionId);
    // A reviewer replies and resolves from their own client; the pane hears both.
    act(() => memory.replyOnDraft(saved!.change_set_id, threadId, "user:ravi", "Which client?"));
    await within(group).findByText("Which client?");
    await act(async () => {
      await memory.client.drafts!.threads.resolve(saved!.change_set_id, threadId);
    });
    await within(group).findByText("Resolved");
  });

  it("names another person's draft as published, not by the reviewer's staged rename", async () => {
    const memory = approveMemory();
    seedDrafts(memory);
    await stageAs(memory.client.session, [
      change(2, "f_name", { type: "text", value: "Staged rename" }),
    ]);
    mount(memory);
    fireEvent.click(await review());
    await waitFor(() => {
      const rendered = cards();
      expect(rendered).toHaveLength(3);
      expect(rendered.some((card) => card.textContent?.includes("Customer portal"))).toBe(true);
      expect(rendered.some((card) => card.textContent?.includes("Staged rename"))).toBe(false);
    });
  });

  it.each([false, true])(
    "shows the saved draft outcome with no threads (replaced: %s)",
    async (replaced) => {
      const memory = approveMemory(false);
      const id = memory.seedDraft({
        actorId: "user:local",
        sessionId,
        changes: [change(3, "f_estimate", { type: "number", value: "90" })],
      });
      const kernel = memory.client.drafts!.kernel;
      await kernel.postJson("/api/draft/notes", {
        change_set_id: id,
        notes: "Split it into two phases.",
      });
      await kernel.postJson("/api/draft/discard", { change_set_id: id });
      if (replaced) {
        const threads = memory.client.drafts!.threads;
        const forSession = threads.forSession;
        vi.spyOn(threads, "forSession").mockImplementation(async (session) =>
          (await forSession(session)).map((draft) => ({
            ...draft,
            replaced: true,
          })),
        );
      }
      mount(memory);
      const comments = await screen.findByRole("button", { name: /^Comments/ });
      await act(async () => fireEvent.click(comments));
      const group = await screen.findByRole("region", { name: "On your drafts" });
      await within(group).findByText(/Split it into two phases\./);
      expect(within(group).getByText(replaced ? "Replaced" : "Rejected")).toBeVisible();
      expect(within(group).queryByText(replaced ? "Rejected" : "Replaced")).toBeNull();
    },
  );

  it("keeps the latest read of the author's drafts when an older one answers last", async () => {
    const memory = approveMemory(false);
    const answers: ((value: CanvasSessionDraft[]) => void)[] = [];
    const drafts = {
      ...memory.client.drafts!,
      threads: {
        ...memory.client.drafts!.threads,
        forSession: () => new Promise<never>((resolve) => answers.push(resolve as never)),
      },
    };
    const { result } = renderHook(() => useSessionDrafts(memory.client, drafts, sessionId));
    await waitFor(() => expect(answers.length).toBeGreaterThan(0));
    const first = answers.length - 1;
    void result.current.reload();
    await waitFor(() => expect(answers.length).toBe(first + 2));
    const newer = [{ change_set_id: 2, status: "draft" as const, notes: null, threads: [] }];
    const older = [{ change_set_id: 1, status: "draft" as const, notes: null, threads: [] }];
    await act(async () => answers[first + 1]!(newer));
    await act(async () => answers[first]!(older));
    expect(result.current.saved).toEqual(newer);
  });

  it("staging edits does not re-read the session's drafts", async () => {
    const memory = approveMemory(false);
    const forSession = vi.spyOn(memory.client.drafts!.threads, "forSession");
    mount(memory);
    await screen.findByRole("button", { name: /^Comments/ });
    await waitFor(() => expect(forSession).toHaveBeenCalled());
    // Let the first connect's read settle.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const before = forSession.mock.calls.length;
    await act(async () => {
      await stageAs(memory.client.session, [
        change(2, "f_status", { type: "enum", value: "done" }),
      ]);
      await stageAs(memory.client.session, [
        change(3, "f_status", { type: "enum", value: "done" }),
      ]);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(forSession.mock.calls.length).toBe(before);
  });

  it("shows identifying fields for duplicate titles in Review, omits denied fields, and reads at session as_of", async () => {
    const historicalAsOf = "2025-05-01";
    const identifiedDefinition = {
      ...canvasDefinition,
      models: canvasDefinition.models.map((model) =>
        model.id === "m_project"
          ? { ...model, identifying_fields: ["f_client", "f_status"] }
          : model,
      ),
    };
    const rows = gridRows(2);
    rows.m_project = [
      {
        ...rows.m_project![0]!,
        values: {
          ...rows.m_project![0]!.values,
          f_name: { type: "text", value: "Billing migration" },
          f_client: { type: "text", value: "Northwind" },
          f_status: { type: "enum", value: "planned" },
        },
      },
      {
        ...rows.m_project![1]!,
        values: {
          ...rows.m_project![1]!.values,
          f_name: { type: "text", value: "Billing migration" },
          f_client: { type: "text", value: "Contoso" },
          f_status: { type: "enum", value: "active" },
        },
      },
    ];
    const memory = createMemoryCanvasClient({
      definition: identifiedDefinition,
      rows,
      session: {
        id: sessionId,
        title: "Q2 review",
        as_of: historicalAsOf,
        layout: typicalLayout as never,
      },
      drafts: { canApprove: true },
    });
    memory.seedDraft({
      actorId: authors.ravi,
      sessionId: "dup-review",
      changes: [
        change(1, "f_estimate", { type: "number", value: "50" }),
        change(2, "f_estimate", { type: "number", value: "60" }),
      ],
    });
    const list = memory.client.data.list.bind(memory.client.data);
    const seenAsOf: string[] = [];
    vi.spyOn(memory.client.data, "list").mockImplementation(async (modelId, query) => {
      if (modelId === "m_project" && query.work === undefined) {
        seenAsOf.push(query.asOf);
        if (query.select?.includes("client"))
          throw Object.assign(new Error("restricted"), {
            envelope: { code: "authorization_denied" },
          });
        const items = await list(modelId, query);
        return items.map((item) =>
          query.asOf === historicalAsOf && item.id === projectId(1) && Object.hasOwn(item, "status")
            ? { ...item, status: "on_hold" }
            : item,
        );
      }
      return list(modelId, query);
    });

    mount(memory);
    fireEvent.click(await review());
    await waitFor(() =>
      expect(document.querySelector(`[data-record-cell="${projectId(1)}"]`)).toHaveTextContent(
        "Billing migration · On hold",
      ),
    );
    await waitFor(() =>
      expect(document.querySelector(`[data-record-cell="${projectId(2)}"]`)).toHaveTextContent(
        "Billing migration · Active",
      ),
    );
    expect(document.querySelector(`[data-record-cell="${projectId(1)}"]`)).not.toHaveTextContent(
      "Northwind",
    );
    expect(seenAsOf.length).toBeGreaterThan(0);
    expect(seenAsOf.every((date) => date === historicalAsOf)).toBe(true);
  });
});
