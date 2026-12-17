import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button } from "../../design-systems/core/components";
import { RecordDetailPanel } from "../../design-systems/core/compositions";
import { useRecordDetailEditor, type RecordDetailValues } from "./useRecordDetailEditor";

const meta: Meta = {
  title: "Modules/RecordDetail/useRecordDetailEditor",
  parameters: { layout: "padded" },
};

export default meta;
type Story = StoryObj;

function RecordDetailEditorDemo() {
  const [savedValues, setSavedValues] = useState<RecordDetailValues>({
    name: "Acme Labs",
    domain: "acme.example",
    active: true,
  });

  const editor = useRecordDetailEditor({
    recordKey: "company:acme",
    values: savedValues,
    onSave: async (next) => {
      if (!String(next.name ?? "").trim()) {
        return {
          status: "invalid",
          fieldErrors: { name: "Company name is required." },
        };
      }
      setSavedValues(next);
      return { status: "saved", values: next };
    },
  });

  return (
    <div className="flex max-w-[520px] flex-col gap-[var(--space-3)]">
      <div className="flex items-center gap-[var(--space-2)]">
        {editor.mode === "read" ? (
          <Button intent="secondary" onClick={editor.beginEdit}>
            Edit record
          </Button>
        ) : (
          <>
            <Button
              intent="primary"
              disabled={!editor.isDirty || editor.status === "saving"}
              onClick={() => void editor.save()}
            >
              Save
            </Button>
            <Button intent="secondary" onClick={editor.cancel}>
              Cancel
            </Button>
          </>
        )}
      </div>
      <RecordDetailPanel
        title={String(editor.values.name ?? "Untitled")}
        mode={editor.mode}
        values={editor.values}
        originalValues={editor.originalValues}
        errors={editor.fieldErrors}
        sections={[
          {
            id: "details",
            title: "Details",
            items: [
              {
                type: "field",
                id: "name",
                label: "Name",
                value: editor.values.name ?? "",
                control: "text",
              },
              {
                type: "field",
                id: "domain",
                label: "Domain",
                value: editor.values.domain ?? "",
                control: "text",
              },
              {
                type: "field",
                id: "active",
                label: "Active",
                value: Boolean(editor.values.active),
                control: "checkbox",
              },
            ],
          },
        ]}
        onValueChange={editor.setValue}
        onRevertField={(fieldId) => editor.revertField(fieldId)}
      />
    </div>
  );
}

export const Default: Story = {
  render: () => <RecordDetailEditorDemo />,
};
