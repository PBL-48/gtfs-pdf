import { useLayoutEffect, useRef } from 'react';
import { formatDateRanges } from '../gtfs/dates';
import { formatLegendLabel, groupByHour, type Pattern } from '../gtfs/timetable';

/** 全ページ共通の表示内容 */
export type SheetInfo = {
  title: string;
  platform: string; // 「のりば 1」等。なければ空
  periodLabel: string;
  noServiceText: string;
  legend: { key: string; mark: string; label: string; routeName: string }[];
  marks: Map<string, string>;
  note: string;
  metaLabel: string;
  confirmed: boolean;
  blocked: boolean;
};

type Props = {
  pattern: Pattern;
  name: string;
  info: SheetInfo;
  overflow: boolean;
  onOverflow: (overflow: boolean) => void;
};

const A4_HEIGHT_PX = (297 * 96) / 25.4; // CSSの1mm = 96/25.4 px
const MIN_FONT_SCALE = 0.6;
const FONT_SCALE_STEP = 0.05;

/** A4縦1枚の時刻表。「時」を行、「分」をセル内に並べる（F-31） */
export function TimetableSheet({ pattern, name, info, overflow, onOverflow }: Props) {
  const ref = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);

  // A4に収まるまで全体の文字を縮小し、それでも超える場合は親へ通知
  useLayoutEffect(() => {
    const sheet = ref.current;
    if (!sheet) return;

    let scale = 1;
    sheet.style.setProperty('--font-scale', String(scale));
    while (sheet.offsetHeight > A4_HEIGHT_PX + 1 && scale > MIN_FONT_SCALE) {
      scale = Math.max(MIN_FONT_SCALE, scale - FONT_SCALE_STEP);
      sheet.style.setProperty('--font-scale', String(scale));
    }
    onOverflow(sheet.offsetHeight > A4_HEIGHT_PX + 1);
  });

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const sheet = ref.current;
    const preview = frame?.parentElement;
    if (!frame || !sheet || !preview) return;

    const updateScale = () => {
      const previewStyle = window.getComputedStyle(preview);
      const horizontalPadding = parseFloat(previewStyle.paddingLeft) + parseFloat(previewStyle.paddingRight);
      const availableWidth = preview.clientWidth - horizontalPadding - 8;
      const scale = Math.min(1, availableWidth / sheet.offsetWidth);
      if (scale <= 0) return;

      frame.style.width = `${sheet.offsetWidth * scale}px`;
      frame.style.height = `${sheet.offsetHeight * scale}px`;
      sheet.style.transform = `scale(${scale})`;
    };

    const observer = new ResizeObserver(updateScale);
    observer.observe(preview);
    observer.observe(sheet);
    updateScale();
    return () => observer.disconnect();
  }, []);

  const legend = info.legend.filter((l) => pattern.departures.some((d) => d.groupKey === l.key));
  const rows = groupByHour(pattern.departures);
  const splitIndex = Math.ceil(rows.length / 2);
  const rowColumns = rows.length > 12 ? [rows.slice(0, splitIndex), rows.slice(splitIndex)] : [rows];
  const legendGroups = legend.reduce((groups, item) => {
    const route = item.routeName || 'その他';
    const group = groups.get(route) ?? [];
    group.push(item);
    groups.set(route, group);
    return groups;
  }, new Map<string, typeof legend>());
  const hasLateNight = rows.some((r) => r.hour >= 24);

  return (
    <div ref={frameRef} className="sheet-frame">
      <article ref={ref} className={`sheet${overflow ? ' overflow' : ''}`}>
        {(!info.confirmed || info.blocked) && <div className="watermark">確認前・掲示不可</div>}

        <header>
          <h1>{info.title}</h1>
          {info.platform && <p className="platform">{info.platform}</p>}
          <p className="pattern-name">{name}</p>
          <p className="dates">
            対象期間：{info.periodLabel}
            {info.noServiceText && `／運行のない日：${info.noServiceText}`}
          </p>
        </header>

        <div className={`timetable-columns${rowColumns.length > 1 ? ' split' : ''}`}>
          {rowColumns.map((column, columnIndex) => (
            <table className="timetable" key={columnIndex}>
              <thead>
                <tr><th scope="col">時</th><th scope="col">分</th></tr>
              </thead>
              <tbody>
                {column.map((row) => (
                  <tr key={row.hour}>
                    <th scope="row">{row.hour}</th>
                    <td>
                      {row.departures.map((d) => {
                        const mark = info.marks.get(d.groupKey);
                        return (
                          <span key={`${d.tripId}-${d.sequence}`} className="minute">
                            {mark && <span className="mark">{mark}</span>}
                            {String(d.minutes % 60).padStart(2, '0')}
                          </span>
                        );
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>

        <footer>
          <div className="legend-groups">
            {[...legendGroups].map(([route, items]) => (
              <section className="legend-group" key={route}>
                <h2>{route}</h2>
                <ul className="legend">
                  {items.map((l) => {
                    const label = formatLegendLabel(route, l.label);
                    return <li key={l.key}>{l.mark || '無印'}：{label}</li>;
                  })}
                </ul>
              </section>
            ))}
          </div>
          {hasLateNight && <p>24時以降の時刻は深夜0時を過ぎた時刻です（例：25時台＝翌日1時台）。</p>}
          {info.note && <p className="note">{info.note}</p>}
          <p>運行情報は変更される場合があります。最新の情報は事業者にご確認ください。</p>
        </footer>
      </article>
    </div>
  );
}