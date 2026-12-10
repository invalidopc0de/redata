import { describe, expect, it } from 'vitest';
import type { SeriesResult } from '@/api/timeseries';
import {
  ROW_CHANNEL_CAP,
  ROW_MIN_HEIGHT,
  flattenRows,
  mergeIntoRow,
  moveChannelToRow,
  newRow,
  removeChannelFromRows,
  reorderRows,
  rowOfChannel,
  valuesAtCursorTime,
} from './rowModel';

/** A series fixture on a 1-second grid starting at epoch s0. */
function seriesFixture(
  id: string,
  values: (number | null)[],
  s0 = 1_796_429_580,
): SeriesResult {
  const timestamps = values.map((_, i) => s0 + i);
  return {
    channel: { id, name: id, unit: null },
    timestamps,
    values,
    valuesMin: [...values],
    valuesMax: [...values],
  };
}

describe('row model', () => {
  it('flattens in row order and locates a channel', () => {
    const rows = [newRow(['a', 'b'], 'r1'), newRow(['c'], 'r2')];
    expect(flattenRows(rows)).toEqual(['a', 'b', 'c']);
    expect(rowOfChannel(rows, 'c')?.id).toBe('r2');
    expect(rowOfChannel(rows, 'zzz')).toBeNull();
  });

  it('merges a channel into an existing row', () => {
    const rows = [newRow(['a'], 'r1'), newRow(['b'], 'r2')];
    const result = mergeIntoRow(rows, 'r1', 'b');
    expect(result.error).toBeNull();
    // The source row empties and leaves with its last channel.
    expect(result.rows.map((r) => r.channelIds)).toEqual([['a', 'b']]);
  });

  it('moves a plotted channel instead of duplicating it', () => {
    const rows = [newRow(['a', 'b'], 'r1'), newRow(['c'], 'r2')];
    const result = mergeIntoRow(rows, 'r2', 'b');
    expect(result.error).toBeNull();
    expect(result.rows.map((r) => r.channelIds)).toEqual([['a'], ['c', 'b']]);
    expect(flattenRows(result.rows)).toEqual(['a', 'c', 'b']);
  });

  it('rejects an over-cap merge with a visible reason and touches nothing', () => {
    const full = newRow(
      Array.from({ length: ROW_CHANNEL_CAP }, (_, i) => `c${i}`),
      'r1',
    );
    const rows = [full, newRow(['x'], 'r2')];
    const result = mergeIntoRow(rows, 'r1', 'x');
    expect(result.error).toContain(String(ROW_CHANNEL_CAP));
    expect(result.rows).toBe(rows);
  });

  it('rejects a merge of a channel the row already holds', () => {
    const rows = [newRow(['a'], 'r1')];
    const result = mergeIntoRow(rows, 'r1', 'a');
    expect(result.error).toContain('already');
    expect(result.rows).toBe(rows);
  });

  it('rejects a merge into an unknown row', () => {
    const rows = [newRow(['a'], 'r1')];
    expect(mergeIntoRow(rows, 'nope', 'b').error).toBe('Row not found');
  });

  it('drops a row that loses its last channel', () => {
    const rows = [newRow(['a', 'b'], 'r1'), newRow(['c'], 'r2')];
    expect(removeChannelFromRows(rows, 'c')).toEqual([
      { id: 'r1', kind: 'numeric', channelIds: ['a', 'b'] },
    ]);
    expect(removeChannelFromRows(rows, 'a')).toEqual([
      { id: 'r1', kind: 'numeric', channelIds: ['b'] },
      { id: 'r2', kind: 'numeric', channelIds: ['c'] },
    ]);
  });

  it('moves a channel onto a row, out to a fresh row, or nowhere', () => {
    const rows = [newRow(['a'], 'r1'), newRow(['b'], 'r2')];
    const onto = moveChannelToRow(rows, 'a', 'r2');
    // The emptied source row leaves with its last channel.
    expect(onto.rows.map((r) => r.channelIds)).toEqual([['b', 'a']]);
    expect(removeChannelFromRows(onto.rows, 'a')).toEqual([
      { id: 'r2', kind: 'numeric', channelIds: ['b'] },
    ]);

    const out = moveChannelToRow(rows, 'a', null);
    expect(out.error).toBeNull();
    expect(out.rows).toHaveLength(2);
    expect(out.rows[1].channelIds).toEqual(['a']);

    const same = moveChannelToRow(rows, 'a', 'r1');
    expect(same.rows).toBe(rows);
    const capped = moveChannelToRow(
      [
        newRow(['a'], 'r1'),
        newRow(Array.from({ length: ROW_CHANNEL_CAP }, (_, i) => `c${i}`), 'r2'),
      ],
      'a',
      'r2',
    );
    expect(capped.error).toContain(String(ROW_CHANNEL_CAP));
    expect(capped.rows).toHaveLength(2);
  });
});

describe('valuesAtCursorTime', () => {
  it('snaps to the nearest bucket holding a value, ties to the left', () => {
    const a = seriesFixture('a', [1, 2, 3]);
    const b = seriesFixture('b', [null, 20, null]);
    // Union axis: 1796429580..582 s. Cursor midway between 580 and 581:
    // bucket 580 holds a value in both, 581 holds b only — nearest wins.
    const at = valuesAtCursorTime([a, b], (1_796_429_580 + 0.2) * 1000);
    expect(at.x).toBe(1_796_429_580_000);
    expect(at.values).toEqual([1, null]);
    const mid = valuesAtCursorTime([a, b], (1_796_429_580 + 0.6) * 1000);
    expect(mid.values).toEqual([2, 20]);
  });

  it('reports null values where every bucket is empty and null x with no data', () => {
    const a = seriesFixture('a', [null, null]);
    expect(valuesAtCursorTime([a], 1_796_429_580_000).values).toEqual([null]);
    expect(valuesAtCursorTime([], 0)).toEqual({ x: null, values: [] });
  });

  it('aligns a channel missing from the axis to null cells', () => {
    const a = seriesFixture('a', [1, 2]);
    const late = seriesFixture('late', [null, null, 9], 1_796_429_581);
    // Nearest data row to 582.9 s is the 583 s bucket (late's 9); `a` has
    // no bucket there and reads null — the union axis's alignment.
    const at = valuesAtCursorTime([a, late], (1_796_429_582 + 0.9) * 1000);
    expect(at.values).toEqual([null, 9]);
  });

  it('clamps a cursor outside the data range to the first or last data row', () => {
    const a = seriesFixture('a', [1, 2, 3]);
    // Buckets sit at s0, s0+1, s0+2 seconds; a cursor far outside the
    // range clamps to the ends rather than reporting null.
    const before = valuesAtCursorTime([a], (1_796_429_580 - 100) * 1000);
    expect(before.values).toEqual([1]);
    const after = valuesAtCursorTime([a], (1_796_429_580 + 100) * 1000);
    expect(after.values).toEqual([3]);
  });
});

describe('reorderRows', () => {
  const rows = () => [newRow(['a'], 'r1'), newRow(['b'], 'r2'), newRow(['c'], 'r3')];

  it('moves the dragged row below the target on a lower-half drop', () => {
    expect(reorderRows(rows(), 'r1', 'r3', true).map((r) => r.id)).toEqual([
      'r2',
      'r3',
      'r1',
    ]);
  });

  it('moves the dragged row above the target on an upper-half drop', () => {
    expect(reorderRows(rows(), 'r3', 'r1', false).map((r) => r.id)).toEqual([
      'r3',
      'r1',
      'r2',
    ]);
    // A middle row dropping above its neighbour swaps just the pair.
    expect(reorderRows(rows(), 'r2', 'r3', false).map((r) => r.id)).toEqual([
      'r1',
      'r2',
      'r3',
    ]);
    expect(
      reorderRows(rows(), 'r3', 'r2', false).map((r) => r.id),
    ).toEqual(['r1', 'r3', 'r2']);
  });

  it('leaves the stack untouched for a self-drop or an unknown id', () => {
    const stack = rows();
    expect(reorderRows(stack, 'r2', 'r2', true)).toBe(stack);
    expect(reorderRows(stack, 'r9', 'r1', true)).toBe(stack);
    expect(reorderRows(stack, 'r1', 'r9', true)).toBe(stack);
  });
});

describe('ROW_MIN_HEIGHT', () => {
  it('pins the numeric minimum; the Record type is what forces a new kind to declare one', () => {
    // The map is keyed by the kind discriminator: adding a kind without a
    // minimum is a type error, so the runtime assertion only pins the
    // shipped value.
    expect(ROW_MIN_HEIGHT.numeric).toBe(180);
  });
});
