export type RouteMapPath = { key: string; stopIds: string[] };

export type RouteMapNode = {
  key: string;
  stopId: string;
  routeKeys: string[];
  foldbackOnlyRouteKeys: string[];
  order: number;
};

export type RouteMapEdge = {
  from: string;
  to: string;
  routeKeys: string[];
  foldbackRouteKeys: string[];
};

export type RouteMapCycle = { routeKey: string; from: string; to: string };

export type RouteMapGraph = {
  nodes: RouteMapNode[];
  edges: RouteMapEdge[];
  foldbackTerminals: { routeKey: string; nodeKey: string }[];
  cycles: RouteMapCycle[];
};

type Foldback = { anchor: string; stopIds: string[] };
type PreparedPath = RouteMapPath & { mainStopIds: string[]; foldbacks: Foldback[]; circular: boolean };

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
    order: number;
    insertionOrder: number;
  }>();
  const edges = new Map<string, { from: string; to: string; routeKeys: Set<string>; foldbackRouteKeys: Set<string> }>();
  const foldbackTerminals: { routeKey: string; nodeKey: string }[] = [];
  const cycles: RouteMapCycle[] = [];
  let insertionOrder = 0;
  let separateNodeId = 0;

  const nodeKey = (routeKey: string, stopId: string, kind: string) =>
    separateRoutes && kind !== 'origin' ? `${routeKey}:${kind}:${stopId}:${separateNodeId++}` : `stop:${stopId}`;

  const addNode = (key: string, stopId: string, routeKey: string, isFoldback: boolean, order: number) => {
    let node = nodes.get(key);
    if (!node) {
      node = {
        key,
        stopId,
        routeKeys: new Set(),
        mainRouteKeys: new Set(),
        foldbackRouteKeys: new Set(),
        order,
        insertionOrder: insertionOrder++,
      };
      nodes.set(key, node);
    } else {
      node.order = Math.min(node.order, order);
    }
    node.routeKeys.add(routeKey);
    if (isFoldback) node.foldbackRouteKeys.add(routeKey);
    else node.mainRouteKeys.add(routeKey);
  };

  const addEdge = (from: string, to: string, routeKey: string, isFoldback: boolean) => {
    const key = JSON.stringify([from, to]);
    let edge = edges.get(key);
    if (!edge) {
      edge = { from, to, routeKeys: new Set(), foldbackRouteKeys: new Set() };
      edges.set(key, edge);
    }
    edge.routeKeys.add(routeKey);
    if (isFoldback) edge.foldbackRouteKeys.add(routeKey);
  };

  for (let pathIndex = 0; pathIndex < paths.length; pathIndex++) {
    const path = paths[pathIndex];
    const mainKeys = path.mainStopIds.map((stopId, index) => {
      const key = nodeKey(path.key, stopId, index === 0 ? 'origin' : `main:${index}`);
      addNode(key, stopId, path.key, false, pathIndex * 1_000_000 + path.stopIds.indexOf(stopId));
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
          addNode(key, stopId, path.key, true, pathIndex * 1_000_000 + path.stopIds.indexOf(stopId));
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
        order: positionByKey.get(key)!,
      };
    }),
    edges: [...edges.values()].map((edge) => ({
      from: edge.from,
      to: edge.to,
      routeKeys: [...edge.routeKeys],
      foldbackRouteKeys: [...edge.foldbackRouteKeys],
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
