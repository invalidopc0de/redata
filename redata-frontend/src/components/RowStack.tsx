import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CaretDoubleUpIcon,
  CornersOutIcon,
  XIcon,
} from '@phosphor-icons/react';
import { fullRunBounds, seriesLabels, type PlotChannel } from '@/api/timeseries';
import type { Tag } from '@/api/tags';
import { timeAxisSplits, timeAxisValues, utcShiftedDate } from './timeAxis';
import RowPanel from './RowPanel';
import RunNavigator from './RunNavigator';
import {
  Y_AXIS_WIDTH,
  type TimeseriesPlotHandle,
} from './TimeseriesPlot';
import { ROW_MIN_HEIGHT, type Row, type RowData } from './rowModel';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Where the insertion line sits while a row is being dragged. */
interface ReorderState {
  dragId: string;
  overId: string | null;
  after: boolean;
}

/** The empty tag set: a stable identity so a row without tags does not
 *  churn the overlay's memo deps on every re-render. */
const NO_TAGS: Tag[] = [];

/**
 * The stack's shared time axis (design D5, REQ-ts.row-cursor): the timeAxis
 * ladder for the shared lens, rendered ONCE at the bottom of the stack.
 * Every row's own x-axis band is collapsed (TimeseriesPlot showXAxis
 * false), so this strip and the rows' gridlines are the stack's only time
 * chrome. Width rides a ResizeObserver on the strip itself; the tick scale
 * INSETS to the plot area's x-range (item 15): labels lay out within
 * [inset, width] — the rows' plot areas begin after the legend column and
 * the y-axis band, so a full-width scale would drift every label off its
 * gridline (up to the inset, landing under the legend chrome). The strip
 * keeps its full-width border for visual continuity; the chrome region
 * carries no ticks. The first/last labels clamp inward so neither escapes
 * the track. aria-hidden: the axis restates the gridlines the charts
 * already draw, and the legends carry the readable values.
 */
function StackTimeAxis({
  range,
  inset,
}: {
  range: [number, number] | null;
  /** The plot area's left edge relative to the strip (px) — measured
   *  from the rendered rows by RowStack, not re-derived from the legend's
   *  width class. */
  inset: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  // The strip's div exists only while a usable range is set, so the observer
  // (re)attaches on that transition: attaching once at mount would run
  // against no element and leave the ladder without a width.
  const hasStrip = range !== null && range[1] - range[0] > 0;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      // A fire with no entries carries nothing to read — keep the last
      // width rather than collapsing the ladder to none.
      if (w === undefined) return;
      setWidth((prev) => (prev === w ? prev : w));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasStrip]);

  if (range === null) return null;
  const [min, max] = range;
  const span = max - min;
  if (!(span > 0)) return null;
  // The track: the plot area's x-range within the strip. The ladder is
  // chosen against the track's width — the space labels actually have —
  // not the strip's, which includes the legend chrome.
  const trackWidth = Math.max(0, width - inset);
  const splits = trackWidth > 0 ? timeAxisSplits(min, max, trackWidth) : [];
  const labels = splits.length > 0 ? timeAxisValues(splits, utcShiftedDate) : [];
  // UR-1-3: validate the gap against the MEASURED glyph width — where the
  // spacing estimate undershoots, a label that would touch its neighbour
  // drops out (fused ticks read as one word). The range's ends stay pinned.
  const posOf = (i: number) => inset + ((splits[i] - min) / span) * trackWidth;
  const keep = thinTickLabels(splits.length, labels, posOf);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-testid="stack-time-axis"
      className="relative h-5 shrink-0 overflow-hidden border-t text-xs text-muted-foreground"
    >
      {keep.map((i) => (
        <span
          key={splits[i]}
          className="absolute top-0.5 whitespace-nowrap font-mono tabular-nums"
          style={{
            // The tick's position within the track, offset by the inset —
            // every label sits on its gridline (item 15).
            left: `${posOf(i)}px`,
            // Edge clamp: the first label hangs left of its tick and the
            // last hangs right, so neither escapes the track.
            transform:
              i === 0
                ? 'translateX(0)'
                : i === splits.length - 1
                  ? 'translateX(-100%)'
                  : 'translateX(-50%)',
          }}
        >
          {labels[i]}
        </span>
      ))}
    </div>
  );
}

// UR-1-3: the real glyph width of an axis label, measured — the tick spacing
// runs on an estimate (CHAR_PX), and this is the truth the gap is validated
// against. A module-level context keeps the canvas off the render path; a
// null context (no DOM) falls back to a monospace per-character estimate.
let labelMeasureCtx: CanvasRenderingContext2D | null | undefined;
function measureLabelPx(text: string): number {
  if (labelMeasureCtx === undefined) {
    labelMeasureCtx =
      typeof document === 'undefined'
        ? null
        : document.createElement('canvas').getContext('2d');
  }
  if (!labelMeasureCtx) return text.length * 7;
  labelMeasureCtx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
  return labelMeasureCtx.measureText(text).width;
}

/** The label indices to render: greedy left-to-right, dropping any label
 * that would touch the previous kept one (measured widths + a gap). The
 * first and last ticks stay — the range's ends are pinned; if the last would
 * touch the previous kept label, that one gives way instead. */
function thinTickLabels(
  count: number,
  labels: string[],
  posOf: (i: number) => number,
): number[] {
  if (count <= 2) return Array.from({ length: count }, (_, i) => i);
  const GAP = 6;
  const box = (i: number): [number, number] => {
    const pos = posOf(i);
    const w = measureLabelPx(labels[i]);
    if (i === 0) return [pos, pos + w];
    if (i === count - 1) return [pos - w, pos];
    return [pos - w / 2, pos + w / 2];
  };
  const keep: number[] = [0];
  let lastRight = box(0)[1];
  for (let i = 1; i < count - 1; i++) {
    const [left, right] = box(i);
    if (left >= lastRight + GAP) {
      keep.push(i);
      lastRight = right;
    }
  }
  const [lastLeft] = box(count - 1);
  if (keep.length > 1 && lastLeft < box(keep[keep.length - 1])[1] + GAP) {
    keep.pop();
  }
  keep.push(count - 1);
  return keep;
}

/**
 * The drop-target preview (REQ-ts.row-create, CDR feedback): the ghost row a
 * drop onto EMPTY plot space will create. A drop there appends a new row at
 * the END of the stack (moveChannelToRow with a null target), so the
 * placeholder footprints that landing — the same flex-1 + kind-minimum shape
 * a real row wrapper takes, reserving the space the new row will occupy. It
 * collapses when the drag ends (over a row, off the plot, or on drop), and
 * pointer-events-none so it can never steal the drop. The legend column is
 * only hinted (its width, divider, and a couple of muted lines) — the ghost
 * renders no legend.
 */
function DropPlaceholder() {
  return (
    <div
      data-testid="row-drop-placeholder"
      aria-hidden="true"
      className="pointer-events-none flex flex-1 border-2 border-dashed border-link/60 bg-muted/30"
      style={{ minHeight: ROW_MIN_HEIGHT.numeric }}
    >
      <div className="flex w-48 shrink-0 flex-col justify-center gap-1.5 border-r border-dashed border-link/40 px-2">
        <div className="h-2 w-20 rounded-sm bg-muted-foreground/25" />
        <div className="h-2 w-28 rounded-sm bg-muted-foreground/15" />
      </div>
    </div>
  );
}

interface RowStackProps {
  rows: Row[];
  /** The channel registry: every channel the stack has ever been given. */
  channelsById: Record<string, PlotChannel>;
  /** Per-row query state, keyed by row id. */
  rowsData: Record<string, RowData>;
  /** The focused row (focus mode), or null for the plain stack. */
  expandedId: string | null;
  /**
   * The stack's broadcast RAW pointer time (epoch ms) — the dual-cursor
   * amendment. Each row floors it to its own latest data point for its
   * legend + secondary cursor; the source row reads it raw.
   */
  pointerTime: number | null;
  /** The row the pointer hovers — the cursor's source. */
  sourceRowId: string | null;
  /** One plot operation at a time: row controls disable mid-transition. */
  busy: boolean;
  /** A tree drag is in flight: rows light up as drop surfaces. */
  dropActive: boolean;
  /** The dragged pointer is over the plot pane (drop targets live here). */
  dropHover: boolean;
  /** The row under the dragged channel, for the drop highlight. */
  hoverRowId: string | null;
  /** The seeded snapshot's frozen window (the seeded single row). */
  initialDateWindow?: [number, number] | null;
  /**
   * The open-window hints for the rows the latest add created (CDR item
   * 7): the stack's view window at the add's commit, keyed by row id. A
   * hinted row's plot opens at the hint instead of the queried extent —
   * the new row matches the zoom of the rows already on screen. Rows
   * without a hint (everything but the latest add's fresh rows) read
   * `initialDateWindow` as before.
   */
  newRowWindows?: Record<string, [number, number]> | null;
  /**
   * The shared lens (epoch ms) for the stack-bottom time axis (D5); null
   * hides the axis (an empty stack has no lens to speak for).
   */
  axisRange?: [number, number] | null;
  /**
   * The run navigator's per-event window write during a brush gesture
   * (CDR item 14): the interim broadcast — every row takes the window
   * live, so the stack follows during the drag (item 13's mechanism).
   */
  onNavigatorInterim: (range: [number, number]) => void;
  /**
   * The run navigator's settled window (CDR item 14): the shared zoom
   * path commits it — broadcast + lens + the triggering-set re-query.
   */
  onNavigatorCommit: (range: [number, number]) => void;
  onCursor: (rowId: string, t: number | null) => void;
  onToggleExpand: (rowId: string) => void;
  onRemoveRow: (rowId: string) => void;
  onZoomSettle: (rowId: string, range: [number, number]) => void;
  /**
   * Live visual sync (CDR item 13): a row's per-event window report — the
   * stack broadcasts it to the other rows immediately so they move together
   * DURING the gesture (the re-query stays at the settle).
   */
  onZoomInterim: (rowId: string, range: [number, number]) => void;
  /** Re-query a failed row on its own (D10). */
  onRetryRow: (rowId: string) => void;
  /**
   * Per-channel collapse (item 17): fold/unfold one channel's trace —
   * view state on the row, no re-query (collapsed channels stay in the
   * row's query; expanding is instant).
   */
  onToggleChannel: (rowId: string, channelId: string) => void;
  /** Unfold every collapsed channel of the row. */
  onExpandAllChannels: (rowId: string) => void;
  /**
   * Per-row manual collapse (item 18): fold JUST this row to a header
   * strip — distinct from focus mode, and the flag survives focus
   * cycles. Folding the focused row exits focus with it.
   */
  onToggleRowFold: (rowId: string) => void;
  registerHandle: (rowId: string, handle: TimeseriesPlotHandle | null) => void;
  /** A row was dragged onto another: reorder the stack (REQ-ts.row-arrange). */
  onReorder: (dragId: string, targetId: string, after: boolean) => void;
  /**
   * The tags by run (annotations design D4/D5): live, or the snapshot's
   * frozen set in a replay session. A row's markers draw the union of
   * its runs' sets (a row is usually single-run).
   */
  tagsByRun: Record<string, Tag[]>;
  /** The tag selected on the plot (marker click or list selection). */
  selectedTagId: string | null;
  /** False in snapshot replay: placement stays off (REQ-ann.snapshot's
   *  freeze). */
  canTag: boolean;
  /** The annotate MODE for the whole stack (design D4): the page's
   *  toolbar toggle owns it; each row's overlay captures the placement
   *  gestures while it is on. */
  tagMode: boolean;
  onPlaceTag: (rowId: string, anchor: { startMs: number; endMs: number | null }) => void;
  onSelectTag: (tag: Tag) => void;
  onEditTag: (tag: Tag) => void;
  onDeleteTag: (tag: Tag) => void;
}

/**
 * The row stack (row-plot D1–D6): the Explore center pane's plot surface.
 * Stack mode lays the rows out in a scrolling column — each row shares the
 * available height but never drops below its kind's minimum (ROW_MIN_HEIGHT),
 * so a long stack scrolls as a list instead of crushing the charts. Focus
 * mode (a row expanded) fills the plot area with it and collapses the others
 * to header strips. Rows reorder by dragging their legend (the chart stays
 * the zoom/pan surface); every row shares one time lens and one cursor —
 * the cursor arrives from whichever row the pointer hovers and leaves on
 * its pointerup/leave; the lens rides each row's own uPlot, synced by the
 * parent's settle broadcast.
 */
function RowStack({
  rows,
  channelsById,
  rowsData,
  expandedId,
  pointerTime,
  sourceRowId,
  busy,
  dropActive,
  dropHover,
  hoverRowId,
  initialDateWindow,
  newRowWindows,
  axisRange,
  onNavigatorInterim,
  onNavigatorCommit,
  onCursor,
  onToggleExpand,
  onRemoveRow,
  onZoomSettle,
  onZoomInterim,
  onRetryRow,
  onToggleChannel,
  onExpandAllChannels,
  onToggleRowFold,
  registerHandle,
  onReorder,
  tagsByRun,
  selectedTagId,
  canTag,
  tagMode,
  onPlaceTag,
  onSelectTag,
  onEditTag,
  onDeleteTag,
}: RowStackProps) {
  const [reorder, setReorder] = useState<ReorderState | null>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // The plot area's left inset (px), measured from the RENDERED rows
  // (item 15): the shared axis and the run navigator lay their scales out
  // within the rows' plot areas, which begin after the legend column and
  // the fixed y-axis band. A full-width scale drifts every label off its
  // gridline — the drift lands under the legend chrome. The measurement
  // reads the DOM rather than re-deriving the legend's width class, so a
  // future legend-width change moves the measurement, not the constants.
  const [plotInset, setPlotInset] = useState(0);

  const measurePlotInset = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const plotArea = root.querySelector<HTMLElement>('[data-plot-area]');
    if (!plotArea) return;
    // Once a plot exists, its .u-over overlay sits exactly on the plot
    // area (uPlot positions it at the plot-area rect, past the y-axis
    // band) — measuring it captures the legend column AND the band in one
    // read. Before a plot exists (the first load), the plot container's
    // own left edge plus the pinned band width is the same geometry.
    const overlay = plotArea.querySelector<HTMLElement>('.u-over');
    const left = overlay
      ? overlay.getBoundingClientRect().left
      : plotArea.getBoundingClientRect().left + Y_AXIS_WIDTH;
    const inset = Math.max(0, left - root.getBoundingClientRect().left);
    setPlotInset((prev) => (prev === inset ? prev : inset));
  }, []);

  // Re-measure when the rows, the focus mode, or the row data change: the
  // plots appear (or the layout swaps) with those commits, and the
  // measurement reads the DOM the commit produced. The inset is invariant
  // under window resizes (both edges shift together), so no observer is
  // needed for layout moves.
  useEffect(() => {
    measurePlotInset();
  }, [measurePlotInset, rows, expandedId, rowsData]);

  // The drop-target preview (REQ-ts.row-create, CDR feedback): while a
  // channel drag is over the plot pane but NOT over a row, the landing is
  // empty space — a drop there appends a new row at the END of the stack
  // (moveChannelToRow with a null target). The placeholder footprints that
  // landing. It renders only in the stack-mode column (focus mode has no
  // empty-space landing to preview — the expanded row fills the area and the
  // strips are the drop surfaces).
  const showDropPlaceholder = dropActive && dropHover && hoverRowId === null;

  // Resolve each row's channels ONCE per (rows, channelsById): cursor
  // steps and drag highlights re-render the stack, and handing
  // TimeseriesPlot a fresh array identity on each of those re-enters its
  // creation effect — setData's scale reset would silently wipe a row's
  // mid-gesture zoom (its window rides the scale, and the reset re-ranges
  // x to the data extent).
  const channelsByRow = useMemo(() => {
    const byRow = new Map<string, PlotChannel[]>();
    for (const row of rows) {
      byRow.set(
        row.id,
        row.channelIds
          .map((id) => channelsById[id])
          .filter((c): c is PlotChannel => c !== undefined),
      );
    }
    return byRow;
  }, [rows, channelsById]);

  // The focused row — RESOLVED, not merely the id: a stale expandedId (its
  // row removed) falls back to plain-stack semantics everywhere, so the
  // layout branch, the strips, and the reorder guards all read this one
  // value and can never disagree about whether focus mode is on.
  const expandedRow =
    expandedId !== null ? rows.find((r) => r.id === expandedId) ?? null : null;

  // Each row's tag set: the union of its runs' sets, ordered by start
  // then name (the list query's contract — a single-run row's server
  // order survives the sort untouched). Stable identity per (rows,
  // tagsByRun) so the overlay's memo deps do not churn on cursor steps.
  const tagsByRow = useMemo(() => {
    const map = new Map<string, Tag[]>();
    for (const row of rows) {
      const chans = channelsByRow.get(row.id) ?? [];
      const runIds = [...new Set(chans.map((c) => c.runId))];
      const merged: Tag[] = [];
      for (const rid of runIds) merged.push(...(tagsByRun[rid] ?? []));
      // A single-run row keeps the server's canonical order (start, then
      // name — exact at the storage precision); only the multi-run merge
      // re-sorts, and Date.parse's millisecond stop is ample for ordering
      // two runs' anchors.
      if (runIds.length > 1) {
        merged.sort((a, b) => {
          const cmp = Date.parse(a.start) - Date.parse(b.start);
          return cmp !== 0 ? cmp : a.name.localeCompare(b.name);
        });
      }
      map.set(row.id, merged);
    }
    return map;
  }, [rows, channelsByRow, tagsByRun]);

  // The navigator's full range (CDR item 14): the union of the plotted
  // channels' bounds — the same source fullRunBounds anchors the zoom
  // clamps and "Zoom to Fit" on, so the navigator, the axis, and the
  // rows' lenses all speak one range. Null when no channel carries
  // bounds (nothing to navigate).
  const fullRun = useMemo(() => {
    const flat = rows.flatMap((r) =>
      r.channelIds
        .map((id) => channelsById[id])
        .filter((c): c is PlotChannel => c !== undefined),
    );
    return fullRunBounds(flat);
  }, [rows, channelsById]);

  // The legend column is the row's drag surface (the tree's idiom: press
  // anywhere, 4px threshold; the row's buttons opt out). Focus mode has no
  // reorder — the expanded row fills the area and the strips are labels.
  const startReorder = useCallback(
    (rowId: string, event: React.PointerEvent) => {
      if (expandedRow !== null) return;
      if (event.button !== 0) return;
      if ((event.target as HTMLElement).closest('button')) return;
      event.preventDefault(); // no text selection / native drag artifacts
      const startX = event.clientX;
      const startY = event.clientY;
      const pointerId = event.pointerId;
      let active = false;

      // The row under the pointer, and which half of it: the upper half
      // inserts above the target, the lower half below.
      const hitRow = (x: number, y: number) => {
        const els =
          stackRef.current?.querySelectorAll<HTMLElement>('[data-row-id]') ??
          [];
        for (const el of els) {
          const rect = el.getBoundingClientRect();
          if (
            rect.height > 0 &&
            x >= rect.left &&
            x <= rect.right &&
            y >= rect.top &&
            y <= rect.bottom
          ) {
            return {
              id: el.dataset.rowId ?? '',
              after: y > rect.top + rect.height / 2,
            };
          }
        }
        return null;
      };

      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        if (!active) {
          if (
            Math.hypot(
              moveEvent.clientX - startX,
              moveEvent.clientY - startY,
            ) < 4
          ) {
            return;
          }
          active = true;
          document.body.style.cursor = 'grabbing';
        }
        const hit = hitRow(moveEvent.clientX, moveEvent.clientY);
        setReorder({
          dragId: rowId,
          overId: hit && hit.id !== rowId ? hit.id : null,
          after: hit?.after ?? false,
        });
      };
      const finish = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;
        cleanup();
        document.body.style.cursor = '';
        const hit = active ? hitRow(upEvent.clientX, upEvent.clientY) : null;
        setReorder(null);
        if (active && hit && hit.id !== rowId) {
          onReorder(rowId, hit.id, hit.after);
        }
      };
      const cancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) return;
        // The browser took the gesture over: abort, never reorder.
        cleanup();
        document.body.style.cursor = '';
        setReorder(null);
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', cancel);
      };

      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', cancel);
      try {
        event.currentTarget.setPointerCapture?.(pointerId);
      } catch {
        // capture is an optimization, not a requirement
      }
    },
    [expandedRow, onReorder],
  );

  const strips =
    expandedRow !== null
      ? rows.filter((r) => r.id !== expandedRow.id)
      : [];

  /**
   * The header strip a folded row renders as (item 18) — the same strip
   * look focus mode gives the other rows. A manually folded strip carries
   * the RESTORE control + the ×; focusing a collapsed row means restoring
   * it first (no focus button on a folded strip). In stack mode the strip
   * IS the row's drag surface for reordering (rule: strips remain
   * drag-reorderable); focus mode has no reorder.
   */
  const renderStrip = (row: Row) => {
    const channels = channelsByRow.get(row.id) ?? [];
    const labels = seriesLabels(channels);
    const name = labels[0] ?? row.id;
    const count = channels.length > 1 ? ` +${channels.length - 1}` : '';
    return (
      <div
        key={row.id}
        data-row-id={row.id}
        data-reorder-handle={expandedRow === null ? 'true' : undefined}
        onPointerDown={
          expandedRow === null
            ? (event) => startReorder(row.id, event)
            : undefined
        }
        className={cn(
          'flex items-center gap-2 border-t px-2 py-1',
          expandedRow === null &&
            'cursor-grab select-none active:cursor-grabbing',
          hoverRowId === row.id && 'ring-2 ring-link/70 ring-inset',
        )}
      >
        {row.folded ? (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={false}
            aria-label={`Restore ${name} to the stack`}
            onClick={() => onToggleRowFold(row.id)}
          >
            {/* The diverge-chevron pair (item 19's language): unfold the
                manual collapse. */}
            <CaretDoubleUpIcon
              aria-hidden="true"
              data-icon="inline-start"
            />
            {name}
            {count}
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={false}
            aria-label={`Expand ${name} to full height`}
            onClick={() => onToggleExpand(row.id)}
          >
            {/* The full-screen glyph language (item 19): focusing a strip
                is a maximize. */}
            <CornersOutIcon
              aria-hidden="true"
              data-icon="inline-start"
            />
            {name}
            {count}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Remove this row from the plot"
          disabled={busy}
          onClick={() => onRemoveRow(row.id)}
        >
          <XIcon aria-hidden="true" className="size-3" />
        </Button>
      </div>
    );
  };

  const panelFor = (row: Row) => (
    <RowPanel
      key={row.id}
      row={row}
      channels={channelsByRow.get(row.id) ?? []}
      data={
        rowsData[row.id] ?? {
          series: null,
          status: 'idle',
          error: null,
          buckets: 0,
        }
      }
      expanded={expandedRow?.id === row.id}
      pointerTime={pointerTime}
      isCursorSource={sourceRowId === row.id}
      initialDateWindow={newRowWindows?.[row.id] ?? initialDateWindow}
      busy={busy}
      dropHovered={hoverRowId === row.id}
      onCursor={onCursor}
      onToggleExpand={onToggleExpand}
      onRemoveRow={onRemoveRow}
      onZoomSettle={onZoomSettle}
      onZoomInterim={onZoomInterim}
      onRetryRow={onRetryRow}
      onToggleChannel={onToggleChannel}
      onExpandAllChannels={onExpandAllChannels}
      onToggleRowFold={onToggleRowFold}
      registerHandle={registerHandle}
      reorderDraggable={expandedRow === null}
      reorderDragging={reorder?.dragId === row.id}
      insertEdge={
        reorder && reorder.overId === row.id
          ? reorder.after
            ? 'bottom'
            : 'top'
          : null
      }
      onReorderPointerDown={startReorder}
      tags={tagsByRow.get(row.id) ?? NO_TAGS}
      tagWindow={axisRange ?? null}
      selectedTagId={selectedTagId}
      canTag={canTag}
      tagMode={tagMode}
      onPlaceTag={onPlaceTag}
      onSelectTag={onSelectTag}
      onEditTag={onEditTag}
      onDeleteTag={onDeleteTag}
    />
  );

  return (
    <div
      ref={rootRef}
      data-dropping={dropActive ? (hoverRowId ? 'over' : 'target') : undefined}
      className={cn(
        'flex min-h-0 flex-1 flex-col',
        dropActive && 'ring-2 ring-link/70 ring-inset',
      )}
    >
      {expandedRow ? (
        <>
          <div className="flex min-h-0 flex-1 flex-col">
            {panelFor(expandedRow)}
          </div>
          <div className="shrink-0">{strips.map(renderStrip)}</div>
        </>
      ) : (
        <div
          ref={stackRef}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-gutter-stable"
        >
          {rows.length === 0 && !showDropPlaceholder ? (
            // The stack's empty state: the drop hint. While a drag is over
            // empty space it gives way to the placeholder footprint.
            <div className="grid flex-1 place-items-center px-4 text-center text-sm text-muted-foreground">
              Drag a channel here, or focus one in the tree and press Enter —
              each drop starts a row.
            </div>
          ) : (
            <>
              {rows.map((row) =>
                row.folded ? (
                  // The manually folded row (item 18): a header strip —
                  // the same look focus mode gives the other rows. It
                  // gives up its share of the plot area; the remaining
                  // rows (flex-1) absorb it.
                  renderStrip(row)
                ) : (
                  // Stack mode (REQ-ts.row-arrange): rows share the available
                  // height but never shrink below their kind's minimum, so a
                  // long stack scrolls as a list instead of crushing the charts.
                  <div
                    key={row.id}
                    className="flex flex-1"
                    style={{ minHeight: ROW_MIN_HEIGHT[row.kind] }}
                  >
                    {panelFor(row)}
                  </div>
                ),
              )}
              {showDropPlaceholder && <DropPlaceholder />}
            </>
          )}
        </div>
      )}
      {/* The shared time axis renders once, at the bottom of the stack —
          below the scroll column (stack mode) or the strips (focus mode).
          Its tick scale insets to the rows' plot area (item 15). */}
      <StackTimeAxis range={axisRange ?? null} inset={plotInset} />
      {/* The run navigator (CDR item 14) sits below the axis strip: the
          full-run range with the current window as a brush. Hidden on an
          empty stack (no plotted range to navigate) and before a window
          exists (the axis strip hides with it). */}
      {rows.length > 0 && fullRun !== null && axisRange ? (
        <RunNavigator
          fullRange={fullRun}
          viewWindow={axisRange}
          inset={plotInset}
          onInterim={onNavigatorInterim}
          onCommit={onNavigatorCommit}
        />
      ) : null}
    </div>
  );
}

export default RowStack;
