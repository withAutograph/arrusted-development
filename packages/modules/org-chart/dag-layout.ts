// Layered DAG (flowchart) layout for OrgChartCanvas.
//
// Zero-dependency Sugiyama-style pass:
//   1. Deduplicate links and build multi-parent adjacency
//   2. Kahn's topological sort (throws a clear error on cycles)
//   3. Longest-path layering so every edge flows forward along `direction`
//   4. DAG-aware visibility (a node stays visible if any expanded visible parent reaches it)
//   5. Alternating barycenter sweeps to reduce edge crossings within layers
//   6. Centered non-overlapping box placement along `direction`

import type { OrgChartLayoutDirection, OrgChartLink, OrgChartNode } from "./layout";

export type DagAxisSpacing = {
  mainGap: number;
  crossGap: number;
  rootGap: number;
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
  const compareIds = (a: string, b: string) =>
    getStableNodeLabel(nodeMap.get(a)).localeCompare(
      getStableNodeLabel(nodeMap.get(b)),
      undefined,
      { numeric: true, sensitivity: "base" },
    );

  const childrenMap = new Map<string, string[]>();
  const parentsMap = new Map<string, string[]>();
  const parentMap = new Map<string, string>();
  const dedupedLinks: OrgChartLink[] = [];
  const seenLinkKeys = new Set<string>();

  for (const link of links) {
    if (!nodeMap.has(link.from) || !nodeMap.has(link.to)) {
      continue;
    }
    const key = `${link.from}\0${link.to}`;
    if (seenLinkKeys.has(key)) {
      continue;
    }
    seenLinkKeys.add(key);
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

    if (!parentMap.has(link.to)) {
      parentMap.set(link.to, link.from);
    }
  }

  for (const list of childrenMap.values()) {
    list.sort(compareIds);
  }
  for (const list of parentsMap.values()) {
    list.sort(compareIds);
  }

  // Kahn's topological sort — detects cycles deterministically.
  const inDegree = new Map<string, number>();
  for (const node of nodes) {
    inDegree.set(node.id, parentsMap.get(node.id)?.length ?? 0);
  }

  const queue: string[] = nodes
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

  if (topoOrder.length < nodes.length) {
    const remaining = nodes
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

  // Reachable countable descendants (deduplicated across diamond paths).
  const reachableMemo = new Map<string, Set<string>>();
  const getReachableCountable = (id: string): Set<string> => {
    const cached = reachableMemo.get(id);
    if (cached) return cached;
    const set = new Set<string>();
    for (const childId of childrenMap.get(id) ?? []) {
      const kind = nodeMap.get(childId)?.nodeKind;
      if (kind === "subject" || kind === "vacant") {
        set.add(childId);
      }
      for (const desc of getReachableCountable(childId)) {
        set.add(desc);
      }
    }
    reachableMemo.set(id, set);
    return set;
  };
  const descendantCounts = new Map<string, number>();
  for (const id of topoOrder) {
    descendantCounts.set(id, getReachableCountable(id).size);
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

  const visibleNodes = nodes.filter((node) => visibleNodeIds.has(node.id));
  const visibleNodeMap = new Map(visibleNodes.map((node) => [node.id, node]));
  const visibleLinks = dedupedLinks.filter(
    (link) =>
      visibleNodeIds.has(link.from) && visibleNodeIds.has(link.to) && isParentExpanded(link.from),
  );

  // Build visible adjacency for crossing reduction.
  const visibleParentsMap = new Map<string, string[]>();
  const visibleChildrenMap = new Map<string, string[]>();
  for (const link of visibleLinks) {
    const vp = visibleParentsMap.get(link.to);
    if (vp) vp.push(link.from);
    else visibleParentsMap.set(link.to, [link.from]);

    const vc = visibleChildrenMap.get(link.from);
    if (vc) vc.push(link.to);
    else visibleChildrenMap.set(link.from, [link.to]);
  }

  // Group visible nodes by layer.
  const layerMap = new Map<number, string[]>();
  for (const node of visibleNodes) {
    const layer = depths.get(node.id) ?? 0;
    const bucket = layerMap.get(layer);
    if (bucket) bucket.push(node.id);
    else layerMap.set(layer, [node.id]);
  }
  const sortedLayers = Array.from(layerMap.keys()).sort((a, b) => a - b);
  for (const layer of sortedLayers) {
    layerMap.get(layer)!.sort(compareIds);
  }

  // Alternating top-down / bottom-up barycenter sweeps to reduce crossings.
  const orderIndex = new Map<string, number>();
  const refreshOrderIndex = () => {
    for (const layer of sortedLayers) {
      const ids = layerMap.get(layer)!;
      for (let i = 0; i < ids.length; i += 1) {
        orderIndex.set(ids[i]!, i);
      }
    }
  };
  refreshOrderIndex();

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
      sortLayerByNeighbors(sortedLayers[i]!, visibleParentsMap);
    }
    for (let i = sortedLayers.length - 2; i >= 0; i -= 1) {
      sortLayerByNeighbors(sortedLayers[i]!, visibleChildrenMap);
    }
  }

  // Main-axis coordinates per layer.
  const depthMain = new Map<number, number>();
  let cursorMain = 0;
  for (const layer of sortedLayers) {
    depthMain.set(layer, cursorMain);
    let maxMain = 0;
    for (const id of layerMap.get(layer)!) {
      const node = visibleNodeMap.get(id)!;
      const size = mainSizeOf(node);
      if (size > maxMain) maxMain = size;
    }
    cursorMain += maxMain + spacing.mainGap;
  }

  // Cross-axis coordinates: pack each layer with `spacing.crossGap` and center
  // every layer against the widest layer so fan-out and fan-in stay balanced.
  const layerSpan = new Map<number, number>();
  let maxCrossSpan = 0;
  for (const layer of sortedLayers) {
    const ids = layerMap.get(layer)!;
    let span = 0;
    for (let i = 0; i < ids.length; i += 1) {
      span += crossSizeOf(visibleNodeMap.get(ids[i]!)!);
      if (i < ids.length - 1) span += spacing.crossGap;
    }
    layerSpan.set(layer, span);
    if (span > maxCrossSpan) maxCrossSpan = span;
  }

  const layoutBoxes = new Map<string, DagLayoutBox>();
  for (const layer of sortedLayers) {
    const ids = layerMap.get(layer)!;
    const main = depthMain.get(layer) ?? 0;
    let crossCursor = (maxCrossSpan - (layerSpan.get(layer) ?? 0)) / 2;
    for (const id of ids) {
      const node = visibleNodeMap.get(id)!;
      const height = heightOf(node);
      const crossSize = crossSizeOf(node);
      layoutBoxes.set(
        id,
        isVertical
          ? { x: crossCursor, y: main, width: nodeWidth, height }
          : { x: main, y: crossCursor, width: nodeWidth, height },
      );
      crossCursor += crossSize + spacing.crossGap;
    }
  }

  // Mirror horizontally for right-to-left while keeping coordinates non-negative.
  if (direction === "right-to-left") {
    const mainExtent = Math.max(cursorMain - spacing.mainGap, 0);
    for (const box of layoutBoxes.values()) {
      box.x = mainExtent - box.x - box.width;
    }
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
  };
}
