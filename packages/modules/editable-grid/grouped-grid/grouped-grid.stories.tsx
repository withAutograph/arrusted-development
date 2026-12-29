// GroupedGrid stories: read-only AG Grid row grouping with aggregates.
//
// Fixtures are generic (regions, Group A/B/C, Level 1-3, Item names). Each
// story runs its spec through the validator, so a fixture that the agent tier
// would reject fails here too.

import type { Meta, StoryObj } from "@storybook/react-vite";

import { bootstrapAdvancedGrid } from "../grid-advanced";
import { GroupedGrid } from "./GroupedGrid";
import { validateGroupedGridSpec, type GroupedGridRow } from "./grouped-grid.validation";

const storybookEnv = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
bootstrapAdvancedGrid({
  licenseKey: storybookEnv.STORYBOOK_AG_GRID_LICENSE_KEY ?? storybookEnv.VITE_AG_GRID_LICENSE_KEY,
  allowMissingLicense: true,
});

const REGIONS = ["North", "South", "West"] as const;
const GROUPS = ["Group A", "Group B", "Group C"] as const;
const LEVELS = ["Level 1", "Level 2", "Level 3"] as const;
const ITEMS = ["Item Alpha", "Item Beta", "Item Gamma", "Item Delta"] as const;

function buildRows(options: { levels: boolean }): GroupedGridRow[] {
  const rows: GroupedGridRow[] = [];
  let seed = 7;
  const next = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  REGIONS.forEach((region, regionIndex) => {
    GROUPS.forEach((group, groupIndex) => {
      const levels = options.levels ? LEVELS : ([null] as const);
      levels.forEach((level, levelIndex) => {
        const items = options.levels
          ? ITEMS.slice(0, 1 + ((regionIndex + groupIndex + levelIndex) % 3))
          : ITEMS.slice(0, 2 + ((regionIndex + groupIndex) % 3));
        items.forEach((item) => {
          const base = 40_000 + (regionIndex * 3 + groupIndex) * 6_500 + levelIndex * 12_000;
          rows.push({
            region,
            group,
            ...(options.levels ? { level } : {}),
            item,
            amount: Math.round(base + next() * 18_000),
            score: Math.round((2.5 + next() * 2.4) * 10) / 10,
            share: Math.round((0.04 + next() * 0.2) * 1000) / 1000,
            headcount: 1 + Math.floor(next() * 9),
            start: `2026-0${1 + Math.floor(next() * 9)}-1${Math.floor(next() * 9)}`,
          });
        });
      });
    });
  });
  return rows;
}

/** Keeps only the keys that the spec declares as columns. */
function project(rows: GroupedGridRow[], ids: readonly string[]): GroupedGridRow[] {
  return rows.map((row) => Object.fromEntries(ids.map((id) => [id, row[id] ?? null])));
}

const TWO_LEVEL_IDS = ["region", "group", "item", "amount", "headcount", "score", "start"] as const;

const twoLevelSpec = validateGroupedGridSpec({
  columns: [
    { id: "region", label: "Region", format: "text" },
    { id: "group", label: "Group", format: "text" },
    { id: "item", label: "Item", format: "text" },
    { id: "amount", label: "Amount", format: "currency", aggregate: "sum" },
    { id: "headcount", label: "Headcount", format: "number", aggregate: "sum" },
    { id: "score", label: "Score", format: "number", aggregate: "average" },
    { id: "start", label: "Start", format: "date" },
  ],
  rows: project(buildRows({ levels: false }), TWO_LEVEL_IDS),
  groupBy: ["region", "group"],
});

const threeLevelSpec = validateGroupedGridSpec({
  columns: [
    { id: "region", label: "Region", format: "text" },
    { id: "group", label: "Group", format: "text" },
    { id: "level", label: "Level", format: "text" },
    { id: "item", label: "Item", format: "text" },
    { id: "amount", label: "Amount", format: "currency", aggregate: "sum" },
    { id: "share", label: "Share", format: "percent", aggregate: "max" },
    { id: "score", label: "Score", format: "number", aggregate: "min" },
    { id: "headcount", label: "Entries", format: "number", aggregate: "count" },
  ],
  rows: project(buildRows({ levels: true }), [
    "region",
    "group",
    "level",
    "item",
    "amount",
    "share",
    "score",
    "headcount",
  ]),
  groupBy: ["region", "group", "level"],
  defaultExpanded: 2,
  showGrandTotal: true,
});

const meta = {
  title: "Editable Grid/Grouped Grid",
  component: GroupedGrid,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-[var(--color-bg-page)] p-[var(--space-6)] text-[var(--color-text-primary)] max-sm:p-[var(--space-3)]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof GroupedGrid>;

export default meta;
type Story = StoryObj<typeof meta>;

export const TwoLevels: Story = {
  args: twoLevelSpec,
};

export const PivotByGroup: Story = {
  args: validateGroupedGridSpec({
    ...twoLevelSpec,
    groupBy: ["region"],
    pivotBy: "group",
    showGrandTotal: true,
  }),
};

export const ThreeLevels: Story = {
  args: threeLevelSpec,
};

export const AllExpandedWithTotal: Story = {
  args: {
    ...twoLevelSpec,
    rows: twoLevelSpec.rows.map((row, index) =>
      index === 1 ? { ...row, score: null, start: null } : row,
    ),
    defaultExpanded: -1,
    showGrandTotal: true,
  },
};

export const CollapsedByDefault: Story = {
  args: { ...twoLevelSpec, defaultExpanded: 0 },
};

export const Empty: Story = {
  args: { ...twoLevelSpec, rows: [] },
};
