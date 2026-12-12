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
  type Row,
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
      { id: 'r1', kind: 'numeric', channelIds: ['a', 'b'], collapsedChannelIds: [], folded: false },
    ]);
    expect(removeChannelFromRows(rows, 'a')).toEqual([
      { id: 'r1', kind: 'numeric', channelIds: ['b'], collapsedChannelIds: [], folded: false },
      { id: 'r2', kind: 'numeric', channelIds: ['c'], collapsedChannelIds: [], folded: false },
    ]);
  });

  it('starts a new row with nothing collapsed', () => {
    expect(newRow(['a']).collapsedChannelIds).toEqual([]);
  });

  it('keeps the collapsed channel in the query — collapse is view state', () => {
    // The collapsed set never touches channelIds: the row's query shape
    // is unchanged (expanding is instant, no re-query), and the flat
    // channel list — what capture carries — keeps the collapsed channel
    // (a snapshot carries the whole row).
    const row = { ...newRow(['a', 'b'], 'r1'), collapsedChannelIds: ['b'] };
    expect(row.channelIds).toEqual(['a', 'b']);
    expect(flattenRows([row])).toEqual(['a', 'b']);
  });

  it('a channel leaving a row leaves its collapsed flag behind', () => {
    // The flag names a channel IN the row: a stale id would only rot.
    const withFlag = (ids: string[], id: string, collapsed: string[]): Row => ({
      ...newRow(ids, id),
      collapsedChannelIds: collapsed,
    });

    // A move: the source row loses the flag with the channel; the target
    // row's own flags are untouched (the merged channel arrives visible).
    const moved = moveChannelToRow(
      [withFlag(['a', 'b'], 'r1', ['b']), newRow(['c'], 'r2')],
      'b',
      'r2',
    );
    expect(moved.error).toBeNull();
    expect(moved.rows[0].collapsedChannelIds).toEqual([]);
    expect(moved.rows[1].collapsedChannelIds).toEqual([]);

    // A merge: the same — the source branch prunes the flag.
    const merged = mergeIntoRow(
      [withFlag(['a', 'b'], 'r1', ['b']), newRow(['c'], 'r2')],
      'r2',
      'b',
    );
    expect(merged.error).toBeNull();
    expect(merged.rows[0].collapsedChannelIds).toEqual([]);

    // A plain removal: the flag goes with the channel.
    const dropped = removeChannelFromRows([withFlag(['a', 'b'], 'r1', ['b'])], 'b');
    expect(dropped[0].collapsedChannelIds).toEqual([]);
  });

  it('starts a new row unfolded', () => {
    expect(newRow(['a']).folded).toBe(false);
  });

  it('merging or dropping onto a folded row RESTORES it', () => {
    // A drop means the user wants to see the channel land — not add a
    // hidden member (item 18). The drop path (moveChannelToRow — what
    // Explore's addChannels calls for every tree drag) and the merge
    // path both clear the target's fold flag.
    const folded = (ids: string[], id: string): Row => ({
      ...newRow(ids, id),
      folded: true,
    });
    const dropped = moveChannelToRow(
      [folded(['a'], 'r1'), newRow(['b'], 'r2')],
      'b',
      'r1',
    );
    expect(dropped.error).toBeNull();
    expect(dropped.rows[0].folded).toBe(false);

    const merged = mergeIntoRow(
      [folded(['a'], 'r1'), newRow(['b'], 'r2')],
      'r1',
      'b',
    );
    expect(merged.error).toBeNull();
    expect(merged.rows[0].folded).toBe(false);
  });

  it('reordering preserves the fold flag; row-preserving ops keep it', () => {
    const rows = [
      { ...newRow(['a'], 'r1'), folded: true },
      newRow(['b'], 'r2'),
    ];
    const reordered = reorderRows(rows, 'r1', 'r2', true);
    expect(reordered.map((r) => r.folded)).toEqual([false, true]);
    // Removing an unrelated channel leaves the folded row's flag intact.
    const afterRemove = removeChannelFromRows(rows, 'zzz');
    expect(afterRemove[0].folded).toBe(true);
  });

  it('moves a channel onto a row, out to a fresh row, or nowhere', () => {
    const rows = [newRow(['a'], 'r1'), newRow(['b'], 'r2')];
    const onto = moveChannelToRow(rows, 'a', 'r2');
    // The emptied source row leaves with its last channel.
    expect(onto.rows.map((r) => r.channelIds)).toEqual([['b', 'a']]);
    expect(removeChannelFromRows(onto.rows, 'a')).toEqual([
      { id: 'r2', kind: 'numeric', channelIds: ['b'], collapsedChannelIds: [], folded: false },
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
  it('floors to the latest data row at or before the cursor, never the nearer neighbour', () => {
    const a = seriesFixture('a', [1, 2, 3]);
    const b = seriesFixture('b', [null, 20, null]);
    // Union axis: 1796429580..582 s, every bucket a data row (a holds a
    // value in all three). A cursor at +0.6 s floors to the +0 s row — the
    // nearest snap would have jumped forward to +1 s.
    const at = valuesAtCursorTime([a, b], (1_796_429_580 + 0.6) * 1000);
    expect(at.x).toBe(1_796_429_580_000);
    expect(at.values).toEqual([1, null]);
    // Exactly on a row, and between rows, both floor to that row / the
    // earlier one.
    const exact = valuesAtCursorTime([a, b], (1_796_429_581 + 0.0) * 1000);
    expect(exact.values).toEqual([2, 20]);
    const between = valuesAtCursorTime([a, b], (1_796_429_581 + 0.4) * 1000);
    expect(between.values).toEqual([2, 20]);
  });

  it('reports null values where every bucket is empty and null x with no data', () => {
    const a = seriesFixture('a', [null, null]);
    expect(valuesAtCursorTime([a], 1_796_429_580_000).values).toEqual([null]);
    expect(valuesAtCursorTime([], 0)).toEqual({ x: null, values: [] });
  });

  it('aligns a channel missing from the floored row to null cells', () => {
    const a = seriesFixture('a', [1, 2]);
    const late = seriesFixture('late', [null, null, 9], 1_796_429_581);
    // Data rows: 580 (a), 581 (a), 583 (late). A cursor at 582.9 floors to
    // 581 — a reads 2, late (empty there) reads null. Past 583 the floor is
    // 583, where `a` has no bucket and reads null (the union alignment).
    const at = valuesAtCursorTime([a, late], (1_796_429_582 + 0.9) * 1000);
    expect(at.values).toEqual([2, null]);
    const past = valuesAtCursorTime([a, late], (1_796_429_583 + 0.5) * 1000);
    expect(past.values).toEqual([null, 9]);
  });

  it('reports null x before the first data row and clamps to the last after it', () => {
    const a = seriesFixture('a', [1, 2, 3]);
    // Buckets sit at s0, s0+1, s0+2 seconds. A cursor BEFORE the first data
    // row floors onto nothing: null x (the row's secondary cursor hides) and
    // all-null values. A cursor past the last row clamps to it.
    const before = valuesAtCursorTime([a], (1_796_429_580 - 100) * 1000);
    expect(before.x).toBeNull();
    expect(before.values).toEqual([null]);
    const after = valuesAtCursorTime([a], (1_796_429_580 + 100) * 1000);
    expect(after.x).toBe((1_796_429_580 + 2) * 1000);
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
