// Layered DAG (flowchart) layout for OrgChartCanvas.
//
// Zero-dependency Sugiyama-style pass:
//   1. Deduplicate nodes/links and build multi-parent adjacency
//   2. Kahn's topological sort (throws a clear error on cycles)
//   3. Longest-path layering so every edge flows forward along `direction`
//   4. DAG-aware visibility (a node stays visible if any expanded visible parent reaches it)
//   5. Insert virtual dummy waypoints for edges spanning >1 layer so every edge
//      connects strictly adjacent layers and routes through a dedicated clear lane
//   6. Alternating barycenter sweeps to reduce edge crossings within layers
//   7. Centered non-overlapping box + waypoint placement and multi-segment routing

import {
  buildCubicSegment,
  type OrgChartLayoutDirection,
  type OrgChartLink,
  type OrgChartNode,
} from "./layout";

export type DagAxisSpacing = {
  mainGap: number;
  crossGap: number;
};

export type DagLayoutBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DagLayoutComputation = {
  parentMap: Map<string, string>;
  parentsMap: Map<string, string[]>;
  childrenMap: Map<string, string[]>;
  depths: Map<string, number>;
  descendantCounts: Map<string, number>;
  visibleNodes: OrgChartNode[];
  visibleLinks: OrgChartLink[];
  layoutBoxes: Map<string, DagLayoutBox>;
  /** Custom SVG paths (multi-layer routes or mixed-height source-layer clearance), keyed by from -> to. */
  edgePaths: Map<string, Map<string, string>>;
};

export type ComputeDagLayoutInput = {
  nodes: OrgChartNode[];
  links: OrgChartLink[];
  expandedNodes: Set<string>;
  collapsibleDepth: number;
  direction: OrgChartLayoutDirection;
  isVertical: boolean;
  spacing: DagAxisSpacing;
  nodeWidth: number;
  heightOf: (node: OrgChartNode) => number;
  mainSizeOf: (node: OrgChartNode) => number;
  crossSizeOf: (node: OrgChartNode) => number;
  getStableNodeLabel: (node: OrgChartNode | undefined) => string;
};

const BARYCENTER_PASSES = 4;
const DUMMY_LANE_CROSS = 24;

type DummyWaypoint = {
  crossCenter: number;
  mainStart: number;
  mainEnd: number;
};

function buildRoutedDagPath(
  source: DagLayoutBox,
  target: DagLayoutBox,
  sourceLayerExit: number | null,
  waypoints: DummyWaypoint[],
  direction: OrgChartLayoutDirection,
): string {
  if (direction === "top-to-bottom") {
    const sx = source.x + source.width / 2;
    const sy = source.y + source.height;
    const tx = target.x + target.width / 2;
    const ty = target.y;

    const parts: string[] = [`M ${sx} ${sy}`];
    let prevX = sx;
    let prevY = sy;
    // If the source card is shorter than a taller sibling in the same layer,
    // exit straight past the source layer before curving across.
    if (sourceLayerExit != null && sourceLayerExit > prevY + 0.5) {
      parts.push(`L ${prevX} ${sourceLayerExit}`);
      prevY = sourceLayerExit;
    }
    for (const wp of waypoints) {
      parts.push(buildCubicSegment(prevX, prevY, wp.crossCenter, wp.mainStart, direction));
      parts.push(`L ${wp.crossCenter} ${wp.mainEnd}`);
      prevX = wp.crossCenter;
      prevY = wp.mainEnd;
    }
    parts.push(buildCubicSegment(prevX, prevY, tx, ty, direction));
    return parts.join(" ");
  }

  const sx = direction === "left-to-right" ? source.x + source.width : source.x;
  const sy = source.y + source.height / 2;
  const tx = direction === "left-to-right" ? target.x : target.x + target.width;
  const ty = target.y + target.height / 2;

  const parts: string[] = [`M ${sx} ${sy}`];
  let prevX = sx;
  let prevY = sy;
  if (
    sourceLayerExit != null &&
    (direction === "left-to-right" ? sourceLayerExit > prevX + 0.5 : sourceLayerExit < prevX - 0.5)
  ) {
    parts.push(`L ${sourceLayerExit} ${prevY}`);
    prevX = sourceLayerExit;
  }
  for (const wp of waypoints) {
    parts.push(buildCubicSegment(prevX, prevY, wp.mainStart, wp.crossCenter, direction));
    parts.push(`L ${wp.mainEnd} ${wp.crossCenter}`);
    prevX = wp.mainEnd;
    prevY = wp.crossCenter;
  }
  parts.push(buildCubicSegment(prevX, prevY, tx, ty, direction));
  return parts.join(" ");
}

export function computeDagLayout(input: ComputeDagLayoutInput): DagLayoutComputation {
  const {
    nodes,
    links,
    expandedNodes,
    collapsibleDepth,
    direction,
    isVertical,
    spacing,
    nodeWidth,
    heightOf,
    mainSizeOf,
    crossSizeOf,
    getStableNodeLabel,
  } = input;

  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const uniqueNodes = Array.from(nodeMap.values());

  const compareIds = (a: string, b: string) => {
    const nodeA = nodeMap.get(a);
    const nodeB = nodeMap.get(b);
    const labelA = nodeA ? getStableNodeLabel(nodeA) : a;
    const labelB = nodeB ? getStableNodeLabel(nodeB) : b;
    return labelA.localeCompare(labelB, undefined, { numeric: true, sensitivity: "base" });
  };

  const childrenMap = new Map<string, string[]>();
  const parentsMap = new Map<string, string[]>();
  const parentMap = new Map<string, string>();
  const dedupedLinks: OrgChartLink[] = [];
  const seenTargetsBySource = new Map<string, Set<string>>();

  for (const link of links) {
    if (!nodeMap.has(link.from) || !nodeMap.has(link.to)) {
      continue;
    }
    let seenTargets = seenTargetsBySource.get(link.from);
    if (!seenTargets) {
      seenTargets = new Set<string>();
      seenTargetsBySource.set(link.from, seenTargets);
    }
    if (seenTargets.has(link.to)) {
      continue;
    }
    seenTargets.add(link.to);
    dedupedLinks.push(link);

    const children = childrenMap.get(link.from);
    if (children) {
      children.push(link.to);
    } else {
      childrenMap.set(link.from, [link.to]);
    }

    const parents = parentsMap.get(link.to);
    if (parents) {
      parents.push(link.from);
    } else {
      parentsMap.set(link.to, [link.from]);
    }
  }

  for (const list of childrenMap.values()) {
    list.sort(compareIds);
  }
  for (const [childId, list] of parentsMap.entries()) {
    list.sort(compareIds);
    if (list.length > 0) {
      parentMap.set(childId, list[0]!);
    }
  }

  // Kahn's topological sort — detects cycles deterministically.
  const inDegree = new Map<string, number>();
  for (const node of uniqueNodes) {
    inDegree.set(node.id, parentsMap.get(node.id)?.length ?? 0);
  }

  const queue: string[] = uniqueNodes
    .filter((node) => (inDegree.get(node.id) ?? 0) === 0)
    .map((node) => node.id)
    .sort(compareIds);

  const topoOrder: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const id = queue[head]!;
    head += 1;
    topoOrder.push(id);

    for (const childId of childrenMap.get(id) ?? []) {
      const nextDegree = (inDegree.get(childId) ?? 0) - 1;
      inDegree.set(childId, nextDegree);
      if (nextDegree === 0) {
        queue.push(childId);
      }
    }
  }

  if (topoOrder.length < uniqueNodes.length) {
    const remaining = uniqueNodes
      .filter((node) => (inDegree.get(node.id) ?? 0) > 0)
      .map((node) => node.id)
      .sort();
    throw new Error(
      `OrgChart DAG layout does not support cycles (involved nodes: ${remaining.join(", ")})`,
    );
  }

  // Longest-path layer assignment: each node sits one layer past its furthest parent.
  const depths = new Map<string, number>();
  for (const id of topoOrder) {
    const parents = parentsMap.get(id);
    if (!parents || parents.length === 0) {
      depths.set(id, 0);
    } else {
      let maxParentDepth = 0;
      for (const parentId of parents) {
        const parentDepth = depths.get(parentId) ?? 0;
        if (parentDepth > maxParentDepth) {
          maxParentDepth = parentDepth;
        }
      }
      depths.set(id, maxParentDepth + 1);
    }
  }

  // Reachable countable descendants (deduplicated across diamond paths, bottom-up in reverse topo order).
  const reachableMemo = new Map<string, Set<string>>();
  for (let i = topoOrder.length - 1; i >= 0; i -= 1) {
    const id = topoOrder[i]!;
    const set = new Set<string>();
    for (const childId of childrenMap.get(id) ?? []) {
      const kind = nodeMap.get(childId)?.nodeKind;
      if (kind === "subject" || kind === "vacant") {
        set.add(childId);
      }
      const childDesc = reachableMemo.get(childId);
      if (childDesc) {
        for (const desc of childDesc) {
          set.add(desc);
        }
      }
    }
    reachableMemo.set(id, set);
  }
  const descendantCounts = new Map<string, number>();
  for (const id of topoOrder) {
    descendantCounts.set(id, reachableMemo.get(id)?.size ?? 0);
  }

  // DAG visibility: roots are always visible; a non-root stays visible while
  // at least one visible parent is expanded (or sits above `collapsibleDepth`).
  const isParentExpanded = (parentId: string): boolean =>
    (depths.get(parentId) ?? 0) < collapsibleDepth || expandedNodes.has(parentId);

  const visibleNodeIds = new Set<string>();
  for (const id of topoOrder) {
    const parents = parentsMap.get(id);
    if (!parents || parents.length === 0) {
      visibleNodeIds.add(id);
      continue;
    }
    if (parents.some((parentId) => visibleNodeIds.has(parentId) && isParentExpanded(parentId))) {
      visibleNodeIds.add(id);
    }
  }

  const visibleNodes = uniqueNodes.filter((node) => visibleNodeIds.has(node.id));
  const visibleNodeMap = new Map(visibleNodes.map((node) => [node.id, node]));
  const visibleLinks = dedupedLinks.filter(
    (link) =>
      visibleNodeIds.has(link.from) && visibleNodeIds.has(link.to) && isParentExpanded(link.from),
  );

  // Group visible real nodes by layer.
  const layerMap = new Map<number, string[]>();
  for (const node of visibleNodes) {
    const layer = depths.get(node.id) ?? 0;
    const bucket = layerMap.get(layer);
    if (bucket) bucket.push(node.id);
    else layerMap.set(layer, [node.id]);
  }

  // Insert virtual dummy waypoints for visible links that span >1 layer so
  // every edge connects strictly adjacent layers and routes cleanly around cards.
  const dummyById = new Map<string, DummyWaypoint>();
  const dummyChains = new Map<string, Map<string, DummyWaypoint[]>>();
  const adjParentsMap = new Map<string, string[]>();
  const adjChildrenMap = new Map<string, string[]>();
  let dummySeq = 0;

  const allocateDummyId = (): string => {
    while (true) {
      const candidate = `__dag_wp_${dummySeq++}__`;
      if (!nodeMap.has(candidate) && !dummyById.has(candidate)) {
        return candidate;
      }
    }
  };

  const addAdj = (from: string, to: string) => {
    const p = adjParentsMap.get(to);
    if (p) p.push(from);
    else adjParentsMap.set(to, [from]);

    const c = adjChildrenMap.get(from);
    if (c) c.push(to);
    else adjChildrenMap.set(from, [to]);
  };

  for (const link of visibleLinks) {
    const fromLayer = depths.get(link.from) ?? 0;
    const toLayer = depths.get(link.to) ?? 0;
    if (toLayer - fromLayer <= 1) {
      addAdj(link.from, link.to);
      continue;
    }

    const chain: DummyWaypoint[] = [];
    let prevId = link.from;
    for (let layer = fromLayer + 1; layer < toLayer; layer += 1) {
      const dummyId = allocateDummyId();
      const wp: DummyWaypoint = { crossCenter: 0, mainStart: 0, mainEnd: 0 };
      dummyById.set(dummyId, wp);
      chain.push(wp);
      const bucket = layerMap.get(layer);
      if (bucket) bucket.push(dummyId);
      else layerMap.set(layer, [dummyId]);
      addAdj(prevId, dummyId);
      prevId = dummyId;
    }
    addAdj(prevId, link.to);

    let byTarget = dummyChains.get(link.from);
    if (!byTarget) {
      byTarget = new Map<string, DummyWaypoint[]>();
      dummyChains.set(link.from, byTarget);
    }
    byTarget.set(link.to, chain);
  }

  const sortedLayers = Array.from(layerMap.keys()).sort((a, b) => a - b);
  for (const layer of sortedLayers) {
    layerMap.get(layer)!.sort(compareIds);
  }

  // Alternating top-down / bottom-up barycenter sweeps across strictly adjacent layers.
  const orderIndex = new Map<string, number>();
  for (const layer of sortedLayers) {
    const ids = layerMap.get(layer)!;
    for (let i = 0; i < ids.length; i += 1) {
      orderIndex.set(ids[i]!, i);
    }
  }

  const sortLayerByNeighbors = (layer: number, neighborMap: Map<string, string[]>) => {
    const ids = layerMap.get(layer)!;
    const scores = new Map<string, number>();
    for (const id of ids) {
      const neighbors = neighborMap.get(id);
      if (!neighbors || neighbors.length === 0) {
        scores.set(id, orderIndex.get(id) ?? 0);
        continue;
      }
      let sum = 0;
      for (const n of neighbors) {
        sum += orderIndex.get(n) ?? 0;
      }
      scores.set(id, sum / neighbors.length);
    }
    ids.sort((a, b) => {
      const diff = (scores.get(a) ?? 0) - (scores.get(b) ?? 0);
      if (Math.abs(diff) > 1e-6) return diff;
      return compareIds(a, b);
    });
    for (let i = 0; i < ids.length; i += 1) {
      orderIndex.set(ids[i]!, i);
    }
  };

  for (let pass = 0; pass < BARYCENTER_PASSES; pass += 1) {
    for (let i = 1; i < sortedLayers.length; i += 1) {
      sortLayerByNeighbors(sortedLayers[i]!, adjParentsMap);
    }
    for (let i = sortedLayers.length - 2; i >= 0; i -= 1) {
      sortLayerByNeighbors(sortedLayers[i]!, adjChildrenMap);
    }
  }

  // Main-axis coordinates per layer.
  const depthMain = new Map<number, number>();
  const depthMainSize = new Map<number, number>();
  let cursorMain = 0;
  for (const layer of sortedLayers) {
    depthMain.set(layer, cursorMain);
    let maxMain = 0;
    for (const id of layerMap.get(layer)!) {
      if (dummyById.has(id)) continue;
      const node = visibleNodeMap.get(id);
      if (!node) continue;
      const size = mainSizeOf(node);
      if (size > maxMain) maxMain = size;
    }
    depthMainSize.set(layer, maxMain);
    cursorMain += maxMain + spacing.mainGap;
  }

  // Cross-axis coordinates: pack real cards and dummy lanes with `spacing.crossGap`
  // and center every layer against the widest layer so fan-out and fan-in stay balanced.
  const itemCrossSize = (id: string): number => {
    if (dummyById.has(id)) return DUMMY_LANE_CROSS;
    const node = visibleNodeMap.get(id);
    return node ? crossSizeOf(node) : DUMMY_LANE_CROSS;
  };

  const layerSpan = new Map<number, number>();
  let maxCrossSpan = 0;
  for (const layer of sortedLayers) {
    const ids = layerMap.get(layer)!;
    let span = 0;
    for (let i = 0; i < ids.length; i += 1) {
      span += itemCrossSize(ids[i]!);
      if (i < ids.length - 1) span += spacing.crossGap;
    }
    layerSpan.set(layer, span);
    if (span > maxCrossSpan) maxCrossSpan = span;
  }

  const layoutBoxes = new Map<string, DagLayoutBox>();
  for (const layer of sortedLayers) {
    const ids = layerMap.get(layer)!;
    const main = depthMain.get(layer) ?? 0;
    const layerMainLen = depthMainSize.get(layer) ?? 0;
    let crossCursor = (maxCrossSpan - (layerSpan.get(layer) ?? 0)) / 2;
    for (const id of ids) {
      const crossSize = itemCrossSize(id);
      const wp = dummyById.get(id);
      if (wp) {
        wp.crossCenter = crossCursor + crossSize / 2;
        wp.mainStart = main;
        wp.mainEnd = main + layerMainLen;
      } else {
        const node = visibleNodeMap.get(id);
        if (node) {
          const height = heightOf(node);
          layoutBoxes.set(
            id,
            isVertical
              ? { x: crossCursor, y: main, width: nodeWidth, height }
              : { x: main, y: crossCursor, width: nodeWidth, height },
          );
        }
      }
      crossCursor += crossSize + spacing.crossGap;
    }
  }

  // Track each layer's main-axis exit boundary so connectors from shorter cards
  // clear taller siblings in the same layer before curving.
  const layerExit = new Map<number, number>();
  const mainExtent = Math.max(cursorMain - spacing.mainGap, 0);
  for (const layer of sortedLayers) {
    const exitPos = (depthMain.get(layer) ?? 0) + (depthMainSize.get(layer) ?? 0);
    layerExit.set(layer, direction === "right-to-left" ? mainExtent - exitPos : exitPos);
  }

  // Mirror horizontally for right-to-left while keeping coordinates non-negative.
  if (direction === "right-to-left") {
    for (const box of layoutBoxes.values()) {
      box.x = mainExtent - box.x - box.width;
    }
    for (const wp of dummyById.values()) {
      wp.mainStart = mainExtent - wp.mainStart;
      wp.mainEnd = mainExtent - wp.mainEnd;
    }
  }

  // Build custom paths for multi-layer links and for links exiting a card
  // shorter than its source layer's tallest sibling.
  const edgePaths = new Map<string, Map<string, string>>();
  for (const link of visibleLinks) {
    const sourceBox = layoutBoxes.get(link.from);
    const targetBox = layoutBoxes.get(link.to);
    if (!sourceBox || !targetBox) continue;

    const chain = dummyChains.get(link.from)?.get(link.to) ?? [];
    const srcLayer = depths.get(link.from) ?? 0;
    const srcLayerExit = layerExit.get(srcLayer) ?? null;
    const sourceEnd = isVertical
      ? sourceBox.y + sourceBox.height
      : direction === "left-to-right"
        ? sourceBox.x + sourceBox.width
        : sourceBox.x;
    const needsSourceClearance =
      srcLayerExit != null &&
      (direction === "right-to-left"
        ? srcLayerExit < sourceEnd - 0.5
        : srcLayerExit > sourceEnd + 0.5);

    if (chain.length === 0 && !needsSourceClearance) {
      continue;
    }

    let byTarget = edgePaths.get(link.from);
    if (!byTarget) {
      byTarget = new Map<string, string>();
      edgePaths.set(link.from, byTarget);
    }
    byTarget.set(
      link.to,
      buildRoutedDagPath(
        sourceBox,
        targetBox,
        needsSourceClearance ? srcLayerExit : null,
        chain,
        direction,
      ),
    );
  }

  return {
    parentMap,
    parentsMap,
    childrenMap,
    depths,
    descendantCounts,
    visibleNodes,
    visibleLinks,
    layoutBoxes,
    edgePaths,
  };
}
