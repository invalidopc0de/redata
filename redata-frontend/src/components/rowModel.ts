import type { SeriesResult } from '@/api/timeseries';

/**
 * The row stack's data model (row-plot design D1/D9): a row is a group of
 * channels sharing one auto-scaled axis and one legend. The `kind`
 * discriminator is the seam for future row types (enum text lanes, log
 * lines, digital buses); slice 1 ships `numeric` only, and the stack
 * dispatches rendering by kind so a new kind never touches the numeric
 * path.
 */
export interface Row {
  id: string;
  kind: 'numeric';
  /** The row's channels, in legend order. */
  channelIds: string[];
  /**
   * The channels this row renders HIDDEN (item 17): the legend entry
   * becomes a dimmed pill and the plot's y frame refits to the visible
   * channels. VIEW state only — the row's query shape is unchanged (the
   * collapsed channels stay in the query; expanding is instant, no
   * re-query), and capture carries the whole row. Session-only, like the
   * rows themselves.
   */
  collapsedChannelIds: string[];
  /**
   * The row is folded to a header strip (item 18) — the manual collapse,
   * DISTINCT from focus mode and INDEPENDENT of it: the flag survives
   * focus cycles (collapse a row, focus another, exit focus — the row
   * returns as a strip, not full height). The folded row gives up its
   * share of the plot area; the remaining rows absorb it. Merging a
   * channel onto a folded row RESTORES it (a drop means the user wants
   * to see it land). Session-only view state: removal kills the flag
   * with the row, and snapshots capture the flat channel list unchanged.
   */
  folded: boolean;
}

/**
 * A row holds at most the series query's channel cap — the server rejects
 * more, so the stack rejects at the drop instead (REQ-ts.row-merge).
 */
export const ROW_CHANNEL_CAP = 20;

/**
 * The minimum rendered height of a row, by kind (px) — REQ-ts.row-arrange:
 * rows never shrink below their kind's minimum, and a stack taller than the
 * plot area scrolls as a list instead. Each future row kind declares its own
 * (a log lane wants more lines, a bus lane fewer).
 */
export const ROW_MIN_HEIGHT: Record<Row['kind'], number> = {
  numeric: 180,
};

let rowCounter = 0;

/** A row's query state: the series the stack holds for it, its lifecycle,
 * and the effective bucket count the deadband compares against. */
export interface RowData {
  series: SeriesResult[] | null;
  status: 'idle' | 'loading' | 'ok' | 'error';
  error: string | null;
  buckets: number;
}

/** A fresh row id; tests may pass one explicitly for determinism. */
export function newRowId(): string {
  rowCounter += 1;
  return `row-${rowCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

/** A new numeric row over the given channels. */
export function newRow(channelIds: string[], id?: string): Row {
  return {
    id: id ?? newRowId(),
    kind: 'numeric',
    channelIds: [...channelIds],
    collapsedChannelIds: [],
    folded: false,
  };
}

/** Every channel id in the stack, in row order — the flat plotted list. */
export function flattenRows(rows: Row[]): string[] {
  return rows.flatMap((r) => r.channelIds);
}

/** The row holding a channel, or null when it is not plotted. */
export function rowOfChannel(rows: Row[], channelId: string): Row | null {
  return rows.find((r) => r.channelIds.includes(channelId)) ?? null;
}

export type RowMutationResult = { rows: Row[]; error: string | null };

/**
 * Add a channel to an existing row (a merge). A channel lives in exactly
 * one row: when it is already plotted elsewhere it is MOVED into this row,
 * so a merge never duplicates. An over-cap row rejects with a visible
 * reason and leaves the stack untouched.
 */
export function mergeIntoRow(
  rows: Row[],
  rowId: string,
  channelId: string,
): RowMutationResult {
  const target = rows.find((r) => r.id === rowId);
  if (!target) return { rows, error: 'Row not found' };
  if (target.channelIds.includes(channelId)) {
    return { rows, error: `${channelId} is already in this row` };
  }
  if (target.channelIds.length >= ROW_CHANNEL_CAP) {
    return {
      rows,
      error: `A row holds at most ${ROW_CHANNEL_CAP} channels`,
    };
  }
  return {
    // A merge moves the channel out of its old row; a source row left
    // empty leaves the stack with it (a channel lives in exactly one
    // row). The channel's collapsed flag leaves with it — the target
    // row's own flags are untouched (the merged channel arrives visible:
    // a drop means the user wants to see it land). Merging onto a FOLDED
    // row restores it for the same reason (item 18).
    rows: rows
      .map((r) =>
        r.id === rowId
          ? { ...r, channelIds: [...r.channelIds, channelId], folded: false }
          : r.channelIds.includes(channelId)
            ? {
                ...r,
                channelIds: r.channelIds.filter((id) => id !== channelId),
                collapsedChannelIds: r.collapsedChannelIds.filter(
                  (id) => id !== channelId,
                ),
              }
            : r,
      )
      .filter((r) => r.channelIds.length > 0),
    error: null,
  };
}

/**
 * Drop a channel from the stack; a row left empty is removed with it.
 * Returns null error always — removal never fails. A channel leaving a
 * row also leaves its collapsed flag behind (the flag names a channel IN
 * the row; a stale id would only rot).
 */
export function removeChannelFromRows(
  rows: Row[],
  channelId: string,
): Row[] {
  return rows
    .map((r) => ({
      ...r,
      channelIds: r.channelIds.filter((id) => id !== channelId),
      collapsedChannelIds: r.collapsedChannelIds.filter((id) => id !== channelId),
    }))
    .filter((r) => r.channelIds.length > 0);
}

/**
 * Move a channel into `targetRowId`, or out to its own new row when the
 * target is null (a drop on empty plot space). The cap applies to the
 * target row; a rejected move leaves the stack untouched.
 */
export function moveChannelToRow(
  rows: Row[],
  channelId: string,
  targetRowId: string | null,
): RowMutationResult {
  const source = rowOfChannel(rows, channelId);
  if (targetRowId === null) {
    const without = removeChannelFromRows(rows, channelId);
    return { rows: [...without, newRow([channelId])], error: null };
  }
  const target = rows.find((r) => r.id === targetRowId);
  if (!target) return { rows, error: 'Row not found' };
  if (source?.id === targetRowId) return { rows, error: null };
  if (target.channelIds.length >= ROW_CHANNEL_CAP) {
    return {
      rows,
      error: `A row holds at most ${ROW_CHANNEL_CAP} channels`,
    };
  }
  const without = removeChannelFromRows(rows, channelId);
  return {
    // Dropping onto a FOLDED row restores it (item 18): a drop means the
    // user wants to see the channel land, not add a hidden member.
    rows: without.map((r) =>
      r.id === targetRowId
        ? { ...r, channelIds: [...r.channelIds, channelId], folded: false }
        : r,
    ),
    error: null,
  };
}

/**
 * Reorder the stack by dragging a row onto another (REQ-ts.row-arrange):
 * the dragged row takes the target's slot — `after` picks the drop on the
 * target's lower half (below it), otherwise above. Dropping a row on
 * itself, or an unknown id, leaves the stack untouched (same reference).
 */
export function reorderRows(
  rows: Row[],
  dragId: string,
  targetId: string,
  after: boolean,
): Row[] {
  if (dragId === targetId) return rows;
  const from = rows.findIndex((r) => r.id === dragId);
  const to = rows.findIndex((r) => r.id === targetId);
  if (from < 0 || to < 0) return rows;
  const next = rows.filter((r) => r.id !== dragId);
  // The target's index shifts by one when the dragged row sat before it.
  const targetIdx = next.findIndex((r) => r.id === targetId);
  const insertAt = after ? targetIdx + 1 : targetIdx;
  next.splice(insertAt, 0, rows[from]);
  return next;
}

/**
 * The value readout at a cursor time (row-plot D4/D6, Fork F; the dual-cursor
 * amendment): for every series, the value of the row's LATEST data point at
 * or before the cursor time — a floor over the row's data rows (the buckets
 * holding a value in ANY channel), never a nearest snap. A pointer between
 * two data points therefore lands on the earlier one: the second cursor asks
 * "what was this channel doing at time T", and the answer is the last sample
 * the row actually holds at or before T, not the closer of the two neighbours.
 *
 * The floor targets data rows, not every axis bucket: a cursor before the
 * row's first data point reports a null x (the row's secondary cursor hides,
 * the legend reads em dash), and a cursor past the last point clamps to it.
 * A bucket with no sample for a given channel is null for that channel.
 */
export function valuesAtCursorTime(
  series: SeriesResult[],
  tMs: number,
): { x: number | null; values: (number | null)[] } {
  const axisSet = new Set<number>();
  for (const s of series) {
    for (const t of s.timestamps) axisSet.add(t * 1000);
  }
  const axis = [...axisSet].sort((a, b) => a - b);
  const empty = series.map(() => null);
  if (axis.length === 0) return { x: null, values: empty };

  // Per-channel columns aligned to the union axis (a channel missing from
  // the result contributes an all-null column, as the plot does).
  const columns = series.map((s) => {
    const at = new Map<number, number | null>();
    s.timestamps.forEach((t, i) => at.set(t * 1000, s.values[i] ?? null));
    return axis.map((t) => at.get(t) ?? null);
  });
  const dataRows: number[] = [];
  for (let i = 0; i < axis.length; i++) {
    if (columns.some((col) => col[i] !== null)) dataRows.push(i);
  }
  if (dataRows.length === 0) return { x: null, values: empty };

  // A cursor before the first data row has nothing to floor onto: null x
  // (the row's secondary cursor hides) and all-null values.
  if (tMs < axis[dataRows[0]]) return { x: null, values: empty };

  // The latest data row at or before the cursor (a cursor past the last row
  // clamps to it). Binary search over the sorted row indices.
  let lo = 0;
  let hi = dataRows.length - 1;
  let floor = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (axis[dataRows[mid]] <= tMs) {
      floor = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const idx = dataRows[floor];
  return { x: axis[idx], values: columns.map((col) => col[idx] ?? null) };
}
