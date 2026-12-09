import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import type { PlotChannel, SeriesResult } from '@/api/timeseries';
import TimeseriesPlot, {
  type TimeseriesPlotHandle,
} from './TimeseriesPlot';
import { installDrivableResizeObserver } from '@/test-utils/resizeObserver';

// The wheel-zoom handler (design D12) is a plain DOM listener over the
// graph's PUBLIC methods — so a fake dygraphs pins its contract without a
// browser: cursor-centred exponential zoom, deltaMode normalization, the
// degenerate-span clamp, the extent clamp, and zoom-out-past-the-extent
// falling back to resetZoom. The same fake drives the CR-4-4 recreation
// reset (destroy() never fires deselect, so the crosshair/readout must be
// reset by the effect, not by dygraphs).
const WIDTH = 1000; // the stub's px↔data-x mapping width

const mocks = vi.hoisted(() => ({
  graphs: [] as GraphStub[],
  containers: [] as HTMLElement[],
  // The unzoomed visible range the graph reports (epoch ms).
  dataRange: [0, 100000] as [number, number],
  // dateWindow_ stand-in: set by updateOptions, cleared by resetZoom —
  // exactly the lifecycle the handler relies on (isZoomed ⇔ dateWindow_).
  zoomRange: null as [number, number] | null,
}));

interface GraphStub {
  dateWindow: [number, number] | null;
  resetZooms: number;
  lastDateWindow: [number, number] | null;
  /** The data rows the graph was created with (envelope-cell assertions). */
  rows: unknown[][];
  /** resize() call count — a container resize must REDRAW, not recreate. */
  resizes: number;
  options: {
    plugins?: PluginStub[];
    dateWindow?: [number, number];
    customBars?: boolean;
    /** Per-series overrides (the drawPoints gate, D5 amendment). */
    series?: Record<string, { drawPoints?: boolean }>;
  };
}
interface PluginStub {
  activate: () => {
    select: (e: {
      dygraph: GraphStub;
      selectedX?: number;
      selectedRow?: number;
    }) => void;
    deselect: () => void;
  };
}

// --- Drivable ResizeObserver (plot-resolution D1) -----------------------------
// The shared idiom lives in src/test-utils/resizeObserver.ts (review CR-2-3):
// it replaces the no-op global with a recording stub and drives the real
// callback inside act() (review CR-2-1), against this suite's latest mock
// container.
const { resizeTo, observers } = installDrivableResizeObserver(
  () => mocks.containers[mocks.containers.length - 1],
);

vi.mock('dygraphs', () => ({
  default: class FakeDygraph {
    dateWindow: [number, number] | null = null;
    resetZooms = 0;
    lastDateWindow: [number, number] | null = null;
    rows: unknown[][];
    resizes = 0;
    options: {
      plugins?: PluginStub[];
      dateWindow?: [number, number];
      customBars?: boolean;
      series?: Record<string, { drawPoints?: boolean }>;
    };

    constructor(
      _container: HTMLElement,
      data: unknown,
      options: {
        plugins?: PluginStub[];
        dateWindow?: [number, number];
        customBars?: boolean;
        series?: Record<string, { drawPoints?: boolean }>;
      },
    ) {
      this.options = options;
      this.rows = data as unknown[][];
      this.dateWindow = options?.dateWindow ?? null;
      // A NEW graph starts unzoomed (dygraphs clears dateWindow_ on
      // recreation) — the stub must not leak the previous graph's window.
      mocks.zoomRange = null;
      mocks.containers.push(_container);
      mocks.graphs.push(this);
    }

    xAxisRange(): [number, number] {
      return mocks.zoomRange ?? mocks.dataRange;
    }
    isZoomed(): boolean {
      return mocks.zoomRange !== null;
    }
    // px within the container → data x (epoch ms). jsdom's
    // getBoundingClientRect is all zeros, so clientX IS the px offset.
    toDataXCoord(px: number): number {
      return mocks.dataRange[0] + (px / WIDTH) * (mocks.dataRange[1] - mocks.dataRange[0]);
    }
    toDomXCoord(ms: number): number {
      return ((ms - mocks.dataRange[0]) / (mocks.dataRange[1] - mocks.dataRange[0])) * WIDTH;
    }
    resetZoom(): void {
      this.resetZooms += 1;
      mocks.zoomRange = null;
    }
    updateOptions(o: { dateWindow?: [number, number] }): void {
      if (o.dateWindow) {
        this.lastDateWindow = o.dateWindow;
        mocks.zoomRange = o.dateWindow;
      }
    }
    destroy(): void {}
    resize(): void {
      this.resizes += 1;
    }
  },
}));

// --- Fixtures ------------------------------------------------------------------

const CHANNEL: PlotChannel = {
  id: 'ch-1',
  name: 'thrust',
  unit: 'lbf',
  sourceColumn: 'thrust [lbf]',
  rowCount: 100,
  tsMin: '2026-12-01T00:00:00Z',
  tsMax: '2026-12-01T00:01:40Z',
  runId: 'run-1',
  runName: 'Static Fire #7',
};

// Buckets every 10s over 100s: the handler's data extent is [0, 100000] ms.
// The envelope spreads the avg ±10 (the band); the centerline is the avg.
const series = (id = 'ch-1'): SeriesResult[] => [
  {
    channel: { id, name: CHANNEL.name, unit: CHANNEL.unit },
    timestamps: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    values: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    valuesMin: [-10, 0, 10, 20, 30, 40, 50, 60, 70, 80, 90],
    valuesMax: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110],
  },
];

const wheel = (
  deltaY: number,
  deltaMode = 0,
  clientX = WIDTH / 2,
): WheelEvent => {
  const event = new WheelEvent('wheel', {
    deltaY,
    deltaMode,
    clientX,
    clientY: 10,
    cancelable: true,
    bubbles: true,
  });
  // The LATEST container: a rerender recreates the graph, and the previous
  // container's listener was removed by the cleanup.
  mocks.containers[mocks.containers.length - 1].dispatchEvent(event);
  return event;
};

const hairline = () =>
  [...document.querySelectorAll('div')].find((d) =>
    d.className.includes('w-px'),
  ) as HTMLElement | undefined;

beforeEach(() => {
  mocks.graphs = [];
  mocks.containers = [];
  mocks.zoomRange = null;
  observers.length = 0;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('TimeseriesPlot wheel zoom (D12)', () => {
  it('scroll up zooms in around the cursor and never scrolls the page', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    const event = wheel(-100); // one wheel notch up
    expect(event.defaultPrevented).toBe(true);

    const window_ = mocks.graphs[0].lastDateWindow;
    expect(window_).not.toBeNull();
    const [from, to] = window_!;
    // Exponential factor exp(-100 * 0.0015) ≈ 0.8607 on the 100000ms span…
    expect(to - from).toBeLessThan(100000);
    expect(to - from).toBeCloseTo(2 * 50000 * Math.exp(-0.15), 0);
    // …centred on the cursor (px 500 = the midpoint of the stub's width).
    expect((from + to) / 2).toBeCloseTo(50000, -1);
  });

  it('normalizes deltaMode: one line (Firefox) == 16 pixels', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    wheel(-1, 1); // deltaMode 1 (lines) × 1 == 16 px
    const lines = mocks.graphs[0].lastDateWindow!;

    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    wheel(-16, 0);
    const pixels = mocks.graphs[1].lastDateWindow!;
    // Identical input after normalization ⇒ identical zoom step, measured
    // from the same (unzoomed) start: each fresh graph opens at the extent.
    expect(lines).not.toBeNull();
    expect(pixels[1] - pixels[0]).toBeCloseTo(lines[1] - lines[0], 6);
  });

  it('normalizes deltaMode: one page == 480 pixels', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    wheel(-1, 2); // deltaMode 2 (pages) × 1 == 480 px
    const pages = mocks.graphs[0].lastDateWindow!;

    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    wheel(-480, 0);
    const pixels = mocks.graphs[1].lastDateWindow!;
    // Same contract as the line mode above: the pages branch (×480) is the
    // one real Firefox/Chrome "page" scrolls send — pinning it keeps the
    // branch from being deleted silently (CR-5-5).
    expect(pages).not.toBeNull();
    expect(pixels[1] - pixels[0]).toBeCloseTo(pages[1] - pages[0], 6);
  });

  it('clamps the span at the degenerate minimum, however hard it is zoomed', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    for (let i = 0; i < 80; i++) wheel(-100);
    const [from, to] = mocks.graphs[0].lastDateWindow!;
    // 2 * MIN_HALF_MS (5ms) — the window can never degenerate to a point.
    expect(to - from).toBeGreaterThanOrEqual(10 - 1e-9);
    expect(to - from).toBeLessThan(20);
  });

  it('keeps the window inside the data extent at both edges', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    // Cursor at the LEFT edge: the span-preserving clamp shifts, never
    // extends, past dataLo.
    wheel(-400, 0, 0);
    let [from, to] = mocks.graphs[0].lastDateWindow!;
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeLessThanOrEqual(100000);
    // Then cursor at the RIGHT edge.
    wheel(-400, 0, WIDTH);
    [from, to] = mocks.graphs[0].lastDateWindow!;
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeLessThanOrEqual(100000);
  });

  it('zooming out past the full extent resets instead of pinning a window', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    wheel(-200);
    expect(mocks.zoomRange).not.toBeNull(); // zoomed in first
    for (let i = 0; i < 40; i++) wheel(200);
    expect(mocks.graphs[0].resetZooms).toBeGreaterThan(0);
    expect(mocks.zoomRange).toBeNull(); // dateWindow_ cleared → not zoomed
  });
});

describe('TimeseriesPlot recreation reset (CR-4-4)', () => {
  it('a recreated graph starts with no stale hairline or readout', async () => {
    const view = render(
      <TimeseriesPlot channels={[CHANNEL]} series={series()} />,
    );
    // Drive the hover state through the real plugin surface: select fires
    // the crosshair + readout exactly as a pointer move would.
    const plugin = mocks.graphs[0].options.plugins![0];
    plugin.activate().select({
      dygraph: mocks.graphs[0],
      selectedX: 50000,
      selectedRow: 5,
    });
    // The snapped bucket's full UTC timestamp (epoch 50000ms), the readout
    // header's format — a unique marker for "the hover state is live".
    await screen.findByText('1970-01-01 00:00:50 UTC');
    expect(hairline()!.classList.contains('hidden')).toBe(false);

    // Series change → the effect recreates the graph (cleanup destroys the
    // old one WITHOUT a deselect event).
    view.rerender(
      <TimeseriesPlot channels={[CHANNEL]} series={series('ch-2')} />,
    );

    // …so the hairline and the readout must be reset by the effect: the
    // stale bucket's values must not linger until the next pointer move.
    expect(hairline()!.classList.contains('hidden')).toBe(true);
    await screen.findByText('Hover the chart for values');
  });
});

describe('TimeseriesPlot envelope + width reporting (plot-resolution D1/D5)', () => {
  it('feeds dygraphs [min, avg, max] cells under customBars; empty buckets stay null gaps', () => {
    // One bucket of the middle has no samples: null in all three arrays
    // (the server's all-or-nothing contract) → a null CELL, which the
    // CustomBarsHandler renders as a gap — not a zero.
    const gapped: SeriesResult[] = [
      {
        channel: { id: 'ch-1', name: CHANNEL.name, unit: CHANNEL.unit },
        timestamps: [0, 10, 20],
        values: [5, null, 15],
        valuesMin: [4, null, 14],
        valuesMax: [6, null, 16],
      },
    ];
    render(<TimeseriesPlot channels={[CHANNEL]} series={gapped} />);
    const graph = mocks.graphs[0];
    expect(graph.options.customBars).toBe(true);
    // Each row is [Date, cell]: the cell is the [min, avg, max] triple —
    // or null for the gap.
    expect(graph.rows.map((row) => row[1])).toEqual([
      [4, 5, 6],
      null,
      [14, 15, 16],
    ]);
  });

  it('draws points only where a bucket holds ≈ one sample (D5 amendment)', () => {
    const drewPoints = () =>
      mocks.graphs[mocks.graphs.length - 1].options.series?.[
        'thrust (lbf)'
      ]?.drawPoints;

    // DENSE: the default fixture's grid step is 10 s while its catalog row
    // averages ~1.01 s/sample (100 rows over 100 s) — a dot there is a
    // mean pretending to be a sample, so no points.
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    expect(drewPoints()).toBe(false);

    // SPARSE: 11 rows over the same 100 s → ~10 s/sample, matching the
    // grid step: each bucket holds ≈ one sample, so the dot IS the sample.
    render(
      <TimeseriesPlot
        channels={[{ ...CHANNEL, rowCount: 11 }]}
        series={series()}
      />,
    );
    expect(drewPoints()).toBe(true);

    // DEGENERATE: a single-bucket grid — its one dot is the sample.
    render(
      <TimeseriesPlot
        channels={[CHANNEL]}
        series={[
          {
            ...series()[0],
            timestamps: [0],
            values: [5],
            valuesMin: [4],
            valuesMax: [6],
          },
        ]}
      />,
    );
    expect(drewPoints()).toBe(true);

    // UNVERIFIABLE: a catalog row without a usable bound can't prove
    // sample-hood, so no points.
    render(
      <TimeseriesPlot
        channels={[{ ...CHANNEL, rowCount: null }]}
        series={series()}
      />,
    );
    expect(drewPoints()).toBe(false);
  });

  it('reports the measured width upward, and a resize redraws without recreating the graph', () => {
    const ref = createRef<TimeseriesPlotHandle>();
    render(
      <TimeseriesPlot ref={ref} channels={[CHANNEL]} series={series()} />,
    );
    // No measurement yet: jsdom's clientWidth is 0 → "no width" (the
    // parent's pre-measurement fallback case).
    expect(ref.current?.getPlotWidth()).toBeNull();

    resizeTo(820);
    expect(ref.current?.getPlotWidth()).toBe(820);

    // A resize must stay OUT of the graph-creation effect's deps: the
    // graph is redrawn (resize()) but never recreated — a dep would rebuild
    // it on every resize (and reset the zoom with it).
    const graphsBefore = mocks.graphs.length;
    resizeTo(640);
    resizeTo(1280);
    expect(mocks.graphs.length).toBe(graphsBefore);
    expect(ref.current?.getPlotWidth()).toBe(1280);
    expect(mocks.graphs[0].resizes).toBeGreaterThan(0);
  });

  it('the hover readout shows the AVG — the band middle, not its bounds', async () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    // Drive the hover state through the real plugin surface: row 5's cell
    // is [40, 50, 60] — the readout must show the middle (50).
    const plugin = mocks.graphs[0].options.plugins![0];
    plugin.activate().select({
      dygraph: mocks.graphs[0],
      selectedX: 50000,
      selectedRow: 5,
    });
    expect(await screen.findByText('50')).toBeInTheDocument();
    expect(screen.queryByText('40')).toBeNull();
    expect(screen.queryByText('60')).toBeNull();
  });
});
