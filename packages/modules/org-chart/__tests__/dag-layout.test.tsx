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

function sampleSvgPath(path: string, stepsPerSegment = 24): Array<{ x: number; y: number }> {
  const tokens = path.trim().split(/\s+/);
  const points: Array<{ x: number; y: number }> = [];
  let i = 0;
  let cx = 0;
  let cy = 0;
  while (i < tokens.length) {
    const cmd = tokens[i]!;
    i += 1;
    if (cmd === "M") {
      cx = Number(tokens[i++]);
      cy = Number(tokens[i++]);
      points.push({ x: cx, y: cy });
    } else if (cmd === "L") {
      const tx = Number(tokens[i++]);
      const ty = Number(tokens[i++]);
      for (let s = 1; s <= stepsPerSegment; s += 1) {
        const t = s / stepsPerSegment;
        points.push({ x: cx + (tx - cx) * t, y: cy + (ty - cy) * t });
      }
      cx = tx;
      cy = ty;
    } else if (cmd === "C") {
      const c1x = Number(tokens[i++]);
      const c1y = Number(tokens[i++]);
      const c2x = Number(tokens[i++]);
      const c2y = Number(tokens[i++]);
      const tx = Number(tokens[i++]);
      const ty = Number(tokens[i++]);
      for (let s = 1; s <= stepsPerSegment; s += 1) {
        const t = s / stepsPerSegment;
        const u = 1 - t;
        const x = u * u * u * cx + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * tx;
        const y = u * u * u * cy + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ty;
        points.push({ x, y });
      }
      cx = tx;
      cy = ty;
    }
  }
  return points;
}

function strictlyInside(
  point: { x: number; y: number },
  box: { x: number; y: number; width: number; height: number },
): boolean {
  const eps = 0.5;
  return (
    point.x > box.x + eps &&
    point.x < box.x + box.width - eps &&
    point.y > box.y + eps &&
    point.y < box.y + box.height - eps
  );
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

  it.each<OrgChartLayoutDirection>(["top-to-bottom", "left-to-right", "right-to-left"])(
    "routes multi-layer edges around intermediate cards without clipping (%s)",
    (direction) => {
      // 1. PIPELINE_NODES with story card size (finance -> launch skips layer 3 where approval sits).
      const pipeline = computeOrgChartLayout(
        PIPELINE_NODES,
        PIPELINE_LINKS,
        new Set<string>(),
        undefined,
        undefined,
        false,
        false,
        false,
        undefined,
        {
          layoutMode: "dag",
          direction,
          collapsibleDepth: Infinity,
          nodeSize: { width: 208, height: 56 },
        },
      );
      for (const edge of pipeline.edges) {
        const samples = sampleSvgPath(edge.path);
        for (const node of pipeline.nodes) {
          if (node.id === edge.source || node.id === edge.target) continue;
          for (const pt of samples) {
            expect(
              strictlyInside(pt, node),
              `edge ${edge.id} clipped node ${node.id} at (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`,
            ).toBe(false);
          }
        }
      }

      // 2. Collinear transitive skip-edge: A -> B, B -> C, A -> C (A -> C must route clear of B).
      const chainNodes = [makeNode("a", "A"), makeNode("b", "B"), makeNode("c", "C")];
      const chainLinks: OrgChartLink[] = [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
        { from: "a", to: "c" },
      ];
      const chain = computeOrgChartLayout(
        chainNodes,
        chainLinks,
        new Set<string>(),
        undefined,
        undefined,
        false,
        false,
        false,
        undefined,
        { layoutMode: "dag", direction, collapsibleDepth: Infinity },
      );
      expect(chain.edges.length).toBe(3);
      for (const edge of chain.edges) {
        const samples = sampleSvgPath(edge.path);
        for (const node of chain.nodes) {
          if (node.id === edge.source || node.id === edge.target) continue;
          for (const pt of samples) {
            expect(
              strictlyInside(pt, node),
              `chain edge ${edge.id} clipped node ${node.id} at (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`,
            ).toBe(false);
          }
        }
      }
    },
  );

  it("clears taller sibling cards when a shorter card in the same layer connects across", () => {
    const mixedNodes: OrgChartNode[] = [
      { ...makeNode("vroot", "Virtual Root"), isVirtualRoot: true },
      makeNode("tall", "Tall Sibling"),
      makeNode("child", "Target Child"),
    ];
    const mixedLinks: OrgChartLink[] = [
      { from: "vroot", to: "child" },
      { from: "tall", to: "child" },
    ];
    const result = computeOrgChartLayout(
      mixedNodes,
      mixedLinks,
      new Set<string>(),
      undefined,
      undefined,
      false,
      true,
      false,
      undefined,
      { layoutMode: "dag", direction: "top-to-bottom", collapsibleDepth: Infinity },
    );

    for (const edge of result.edges) {
      const samples = sampleSvgPath(edge.path);
      for (const node of result.nodes) {
        if (node.id === edge.source || node.id === edge.target) continue;
        for (const pt of samples) {
          expect(
            strictlyInside(pt, node),
            `mixed-height edge ${edge.id} clipped sibling ${node.id} at (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`,
          ).toBe(false);
        }
      }
    }
  });

  it("preserves distinct links when node IDs contain NUL characters", () => {
    const nulNodes = [
      makeNode("a", "A"),
      makeNode("b\0c", "BC"),
      makeNode("a\0b", "AB"),
      makeNode("c", "C"),
    ];
    const nulLinks: OrgChartLink[] = [
      { from: "a", to: "b\0c" },
      { from: "a\0b", to: "c" },
    ];
    const result = computeOrgChartLayout(
      nulNodes,
      nulLinks,
      new Set<string>(),
      undefined,
      undefined,
      false,
      false,
      false,
      undefined,
      { layoutMode: "dag", collapsibleDepth: Infinity },
    );

    expect(result.edges.length).toBe(2);
  });
});
