// DAG (flowchart) layout stories — a dependency graph with fan-out and fan-in
// rendered in all three directions on OrgChartCanvas.

import { useMemo } from "react";

import type { Meta, StoryObj } from "@storybook/react-vite";

import { OrgChartCanvas, type ChartRenderNodeFn, type OrgChartData } from "./canvas";
import type { OrgChartLayoutDirection, OrgChartNode } from "./layout";
import { NodeCard, type NodeCardLabel } from "./node-card";

const NODE_SIZE = { width: 208, height: 56 };

const LABELS: Record<string, NodeCardLabel> = {
  intake: { primary: "Request Intake", caption: "Start" },
  legal: { primary: "Legal Review", caption: "Compliance" },
  security: { primary: "Security Review", caption: "InfoSec" },
  finance: { primary: "Finance Sign-off", caption: "Budget" },
  approval: { primary: "VP Approval", caption: "Gate" },
  launch: { primary: "Release Launch", caption: "Outcome" },
};

function makeDagNode(id: string, sortKey: string): OrgChartNode {
  return {
    id,
    sortKey,
    name: LABELS[id]!.primary,
    nodeKind: "subject",
    fieldValues: {},
  };
}

const DAG_DATA: OrgChartData = {
  key: "release-pipeline-dag",
  label: "Release pipeline",
  nodes: [
    makeDagNode("intake", "0"),
    makeDagNode("legal", "1"),
    makeDagNode("security", "2"),
    makeDagNode("finance", "3"),
    makeDagNode("approval", "4"),
    makeDagNode("launch", "5"),
  ],
  links: [
    { from: "intake", to: "legal" },
    { from: "intake", to: "security" },
    { from: "intake", to: "finance" },
    { from: "legal", to: "approval" },
    { from: "security", to: "approval" },
    { from: "approval", to: "launch" },
    { from: "finance", to: "launch" },
  ],
};

const renderNode: ChartRenderNodeFn = (layoutNode) => (
  <NodeCard
    label={LABELS[layoutNode.id]!}
    state={layoutNode.id === "launch" ? "current" : "default"}
  />
);

function DagHarness({ direction }: { direction: OrgChartLayoutDirection }) {
  const emptyFields = useMemo(() => [], []);
  return (
    <div
      style={{
        width: 960,
        height: 520,
        display: "flex",
        border: "1px solid var(--color-border-subtle)",
        fontFamily: "var(--font-sans)",
      }}
    >
      <OrgChartCanvas
        data={DAG_DATA}
        layoutMode="dag"
        collapsibleDepth={Infinity}
        direction={direction}
        nodeSize={NODE_SIZE}
        renderNode={renderNode}
        visibleFields={emptyFields}
        asOfDate=""
        filterActive={false}
        showSlots={false}
        onNodeActivate={() => {}}
      />
    </div>
  );
}

const meta = {
  title: "Org Chart / DAG Flowchart",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const LeftToRight: Story = {
  render: () => <DagHarness direction="left-to-right" />,
};

export const TopToBottom: Story = {
  render: () => <DagHarness direction="top-to-bottom" />,
};

export const RightToLeft: Story = {
  render: () => <DagHarness direction="right-to-left" />,
};
