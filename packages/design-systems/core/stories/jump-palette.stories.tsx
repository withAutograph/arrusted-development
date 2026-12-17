import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  Button,
  JumpPalette,
  gradeSearchMatch,
  type JumpPaletteModel,
  type JumpPaletteResult,
  type JumpPaletteSearchRequest,
} from "../components";

const meta: Meta<typeof JumpPalette> = {
  title: "Components/JumpPalette",
  component: JumpPalette,
  parameters: { layout: "padded" },
};

export default meta;
type Story = StoryObj<typeof JumpPalette>;

const MODELS: readonly JumpPaletteModel[] = [
  { id: "person", label: "Person", searchFields: ["full_name", "email"] },
  { id: "company", label: "Company", searchFields: ["name", "domain"] },
  { id: "project", label: "Project", searchFields: ["title", "code"] },
];

const FIXTURE_RECORDS: readonly JumpPaletteResult[] = [
  { modelId: "person", recordId: "p-1", label: "Ada Lovelace", subtitle: "ada@acme.example" },
  { modelId: "person", recordId: "p-2", label: "Grace Hopper", subtitle: "grace@acme.example" },
  { modelId: "person", recordId: "p-3", label: "José Álvarez", subtitle: "jose@acme.example" },
  { modelId: "company", recordId: "c-1", label: "Acme Labs", subtitle: "acme.example" },
  { modelId: "company", recordId: "c-2", label: "Ada Analytics", subtitle: "ada.example" },
  { modelId: "project", recordId: "pr-1", label: "Q3 Platform Rollout", subtitle: "PRJ-104" },
];

async function mockKernelSearch(req: JumpPaletteSearchRequest): Promise<JumpPaletteResult[]> {
  return FIXTURE_RECORDS.filter((record) => {
    if (record.modelId !== req.model.id) return false;
    return (
      gradeSearchMatch(record.label, req.search.query) !== null ||
      (record.subtitle !== undefined &&
        gradeSearchMatch(record.subtitle, req.search.query) !== null)
    );
  }).slice(0, req.limit);
}

export const Default: Story = {
  render: () => {
    const [lastNavigated, setLastNavigated] = useState<string>("None yet");
    return (
      <div className="flex flex-col gap-[var(--space-3)]">
        <div className="flex items-center gap-[var(--space-3)]">
          <JumpPalette
            models={MODELS}
            search={mockKernelSearch}
            onNavigate={(result) =>
              setLastNavigated(`${result.modelId}/${result.recordId} (${result.label})`)
            }
            renderTrigger={({ open }) => (
              <Button intent="secondary" onClick={open}>
                Jump to record (⌘K / Ctrl+K)
              </Button>
            )}
          />
          <span className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
            Last navigated: <strong>{lastNavigated}</strong>
          </span>
        </div>
      </div>
    );
  },
};
