import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import Dygraph from 'dygraphs';
import {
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
 */
const TimeseriesPlot = forwardRef<TimeseriesPlotHandle, TimeseriesPlotProps>(
  function TimeseriesPlot({ channels, series, initialDateWindow }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const graphRef = useRef<Dygraph | null>(null);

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
      }),
      [],
    );

    useEffect(() => {
      const container = containerRef.current;
      if (!container || channels.length === 0) return;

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
      const columns = channels.map((c) => {
        const s = byId.get(c.id);
        const valueAt = new Map<number, number | null>();
        if (s) s.timestamps.forEach((t, i) => valueAt.set(t, s.values[i]));
        return axis.map((t) => valueAt.get(t) ?? null);
      });
      // dygraphs x is epoch milliseconds; null y values render as gaps.
      const rows: (number | null)[][] = axis.map((t, i) => [
        t * 1000,
        ...columns.map((column) => column[i]),
      ]);

      const units = [
        ...new Set(
          channels.map((c) => c.unit).filter((u): u is string => u !== null),
        ),
      ];
      const graph = new Dygraph(container, rows, {
        labels: ['Time', ...labels],
        legend: 'always',
        colors: PALETTE,
        strokeWidth: 1.5,
        // Respect reduced motion (the e2e suite runs reducedMotion: 'reduce').
        animatedZooms: false,
        // Buckets without samples are null and must stay gaps.
        connectSeparatedPoints: false,
        // The lakehouse buckets in UTC; render the axis the same way.
        labelsUTC: true,
        axisLabelFontSize: 11,
        // Canvas-side dark-theme colors (axis/legend text is DOM — index.css).
        gridLineColor: 'rgba(255, 255, 255, 0.10)',
        axisLineColor: 'rgba(255, 255, 255, 0.35)',
        highlightSeriesBackgroundColor: 'rgba(255, 255, 255, 0.06)',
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

      const observer = new ResizeObserver(() => {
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

      return () => {
        observer.disconnect();
        graph.destroy();
        graphRef.current = null;
      };
      // initialDateWindow rides the deps deliberately: the seeded window
      // is committed in the same batch as the series, so the creation
      // effect sees both together — and a user operation clears the prop
      // alongside its own series commit (the parent's onCommit), never on
      // its own, so no recreation is triggered by the prop alone.
    }, [channels, series, initialDateWindow]);

    return <div ref={containerRef} className="absolute inset-0" />;
  },
);

export default TimeseriesPlot;
