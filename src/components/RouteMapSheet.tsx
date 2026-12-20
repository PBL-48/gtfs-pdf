import type { Row } from '../gtfs/types';
import {
  buildRouteMapGraph, compactRouteMapGraph, layoutRouteMapEdgeTracks, layoutRouteMapLanes, partitionRouteMapPaths,
  routeMapLayers, type RouteMapPath,
} from '../gtfs/routeMap';
import type { RouteGroup } from '../gtfs/timetable';

type Props = {
  stopId: string;
  stopName: string;
  groups: RouteGroup[];
  stops: Map<string, Row>;
};

type PageProps = Props & { pageNumber: number; pageCount: number };

const WIDTH = 1200;
const HEIGHT = 850;
const PATH_START = 190;
const PATH_END = 1155;
const TRACK_TOP = 160;
const LABEL_BOTTOM = 825;
const PARALLEL_TRACK_GAP = 4.5;
const COLORS = ['#1769aa', '#c43d3d', '#2f855a', '#8054a1', '#bb6b16', '#007f86', '#b23c8c', '#596779'];

function fitLabel(text: string, width: number, fontSize: number) {
  return Array.from(text).length * fontSize > width
    ? { textLength: Math.max(1, width), lengthAdjust: 'spacingAndGlyphs' as const }
    : {};
}

function mapPathForGroup(group: RouteGroup, stopId: string, stops: Map<string, Row>): RouteMapPath {
  return {
    key: group.key,
    stopIds: [stopId, ...group.remainingStopIds],
    majorStopIds: group.remainingStopIds.filter((id) =>
      [group.next, group.toward, group.terminal].includes(stops.get(id)?.stop_name ?? ''),
    ),
    categoryKey: group.routeName,
  };
}

export function RouteMapSheet(props: Props) {
  const paths = props.groups.map((group) => mapPathForGroup(group, props.stopId, props.stops));
  const pages = partitionRouteMapPaths(paths);
  const groupsByKey = new Map(props.groups.map((group) => [group.key, group]));

  return (
    <>
      {pages.map((page, index) => (
        <RouteMapPage
          key={page.map((path) => path.key).join('|')}
          {...props}
          groups={page.map((path) => groupsByKey.get(path.key)!)}
          pageNumber={index + 1}
          pageCount={pages.length}
        />
      ))}
    </>
  );
}

function RouteMapPage({ stopId, stopName, groups, stops, pageNumber, pageCount }: PageProps) {
  const fullGraph = buildRouteMapGraph(groups.map((group) => mapPathForGroup(group, stopId, stops)));
  const graph = compactRouteMapGraph(fullGraph);
  const shrinkRatio = fullGraph.nodes.length > 0 ? graph.nodes.length / fullGraph.nodes.length : 1;
  const layers = routeMapLayers(graph);
  const columnCount = graph.nodes.reduce((count, node) => Math.max(count, (layers.get(node.key) ?? 0) + 1), 1);
  const routeIndex = new Map(groups.map((group, index) => [group.key, index]));
  const nodeGap = columnCount > 1
    ? (PATH_END - PATH_START) / (columnCount - 1)
    : PATH_END - PATH_START;
  const markerScale = Math.max(0.5, Math.min(1, shrinkRatio, nodeGap / 24));
  const markerSize = 10 * markerScale;
  const ownerRouteByNode = new Map<string, string>();
  const ownerIndexByNode = new Map<string, number>();
  const labelLengthByNode = new Map<string, number>();
  const nodesByRouteLayer = groups.map(() => new Map<number, Array<(typeof graph.nodes)[number]>>());
  for (const node of graph.nodes) {
    const ownerRoute = node.routeKeys.reduce((owner, key) =>
      (routeIndex.get(key) ?? Number.POSITIVE_INFINITY) < (routeIndex.get(owner) ?? Number.POSITIVE_INFINITY)
        ? key
        : owner,
    );
    const ownerIndex = routeIndex.get(ownerRoute) ?? 0;
    const name = stops.get(node.stopId)?.stop_name || node.stopId;
    const labelLength = Array.from(name).length;
    ownerRouteByNode.set(node.key, ownerRoute);
    ownerIndexByNode.set(node.key, ownerIndex);
    labelLengthByNode.set(node.key, labelLength);
    const layer = layers.get(node.key) ?? 0;
    const layerNodes = nodesByRouteLayer[ownerIndex].get(layer) ?? [];
    layerNodes.push(node);
    nodesByRouteLayer[ownerIndex].set(layer, layerNodes);
  }
  const laneInputs = nodesByRouteLayer.map((nodesByLayer) => {
    let maxLayerLabelLength = 1;
    let maxLayerLabelCount = 1;
    for (const layerNodes of nodesByLayer.values()) {
      const labelLength = layerNodes.reduce((sum, node) => sum + (labelLengthByNode.get(node.key) ?? 1), 0);
      const labelCount = layerNodes.length;
      maxLayerLabelLength = Math.max(maxLayerLabelLength, labelLength);
      maxLayerLabelCount = Math.max(maxLayerLabelCount, labelCount);
    }
    return { maxLayerLabelLength, maxLayerLabelCount };
  });
  const routeLanes = layoutRouteMapLanes(
    laneInputs,
    nodeGap,
    TRACK_TOP,
    LABEL_BOTTOM,
    markerSize,
  );
  const routeFontSizes = routeLanes.map((lane) => Math.max(5, Math.min(15, lane.fontSize * 1.2)));
  const nodeYByKey = new Map<string, number>();
  nodesByRouteLayer.forEach((nodesByLayer, ownerIndex) => {
    const lane = routeLanes[ownerIndex];
    for (const layerNodes of nodesByLayer.values()) {
      let labelY = lane.rowTop + markerSize * 0.6 + 10;
      for (const node of layerNodes) {
        nodeYByKey.set(node.key, labelY - markerSize * 0.6 - 6);
        labelY += (labelLengthByNode.get(node.key) ?? 1) * lane.fontSize + 4;
      }
    }
  });
  const routeLineYs = routeLanes.map((lane) => lane.lineY);
  const positions = new Map(graph.nodes.map((node) => {
    const layer = layers.get(node.key) ?? 0;
    return [node.key, { x: columnCount > 1 ? PATH_START + nodeGap * layer : PATH_START, y: 0 }] as const;
  }));
  const trackYsByEdge = new Map(graph.edges.map((edge) => [
    edge,
    layoutRouteMapEdgeTracks(
      edge.routeKeys,
      routeIndex,
      routeLineYs,
      PARALLEL_TRACK_GAP * markerScale,
    ),
  ]));
  const incomingEdgesByNode = new Map(graph.nodes.map((node) => [node.key, [] as typeof graph.edges]));
  const outgoingEdgesByNode = new Map(graph.nodes.map((node) => [node.key, [] as typeof graph.edges]));
  for (const edge of graph.edges) {
    incomingEdgesByNode.get(edge.to)!.push(edge);
    outgoingEdgesByNode.get(edge.from)!.push(edge);
  }
  const markerYByNode = new Map(graph.nodes.map((node) => {
    const incoming = incomingEdgesByNode.get(node.key)!;
    const outgoing = outgoingEdgesByNode.get(node.key)!;
    const markerEdges = incoming.length === 0
      ? outgoing
      : outgoing.length === 0
        ? incoming
        : incoming.length <= outgoing.length
          ? incoming
          : outgoing;
    const trackYs = markerEdges.flatMap((edge) => [...trackYsByEdge.get(edge)!.values()]);
    const markerY = trackYs.length
      ? trackYs.reduce((sum, y) => sum + y, 0) / trackYs.length
      : routeLanes[ownerIndexByNode.get(node.key) ?? 0]?.lineY ?? TRACK_TOP;
    return [node.key, markerY] as const;
  }));
  const edgePaths = graph.edges.flatMap((edge) => {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    if (!from || !to) return [];
    const trackYs = trackYsByEdge.get(edge)!;
    return edge.routeKeys.map((key) => {
      const groupIndex = routeIndex.get(key) ?? 0;
      const trackY = trackYs.get(key) ?? routeLanes[groupIndex].lineY;
      return {
        key: `${edge.from}-${edge.to}-${key}`,
        d: `M ${from.x} ${trackY} H ${to.x}`,
        color: COLORS[groupIndex % COLORS.length],
        foldback: edge.foldbackRouteKeys.includes(key),
        markerScale,
      };
    });
  });
  const junctionConnectors = graph.nodes.flatMap((node) => {
    const position = positions.get(node.key);
    const markerY = markerYByNode.get(node.key);
    if (!position || markerY === undefined) return [];
    const incomingTracks = new Map<string, number>();
    const outgoingTracks = new Map<string, number>();
    for (const edge of incomingEdgesByNode.get(node.key)!) {
      for (const [routeKey, y] of trackYsByEdge.get(edge)!) incomingTracks.set(routeKey, y);
    }
    for (const edge of outgoingEdgesByNode.get(node.key)!) {
      for (const [routeKey, y] of trackYsByEdge.get(edge)!) outgoingTracks.set(routeKey, y);
    }
    const routeKeys = new Set([...incomingTracks.keys(), ...outgoingTracks.keys()]);
    return [...routeKeys].flatMap((routeKey) => {
      const fromY = incomingTracks.get(routeKey) ?? markerY;
      const toY = outgoingTracks.get(routeKey) ?? markerY;
      const index = routeIndex.get(routeKey);
      if (index === undefined || Math.abs(fromY - toY) < 0.5) return [];
      return [{
        key: `${node.key}-${routeKey}`,
        x: position.x,
        y1: fromY,
        y2: toY,
        color: COLORS[index % COLORS.length],
      }];
    });
  });
  const omittedLabels = graph.edges.flatMap((edge) => {
    const routeKey = edge.omittedRouteKeys[0];
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    const index = routeKey ? routeIndex.get(routeKey) : undefined;
    if (!routeKey || !from || !to || index === undefined) return [];
    const trackYs = trackYsByEdge.get(edge)!;
    return [{
      key: `${edge.from}-${edge.to}-omitted`,
      x: from.x + (to.x - from.x) * 0.45,
      y: trackYs.get(routeKey) ?? routeLanes[index].lineY,
      color: COLORS[index % COLORS.length],
    }];
  });
  const cyclePaths = graph.cycles.flatMap((cycle, cycleIndex) => {
    const from = positions.get(cycle.from);
    const to = positions.get(cycle.to);
    const index = routeIndex.get(cycle.routeKey);
    if (!from || !to || index === undefined) return [];
    const y = routeLanes[index].lineY;
    const previousOnSide = graph.cycles.slice(0, cycleIndex).filter((other) =>
      (routeIndex.get(other.routeKey) ?? 0) % 2 === (index % 2),
    ).length;
    const loopY = TRACK_TOP - 18 - Math.min(previousOnSide * 6, 12);
    const fromRight = from.x >= to.x;
    const outsideFromX = from.x + (fromRight ? 12 : -12);
    const outsideToX = to.x + (fromRight ? -12 : 12);
    return [{
      key: `${cycle.routeKey}-${cycle.from}-${cycle.to}`,
      d: `M ${from.x} ${y} H ${outsideFromX} V ${loopY} H ${outsideToX} V ${y} H ${to.x}`,
      color: COLORS[index % COLORS.length],
      markerScale,
    }];
  });
  const foldbackCaps = graph.foldbackTerminals.flatMap(({ routeKey, nodeKey }) => {
    const position = positions.get(nodeKey);
    const index = routeIndex.get(routeKey);
    if (!position || index === undefined) return [];
    const terminalEdge = graph.edges.find((edge) =>
      (edge.from === nodeKey || edge.to === nodeKey) && edge.routeKeys.includes(routeKey),
    );
    return [{
      key: `${routeKey}-${nodeKey}`,
      x: position.x,
      y: terminalEdge ? trackYsByEdge.get(terminalEdge)?.get(routeKey) ?? routeLanes[index].lineY : routeLanes[index].lineY,
      color: COLORS[index % COLORS.length],
    }];
  });

  return (
    <article className="route-map-sheet" aria-label={`停留所から各系統の終点までの路線図 ${pageNumber}/${pageCount}ページ`}>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img"
        aria-labelledby={`route-map-title-${pageNumber} route-map-description-${pageNumber}`}>
        <title id={`route-map-title-${pageNumber}`}>停留所から各系統の終点までの路線図</title>
        <desc id={`route-map-description-${pageNumber}`}>共有停留所をまとめ、分岐と合流を直角の線で示した停留所順の模式図です。</desc>
        <text x="30" y="52" className="route-map-title">系統路線図</text>
        <text x="1160" y="52" textAnchor="end" className="route-map-caption">{pageNumber}/{pageCount}ページ</text>
        <text x="30" y="88" className="route-map-origin">起点：{stopName}</text>
        <text x="30" y="116" className="route-map-caption">
          共通停留所は一つにまとめ、分岐・合流を直角で表示（停留所順の模式図・縮尺なし）
        </text>

        {groups.map((group, index) => {
          const y = routeLanes[index].lineY;
          const subtitle = group.headsign || group.terminal;
          const routeText = subtitle ? `${group.routeName}　${subtitle}` : group.routeName;
          const routeFontSize = routeFontSizes[index];
          return (
            <g key={group.key}>
              <line x1="25" y1={y - routeFontSize * 0.3} x2="40" y2={y - routeFontSize * 0.3}
                stroke={COLORS[index % COLORS.length]} strokeWidth="3" />
              <text x="46" y={y + routeFontSize * 0.35} fontSize={routeFontSize} fill="#243b5d" fontWeight="700"
                {...fitLabel(routeText, 132, routeFontSize)}>
                {routeText}
              </text>
            </g>
          );
        })}

        {edgePaths.map((edge) => (
          <path key={edge.key} d={edge.d} fill="none" stroke={edge.color} strokeWidth={3 * edge.markerScale}
            strokeLinecap="round" strokeLinejoin="round" strokeDasharray={edge.foldback ? '6 3' : undefined} />
        ))}

        {junctionConnectors.map((connector) => (
          <line key={connector.key} x1={connector.x} y1={connector.y1} x2={connector.x} y2={connector.y2}
            stroke={connector.color} strokeWidth={2 * markerScale} />
        ))}

        {cyclePaths.map((cycle) => (
          <path key={cycle.key} d={cycle.d} fill="none" stroke={cycle.color} strokeWidth={3 * cycle.markerScale}
            strokeLinecap="round" strokeLinejoin="round" />
        ))}

        {omittedLabels.map((label) => (
          <text key={label.key} x={label.x} y={label.y - 5} textAnchor="middle" fill={label.color}
            className="route-map-ellipsis">…</text>
        ))}

        {foldbackCaps.map((cap) => (
          <line key={cap.key} x1={cap.x} y1={cap.y - 8 * markerScale} x2={cap.x} y2={cap.y + 8 * markerScale}
            stroke={cap.color} strokeWidth={3 * markerScale} strokeLinecap="round" />
        ))}

        {graph.nodes.map((node) => {
          const position = positions.get(node.key)!;
          const markerY = markerYByNode.get(node.key) ?? TRACK_TOP;
          const labelY = nodeYByKey.get(node.key) ?? markerY;
          const ownerIndex = routeIndex.get(ownerRouteByNode.get(node.key) ?? '') ?? 0;
          const labelFontSize = routeLanes[ownerIndex].fontSize;
          const name = stops.get(node.stopId)?.stop_name || node.stopId;
          const shared = node.routeKeys.length > 1;
          const color = COLORS[(routeIndex.get(node.routeKeys[0]) ?? 0) % COLORS.length];
          return (
            <g key={node.key}>
              {shared ? (
                <ellipse cx={position.x} cy={markerY} rx={markerSize * 0.9}
                  ry={Math.max(markerSize * 0.6, ((node.routeKeys.length - 1) * PARALLEL_TRACK_GAP / 2 + 1.5) * markerScale)}
                  fill="#fff" stroke="#263c59" strokeWidth={2.5 * markerScale} />
              ) : (
                <rect x={position.x - markerSize / 2} y={markerY - markerSize / 2}
                  width={markerSize} height={markerSize} rx={2 * markerScale}
                  fill="#fff" stroke={color} strokeWidth={2.5 * markerScale} />
              )}
              <text x={position.x} y={labelY + markerSize * 0.6 + 6} textAnchor="start"
                fontSize={labelFontSize} fill="#17243b"
                className="route-map-stop-label">
                <title>{name}</title>
                {name}
              </text>
            </g>
          );
        })}
      </svg>
    </article>
  );
}
