import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { Badge } from "../components";
import {
  DocumentCard,
  MarkdownDocument,
  RichTextEditor,
  type DocumentValidation,
} from "../compositions/documents";

const meta = {
  title: "Design System/Compositions/Document Kit",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)] text-[var(--color-text-primary)]">
        <div className="mx-auto max-w-[760px]">
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const sampleMarkdown = `# Sample policy

This document shows **bold text**, *italic text*, and a [safe link](https://example.com).

## Review steps

1. Read the document.
2. Record the outcome.`;

export const ControlledEditor: Story = {
  render: () => <EditorHarness />,
};

export const ReadOnlyMarkdown: Story = {
  render: () => <MarkdownDocument value={sampleMarkdown} ariaLabel="Sample policy" />,
};

export const PdfCard: Story = {
  render: () => <PdfCardHarness />,
};

function PdfCardHarness() {
  const [result, setResult] = useState("No action yet");

  return (
    <div className="grid gap-[var(--space-3)]">
      <DocumentCard
        title="Item Alpha"
        type="PDF"
        date="2026-09-15"
        status="Ready"
        statusTone="success"
        metadata={{
          author: "Risk Operations",
          subject: "Host-supplied renewal review",
          pageCount: 12,
          fileSizeBytes: 2_450_000,
          createdAt: "September 10, 2026",
          modifiedAt: "September 15, 2026",
        }}
        onOpen={() => setResult("Opened Item Alpha")}
        onDownload={() => setResult("Downloaded Item Alpha")}
      />
      <p
        role="status"
        className="m-0 text-[length:var(--text-caption)] text-[var(--color-text-secondary)]"
      >
        {result}
      </p>
    </div>
  );
}

function EditorHarness() {
  const [value, setValue] = useState(sampleMarkdown);
  const [dirty, setDirty] = useState(false);
  const [validation, setValidation] = useState<DocumentValidation>({ valid: true, issues: [] });

  return (
    <div className="grid gap-[var(--space-3)]">
      <div className="flex gap-[var(--space-2)]">
        <Badge tone={dirty ? "warning" : "neutral"}>{dirty ? "Changed" : "Saved value"}</Badge>
        <Badge tone={validation.valid ? "success" : "danger"}>
          {validation.valid ? "Valid" : "Check links"}
        </Badge>
      </div>
      <RichTextEditor
        value={value}
        onChange={setValue}
        onDirtyChange={setDirty}
        onValidationChange={setValidation}
      />
    </div>
  );
}
