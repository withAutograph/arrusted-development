// DAG (flowchart) layout regression tests for OrgChartCanvas & computeOrgChartLayout.

import { render } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";

import { OrgChartCanvas } from "../canvas";
import {
  computeOrgChartLayout,
  type OrgChartLayoutDirection,
  type OrgChartLink,
  type OrgChartNode,
} from "../layout";

function makeNode(id: string, name: string): OrgChartNode {
  return {
    id,
    name,
    nodeKind: "subject",
    fieldValues: {},
  };
}

// Diamond with fan-out and fan-in:
//   intake -> { legal, security } -> approval -> launch
//   intake -> finance -> launch
const PIPELINE_NODES: OrgChartNode[] = [
  makeNode("intake", "Intake"),
  makeNode("legal", "Legal Review"),
  makeNode("security", "Security Review"),
  makeNode("finance", "Finance Sign-off"),
  makeNode("approval", "VP Approval"),
  makeNode("launch", "Launch"),
];

const PIPELINE_LINKS: OrgChartLink[] = [
  { from: "intake", to: "legal" },
  { from: "intake", to: "security" },
  { from: "intake", to: "finance" },
  { from: "legal", to: "approval" },
  { from: "security", to: "approval" },
  { from: "approval", to: "launch" },
  { from: "finance", to: "launch" },
];

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

describe("computeOrgChartLayout (DAG mode)", () => {
  it("renders a multi-parent node once with every incoming connector drawn", () => {
    const result = computeOrgChartLayout(
      PIPELINE_NODES,
      PIPELINE_LINKS,
      new Set<string>(),
      undefined,
      undefined,
      false,
      false,
      false,
      undefined,
      { layoutMode: "dag", collapsibleDepth: Infinity },
    );

    expect(result.nodes.length).toBe(6);
    expect(result.edges.length).toBe(7);

    const approvalEdges = result.edges.filter((edge) => edge.target === "approval");
    expect(approvalEdges.map((edge) => edge.source).sort()).toEqual(["legal", "security"]);

    const launchEdges = result.edges.filter((edge) => edge.target === "launch");
    expect(launchEdges.map((edge) => edge.source).sort()).toEqual(["approval", "finance"]);

    expect(result.parentsMap.get("approval")).toEqual(["legal", "security"]);
    expect(result.parentsMap.get("launch")).toEqual(["finance", "approval"]);
  });

  it("places each node one layer past its furthest parent (longest-path layering)", () => {
    const result = computeOrgChartLayout(
      PIPELINE_NODES,
      PIPELINE_LINKS,
      new Set<string>(),
      undefined,
      undefined,
      false,
      false,
      false,
      undefined,
      { layoutMode: "dag", collapsibleDepth: Infinity },
    );

    const byId = new Map(result.nodes.map((node) => [node.id, node]));
    // Layer is 1-based (`depth + 1`):
    // intake = 1, legal/security/finance = 2, approval = 3, launch = 4 (past approval, even though finance is at 2).
    expect(byId.get("intake")!.data.layer).toBe(1);
    expect(byId.get("legal")!.data.layer).toBe(2);
    expect(byId.get("security")!.data.layer).toBe(2);
    expect(byId.get("finance")!.data.layer).toBe(2);
    expect(byId.get("approval")!.data.layer).toBe(3);
    expect(byId.get("launch")!.data.layer).toBe(4);
  });

  it.each<OrgChartLayoutDirection>(["top-to-bottom", "left-to-right", "right-to-left"])(
    "produces non-overlapping, non-negative coordinates in %s direction",
    (direction) => {
      const result = computeOrgChartLayout(
        PIPELINE_NODES,
        PIPELINE_LINKS,
        new Set<string>(),
        undefined,
        undefined,
        false,
        false,
        false,
        undefined,
        { layoutMode: "dag", direction, collapsibleDepth: Infinity },
      );

      expect(result.nodes.length).toBe(6);
      for (const node of result.nodes) {
        expect(node.x).toBeGreaterThanOrEqual(0);
        expect(node.y).toBeGreaterThanOrEqual(0);
      }

      for (let i = 0; i < result.nodes.length; i += 1) {
        for (let j = i + 1; j < result.nodes.length; j += 1) {
          expect(boxesOverlap(result.nodes[i]!, result.nodes[j]!)).toBe(false);
        }
      }

      const byId = new Map(result.nodes.map((node) => [node.id, node]));
      const intake = byId.get("intake")!;
      const approval = byId.get("approval")!;
      const launch = byId.get("launch")!;
      if (direction === "top-to-bottom") {
        expect(intake.y).toBeLessThan(approval.y);
        expect(approval.y).toBeLessThan(launch.y);
      } else if (direction === "left-to-right") {
        expect(intake.x).toBeLessThan(approval.x);
        expect(approval.x).toBeLessThan(launch.x);
      } else {
        expect(intake.x).toBeGreaterThan(approval.x);
        expect(approval.x).toBeGreaterThan(launch.x);
      }
    },
  );

  it("deduplicates identical links", () => {
    const result = computeOrgChartLayout(
      [makeNode("a", "A"), makeNode("b", "B")],
      [
        { from: "a", to: "b" },
        { from: "a", to: "b" },
      ],
      new Set<string>(),
      undefined,
      undefined,
      false,
      false,
      false,
      undefined,
      { layoutMode: "dag", collapsibleDepth: Infinity },
    );

    expect(result.edges.length).toBe(1);
    expect(result.parentsMap.get("b")).toEqual(["a"]);
  });

  it("throws a clear error on cycles instead of hanging", () => {
    const nodes = [makeNode("a", "A"), makeNode("b", "B"), makeNode("c", "C")];
    const cyclicLinks: OrgChartLink[] = [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
      { from: "c", to: "a" },
    ];

    expect(() =>
      computeOrgChartLayout(
        nodes,
        cyclicLinks,
        new Set<string>(),
        undefined,
        undefined,
        false,
        false,
        false,
        undefined,
        { layoutMode: "dag" },
      ),
    ).toThrow(/cycle.*a, b, c/i);

    // Self-loop is also caught.
    expect(() =>
      computeOrgChartLayout(
        [makeNode("solo", "Solo")],
        [{ from: "solo", to: "solo" }],
        new Set<string>(),
        undefined,
        undefined,
        false,
        false,
        false,
        undefined,
        { layoutMode: "dag" },
      ),
    ).toThrow(/cycle.*solo/i);
  });

  it("keeps a shared child visible when one parent collapses and another stays expanded", () => {
    // Only `legal` is expanded; `security` is collapsed. `approval` stays visible via `legal`.
    const partial = computeOrgChartLayout(
      PIPELINE_NODES,
      PIPELINE_LINKS,
      new Set(["legal"]),
      undefined,
      undefined,
      false,
      false,
      false,
      undefined,
      { layoutMode: "dag", collapsibleDepth: 1 },
    );

    const partialIds = new Set(partial.nodes.map((n) => n.id));
    expect(partialIds.has("approval")).toBe(true);
    expect(partialIds.has("launch")).toBe(false);
    // Only the expanded parent's edge into `approval` is drawn.
    expect(partial.edges.filter((e) => e.target === "approval").map((e) => e.source)).toEqual([
      "legal",
    ]);

    // When neither `legal` nor `security` is expanded, `approval` hides.
    const collapsed = computeOrgChartLayout(
      PIPELINE_NODES,
      PIPELINE_LINKS,
      new Set<string>(),
      undefined,
      undefined,
      false,
      false,
      false,
      undefined,
      { layoutMode: "dag", collapsibleDepth: 1 },
    );
    const collapsedIds = new Set(collapsed.nodes.map((n) => n.id));
    expect(collapsedIds.has("approval")).toBe(false);
    expect(collapsedIds.has("launch")).toBe(false);
  });

  it("expands all ancestors along every path when focusNodeIds targets a multi-parent sink", () => {
    const { getByText } = render(
      <OrgChartCanvas
        data={{ key: "pipeline", label: "Pipeline", nodes: PIPELINE_NODES, links: PIPELINE_LINKS }}
        onNodeActivate={() => {}}
        renderNode={(node) => <div>{node.data.name}</div>}
        visibleFields={[]}
        asOfDate="2025-01-01"
        filterActive={false}
        showSlots={false}
        layoutMode="dag"
        collapsibleDepth={1}
        focusNodeIds={["launch"]}
      />,
    );

    // Every ancestor on both paths (`legal`, `security`, `approval`, `finance`, `intake`) and `launch` render.
    expect(getByText("Intake")).toBeTruthy();
    expect(getByText("Legal Review")).toBeTruthy();
    expect(getByText("Security Review")).toBeTruthy();
    expect(getByText("Finance Sign-off")).toBeTruthy();
    expect(getByText("VP Approval")).toBeTruthy();
    expect(getByText("Launch")).toBeTruthy();
  });
});
