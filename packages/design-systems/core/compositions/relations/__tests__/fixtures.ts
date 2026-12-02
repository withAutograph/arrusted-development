import type { RelationNavigatorSpec } from "../RelationNavigator.validation";

/** Group A links to two items; Item Alpha links back to Group A and on to Tier 1. */
export const graph: RelationNavigatorSpec = {
  rootId: "group-a",
  records: [
    {
      id: "group-a",
      type: "Group",
      title: "Group A",
      fields: [{ id: "owner", label: "Owner", value: "Acme" }],
      relations: [{ name: "Items", recordIds: ["item-alpha", "item-beta"] }],
    },
    {
      id: "item-alpha",
      type: "Item",
      title: "Item Alpha",
      subtitle: "Level 1",
      fields: [{ id: "status", label: "Status", value: "Enabled" }],
      relations: [
        { name: "Groups", recordIds: ["group-a"] },
        { name: "Tiers", recordIds: ["tier-1"] },
      ],
    },
    {
      id: "item-beta",
      type: "Item",
      title: "Item Beta",
      fields: [],
      relations: [{ name: "Tiers", recordIds: ["tier-1"] }],
    },
    {
      id: "tier-1",
      type: "Tier",
      title: "Tier 1",
      fields: [{ id: "rank", label: "Rank", value: "1" }],
      relations: [{ name: "Items", recordIds: ["item-alpha", "item-beta"] }],
    },
  ],
};
