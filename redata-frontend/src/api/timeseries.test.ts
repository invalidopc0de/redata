import { describe, expect, it } from 'vitest';
import {
  densityCappedBuckets,
  finestSampleIntervalMs,
  formatBytes,
  formatEpochMsUtc,
  formatUtcDateTime,
  formatUtcRange,
  formatUtcTime,
  fullRunBounds,
  parseEpochUs,
  plotRange,
  plotQueryRange,
  sampleIntervalMs,
  seriesLabels,
  toPlotChannels,
  toRFC3339,
  type PlotChannel,
  type SnapshotChannel,
} from './timeseries';

const ch = (id: string, over: Partial<PlotChannel> = {}): PlotChannel => ({
  id,
  name: 'ch',
  unit: null,
  sourceColumn: 'ch',
  rowCount: 10,
  tsMin: null,
  tsMax: null,
  runId: 'r1',
  runName: 'Run One',
  ...over,
});

describe('plotRange', () => {
  it('derives the range from the channels when there is no current one', () => {
    const range = plotRange(
      [
        ch('a', {
          tsMin: '2026-12-01T00:00:00Z',
          tsMax: '2026-12-01T00:09:59Z',
        }),
        ch('b', {
          tsMin: '2026-12-01T00:00:01Z',
          tsMax: '2026-12-01T00:09:58Z',
        }),
      ],
      null,
    );
    expect(range.from).toBe('2026-12-01T00:00:00.000000Z');
    expect(range.to).toBe('2026-12-01T00:09:59.000000Z');
  });

  it('widens a current range to cover added channels (union, not replace)', () => {
    const wider = plotRange(
      [
        ch('a', {
          tsMin: '2025-01-01T00:00:00Z',
          tsMax: '2025-01-01T00:59:59Z',
        }),
      ],
      { from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:09:59Z' },
    );
    expect(wider.from).toBe('2025-01-01T00:00:00.000000Z');
    expect(wider.to).toBe('2026-12-01T00:09:59.000000Z');
  });

  it('keeps the current range when channels sit inside it', () => {
    const same = plotRange(
      [
        ch('a', {
          tsMin: '2026-12-01T00:03:00Z',
          tsMax: '2026-12-01T00:04:00Z',
        }),
      ],
      { from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:09:59Z' },
    );
    expect(same).toEqual({
      from: '2026-12-01T00:00:00.000000Z',
      to: '2026-12-01T00:09:59.000000Z',
    });
  });

  it('falls back to the last hour when nothing has bounds', () => {
    const range = plotRange([ch('a')], null);
    const spanMs = Date.parse(range.to) - Date.parse(range.from);
    expect(spanMs).toBe(3600 * 1000);
    expect(Date.now() - Date.parse(range.to)).toBeLessThan(5000);
  });
});

describe('seriesLabels', () => {
  it('renders "name (unit)" and bare names without a unit', () => {
    expect(
      seriesLabels([
        ch('a', { name: 'thrust', unit: 'lbf' }),
        ch('b', { name: 'ego', unit: null }),
      ]),
    ).toEqual(['thrust (lbf)', 'ego']);
  });

  it('disambiguates colliding names with the run name', () => {
    const labels = seriesLabels([
      ch('a', { name: 'thrust', unit: 'lbf', runName: 'Fire #7' }),
      ch('b', { name: 'ego', runName: 'Fire #7' }),
      ch('c', { name: 'thrust', unit: 'lbf', runName: 'Fire #12' }),
    ]);
    expect(labels).toEqual(['thrust (lbf)', 'ego', 'thrust (lbf) — Fire #12']);
  });

  it('stays unique even for same-run collisions', () => {
    const labels = seriesLabels([
      ch('a', { name: 'thrust', runName: 'R' }),
      ch('b', { name: 'thrust', runName: 'R' }),
      ch('c', { name: 'thrust', runName: 'R' }),
    ]);
    expect(new Set(labels).size).toBe(3);
  });
});

describe('UTC formatting', () => {
  it('formats times and same-day ranges', () => {
    expect(formatUtcTime('2026-12-01T00:00:00Z')).toBe('00:00:00');
    expect(formatUtcRange('2026-12-01T00:00:00Z', '2026-12-01T00:09:59Z')).toBe(
      '00:00:00 → 00:09:59 UTC',
    );
  });

  it('falls back to dates across days and to an em dash for gaps', () => {
    expect(formatUtcRange('2026-12-01T23:59:00Z', '2026-12-02T00:01:00Z')).toBe(
      '2026-12-01 23:59:00 → 2026-12-02 00:01:00 UTC',
    );
    expect(formatUtcTime(null)).toBe('—');
    expect(formatUtcRange(null, '2026-12-01T00:00:00Z')).toBe('—');
    expect(formatUtcTime('not a date')).toBe('—');
  });
});

describe('formatBytes', () => {
  it('humanizes sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(15186)).toBe('14.8 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});

describe('parseEpochUs', () => {
  it('keeps the microsecond fraction Date.parse drops', () => {
    expect(parseEpochUs('2026-12-09T22:13:15Z')).toBe(1796854395000000);
    expect(parseEpochUs('2026-12-09T22:13:15.5Z')).toBe(1796854395500000);
    expect(parseEpochUs('2026-12-09T22:13:15.500001Z')).toBe(1796854395500001);
    // Past the sixth digit: truncated, matching the server's rendering.
    expect(parseEpochUs('2026-12-09T22:13:15.1239999Z')).toBe(1796854395123999);
  });

  it('returns null for shapes it cannot vouch for', () => {
    expect(parseEpochUs('not a date')).toBeNull();
    expect(parseEpochUs('2026-12-09T22:13:15+00:00')).toBeNull();
    expect(parseEpochUs('2026-12-09 22:13:15Z')).toBeNull();
  });
});

describe('toRFC3339', () => {
  it('converts epoch seconds at microsecond precision', () => {
    expect(toRFC3339(0)).toBe('1970-01-01T00:00:00.000000Z');
    expect(toRFC3339(1796083200)).toBe('2026-12-01T00:00:00.000000Z');
  });

  it('carries the microsecond fraction a sub-ms query needs', () => {
    expect(toRFC3339(1796854395.5)).toBe('2026-12-09T22:13:15.500000Z');
    expect(toRFC3339(1796854395.500001)).toBe(
      '2026-12-09T22:13:15.500001Z',
    );
    // One float ulp below the half-second (2^-22 at this magnitude):
    // the ×1e6 lands just under the µs grid and rounds back onto it.
    expect(toRFC3339(1796854395.5 - 2 ** -22)).toBe(
      '2026-12-09T22:13:15.500000Z',
    );
  });
});

describe('plotQueryRange', () => {
  it('passes a window at or above the floor through unchanged', () => {
    expect(plotQueryRange(0, 10)).toEqual({
      from: '1970-01-01T00:00:00.000000Z',
      to: '1970-01-01T00:00:00.010000Z',
    });
    expect(plotQueryRange(0, 0.001)).toEqual({
      from: '1970-01-01T00:00:00.000000Z',
      to: '1970-01-01T00:00:00.000001Z',
    });
  });

  it('widens a sub-floor lens about its centre to one microsecond', () => {
    // A 0.4µs lens: below the storage floor, so the query widens about
    // its centre to the 1µs the bounds can carry. Parsed at µs — the
    // widened bounds are sub-ms, where Date.parse floors.
    const range = plotQueryRange(5.0, 5.0004);
    const from = parseEpochUs(range.from)!;
    const to = parseEpochUs(range.to)!;
    expect(to - from).toBe(1);
    expect((from + to) / 2000).toBeCloseTo(5.0002, 3);
  });
});

describe('toPlotChannels', () => {
  // The snapshot-seed mapping (plot-link D4): frozen catalog rows carry
  // every field the plot's channel shape requires — a direct field copy, no
  // resolution and no invented data (the channel selections never included
  // createdAt).
  const frozenRow = (over: Partial<SnapshotChannel> = {}): SnapshotChannel => ({
    id: 'ch-thrust',
    name: 'thrust',
    unit: 'lbf',
    sourceColumn: 'thrust [lbf]',
    rowCount: 600,
    tsMin: '2026-12-01T00:00:00Z',
    tsMax: '2026-12-01T00:09:59Z',
    runId: 'run-1',
    runName: 'Static Fire #7',
    ...over,
  });

  it('maps frozen rows field-for-field onto the plot channel shape', () => {
    expect(toPlotChannels([frozenRow()])).toEqual([
      {
        id: 'ch-thrust',
        name: 'thrust',
        unit: 'lbf',
        sourceColumn: 'thrust [lbf]',
        rowCount: 600,
        tsMin: '2026-12-01T00:00:00Z',
        tsMax: '2026-12-01T00:09:59Z',
        runId: 'run-1',
        runName: 'Static Fire #7',
      },
    ]);
  });

  it('keeps the captured labels (renames after capture must not leak in)', () => {
    // The frozen row's name is what the session labels chips from — even
    // when the live catalog since renamed the channel.
    const [mapped] = toPlotChannels([frozenRow({ name: 'captured-name' })]);
    expect(mapped.name).toBe('captured-name');
    expect(seriesLabels([mapped])).toEqual(['captured-name (lbf)']);
  });

  it('preserves nullable catalog fields', () => {
    const [mapped] = toPlotChannels([
      frozenRow({ unit: null, rowCount: null, tsMin: null, tsMax: null }),
    ]);
    expect(mapped.unit).toBeNull();
    expect(mapped.rowCount).toBeNull();
    expect(mapped.tsMin).toBeNull();
    expect(mapped.tsMax).toBeNull();
  });
});

describe('formatUtcDateTime', () => {
  it('renders the snapshot captured stamp in UTC', () => {
    expect(formatUtcDateTime('2026-12-06T10:20:30.123Z')).toBe(
      '2026-12-06 10:20:30 UTC',
    );
  });

  it('falls back to an em dash for missing or unparseable input', () => {
    expect(formatUtcDateTime(null)).toBe('—');
    expect(formatUtcDateTime(undefined)).toBe('—');
    expect(formatUtcDateTime('not a date')).toBe('—');
  });
});

describe('formatEpochMsUtc', () => {
  it('renders a whole-second stamp without a fraction', () => {
    expect(formatEpochMsUtc(Date.UTC(2026, 11, 6, 10, 20, 30))).toBe(
      '2026-12-06 10:20:30 UTC',
    );
  });

  it('renders the sub-second position at microsecond precision', () => {
    const sec = Date.UTC(2026, 11, 6, 10, 20, 30);
    expect(formatEpochMsUtc(sec + 0.001)).toBe('2026-12-06 10:20:30.000001 UTC');
    expect(formatEpochMsUtc(sec + 0.5)).toBe('2026-12-06 10:20:30.000500 UTC');
    expect(formatEpochMsUtc(sec + 215.3)).toBe('2026-12-06 10:20:30.215300 UTC');
  });

  it('rounds the float noise to the nearest µs and rolls the second over', () => {
    const sec = Date.UTC(2026, 11, 6, 10, 20, 30, 999);
    // 999.0006 ms into the minute: the fraction rounds to …999001 µs.
    expect(formatEpochMsUtc(sec + 0.0006)).toBe('2026-12-06 10:20:30.999001 UTC');
    // A hair under the next second rounds up onto it, fraction dropped.
    expect(formatEpochMsUtc(Date.UTC(2026, 11, 6, 10, 20, 31) - 0.0001)).toBe(
      '2026-12-06 10:20:31 UTC',
    );
  });

  it('falls back to an em dash for non-finite input', () => {
    expect(formatEpochMsUtc(Number.NaN)).toBe('—');
    expect(formatEpochMsUtc(Number.POSITIVE_INFINITY)).toBe('—');
  });
});

describe('fullRunBounds', () => {
  const ch = (id: string, over: Partial<PlotChannel> = {}): PlotChannel => ({
    id,
    name: 'ch',
    unit: null,
    sourceColumn: 'ch',
    rowCount: 10,
    tsMin: null,
    tsMax: null,
    runId: 'r1',
    runName: 'Run One',
    ...over,
  });

  it('unions the channels catalog bounds in epoch ms', () => {
    const a = ch('a', {
      tsMin: '2026-12-01T00:00:00Z',
      tsMax: '2026-12-01T00:10:00Z',
    });
    const b = ch('b', {
      tsMin: '2025-12-31T23:59:00Z',
      tsMax: '2026-12-02T00:00:00Z',
    });
    // A channel without bounds contributes nothing; the union still holds.
    expect(
      fullRunBounds([a, ch('c'), b]),
    ).toEqual([
      Date.parse('2025-12-31T23:59:00Z'),
      Date.parse('2026-12-02T00:00:00Z'),
    ]);
  });

  it('returns null when no channel carries usable bounds', () => {
    expect(fullRunBounds([])).toBeNull();
    expect(fullRunBounds([ch('a'), ch('b', { tsMin: 'nope' })])).toBeNull();
  });
});

describe('density floor', () => {
  const SPAN_599S = {
    from: '2026-12-01T00:00:00Z',
    to: '2026-12-01T00:09:59Z',
  };
  // 600 samples over 599s: the fixture run's shape, a 1 Hz channel.
  const slow = ch('slow', {
    rowCount: 600,
    tsMin: SPAN_599S.from,
    tsMax: SPAN_599S.to,
  });

  it('derives the sample interval from the catalog row', () => {
    expect(sampleIntervalMs(slow)).toBe(1000);
  });

  it('returns null when the row cannot vouch for an interval', () => {
    const bounds = { tsMin: SPAN_599S.from, tsMax: SPAN_599S.to };
    expect(sampleIntervalMs(ch('a', { ...bounds, rowCount: null }))).toBeNull();
    expect(sampleIntervalMs(ch('a', { ...bounds, rowCount: 1 }))).toBeNull();
    // No bounds at all.
    expect(sampleIntervalMs(ch('a'))).toBeNull();
    // A zero span vouches for nothing.
    expect(
      sampleIntervalMs(
        ch('a', {
          rowCount: 10,
          tsMin: SPAN_599S.from,
          tsMax: SPAN_599S.from,
        }),
      ),
    ).toBeNull();
  });

  it('takes the finest interval across the plotted channels', () => {
    // 600000 samples over 599s: ~1ms — the fast end of a mixed plot.
    const fast = ch('fast', {
      rowCount: 600000,
      tsMin: SPAN_599S.from,
      tsMax: SPAN_599S.to,
    });
    expect(finestSampleIntervalMs([slow, ch('n'), fast])).toBeCloseTo(
      599000 / 599999,
      9,
    );
    // Channels without bounds are skipped; none vouching → null.
    expect(finestSampleIntervalMs([ch('n')])).toBeNull();
    expect(finestSampleIntervalMs([])).toBeNull();
  });

  it('caps the bucket count at what the span can fill', () => {
    // Pixel-derived 1200 over a 599s span at 1 Hz: 599 one-second buckets
    // are all the data can fill — the rest would be empty (null gaps).
    expect(densityCappedBuckets([slow], SPAN_599S, 1200)).toBe(599);
    // A narrower span caps harder: 180s → 180 buckets.
    expect(
      densityCappedBuckets(
        [slow],
        { from: SPAN_599S.from, to: '2026-12-01T00:03:00Z' },
        900,
      ),
    ).toBe(180);
    // A request already at or below the cap passes through.
    expect(densityCappedBuckets([slow], SPAN_599S, 300)).toBe(300);
    // A span below one interval never degenerates past a single bucket.
    expect(
      densityCappedBuckets(
        [slow],
        { from: SPAN_599S.from, to: '2026-12-01T00:00:00.5Z' },
        900,
      ),
    ).toBe(1);
  });

  it('lets the fastest channel keep the pixel density of a shared grid', () => {
    // The floor is the FINEST interval: a 6000-sample channel (~99.8ms)
    // plotted with the 1 Hz one still gets its full 900 pixel buckets —
    // the shared grid never goes finer than the fast channel's samples.
    const fast = ch('fast', {
      rowCount: 6000,
      tsMin: SPAN_599S.from,
      tsMax: SPAN_599S.to,
    });
    expect(densityCappedBuckets([slow, fast], SPAN_599S, 900)).toBe(900);
  });

  it('caps the grid at the span in microseconds — the storage floor', () => {
    // A 300µs window over a 1ns-interval channel: the sample floor would
    // ask for 300000 buckets, the pixels for 700 — the server's 1µs
    // bucket width floors the grid to the window's own width instead.
    const micro = ch('micro', {
      rowCount: 300001,
      tsMin: '2026-12-01T00:00:00.000000Z',
      tsMax: '2026-12-01T00:00:00.000300Z',
    });
    expect(
      densityCappedBuckets(
        [micro],
        { from: micro.tsMin!, to: micro.tsMax! },
        700,
      ),
    ).toBe(300);
    // A 1µs window: a single bucket — the grid is the window.
    expect(
      densityCappedBuckets(
        [micro],
        {
          from: '2026-12-01T00:00:00.000000Z',
          to: '2026-12-01T00:00:00.000001Z',
        },
        700,
      ),
    ).toBe(1);
  });

  it('passes the request through when no channel vouches for an interval', () => {
    expect(densityCappedBuckets([ch('a')], SPAN_599S, 1200)).toBe(1200);
  });
});
