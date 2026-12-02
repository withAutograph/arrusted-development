import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import {
  RelationNavigator,
  RelationNavigatorComposition,
  validateRelationNavigatorSpec,
  type RelationNavigatorSpec,
} from "../compositions/relations";

const meta = {
  title: "Design System/Compositions/Relation navigator",
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)] max-sm:p-[var(--space-3)]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const genericSpec: RelationNavigatorSpec = validateRelationNavigatorSpec({
  rootId: "group-a",
  records: [
    {
      id: "group-a",
      type: "Group",
      title: "Group A",
      subtitle: "Acme",
      fields: [
        { label: "Owner", value: "Acme" },
        { label: "Region", value: "North" },
        { label: "Items", value: 3 },
      ],
      relations: [
        { name: "Items", recordIds: ["item-alpha", "item-beta", "item-gamma"] },
        { name: "Partners", recordIds: ["beta-corp"] },
      ],
    },
    {
      id: "item-alpha",
      type: "Item",
      title: "Item Alpha",
      subtitle: "Level 1",
      fields: [
        { label: "Status", value: "Enabled" },
        { label: "Created", value: "Mar 4, 2026" },
      ],
      relations: [
        { name: "Groups", recordIds: ["group-a"] },
        { name: "Tiers", recordIds: ["tier-1", "tier-2"] },
      ],
    },
    {
      id: "item-beta",
      type: "Item",
      title: "Item Beta",
      subtitle: "Level 2",
      fields: [{ label: "Status", value: "Paused" }],
      relations: [{ name: "Tiers", recordIds: ["tier-2"] }],
    },
    {
      id: "item-gamma",
      type: "Item",
      title: "Item Gamma",
      subtitle: "Level 1",
      fields: [{ label: "Status", value: null }],
      relations: [{ name: "Tiers", recordIds: [] }],
    },
    {
      id: "tier-1",
      type: "Tier",
      title: "Tier 1",
      fields: [
        { label: "Rank", value: 1 },
        { label: "Limit", value: "$50,000" },
      ],
      relations: [
        { name: "Items", recordIds: ["item-alpha"] },
        { name: "Partners", recordIds: ["beta-corp"] },
      ],
    },
    {
      id: "tier-2",
      type: "Tier",
      title: "Tier 2",
      fields: [{ label: "Rank", value: 2 }],
      relations: [{ name: "Items", recordIds: ["item-alpha", "item-beta"] }],
    },
    {
      id: "beta-corp",
      type: "Partner",
      title: "Beta Corp",
      fields: [{ label: "Contact", value: "Level 1 support" }],
      relations: [
        { name: "Groups", recordIds: ["group-a"] },
        { name: "Tiers", recordIds: ["tier-1"] },
      ],
    },
  ],
});

/*
 * The host keeps the path, as it would in the URL. The readout under the
 * navigator shows the query string a router would write.
 */
function ControlledGraph(props: { initialPath: string[] }) {
  const [path, setPath] = useState(props.initialPath);
  return (
    <div className="mx-auto grid max-w-[1200px] gap-[var(--space-3)]">
      <RelationNavigator
        ariaLabel="Groups and items"
        records={genericSpec.records}
        rootId={genericSpec.rootId}
        path={path}
        onPathChange={setPath}
      />
      <p className="m-0 font-[family-name:var(--font-mono)] text-[length:var(--text-caption)] text-[var(--color-text-muted)]">
        ?path={path.join(",")}
      </p>
    </div>
  );
}

export const GenericGraph: Story = {
  render: () => <ControlledGraph initialPath={["group-a", "item-alpha"]} />,
};

/*
 * The same graph in a 390px column. The stack reads its own width, so only
 * the open record shows and the breadcrumbs carry the way back.
 */
export const NarrowColumn: Story = {
  render: () => (
    <div className="mx-auto w-full max-w-[390px]">
      <RelationNavigatorComposition
        spec={{
          type: "relation_navigator",
          title: "Groups and items",
          config: { ...genericSpec, initialPath: ["group-a", "item-alpha", "tier-1", "beta-corp"] },
        }}
      />
    </div>
  ),
};
