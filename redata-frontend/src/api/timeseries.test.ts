import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatUtcRange,
  formatUtcTime,
  plotRange,
  seriesLabels,
  toRFC3339,
  type PlotChannel,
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
