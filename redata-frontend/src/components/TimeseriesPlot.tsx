import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import Dygraph from 'dygraphs';
import {
  formatUtcDateTime,
  seriesLabels,
  type PlotChannel,
  type SeriesResult,
} from '@/api/timeseries';

/**
 * Series colors: a fixed 400-weight palette, cycled per series by dygraphs'
 * `colors` option. Chosen to stay legible on the dark background (the app is
 * dark-only); the axis/legend text styling lives in index.css because
 * dygraphs v2 renders those as DOM.
 */
const PALETTE = [
  '#38bdf8', // sky-400
  '#fbbf24', // amber-400
  '#34d399', // emerald-400
  '#fb7185', // rose-400
  '#a78bfa', // violet-400
  '#22d3ee', // cyan-400
  '#fb923c', // orange-400
  '#e879f9', // fuchsia-400
];

/** Readout value formatting: grouped with up to 3 decimals, exponential for
 * extreme magnitudes, em dash for gaps (null buckets). */
function formatValue(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs !== 0 && (abs < 0.001 || abs >= 1e6)) return v.toExponential(2);
  return v.toLocaleString(undefined, { maximumFractionDigits: 3 });
}

/**
 * One bucket's dygraphs y-cell (plot-resolution D5): the [min, avg, max]
 * triple `customBars` draws as a band low↔high with the series line through
 * the middle — or null for an empty bucket. The server nulls all three
 * arrays together (the all-or-nothing contract), so a null cell IS the
 * gap: dygraphs' CustomBarsHandler renders it `[x, null, [null, null]]` and
 * both the band and the centerline break there.
 */
type EnvelopeCell = [number, number, number] | null;

export interface TimeseriesPlotHandle {
  /** Back to the full queried range (dygraphs' native reset). */
  resetZoom(): void;
  /** Currently visible x-range in epoch ms; null when no graph exists. */
  getVisibleXRange(): [number, number] | null;
  /**
   * The zoom window in epoch ms — null when the user has NOT zoomed (or no
   * graph exists). dygraphs' xAxisRange() never returns null (unzoomed it is
   * the data extent), so "zoomed" is isZoomed('x'): dateWindow_ set by the
   * drag-zoom, cleared by resetZoom. Capture freezes this window when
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
   * the graph on every resize).
   */
  getPlotWidth(): number | null;
}

interface TimeseriesPlotProps {
  /** Plotted channels in series order (labels and colors derive from it). */
  channels: PlotChannel[];
  /** Series results, matched to channels by id (server order is irrelevant). */
  series: SeriesResult[];
  /**
   * Initial viewport (epoch ms) — the seeded baseline's frozen zoom window
   * (design D7's zoom refinement). Rides the graph's creation as
   * dygraphs' `dateWindow` option: the graph is recreated when series
   * change, which clears `dateWindow_`, so the window must be there at
   * creation — whenever this prop is set alongside new data, the fresh
   * graph opens zoomed to it. A live session passes null (the parent
   * clears it once the seed commits).
   */
  initialDateWindow?: [number, number] | null;
}

/**
 * Thin wrapper over dygraphs 2.2 (the design's explicit chart choice):
 * created on mount, destroyed on unmount, recreated when the data changes
 * (≤20 series × ≤10k points is well within canvas performance, and
 * recreation keeps options correct after a re-query). Numeric epoch-ms x
 * values get dygraphs' default date axis (dateTicker + UTC formatting via
 * `labelsUTC`); null values render as gaps.
 *
 * Plot-resolution (D5): every series draws as a min/avg/max ENVELOPE —
 * dygraphs' `customBars` band low↔high with the AVG centerline through the
 * middle (a slow channel's collapsed band reads as the old flat line), and
 * the container's measured width is reported upward for the pixel-derived
 * bucket count (D1, `getPlotWidth`).
 */
const TimeseriesPlot = forwardRef<TimeseriesPlotHandle, TimeseriesPlotProps>(
  function TimeseriesPlot({ channels, series, initialDateWindow }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const graphRef = useRef<Dygraph | null>(null);
    const cursorRef = useRef<HTMLDivElement>(null);
    // The container's measured width (CSS px), reported upward through the
    // handle (D1). A ref, NOT state: a resize redraws but must never
    // re-render this component nor re-enter the creation effect's deps.
    const widthRef = useRef<number | null>(null);

    // The hover readout: the snapped bucket's timestamp (epoch ms) and every
    // series' value at that row. null = not hovering (the panel shows its
    // idle state). Driven by dygraphs' select/deselect events — the same
    // nearest-point selection that draws the highlight circles — so hairline,
    // circles, and table always agree on the bucket.
    const [readout, setReadout] = useState<{
      x: number;
      row: number;
      values: (number | null)[];
    } | null>(null);
    // Dedup guard: select fires per pointer move, but the readout only
    // changes when the snapped bucket does.
    const lastSelRef = useRef<{ x: number; row: number } | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        resetZoom: () => graphRef.current?.resetZoom(),
        getVisibleXRange: () => {
          const graph = graphRef.current;
          return graph ? graph.xAxisRange() : null;
        },
        getZoomedXRange: () => {
          const graph = graphRef.current;
          // isZoomed('x') ⇔ dateWindow_ set (drag-zoom) ⇔ the visible range
          // is the user's window rather than the data extent.
          return graph && graph.isZoomed('x') ? graph.xAxisRange() : null;
        },
        getPlotWidth: () => widthRef.current,
      }),
      [],
    );

    useEffect(() => {
      const container = containerRef.current;
      if (!container || channels.length === 0) return;

      // CR-4-4: a recreated graph (chip add/remove, series reload, seeded-
      // zoom commit) must not inherit the previous graph's readout —
      // destroy() never fires deselect — so reset here, on every creation.
      setReadout(null);
      // Local copy for the cleanup: react-hooks requires the ref's value
      // to be captured inside the effect, not read at cleanup time.
      const cursorEl = cursorRef.current;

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
      // [min, avg, max] ENVELOPE cells (plot-resolution D5): customBars
      // parses each y cell as a 3-element array — band drawn low↔high,
      // series line through the middle. An empty bucket is null in all
      // three arrays (the server's all-or-nothing contract) → a null CELL:
      // the handler emits [x, null, [null, null]] and both band and line
      // break there (the gap, not a zero). A cell missing any leg can only
      // come from a contract violation — it gaps too, defensively.
      const columns = channels.map((c) => {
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
      // The x cells are DATE objects, not epoch milliseconds: dygraphs
      // picks the axis formatters from the data's shape (isDateLike on the
      // first cell), and numeric x falls back to numberAxisLabelFormatter —
      // the axis then read "1.80e+12" instead of UTC times (found in the
      // 2026-12-08 demo pass; labelsUTC only takes effect on the date-axis
      // formatters). Date objects get dateTicker + dateAxisLabelFormatter,
      // which honor labelsUTC below; dateWindow and the crosshair stay in
      // epoch ms (dygraphs converts on ingest). Null y values render as
      // gaps.
      const rows: (Date | EnvelopeCell)[][] = axis.map((t, i) => [
        new Date(t * 1000),
        ...columns.map((column) => column[i]),
      ]);

      const units = [
        ...new Set(
          channels.map((c) => c.unit).filter((u): u is string => u !== null),
        ),
      ];
      // Per-series drawPoints gate (D5 amendment — see the options comment
      // below). The grid's own step IS the server's bucket width (the axis
      // is uniform); the channel's average sample interval comes from its
      // catalog row. A single-bucket grid keeps its dot (it IS the
      // sample); a channel whose catalog bounds are missing cannot verify
      // sample-hood and draws none — honest defaults both ways.
      const pointSeries: Record<string, { drawPoints: boolean }> = {};
      channels.forEach((c, i) => {
        const ts = byId.get(c.id)?.timestamps;
        const bucketMs = ts && ts.length > 1 ? (ts[1] - ts[0]) * 1000 : null;
        const intervalMs =
          c.rowCount !== null && c.rowCount > 1 && c.tsMin && c.tsMax
            ? (Date.parse(c.tsMax) - Date.parse(c.tsMin)) / (c.rowCount - 1)
            : null;
        pointSeries[labels[i]] = {
          drawPoints:
            bucketMs === null
              ? true
              : intervalMs !== null && bucketMs <= intervalMs,
        };
      });
      // Snap crosshair + readout plugin (Mark, 2026-12-07): dygraphs fires
      // select/deselect as the pointer moves, carrying the snapped bucket —
      // selectedX (its data x) and selectedRow (its index in the local rows).
      // The hairline is positioned with the PUBLIC toDomXCoord, so it tracks
      // the highlight circles rather than the raw pointer. The bundled
      // extras/crosshair plugin was not used: a deep untyped UMD import whose
      // handler reads pre-2.x event shapes (e.dygraph.selPoints_).
      const cursorPlugin = {
        activate: () => ({
          select: (e: {
            dygraph: Dygraph;
            selectedX?: number;
            selectedRow?: number;
          }) => {
            if (
              typeof e.selectedX !== 'number' ||
              typeof e.selectedRow !== 'number'
            ) {
              return;
            }
            const last = lastSelRef.current;
            if (last && last.x === e.selectedX && last.row === e.selectedRow) {
              return; // same bucket — the DOM already shows it
            }
            lastSelRef.current = { x: e.selectedX, row: e.selectedRow };
            const rowIdx = e.selectedRow;
            const px = e.dygraph.toDomXCoord(e.selectedX);
            const cursor = cursorRef.current;
            if (cursor && typeof px === 'number') {
              cursor.style.left = `${px}px`;
              cursor.classList.remove('hidden');
            }
            setReadout({
              x: e.selectedX,
              row: rowIdx,
              // The band's MIDDLE — the bucket's AVG (plot-resolution D5):
              // the readout keeps today's one-value-per-series table while
              // the band carries the min/max spread visually.
              values: columns.map((col) => col[rowIdx]?.[1] ?? null),
            });
          },
          deselect: () => {
            lastSelRef.current = null;
            cursorRef.current?.classList.add('hidden');
            setReadout(null);
          },
        }),
      };
      const graph = new Dygraph(container, rows, {
        labels: ['Time', ...labels],
        // The built-in legend is replaced by the hover readout panel (a mini
        // table with a full UTC timestamp — Mark, 2026-12-07): dygraphs'
        // legend DOM is a span strip that can't become a table, and keeping
        // both would show every value twice.
        legend: 'never',
        colors: PALETTE,
        strokeWidth: 1.5,
        // The min/avg/max envelope (plot-resolution D5): dygraphs' native
        // primitive — each [min, avg, max] cell draws a band low↔high with
        // the series line through the middle (bars-custom.js). The y-axis
        // scales to the envelope extremes (BarsHandler.getExtremeYValues),
        // so the band always fits. fillGraph stays UNUSED: dygraphs warns
        // it is incompatible with customBars.
        customBars: true,
        // Dots ONLY where a dot IS a sample (D5 amendment, 2026-12-08
        // live review — Mark: "should data points show if the plot is
        // being min/maxed? … is there a point where if I zoom in enough,
        // the data point become available?"). A bucket's value is the mean
        // of its samples, so at vehicle scale a dot would be a mean
        // pretending to be a sample — and a 5 kHz channel can never get
        // below 5 samples per bucket (the 1 ms storage floor). Per series,
        // points draw only when the grid step is at or under the
        // channel's average sample interval (catalog rowCount vs ts span)
        // — the regime where the dot IS the sample; dense views carry the
        // picture with band + centerline, deep zooms reveal true points.
        // Radius 2 (Mark, 2026-12-07); see pointSeries for the gate.
        series: pointSeries,
        pointSize: 2,
        // Respect reduced motion (the e2e suite runs reducedMotion: 'reduce').
        animatedZooms: false,
        // Buckets without samples are null and must stay gaps. Verified
        // source-compatible with customBars (design D5, risk 1): the band
        // renderer (_errorPlotter) breaks the polygon at null points the
        // same way the line does — FLAGGED for the live visual pass anyway.
        connectSeparatedPoints: false,
        // The lakehouse buckets in UTC; render the axis the same way.
        labelsUTC: true,
        axisLabelFontSize: 11,
        // Canvas-side dark-theme colors (axis/legend text is DOM — index.css).
        gridLineColor: 'rgba(255, 255, 255, 0.10)',
        axisLineColor: 'rgba(255, 255, 255, 0.35)',
        highlightSeriesBackgroundColor: 'rgba(255, 255, 255, 0.06)',
        // The snap crosshair + readout (see cursorPlugin above).
        plugins: [cursorPlugin],
        // Units on the y axis only when every plotted series shares one.
        ...(units.length === 1 ? { ylabel: units[0] } : {}),
        // The seeded baseline's frozen zoom window (design D7 zoom
        // refinement), applied AT creation via dygraphs' dateWindow
        // option: the graph is recreated whenever the data changes, which
        // clears `dateWindow_`, so the window has to ride creation — a
        // post-hoc handle call would not survive the seeded load's
        // (re)creation. The parent clears the prop once a user operation
        // commits, so a live session's later recreations open unzoomed.
        ...(initialDateWindow ? { dateWindow: initialDateWindow } : {}),
      });
      graphRef.current = graph;

      // Report the container's width (CSS px) UPWARD through the handle's
      // getPlotWidth (plot-resolution D1): live queries derive their bucket
      // count from it — one bucket per pixel column. A ref, NOT state, and
      // deliberately NOT in this effect's deps below: a resize must redraw,
      // never recreate the graph. clientWidth is exactly what dygraphs'
      // zero-arg resize() draws to (maindiv_.clientWidth). The synchronous
      // first measurement makes the width available as soon as the graph
      // mounts; the observer keeps it current (a non-positive read — jsdom,
      // or a pre-layout container — reports "no width yet").
      const reportWidth = () => {
        const width = container.clientWidth;
        widthRef.current = width > 0 ? width : null;
      };
      reportWidth();
      const observer = new ResizeObserver(() => {
        reportWidth();
        if (graphRef.current === graph) {
          // Zero-argument resize(): dygraphs reads the container's LIVE
          // size and redraws. The two-argument form must NOT be used here:
          // it sets inline px width/height on the container (dygraphs'
          // maindiv_), which — on this `absolute inset-0` element — pins it
          // (over-constrained box: the right/bottom insets are ignored), so
          // the container stops tracking the pane and this observer never
          // fires again on a pane/window resize (the round-6 defect: "the
          // plot view isn't responsive to window resizes").
          graph.resize();
        }
      });
      observer.observe(container);

      // Wheel zoom (Mark's demo pass, 2026-12-08: "scrolling could zoom in
      // and out"): scroll zooms around the cursor, the same lens semantics
      // as drag-zoom — the window rides dateWindow_, capture freezes it
      // (D7), and "Reload at this range" re-queries at the new resolution.
      // A NATIVE non-passive listener: React's onWheel cannot preventDefault
      // (React attaches wheel passively at the root), so the page would
      // scroll while the plot zoomed. Zooming all the way out returns to
      // the full extent (resetZoom — isZoomed('x') false again, so capture
      // falls back to the queried range); zooming in clamps at a 10ms span
      // so the window can never degenerate.
      const dataLo = axis[0] * 1000;
      const dataHi = axis[axis.length - 1] * 1000;
      const MIN_HALF_MS = 5;
      const onWheel = (event: WheelEvent) => {
        const g = graphRef.current;
        if (!g || g !== graph) return;
        event.preventDefault();
        // Normalize deltaMode: 0 = pixels, 1 = lines (Firefox), 2 = pages.
        const dy =
          event.deltaMode === 1
            ? event.deltaY * 16
            : event.deltaMode === 2
              ? event.deltaY * 480
              : event.deltaY;
        // Scroll down = zoom out, up = zoom in; exponential so trackpad
        // flicks stay smooth and a wheel notch (~100px) is ~1.16×.
        const factor = Math.exp(dy * 0.0015);
        const [lo, hi] = g.xAxisRange();
        const centerAt = g.toDataXCoord(event.clientX - container.getBoundingClientRect().left);
        const center = typeof centerAt === 'number' ? centerAt : (lo + hi) / 2;
        const half = Math.max(((hi - lo) / 2) * factor, MIN_HALF_MS);
        if (half * 2 >= dataHi - dataLo) {
          g.resetZoom();
          return;
        }
        let from = center - half;
        let to = center + half;
        // Clamp to the data extent, keeping the span.
        if (from < dataLo) {
          from = dataLo;
          to = dataLo + half * 2;
        }
        if (to > dataHi) {
          to = dataHi;
          from = dataHi - half * 2;
        }
        g.updateOptions({ dateWindow: [from, to] });
      };
      container.addEventListener('wheel', onWheel, { passive: false });

      return () => {
        container.removeEventListener('wheel', onWheel);
        observer.disconnect();
        graph.destroy();
        graphRef.current = null;
        // CR-4-4: dygraphs' destroy() does NOT fire deselect, so the
        // hairline and the same-bucket dedup guard would survive a
        // recreation (chip add/remove, series reload, seeded-zoom commit)
        // as stale DOM + state — and the guard could swallow the new
        // graph's first select when it snaps to the same bucket. The
        // readout state resets at setup instead (setting state in cleanup
        // would also fire on unmount).
        lastSelRef.current = null;
        cursorEl?.classList.add('hidden');
      };
      // initialDateWindow rides the deps deliberately: the seeded window
      // is committed in the same batch as the series, so the creation
      // effect sees both together — and a user operation clears the prop
      // alongside its own series commit (the parent's onCommit), never on
      // its own, so no recreation is triggered by the prop alone.
      // The measured width (D1) is deliberately NOT among the deps: it
      // reaches the parent through widthRef/getPlotWidth, so a resize
      // redraws (graph.resize) without recreating the graph.
    }, [channels, series, initialDateWindow]);

    const labels = seriesLabels(channels);

    return (
      <div className="absolute inset-0">
        <div ref={containerRef} className="absolute inset-0" />
        {/* Vertical cursor (Mark, 2026-12-07): a hairline snapped to the
            hovered bucket — toDomXCoord of the select event's selectedX, so
            it tracks the highlight circles rather than the raw pointer. A
            SIBLING of the dygraphs container (dygraphs owns that DOM),
            pointer-events-none so it cannot steal the graph's own mouse
            interaction, moved by direct style writes (no React state per
            select). Shown only while a selection exists. */}
        <div
          ref={cursorRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 hidden w-px bg-foreground/40"
        />
        {/* The hover readout — series names always, and on hover the snapped
            bucket's full UTC timestamp + every series' value at it (Mark,
            2026-12-07: "nicer timestamp … values as a mini table").
            Replaces dygraphs' built-in legend. pointer-events-none: it must
            never block the graph underneath. */}
        {channels.length > 0 && (
          <div className="pointer-events-none absolute right-2 top-2 max-h-[75%] overflow-hidden rounded border border-border bg-background/85 px-2 py-1.5 text-xs">
            <div className="mb-1 font-mono text-[0.6875rem] tabular-nums text-muted-foreground">
              {readout
                ? formatUtcDateTime(new Date(readout.x).toISOString())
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
                          backgroundColor: PALETTE[i % PALETTE.length],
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
