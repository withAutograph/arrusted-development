import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { Button } from "../components/Button";
import {
  RelationNavigator,
  RelationNavigatorComposition,
  validateRelationNavigatorSpec,
  type RelationNavigatorSpec,
  type RelationRecord,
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

// Recipe: compensation structure. Families hold levels; a level has a pay band
// and canonical titles; a title maps to the people who hold it. Fake data.

type Level = {
  code: string;
  label: string;
  rank: number;
  base: [number, number, number];
  titles: string[];
};

const money = (value: number) => `$${value.toLocaleString("en-US")}`;
const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-");

const families: Array<{
  id: string;
  label: string;
  code: string;
  commissioned: boolean;
  levels: Level[];
}> = [
  {
    id: "family-eng",
    label: "Engineering",
    code: "ENG",
    commissioned: false,
    levels: [
      {
        code: "IC1",
        label: "Engineer I",
        rank: 1000,
        base: [92_000, 105_000, 118_000],
        titles: ["Software Engineer I", "QA Engineer"],
      },
      {
        code: "IC2",
        label: "Engineer II",
        rank: 2000,
        base: [112_000, 128_000, 144_000],
        titles: ["Software Engineer II", "Data Engineer"],
      },
      {
        code: "IC3",
        label: "Senior Engineer",
        rank: 3000,
        base: [138_000, 158_000, 178_000],
        titles: ["Senior Software Engineer", "Senior Data Engineer", "Site Reliability Engineer"],
      },
      {
        code: "IC4",
        label: "Staff Engineer",
        rank: 4000,
        base: [168_000, 192_000, 216_000],
        titles: ["Staff Engineer"],
      },
      {
        code: "IC5",
        label: "Principal Engineer",
        rank: 5000,
        base: [198_000, 228_000, 258_000],
        titles: [],
      },
    ],
  },
  {
    id: "family-sales",
    label: "Sales",
    code: "SLS",
    commissioned: true,
    levels: [
      {
        code: "S1",
        label: "Account Executive I",
        rank: 1000,
        base: [62_000, 70_000, 78_000],
        titles: ["Sales Development Rep"],
      },
      {
        code: "S2",
        label: "Account Executive II",
        rank: 2000,
        base: [78_000, 88_000, 98_000],
        titles: ["Account Executive"],
      },
    ],
  },
];

const firstNames = [
  "Jordan",
  "Sam",
  "Priya",
  "Alex",
  "Morgan",
  "Casey",
  "Taylor",
  "Riley",
  "Avery",
];
const lastNames = ["Lee", "Rivera", "Nair", "Kim", "Diaz", "Chen", "Brooks", "Okafor"];
// Unique fake names. Nine first names and eight last names give 72 pairs.
const people = Array.from(
  { length: 72 },
  (_, n) => `${firstNames[n % firstNames.length]} ${lastNames[n % lastNames.length]}`,
);

function buildCompRecords(): RelationRecord[] {
  const records: RelationRecord[] = [];
  const personRecords = new Map<string, RelationRecord>();
  let personCursor = 0;

  records.push({
    id: "structure",
    type: "Comp structure",
    title: "Acme compensation structure",
    subtitle: "Effective Jan 1, 2026",
    fields: [
      { id: "families", label: "Job families", value: String(families.length) },
      { id: "currency", label: "Currency", value: "USD, annual" },
    ],
    relations: [{ name: "Job families", recordIds: families.map((family) => family.id) }],
  });

  for (const family of families) {
    const levelIds = family.levels.map((level) => `level-${slug(level.code)}`);
    const titleIds = family.levels.flatMap((level) =>
      level.titles.map((title) => `title-${slug(title)}`),
    );
    records.push({
      id: family.id,
      type: "Job family",
      title: family.label,
      subtitle: family.code,
      fields: [
        { id: "code", label: "Code", value: family.code },
        { id: "commissioned", label: "Commissioned", value: family.commissioned ? "Yes" : "No" },
        { id: "levels", label: "Levels", value: String(family.levels.length) },
        { id: "titles", label: "Titles", value: String(titleIds.length) },
      ],
      relations: [
        { name: "Levels", recordIds: levelIds },
        { name: "Titles", recordIds: titleIds },
      ],
    });

    for (const level of family.levels) {
      const levelId = `level-${slug(level.code)}`;
      const bandId = `band-${slug(level.code)}`;
      const titleIdsForLevel = level.titles.map((title) => `title-${slug(title)}`);
      records.push({
        id: levelId,
        type: "Level",
        title: `${level.label} (${level.code})`,
        subtitle: `${family.label}, rank ${level.rank / 1000}`,
        fields: [
          { id: "code", label: "Level code", value: level.code },
          { id: "rank", label: "Rank", value: String(level.rank / 1000) },
          { id: "target", label: "Base target", value: money(level.base[1]) },
        ],
        relations: [
          { name: "Job family", recordIds: [family.id] },
          { name: "Pay band", recordIds: [bandId] },
          { name: "Titles", recordIds: titleIdsForLevel },
        ],
      });
      const [low, target, high] = level.base;
      records.push({
        id: bandId,
        type: "Pay band",
        title: `${level.code} base band`,
        subtitle: `${money(low)} to ${money(high)}`,
        fields: [
          { id: "low", label: "Low", value: money(low) },
          { id: "target", label: "Target", value: money(target) },
          { id: "high", label: "High", value: money(high) },
          {
            id: "spread",
            label: "Range spread",
            value: `${Math.round(((high - low) / low) * 100)}%`,
          },
          { id: "period", label: "Period", value: "Annual, USD" },
        ],
        relations: [{ name: "Levels", recordIds: [levelId] }],
      });

      for (const title of level.titles) {
        const holders = [0, 1].map(() => people[personCursor++] as string);
        const personIds = holders.map((name) => `person-${slug(name)}`);
        records.push({
          id: `title-${slug(title)}`,
          type: "Title",
          title,
          subtitle: `${family.label}, ${level.code}`,
          fields: [
            { id: "employees", label: "Employees", value: String(holders.length) },
            { id: "positions", label: "Open positions", value: "1" },
            { id: "avg", label: "Average base", value: money(level.base[1] - 4_000) },
          ],
          relations: [
            { name: "Level", recordIds: [levelId] },
            { name: "Job family", recordIds: [family.id] },
            { name: "People", recordIds: personIds },
          ],
        });
        holders.forEach((name, n) => {
          const id = personIds[n] as string;
          const person: RelationRecord = {
            id,
            type: "Person",
            title: name,
            subtitle: title,
            fields: [
              {
                id: "base",
                label: "Base salary",
                value: money(level.base[1] + (n === 0 ? 3_000 : -6_000)),
              },
              { id: "compa", label: "Compa-ratio", value: n === 0 ? "1.02" : "0.96" },
              { id: "location", label: "Location", value: n === 0 ? "Remote, US" : "Austin, TX" },
            ],
            relations: [{ name: "Titles", recordIds: [`title-${slug(title)}`] }],
          };
          personRecords.set(id, person);
        });
      }
    }
  }
  return [...records, ...personRecords.values()];
}

const compRecords = buildCompRecords();

function CompStructure() {
  const [path, setPath] = useState([
    "structure",
    "family-eng",
    "level-ic3",
    "title-senior-software-engineer",
  ]);
  return (
    <div className="mx-auto grid max-w-[1200px] gap-[var(--space-3)]">
      <RelationNavigator
        ariaLabel="Compensation structure"
        records={compRecords}
        rootId="structure"
        path={path}
        onPathChange={setPath}
        renderActions={(record) =>
          record.type === "Level" || record.type === "Pay band" ? (
            <Button size="xs">Edit</Button>
          ) : null
        }
      />
    </div>
  );
}

export const CompensationStructure: Story = {
  name: "Recipe: Compensation structure",
  render: () => <CompStructure />,
};
