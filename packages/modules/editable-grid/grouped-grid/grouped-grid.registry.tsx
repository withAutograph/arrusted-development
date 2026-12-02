// Registry adapter for the `grouped_grid` composition type.
//
// Core must not import modules, so core cannot register this type itself. An
// app that renders agent or saved-view specs registers it once at its root,
// next to `bootstrapAdvancedGrid`:
//
//   bootstrapAdvancedGrid();
//   registerGroupedGridComposition(compositionRegistry);

import type {
  CompositionDefinition,
  CompositionRegistry,
  CompositionSpec,
} from "@autograph/compositions";

import { GroupedGridComposition } from "./GroupedGrid";
import { validateGroupedGridSpec, type GroupedGridSpec } from "./grouped-grid.validation";

export const GROUPED_GRID_COMPOSITION_TYPE = "grouped_grid";

export const groupedGridCompositionDefinition: CompositionDefinition<GroupedGridSpec> = {
  type: GROUPED_GRID_COMPOSITION_TYPE,
  description: "Read-only AG Grid with nested row groups, group counts and aggregates.",
  validate: validateGroupedGridSpec,
  render: ({ spec }) => (
    <GroupedGridComposition spec={spec as CompositionSpec<"grouped_grid", GroupedGridSpec>} />
  ),
  capabilities: {
    importName: "GroupedGridComposition",
    importPath: "@arrusted/ui/grid-advanced",
    description:
      "Group serializable rows by an ordered list of column ids. Numeric columns take sum, avg, min, max or count. The host must call bootstrapAdvancedGrid() from @arrusted/ui/grid-advanced first.",
    interactions: ["expandAll", "collapseAll", "sort"],
    storyId: "editable-grid-grouped-grid--two-levels",
    tests: [
      "packages/modules/editable-grid/grouped-grid/__tests__/grouped-grid.validation.test.ts",
      "packages/modules/editable-grid/grouped-grid/__tests__/grouped-grid-columns.test.ts",
    ],
    example: {
      type: GROUPED_GRID_COMPOSITION_TYPE,
      config: {
        columns: [
          { id: "region", label: "Region", type: "text" },
          { id: "item", label: "Item", type: "text" },
          { id: "amount", label: "Amount", type: "currency", aggregate: "sum" },
        ],
        rows: [
          { region: "North", item: "Item Alpha", amount: 1200 },
          { region: "North", item: "Item Beta", amount: 800 },
          { region: "South", item: "Item Gamma", amount: 950 },
        ],
        groupBy: ["region"],
      },
    },
  },
};

/** Registers `grouped_grid` once. A second call, such as after HMR, is a no-op. */
export function registerGroupedGridComposition(registry: CompositionRegistry): void {
  if (registry.list().some((entry) => entry.type === GROUPED_GRID_COMPOSITION_TYPE)) return;
  registry.register(groupedGridCompositionDefinition);
}
