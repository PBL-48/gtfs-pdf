import { useMemo, useState } from 'react';
import { IssueList } from './IssueList';
import { compareGtfsFeeds, type DiffCategory, type GtfsChange } from '../gtfs/diff';
import { loadGtfsZip } from '../gtfs/load';
import type { Gtfs, Issue } from '../gtfs/types';
import { validateGtfs } from '../gtfs/validate';

type Feed = { fileName: string; gtfs: Gtfs; issues: Issue[] };
type FeedSide = 'before' | 'after';
type Filter = 'all' | DiffCategory;

const CATEGORY_LABELS: Record<DiffCategory, string> = {
  routes: '系統',
  stops: '停留所',
  trips: '便・時刻',
  service: '運行日',
};

const FILTERS: Filter[] = ['all', 'routes', 'stops', 'trips', 'service'];

function canCompare(feed: Feed): boolean {
  return Array.isArray(feed.gtfs.tables.trips) && Array.isArray(feed.gtfs.tables.stop_times);
}

function feedVersion(feed: Feed): string {
  const info = feed.gtfs.tables.feed_info?.[0];
  if (!info) return '';
  return [
    info.feed_version ? `版 ${info.feed_version}` : '',
    info.feed_start_date && info.feed_end_date ? `${info.feed_start_date}〜${info.feed_end_date}` : '',
  ].filter(Boolean).join(' / ');
}

function sortChanges(changes: GtfsChange[], filter: Filter, query: string): GtfsChange[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  return changes.filter((change) => {
    const matchesFilter = filter === 'all' || change.category === filter;
    const text = `${change.title} ${change.subject} ${change.detail}`.toLocaleLowerCase();
    return matchesFilter && (!normalizedQuery || text.includes(normalizedQuery));
  });
}

export function GtfsDiffView() {
  const [before, setBefore] = useState<Feed | null>(null);
  const [after, setAfter] = useState<Feed | null>(null);
  const [loading, setLoading] = useState<FeedSide | null>(null);
  const [loadErrors, setLoadErrors] = useState<Partial<Record<FeedSide, string>>>({});
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');

  async function loadFeed(side: FeedSide, file: File) {
    setLoading(side);
    setLoadErrors((errors) => ({ ...errors, [side]: undefined }));
    try {
      const { gtfs, issues } = await loadGtfsZip(file);
      if (Object.keys(gtfs.tables).length > 0) issues.push(...validateGtfs(gtfs));
      const feed = { fileName: file.name, gtfs, issues };
      if (side === 'before') setBefore(feed);
      else setAfter(feed);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setLoadErrors((errors) => ({ ...errors, [side]: `ファイルを読み込めませんでした：${reason}` }));
      if (side === 'before') setBefore(null);
      else setAfter(null);
    } finally {
      setLoading(null);
    }
  }

  const comparable = !!before && !!after && canCompare(before) && canCompare(after);
  const changes = useMemo(
    () => comparable && before && after ? compareGtfsFeeds(before.gtfs, after.gtfs) : [],
    [comparable, before, after],
  );
  const visibleChanges = useMemo(
    () => sortChanges(changes, filter, query),
    [changes, filter, query],
  );
  const categoryCounts = useMemo(() => ({
    all: changes.length,
    routes: changes.filter((change) => change.category === 'routes').length,
    stops: changes.filter((change) => change.category === 'stops').length,
    trips: changes.filter((change) => change.category === 'trips').length,
    service: changes.filter((change) => change.category === 'service').length,
  }), [changes]);

  return (
    <div className="diff-view">
      <section className="step">
        <h2>改正前・改正後のGTFS ZIP</h2>
        <p className="hint">
          2つのGTFSをこのブラウザ内で比較します。ファイルは外部へ送信されません。
          系統名・停留所名・停留所コードなどで照合し、IDの変更だけでは差分にしません。
          系統・停留所・便・時刻・運行日の主要項目が対象です（運賃・図形など全GTFS項目の網羅比較ではありません）。
        </p>
        <div className="diff-feed-inputs">
          <DiffFeedInput
            title="改正前"
            feed={before}
            loading={loading === 'before'}
            error={loadErrors.before}
            onSelect={(file) => void loadFeed('before', file)}
          />
          <DiffFeedInput
            title="改正後"
            feed={after}
            loading={loading === 'after'}
            error={loadErrors.after}
            onSelect={(file) => void loadFeed('after', file)}
          />
        </div>
      </section>

      {before && before.issues.length > 0 && (
        <section className="step">
          <h2>改正前データの確認事項</h2>
          <IssueList issues={before.issues} />
        </section>
      )}
      {after && after.issues.length > 0 && (
        <section className="step">
          <h2>改正後データの確認事項</h2>
          <IssueList issues={after.issues} />
        </section>
      )}

      {before && after && !comparable && (
        <p className="diff-error" role="alert">
          比較には、両方のGTFSに trips.txt と stop_times.txt が必要です。ファイルの内容を確認してください。
        </p>
      )}

      {comparable && (
        <section className="step" aria-live="polite">
          <h2>ダイヤ改正箇所（{changes.length}種類）</h2>
          {changes.length === 0 ? (
            <p className="diff-no-changes">比較できる範囲で差分は見つかりませんでした。</p>
          ) : (
            <>
              <div className="diff-summary" aria-label="差分の件数">
                {FILTERS.filter((item) => item !== 'all').map((category) => (
                  <div className="diff-summary-card" key={category}>
                    <span>{CATEGORY_LABELS[category]}</span>
                    <strong>{categoryCounts[category]}</strong>
                  </div>
                ))}
              </div>
              <div className="diff-toolbar">
                <div className="diff-filters" aria-label="差分の種類">
                  {FILTERS.map((item) => (
                    <button
                      type="button"
                      key={item}
                      className={filter === item ? 'is-active' : ''}
                      aria-pressed={filter === item}
                      onClick={() => setFilter(item)}
                    >
                      {item === 'all' ? 'すべて' : CATEGORY_LABELS[item]}（{categoryCounts[item]}）
                    </button>
                  ))}
                </div>
                <label className="diff-search">
                  絞り込み
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="系統名・停留所名など"
                  />
                </label>
              </div>
              {visibleChanges.length > 0 ? (
                <ul className="diff-change-list">
                  {visibleChanges.slice(0, 500).map((change) => (
                    <li className={`diff-change ${change.kind}`} key={change.id}>
                      <div className="diff-change-heading">
                        <span className="diff-category">{CATEGORY_LABELS[change.category]}</span>
                        <strong>{change.title}</strong>
                        {change.count > 1 && <span className="diff-count">{change.count}件</span>}
                      </div>
                      <div className="diff-change-subject">{change.subject}</div>
                      <p>{change.detail}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="hint">条件に一致する差分はありません。</p>
              )}
              {visibleChanges.length > 500 && (
                <p className="hint">表示件数が多いため先頭500件を表示しています。検索や種類で絞り込んでください。</p>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

function DiffFeedInput({
  title, feed, loading, error, onSelect,
}: {
  title: string;
  feed: Feed | null;
  loading: boolean;
  error?: string;
  onSelect: (file: File) => void;
}) {
  return (
    <div className="diff-feed-card">
      <label>
        <strong>{title}</strong>
        <input
          type="file"
          accept=".zip,application/zip"
          aria-label={`${title}のGTFS ZIPファイル`}
          disabled={loading}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) onSelect(file);
            event.currentTarget.value = '';
          }}
        />
      </label>
      {loading && <p role="status">読み込み中…</p>}
      {error && <p className="diff-error" role="alert">{error}</p>}
      {feed && (
        <div className="diff-feed-loaded">
          <strong>{feed.fileName}</strong>
          {feedVersion(feed) && <span>{feedVersion(feed)}</span>}
        </div>
      )}
    </div>
  );
}
