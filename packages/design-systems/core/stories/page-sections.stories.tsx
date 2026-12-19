import type { Meta, StoryObj } from "@storybook/react-vite";

import { compositionRegistry } from "../compositions/registry";

const meta = {
  title: "Design System/Compositions/Page sections",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)] text-[var(--color-text-primary)]">
        <div className="mx-auto max-w-[1200px]">
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/** A JSON page spec, shaped the way an agent writes it. */
const pageSectionsStorySpec = {
  type: "page_sections",
  title: "Acme overview",
  description: "Current items, value by group, and open follow-ups.",
  config: {
    sections: [
      {
        id: "stale",
        span: "full",
        type: "banner",
        config: {
          tone: "warning",
          title: "Data is 3 days old",
          description: "The last sync with Acme finished on 2026-09-12.",
          link: { label: "Open sync settings", href: "#sync" },
        },
      },
      {
        id: "kpis",
        span: "full",
        type: "kpi_strip",
        config: {
          items: [
            { id: "items", label: "Items", value: "248", delta: "+12", tone: "success" },
            { id: "pending", label: "Pending", value: "17", delta: "4 overdue", tone: "warning" },
            { id: "value", label: "Value", value: "$1.02M" },
          ],
        },
      },
      {
        id: "by-group",
        span: "half",
        type: "chart",
        title: "Value by group",
        config: {
          family: "breakdown",
          frame: "card",
          height: 260,
          valueFormat: { kind: "currency", currency: "USD", maximumFractionDigits: 0 },
          data: [
            { id: "a", label: "Group A", value: 420_000, color: "chart-1" },
            { id: "b", label: "Group B", value: 315_000, color: "chart-2" },
            { id: "c", label: "Group C", value: 287_000, color: "chart-3" },
          ],
        },
      },
      {
        id: "summary",
        span: "half",
        type: "description_list",
        title: "Account summary",
        config: {
          columns: 2,
          items: [
            { id: "owner", label: "Owner", value: "Group A" },
            { id: "status", label: "Status", value: "enabled" },
            { id: "since", label: "Customer since", value: "2024-03-01" },
            { id: "renewal", label: "Next renewal", value: "2026-12-01" },
            { id: "region", label: "Region", value: "" },
            { id: "items", label: "Open items", value: 17 },
          ],
        },
      },
      {
        id: "followups",
        span: "full",
        type: "empty_state",
        config: {
          title: "No follow-ups",
          description: "Follow-ups appear here when someone flags an item for review.",
        },
      },
    ],
  },
};

export const Overview: Story = {
  render: () => <>{compositionRegistry.render(pageSectionsStorySpec, "agent")}</>,
};
