import { render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vite-plus/test";

import { ToastProvider } from "@autograph/components";
import type { DataDefinition } from "@autograph/generated-app-runtime/data";
import { bootstrapAdvancedGrid } from "@modules/editable-grid/grid-advanced";

import { Canvas } from "../canvas";
import { createMemoryCanvasClient } from "../memory-client";
import { RecordPanel } from "../record-panel";
import { useCanvasSession } from "../use-canvas-session";

bootstrapAdvancedGrid({ allowMissingLicense: true });

const manyRelDefinition: DataDefinition = {
  formatVersion: 1,
  schemaVersion: "v1",
  unsupportedCapabilities: ["restore", "schema_administration"],
  models: [
    {
      id: "tag",
      name: "tag",
      display_field_id: "label",
      fields: [{ id: "label", name: "label", type: "text", required: true, readOnly: false }],
      relations: [],
    },
    {
      id: "task",
      name: "task",
      display_field_id: "title",
      fields: [
        { id: "title", name: "title", type: "text", required: true, readOnly: false },
        {
          id: "tags",
          name: "tags",
          type: "relation_list",
          target_model: "tag",
          required: false,
          readOnly: false,
        },
      ],
      relations: [],
    },
  ],
};

function RecordPanelHarness({
  client,
  sessionId,
  modelId,
  recordId,
}: {
  client: ReturnType<typeof createMemoryCanvasClient>["client"];
  sessionId: string;
  modelId: string;
  recordId: string;
}) {
  const session = useCanvasSession(client, sessionId);
  return (
    <ToastProvider>
      <RecordPanel client={client} session={session} modelId={modelId} recordId={recordId} />
    </ToastProvider>
  );
}

const SESSION_POLICY = "00000000-0000-4000-8000-000000000001";
const SESSION_REL = "00000000-0000-4000-8000-000000000002";
const TAG_1 = "00000000-0000-4000-8000-000000000011";
const TAG_2 = "00000000-0000-4000-8000-000000000012";
const TASK_1 = "00000000-0000-4000-8000-000000000021";

describe("Stage A2 Canvas parity", () => {
  it("disables Canvas Save and shows a banner when drafts are unsupported", async () => {
    const policyDefinition: DataDefinition = {
      ...manyRelDefinition,
      unsupportedCapabilities: ["restore", "draft", "revert", "schema_administration"],
    };
    const memory = createMemoryCanvasClient({
      definition: policyDefinition,
      rows: {
        tag: [{ id: TAG_1, values: { label: { type: "text", value: "Urgent" } } }],
        task: [
          {
            id: TASK_1,
            values: {
              title: { type: "text", value: "Ship 0.2" },
              tags: { type: "relation_list", value: [{ type: "record_id", value: TAG_1 }] },
            },
          },
        ],
      },
      session: {
        id: SESSION_POLICY,
        title: "Policy Session",
        as_of: "2026-11-27",
        layout: {
          units: [{ id: "u1", kind: "grid", config: { model_id: "task" }, x: 0, y: 0, w: 6, h: 4 }],
        },
      },
      drafts: { canApprove: true },
    });

    // Stage a change so Save would normally be enabled.
    await memory.client.session.request({
      operation: "stage",
      session_id: SESSION_POLICY,
      changes: [
        {
          model_id: "task",
          record_id: TASK_1,
          field_id: "title",
          value: { type: "text", value: "Ship 0.2.0" },
        },
      ],
    });

    render(
      <div style={{ width: 1200, height: 800 }}>
        <Canvas client={memory.client} sessionId={SESSION_POLICY} />
      </div>,
    );

    await waitFor(() => {
      const banner = document.querySelector<HTMLElement>("[data-drafts-unsupported-banner]");
      expect(banner?.textContent).toContain("Canvas Save and Drafts are unavailable");
    });
    expect(document.querySelector("[data-show-drafts]")).toBeNull();
    const saveButton = document.querySelector<HTMLButtonElement>("[data-save-button]");
    expect(saveButton?.disabled).toBe(true);
    expect(document.querySelector("[data-save-approve-button]")).toBeNull();
  });

  it("enables Canvas Save and Show drafts on policy-enabled schemas when draft is supported", async () => {
    const policySupportedDefinition: DataDefinition = {
      ...manyRelDefinition,
      capabilities: { authorization: true, workSessions: true },
      authorization: {
        version: 1,
        membership: {
          required: true,
          identity: "exact_principal_app_customer_actor_role",
          roles: "current_active_memberships",
        },
        grants: {
          fieldEvaluation: "per_matching_record_predicate",
          recordPredicates: ["all"],
          history: "current_policy_all_or_error_temporal_images",
        },
        supported: ["create", "get", "list", "update", "work_sessions", "draft_lifecycle"],
        unsupported: ["legacy_raw_sql"],
      },
      unsupportedCapabilities: ["restore", "schema_administration"],
    };
    const memory = createMemoryCanvasClient({
      definition: policySupportedDefinition,
      rows: {
        tag: [{ id: TAG_1, values: { label: { type: "text", value: "Urgent" } } }],
        task: [
          {
            id: TASK_1,
            values: {
              title: { type: "text", value: "Ship 0.3" },
              tags: { type: "relation_list", value: [{ type: "record_id", value: TAG_1 }] },
            },
          },
        ],
      },
      session: {
        id: SESSION_POLICY,
        title: "Policy Supported Session",
        as_of: "2026-11-27",
        layout: {
          units: [{ id: "u1", kind: "grid", config: { model_id: "task" }, x: 0, y: 0, w: 6, h: 4 }],
        },
      },
      drafts: { canApprove: true },
    });

    await memory.client.session.request({
      operation: "stage",
      session_id: SESSION_POLICY,
      changes: [
        {
          model_id: "task",
          record_id: TASK_1,
          field_id: "title",
          value: { type: "text", value: "Ship 0.3.0" },
        },
      ],
    });

    render(
      <div style={{ width: 1200, height: 800 }}>
        <Canvas client={memory.client} sessionId={SESSION_POLICY} />
      </div>,
    );

    await waitFor(() => {
      const saveButton = document.querySelector<HTMLButtonElement>("[data-save-button]");
      expect(saveButton).not.toBeNull();
      expect(saveButton?.disabled).toBe(false);
    });
    expect(document.querySelector("[data-drafts-unsupported-banner]")).toBeNull();
    expect(document.querySelector("[data-show-drafts]")).not.toBeNull();
    expect(document.querySelector<HTMLButtonElement>("[data-save-approve-button]")?.disabled).toBe(
      false,
    );
  });

  it("edits relation_list in RecordPanel through stage -> Save -> approve", async () => {
    const user = userEvent.setup();
    const memory = createMemoryCanvasClient({
      definition: manyRelDefinition,
      rows: {
        tag: [
          { id: TAG_1, values: { label: { type: "text", value: "Urgent" } } },
          { id: TAG_2, values: { label: { type: "text", value: "Frontend" } } },
        ],
        task: [
          {
            id: TASK_1,
            values: {
              title: { type: "text", value: "Ship 0.2" },
              tags: { type: "relation_list", value: [{ type: "record_id", value: TAG_1 }] },
            },
          },
        ],
      },
      session: {
        id: SESSION_REL,
        title: "Relation List Session",
        as_of: "2026-11-27",
        layout: {
          units: [{ id: "u1", kind: "grid", config: { model_id: "task" }, x: 0, y: 0, w: 6, h: 4 }],
        },
      },
      drafts: { canApprove: true },
    });

    render(
      <RecordPanelHarness
        client={memory.client}
        sessionId={SESSION_REL}
        modelId="task"
        recordId={TASK_1}
      />,
    );

    // Wait for initial chip "Urgent" and the add selector to appear.
    await waitFor(() => {
      expect(document.querySelector(`[data-relation-chip="${TAG_1}"]`)?.textContent).toContain(
        "Urgent",
      );
      expect(document.querySelector('[data-relation-add="tags"]')).not.toBeNull();
    });

    // Add "Frontend" (TAG_2).
    const addSelect = document.querySelector<HTMLSelectElement>('[data-relation-add="tags"]')!;
    await user.selectOptions(addSelect, TAG_2);

    await waitFor(() => {
      expect(document.querySelector(`[data-relation-chip="${TAG_2}"]`)?.textContent).toContain(
        "Frontend",
      );
    });

    // Remove "Urgent" (TAG_1).
    const removeT1 = document.querySelector<HTMLButtonElement>(
      `[data-relation-remove="${TAG_1}"]`,
    )!;
    await user.click(removeT1);

    await waitFor(() => {
      expect(document.querySelector(`[data-relation-chip="${TAG_1}"]`)).toBeNull();
      expect(document.querySelector(`[data-relation-chip="${TAG_2}"]`)).not.toBeNull();
    });

    // Save the staged relation_list change as a draft, then approve it.
    const head = await memory.client.session.request({
      operation: "get",
      session_id: SESSION_REL,
      overlay: false,
    });
    const saved = await memory.client.session.request({
      operation: "save",
      session_id: SESSION_REL,
      expected_revision: head.revision,
      request_id: "00000000-0000-4000-8000-000000000099",
    });
    const changeSetId = saved.change_set?.id;
    expect(changeSetId).toBeDefined();

    await memory.client.drafts!.kernel.postJson("/api/draft/approve", {
      change_set_id: changeSetId,
    });

    // Verify published mainline record now holds only TAG_2 ("Frontend").
    const [published] = await memory.client.data.list("task", {
      asOf: "2026-11-27",
      where: [{ field: "id", op: "eq", value: TASK_1 }],
      limit: 1,
    });
    expect(published?.tags).toEqual([{ type: "record_id", value: TAG_2 }]);
  });

  it("searches and adds relation_list targets beyond the first 100 records", async () => {
    const user = userEvent.setup();
    const tags = Array.from({ length: 105 }, (_, idx) => {
      const n = String(idx + 1).padStart(3, "0");
      return {
        id: `00000000-0000-4000-8000-000000001${n}`,
        values: {
          label: { type: "text" as const, value: `Tag ${n}` },
          code: { type: "text" as const, value: `Code ${n}` },
        },
      };
    });
    const tag105Id = tags[104]!.id;
    const memory = createMemoryCanvasClient({
      definition: {
        ...manyRelDefinition,
        models: manyRelDefinition.models.map((model) =>
          model.id !== "tag"
            ? model
            : {
                ...model,
                identifying_fields: ["code"],
                fields: [
                  ...model.fields,
                  { id: "code", name: "code", type: "text", required: false, readOnly: false },
                ],
              },
        ),
      },
      rows: {
        tag: tags,
        task: [{ id: TASK_1, values: { title: { type: "text", value: "Scale task" } } }],
      },
      session: {
        id: SESSION_REL,
        title: "Large Target Session",
        as_of: "2026-11-27",
        layout: { units: [] },
      },
    });

    render(
      <RecordPanelHarness
        client={memory.client}
        sessionId={SESSION_REL}
        modelId="task"
        recordId={TASK_1}
      />,
    );

    // Search input appears when >= 100 target records exist.
    const searchInput = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-relation-search="tags"]');
      expect(el).not.toBeNull();
      return el!;
    });

    await user.type(searchInput, "105");
    await waitFor(() =>
      expect(
        document.querySelectorAll(`[data-relation-add="tags"] option[value="${tag105Id}"]`),
      ).toHaveLength(1),
    );
    await user.clear(searchInput);
    await user.type(searchInput, "Code 105");

    await waitFor(() => {
      const opt = document.querySelector<HTMLOptionElement>(
        `[data-relation-add="tags"] option[value="${tag105Id}"]`,
      );
      expect(opt?.textContent).toBe("Tag 105 · Code 105");
    });

    const addSelect = document.querySelector<HTMLSelectElement>('[data-relation-add="tags"]')!;
    await user.selectOptions(addSelect, tag105Id);

    await waitFor(() => {
      expect(document.querySelector(`[data-relation-chip="${tag105Id}"]`)?.textContent).toContain(
        "Tag 105",
      );
    });
  });

  it("paginates duplicate-title relation_list targets beyond the first 100 records", async () => {
    const user = userEvent.setup();
    const tags = Array.from({ length: 105 }, (_, idx) => {
      const n = String(idx + 1).padStart(3, "0");
      return {
        id: `00000000-0000-4000-8000-000000002${n}`,
        values: { label: { type: "text" as const, value: "Shared Label" } },
      };
    });
    const tag105Id = tags[104]!.id;
    const memory = createMemoryCanvasClient({
      definition: manyRelDefinition,
      rows: {
        tag: tags,
        task: [{ id: TASK_1, values: { title: { type: "text", value: "Duplicate title task" } } }],
      },
      session: {
        id: SESSION_REL,
        title: "Paginated Target Session",
        as_of: "2026-11-27",
        layout: { units: [] },
      },
    });

    render(
      <RecordPanelHarness
        client={memory.client}
        sessionId={SESSION_REL}
        modelId="task"
        recordId={TASK_1}
      />,
    );

    const loadMoreBtn = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('[data-relation-load-more="tags"]');
      expect(el).not.toBeNull();
      return el!;
    });

    await user.click(loadMoreBtn);

    await waitFor(() => {
      const opt = document.querySelector<HTMLOptionElement>(
        `[data-relation-add="tags"] option[value="${tag105Id}"]`,
      );
      expect(opt?.textContent).toBe("Shared Label");
    });

    const addSelect = document.querySelector<HTMLSelectElement>('[data-relation-add="tags"]')!;
    await user.selectOptions(addSelect, tag105Id);

    await waitFor(() => {
      expect(document.querySelector(`[data-relation-chip="${tag105Id}"]`)?.textContent).toContain(
        "Shared Label",
      );
    });
  });
});
