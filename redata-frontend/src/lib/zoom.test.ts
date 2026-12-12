import { describe, expect, it } from 'vitest';
import { MIN_SPAN_MS, zoomedWindow } from './zoom';

// The shared zoom math (CDR item 8): the toolbar buttons, the hotkeys, and
// the wheel handler all ride this one function, so its contract — the ×2
// step, the anchor hold, the 10ms floor, and the full-run overview ceiling —
// is pinned here once.

const FULL: [number, number] = [0, 100_000];

describe('zoomedWindow', () => {
  it('zooms in ×2 about the window centre (pct 0.5)', () => {
    // A 100s window centred at 50s, zoomed in ×2: a 50s window still
    // centred at 50s.
    expect(zoomedWindow([0, 100_000], 0.5, 50_000, 0.5, ...FULL)).toEqual([
      25_000,
      75_000,
    ]);
  });

  it('zooms out ×2 about the window centre', () => {
    expect(zoomedWindow([25_000, 75_000], 2, 50_000, 0.5, ...FULL)).toEqual([
      0,
      100_000,
    ]);
  });

  it('holds the anchor at its fractional position (cursor-centred zoom)', () => {
    // The anchor sits at 25% of a 100s window; zooming in ×2 keeps it at
    // 25% of the new 50s window — the value under the cursor stays put.
    const [from, to] = zoomedWindow([0, 100_000], 0.5, 25_000, 0.25, ...FULL);
    expect(to - from).toBe(50_000);
    expect(from + 0.25 * (to - from)).toBeCloseTo(25_000, 6);
  });

  it('zooming all the way out lands on the full-run overview', () => {
    // Any factor that would exceed the clamp span snaps to the bounds.
    expect(zoomedWindow([40_000, 60_000], 10, 50_000, 0.5, ...FULL)).toEqual(
      FULL,
    );
    // Exactly at the ceiling: still the overview, not a degenerate span.
    expect(zoomedWindow([0, 50_000], 2, 25_000, 0.5, ...FULL)).toEqual(FULL);
  });

  it('zooming in floors at the 10ms minimum span', () => {
    // A tiny window driven by a deep factor never collapses below MIN_SPAN_MS.
    const [from, to] = zoomedWindow([50_000, 50_001], 0.001, 50_000.5, 0.5, ...FULL);
    expect(to - from).toBe(MIN_SPAN_MS);
    // Centred on the anchor.
    expect(from).toBeCloseTo(50_000.5 - MIN_SPAN_MS / 2, 6);
  });

  it('clamps to the bounds keeping the span (a window that would run off an edge)', () => {
    // A 40s window anchored left of centre would run off the left bound, so
    // it slides right keeping its span.
    const [from, to] = zoomedWindow([5_000, 15_000], 4, 5_000, 0.5, ...FULL);
    expect(to - from).toBe(40_000);
    expect(from).toBe(0);
    // Anchored right of centre: it slides left.
    const [from2, to2] = zoomedWindow([90_000, 100_000], 4, 95_000, 0.5, ...FULL);
    expect(to2 - from2).toBe(40_000);
    expect(to2).toBe(100_000);
  });

  it('is total over the clamp — the result never escapes the bounds', () => {
    // A sweep of anchors/factors: every result stays inside the bounds and
    // never inverts.
    for (const anchor of [0, 1, 50_000, 99_999, 100_000]) {
      for (const factor of [0.01, 0.5, 1, 2, 100]) {
        const [from, to] = zoomedWindow(
          [20_000, 80_000],
          factor,
          anchor,
          0.5,
          ...FULL,
        );
        expect(from).toBeGreaterThanOrEqual(0);
        expect(to).toBeLessThanOrEqual(100_000);
        expect(to).toBeGreaterThan(from);
      }
    }
  });
});
