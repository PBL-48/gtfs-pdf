import { describe, expect, it } from 'vitest';
import { compareGtfsFeeds } from '../src/gtfs/diff';
import type { Gtfs } from '../src/gtfs/types';

function feed(ids = { route: 'R1', stopA: 'S1', stopB: 'S2', trip: 'T1' }): Gtfs {
  return {
    tables: {
      routes: [{ route_id: ids.route, route_short_name: '1', route_long_name: '中央線', route_type: '3' }],
      stops: [
        { stop_id: ids.stopA, stop_code: '100', stop_name: '中央駅', stop_lat: '35.00000', stop_lon: '139.00000' },
        { stop_id: ids.stopB, stop_code: '200', stop_name: '市役所', stop_lat: '35.01000', stop_lon: '139.01000' },
      ],
      trips: [{
        route_id: ids.route, service_id: 'weekday', trip_id: ids.trip,
        direction_id: '0', trip_headsign: '市役所行',
      }],
      stop_times: [
        { trip_id: ids.trip, stop_id: ids.stopA, stop_sequence: '1', arrival_time: '08:00:00', departure_time: '08:00:00' },
        { trip_id: ids.trip, stop_id: ids.stopB, stop_sequence: '2', arrival_time: '08:15:00', departure_time: '08:15:00' },
      ],
      calendar: [{
        service_id: 'weekday', monday: '1', tuesday: '1', wednesday: '1', thursday: '1',
        friday: '1', saturday: '0', sunday: '0', start_date: '20260101', end_date: '20261231',
      }],
    },
    columns: {},
  };
}

describe('compareGtfsFeeds', () => {
  it('detects changed stop names, departure times, and service days', () => {
    const before = feed();
    const after = feed();
    after.tables.stops![0].stop_name = '中央駅前';
    after.tables.stop_times![0].departure_time = '08:05:00';
    after.tables.calendar![0].saturday = '1';

    const changes = compareGtfsFeeds(before, after);

    expect(changes.some((change) => change.category === 'stops' && change.detail.includes('中央駅'))).toBe(true);
    expect(changes.some((change) => change.category === 'trips' && change.title === '発着時刻が変更')).toBe(true);
    expect(changes.some((change) => change.category === 'service' && change.title === '運行日が変更')).toBe(true);
  });

  it('matches routes, stops, and trips when their IDs are reassigned', () => {
    const before = feed();
    const after = feed({ route: 'new-route', stopA: 'new-stop-a', stopB: 'new-stop-b', trip: 'new-trip' });

    expect(compareGtfsFeeds(before, after)).toEqual([]);
  });

  it('reports newly added and removed trips grouped by route pattern', () => {
    const before = feed();
    const after = feed();
    after.tables.trips!.push({
      route_id: 'R1', service_id: 'weekday', trip_id: 'T2',
      direction_id: '0', trip_headsign: '市役所行',
    });
    after.tables.stop_times!.push(
      { trip_id: 'T2', stop_id: 'S1', stop_sequence: '1', arrival_time: '09:00:00', departure_time: '09:00:00' },
      { trip_id: 'T2', stop_id: 'S2', stop_sequence: '2', arrival_time: '09:15:00', departure_time: '09:15:00' },
    );

    const changes = compareGtfsFeeds(before, after);
    const addedTrip = changes.find((change) => change.title === '便が追加');

    expect(addedTrip?.count).toBe(1);
    expect(addedTrip?.detail).toContain('09:00:00発');
  });
});
