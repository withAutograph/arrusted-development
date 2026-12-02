import type { Meta, StoryObj } from "@storybook/react-vite";

import { Avatar, AvatarGroup, Badge, Card, DescriptionList, StatusPill } from "../components";

const meta = {
  title: "Design System/Data display",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)] text-[var(--color-text-primary)]">
        <div className="mx-auto grid max-w-[960px] gap-[var(--space-4)]">
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const people = [
  { id: "acme", name: "Acme" },
  { id: "beta", name: "Beta Corp" },
  { id: "alpha", name: "Item Alpha" },
  { id: "group-a", name: "Group A" },
  { id: "group-b", name: "Group B" },
  { id: "gamma", name: "Gamma Labs" },
];

export const Avatars: Story = {
  render: () => (
    <Card
      title="Avatars"
      description="The name sets the initials and the tone, so a name looks the same on every page."
    >
      <div className="grid gap-[var(--space-5)]">
        <div className="flex flex-wrap items-center gap-[var(--space-3)]">
          <Avatar name="Acme" size="xs" />
          <Avatar name="Beta Corp" size="sm" />
          <Avatar name="Item Alpha" size="md" />
          <Avatar name="Group A" size="lg" />
        </div>
        <div className="flex flex-wrap items-center gap-[var(--space-6)]">
          <AvatarGroup label="Reviewers" people={people} max={4} />
          <AvatarGroup label="Owners" people={people.slice(0, 2)} size="md" />
        </div>
        <div className="flex items-center gap-[var(--space-2)] text-[length:var(--text-body)]">
          <Avatar name="Beta Corp" size="xs" decorative />
          <span>Beta Corp</span>
          <StatusPill label="enabled" tone="success" />
        </div>
      </div>
    </Card>
  ),
};

export const DescriptionLists: Story = {
  render: () => (
    <div className="grid gap-[var(--space-4)] md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card title="Summary" description="Stacked layout for the main column.">
        <DescriptionList
          items={[
            { id: "owner", label: "Owner", value: "Group A" },
            { id: "status", label: "Status", value: <Badge tone="success">enabled</Badge> },
            { id: "created", label: "Created", value: "2026-09-12", hint: "Imported from Acme" },
            { id: "value", label: "Value", value: "$42,000" },
            { id: "region", label: "Region", value: "" },
            {
              id: "notes",
              label: "Notes",
              value: "Renews each quarter. Beta Corp approves each renewal.",
            },
          ]}
        />
      </Card>
      <Card title="Details" description="Inline layout for a side panel.">
        <DescriptionList
          layout="inline"
          items={[
            { id: "id", label: "ID", value: "ITEM-0042" },
            { id: "group", label: "Group", value: "Group B" },
            { id: "state", label: "State", value: <Badge tone="warning">pending</Badge> },
            { id: "archived", label: "Archived", value: null },
          ]}
        />
      </Card>
    </div>
  ),
};
