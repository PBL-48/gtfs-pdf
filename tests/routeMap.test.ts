import { describe, expect, it } from 'vitest';
import { buildRouteMapGraph } from '../src/gtfs/routeMap';

describe('buildRouteMapGraph', () => {
  it('shares common stops and line segments across routes', () => {
    const graph = buildRouteMapGraph([
      { key: 'one', stopIds: ['S', 'A', 'J', 'B', 'T'] },
      { key: 'two', stopIds: ['S', 'X', 'J', 'B', 'T'] },
    ]);

    expect(graph.nodes.find((node) => node.stopId === 'J')?.routeKeys).toEqual(['one', 'two']);
    expect(graph.nodes.filter((node) => node.stopId === 'J')).toHaveLength(1);
    expect(graph.edges.find((edge) => edge.from === 'stop:J' && edge.to === 'stop:B')?.routeKeys).toEqual(['one', 'two']);
  });

  it('represents a foldback as a side branch ending in a T marker', () => {
    const graph = buildRouteMapGraph([
      { key: 'loop', stopIds: ['S', 'A', 'B', 'C', 'A', 'T'] },
    ]);

    expect(graph.nodes.map((node) => node.stopId)).toEqual(['S', 'A', 'B', 'C', 'T']);
    expect(graph.edges.some((edge) => edge.from === 'stop:A' && edge.to === 'stop:B' && edge.foldbackRouteKeys.includes('loop'))).toBe(true);
    expect(graph.foldbackTerminals).toEqual([{ routeKey: 'loop', nodeKey: 'stop:C' }]);
  });

  it('keeps nested foldback stops connected to their shared station', () => {
    const graph = buildRouteMapGraph([
      { key: 'loop', stopIds: ['S', 'A', 'B', 'C', 'D', 'C', 'B', 'A', 'T'] },
    ]);

    expect(graph.nodes.filter((node) => node.stopId === 'B')).toHaveLength(1);
    expect(graph.nodes.filter((node) => node.stopId === 'C')).toHaveLength(1);
    expect(graph.edges.some((edge) => edge.from === 'stop:C' && edge.to === 'stop:D')).toBe(true);
    expect(graph.edges.some((edge) => edge.from === 'stop:B' && edge.to === 'stop:C')).toBe(true);
  });

  it('keeps a route that returns to its origin as a closed circular path', () => {
    const graph = buildRouteMapGraph([
      { key: 'circle', stopIds: ['S', 'A', 'B', 'S'] },
    ]);

    expect(graph.nodes.map((node) => node.stopId)).toEqual(['S', 'A', 'B']);
    expect(graph.cycles).toEqual([{ routeKey: 'circle', from: 'stop:B', to: 'stop:S' }]);
    expect(graph.foldbackTerminals).toHaveLength(0);
  });
});
