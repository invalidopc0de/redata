import { describe, expect, it } from 'vitest';
import {
  MAX_CHIPS_BEFORE_TOGGLE,
  OFFENSE_MERGE_GAP_MS,
  mergeOffenses,
  offenseJumpHref,
  offenseSpanLabel,
  type OffenseAnchor,
} from './offenses';

// The render aggregation and the jump's param construction (reviews
// amendment A2 + addendum): the merge logic's gap threshold, count
// carrying, and span bounding; the chip labels; the href.

const at = (seconds: number, to?: number): OffenseAnchor => ({
  channel: 'eng.thrust',
  from: `2026-12-12T07:52:${String(seconds).padStart(2, '0')}.000000Z`,
  to:
    to === undefined
      ? null
      : `2026-12-12T07:52:${String(to).padStart(2, '0')}.000000Z`,
});

describe('mergeOffenses', () => {
  it('merges anchors within the gap threshold into one counted span', () => {
    // 0s and 4s: within the 5s gap → one span carrying 2, bounded to the
    // last member's instant (a merged group is a span chip).
    const spans = mergeOffenses([at(0), at(4)]);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.count).toBe(2);
    expect(spans[0]!.from).toBe(at(0).from);
    expect(spans[0]!.to).toBe(at(4).from);
  });

  it('keeps a same-instant group a point carrying its count', () => {
    const spans = mergeOffenses([at(0), at(0)]);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.count).toBe(2);
    expect(spans[0]!.to).toBeNull();
  });

  it('keeps anchors past the gap threshold as separate spans', () => {
    // 0s and 6s: past the 5s gap → two spans.
    expect(mergeOffenses([at(0), at(6)])).toHaveLength(2);
    // Exactly the gap (5s): the boundary merges — the addendum's "within
    // a 5-second gap" includes the threshold itself.
    expect(mergeOffenses([at(0), at(5)])).toHaveLength(1);
  });

  it('carries the count and extends the bounding span', () => {
    // A span 0→10s, then points at 12s and 14s (each within 5s of the
    // running end): one span 0→14s carrying 3.
    const spans = mergeOffenses([at(0, 10), at(12), at(14)]);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.count).toBe(3);
    expect(spans[0]!.from).toBe(at(0).from);
    expect(spans[0]!.to).toBe(at(14).from);
  });

  it('leaves an anchor inside the running span bounding untouched', () => {
    const spans = mergeOffenses([at(0, 10), at(4)]);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.count).toBe(2);
    expect(spans[0]!.to).toBe(at(0, 10).to);
  });

  it('never merges across channels', () => {
    const spans = mergeOffenses([
      at(0),
      { channel: 'bus.volt', from: at(1).from, to: null },
    ]);
    expect(spans).toHaveLength(2);
    expect(spans[0]!.count).toBe(1);
    expect(spans[1]!.channel).toBe('bus.volt');
  });

  it('honours a widened gap threshold (the configurability seam)', () => {
    // 0s and 20s merge at a 30s gap but not at the default 5s.
    expect(mergeOffenses([at(0), at(20)], 30_000)).toHaveLength(1);
    expect(mergeOffenses([at(0), at(20)])).toHaveLength(2);
    expect(OFFENSE_MERGE_GAP_MS).toBe(5000);
    expect(MAX_CHIPS_BEFORE_TOGGLE).toBe(8);
  });
});

describe('offenseSpanLabel', () => {
  it('labels a point, a span, and a counted merge', () => {
    expect(offenseSpanLabel({ channel: 'c', from: at(0).from, to: null, count: 1 }))
      .toBe('07:52:00');
    expect(
      offenseSpanLabel({
        channel: 'c',
        from: at(0).from,
        to: at(0, 10).to,
        count: 1,
      }),
    ).toBe('07:52:00 → 07:52:10');
    expect(
      offenseSpanLabel({
        channel: 'c',
        from: at(0).from,
        to: at(0, 23).to,
        count: 23,
      }),
    ).toBe('07:52:00 → 07:52:23 · 23 offenses');
    // A merged point group counts on the instant.
    expect(
      offenseSpanLabel({ channel: 'c', from: at(0).from, to: null, count: 2 }),
    ).toBe('07:52:00 · 2 offenses');
  });

  it('keeps milliseconds when the anchor carries a fraction', () => {
    expect(
      offenseSpanLabel({
        channel: 'c',
        from: '2026-12-12T07:52:11.904000Z',
        to: null,
        count: 1,
      }),
    ).toBe('07:52:11.904');
  });
});

describe('offenseJumpHref', () => {
  it('builds the additive explore params', () => {
    const href = offenseJumpHref(
      {
        channel: 'eng thrust',
        from: '2026-12-12T07:52:11Z',
        to: '2026-12-12T07:52:40Z',
        count: 23,
      },
      'run-1',
      'NeverAbove(thrust, 120)',
    );
    const url = new URL(href, 'http://localhost');
    expect(url.pathname).toBe('/explore');
    expect(url.searchParams.get('run')).toBe('run-1');
    expect(url.searchParams.get('chan')).toBe('eng thrust');
    expect(url.searchParams.get('from')).toBe('2026-12-12T07:52:11Z');
    expect(url.searchParams.get('to')).toBe('2026-12-12T07:52:40Z');
    expect(url.searchParams.get('check')).toBe('NeverAbove(thrust, 120)');
  });

  it('carries a point anchor as from == to (Explore widens it)', () => {
    const href = offenseJumpHref(
      { channel: 'c', from: '2026-12-12T07:52:11Z', to: null, count: 1 },
      'run-1',
      'chk',
    );
    const url = new URL(href, 'http://localhost');
    expect(url.searchParams.get('to')).toBe('2026-12-12T07:52:11Z');
  });
});
