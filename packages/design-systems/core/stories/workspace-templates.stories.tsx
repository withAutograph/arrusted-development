import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button } from "../components/Button";
import { AppWorkspace, DashboardWorkspace, ListWorkspace } from "../compositions/workspaces";
import {
  ControlledReviewWorkspaceFixture,
  workspaceNavigation,
} from "./workspace-templates.fixture";

const meta = {
  title: "Design System/Compositions/Workspace templates",
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const table = {
  columns: [
    { id: "name", label: "Name" },
    { id: "owner", label: "Owner" },
    { id: "state", label: "State" },
    { id: "updated", label: "Updated" },
  ],
  rows: [
    { name: "North region", owner: "Casey", state: "Ready", updated: "Today" },
    { name: "Central region", owner: "Morgan", state: "Review", updated: "Yesterday" },
    { name: "West region", owner: "Avery", state: "Draft", updated: "Sep 12" },
  ],
  ariaLabel: "Regional plans",
  emptyLabel: "No plans match this view.",
} as const;

export const List: Story = {
  render: () => (
    <ListWorkspace
      title="Regional plans"
      description="Inspect current plans and their review state."
      navigation={workspaceNavigation}
      actions={<Button intent="primary">Create plan</Button>}
      table={{ ...table, columns: [...table.columns], rows: [...table.rows] }}
      emptyState={{
        title: "No plans yet",
        description: "Create a plan to start the review process.",
      }}
    />
  ),
};

export const Review: Story = {
  render: () => <ControlledReviewWorkspaceFixture />,
};

export const Dashboard: Story = {
  render: () => (
    <DashboardWorkspace
      title="Portfolio overview"
      description="Current coverage, review volume, and value by region."
      navigation={workspaceNavigation}
      kpis={{
        items: [
          { id: "active", label: "Active plans", value: "24", delta: "+3", tone: "success" },
          { id: "review", label: "Needs review", value: "6", delta: "2 overdue", tone: "warning" },
          { id: "coverage", label: "Coverage", value: "92%", delta: "+4%", tone: "success" },
          { id: "owners", label: "Owners", value: "18", delta: "Across 4 teams" },
        ],
      }}
      charts={[
        {
          id: "value-by-region",
          title: "Value by region",
          description: "Current approved values",
          chart: {
            family: "breakdown",
            frame: "card",
            height: 320,
            valueFormat: { kind: "currency", currency: "USD", maximumFractionDigits: 0 },
            data: [
              { id: "north", label: "North", value: 420_000, color: "chart-1" },
              { id: "central", label: "Central", value: 315_000, color: "chart-2" },
              { id: "west", label: "West", value: 287_000, color: "chart-3" },
            ],
          },
        },
      ]}
      table={{ ...table, columns: [...table.columns], rows: [...table.rows], density: "compact" }}
    />
  ),
};

export const ResourceStates: Story = {
  render: () => (
    <div className="grid gap-[var(--space-6)]">
      <AppWorkspace
        title="Import history"
        navigation={workspaceNavigation}
        resourceState={{
          status: "empty",
          title: "No imports yet",
          description: "Completed imports will appear here.",
          action: <Button intent="primary">Start an import</Button>,
        }}
      />
      <AppWorkspace
        title="Import history"
        resourceState={{
          status: "error",
          title: "Import history unavailable",
          description: "The service did not return the history.",
          onRetry: () => undefined,
        }}
      />
    </div>
  ),
};
