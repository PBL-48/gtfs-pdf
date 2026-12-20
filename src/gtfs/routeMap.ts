export const MAX_ROUTE_MAP_GROUPS_PER_PAGE = 6;

export type RouteMapPath = {
  key: string;
  stopIds: string[];
  majorStopIds?: string[];
  categoryKey?: string;
};

export type RouteMapNode = {
  key: string;
  stopId: string;
  routeKeys: string[];
  foldbackOnlyRouteKeys: string[];
  isMajor: boolean;
  order: number;
};

export type RouteMapEdge = {
  from: string;
  to: string;
  routeKeys: string[];
  foldbackRouteKeys: string[];
  omittedRouteKeys: string[];
};

export type RouteMapCycle = { routeKey: string; from: string; to: string };

export type RouteMapGraph = {
  nodes: RouteMapNode[];
  edges: RouteMapEdge[];
  foldbackTerminals: { routeKey: string; nodeKey: string }[];
  cycles: RouteMapCycle[];
};

export type RouteMapLaneInput = { maxLayerLabelLength: number; maxLayerLabelCount: number };
export type RouteMapLaneLayout = { rowTop: number; lineY: number; rowHeight: number; fontSize: number };

type Foldback = { anchor: string; stopIds: string[] };
type PreparedPath = RouteMapPath & { mainStopIds: string[]; foldbacks: Foldback[]; circular: boolean };

export function partitionRouteMapPaths(
  paths: RouteMapPath[],
  maxPerPage = MAX_ROUTE_MAP_GROUPS_PER_PAGE,
): RouteMapPath[][] {
  if (!Number.isInteger(maxPerPage) || maxPerPage < 1) {
    throw new Error('maxPerPage must be a positive integer');
  }
  if (paths.length === 0) return [];

  const edgeSets = new Map(paths.map((path) => [
    path.key,
    new Set(path.stopIds.slice(1).map((stopId, index) => JSON.stringify([path.stopIds[index], stopId]))),
  ]));
  const scoreSimilarity = (first: RouteMapPath, second: RouteMapPath) => {
    const firstEdges = edgeSets.get(first.key)!;
    const secondEdges = edgeSets.get(second.key)!;
    let shared = 0;
    for (const edge of firstEdges) if (secondEdges.has(edge)) shared++;
    const union = firstEdges.size + secondEdges.size - shared;
    const pathSimilarity = union > 0 ? shared / union : 0;
    const categorySimilarity = first.categoryKey && first.categoryKey === second.categoryKey ? 0.25 : 0;
    return pathSimilarity + categorySimilarity;
  };

  const similarities = paths.map(() => paths.map(() => 0));
  for (let first = 0; first < paths.length; first++) {
    for (let second = first + 1; second < paths.length; second++) {
      const score = scoreSimilarity(paths[first], paths[second]);
      similarities[first][second] = score;
      similarities[second][first] = score;
    }
  }
  const remaining = paths.map((_, index) => index);
  const degree = similarities.map((scores) => scores.reduce((sum, score) => sum + score, 0));
  const pages: RouteMapPath[][] = [];
  while (remaining.length > 0) {
    let seedPosition = 0;
    let seedScore = -1;
    for (let position = 0; position < remaining.length; position++) {
      const score = degree[remaining[position]];
      if (score > seedScore) {
        seedPosition = position;
        seedScore = score;
      }
    }

    const pageIndices = [remaining.splice(seedPosition, 1)[0]];
    while (pageIndices.length < maxPerPage && remaining.length > 0) {
      let candidatePosition = 0;
      let candidateScore = -1;
      for (let position = 0; position < remaining.length; position++) {
        const score = pageIndices.reduce((sum, pageIndex) => sum + similarities[pageIndex][remaining[position]], 0) /
          pageIndices.length;
        if (score > candidateScore) {
          candidatePosition = position;
          candidateScore = score;
        }
      }
      pageIndices.push(remaining.splice(candidatePosition, 1)[0]);
    }
    pages.push(pageIndices.map((index) => paths[index]));
    for (const index of remaining) {
      degree[index] -= pageIndices.reduce((sum, pageIndex) => sum + similarities[index][pageIndex], 0);
    }
  }
  return pages;
}

function splitFoldbacks(stopIds: string[]): { mainStopIds: string[]; foldbacks: Foldback[] } {
  const mainStopIds: string[] = [];
  const foldbacks: Foldback[] = [];

  for (const stopId of stopIds) {
    const previousIndex = mainStopIds.lastIndexOf(stopId);
    if (previousIndex < 0) {
      mainStopIds.push(stopId);
      continue;
    }

    const branchStops = mainStopIds.slice(previousIndex + 1);
    if (branchStops.length > 0) foldbacks.push({ anchor: stopId, stopIds: branchStops });
    mainStopIds.splice(previousIndex + 1);
  }

  return { mainStopIds, foldbacks };
}

function buildGraph(paths: PreparedPath[], separateRoutes: boolean): RouteMapGraph | null {
  const nodes = new Map<string, {
    key: string;
    stopId: string;
    routeKeys: Set<string>;
    mainRouteKeys: Set<string>;
    foldbackRouteKeys: Set<string>;
    isMajor: boolean;
    order: number;
    insertionOrder: number;
  }>();
  const edges = new Map<string, {
    from: string;
    to: string;
    routeKeys: Set<string>;
    foldbackRouteKeys: Set<string>;
    omittedRouteKeys: Set<string>;
  }>();
  const foldbackTerminals: { routeKey: string; nodeKey: string }[] = [];
  const cycles: RouteMapCycle[] = [];
  let insertionOrder = 0;
  let separateNodeId = 0;

  const nodeKey = (routeKey: string, stopId: string, kind: string) =>
    separateRoutes && kind !== 'origin' ? `${routeKey}:${kind}:${stopId}:${separateNodeId++}` : `stop:${stopId}`;

  const addNode = (
    key: string,
    stopId: string,
    routeKey: string,
    isFoldback: boolean,
    isMajor: boolean,
    order: number,
  ) => {
    let node = nodes.get(key);
    if (!node) {
      node = {
        key,
        stopId,
        routeKeys: new Set(),
        mainRouteKeys: new Set(),
        foldbackRouteKeys: new Set(),
        isMajor,
        order,
        insertionOrder: insertionOrder++,
      };
      nodes.set(key, node);
    } else {
      node.order = Math.min(node.order, order);
      node.isMajor ||= isMajor;
    }
    node.routeKeys.add(routeKey);
    if (isFoldback) node.foldbackRouteKeys.add(routeKey);
    else node.mainRouteKeys.add(routeKey);
  };

  const addEdge = (from: string, to: string, routeKey: string, isFoldback: boolean) => {
    const key = JSON.stringify([from, to]);
    let edge = edges.get(key);
    if (!edge) {
      edge = { from, to, routeKeys: new Set(), foldbackRouteKeys: new Set(), omittedRouteKeys: new Set() };
      edges.set(key, edge);
    }
    edge.routeKeys.add(routeKey);
    if (isFoldback) edge.foldbackRouteKeys.add(routeKey);
  };

  for (let pathIndex = 0; pathIndex < paths.length; pathIndex++) {
    const path = paths[pathIndex];
    const mainKeys = path.mainStopIds.map((stopId, index) => {
      const key = nodeKey(path.key, stopId, index === 0 ? 'origin' : `main:${index}`);
      const isMajor = index === 0 || path.majorStopIds?.includes(stopId) === true;
      addNode(key, stopId, path.key, false, isMajor, pathIndex * 1_000_000 + path.stopIds.indexOf(stopId));
      return key;
    });
    const routeNodeKeysByStopId = new Map(path.mainStopIds.map((stopId, index) => [stopId, mainKeys[index]]));
    for (let index = 0; index < mainKeys.length - 1; index++) {
      addEdge(mainKeys[index], mainKeys[index + 1], path.key, false);
    }
    if (path.circular && mainKeys.length > 0) {
      cycles.push({ routeKey: path.key, from: mainKeys[mainKeys.length - 1], to: mainKeys[0] });
    }

    const pendingBranches = path.foldbacks.map((branch, branchIndex) => ({ branch, branchIndex }));
    while (pendingBranches.length > 0) {
      let connectedBranch = false;
      for (let index = 0; index < pendingBranches.length;) {
        const { branch, branchIndex } = pendingBranches[index];
        let previousKey = routeNodeKeysByStopId.get(branch.anchor);
        if (!previousKey) {
          index++;
          continue;
        }

        let terminalKey = previousKey;
        for (let stopIndex = 0; stopIndex < branch.stopIds.length; stopIndex++) {
          const stopId = branch.stopIds[stopIndex];
          const key = nodeKey(path.key, stopId, `foldback:${branchIndex}:${stopIndex}`);
          addNode(
            key,
            stopId,
            path.key,
            true,
            path.majorStopIds?.includes(stopId) === true,
            pathIndex * 1_000_000 + path.stopIds.indexOf(stopId),
          );
          if (!routeNodeKeysByStopId.has(stopId)) routeNodeKeysByStopId.set(stopId, key);
          addEdge(previousKey, key, path.key, true);
          previousKey = key;
          terminalKey = key;
        }
        foldbackTerminals.push({ routeKey: path.key, nodeKey: terminalKey });
        pendingBranches.splice(index, 1);
        connectedBranch = true;
      }
      if (!connectedBranch) break;
    }
  }

  const adjacency = new Map([...nodes.keys()].map((key) => [key, [] as string[]]));
  const indegree = new Map([...nodes.keys()].map((key) => [key, 0]));
  for (const edge of edges.values()) {
    adjacency.get(edge.from)!.push(edge.to);
    indegree.set(edge.to, indegree.get(edge.to)! + 1);
  }

  const queue = [...nodes.values()]
    .filter((node) => indegree.get(node.key) === 0)
    .sort((a, b) => a.order - b.order || a.insertionOrder - b.insertionOrder);
  const sortedKeys: string[] = [];
  while (queue.length > 0) {
    const node = queue.shift()!;
    sortedKeys.push(node.key);
    for (const nextKey of adjacency.get(node.key)!) {
      indegree.set(nextKey, indegree.get(nextKey)! - 1);
      if (indegree.get(nextKey) === 0) {
        queue.push(nodes.get(nextKey)!);
        queue.sort((a, b) => a.order - b.order || a.insertionOrder - b.insertionOrder);
      }
    }
  }
  if (sortedKeys.length !== nodes.size) return null;

  const positionByKey = new Map(sortedKeys.map((key, index) => [key, index]));
  return {
    nodes: sortedKeys.map((key) => {
      const node = nodes.get(key)!;
      return {
        key,
        stopId: node.stopId,
        routeKeys: [...node.routeKeys],
        foldbackOnlyRouteKeys: [...node.foldbackRouteKeys].filter((routeKey) => !node.mainRouteKeys.has(routeKey)),
        isMajor: node.isMajor,
        order: positionByKey.get(key)!,
      };
    }),
    edges: [...edges.values()].map((edge) => ({
      from: edge.from,
      to: edge.to,
      routeKeys: [...edge.routeKeys],
      foldbackRouteKeys: [...edge.foldbackRouteKeys],
      omittedRouteKeys: [...edge.omittedRouteKeys],
    })),
    foldbackTerminals,
    cycles,
  };
}

export function buildRouteMapGraph(paths: RouteMapPath[]): RouteMapGraph {
  const preparedPaths = paths.map((path) => {
    const circular = path.stopIds.length > 1 && path.stopIds[0] === path.stopIds[path.stopIds.length - 1];
    const stopIds = circular ? path.stopIds.slice(0, -1) : path.stopIds;
    return { ...path, ...splitFoldbacks(stopIds), circular };
  });
  return buildGraph(preparedPaths, false) ?? buildGraph(preparedPaths, true)!;
}

export function routeMapLayers(graph: RouteMapGraph): Map<string, number> {
  const layers = new Map(graph.nodes.map((node) => [node.key, 0]));
  const outgoing = new Map(graph.nodes.map((node) => [node.key, [] as RouteMapEdge[]]));
  for (const edge of graph.edges) outgoing.get(edge.from)?.push(edge);
  for (const node of graph.nodes) {
    const layer = layers.get(node.key) ?? 0;
    for (const edge of outgoing.get(node.key) ?? []) {
      layers.set(edge.to, Math.max(layers.get(edge.to) ?? 0, layer + 1));
    }
  }
  return layers;
}

export function layoutRouteMapLanes(
  lanes: RouteMapLaneInput[],
  columnWidth: number,
  top: number,
  bottom: number,
  markerSize: number,
  maxFontSize = 16,
): RouteMapLaneLayout[] {
  const fixedHeights = lanes.map((lane) =>
    markerSize * 0.6 + 18 + Math.max(0, lane.maxLayerLabelCount - 1) * 4,
  );
  const characterCount = lanes.reduce((sum, lane) => sum + Math.max(1, lane.maxLayerLabelLength), 0);
  const availableFontHeight = bottom - top - fixedHeights.reduce((sum, height) => sum + height, 0);
  const fontSize = Math.max(2.5, Math.min(
    maxFontSize,
    columnWidth * 0.7,
    characterCount > 0 ? availableFontHeight / characterCount : maxFontSize,
  ));

  let rowTop = top;
  return lanes.map((lane, index) => {
    const rowHeight = fixedHeights[index] + Math.max(1, lane.maxLayerLabelLength) * fontSize;
    const layout = {
      rowTop,
      lineY: rowTop + 4,
      rowHeight,
      fontSize,
    };
    rowTop += rowHeight;
    return layout;
  });
}

export function layoutRouteMapEdgeTracks(
  routeKeys: string[],
  routeIndex: ReadonlyMap<string, number>,
  routeLineYs: number[],
  gap: number,
): Map<string, number> {
  const orderedKeys = [...routeKeys].sort((first, second) =>
    (routeIndex.get(first) ?? 0) - (routeIndex.get(second) ?? 0),
  );
  const centerY = routeLineYs[routeIndex.get(orderedKeys[0]) ?? 0] ?? 0;
  return new Map(orderedKeys.map((key, index) => [
    key,
    centerY + (index - (orderedKeys.length - 1) / 2) * gap,
  ]));
}

export function layoutRouteMapNodeTrackCenter(trackGroups: number[][], fallbackY: number): number {
  const widestGroup = trackGroups.reduce(
    (widest, current) => current.length > widest.length ? current : widest,
    [],
  );
  return widestGroup.length
    ? widestGroup.reduce((sum, y) => sum + y, 0) / widestGroup.length
    : fallbackY;
}

export function compactRouteMapGraph(graph: RouteMapGraph, maxColumns = 44): RouteMapGraph {
  const layers = routeMapLayers(graph);
  const maximumLayer = graph.nodes.reduce((maximum, node) => Math.max(maximum, layers.get(node.key) ?? 0), 0);
  if (maximumLayer + 1 <= maxColumns) return graph;

  const incoming = new Map(graph.nodes.map((node) => [node.key, [] as RouteMapEdge[]]));
  const outgoing = new Map(graph.nodes.map((node) => [node.key, [] as RouteMapEdge[]]));
  for (const edge of graph.edges) {
    incoming.get(edge.to)?.push(edge);
    outgoing.get(edge.from)?.push(edge);
  }
  const foldbackEnds = new Set(graph.foldbackTerminals.map((terminal) => terminal.nodeKey));
  const cycleStops = new Set(graph.cycles.flatMap((cycle) => [cycle.from, cycle.to]));
  const keep = new Set(graph.nodes.filter((node) =>
    node.isMajor ||
    node.routeKeys.length > 1 ||
    incoming.get(node.key)!.length !== 1 ||
    outgoing.get(node.key)!.length !== 1 ||
    foldbackEnds.has(node.key) ||
    cycleStops.has(node.key),
  ).map((node) => node.key));
  const essentialLayers = new Set([...keep].map((key) => layers.get(key) ?? 0));
  const candidateLayers = [...new Set(graph.nodes
    .filter((node) => !keep.has(node.key))
    .map((node) => layers.get(node.key) ?? 0))]
    .filter((layer) => !essentialLayers.has(layer))
    .sort((a, b) => a - b);
  const layerCountToKeep = Math.min(candidateLayers.length, Math.max(0, maxColumns - essentialLayers.size));
  const selectedLayers = new Set(essentialLayers);
  for (let index = 0; index < layerCountToKeep; index++) {
    const candidateIndex = Math.floor((index + 0.5) * candidateLayers.length / layerCountToKeep);
    selectedLayers.add(candidateLayers[candidateIndex]);
  }
  for (const node of graph.nodes) {
    if (selectedLayers.has(layers.get(node.key) ?? 0)) keep.add(node.key);
  }
  if (keep.size === graph.nodes.length) return graph;

  const compactedEdges = new Map<string, {
    from: string;
    to: string;
    routeKeys: Set<string>;
    foldbackRouteKeys: Set<string>;
    omittedRouteKeys: Set<string>;
  }>();
  const addCompactedEdge = (
    from: string,
    to: string,
    routeKey: string,
    foldback: boolean,
    omitted: boolean,
  ) => {
    const key = JSON.stringify([from, to]);
    let edge = compactedEdges.get(key);
    if (!edge) {
      edge = {
        from,
        to,
        routeKeys: new Set(),
        foldbackRouteKeys: new Set(),
        omittedRouteKeys: new Set(),
      };
      compactedEdges.set(key, edge);
    }
    edge.routeKeys.add(routeKey);
    if (foldback) edge.foldbackRouteKeys.add(routeKey);
    if (omitted) edge.omittedRouteKeys.add(routeKey);
  };

  for (const edge of graph.edges) {
    if (!keep.has(edge.from)) continue;
    for (const routeKey of edge.routeKeys) {
      let currentEdge = edge;
      let foldback = edge.foldbackRouteKeys.includes(routeKey);
      let skipped = false;
      let currentKey = edge.to;
      const visited = new Set([edge.from]);
      while (!keep.has(currentKey)) {
        if (visited.has(currentKey)) break;
        visited.add(currentKey);
        skipped = true;
        const nextEdges = outgoing.get(currentKey)?.filter((next) => next.routeKeys.includes(routeKey)) ?? [];
        if (nextEdges.length !== 1) break;
        currentEdge = nextEdges[0];
        foldback ||= currentEdge.foldbackRouteKeys.includes(routeKey);
        currentKey = currentEdge.to;
      }
      if (keep.has(currentKey)) {
        addCompactedEdge(edge.from, currentKey, routeKey, foldback, skipped);
      }
    }
  }

  return {
    nodes: graph.nodes.filter((node) => keep.has(node.key)),
    edges: [...compactedEdges.values()].map((edge) => ({
      from: edge.from,
      to: edge.to,
      routeKeys: [...edge.routeKeys],
      foldbackRouteKeys: [...edge.foldbackRouteKeys],
      omittedRouteKeys: [...edge.omittedRouteKeys],
    })),
    foldbackTerminals: graph.foldbackTerminals,
    cycles: graph.cycles,
  };
}
