import { describe, expect, it } from 'vitest';
import {
  fractionDigits,
  thinTickLabels,
  timeAxisLadder,
  timeAxisSplits,
  timeAxisValues,
  timeIncrFor,
} from './timeAxis';

const DAY = 86_400_000;

/**
 * The plot's dateOf shape: a Date whose LOCAL getters read as UTC — the
 * same shift uPlot's tzDate applies for 'Etc/UTC' — so the label tests
 * are machine-timezone independent.
 */
const utc = (ts: number): Date => {
  const d = new Date(ts);
  return new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
    d.getUTCMilliseconds(),
  );
};

describe('fractionDigits', () => {
  it('counts the exact decimal places of the increment in seconds', () => {
    expect(fractionDigits(1000)).toBe(0);
    expect(fractionDigits(15_000)).toBe(0);
    expect(fractionDigits(500)).toBe(1);
    expect(fractionDigits(100)).toBe(1);
    expect(fractionDigits(0.1)).toBe(4); // 100 µs
    expect(fractionDigits(0.05)).toBe(5); // 50 µs
    expect(fractionDigits(0.01)).toBe(5); // 10 µs — 1e-5 s
    expect(fractionDigits(0.001)).toBe(6); // 1 µs
    expect(fractionDigits(0.000001)).toBe(9); // 1 ns — the Phase-2 floor
  });
});

describe('timeIncrFor', () => {
  it('picks 50-µs ticks for a half-millisecond window at 1000 px', () => {
    // 10 ticks of ~100 px each: the finest entry whose 14-character
    // labels still fit the spacing.
    expect(timeIncrFor(0.5, 1000)).toBeCloseTo(0.05, 9);
  });

  it('picks 100-ms ticks for a one-second window at 1000 px', () => {
    expect(timeIncrFor(1000, 1000)).toBeCloseTo(100, 6);
  });

  it('never goes finer than the axis unit floor', () => {
    expect(timeIncrFor(0.0004, 1000)).toBeGreaterThanOrEqual(0.001);
  });

  it('grows coarser with the span', () => {
    const oneSec = timeIncrFor(1000, 1000);
    const tenSec = timeIncrFor(10_000, 1000);
    const hour = timeIncrFor(3_600_000, 1000);
    expect(tenSec).toBeGreaterThanOrEqual(oneSec);
    expect(hour).toBeGreaterThanOrEqual(tenSec);
  });

  it('reaches the calendar at multi-year spans', () => {
    const century = 100 * 365 * DAY;
    expect(timeIncrFor(century, 1000)).toBeGreaterThanOrEqual(365 * DAY);
  });

  it('survives a degenerate span or width', () => {
    expect(Number.isFinite(timeIncrFor(0, 1000))).toBe(true);
    expect(Number.isFinite(timeIncrFor(1000, 0))).toBe(true);
  });
});

describe('timeAxisSplits', () => {
  it('lays epoch-aligned 50-µs ticks across a sub-ms window', () => {
    const min = 1_796_854_395_500.02;
    const splits = timeAxisSplits(min, min + 0.5, 1000);
    expect(splits.length).toBeGreaterThanOrEqual(8);
    for (let i = 1; i < splits.length; i++) {
      // Positions are index-multiplied, but each product carries the
      // float ulp (~2.4e-4 ms) — the spacing holds to well under a µs.
      expect(splits[i] - splits[i - 1]).toBeCloseTo(0.05, 3);
    }
    for (const s of splits) {
      expect(s).toBeGreaterThanOrEqual(min - 0.001);
      expect(s).toBeLessThanOrEqual(min + 0.5 + 0.001);
    }
  });

  it('stays silent when no tick falls inside the window', () => {
    // A 0.3-µs window far below the axis floor: the chosen increment
    // (100 µs by label width) has no multiple inside it.
    expect(timeAxisSplits(0.0001, 0.0004, 1000)).toEqual([]);
  });

  it('aligns sub-day ticks to the epoch multiple, not the window', () => {
    // 22:13:15.250 over two hours: 10-minute epoch multiples (22:20
    // onward), twelve of them inside the window.
    const min = Date.UTC(2026, 10, 9, 22, 13, 15, 250);
    const splits = timeAxisSplits(min, min + 2 * 3_600_000, 1000);
    expect(splits.length).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < splits.length; i++) {
      expect(splits[i] - splits[i - 1]).toBeCloseTo(600_000, 3);
    }
    expect(splits[0] % 600_000).toBeCloseTo(0, 3);
  });

  it('walks whole months at month-scale spans', () => {
    const min = Date.UTC(2025, 11, 15);
    const max = Date.UTC(2026, 2, 15);
    const splits = timeAxisSplits(min, max, 400);
    expect(splits.length).toBe(3);
    expect(splits.map((s) => new Date(s).getUTCMonth())).toEqual([0, 1, 2]);
    for (const s of splits) {
      expect(new Date(s).getUTCDate()).toBe(1);
    }
  });

  it('walks whole years at year-scale spans', () => {
    const min = Date.UTC(2020, 5, 1);
    const max = Date.UTC(2030, 5, 1);
    const splits = timeAxisSplits(min, max, 300);
    expect(splits.length).toBe(5);
    expect(splits.map((s) => new Date(s).getUTCFullYear())).toEqual([
      2022, 2024, 2026, 2028, 2030,
    ]);
  });

  it('returns nothing for an empty or inverted window', () => {
    expect(timeAxisSplits(100, 100, 1000)).toEqual([]);
    expect(timeAxisSplits(200, 100, 1000)).toEqual([]);
    expect(timeAxisSplits(0, 1000, 0)).toEqual([]);
  });
});

describe('timeAxisValues', () => {
  const base = Date.UTC(2026, 10, 9, 22, 13, 15);

  it('labels a 100-µs grid with four fraction digits and clock-face omission', () => {
    // The consecutive-position differences carry float noise; the labels
    // still come out on the clean four-digit grid.
    const splits = [base + 215.3, base + 215.4, base + 215.5];
    expect(timeAxisValues(splits, utc)).toEqual([
      '22:13:15.2153',
      ':15.2154',
      ':15.2155',
    ]);
  });

  it('carries the full clock face where the minute rolls over (UR-1-3)', () => {
    // The minute rolls 13 → 14; the bare "14:00.0001" would read as a
    // different clock face (2 PM), so the hour comes back with it.
    const splits = [base + 44_999.9, base + 45_000.1];
    expect(timeAxisValues(splits, utc)).toEqual([
      '22:13:59.9999',
      '22:14:00.0001',
    ]);
  });

  it('shows the date at day scale, with the year on the first tick and a year change', () => {
    const splits = [
      Date.UTC(2026, 11, 30),
      Date.UTC(2026, 11, 31),
      Date.UTC(2027, 0, 1),
    ];
    expect(timeAxisValues(splits, utc)).toEqual([
      '2026-12-30',
      '12-31',
      '2027-01-01',
    ]);
  });

  it('labels the month and year regimes with their fixed forms', () => {
    const months = [
      Date.UTC(2025, 11, 1),
      Date.UTC(2026, 0, 1),
      Date.UTC(2026, 1, 1),
    ];
    expect(timeAxisValues(months, utc)).toEqual(['2025-12', '2026-01', '2026-02']);
    const years = [
      Date.UTC(2024, 0, 1),
      Date.UTC(2026, 0, 1),
      Date.UTC(2028, 0, 1),
    ];
    expect(timeAxisValues(years, utc)).toEqual(['2024', '2026', '2028']);
  });

  it('falls back to full µs digits for a lone split', () => {
    expect(timeAxisValues([base + 215.3], utc)).toEqual(['22:13:15.215300']);
  });
});

describe('timeAxisLadder', () => {
  it('pins both ends of the range: the walk alone stops short', () => {
    // The 15s walk over [0, 100s] ends at 90s — the ruler must reach the
    // 100s end as well.
    expect(timeAxisLadder(0, 100_000, 500)).toEqual([
      0, 15_000, 30_000, 45_000, 60_000, 75_000, 100_000,
    ]);
  });

  it('drops the interior tick crowding a pinned end', () => {
    // The 90s tick sits 50px from the 100s end — under one label spacing
    // (61.6px at this increment), so the edge wins and the tick drops.
    const ladder = timeAxisLadder(0, 100_000, 500);
    expect(ladder).not.toContain(90_000);
    // The next tick in stays clear (the walk's spacing is ≥ the same gap).
    expect(ladder).toContain(75_000);
  });

  it('reaches the exact end of a sub-second-deep run', () => {
    // The register's repro shape: a one-second run whose walk stops at
    // :02.8 against a 02.999999 end.
    const ladder = timeAxisLadder(2000, 2999.999, 500);
    expect(ladder[0]).toBe(2000);
    expect(ladder[ladder.length - 1]).toBe(2999.999);
    expect(ladder).toContain(2800);
  });

  it('leaves a walk that already lands on both ends alone', () => {
    expect(timeAxisLadder(0, 90_000, 500)).toEqual([
      0, 15_000, 30_000, 45_000, 60_000, 75_000, 90_000,
    ]);
  });

  it('returns nothing for a degenerate range or space', () => {
    expect(timeAxisLadder(5000, 5000, 100)).toEqual([]);
    expect(timeAxisLadder(0, 100_000, 0)).toEqual([]);
  });

  it('labels consistently with the splits it keeps', () => {
    const ladder = timeAxisLadder(0, 100_000, 500);
    expect(timeAxisValues(ladder, utc)).toHaveLength(ladder.length);
  });
});

describe('thinTickLabels', () => {
  // The no-DOM fallback measures a label at 7px per character, so the
  // boxes below are exact (an 8-character face is 56px wide). The margins
  // are wide enough that the real measured widths (ui-monospace at 12px)
  // thin to the same set.

  it('drops a label that would touch the previous kept one', () => {
    // The pinned first label hangs right of its tick: [0, 56]. The second
    // (also a full face) centres at 70 → [42, 98] — it touches. The
    // tick-to-tick gap clears the ladder's estimate; the glyphs do not.
    const labels = [
      'AAAAAAAA',
      'BBBBBBBB',
      'BB',
      'BB',
      'BB',
      'BBBBBBBB',
    ];
    const posOf = (i: number) => [0, 70, 140, 210, 280, 400][i];
    expect(thinTickLabels(labels.length, labels, posOf)).toEqual([
      0, 2, 3, 4, 5,
    ]);
  });

  it('the last label makes the previous kept one give way', () => {
    // The last hangs left of its tick: [94, 150]. The middle "BB" at 100
    // ([93, 107]) touches it — the middle gives way, the ends stay.
    const labels = ['AAAAAAAA', 'BB', 'BBBBBBBB'];
    const posOf = (i: number) => [0, 100, 150][i];
    expect(thinTickLabels(labels.length, labels, posOf)).toEqual([0, 2]);
  });

  it('passes one or two labels through untouched', () => {
    expect(thinTickLabels(0, [], () => 0)).toEqual([]);
    expect(thinTickLabels(1, ['A'], () => 0)).toEqual([0]);
    expect(thinTickLabels(2, ['AAAAAAAA', 'BBBBBBBB'], () => 0)).toEqual([
      0, 1,
    ]);
  });
});
