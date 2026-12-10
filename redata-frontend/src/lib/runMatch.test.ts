import { describe, expect, it } from 'vitest';
import {
  associationsFor,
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

describe('associationsFor', () => {
  it('finds runs sharing a property value, excluding the selected run', () => {
    const selected = run('r1', 'a', { vehicle: 'V42' });
    const sibling = run('r2', 'b', { vehicle: 'V42' });
    const other = run('r3', 'c', { vehicle: 'V43' });
    const result = associationsFor(selected, [selected, sibling, other]);
    expect(result).toHaveLength(1);
    expect(result[0].key).toBe('vehicle');
    expect(result[0].value).toBe('V42');
    expect(result[0].runs.map((r) => r.id)).toEqual(['r2']);
  });

  it('produces one row per shared pair', () => {
    const selected = run('r1', 'a', { vehicle: 'V42', type: 'static' });
    const sibling = run('r2', 'b', { vehicle: 'V42', type: 'static' });
    const result = associationsFor(selected, [selected, sibling]);
    expect(result.map((a) => `${a.key}=${a.value}`).sort()).toEqual([
      'type=static',
      'vehicle=V42',
    ]);
  });

  it('a run with no shared properties has no associations', () => {
    const selected = run('r1', 'a', { vehicle: 'V42' });
    const lone = run('r2', 'b', {});
    expect(associationsFor(selected, [selected, lone])).toEqual([]);
  });

  it('orders associated runs newest first', () => {
    const selected = { ...run('r1', 'a', { vehicle: 'V42' }) };
    const older: MatchableRun = {
      ...run('r2', 'b', { vehicle: 'V42' }),
      createdAt: '2026-12-01T00:00:00Z',
    };
    const newer: MatchableRun = {
      ...run('r3', 'c', { vehicle: 'V42' }),
      createdAt: '2026-12-09T00:00:00Z',
    };
    const result = associationsFor(selected, [selected, older, newer]);
    expect(result[0].runs.map((r) => r.id)).toEqual(['r3', 'r2']);
  });
});
