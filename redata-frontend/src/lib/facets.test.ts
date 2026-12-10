import { describe, expect, it } from 'vitest';
import {
  computeFacets,
  discoverKeys,
  isTruncated,
  FACET_VALUE_CAP,
} from './facets';
import type { MatchableRun } from './runMatch';

let n = 0;
function run(props: Record<string, string>): MatchableRun {
  n += 1;
  return {
    id: `r${n}`,
    name: `run-${n}`,
    createdAt: '2026-12-10T00:00:00Z',
    system: null,
    properties: Object.entries(props).map(([name, value]) => ({
      id: `r${n}-${name}`,
      name,
      value,
    })),
  };
}

describe('discoverKeys', () => {
  it('finds the property keys present, sorted', () => {
    const runs = [run({ vehicle: 'V42', type: 'static' }), run({ type: 'hot' })];
    expect(discoverKeys(runs)).toEqual(['type', 'vehicle']);
  });

  it('an empty set discovers nothing', () => {
    expect(discoverKeys([])).toEqual([]);
  });
});

describe('computeFacets — cross-filter semantics', () => {
  const v42a = run({ vehicle: 'V42' });
  const v42b = run({ vehicle: 'V42' });
  const v43 = run({ vehicle: 'V43' });
  const runs = [v42a, v42b, v43];

  it('counts each value with no other filter active', () => {
    const facets = computeFacets(runs, '', []);
    const vehicle = facets.find((f) => f.key === 'vehicle')!;
    const byValue = Object.fromEntries(
      vehicle.values.map((v) => [v.value, v.count]),
    );
    expect(byValue).toEqual({ V42: 2, V43: 1 });
  });

  it("a value count reflects OTHER keys's selection, not its own", () => {
    // Select vehicle=V42: the vehicle facet's counts stay whole (V42:2,
    // V43:1 — its own selection does not narrow them), while a SECOND key's
    // selection would narrow them.
    const withSelection = computeFacets(
      [
        run({ vehicle: 'V42', type: 'static' }),
        run({ vehicle: 'V42', type: 'hot' }),
        run({ vehicle: 'V43', type: 'static' }),
      ],
      '',
      [{ key: 'vehicle', value: 'V42' }],
    );
    const vehicle = withSelection.find((f) => f.key === 'vehicle')!;
    const byValue = Object.fromEntries(
      vehicle.values.map((v) => [v.value, v.count]),
    );
    // V42's own selection does NOT narrow the vehicle counts.
    expect(byValue).toEqual({ V42: 2, V43: 1 });
    // The selected value is marked.
    expect(vehicle.values.find((v) => v.value === 'V42')!.selected).toBe(true);
    expect(vehicle.values.find((v) => v.value === 'V43')!.selected).toBe(false);
  });

  it("another key's selection narrows this key's counts", () => {
    const facets = computeFacets(
      [
        run({ vehicle: 'V42', type: 'static' }),
        run({ vehicle: 'V42', type: 'hot' }),
        run({ vehicle: 'V43', type: 'static' }),
      ],
      '',
      [{ key: 'type', value: 'static' }],
    );
    const vehicle = facets.find((f) => f.key === 'vehicle')!;
    const byValue = Object.fromEntries(
      vehicle.values.map((v) => [v.value, v.count]),
    );
    // Only the two type=static runs count: V42 once, V43 once.
    expect(byValue).toEqual({ V42: 1, V43: 1 });
  });

  it("the search narrows every key's counts", () => {
    const facets = computeFacets(
      [run({ vehicle: 'V42', tag: 'alpha' }), run({ vehicle: 'V43', tag: 'beta' })],
      'alpha',
      [],
    );
    const vehicle = facets.find((f) => f.key === 'vehicle')!;
    expect(vehicle.values.map((v) => v.value)).toEqual(['V42']);
  });

  it('values sort by count desc, then alphabetically', () => {
    const facets = computeFacets(
      [
        run({ s: 'b' }),
        run({ s: 'a' }),
        run({ s: 'b' }),
        run({ s: 'c' }),
      ],
      '',
      [],
    );
    expect(facets[0].values.map((v) => v.value)).toEqual(['b', 'a', 'c']);
  });
});

describe('isTruncated', () => {
  it('is true at the cap, false below', () => {
    expect(isTruncated(FACET_VALUE_CAP, FACET_VALUE_CAP)).toBe(true);
    expect(isTruncated(FACET_VALUE_CAP - 1, FACET_VALUE_CAP)).toBe(false);
  });
});
