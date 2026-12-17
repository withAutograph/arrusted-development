import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  Avatar,
  Button,
  CommandSurface,
  DescriptionList,
  KpiCard,
  StatusPill,
  type CommandSurfaceItem,
  type CommandSurfaceQueryResult,
} from "../components";
import { Bolt, Inbox, Plus, Search, TableCells, User } from "../icons";

const meta = {
  title: "Design System/Overlays/CommandSurface",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function SpotlightDemo() {
  const [open, setOpen] = useState(true);
  const [lastAction, setLastAction] = useState("Press ⌘K or click the trigger to open");

  const items: CommandSurfaceItem[] = [
    {
      id: "person-caleb",
      label: "Caleb Demir",
      subtitle: "VP of Engineering · San Francisco",
      group: "People",
      keywords: ["eng", "leadership", "caleb@acme.test"],
      icon: <Avatar name="Caleb Demir" size="sm" />,
      preview: (
        <div className="flex flex-col gap-[var(--space-4)]">
          <div className="flex items-start justify-between gap-[var(--space-3)]">
            <div className="flex items-center gap-[var(--space-3)]">
              <Avatar name="Caleb Demir" size="md" />
              <div>
                <div className="text-[length:var(--text-title)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                  Caleb Demir
                </div>
                <div className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                  VP of Engineering · he/him
                </div>
              </div>
            </div>
            <StatusPill tone="success" label="Active" />
          </div>
          <DescriptionList
            items={[
              { id: "email", label: "Email", value: "caleb@acme.test" },
              { id: "team", label: "Team", value: "Core Platform (24)" },
              { id: "location", label: "Location", value: "San Francisco, CA" },
              { id: "drafts", label: "Open drafts", value: "3 pending review" },
            ]}
          />
          <div className="flex gap-[var(--space-2)]">
            <Button
              size="sm"
              intent="primary"
              onClick={() => {
                setOpen(false);
                setLastAction("Opened Caleb Demir profile");
              }}
            >
              Open profile
            </Button>
            <Button
              size="sm"
              intent="secondary"
              onClick={() => {
                setOpen(false);
                setLastAction("Started draft for Caleb Demir");
              }}
            >
              Stage change
            </Button>
          </div>
        </div>
      ),
      onSelect: () => setLastAction("Opened Caleb Demir profile"),
    },
    {
      id: "person-maya",
      label: "Maya Lin",
      subtitle: "Staff Product Designer · New York",
      group: "People",
      keywords: ["design", "maya@acme.test"],
      icon: <Avatar name="Maya Lin" size="sm" />,
      preview: (
        <div className="flex flex-col gap-[var(--space-4)]">
          <div className="flex items-start justify-between gap-[var(--space-3)]">
            <div className="flex items-center gap-[var(--space-3)]">
              <Avatar name="Maya Lin" size="md" />
              <div>
                <div className="text-[length:var(--text-title)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
                  Maya Lin
                </div>
                <div className="text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
                  Staff Product Designer · she/her
                </div>
              </div>
            </div>
            <StatusPill tone="success" label="Active" />
          </div>
          <DescriptionList
            items={[
              { id: "email", label: "Email", value: "maya@acme.test" },
              { id: "team", label: "Team", value: "Design Systems" },
              { id: "location", label: "Location", value: "New York, NY" },
            ]}
          />
        </div>
      ),
      onSelect: () => setLastAction("Opened Maya Lin profile"),
    },
    {
      id: "view-inbox",
      label: "Decision Inbox",
      subtitle: "4 staged drafts waiting for review",
      group: "Views",
      shortcut: "G I",
      icon: <Inbox className="size-4" />,
      preview: (
        <div className="flex flex-col gap-[var(--space-3)]">
          <div className="text-[length:var(--text-control-sm)] font-[var(--font-weight-semibold)] text-[var(--color-text-primary)]">
            Pending decisions
          </div>
          <div className="grid grid-cols-2 gap-[var(--space-2)]">
            <KpiCard title="Needs you" value="4" />
            <KpiCard title="In progress" value="2" />
          </div>
        </div>
      ),
      onSelect: () => setLastAction("Navigated to Decision Inbox"),
    },
    {
      id: "view-projects",
      label: "Projects Table",
      subtitle: "All active Q3 initiatives",
      group: "Views",
      shortcut: "G P",
      icon: <TableCells className="size-4" />,
      onSelect: () => setLastAction("Navigated to Projects Table"),
    },
    {
      id: "action-new-draft",
      label: "Create new staged draft",
      subtitle: "Propose record edits for review",
      group: "Actions",
      shortcut: "N D",
      icon: <Plus className="size-4" />,
      onSelect: () => setLastAction("Started new staged draft"),
    },
  ];

  // Zero-API-key local dynamic query demo (apps may optionally plug in an agent/LLM here).
  const handleSubmitQuery = async (query: string): Promise<CommandSurfaceQueryResult> => {
    return {
      title: `Query: "${query}"`,
      subtitle: "Rendered inline via optional onSubmitQuery (no external API key required)",
      content: (
        <div className="flex flex-col gap-[var(--space-4)]">
          <div className="grid grid-cols-3 gap-[var(--space-3)]">
            <KpiCard title="Matching records" value="3" />
            <KpiCard title="Committed budget" value="$410,000" />
            <KpiCard title="At risk" value="1" />
          </div>
          <DescriptionList
            items={[
              { id: "top-match", label: "Top match", value: "Q3 Platform Reliability (Delayed)" },
              { id: "owner", label: "Owner", value: "Caleb Demir" },
              { id: "next-checkpoint", label: "Next checkpoint", value: "2026-12-20" },
            ]}
          />
        </div>
      ),
      primaryAction: {
        label: "Open filtered view",
        onSelect: () => setLastAction(`Opened filtered view for "${query}"`),
      },
    };
  };

  return (
    <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)] text-[var(--color-text-primary)]">
      <div className="mx-auto flex max-w-2xl flex-col gap-[var(--space-4)]">
        <div className="flex items-center justify-between gap-[var(--space-4)]">
          <div>
            <h1 className="m-0 text-[length:var(--text-section-title)] font-[var(--font-weight-semibold)]">
              CommandSurface (⌘K)
            </h1>
            <p className="mt-[var(--space-1)] mb-0 text-[length:var(--text-control-sm)] text-[var(--color-text-muted)]">
              Works 100% locally over records, views, and actions with inline Spotlight previews.
              Try typing &ldquo;delayed&rdquo; and pressing Enter for the optional dynamic view.
            </p>
          </div>
          <Button
            intent="secondary"
            leading={<Search className="size-4" />}
            onClick={() => setOpen(true)}
          >
            Open (⌘K)
          </Button>
        </div>
        <div className="rounded-[var(--radius-card)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-surface)] px-[var(--space-4)] py-[var(--space-3)] text-[length:var(--text-control-sm)] text-[var(--color-text-secondary)]">
          Last action: <strong className="text-[var(--color-text-primary)]">{lastAction}</strong>
        </div>
      </div>

      <CommandSurface
        open={open}
        onOpenChange={setOpen}
        items={items}
        onSubmitQuery={handleSubmitQuery}
      />
    </div>
  );
}

export const SpotlightWithPreviews: Story = {
  render: () => <SpotlightDemo />,
};

function CompactDemo() {
  const [open, setOpen] = useState(true);
  const [selected, setSelected] = useState("(none)");
  const items: CommandSurfaceItem[] = [
    {
      id: "people",
      label: "Go to People",
      group: "Navigation",
      shortcut: "G P",
      icon: <User className="size-4" />,
      onSelect: () => setSelected("Go to People"),
    },
    {
      id: "inbox",
      label: "Go to Inbox",
      group: "Navigation",
      shortcut: "G I",
      icon: <Inbox className="size-4" />,
      onSelect: () => setSelected("Go to Inbox"),
    },
    {
      id: "quick-action",
      label: "Run validation check",
      group: "Actions",
      icon: <Bolt className="size-4" />,
      onSelect: () => setSelected("Run validation check"),
    },
  ];
  return (
    <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)]">
      <div className="flex items-center gap-[var(--space-3)]">
        <Button intent="secondary" onClick={() => setOpen(true)}>
          Open compact jump (⌘K)
        </Button>
        <span className="text-[length:var(--text-control-sm)] text-[var(--color-text-muted)]">
          Selected: {selected}
        </span>
      </div>
      <CommandSurface open={open} onOpenChange={setOpen} items={items} />
    </div>
  );
}

export const CompactJumpPalette: Story = {
  render: () => <CompactDemo />,
};
