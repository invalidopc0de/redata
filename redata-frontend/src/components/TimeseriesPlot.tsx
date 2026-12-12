import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import {
  formatEpochMsUtc,
  fullRunBounds,
  sampleIntervalMs,
  seriesLabels,
  type PlotChannel,
  type SeriesResult,
} from '@/api/timeseries';
import { timeAxisSplits, timeAxisValues } from './timeAxis';
import {
  BAND_ALPHA,
  formatValue,
  hexToRgba,
  seriesColor,
} from './seriesStyle';

/**
 * How long a zoom/pan gesture must stay quiet before the visible window is
 * reported upward (map-zoom amendment A1): half a second, so a continuous
 * gesture — the natural pauses between wheel notches included — settles
 * into ONE report and the re-query lands after the gesture ends. Landing
 * mid-gesture would rebuild the plot at the queried range under an in-flight
 * lens, which reads as the plot stopping to query.
 */
const ZOOM_SETTLE_MS = 500;

/** The press-movement threshold (the 4px family as the tree's and the
 *  stack's reorder gestures): a release whose press stayed within it was
 *  a click, not a drag — no window to settle. */
const PRESS_DRAG_THRESHOLD_PX = 4;

/**
 * The y-axis band's fixed width (CSS px). Every plot in the stack must
 * start its plot area at the same x — uPlot reserves an extra 30px band
 * for an axis LABEL, and a conditional label (shown only when a row's
 * channels share one unit) would shift those rows' plot areas 30px right
 * of the others, breaking the stack's gridline alignment. The band is
 * therefore pinned to a constant and carries no label: the row legend
 * carries each channel's unit. The width fits the widest realistic tick
 * label — grouped, signed, one decimal (e.g. -12,345.6 is ~49px of text
 * at the 11px axis font, and labels end 15px short of the plot area:
 * 10px ticks + 5px gap). A label wider than the band clips at the canvas
 * edge instead of widening it; values past ~6 significant digits are the
 * pathological case, and alignment outranks their legibility. Exported:
 * the stack's shared axis and run navigator measure the plot area's inset
 * from the rendered rows, falling back to this pinned band width before a
 * plot exists — one source for the band's width.
 */
export const Y_AXIS_WIDTH = 64;

/**
 * The default hidden-channel set: a module constant, NOT an inline `[]`
 * default — the creation effect depends on hiddenChannelIds, and a fresh
 * array identity per render would re-enter it (setData churn) on every
 * re-render of a plot that never hides a channel.
 */
const NO_HIDDEN_CHANNELS: readonly string[] = [];

/**
 * Series colors: a fixed 400-weight palette, cycled per series. Chosen to
 * stay legible on the dark background (the app is dark-only). The axis
 * text is canvas-drawn, so its color and font ride the chart options
 * (read from the theme's CSS variables — canvas can't resolve var()
 * itself); the readout panel styling lives in index.css.
 */
/**
 * The gaps refiner (uPlot's per-series `gaps` hook) that keeps the gap clip
 * from eating single populated buckets. uPlot's default gap alignment
 * (alignGaps: 0) stretches every null-run gap out to the pixels of the
 * populated buckets flanking it; when ONE populated bucket separates two
 * null runs — a deep zoom into bursty data, stamps ~1 ms apart landing in
 * sub-millisecond buckets — consecutive gaps then share an endpoint
 * exactly, and the clip's visible strips (the complements between gaps)
 * collapse to zero width: band and line clip away blank. Nudging each
 * touching junction apart by a pixel restores a one-pixel visible column at
 * every populated bucket; gaps that merely sit close pass through
 * untouched.
 */
function untileGaps(
  self: uPlot,
  _seriesIdx: number,
  _idx0: number,
  _idx1: number,
  nullGaps: uPlot.Series.Gaps,
): uPlot.Series.Gaps {
  for (let i = 1; i < nullGaps.length; i++) {
    if (nullGaps[i][0] <= nullGaps[i - 1][1]) {
      nullGaps[i][0] = nullGaps[i - 1][1] + 1;
    }
  }
  // A gap that starts at the plot's left edge eats the leftmost populated
  // bucket's column exactly like a touching junction eats an interior one;
  // pulling it off the edge keeps that bucket's column visible too.
  if (nullGaps.length > 0 && nullGaps[0][0] <= self.bbox.left + 1) {
    nullGaps[0][0] = self.bbox.left + 1;
  }
  return nullGaps;
}

/**
 * A theme token for a canvas-side chart option: uPlot draws axis text on
 * the canvas, where CSS variables don't resolve — read the computed value
 * (once per creation) with a dark-scheme fallback. The app is dark-only,
 * so the fallbacks target the dark scheme.
 */
function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return value === '' ? fallback : value;
}

/**
 * The x scale's live window (epoch ms), or null when it isn't ranged yet —
 * uPlot types Scale.min/max as optional (the pre-first-draw state), and the
 * handle's contract is "null when no plot exists", so the not-ranged case
 * reports null the same way.
 */
function xWindow(u: uPlot | null): [number, number] | null {
  const scale = u?.scales.x;
  const min = scale?.min;
  const max = scale?.max;
  return typeof min === 'number' &&
    typeof max === 'number' &&
    Number.isFinite(min) &&
    Number.isFinite(max)
    ? [min, max]
    : null;
}

/**
 * One bucket's y-cell (plot-resolution D5): the [min, avg, max] triple —
 * or null for an empty bucket. The server nulls all three arrays together
 * (the all-or-nothing contract), so a null cell IS the gap: the three
 * columns (min, max, avg) all break there, so the band, the centerline,
 * and any points all gap together — never a zero.
 */
type EnvelopeCell = [number, number, number] | null;

export interface TimeseriesPlotHandle {
  /** Back to the full queried range (the data extent). */
  resetZoom(): void;
  /** Currently visible x-range in epoch ms; null when no plot exists. */
  getVisibleXRange(): [number, number] | null;
  /**
   * The zoom window in epoch ms — null when the user has NOT zoomed (or no
   * plot exists). uPlot's x-scale range never returns null (unzoomed it is
   * the data extent), so "zoomed" is derived: the visible range differs
   * from the extent. Capture freezes this window when
   * present and falls back to the queried range otherwise (design D7 —
   * snapshots must not reset the zoom).
   */
  getZoomedXRange(): [number, number] | null;
  /**
   * The container's measured width in CSS pixels (plot-resolution D1), or
   * null before the first measurement — live queries derive their bucket
   * count from it. Delivered through this REF-getter rather than a callback
   * prop or state: a resize must never re-render the plot, and the width
   * must stay OUT of the graph-creation effect's deps (a dep would recreate
   * the plot on every resize).
   */
  getPlotWidth(): number | null;
  /**
   * Pin the visible x window (epoch ms — the axis's unit) and redraw. The
   * stack's lens broadcast rides this: every row shows the shared window
   * immediately, before the re-query lands. A no-op when no plot exists.
   */
  setXWindow(minMs: number, maxMs: number): void;
}

interface TimeseriesPlotProps {
  /** Plotted channels in series order (labels and colors derive from it). */
  channels: PlotChannel[];
  /** Series results, matched to channels by id (server order is irrelevant). */
  series: SeriesResult[];
  /**
   * Initial viewport (epoch ms) — the seeded baseline's frozen zoom window
   * (design D7's zoom refinement). Rides the plot's creation as the x
   * scale's min/max: the plot is recreated when series
   * change, which clears any explicit window, so the window must be there at
   * creation — whenever this prop is set alongside new data, the fresh
   * plot opens zoomed to it. A live session passes null (the parent clears
   * it once the seed commits).
   */
  initialDateWindow?: [number, number] | null;
  /**
   * Map-zoom contract (plot-resolution amendment A1): the settled visible
   * window (epoch ms), reported after a zoom gesture goes quiet. The parent
   * re-queries when the window resolves to a materially different bucket
   * width than the committed query — deeper shows more resolution, wider
   * shows more data — and swaps the new series in over the old one once it
   * lands. Optional: without it the plot stays a pure lens and the manual
   * reload is the only re-query path.
   */
  onZoomSettle?: (range: [number, number]) => void;
  /**
   * Live visual sync (CDR item 13): the visible window (epoch ms) reported
   * per gesture event — a wheel notch or a drag-select release — alongside
   * the settle report. The stack broadcasts it to the other rows immediately
   * (direct setXWindow writes), so the whole stack moves together DURING the
   * gesture instead of waiting for the settle debounce. rAF-throttled at the
   * source (a burst within one frame coalesces to one report). The RE-QUERY
   * stays at the settle; without this prop the plot keeps its self-contained
   * lens.
   */
  onZoomInterim?: (range: [number, number]) => void;
  /**
   * Row mode (row-plot D4; the dual-cursor amendment): report the RAW
   * pointer time (epoch ms) whenever the hovered bucket changes, and null
   * when the pointer leaves the plot — the stack broadcasts it to the other
   * rows, each of which floors it to its own latest data point for its
   * second cursor. Without it the plot keeps its self-contained cursor.
   */
  onCursor?: (t: number | null) => void;
  /**
   * Row mode: the stack's broadcast RAW pointer time (epoch ms). On a row
   * that is NOT the pointer's source, the SECOND hairline floors to this
   * row's own latest data point at or before this time; null (or a time
   * before the row's first data point) hides it.
   */
  externalCursorTime?: number | null;
  /**
   * Row mode: true when this row is the one the pointer hovers — the
   * cursor's source. Its own setCursor hook owns its PRIMARY hairline (at
   * the raw pointer time); the secondary is hidden.
   */
  isCursorSource?: boolean;
  /**
   * Row mode: hide the floating readout table — the row's legend column
   * carries the values at the cursor. Defaults to true (the standalone
   * chart's readout stays).
   */
  showReadoutTable?: boolean;
  /**
   * Row mode (design D5): false collapses the x-axis band — the stack
   * renders the shared time axis once at its bottom instead of drawing one
   * per row. Defaults to true (the standalone chart keeps its axis).
   */
  showXAxis?: boolean;
  /**
   * Per-channel collapse (item 17): the channel ids this row renders
   * HIDDEN — their columns go all-null (the gap contract: no trace, no
   * dots) and the pinned y frame refits to the VISIBLE channels. The
   * row's query is unchanged: the hidden channels' series still arrive
   * (the x grid keeps their stamps), so expanding is instant — the
   * parent flips the id set and the in-place swap re-pins the frame.
   * Identity-stable from the parent (the row holds the array), so a
   * cursor-only re-render never re-enters the creation effect.
   */
  hiddenChannelIds?: readonly string[];
}

/**
 * Thin wrapper over uPlot: created on mount, destroyed on unmount, and
 * kept alive across same-layout data commits — a re-query with the same
 * channels swaps the data IN PLACE (uPlot's setData), so the landing reads
 * as detail arriving rather than the chart redrawing. A layout change
 * (chip add/remove) or a seeded zoom window still recreates. Numeric
 * epoch-ms x values with uPlot's `ms: 1` get the time axis; UTC formatting
 * via the exported tzDate; null values render as gaps.
 *
 * Plot-resolution (D5): every series draws as a min/avg/max ENVELOPE —
 * uPlot's `bands` feature fills the low↔high region between two invisible
 * edge series with the AVG centerline through the middle (a slow channel's
 * collapsed band reads as the old flat line), and the container's measured
 * width is reported upward for the pixel-derived bucket count (D1,
 * `getPlotWidth`).
 */
const TimeseriesPlot = forwardRef<TimeseriesPlotHandle, TimeseriesPlotProps>(
  function TimeseriesPlot(
    {
      channels,
      series,
      initialDateWindow,
      onZoomSettle,
      onZoomInterim,
      onCursor,
      externalCursorTime,
      isCursorSource = false,
      showReadoutTable = true,
      showXAxis = true,
      hiddenChannelIds = NO_HIDDEN_CHANNELS,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const uplotRef = useRef<uPlot | null>(null);
    const cursorRef = useRef<HTMLDivElement>(null);
    // The SECOND cursor's hairline (the dual-cursor amendment): drawn on a
    // row that is NOT the pointer's source, floored to that row's own latest
    // data point at or before the broadcast pointer time. A distinct element
    // from the primary hairline (cursorRef) — the source row shows only its
    // primary, every other row only its secondary — so the two never contend
    // for one node. Same placement mechanics: absolute, pointer-events-none,
    // direct style writes, no React state per move.
    const secondaryRef = useRef<HTMLDivElement>(null);
    // The container's measured width (CSS px), reported upward through the
    // handle (D1). A ref, NOT state: a resize redraws but must never
    // re-render this component nor re-enter the creation effect's deps.
    const widthRef = useRef<number | null>(null);
    // The latest onZoomSettle callback, read by the settle timer: the
    // creation effect must not depend on the callback's identity (the
    // parent's handler changes with its own state), so the effect closes
    // over this ref instead.
    const onZoomSettleRef = useRef(onZoomSettle);
    onZoomSettleRef.current = onZoomSettle;
    // The latest interim reporter, read by the wheel/pointer handlers: like
    // the settle callback, the creation effect must not depend on the prop's
    // identity (the parent's handler changes with its own state).
    const onZoomInterimRef = useRef(onZoomInterim);
    onZoomInterimRef.current = onZoomInterim;
    // The latest cursor reporter, read by the setCursor hook: like the
    // settle callback, the creation effect must not depend on the prop's
    // identity (the stack's handler changes with its own state).
    const onCursorRef = useRef(onCursor);
    onCursorRef.current = onCursor;
    // The data extent in epoch ms, refreshed on every effect run: the
    // reset-zoom target and the "is the user zoomed" derivation (a visible
    // window equal to the extent is not a zoom).
    const extentRef = useRef<{ lo: number; hi: number } | null>(null);
    // The live grid for everything attached at CREATION that outlives a
    // single effect run: the setCursor hook, the wheel handler, and the
    // dots gate read through these refs, because a same-layout series
    // commit swaps the data in place (setData) instead of recreating the
    // plot — creation-time captures would go stale under the new grid.
    const plotDataRef = useRef<{
      xColumn: number[];
      columns: EnvelopeCell[][];
      nearestDataRow: (x: number) => number | null;
      floorDataRow: (x: number) => number | null;
      clampLo: number;
      clampHi: number;
    } | null>(null);
    // The dots gate as a live read: points.show is a function uPlot
    // evaluates at draw time, so a re-query that crosses the depth
    // boundary flips the dots in place — no recreation, no option surgery.
    const showPointsRef = useRef<boolean[]>([]);
    // Per-series envelope-collapse flags, parallel to the wire layout
    // (the avg line of each channel; null for the band edges and the base
    // column): a bucket whose min and max CONVERGED holds a single
    // distinct value — the band has no width. points.filter reads these at
    // draw time, so an in-place swap that changes which buckets converge
    // re-points the dots without a recreation.
    const collapsedRef = useRef<(boolean[] | null)[]>([]);
    // The live plot's channel-id list and its attachment teardown
    // (wheel/pointer listeners, settle timer, resize observer). The plot
    // outlives the effect runs, so destruction is manual: recreate, the
    // empty-channels case, or unmount — never a per-run cleanup.
    const layoutIdsRef = useRef<string[] | null>(null);
    const teardownRef = useRef<(() => void) | null>(null);

    // Tears the live plot down completely: attachments first
    // (teardownRef), then the graph, then the published grid. Called on
    // recreate, on empty channels, and on unmount.
    const disposePlot = useCallback(() => {
      teardownRef.current?.();
      teardownRef.current = null;
      uplotRef.current?.destroy();
      uplotRef.current = null;
      layoutIdsRef.current = null;
      extentRef.current = null;
      plotDataRef.current = null;
      showPointsRef.current = [];
      collapsedRef.current = [];
    }, []);

    // The hover readout: the snapped data point's timestamp (epoch ms) and
    // every series' value at that row. null = not hovering (the panel shows
    // its idle state). Driven by uPlot's setCursor hook: the plugin's
    // nearest-bucket snap is remapped to the nearest row that holds a value
    // (dataRows below), so the hairline, the hover dots, and the table
    // always agree on a drawn point.
    const [readout, setReadout] = useState<{
      x: number;
      row: number;
      values: (number | null)[];
    } | null>(null);
    // Dedup guard: setCursor fires per pointer move, but the readout only
    // changes when the snapped bucket does.
    const lastIdxRef = useRef<number | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        resetZoom: () => {
          const u = uplotRef.current;
          const extent = extentRef.current;
          if (u && extent) u.setScale('x', { min: extent.lo, max: extent.hi });
        },
        getVisibleXRange: () => xWindow(uplotRef.current),
        getZoomedXRange: () => {
          const extent = extentRef.current;
          const window = xWindow(uplotRef.current);
          if (!extent || !window) return null;
          const [min, max] = window;
          // "Zoomed" ⇔ the visible window is strictly inside the data
          // extent (the dateWindow_ stand-in): a window equal to the extent
          // — the unzoomed state, or right after a reset — reports null, so
          // capture falls back to the queried range.
          const tol = (extent.hi - extent.lo) * 1e-9;
          return min > extent.lo + tol || max < extent.hi - tol
            ? [min, max]
            : null;
        },
        getPlotWidth: () => widthRef.current,
        setXWindow: (minMs: number, maxMs: number) => {
          const u = uplotRef.current;
          if (!u) return;
          // setScale redraws by default — the broadcast must land visually
          // without a separate redraw call.
          u.setScale('x', { min: minMs, max: maxMs });
        },
      }),
      [],
    );

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      if (channels.length === 0) {
        // Nothing to draw: the plot goes down with its attachments — the
        // lifecycle is manual, so destruction happens HERE, on recreate,
        // and on unmount, not in a per-run cleanup.
        disposePlot();
        // CR-4-4 parity: destroy() fires no null-idx setCursor, so the
        // hairline and the dedup guard must not outlive the plot they
        // describe (the readout state stays as the old early return left
        // it).
        lastIdxRef.current = null;
        cursorRef.current?.classList.add('hidden');
        secondaryRef.current?.classList.add('hidden');
        return;
      }

      // CR-4-4: an in-place swap or a recreation must not inherit the
      // previous grid's readout — destroy() never fires a null-idx
      // setCursor, and the guard could swallow the new grid's first cursor
      // update — so reset on every effect run.
      setReadout(null);
      lastIdxRef.current = null;
      cursorRef.current?.classList.add('hidden');
      secondaryRef.current?.classList.add('hidden');

      const labels = seriesLabels(channels);
      const byId = new Map(series.map((s) => [s.channel.id, s]));

      // One shared bucket axis: the server buckets every channel of a query
      // identically; union defensively anyway (a channel missing from the
      // result contributes an all-null column).
      const axisSet = new Set<number>();
      for (const s of series) {
        for (const t of s.timestamps) axisSet.add(t);
      }
      const axis = [...axisSet].sort((a, b) => a - b);
      // [min, avg, max] ENVELOPE cells (plot-resolution D5): an empty bucket
      // is null in all three server arrays (the all-or-nothing contract) → a
      // null cell, which breaks the band, the centerline, and the points
      // together (the gap, not a zero). A cell missing any leg can only come
      // from a contract violation — it gaps too, defensively.
      // A collapsed channel (item 17) goes all-null here: the trace hides
      // (the gap contract — no band, no line, no dots) and the y frame's
      // extent skips nulls, so it refits to the VISIBLE channels. The
      // channel's series still rides the query (the x grid keeps its
      // stamps) — expanding is the parent flipping the id set back.
      const hidden = new Set(hiddenChannelIds);
      const columns = channels.map((c) => {
        if (hidden.has(c.id)) return axis.map(() => null);
        const s = byId.get(c.id);
        const cellAt = new Map<number, EnvelopeCell>();
        if (s) {
          s.timestamps.forEach((t, i) => {
            const min = s.valuesMin[i];
            const avg = s.values[i];
            const max = s.valuesMax[i];
            cellAt.set(
              t,
              min === null || avg === null || max === null
                ? null
                : [min, avg, max],
            );
          });
        }
        return axis.map((t) => cellAt.get(t) ?? null);
      });
      // The rows that carry data for at least one plotted channel — the
      // cursor's snap targets. uPlot snaps the pointer to the nearest
      // BUCKET of the query grid; at dot depth (bucket width at or under the
      // sample interval) most buckets hold no sample, so a bare bucket snap
      // leaves the hairline between the visible dots and the readout on an
      // empty bucket. The cursor lands on the nearest row with a value
      // instead: hairline and readout always describe a drawn point.
      const dataRows: number[] = [];
      for (let i = 0; i < axis.length; i++) {
        if (columns.some((col) => col[i] !== null)) dataRows.push(i);
      }
      // Nearest data row to an epoch-ms x: binary search over the sorted
      // row indices; an exact tie takes the left row.
      const nearestDataRow = (x: number): number | null => {
        if (dataRows.length === 0) return null;
        let lo = 0;
        let hi = dataRows.length - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (xColumn[dataRows[mid]] < x) lo = mid;
          else hi = mid;
        }
        return x - xColumn[dataRows[lo]] <= xColumn[dataRows[hi]] - x
          ? dataRows[lo]
          : dataRows[hi];
      };
      // The latest data row at or before an epoch-ms x — the floor the
      // second cursor snaps to (the dual-cursor amendment: round DOWN in
      // time to the row's own latest data point, never the nearer
      // neighbour). Null before the first data row (nothing to floor onto:
      // the secondary cursor hides); clamps to the last row past it.
      const floorDataRow = (x: number): number | null => {
        if (dataRows.length === 0) return null;
        if (x < xColumn[dataRows[0]]) return null;
        let lo = 0;
        let hi = dataRows.length - 1;
        let floor = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (xColumn[dataRows[mid]] <= x) {
            floor = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        return dataRows[floor];
      };
      // The x column in epoch MILLISECONDS: uPlot's `ms: 1` makes timestamp
      // units milliseconds, so the axis, the seeded window, and the zoom math
      // all stay in the unit the capture/link contract uses. (uPlot's
      // default unit is seconds; the demo-verified ms: 1 pairing keeps the
      // 1 ms storage precision without a conversion at every boundary.)
      const xColumn = axis.map((t) => t * 1000);
      // The x-scale's extent is the QUERIED DATA's extent: a re-query that
      // lands recreates the graph, and the fresh extent (the new window's
      // own span) is what keeps the user's lens on the data they just
      // asked for. The full-run overview is the RESET target, not the
      // lens anchor (amendment A1, resetToOverview in Explore).
      const dataLo = xColumn[0];
      const dataHi = xColumn[xColumn.length - 1];
      extentRef.current = { lo: dataLo, hi: dataHi };
      // The lens ceiling is the FULL-RUN bounds, not the committed data's
      // extent: a settle re-query (amendment A1) commits the visible window
      // as the queried range, so the data extent IS the zoomed window —
      // clamping zoom-out to it would trap the user (the window could never
      // escape, so no re-query would ever see a wider window). Clamped to
      // the full run, a zoom-out past the committed data escapes, re-queries,
      // and widens; zooming all the way out lands on the same overview
      // "Zoom to Fit" targets. The data extent stays in the union defensively
      // (data beyond its channel bounds would otherwise be cut off).
      const full = fullRunBounds(channels);
      const clampLo = full ? Math.min(dataLo, full[0]) : dataLo;
      const clampHi = full ? Math.max(dataHi, full[1]) : dataHi;

      // The y frame: the FULL queried range's extent (every bucket of every
      // channel), pinned with uPlot's usual 10% padding (its rangePad) and
      // opted out of auto-ranging. uPlot re-ranges auto scales over the
      // visible x window on every explicit x change, so an auto y would
      // rescale vertically while the user zooms horizontally — pinning the
      // window keeps zoom horizontal-only (the dygraphs behavior this
      // renderer replaces). All-null data has no extent to pin; the
      // default auto-range handles that degenerate case as before.
      let yLo = Infinity;
      let yHi = -Infinity;
      for (const column of columns) {
        for (const cell of column) {
          if (cell === null) continue;
          if (cell[0] < yLo) yLo = cell[0];
          if (cell[2] > yHi) yHi = cell[2];
        }
      }
      const yPinned = yLo <= yHi;
      const ySpan = yHi - yLo;
      const yPad = yPinned ? (ySpan > 0 ? ySpan * 0.1 : 1) : 0;

      // Column layout: per channel [min, max, avg] — the band references the
      // min/max pair; the avg line draws through the middle.
      const data: uPlot.AlignedData = [xColumn];
      for (const column of columns) {
        data.push(column.map((cell) => cell?.[0] ?? null));
        data.push(column.map((cell) => cell?.[2] ?? null));
        data.push(column.map((cell) => cell?.[1] ?? null));
      }

      // Per-series drawPoints gate (D5 amendment — see the series defs
      // below). The grid's own step IS the server's bucket width (the axis
      // is uniform); the channel's average sample interval comes from its
      // catalog row. A single-bucket grid keeps its dot (it IS the
      // sample); a channel whose catalog bounds are missing cannot verify
      // sample-hood and draws none — honest defaults both ways.
      const showPoints = channels.map((c) => {
        const s = byId.get(c.id);
        // The grid step from the exact integer-microsecond axis when the
        // server provides it: subtracting two float64 epoch SECONDS at
        // ~1.8e9 magnitudes carries ~0.24 µs of cancellation noise, which
        // flips this comparison exactly at the depth that matters — bucket
        // width == sample interval, where "the dot IS the sample" begins.
        // The µs difference is an exact integer and /1000 a single
        // rounding. Falls back to the seconds axis when the field is
        // absent (server predates it).
        const bucketMs =
          s?.timestampsUs && s.timestampsUs.length > 1
            ? (s.timestampsUs[1] - s.timestampsUs[0]) / 1000
            : s && s.timestamps.length > 1
              ? (s.timestamps[1] - s.timestamps[0]) * 1000
              : null;
        const intervalMs = sampleIntervalMs(c);
        return bucketMs === null
          ? true
          : intervalMs !== null && bucketMs <= intervalMs;
      });

      // Publish the live grid BEFORE anything can read it: the setCursor
      // hook, the wheel handler, and the dots gate all outlive this run (a
      // same-layout commit swaps data in place), so they read through the
      // refs — never the creation-time captures.
      plotDataRef.current = {
        xColumn,
        columns,
        nearestDataRow,
        floorDataRow,
        clampLo,
        clampHi,
      };
      showPointsRef.current = showPoints;
      // Envelope-collapse flags, parallel to the WIRE layout: the avg line
      // of channel i rides series 3 + 3i (the band edges stay null — they
      // never draw dots). A bucket whose min and max CONVERGED holds a
      // single distinct value: the band has no width — the regime where
      // individual samples are visible and no bounds frame them. The
      // average-interval gate cannot see this regime on irregularly
      // sampled or ms-fused legacy data: the envelope collapses long
      // before the grid step drops under the catalog's average interval.
      // The avg line's points filter draws converged buckets even with the
      // gate off — convergence is provable from the bucket itself, no
      // catalog row required.
      const collapsed = columns.map((col) =>
        col.map((cell) => cell !== null && cell[0] === cell[2]),
      );
      const collapsedBySeries: (boolean[] | null)[] = Array(
        channels.length * 3 + 1,
      ).fill(null);
      channels.forEach((_c, i) => {
        collapsedBySeries[3 + 3 * i] = collapsed[i];
      });
      collapsedRef.current = collapsedBySeries;

      const existing = uplotRef.current;
      const sameLayout =
        existing !== null &&
        layoutIdsRef.current !== null &&
        layoutIdsRef.current.length === channels.length &&
        layoutIdsRef.current.every((id, i) => id === channels[i].id);
      // A commit whose grid has no rows (the query returned no series — a
      // window with no samples, a merged channel with none) must NOT swap
      // into the live plot: setData would blank the trace AND re-pin the
      // stale window, so a later commit whose data misses that pinned window
      // stays blank — the dead lane that survives Refresh and Zoom to Fit.
      // Such a commit falls through to recreation below, a full redraw from
      // the committed series on a clean instance with no window to inherit;
      // the next commit that carries data then re-ranges over it.
      const hasRows = data[0].length > 0;
      if (sameLayout && initialDateWindow == null && hasRows) {
        // IN-PLACE SWAP: a re-query with the same channel layout replaces
        // the data under the LIVE plot instead of destroying and recreating
        // it — canvas, cursor, listeners, and axes persist, and the landing
        // reads as detail arriving rather than the chart redrawing.
        // The landing changes data, never viewport: setData's default scale
        // reset re-ranges x over the new grid's extent, which would snap the
        // window back whenever the re-query landed after the user had moved
        // on (a gesture during the load) — so the live window is captured
        // before the swap and restored after it. When the window already
        // equals the new extent (the normal settle re-query), the restore is
        // a no-op. The pinned y frame is re-seeded to the new data's extent,
        // and the dots gate flips through showPointsRef.
        const live = xWindow(existing);
        existing.setData(data);
        if (live) {
          existing.setScale('x', { min: live[0], max: live[1] });
        }
        if (yPinned) {
          existing.setScale('y', { min: yLo - yPad, max: yHi + yPad });
        }
        return;
      }

      // Series definitions + bands: THREE columns per channel — two invisible
      // band edges (their stroke PATHS drive the band's clip geometry, but
      // nothing is painted: transparent strokes) and the visible avg line.
      // The band fills between the edges with dir: 1 (fill from the LOWER
      // edge towards the upper one, clipped between the two paths — the
      // high/low-bands demo's pairing for a low→high band). Nulls in all
      // three columns break band and line together (the server's
      // all-or-nothing gap contract); the gaps refiner keeps that contract
      // from collapsing the clip on single-populated-bucket separators.
      const seriesDefs: uPlot.Series[] = [{}];
      const bands: uPlot.Band[] = [];
      channels.forEach((_c, i) => {
        const color = seriesColor(i);
        const minIdx = 1 + 3 * i;
        const maxIdx = minIdx + 1;
        seriesDefs.push(
          {
            label: `${labels[i]} (min)`,
            stroke: 'transparent',
            width: 1,
            gaps: untileGaps,
            points: { show: false },
          },
          {
            label: `${labels[i]} (max)`,
            stroke: 'transparent',
            width: 1,
            gaps: untileGaps,
            points: { show: false },
          },
          {
            label: labels[i],
            stroke: color,
            width: 1.5,
            gaps: untileGaps,
            // Dots ONLY where a dot IS a sample (D5 amendment): a bucket's
            // value is the mean of its samples, so at vehicle scale a dot
            // would be a mean pretending to be a sample. Two independent
            // paths light a dot, both read AT DRAW TIME (so an in-place
            // swap re-points them without a recreation):
            // - the range gate `show` (showPointsRef): the grid step at or
            //   under the channel's average sample interval (catalog
            //   rowCount vs ts span) — the regime where the dot IS the
            //   sample; every visible point draws. Caveat (µs era): the
            //   average interval cannot see the storage stamp floor —
            //   pre-µs runs are millisecond-fused (a 5 kHz channel shares
            //   one stamp across five samples), so sub-millisecond buckets
            //   on such legacy data draw fused per-ms averages, not
            //   isolated samples.
            // - the per-bucket `filter` (collapsedRef): buckets whose min
            //   and max CONVERGED — one distinct value, the band has no
            //   width. Convergence is provable from the bucket itself, so
            //   it catches the regime the average-interval gate misses on
            //   irregularly sampled or ms-fused data: the envelope
            //   collapses long before the step drops under the average.
            //   Gate off: only converged buckets draw, and only the visible
            //   ones. Dense views carry the picture with band + centerline;
            //   deep zooms reveal true points.
            points: {
              show: () => showPointsRef.current[i],
              filter: (u: uPlot, si: number, show: boolean) => {
                // uPlot passes the gate's verdict: on, every visible point
                // draws (null = no narrowing). Off, narrow to the converged
                // buckets — intersected with the visible range, the same
                // idxs uPlot's own density guard reads.
                if (show) return null;
                const flags = collapsedRef.current[si];
                if (flags == null) return null;
                // Typed optional though the runtime always sets it once a
                // plot exists — guard and fall back to no dots.
                const lo = u.series[0].idxs?.[0];
                const hi = u.series[0].idxs?.[1];
                if (lo == null || hi == null) return null;
                const picked: number[] = [];
                for (let k = lo; k <= hi; k++) {
                  if (flags[k]) picked.push(k);
                }
                return picked.length > 0 ? picked : null;
              },
              size: 4,
            },
          },
        );
        bands.push({
          series: [minIdx, maxIdx],
          fill: hexToRgba(color, BAND_ALPHA),
          dir: 1,
        });
      });

      // The axis text is canvas-drawn: dark-theme colors + the app font,
      // read from the theme's CSS variables (canvas can't resolve var()).
      const axisStroke = cssVar(
        '--muted-foreground',
        'rgba(255, 255, 255, 0.55)',
      );
      const axisFont = `11px ${cssVar('--font-sans', 'system-ui, sans-serif')}`;
      // Canvas-side dark-theme colors: the gridlines and the axis edge
      // line (the app is dark-only; the axis TEXT color/font come from the
      // theme variables above).
      const gridStroke = 'rgba(255, 255, 255, 0.10)';
      const borderStroke = 'rgba(255, 255, 255, 0.35)';

      // Recreate: the previous plot's attachments go through the teardown
      // and the graph itself here — the grid published above stays, the
      // new plot's closures read it through the refs.
      teardownRef.current?.();
      teardownRef.current = null;
      existing?.destroy();
      uplotRef.current = null;

      const graph = new uPlot(
        {
          width: Math.max(1, container.clientWidth),
          height: Math.max(1, container.clientHeight),
          // Timestamps are epoch milliseconds (see xColumn).
          ms: 1,
          // The collapsed x axis (showXAxis false) gives up its auto-pad
          // strips too: with the band at size 0 the sides carry no axis,
          // and uPlot would otherwise reserve label room there — the row's
          // plot area runs edge to edge and the stack's shared axis below
          // is the only time chrome.
          ...(showXAxis
            ? {}
            : { padding: [0, 0, 0, 0] as uPlot.Padding }),
          // The lakehouse buckets in UTC; render the axis the same way.
          // uPlot's exported tzDate shifts the Date so its LOCAL getters
          // read as UTC (the formatter templates use local getters); the
          // tick splits go through the same shift, so tick POSITIONS are
          // UTC-aligned too.
          tzDate: (ts) => uPlot.tzDate(new Date(ts), 'Etc/UTC'),
          scales: {
            x: {
              time: true,
              // The seeded baseline's frozen zoom window (design D7 zoom
              // refinement), applied AT creation via the scale's min/max:
              // the plot is recreated whenever the data changes, which
              // clears any explicit window, so the window has to ride
              // creation — a post-hoc handle call would not survive the
              // seeded load's (re)creation. The parent clears the prop once
              // a user operation commits, so a live session's later
              // recreations open unzoomed.
              ...(initialDateWindow
                ? { min: initialDateWindow[0], max: initialDateWindow[1] }
                : {}),
            },
            // The pinned vertical frame (see the yLo/yHi computation):
            // auto: false keeps uPlot from re-ranging y over the visible x
            // window on zoom — the explicit min/max ride the scale's
            // creation-time seed, and with auto off no later x change ever
            // re-enters y in the re-range pass.
            ...(yPinned
              ? { y: { auto: false, min: yLo - yPad, max: yHi + yPad } }
              : {}),
          },
          series: seriesDefs,
          bands,
          // The inline legend is OFF (uPlot defaults it ON): the DOM
          // readout panel is this plot's legend — one timestamp + one
          // value per series — and the native one would additionally
          // expose the invisible min/max edge series as empty rows.
          legend: { show: false },
          axes: [
            // x (bottom): time values, gridlines from the splits. The tick
            // ladder and labels are ours (timeAxis), not uPlot's: its
            // Date-based generator floors at 1 ms and leaves a sub-ms
            // window with no gridline and no label finer than ms. Spacing
            // is chosen against the label width the depth needs, so µs-
            // depth ticks spread to fit instead of colliding; the ladder
            // already carries ns entries — what floors it at µs is the
            // epoch-ms axis unit, which Phase 2's ns slice replaces (see
            // timeAxis.ts).
            {
              stroke: axisStroke,
              font: axisFont,
              grid: { stroke: gridStroke },
              border: { stroke: borderStroke },
              splits: (self, _axisIdx, min, max) =>
                timeAxisSplits(min, max, self.bbox.width / uPlot.pxRatio),
              values: (_self, splits) =>
                timeAxisValues(splits, (ts) => uPlot.tzDate(new Date(ts), 'Etc/UTC')),
              // The collapsed variant (row mode, D5): the band goes to
              // size 0 — NOT show: false, which uPlot's grid pass skips
              // along with the axis — so the vertical gridlines survive
              // and the stack's shared axis below is the only time chrome.
              // Tick labels and marks are suppressed with it (the labels
              // would draw in the plot's bottom edge), and the splits stay:
              // the grid pass draws from them.
              ...(showXAxis
                ? {}
                : {
                    size: () => 0,
                    values: () => [],
                    ticks: { show: false },
                  }),
            },
            // y (left): the band is a FIXED width (Y_AXIS_WIDTH) so every
            // row's plot area starts at the same x and the stack's
            // gridlines line up. There is no unit label: uPlot's label
            // band (30px) belongs to an axis that CARRIES a label, and a
            // conditional one would shift those rows' plot areas right of
            // the others; the row legend carries each channel's unit.
            {
              stroke: axisStroke,
              font: axisFont,
              grid: { stroke: gridStroke },
              border: { stroke: borderStroke },
              size: Y_AXIS_WIDTH,
            },
          ],
          // Native crosshair LINES off (cursor.x/y): the hairline is the
          // snapped DOM sibling below — it tracks the snapped bucket rather
          // than the raw pointer, as today. The hover POINT dots stay on
          // (dygraphs' highlight-circles parity; the min/max edges opted out
          // per series so only the avg line dots).
          cursor: { x: false, y: false },
          hooks: {
            // The snap crosshair + readout: uPlot's cursor plugin snaps an
            // idx to the nearest bucket on the shared x axis and fires
            // setCursor after every cursor update (null idx on leave); the
            // bucket is then remapped to the nearest row that holds a value
            // (dataRows), so the crosshair lands on a drawn point. The
            // hairline is positioned in the plot area's CSS-pixel space:
            // u.rect is the plot area's cached global rect, valToPos the
            // position within it — the gutter between them is the axis
            // width. Direct style writes (no React state per move); the
            // same-point dedup guard keeps the readout state churn at one
            // update per point crossed.
            setCursor: [
              (u: uPlot) => {
                // The hook outlives this effect run (an in-place swap keeps
                // the plot), so the grid comes from the published ref —
                // never the creation-time captures.
                const grid = plotDataRef.current;
                const rawIdx = u.cursor.idx;
                if (rawIdx == null) {
                  if (lastIdxRef.current !== null) {
                    lastIdxRef.current = null;
                    cursorRef.current?.classList.add('hidden');
                    setReadout(null);
                    // Row mode: the stack clears its shared cursor.
                    onCursorRef.current?.(null);
                  }
                  return;
                }
                if (!grid) return;
                // The PRIMARY hairline tracks the RAW pointer time (the
                // dual-cursor amendment: the hovered row's crosshair follows
                // the mouse, not a data point). u.cursor.left is the pointer
                // offset in the plot area; posToVal reads it back as the
                // pointer's own time. A direct style write per move — no
                // React state, and no bucket dedup: the hairline moves with
                // every pixel.
                const rawTime = u.posToVal(u.cursor.left ?? 0, 'x');
                const cursor = cursorRef.current;
                if (cursor && Number.isFinite(rawTime)) {
                  const gutter =
                    u.rect.left - container.getBoundingClientRect().left;
                  cursor.style.left = `${
                    gutter + u.valToPos(rawTime, 'x')
                  }px`;
                  cursor.classList.remove('hidden');
                }
                // The upward report and the readout stay deduped by the
                // snapped bucket: the stack's broadcast (and the other rows'
                // floor-snapped second cursors) only change when the pointer
                // crosses a bucket, so one report per bucket keeps the
                // legend churn at one update per point crossed. What is
                // reported is the RAW pointer time — each row floors it to
                // its own data.
                const idx = grid.nearestDataRow(grid.xColumn[rawIdx]) ?? rawIdx;
                if (lastIdxRef.current === idx) {
                  return; // same bucket — nothing to broadcast
                }
                lastIdxRef.current = idx;
                onCursorRef.current?.(rawTime);
                setReadout({
                  x: grid.xColumn[idx],
                  row: idx,
                  // The band's MIDDLE — the bucket's AVG (plot-resolution
                  // D5): the readout keeps today's one-value-per-series
                  // table while the band carries the min/max spread
                  // visually.
                  values: grid.columns.map((col) => col[idx]?.[1] ?? null),
                });
              },
            ],
          },
        },
        data,
        container,
      );
      uplotRef.current = graph;

      // Report the container's size UPWARD through the handle's
      // getPlotWidth (plot-resolution D1): live queries derive their bucket
      // count from it — one bucket per pixel column. A ref, NOT state, and
      // deliberately NOT in this effect's deps below: a resize must redraw
      // (setSize), never recreate the plot. uPlot needs EXPLICIT pixel sizes
      // (unlike dygraphs' zero-arg resize(), which read the container's
      // live size itself); the height rides along — an `absolute inset-0`
      // box that has a width has been laid out, so both read together (the
      // unmeasured pre-layout state reports no width at all). The
      // synchronous first measurement makes the width available as soon as
      // the plot mounts; the observer keeps it current.
      const reportSize = () => {
        const width = container.clientWidth;
        widthRef.current = width > 0 ? width : null;
        if (width > 0 && uplotRef.current === graph) {
          graph.setSize({ width, height: container.clientHeight });
        }
      };
      reportSize();
      const observer = new ResizeObserver(reportSize);
      observer.observe(container);

      // Wheel gestures (CDR item 12 splits them): the PLAIN wheel pans the
      // window along time at constant span; Ctrl/Cmd+wheel zooms at the
      // cursor, the same lens semantics as drag-zoom (uPlot's native cursor
      // drag) — the window rides the x scale, capture freezes it (D7), and
      // the settled window is reported upward for a re-query at the
      // resolution it deserves (amendment A1); the manual "Refresh" stays as
      // an explicit override. A NATIVE non-passive listener: React's
      // onWheel cannot preventDefault (React attaches wheel passively at the
      // root), so the page would scroll while the plot moved. Zooming all
      // the way out returns to the full-run overview (the scale is set to
      // the channels' catalog bounds — capture's "zoomed" derivation falls
      // back to the queried range again); zooming in clamps at a 10ms span
      // so the window can never degenerate; panning clamps at the union
      // bounds keeping the span.
      const MIN_HALF_MS = 5;
      // The pan rate (CDR item 12): the plain wheel pans along time at a
      // constant span, proportional to the visible span — a mouse notch
      // (~100px) moves ~15% of the window, the same coefficient the zoom's
      // exponential uses, so one gesture family feels consistent.
      const PAN_RATE = 0.0015;
      // Map-zoom settle report (amendment A1): the settled visible window
      // is reported upward so the parent can re-query at the resolution
      // the window deserves. The DEBOUNCE guards the ACCUMULATING gestures
      // (item 20): a wheel burst spans many notches with natural pauses,
      // and a mid-gesture pause must not fire a query — every notch
      // reschedules the timer, one report per gesture. A deliberate act
      // (a drag-select or a pan RELEASE) has no such accumulation: the
      // window is final at pointer-up, so those settle IMMEDIATELY
      // (settleNow — the same code path minus the timer).
      let settleTimer: number | undefined;
      const reportSettled = () => {
        const settled = xWindow(uplotRef.current);
        if (settled) onZoomSettleRef.current?.(settled);
      };
      const scheduleSettle = () => {
        if (!onZoomSettleRef.current) return;
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(reportSettled, ZOOM_SETTLE_MS);
      };
      /**
       * The immediate settle (item 20): fire the report synchronously and
       * clear any pending wheel timer. The parent's applyZoomWindow carries
       * the guards — the busy gate, the deadband, the two-trigger query
       * gates, the generation guard — so an immediate report is the same
       * code path minus the timer. For the gestures whose window is FINAL
       * at pointer-up (the middle-drag pan: our own per-move setScale
       * commits it); the drag-select release reads a frame out instead
       * (settleAfterCommit below).
       */
      const settleNow = () => {
        if (!onZoomSettleRef.current) return;
        window.clearTimeout(settleTimer);
        settleTimer = undefined;
        reportSettled();
      };
      /**
       * The drag-select release's immediate settle (item 20). "Immediate"
       * means the 500ms quiet period is gone — but the READ must still
       * land after uPlot commits the drag: uPlot applies the selection's
       * scale in a document-level mouseup handler, and the browser fires
       * that AFTER the pointerup this settles from, so a synchronous read
       * would report the PRE-drag window (the deadband would reject the
       * unchanged lens). The report rides one frame — the reportInterim
       * idiom, rAF with a timeout fallback: past the commit, still instant
       * to the user. The pending wheel timer clears at once; the gesture
       * is deliberate.
       */
      let settleFrame: number | undefined;
      const cancelSettleFrame = () => {
        if (settleFrame === undefined) return;
        window.cancelAnimationFrame(settleFrame);
        window.clearTimeout(settleFrame);
        settleFrame = undefined;
      };
      const settleAfterCommit = () => {
        if (!onZoomSettleRef.current) return;
        window.clearTimeout(settleTimer);
        settleTimer = undefined;
        cancelSettleFrame();
        const schedule =
          typeof window.requestAnimationFrame === 'function'
            ? (cb: () => void) => window.requestAnimationFrame(cb)
            : (cb: () => void) => window.setTimeout(cb, 16);
        settleFrame = schedule(() => {
          settleFrame = undefined;
          reportSettled();
        });
      };
      // Live visual sync (CDR item 13): the window rides upward per gesture
      // event so the stack moves together DURING the gesture, not just at the
      // settle. rAF-throttled: a burst of events within one frame coalesces
      // into ONE report carrying the latest window (the source row's own
      // redraw is per-event; the broadcast to the other rows rides the
      // frame). jsdom lacks requestAnimationFrame — the setTimeout fallback
      // keeps the idiom identical and testable.
      let interimHandle: number | undefined;
      let interimPending = false;
      const cancelInterim = () => {
        if (interimHandle === undefined) return;
        window.cancelAnimationFrame(interimHandle);
        window.clearTimeout(interimHandle);
        interimHandle = undefined;
        interimPending = false;
      };
      const reportInterim = () => {
        if (!onZoomInterimRef.current || interimPending) return;
        interimPending = true;
        const schedule =
          typeof window.requestAnimationFrame === 'function'
            ? (cb: () => void) => window.requestAnimationFrame(cb)
            : (cb: () => void) => window.setTimeout(cb, 16);
        interimHandle = schedule(() => {
          interimPending = false;
          interimHandle = undefined;
          const interim = xWindow(uplotRef.current);
          if (interim) onZoomInterimRef.current?.(interim);
        });
      };
      const onPointerUp = (event: PointerEvent) => {
        // The middle-drag pan settles through its own release (onPanUp):
        // settling here too would report the same window twice within one
        // pointerup, and the second report's busy gate reads the stale
        // closure — the first report's load has not committed busy yet,
        // so the re-query could fan out twice.
        if (event.type === 'pointerup' && panBtn !== null) return;
        // The click gate: a press that stayed within the threshold was a
        // click, not a drag release — there is no window it changed, and
        // settling anyway lets an edge snap re-commit the lens under a
        // gesture that moved nothing (the overlay's marker clicks ride
        // this canvas; a settle would move the lens out from under the
        // popover a click opens).
        const pressed = pressing;
        pressing = false;
        if (
          pressed &&
          Math.abs(event.clientX - pressX) <= PRESS_DRAG_THRESHOLD_PX &&
          Math.abs(event.clientY - pressY) <= PRESS_DRAG_THRESHOLD_PX
        ) {
          return;
        }
        // Item 20: the drag-select release is a deliberate act — the
        // window is final at pointer-up, so the settle skips the quiet
        // period. The READ rides the next frame (settleAfterCommit):
        // uPlot commits the selection in a document-level mouseup the
        // browser fires after this pointerup. The wheel keeps the
        // debounce (the accumulating gesture).
        settleAfterCommit();
        // A drag-select release carries the window upward at once (the wheel
        // notches ride reportInterim inside onWheel).
        reportInterim();
      };
      const onWheel = (event: WheelEvent) => {
        const u = uplotRef.current;
        if (!u || u !== graph) return;
        // The lens ceiling rides the published ref: this handler outlives
        // effect runs (an in-place swap keeps the plot), and the ceiling
        // follows the data extent.
        const grid = plotDataRef.current;
        if (!grid) return;
        const { clampLo, clampHi } = grid;
        event.preventDefault();
        // Normalize deltaMode: 0 = pixels, 1 = lines (Firefox), 2 = pages.
        const normalize = (value: number) =>
          event.deltaMode === 1
            ? value * 16
            : event.deltaMode === 2
              ? value * 480
              : value;
        const dy = normalize(event.deltaY);
        const dx = normalize(event.deltaX);
        const range = xWindow(u);
        if (!range) return; // the scale isn't ranged yet — nothing to move
        const [lo, hi] = range;
        const span = hi - lo;

        if (event.ctrlKey || event.metaKey) {
          // Ctrl/Cmd+wheel = zoom at the cursor (the Figma/Sheets
          // convention; Cmd already means "zoom" in the gesture family —
          // Cmd+drag zooms a range). The wheel-zoom logic rides over
          // unchanged, now behind the modifier: scroll up = zoom in, down =
          // zoom out; exponential so trackpad flicks stay smooth and a wheel
          // notch (~100px) is ~1.16×. Trackpad pinch arrives as
          // ctrlKey+wheel, so pinch-zoom lands here too.
          const factor = Math.exp(dy * 0.0015);
          // clientX → plot-area px (u.rect is the plot area's global rect).
          const cursorPx = event.clientX - u.rect.left;
          // The data value (epoch ms) under the cursor in the CURRENT window.
          const anchorAt = u.posToVal(cursorPx, 'x');
          const anchor = Number.isFinite(anchorAt) ? anchorAt : (lo + hi) / 2;
          const newSpan = Math.max(span * factor, MIN_HALF_MS * 2);
          if (newSpan >= clampHi - clampLo) {
            u.setScale('x', { min: clampLo, max: clampHi });
            scheduleSettle();
            reportInterim();
            return;
          }
          // Keep the anchor at the cursor's FRACTIONAL position in the plot
          // area. Centering the window ON the anchor value instead (the naive
          // lens, and what the dygraphs handler did) walks the window toward
          // the near edge on successive notches: every redraw moves the value
          // under the cursor, so the "center" migrates and the extent clamps
          // pin one edge until the window collapses there.
          const plotWid = u.valToPos(hi, 'x');
          const pct =
            plotWid > 0
              ? Math.min(1, Math.max(0, cursorPx / plotWid))
              : 0.5;
          let from = anchor - pct * newSpan;
          let to = from + newSpan;
          // Clamp to the lens ceiling, keeping the span.
          if (from < clampLo) {
            from = clampLo;
            to = clampLo + newSpan;
          }
          if (to > clampHi) {
            to = clampHi;
            from = clampHi - newSpan;
          }
          u.setScale('x', { min: from, max: to });
          scheduleSettle();
          reportInterim();
          return;
        }

        // Wheel = pan along time at a constant span (CDR item 12): wheel-
        // down = later in time (the document-scroll metaphor), proportional
        // to the visible span (trackpad inertia smooth, mouse notches sane);
        // the horizontal component (deltaX — trackpad horizontal swipe, tilt
        // wheel) pans on the same axis. Clamped at the channels' union bounds,
        // keeping the span. The pan rides the existing lens machinery:
        // reportInterim keeps the other rows aligned per event (item 13's
        // live mechanism), and the settle debounce reports when quiet — a pan
        // past the committed range triggers the existing escape re-query.
        const shift = (dx + dy) * PAN_RATE * span;
        let from = lo + shift;
        let to = from + span;
        if (from < clampLo) {
          from = clampLo;
          to = clampLo + span;
        }
        if (to > clampHi) {
          to = clampHi;
          from = clampHi - span;
        }
        // Already pinned at the edge — the window did not move.
        if (from === lo && to === hi) return;
        u.setScale('x', { min: from, max: to });
        scheduleSettle();
        reportInterim();
      };
      container.addEventListener('wheel', onWheel, { passive: false });
      // The drag-zoom is uPlot's own native cursor drag, which the component
      // does not otherwise observe: its end is a pointerup on the container,
      // and that is the settle signal for drag gestures.
      container.addEventListener('pointerup', onPointerUp);
      container.addEventListener('pointercancel', onPointerUp);
      // The press origin behind the release's settle gate: uPlot's cursor
      // drag ends at a pointerup — but so does a plain CLICK, and a
      // click's settle reports the window a frame out, where an edge
      // snap can re-commit the lens. The press origin (the same 4px
      // family as the tree's and the stack's reorder gestures) lets the
      // release tell the two apart: only a press that MOVED was a drag
      // release; a press that stayed is a click, and a click has no
      // window to settle. (The overlay's marker clicks resolve at the
      // document level and ride this same canvas — a settle racing them
      // would move the lens under the popover they open.)
      let pressX = 0;
      let pressY = 0;
      let pressing = false;
      const onPressDown = (event: PointerEvent) => {
        if (event.button !== 0) return;
        pressing = true;
        pressX = event.clientX;
        pressY = event.clientY;
      };
      container.addEventListener('pointerdown', onPressDown);
      // Middle-button pan (CDR item 12): uPlot's native drag-zoom rides
      // button 0 (filtBtn0), so button 1 is free — and the gesture family
      // wants it for panning (Cmd+drag stays zoom-to-range; uPlot ignores the
      // modifier). The press starts a tracked pan; movement shifts the window
      // by the pointer delta's TIME value (posToVal over the plot width),
      // clamped at the union bounds. The lens machinery carries the rest:
      // per-event reportInterim (item 13) and the settle debounce.
      let panBtn: number | null = null;
      let panStartX = 0;
      let panStartLo = 0;
      let panStartHi = 0;
      const onPanDown = (event: PointerEvent) => {
        if (event.button !== 1) return;
        const plot = uplotRef.current;
        if (!plot || plot !== graph) return;
        const grid = plotDataRef.current;
        if (!grid) return;
        event.preventDefault();
        panBtn = event.button;
        panStartX = event.clientX;
        panStartLo = xWindow(plot)?.[0] ?? 0;
        panStartHi = xWindow(plot)?.[1] ?? 0;
      };
      const onPanMove = (event: PointerEvent) => {
        if (panBtn === null) return;
        // The middle button released OUTSIDE the container (no pointer
        // capture — the release's pointerup never lands here): the buttons
        // mask (bit 4 = middle) gone ends the pan and settles it.
        if ((event.buttons & 4) === 0) {
          panBtn = null;
          scheduleSettle();
          return;
        }
        const plot = uplotRef.current;
        if (!plot || plot !== graph) return;
        const grid = plotDataRef.current;
        if (!grid) return;
        const { clampLo, clampHi } = grid;
        const span = panStartHi - panStartLo;
        // The pixel delta over the plot width, in TIME units of the window
        // the drag STARTED on: reading the scale per move would feed the
        // moved window back in (a feedback loop), so the delta is raw.
        // Drag right = earlier in time (the "grab the paper" metaphor).
        const plotWid = plot.rect.width;
        const delta =
          plotWid > 0
            ? ((event.clientX - panStartX) / plotWid) * span
            : 0;
        let from = panStartLo - delta;
        let to = from + span;
        if (from < clampLo) {
          from = clampLo;
          to = clampLo + span;
        }
        if (to > clampHi) {
          to = clampHi;
          from = clampHi - span;
        }
        plot.setScale('x', { min: from, max: to });
        scheduleSettle();
        reportInterim();
      };
      const onPanUp = (event: PointerEvent) => {
        if (panBtn === null || event.button !== panBtn) return;
        panBtn = null;
        // Item 20: the pan's release is a deliberate act — the window is
        // final at pointer-up; settle IMMEDIATELY. The per-move
        // scheduleSettle stays as the safety net for the
        // release-outside-the-container case (the buttons-mask check ends
        // and settles the pan when the pointerup never lands here).
        settleNow();
      };
      container.addEventListener('pointerdown', onPanDown);
      container.addEventListener('pointermove', onPanMove);
      container.addEventListener('pointerup', onPanUp);

      // The attachments' teardown, held in a ref: the plot outlives the
      // effect runs (an in-place swap keeps it), so destruction is NOT the
      // per-run cleanup's job — recreate, empty channels, and unmount call
      // this (disposePlot above, the unmount effect below).
      teardownRef.current = () => {
        container.removeEventListener('wheel', onWheel);
        container.removeEventListener('pointerup', onPointerUp);
        container.removeEventListener('pointercancel', onPointerUp);
        container.removeEventListener('pointerdown', onPanDown);
        container.removeEventListener('pointerdown', onPressDown);
        container.removeEventListener('pointermove', onPanMove);
        container.removeEventListener('pointerup', onPanUp);
        window.clearTimeout(settleTimer);
        cancelSettleFrame();
        cancelInterim();
        observer.disconnect();
      };
      layoutIdsRef.current = channels.map((c) => c.id);
      // initialDateWindow rides the deps deliberately: the seeded window
      // is committed in the same batch as the series, so this effect sees
      // both together — and a user operation clears the prop alongside its
      // own series commit (the parent's onCommit), never on its own, so no
      // recreation is triggered by the prop alone. showXAxis rides them
      // the same way: the axis config is applied AT creation, and no mount
      // site flips it on a live plot (the row panels collapse their axis
      // for their whole life, the standalone chart keeps its).
      // The measured width (D1) is deliberately NOT among the deps: it
      // reaches the parent through widthRef/getPlotWidth, so a resize
      // redraws (setSize) without touching the plot.
      // This effect carries NO cleanup: the plot's lifecycle is manual
      // (in-place swap, recreate, empty, unmount) and disposePlot owns the
      // destruction.
    },
    [
      channels,
      series,
      initialDateWindow,
      showXAxis,
      hiddenChannelIds,
      disposePlot,
    ],
  );

    // The shared cursor arriving from the stack (row-plot D4; the
    // dual-cursor amendment): on a row that is NOT the pointer's source,
    // floor the broadcast RAW pointer time to this row's OWN latest data
    // point at or before it and place the SECOND hairline there — grids can
    // differ per row (per-row density caps), so each row floors its own. The
    // source row shows only its primary hairline (its own hook owns it, at
    // the raw pointer time); this row shows only its secondary, in the
    // distinct color. A null broadcast (the pointer left the plot), a time
    // before this row's first data point, or no plot hides the secondary.
    // The secondary has its own element (secondaryRef), so it never contends
    // with the source hook's primary dedup guard (lastIdxRef).
    useEffect(() => {
      if (isCursorSource) {
        secondaryRef.current?.classList.add('hidden');
        return;
      }
      const secondary = secondaryRef.current;
      const u = uplotRef.current;
      const grid = plotDataRef.current;
      if (!secondary) return;
      if (externalCursorTime == null || !u || !grid) {
        secondary.classList.add('hidden');
        return;
      }
      const idx = grid.floorDataRow(externalCursorTime);
      if (idx == null) {
        secondary.classList.add('hidden');
        return;
      }
      const gutter =
        u.rect.left - (containerRef.current?.getBoundingClientRect().left ?? 0);
      secondary.style.left = `${gutter + u.valToPos(grid.xColumn[idx], 'x')}px`;
      secondary.classList.remove('hidden');
    }, [externalCursorTime, isCursorSource]);

    // Unmount-only teardown: the plot outlives the effect runs, so THIS
    // cleanup owns destruction (StrictMode's simulated remount rides it
    // too: the first plot is disposed, the re-run recreates).
    useEffect(() => () => disposePlot(), [disposePlot]);

    const labels = seriesLabels(channels);

    return (
      <div className="absolute inset-0">
        <div ref={containerRef} className="absolute inset-0" />
        {/* Vertical cursor — TWO hairlines, one element each (the
            dual-cursor amendment). The PRIMARY (foreground/40) belongs to
            the row under the pointer: its own setCursor hook places it at
            the RAW pointer time, tracking the mouse. The SECONDARY
            (chart-3, a distinct color) belongs to every OTHER row: the
            external effect floors the broadcast pointer time to that row's
            own latest data point and places it there. A row shows exactly
            one — the source its primary, the rest their secondary. Both are
            SIBLINGS of the plot container (uPlot owns that DOM),
            pointer-events-none so they cannot steal the plot's own mouse
            interaction, moved by direct style writes (no React state per
            cursor move). Shown only while their cursor exists. */}
        <div
          ref={cursorRef}
          data-cursor="primary"
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 hidden w-px bg-foreground/40"
        />
        <div
          ref={secondaryRef}
          data-cursor="secondary"
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 hidden w-px bg-chart-3"
        />
        {/* The hover readout — series names always, and on hover the snapped
            bucket's full UTC timestamp + every series' value at it: the
            plot's built-in legend stays off (this mini table replaces it).
            pointer-events-none: it must never block the plot underneath. */}
        {channels.length > 0 && showReadoutTable && (
          <div className="pointer-events-none absolute right-2 top-2 max-h-[75%] overflow-hidden rounded border border-border bg-background/85 px-2 py-1.5 text-xs">
            <div className="mb-1 font-mono text-[0.6875rem] tabular-nums text-muted-foreground">
              {readout
                ? formatEpochMsUtc(readout.x)
                : 'Hover the chart for values'}
            </div>
            <table className="border-collapse">
              <tbody>
                {channels.map((c, i) => (
                  <tr key={c.id}>
                    <td className="py-0.5 pr-1.5 align-middle">
                      <span
                        className="inline-block size-2 rounded-[2px]"
                        style={{
                          backgroundColor: seriesColor(i),
                        }}
                      />
                    </td>
                    <td
                      className="max-w-44 truncate py-0.5 pr-2 align-middle"
                      title={labels[i]}
                    >
                      {labels[i]}
                    </td>
                    <td className="py-0.5 text-right align-middle font-mono tabular-nums">
                      {formatValue(readout?.values[i] ?? null)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  },
);

export default TimeseriesPlot;
