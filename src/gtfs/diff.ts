import type { Gtfs, Row } from './types';

export type DiffCategory = 'routes' | 'stops' | 'trips' | 'service';
export type DiffKind = 'added' | 'removed' | 'changed';

export type GtfsChange = {
  id: string;
  category: DiffCategory;
  kind: DiffKind;
  title: string;
  subject: string;
  detail: string;
  count: number;
};

type RowPair = { before?: Row; after?: Row };
type TripRecord = {
  id: string;
  routeKey: string;
  routeName: string;
  direction: string;
  headsign: string;
  patternKey: string;
  stops: Row[];
  stopNames: string[];
  firstTime: string;
  serviceSignature: string;
  serviceLabel: string;
  frequencySignature: string;
  frequencyLabel: string;
};

const WEEKDAYS = [
  ['monday', '月'], ['tuesday', '火'], ['wednesday', '水'], ['thursday', '木'],
  ['friday', '金'], ['saturday', '土'], ['sunday', '日'],
];

function pairRows(
  beforeRows: Row[],
  afterRows: Row[],
  selectors: Array<(row: Row) => string | null>,
): RowPair[] {
  const beforeRemaining = new Set(beforeRows.map((_, index) => index));
  const afterRemaining = new Set(afterRows.map((_, index) => index));
  const pairs: RowPair[] = [];

  for (const selector of selectors) {
    const afterByKey = new Map<string, number[]>();
    for (const index of afterRemaining) {
      const key = selector(afterRows[index]);
      if (!key) continue;
      const matches = afterByKey.get(key) ?? [];
      matches.push(index);
      afterByKey.set(key, matches);
    }

    for (const beforeIndex of [...beforeRemaining]) {
      const key = selector(beforeRows[beforeIndex]);
      const match = key ? afterByKey.get(key)?.find((index) => afterRemaining.has(index)) : undefined;
      if (match === undefined) continue;
      pairs.push({ before: beforeRows[beforeIndex], after: afterRows[match] });
      beforeRemaining.delete(beforeIndex);
      afterRemaining.delete(match);
    }
  }

  for (const index of beforeRemaining) pairs.push({ before: beforeRows[index] });
  for (const index of afterRemaining) pairs.push({ after: afterRows[index] });
  return pairs;
}

function value(value: string | undefined): string {
  return value?.trim() || '（空欄）';
}

function displayRoute(row: Row): string {
  return row.route_short_name || row.route_long_name || row.route_id || '名称不明';
}

function displayStop(row: Row): string {
  return row.stop_name || row.stop_id || '名称不明';
}

function stopSelectors(row: Row): Array<string | null> {
  const coordinates = Number.isFinite(Number(row.stop_lat)) && Number.isFinite(Number(row.stop_lon))
    ? `${Number(row.stop_lat).toFixed(5)}:${Number(row.stop_lon).toFixed(5)}`
    : '';
  const parent = row.parent_station ?? '';
  return [
    row.stop_id ? `id:${row.stop_id}` : null,
    row.stop_code ? `code:${row.stop_code}` : null,
    coordinates ? `place:${coordinates}:${parent}:${row.location_type ?? ''}` : null,
    row.stop_name ? `name:${row.stop_name}:${parent}:${row.location_type ?? ''}` : null,
  ];
}

function addFieldChange(changes: GtfsChange[], category: 'routes' | 'stops', subject: string, fields: string[]) {
  if (fields.length === 0) return;
  changes.push({
    id: `${category}-changed-${changes.length}`,
    category,
    kind: 'changed',
    title: '情報が変更',
    subject,
    detail: fields.join(' / '),
    count: 1,
  });
}

function serviceInfo(gtfs: Gtfs): Map<string, { signature: string; label: string }> {
  const calendarByService = new Map<string, Row[]>();
  const exceptionsByService = new Map<string, Row[]>();
  for (const row of gtfs.tables.calendar ?? []) {
    const rows = calendarByService.get(row.service_id) ?? [];
    rows.push(row);
    calendarByService.set(row.service_id, rows);
  }
  for (const row of gtfs.tables.calendar_dates ?? []) {
    const rows = exceptionsByService.get(row.service_id) ?? [];
    rows.push(row);
    exceptionsByService.set(row.service_id, rows);
  }

  const serviceIds = new Set([...calendarByService.keys(), ...exceptionsByService.keys()]);
  return new Map([...serviceIds].map((serviceId) => {
    const calendar = (calendarByService.get(serviceId) ?? [])
      .map((row) => WEEKDAYS.map(([day]) => row[day] === '1' ? '1' : '0').join('') +
        `:${row.start_date ?? ''}:${row.end_date ?? ''}`)
      .sort();
    const exceptions = (exceptionsByService.get(serviceId) ?? [])
      .map((row) => `${row.date ?? ''}:${row.exception_type ?? ''}`)
      .sort();
    const calendarLabels = (calendarByService.get(serviceId) ?? []).map((row) => {
      const days = WEEKDAYS.filter(([day]) => row[day] === '1').map(([, label]) => label).join('');
      return `${days || '運行日なし'} ${row.start_date || '?'}〜${row.end_date || '?'}`;
    });
    const added = exceptions.filter((entry) => entry.endsWith(':1')).length;
    const removed = exceptions.filter((entry) => entry.endsWith(':2')).length;
    const exceptionLabel = [
      added > 0 ? `追加日${added}日` : '',
      removed > 0 ? `運休日${removed}日` : '',
    ].filter(Boolean).join('・');
    const label = [calendarLabels.join('、'), exceptionLabel].filter(Boolean).join(' / ') || '運行日情報なし';
    return [serviceId, { signature: JSON.stringify([calendar, exceptions]), label }] as const;
  }));
}

function frequencyInfo(gtfs: Gtfs): Map<string, { signature: string; label: string }> {
  const rowsByTrip = new Map<string, Row[]>();
  for (const row of gtfs.tables.frequencies ?? []) {
    const rows = rowsByTrip.get(row.trip_id) ?? [];
    rows.push(row);
    rowsByTrip.set(row.trip_id, rows);
  }
  return new Map([...rowsByTrip].map(([tripId, rows]) => {
    const sorted = rows
      .map((row) => [row.start_time ?? '', row.end_time ?? '', row.headway_secs ?? '', row.exact_times ?? ''])
      .sort((a, b) => a.join('|').localeCompare(b.join('|')));
    const label = sorted.map(([start, end, seconds]) =>
      `${start}〜${end}（約${Math.round(Number(seconds) / 60)}分間隔）`,
    ).join('、');
    return [tripId, { signature: JSON.stringify(sorted), label }] as const;
  }));
}

function indexTripStops(rows: Row[] = []): Map<string, Row[]> {
  const result = new Map<string, Row[]>();
  for (const row of rows) {
    const group = result.get(row.trip_id) ?? [];
    group.push(row);
    result.set(row.trip_id, group);
  }
  for (const group of result.values()) {
    group.sort((first, second) =>
      Number(first.stop_sequence) - Number(second.stop_sequence),
    );
  }
  return result;
}

function makeTripRecords(
  gtfs: Gtfs,
  side: 'before' | 'after',
  routeKeys: Map<string, string>,
  stopKeys: Map<string, string>,
  services: Map<string, { signature: string; label: string }>,
  frequencies: Map<string, { signature: string; label: string }>,
): TripRecord[] {
  const routes = new Map((gtfs.tables.routes ?? []).map((row) => [row.route_id, row]));
  const stopNames = new Map((gtfs.tables.stops ?? []).map((row) => [row.stop_id, row.stop_name || row.stop_id]));
  const stopsByTrip = indexTripStops(gtfs.tables.stop_times);
  return (gtfs.tables.trips ?? []).flatMap((trip) => {
    const id = trip.trip_id;
    if (!id) return [];
    const route = routes.get(trip.route_id);
    const routeKey = routeKeys.get(trip.route_id) ?? `route:${side}:${trip.route_id ?? ''}`;
    const stopRows = stopsByTrip.get(id) ?? [];
    const stopPath = stopRows.map((row) => stopKeys.get(row.stop_id) ?? `stop:${side}:${row.stop_id ?? ''}`);
    const patternKey = JSON.stringify([routeKey, trip.direction_id ?? '', trip.trip_headsign ?? '', stopPath]);
    const service = services.get(trip.service_id) ?? { signature: '', label: '運行日情報なし' };
    const frequency = frequencies.get(id) ?? { signature: '', label: '' };
    return [{
      id,
      routeKey,
      routeName: route ? displayRoute(route) : trip.route_id || '系統不明',
      direction: trip.direction_id ?? '',
      headsign: trip.trip_headsign || '行先表示なし',
      patternKey,
      stops: stopRows,
      stopNames: stopRows.map((row) => stopNames.get(row.stop_id) || row.stop_id || '停留所不明'),
      firstTime: stopRows[0]?.departure_time || stopRows[0]?.arrival_time || '',
      serviceSignature: service.signature,
      serviceLabel: service.label,
      frequencySignature: frequency.signature,
      frequencyLabel: frequency.label,
    }];
  });
}

function timeOrder(value: string): number {
  const match = /^(\d+):([0-5]\d):([0-5]\d)$/.exec(value);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : Number.MAX_SAFE_INTEGER;
}

function patternSubject(record: TripRecord): string {
  const path = record.stopNames;
  const pathLabel = path.length > 0
    ? `${path.slice(0, 2).join('→')}${path.length > 2 ? `→…→${path[path.length - 1]}` : ''}`
    : '停留所経路なし';
  return `${record.routeName}／${record.headsign}${record.direction ? `（方向${record.direction}）` : ''}／${pathLabel}`;
}

function describeTimeChanges(before: TripRecord, after: TripRecord): string[] {
  const details: string[] = [];
  for (let index = 0; index < Math.min(before.stops.length, after.stops.length); index++) {
    const oldStop = before.stops[index];
    const newStop = after.stops[index];
    const name = after.stopNames[index] || newStop.stop_id || `停留所${index + 1}`;
    for (const [field, label] of [['arrival_time', '到着'], ['departure_time', '発車']]) {
      const oldTime = oldStop[field] ?? '';
      const newTime = newStop[field] ?? '';
      if (oldTime !== newTime) details.push(`${name} ${label} ${oldTime || '—'}→${newTime || '—'}`);
    }
  }
  return details;
}

type TripBucket = {
  category: 'trips' | 'service';
  kind: DiffKind;
  title: string;
  subject: string;
  count: number;
  samples: string[];
};

function addBucket(
  buckets: Map<string, TripBucket>,
  key: string,
  bucket: Omit<TripBucket, 'count' | 'samples'>,
  sample: string,
) {
  const existing = buckets.get(key) ?? { ...bucket, count: 0, samples: [] };
  existing.count++;
  if (sample && existing.samples.length < 3) existing.samples.push(sample);
  buckets.set(key, existing);
}

function pairTripRecords(
  before: TripRecord[],
  after: TripRecord[],
): { pairs: Array<[TripRecord, TripRecord]>; removed: TripRecord[]; added: TripRecord[] } {
  const afterBySchedule = new Map<string, number[]>();
  after.forEach((trip, index) => {
    const key = JSON.stringify([trip.serviceSignature, trip.firstTime]);
    const matches = afterBySchedule.get(key) ?? [];
    matches.push(index);
    afterBySchedule.set(key, matches);
  });

  const usedAfter = new Set<number>();
  const unmatchedBefore: TripRecord[] = [];
  const pairs: Array<[TripRecord, TripRecord]> = [];
  for (const oldTrip of before) {
    const key = JSON.stringify([oldTrip.serviceSignature, oldTrip.firstTime]);
    const matchIndex = afterBySchedule.get(key)?.find((index) => !usedAfter.has(index));
    if (matchIndex === undefined) {
      unmatchedBefore.push(oldTrip);
      continue;
    }
    usedAfter.add(matchIndex);
    pairs.push([oldTrip, after[matchIndex]]);
  }

  const unmatchedAfter = after.filter((_, index) => !usedAfter.has(index));
  const fallbackCount = Math.min(unmatchedBefore.length, unmatchedAfter.length);
  for (let index = 0; index < fallbackCount; index++) {
    pairs.push([unmatchedBefore[index], unmatchedAfter[index]]);
  }
  return {
    pairs,
    removed: unmatchedBefore.slice(fallbackCount),
    added: unmatchedAfter.slice(fallbackCount),
  };
}

export function compareGtfsFeeds(before: Gtfs, after: Gtfs): GtfsChange[] {
  const changes: GtfsChange[] = [];
  const routePairs = pairRows(
    before.tables.routes ?? [],
    after.tables.routes ?? [],
    [
      (row) => row.route_id ? `id:${row.route_id}` : null,
      (row) => row.route_short_name ? `short:${row.route_short_name}|${row.agency_id ?? ''}` : null,
      (row) => row.route_short_name || row.route_long_name
        ? `name:${row.route_short_name}|${row.route_long_name}|${row.agency_id ?? ''}`
        : null,
      (row) => row.route_long_name ? `long:${row.route_long_name}|${row.agency_id ?? ''}` : null,
    ],
  );
  const routeKeysBefore = new Map<string, string>();
  const routeKeysAfter = new Map<string, string>();

  routePairs.forEach((pair, index) => {
    const logicalKey = `route-pair:${index}`;
    if (pair.before?.route_id) routeKeysBefore.set(pair.before.route_id, logicalKey);
    if (pair.after?.route_id) routeKeysAfter.set(pair.after.route_id, logicalKey);
    if (pair.before && !pair.after) {
      changes.push({
        id: `route-removed-${index}`, category: 'routes', kind: 'removed',
        title: '系統が廃止', subject: displayRoute(pair.before), detail: '改正前にあり、改正後にはありません。', count: 1,
      });
    } else if (pair.after && !pair.before) {
      changes.push({
        id: `route-added-${index}`, category: 'routes', kind: 'added',
        title: '系統が新設', subject: displayRoute(pair.after), detail: '改正後に追加されています。', count: 1,
      });
    } else if (pair.before && pair.after) {
      const fields: string[] = [];
      const oldRoute = pair.before;
      const newRoute = pair.after;
      if (oldRoute.route_short_name !== newRoute.route_short_name || oldRoute.route_long_name !== newRoute.route_long_name) {
        fields.push(`系統名：${displayRoute(oldRoute)} → ${displayRoute(newRoute)}`);
      }
      if (oldRoute.route_type !== newRoute.route_type) fields.push(`系統種別：${value(oldRoute.route_type)} → ${value(newRoute.route_type)}`);
      if (oldRoute.route_color !== newRoute.route_color || oldRoute.route_text_color !== newRoute.route_text_color) {
        fields.push('系統の表示色が変更');
      }
      addFieldChange(changes, 'routes', displayRoute(newRoute), fields);
    }
  });

  const stopPairs = pairRows(
    before.tables.stops ?? [],
    after.tables.stops ?? [],
    [
      (row) => row.stop_id ? `id:${row.stop_id}` : null,
      (row) => row.stop_code ? `code:${row.stop_code}` : null,
      (row) => stopSelectors(row)[2],
      (row) => stopSelectors(row)[3],
    ],
  );
  const stopKeysBefore = new Map<string, string>();
  const stopKeysAfter = new Map<string, string>();

  stopPairs.forEach((pair, index) => {
    const logicalKey = `stop-pair:${index}`;
    if (pair.before?.stop_id) stopKeysBefore.set(pair.before.stop_id, logicalKey);
    if (pair.after?.stop_id) stopKeysAfter.set(pair.after.stop_id, logicalKey);
    if (pair.before && !pair.after) {
      changes.push({
        id: `stop-removed-${index}`, category: 'stops', kind: 'removed',
        title: '停留所が廃止', subject: displayStop(pair.before), detail: '改正前にあり、改正後にはありません。', count: 1,
      });
    } else if (pair.after && !pair.before) {
      changes.push({
        id: `stop-added-${index}`, category: 'stops', kind: 'added',
        title: '停留所が新設', subject: displayStop(pair.after), detail: '改正後に追加されています。', count: 1,
      });
    } else if (pair.before && pair.after) {
      const fields: string[] = [];
      const oldStop = pair.before;
      const newStop = pair.after;
      if (oldStop.stop_name !== newStop.stop_name) {
        fields.push(`停留所名：${value(oldStop.stop_name)} → ${value(newStop.stop_name)}`);
      }
      const oldLat = Number(oldStop.stop_lat);
      const newLat = Number(newStop.stop_lat);
      const oldLon = Number(oldStop.stop_lon);
      const newLon = Number(newStop.stop_lon);
      if ([oldLat, newLat, oldLon, newLon].every(Number.isFinite) &&
          (Math.abs(oldLat - newLat) >= 0.00001 || Math.abs(oldLon - newLon) >= 0.00001)) {
        fields.push(`位置：${oldLat.toFixed(5)}, ${oldLon.toFixed(5)} → ${newLat.toFixed(5)}, ${newLon.toFixed(5)}`);
      }
      if (oldStop.stop_code !== newStop.stop_code) {
        fields.push(`停留所コード：${value(oldStop.stop_code)} → ${value(newStop.stop_code)}`);
      }
      addFieldChange(changes, 'stops', displayStop(newStop), fields);
    }
  });

  const servicesBefore = serviceInfo(before);
  const servicesAfter = serviceInfo(after);
  const frequenciesBefore = frequencyInfo(before);
  const frequenciesAfter = frequencyInfo(after);
  const beforeTrips = makeTripRecords(before, 'before', routeKeysBefore, stopKeysBefore, servicesBefore, frequenciesBefore);
  const afterTrips = makeTripRecords(after, 'after', routeKeysAfter, stopKeysAfter, servicesAfter, frequenciesAfter);
  const beforeByPattern = new Map<string, TripRecord[]>();
  const afterByPattern = new Map<string, TripRecord[]>();
  for (const trip of beforeTrips) {
    const list = beforeByPattern.get(trip.patternKey) ?? [];
    list.push(trip);
    beforeByPattern.set(trip.patternKey, list);
  }
  for (const trip of afterTrips) {
    const list = afterByPattern.get(trip.patternKey) ?? [];
    list.push(trip);
    afterByPattern.set(trip.patternKey, list);
  }
  const buckets = new Map<string, TripBucket>();

  for (const patternKey of new Set([...beforeByPattern.keys(), ...afterByPattern.keys()])) {
    const oldTrips = (beforeByPattern.get(patternKey) ?? []).sort((a, b) =>
      timeOrder(a.firstTime) - timeOrder(b.firstTime) || a.id.localeCompare(b.id),
    );
    const newTrips = (afterByPattern.get(patternKey) ?? []).sort((a, b) =>
      timeOrder(a.firstTime) - timeOrder(b.firstTime) || a.id.localeCompare(b.id),
    );
    const sampleRecord = newTrips[0] ?? oldTrips[0];
    if (!sampleRecord) continue;
    const subject = patternSubject(sampleRecord);
    const paired = pairTripRecords(oldTrips, newTrips);

    for (const [oldTrip, newTrip] of paired.pairs) {
      const timeChanges = describeTimeChanges(oldTrip, newTrip);
      if (timeChanges.length > 0) {
        const key = JSON.stringify(['trips', 'changed', patternKey, 'time']);
        addBucket(buckets, key, {
          category: 'trips', kind: 'changed', title: '発着時刻が変更', subject,
        }, `${oldTrip.firstTime || '時刻不明'}便：${timeChanges.slice(0, 2).join('、')}`);
      }

      if (oldTrip.serviceSignature && newTrip.serviceSignature &&
          oldTrip.serviceSignature !== newTrip.serviceSignature) {
        const key = JSON.stringify(['service', patternKey, oldTrip.serviceSignature, newTrip.serviceSignature]);
        addBucket(buckets, key, {
          category: 'service', kind: 'changed', title: '運行日が変更', subject,
        }, `${oldTrip.serviceLabel} → ${newTrip.serviceLabel}`);
      }

      if (oldTrip.frequencySignature !== newTrip.frequencySignature) {
        const key = JSON.stringify(['trips', 'changed', patternKey, 'frequency']);
        addBucket(buckets, key, {
          category: 'trips', kind: 'changed', title: '運行間隔が変更', subject,
        }, `${oldTrip.frequencyLabel || '時刻固定便'} → ${newTrip.frequencyLabel || '時刻固定便'}`);
      }
    }

    for (const trip of paired.removed) {
      const key = JSON.stringify(['trips', 'removed', patternKey]);
      addBucket(buckets, key, {
        category: 'trips', kind: 'removed', title: '便が廃止', subject,
      }, `${trip.firstTime || '時刻不明'}発`);
    }
    for (const trip of paired.added) {
      const key = JSON.stringify(['trips', 'added', patternKey]);
      addBucket(buckets, key, {
        category: 'trips', kind: 'added', title: '便が追加', subject,
      }, `${trip.firstTime || '時刻不明'}発`);
    }
  }

  for (const bucket of buckets.values()) {
    changes.push({
      id: `trip-diff-${changes.length}`,
      category: bucket.category,
      kind: bucket.kind,
      title: bucket.title,
      subject: bucket.subject,
      detail: bucket.samples.length ? `例：${bucket.samples.join(' ／ ')}` : '',
      count: bucket.count,
    });
  }

  const categoryOrder: Record<DiffCategory, number> = { routes: 0, stops: 1, trips: 2, service: 3 };
  const kindOrder: Record<DiffKind, number> = { added: 0, changed: 1, removed: 2 };
  return changes.sort((a, b) =>
    categoryOrder[a.category] - categoryOrder[b.category] ||
    kindOrder[a.kind] - kindOrder[b.kind] ||
    a.subject.localeCompare(b.subject, 'ja'),
  );
}
