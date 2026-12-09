import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatUtcDateTime,
  formatUtcRange,
  formatUtcTime,
  fullRunBounds,
  plotRange,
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
    expect(range.from).toBe('2026-12-01T00:00:00.000Z');
    expect(range.to).toBe('2026-12-01T00:09:59.000Z');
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
    expect(wider.from).toBe('2025-01-01T00:00:00.000Z');
    expect(wider.to).toBe('2026-12-01T00:09:59.000Z');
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
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-01T00:09:59.000Z',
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

describe('toRFC3339', () => {
  it('converts epoch seconds', () => {
    expect(toRFC3339(0)).toBe('1970-01-01T00:00:00.000Z');
    expect(toRFC3339(1796083200)).toBe('2026-12-01T00:00:00.000Z');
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
