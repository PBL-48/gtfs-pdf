import type { Row } from '../gtfs/types';
import type { RouteGroup } from '../gtfs/timetable';

type Props = {
  stopId: string;
  stopName: string;
  groups: RouteGroup[];
  stops: Map<string, Row>;
};

const WIDTH = 1200;
const HEIGHT = 850;
const ROUTE_LABEL_WIDTH = 215;
const PATH_START = 255;
const PATH_END = 1170;
const ROW_TOP = 150;
const ROW_BOTTOM = 825;
const COLORS = ['#1769aa', '#c43d3d', '#2f855a', '#8054a1', '#bb6b16', '#007f86', '#b23c8c', '#596779'];

function fitLabel(text: string, width: number, fontSize: number) {
  return Array.from(text).length * fontSize > width
    ? { textLength: Math.max(1, width), lengthAdjust: 'spacingAndGlyphs' as const }
    : {};
}

export function RouteMapSheet({ stopId, stopName, groups, stops }: Props) {
  const maxStops = groups.reduce((count, group) => Math.max(count, group.remainingStopIds.length + 1), 2);
  const routeCount = Math.max(groups.length, 1);
  const slotWidth = (PATH_END - PATH_START) / (maxStops - 1);
  const rowHeight = Math.min(92, (ROW_BOTTOM - ROW_TOP) / routeCount);
  const fontSize = Math.max(4, Math.min(13, rowHeight * 0.2, slotWidth * 0.48));
  const startOffset = (ROW_BOTTOM - ROW_TOP - rowHeight * routeCount) / 2;

  return (
    <article className="route-map-sheet" aria-label="停留所から各系統の終点までの路線図">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-labelledby="route-map-title route-map-description">
        <title id="route-map-title">停留所から各系統の終点までの路線図</title>
        <desc id="route-map-description">停留所の順序をもとにした模式図です。縮尺や地理上の位置は示しません。</desc>
        <text x="30" y="52" className="route-map-title">系統路線図</text>
        <text x="30" y="88" className="route-map-origin">起点：{stopName}</text>
        <text x="30" y="116" className="route-map-caption">
          選択中の系統を起点から終点まで表示（停留所順の模式図・縮尺なし）
        </text>

        {groups.map((group, groupIndex) => {
          const color = COLORS[groupIndex % COLORS.length];
          const rowY = ROW_TOP + startOffset + rowHeight * (groupIndex + 0.5);
          const pathStopIds = [stopId, ...group.remainingStopIds];
          const subtitle = group.headsign || group.terminal;
          const routeText = subtitle ? `${group.routeName}　${subtitle}` : group.routeName;

          return (
            <g key={group.key}>
              <text
                x="28"
                y={rowY + fontSize * 0.35}
                fontSize={fontSize}
                fill="#243b5d"
                fontWeight="700"
                {...fitLabel(routeText, ROUTE_LABEL_WIDTH, fontSize)}
              >
                {routeText}
              </text>
              <line
                x1={PATH_START}
                y1={rowY}
                x2={PATH_END}
                y2={rowY}
                stroke={color}
                strokeWidth={Math.max(2, fontSize * 0.28)}
                strokeLinecap="round"
              />
              {pathStopIds.map((pathStopId, stopIndex) => {
                const x = pathStopIds.length === 1
                  ? PATH_START
                  : PATH_START + (PATH_END - PATH_START) * stopIndex / (pathStopIds.length - 1);
                const name = stopIndex === 0
                  ? stopName
                  : stops.get(pathStopId)?.stop_name || pathStopId;
                const above = stopIndex % 2 === 0;
                const labelY = above ? rowY - fontSize * 0.9 : rowY + fontSize * 1.8;
                const labelWidth = Math.max(12, Math.min(slotWidth - 6, PATH_END - PATH_START));

                return (
                  <g key={`${group.key}-${stopIndex}`}>
                    <circle
                      cx={x}
                      cy={rowY}
                      r={Math.max(3, fontSize * (stopIndex === 0 || stopIndex === pathStopIds.length - 1 ? 0.36 : 0.28))}
                      fill="#fff"
                      stroke={color}
                      strokeWidth={Math.max(1.5, fontSize * 0.16)}
                    />
                    <text
                      x={x}
                      y={labelY}
                      textAnchor="middle"
                      fontSize={fontSize}
                      fill="#17243b"
                      {...fitLabel(name, labelWidth, fontSize)}
                    >
                      <title>{name}</title>
                      {name}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
    </article>
  );
}
