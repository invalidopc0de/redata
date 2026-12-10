import { describe, expect, it } from 'vitest';
import {
  matchesFilters,
  matchesProps,
  matchesQuery,
  type MatchableRun,
} from './runMatch';

function run(
  id: string,
  name: string,
  props: Record<string, string> = {},
  systemName?: string,
): MatchableRun {
  return {
    id,
    name,
    createdAt: '2026-12-10T00:00:00Z',
    system: systemName ? { id: `sys-${systemName}`, name: systemName } : null,
    properties: Object.entries(props).map(([name, value], i) => ({
      id: `${id}-p${i}`,
      name,
      value,
    })),
  };
}

describe('matchesQuery', () => {
  const v42 = run('r1', 'Flight 42', { vehicle: 'V42' }, 'Pad Alpha');

  it('matches run names, system names, and property values (case-insensitive)', () => {
    expect(matchesQuery(v42, 'flight')).toBe(true);
    expect(matchesQuery(v42, 'PAD alpha')).toBe(true);
    expect(matchesQuery(v42, 'v42')).toBe(true);
  });

  it('matches property values but not property keys', () => {
    expect(matchesQuery(v42, 'V42')).toBe(true);
    expect(matchesQuery(v42, 'vehicle')).toBe(false);
  });

  it('an empty query matches everything', () => {
    expect(matchesQuery(v42, '')).toBe(true);
    expect(matchesQuery(v42, '   ')).toBe(true);
  });

  it('a non-matching query matches nothing', () => {
    expect(matchesQuery(v42, 'zzz')).toBe(false);
  });
});

describe('matchesProps', () => {
  const v42 = run('r1', 'f', { vehicle: 'V42', type: 'static' });

  it('no selections match everything', () => {
    expect(matchesProps(v42, [])).toBe(true);
  });

  it('a run must carry every selected pair (AND across keys)', () => {
    expect(matchesProps(v42, [{ key: 'vehicle', value: 'V42' }])).toBe(true);
    expect(
      matchesProps(v42, [
        { key: 'vehicle', value: 'V42' },
        { key: 'type', value: 'static' },
      ]),
    ).toBe(true);
    expect(
      matchesProps(v42, [
        { key: 'vehicle', value: 'V42' },
        { key: 'type', value: 'hot' },
      ]),
    ).toBe(false);
  });

  it('two values of one key OR (the facet multi-select)', () => {
    expect(
      matchesProps(v42, [
        { key: 'vehicle', value: 'V41' },
        { key: 'vehicle', value: 'V42' },
      ]),
    ).toBe(true);
  });

  it('exact match, not substring', () => {
    expect(matchesProps(v42, [{ key: 'vehicle', value: 'V4' }])).toBe(false);
  });
});

describe('matchesFilters', () => {
  it('combines search and property selections', () => {
    const v42 = run('r1', 'Flight', { vehicle: 'V42' });
    expect(
      matchesFilters(v42, 'flight', [{ key: 'vehicle', value: 'V42' }]),
    ).toBe(true);
    expect(
      matchesFilters(v42, 'flight', [{ key: 'vehicle', value: 'V43' }]),
    ).toBe(false);
  });
});
