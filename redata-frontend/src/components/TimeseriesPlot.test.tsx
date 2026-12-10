import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createRef } from 'react';
import { render, screen } from '@testing-library/react';
import type { PlotChannel, SeriesResult } from '@/api/timeseries';
import TimeseriesPlot, {
  type TimeseriesPlotHandle,
} from './TimeseriesPlot';
import { installDrivableResizeObserver } from '@/test-utils/resizeObserver';

// The wheel handler (design D12; CDR item 12 splits it: Ctrl/Cmd+wheel
// ZOOMS, the plain wheel PANS, middle-button drag pans) is a plain DOM
// listener over the plot's PUBLIC methods — so a fake uPlot pins its
// contract without a browser: cursor-centred exponential zoom, deltaMode
// normalization, the degenerate-span clamp, the extent clamp, zoom-out-past-
// the-extent falling back to the data extent, and the pan's constant-span
// shift + edge clamps. The same fake drives the CR-4-4 recreation reset
// (destroy() never fires a null-idx setCursor, so the crosshair/readout
// must be reset by the effect, not by uPlot).
const WIDTH = 1000; // the stub's px↔data-x mapping width

const mocks = vi.hoisted(() => ({
  graphs: [] as GraphStub[],
  containers: [] as HTMLElement[],
}));

interface GraphStub {
  /** The data extent the fake's x scale opens at (epoch ms). */
  opts: {
    ms?: number;
    series?: {
      label?: string;
      stroke?: string;
      width?: number;
      gaps?: (
        self: { bbox: { left: number } },
        seriesIdx: number,
        idx0: number,
        idx1: number,
        nullGaps: [number, number][],
      ) => [number, number][];
      points?: {
        show?: boolean | (() => boolean);
        filter?: (
          self: unknown,
          seriesIdx: number,
          show: boolean,
        ) => number[] | null;
        size?: number;
      };
    }[];
    bands?: { series: [number, number]; fill?: string; dir?: 1 | -1 }[];
    scales?: {
      x?: { min?: number; max?: number };
      y?: { auto?: boolean; min?: number; max?: number };
    };
    /** The x axis's tick hooks (timeAxis): the wiring test drives them. */
    axes?: {
      show?: boolean;
      /** The collapsed variant pins the band to a zero-size function. */
      size?: number | (() => number);
      /** The unit label — its band is what made rows' plot areas diverge. */
      label?: string;
      ticks?: { show?: boolean };
      grid?: { stroke?: string };
      splits?: (
        self: { bbox: { width: number } },
        axisIdx: number,
        min: number,
        max: number,
        incr: number,
        space: number,
      ) => number[];
      values?: (self: GraphStub, splits: number[]) => string[];
    }[];
    /** The collapsed x axis zeroes the auto-pad strips (row mode, D5). */
    padding?: number[];
    hooks?: { setCursor?: ((u: GraphStub) => void)[] };
  };
  /** The columns handed to the constructor: [x, min…, max…, avg…]. */
  data: (number | null)[][];
  /** The live x-scale window — the handle's zoom derivation reads it. */
  scales: { x: { min: number; max: number } };
  /** The last y pin (setScale('y')) — the in-place swap's y refit is the
   *  observable for the channel-hiding tests (item 17). */
  yScale: { min: number; max: number } | null;
  /** Driven by the tests: the cursor plugin's snapped bucket (null = away).
   * `left` is the raw pointer offset in the plot area (CSS px) — the
   * primary hairline's raw-pointer source; the tests set it alongside idx. */
  cursor: { idx: number | null; left?: number };
  /** data x (epoch ms) → px within the plot area, through the live window —
   * the hover helper uses it to place the raw pointer at a given time. */
  valToPos(val: number): number;
  /** jsdom's getBoundingClientRect is all zeros, so left: 0 IS the gutter. */
  rect: { left: number; top: number; width: number; height: number };
  /** The plot area in device px — the axis hooks divide by pxRatio. */
  bbox: { left: number; top: number; width: number; height: number };
  /** setSize() call count — a container resize must REDRAW, not recreate. */
  setSizeCalls: number;
  /** setData() call count — an in-place swap replaces the data, not the plot. */
  setDataCalls: number;
  destroyed: boolean;
}

vi.mock('uplot', () => ({
  default: class FakeUPlot {
    // The component's tzDate option and the axis values hook reference the
    // static; jsdom never formats a tick through uPlot itself, so identity
    // is all the contract needs. pxRatio: the axis splits hook divides the
    // device-px bbox by it to get CSS px (the wiring test's fake bbox is
    // 2× the stub width, so the hook sees the same 1000 px as posToVal).
    static tzDate(d: Date): Date {
      return d;
    }

    static pxRatio = 2;

    opts: GraphStub['opts'];
    data: (number | null)[][];
    scales: { x: { min: number; max: number } };
    yScale: { min: number; max: number } | null = null;
    cursor = { idx: null as number | null, left: undefined as number | undefined };
    rect = { left: 0, top: 0, width: WIDTH, height: 100 };
    bbox = { left: 0, top: 0, width: WIDTH * 2, height: 200 };
    setSizeCalls = 0;
    setDataCalls = 0;
    destroyed = false;

    constructor(
      opts: GraphStub['opts'],
      data: (number | null)[][],
      container: HTMLElement,
    ) {
      this.opts = opts;
      this.data = data;
      // The x scale opens at the data extent — or at the seeded window when
      // creation carried one (scales.x.min/max): exactly the lifecycle the
      // handle's "zoomed ⇔ window ≠ extent" derivation relies on. A NEW
      // plot starts from its own creation opts, so a recreation never
      // leaks the previous plot's window.
      const xs = data[0] as number[];
      const seed = opts?.scales?.x;
      this.scales = {
        x: {
          min: seed?.min ?? xs[0],
          max: seed?.max ?? xs[xs.length - 1],
        },
      };
      mocks.containers.push(container);
      mocks.graphs.push(this as unknown as GraphStub);
    }

    setScale(key: 'x' | 'y', limits: { min: number; max: number }): void {
      // The component re-pins the y frame after an in-place swap; the stub
      // tracks the x window (and its call count) and the last y pin.
      if (key === 'x') this.scales.x = { min: limits.min, max: limits.max };
      else this.yScale = { min: limits.min, max: limits.max };
    }

    // The in-place swap: replace the data and re-range x over the new
    // grid's extent (uPlot's setData default scale reset) — the same view
    // a recreation would open at.
    setData(data: (number | null)[][]): void {
      this.setDataCalls += 1;
      this.data = data;
      const xs = data[0] as number[];
      this.scales.x = { min: xs[0], max: xs[xs.length - 1] };
    }

    // px within the plot area → data x (epoch ms), through the CURRENT
    // window — uPlot's posToVal maps via the live scale, so a fake that
    // mapped via the full extent would hide anchor-drift bugs in the
    // wheel handler.
    posToVal(px: number): number {
      const { min, max } = this.scales.x;
      return min + (px / WIDTH) * (max - min);
    }

    // data x (epoch ms) → px within the plot area, through the CURRENT
    // window (the scale's max lands on the plot area's right edge).
    valToPos(val: number): number {
      const { min, max } = this.scales.x;
      return ((val - min) / (max - min)) * WIDTH;
    }

    setSize(): void {
      this.setSizeCalls += 1;
    }

    destroy(): void {
      this.destroyed = true;
    }
  },
}));

// --- Drivable ResizeObserver (plot-resolution D1) -----------------------------
// The shared idiom lives in src/test-utils/resizeObserver.ts (review CR-2-3):
// it replaces the no-op global with a recording stub and drives the real
// callback inside act() (review CR-2-1), against this suite's latest mock
// container.
const { resizeTo, observers } = installDrivableResizeObserver(
  () => mocks.containers[mocks.containers.length - 1],
);

// --- Fixtures ------------------------------------------------------------------

const CHANNEL: PlotChannel = {
  id: 'ch-1',
  name: 'thrust',
  unit: 'lbf',
  sourceColumn: 'thrust [lbf]',
  rowCount: 100,
  // The catalog bounds must match the series' own span: the plot anchors
  // its x-scale extent (reset target, zoom-out clamp, "zoomed" derivation)
  // on the union of channel bounds, so a decorative bound that disagrees
  // with the data would anchor the lens off the data.
  tsMin: '1970-01-01T00:00:00Z',
  tsMax: '1970-01-01T00:01:40Z',
  runId: 'run-1',
  runName: 'Static Fire #7',
};

// Buckets every 10s over 100s: the x column spans [0, 100000] ms.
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

// A 1s-bucket grid over [20s, 30s] — the in-place swap's test data: the
// bucket width (1000 ms) sits at or under the CHANNEL's ~1010 ms average
// interval, so the dots gate is ON, and the narrower extent differs from
// the opening one — the swap keeps the live window across it.
const DEEP_SERIES = (id = 'ch-1'): SeriesResult[] => [
  {
    channel: { id, name: CHANNEL.name, unit: CHANNEL.unit },
    timestamps: [20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30],
    values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    valuesMin: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    valuesMax: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  },
];

// A second channel for the layout-change pins: the plot recreates when the
// channel set changes (columns, colors, and bands are per-layout).
const CHANNEL2: PlotChannel = {
  ...CHANNEL,
  id: 'ch-2',
  name: 'ego',
  unit: null,
  sourceColumn: 'ego',
};

// A 10s-bucket grid whose envelope CONVERGES at every bucket (min == max ==
// avg): the band has no width — individual values, no bounds — while the
// step (10 s) stays above the channel's ~1010 ms average interval, so the
// range gate is OFF. Dots here can only come from the collapse filter.
const COLLAPSED_SERIES = (id = 'ch-1'): SeriesResult[] => [
  {
    channel: { id, name: CHANNEL.name, unit: CHANNEL.unit },
    timestamps: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    values: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    valuesMin: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    valuesMax: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
  },
];

// The same grid with two SPREAD buckets (indices 2 and 7): the filter must
// narrow to the converged ones and leave the spread buckets to the band.
const MIXED_SERIES = (id = 'ch-1'): SeriesResult[] => [
  {
    channel: { id, name: CHANNEL.name, unit: CHANNEL.unit },
    timestamps: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    values: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
    valuesMin: [0, 10, 15, 30, 40, 50, 60, 67, 80, 90, 100],
    valuesMax: [0, 10, 25, 30, 40, 50, 60, 73, 80, 90, 100],
  },
];

// The component's points.filter contract as the tests drive it: uPlot calls
// it with the visible-range carrier (u.series[0].idxs — the same idxs
// uPlot's own density guard reads) and the gate's verdict, and gets back
// the indices to draw (null = none).
type DotFilter = (
  u: { series: { idxs: number[] }[] },
  seriesIdx: number,
  show: boolean,
) => number[] | null;

const range = (idxs: number[]) => ({ series: [{ idxs }] });

const wheel = (init: {
  deltaY?: number;
  deltaX?: number;
  deltaMode?: number;
  clientX?: number;
  ctrlKey?: boolean;
}): WheelEvent => {
  const event = new WheelEvent('wheel', {
    deltaY: init.deltaY ?? 0,
    deltaX: init.deltaX ?? 0,
    deltaMode: init.deltaMode ?? 0,
    clientX: init.clientX ?? WIDTH / 2,
    clientY: 10,
    ctrlKey: init.ctrlKey ?? false,
    cancelable: true,
    bubbles: true,
  });
  // The LATEST container: the same DOM node survives in-place swaps and
  // is re-pushed on a recreation, so the latest entry is always the live
  // plot's container.
  mocks.containers[mocks.containers.length - 1].dispatchEvent(event);
  return event;
};

// The zoom gesture is Ctrl/Cmd+wheel (CDR item 12); the plain wheel pans.
// The helper exists so the zoom suite reads as the gestures it pins.
const zoomWheel = (deltaY: number, deltaMode = 0, clientX = WIDTH / 2) =>
  wheel({ deltaY, deltaMode, clientX, ctrlKey: true });

// The two cursor hairlines, by role. The PRIMARY (cursorRef, foreground/40)
// is the source row's raw-pointer crosshair; the SECONDARY (secondaryRef,
// chart-3) is a non-source row's floor-snapped second cursor. Each is a
// distinct DOM element (data-cursor), so the tests pin them separately.
const hairline = (cursor: 'primary' | 'secondary' = 'primary') =>
  document.querySelector<HTMLElement>(`div[data-cursor="${cursor}"]`);

/** Drive the hover state through the real hook surface: the cursor plugin
 * sets idx (the snapped bucket) AND left (the raw pointer offset — the
 * primary hairline's raw-pointer source) and fires setCursor exactly as a
 * pointer move would. `rawTimeMs` overrides the raw pointer time (default:
 * the hovered bucket's own x), so a test can park the pointer BETWEEN
 * buckets and pin that the report and the primary hairline carry the raw
 * time, not a snapped one. */
const hover = (idx: number | null, rawTimeMs?: number) => {
  const g = mocks.graphs[mocks.graphs.length - 1];
  g.cursor.idx = idx;
  g.cursor.left =
    idx === null
      ? undefined
      : g.valToPos(rawTimeMs ?? (g.data[0] as number[])[idx]);
  act(() => {
    g.opts.hooks!.setCursor![0](g);
  });
};

beforeEach(() => {
  mocks.graphs = [];
  mocks.containers = [];
  observers.length = 0;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('TimeseriesPlot Ctrl/Cmd+wheel zoom (D12)', () => {
  it('scroll up zooms in around the cursor and never scrolls the page', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    const event = zoomWheel(-100); // one wheel notch up
    expect(event.defaultPrevented).toBe(true);

    const { min, max } = mocks.graphs[0].scales.x;
    // Exponential factor exp(-100 * 0.0015) ≈ 0.8607 on the 100000ms span…
    expect(max - min).toBeLessThan(100000);
    expect(max - min).toBeCloseTo(2 * 50000 * Math.exp(-0.15), 0);
    // …centred on the cursor (px 500 = the midpoint of the stub's width).
    expect((min + max) / 2).toBeCloseTo(50000, -1);
  });

  it('keeps the value under the cursor stable across repeated notches', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    // Cursor at 30% of the plot width: the value under it is 30000ms.
    for (let i = 0; i < 12; i++) zoomWheel(-120, 0, 300);
    const { min, max } = mocks.graphs[0].scales.x;
    // The anchor stays at the cursor's FRACTIONAL position. A handler that
    // re-centered the window on the cursor's value would walk the window
    // toward the near edge (the extent clamps pin it) and the value under
    // the cursor would drift away from 30000.
    expect(min).toBeGreaterThan(0);
    expect(min + 0.3 * (max - min)).toBeCloseTo(30000, 6);
  });

  it('normalizes deltaMode: one line (Firefox) == 16 pixels', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    zoomWheel(-1, 1); // deltaMode 1 (lines) × 1 == 16 px
    const lines = { ...mocks.graphs[0].scales.x };

    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    zoomWheel(-16, 0);
    const pixels = { ...mocks.graphs[1].scales.x };
    // Identical input after normalization ⇒ identical zoom step, measured
    // from the same (unzoomed) start: each fresh plot opens at the extent.
    expect(pixels.max - pixels.min).toBeCloseTo(lines.max - lines.min, 6);
  });

  it('normalizes deltaMode: one page == 480 pixels', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    zoomWheel(-1, 2); // deltaMode 2 (pages) × 1 == 480 px
    const pages = { ...mocks.graphs[0].scales.x };

    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    zoomWheel(-480, 0);
    const pixels = { ...mocks.graphs[1].scales.x };
    // Same contract as the line mode above: the pages branch (×480) is the
    // one real Firefox/Chrome "page" scrolls send — pinning it keeps the
    // branch from being deleted silently (CR-5-5).
    expect(pixels.max - pixels.min).toBeCloseTo(pages.max - pages.min, 6);
  });

  it('clamps the span at the degenerate minimum, however hard it is zoomed', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    for (let i = 0; i < 80; i++) zoomWheel(-100);
    const { min, max } = mocks.graphs[0].scales.x;
    // 2 * MIN_HALF_MS (5ms) — the window can never degenerate to a point.
    expect(max - min).toBeGreaterThanOrEqual(10 - 1e-9);
    expect(max - min).toBeLessThan(20);
  });

  it('keeps the window inside the data extent at both edges', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    // Cursor at the LEFT edge: the span-preserving clamp shifts, never
    // extends, past the extent's start.
    zoomWheel(-400, 0, 0);
    let { min, max } = mocks.graphs[0].scales.x;
    expect(min).toBeGreaterThanOrEqual(0);
    expect(max).toBeLessThanOrEqual(100000);
    // Then cursor at the RIGHT edge.
    zoomWheel(-400, 0, WIDTH);
    ({ min, max } = mocks.graphs[0].scales.x);
    expect(min).toBeGreaterThanOrEqual(0);
    expect(max).toBeLessThanOrEqual(100000);
  });

  it('zooming out past the full extent resets instead of pinning a window', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    zoomWheel(-200);
    expect(mocks.graphs[0].scales.x.min).toBeGreaterThan(0); // zoomed in first
    for (let i = 0; i < 40; i++) zoomWheel(200);
    // The reset branch sets the scale back to the data extent EXACTLY —
    // which is what the handle's "zoomed" derivation compares against.
    expect(mocks.graphs[0].scales.x.min).toBe(0);
    expect(mocks.graphs[0].scales.x.max).toBe(100000);
  });

  it('zooms out past the committed data toward the full-run bounds', () => {
    // The state a settle re-query leaves behind: the committed series IS
    // the queried window, narrower than the channels' catalog bounds. The
    // lens ceiling is the FULL-RUN bounds, not the data extent — clamping
    // to the committed data would trap zoom-out (the window could never
    // escape, so no re-query would ever see a wider window). Here CHANNEL
    // spans [0, 100000] ms while the series only [20000, 80000].
    const narrow: SeriesResult[] = [
      {
        channel: { id: CHANNEL.id, name: CHANNEL.name, unit: CHANNEL.unit },
        timestamps: [20, 30, 40, 50, 60, 70, 80],
        values: [1, 2, 3, 4, 5, 6, 7],
        valuesMin: [0, 1, 2, 3, 4, 5, 6],
        valuesMax: [2, 3, 4, 5, 6, 7, 8],
      },
    ];
    render(<TimeseriesPlot channels={[CHANNEL]} series={narrow} />);

    // One zoom-out notch: span 60000 → 60000·exp(0.3) ≈ 80993 ms, still
    // inside the full run — the window grows past BOTH committed edges.
    zoomWheel(200);
    const { min, max } = mocks.graphs[0].scales.x;
    expect(min).toBeLessThan(20000);
    expect(max).toBeGreaterThan(80000);

    // Keep zooming out: the snap branch lands on the FULL-RUN bounds
    // exactly — the same overview "Zoom to Fit" targets.
    for (let i = 0; i < 10; i++) zoomWheel(200);
    expect(mocks.graphs[0].scales.x.min).toBe(0);
    expect(mocks.graphs[0].scales.x.max).toBe(100000);
  });
});

describe('TimeseriesPlot wheel pan (CDR item 12)', () => {
  it('a plain wheel notch pans along time at a constant span', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    // Zoom in first so the window has room to move (the overview is pinned
    // at both edges — nothing to pan there).
    zoomWheel(-400);
    const before = { ...mocks.graphs[0].scales.x };
    const span = before.max - before.min;

    // One notch down (dy 200): shift = 200 × 0.0015 × span = 0.3·span,
    // LATER in time (the document-scroll metaphor). The span never changes.
    wheel({ deltaY: 200 });
    const after = mocks.graphs[0].scales.x;
    expect(after.max - after.min).toBeCloseTo(span, 6);
    expect(after.min).toBeCloseTo(before.min + 0.3 * span, 6);
  });

  it('the horizontal component (deltaX) pans on the same axis', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    zoomWheel(-400);
    wheel({ deltaX: 200 });
    const dxPan = { ...mocks.graphs[0].scales.x };

    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    zoomWheel(-400);
    wheel({ deltaY: 200 });
    const dyPan = { ...mocks.graphs[0].scales.x };
    // Same coefficient, same axis — a tilt wheel / trackpad horizontal
    // swipe pans exactly like the vertical notch.
    expect(dxPan).toEqual(dyPan);
  });

  it('panning pins at the data extent, keeping the span', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    zoomWheel(-400);
    const { max } = mocks.graphs[0].scales.x;
    const span = max - mocks.graphs[0].scales.x.min;
    // Pan far past the end: the span-preserving clamp pins the window's
    // RIGHT edge at the extent, never extending past it.
    wheel({ deltaY: 1000000 });
    const after = mocks.graphs[0].scales.x;
    expect(after.max).toBe(100000);
    expect(after.min).toBeCloseTo(100000 - span, 6);
    expect(after.max - after.min).toBeCloseTo(span, 6);
  });

  it('pinned at an edge, the plain wheel is a no-op', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    // The fresh plot opens at the full extent — panning either direction
    // has nowhere to go, and the handler leaves the scale untouched
    // (no settle, no interim, no wasted redraw).
    wheel({ deltaY: 100 });
    wheel({ deltaY: -100 });
    expect(mocks.graphs[0].scales.x.min).toBe(0);
    expect(mocks.graphs[0].scales.x.max).toBe(100000);
  });

  it('middle-button drag pans by the pointer delta, right = earlier', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    zoomWheel(-400);
    const container = mocks.containers[mocks.containers.length - 1];
    const before = { ...mocks.graphs[0].scales.x };
    const span = before.max - before.min;

    // Drag right by 100px (10% of the plot width): the window moves EARLIER
    // by 0.1·span — the "grab the paper" metaphor — span kept.
    container.dispatchEvent(
      new MouseEvent('pointerdown', {
        button: 1,
        buttons: 4,
        clientX: 500,
        clientY: 50,
        bubbles: true,
        cancelable: true,
      }),
    );
    container.dispatchEvent(
      new MouseEvent('pointermove', {
        button: -1,
        buttons: 4,
        clientX: 600,
        clientY: 50,
        bubbles: true,
      }),
    );
    container.dispatchEvent(
      new MouseEvent('pointerup', {
        button: 1,
        buttons: 0,
        clientX: 600,
        bubbles: true,
      }),
    );
    const after = mocks.graphs[0].scales.x;
    expect(after.max - after.min).toBeCloseTo(span, 6);
    expect(after.min).toBeCloseTo(before.min - 0.1 * span, 6);
  });

  it('a middle-button release outside the container ends the pan', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    zoomWheel(-400);
    const container = mocks.containers[mocks.containers.length - 1];
    container.dispatchEvent(
      new MouseEvent('pointerdown', {
        button: 1,
        buttons: 4,
        clientX: 500,
        bubbles: true,
        cancelable: true,
      }),
    );
    // One real move, then the release lands OUTSIDE (no pointer capture):
    // the buttons mask goes to 0 mid-stream — the pan ends there and a
    // further move (no button held) must NOT keep panning.
    container.dispatchEvent(
      new MouseEvent('pointermove', {
        button: -1,
        buttons: 4,
        clientX: 550,
        bubbles: true,
      }),
    );
    const moved = { ...mocks.graphs[0].scales.x };
    container.dispatchEvent(
      new MouseEvent('pointermove', {
        button: -1,
        buttons: 0,
        clientX: 800,
        bubbles: true,
      }),
    );
    expect(mocks.graphs[0].scales.x).toEqual(moved);
  });

  it('button 0 never starts a pan — the left drag stays uPlot\'s zoom-to-range', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    const container = mocks.containers[mocks.containers.length - 1];
    const before = { ...mocks.graphs[0].scales.x };
    container.dispatchEvent(
      new MouseEvent('pointerdown', {
        button: 0,
        buttons: 1,
        clientX: 300,
        bubbles: true,
        cancelable: true,
      }),
    );
    container.dispatchEvent(
      new MouseEvent('pointermove', {
        button: -1,
        buttons: 1,
        clientX: 700,
        bubbles: true,
      }),
    );
    // The pan handler ignores button 0 entirely: uPlot's own drag-zoom
    // (filtBtn0) owns the left button, and Cmd+drag keeps zooming a range.
    expect(mocks.graphs[0].scales.x).toEqual(before);
  });
});

describe('TimeseriesPlot in-place update reset (CR-4-4)', () => {
  it('an in-place swap starts with no stale hairline or readout', async () => {
    const view = render(
      <TimeseriesPlot channels={[CHANNEL]} series={series()} />,
    );
    // Drive the hover state through the real hook surface: idx 5 is the
    // snapped bucket, exactly as a pointer move would set it.
    hover(5);
    // The snapped bucket's full UTC timestamp (epoch 50000ms), the readout
    // header's format — a unique marker for "the hover state is live".
    await screen.findByText('1970-01-01 00:00:50 UTC');
    expect(hairline()!.classList.contains('hidden')).toBe(false);

    // Series change with the same channel layout → the effect swaps the
    // data IN PLACE (setData); the plot instance survives — and setData
    // fires no null-idx setCursor, so the effect owns the reset.
    view.rerender(
      <TimeseriesPlot channels={[CHANNEL]} series={series('ch-2')} />,
    );

    // …so the hairline and the readout must be reset by the effect: the
    // stale bucket's values must not linger until the next pointer move.
    expect(hairline()!.classList.contains('hidden')).toBe(true);
    await screen.findByText('Hover the chart for values');
    // The swap really was in place: one plot, never destroyed, one setData.
    expect(mocks.graphs.length).toBe(1);
    expect(mocks.graphs[0].destroyed).toBe(false);
    expect(mocks.graphs[0].setDataCalls).toBe(1);
  });
});

describe('TimeseriesPlot in-place series swap (setData)', () => {
  it('a same-layout commit replaces the data without recreating the plot', () => {
    const view = render(
      <TimeseriesPlot channels={[CHANNEL]} series={series()} />,
    );
    const first = mocks.graphs[0];

    // A re-query at a narrower window: same channel, 1s buckets over
    // [20s, 30s].
    view.rerender(
      <TimeseriesPlot channels={[CHANNEL]} series={DEEP_SERIES()} />,
    );

    // The SAME plot instance: no new graph, the old one never destroyed.
    expect(mocks.graphs.length).toBe(1);
    expect(first.destroyed).toBe(false);
    expect(first.setDataCalls).toBe(1);
    // The new grid is the live data — and the swap changes DATA, never
    // VIEWPORT: x keeps the live window (here the full extent the plot
    // opened at) instead of re-ranging over the new grid's extent.
    expect(first.data[0]).toEqual(
      Array.from({ length: 11 }, (_, i) => 20000 + i * 1000),
    );
    expect(first.scales.x).toEqual({ min: 0, max: 100000 });
  });

  it('an in-place swap preserves the live window — a landing after the user moved on never snaps it back', () => {
    const ref = createRef<TimeseriesPlotHandle>();
    const view = render(
      <TimeseriesPlot ref={ref} channels={[CHANNEL]} series={series()} />,
    );
    const first = mocks.graphs[0];
    // The user has moved on: a window of their own, while the grid landing
    // underneath spans a DIFFERENT range (the re-query was for the window
    // before their next gesture). setData's scale reset re-ranges x over
    // the new grid — the component restores the captured window after it,
    // so the landing never snaps the zoom back.
    act(() => {
      ref.current?.setXWindow(30_000, 60_000);
    });
    expect(first.scales.x).toEqual({ min: 30_000, max: 60_000 });

    view.rerender(
      <TimeseriesPlot channels={[CHANNEL]} series={DEEP_SERIES()} />,
    );

    expect(mocks.graphs.length).toBe(1);
    expect(first.setDataCalls).toBe(1);
    // DEEP_SERIES spans [20s, 30s] — the re-range would have landed the
    // window there; the live window [30s, 60s] survives instead.
    expect(first.scales.x).toEqual({ min: 30_000, max: 60_000 });
  });

  it('a layout change (chip add) still recreates', () => {
    const view = render(
      <TimeseriesPlot channels={[CHANNEL]} series={series()} />,
    );
    const first = mocks.graphs[0];

    view.rerender(
      <TimeseriesPlot
        channels={[CHANNEL, CHANNEL2]}
        series={[...series(), ...series('ch-2')]}
      />,
    );

    expect(mocks.graphs.length).toBe(2);
    expect(first.destroyed).toBe(true);
    expect(first.setDataCalls).toBe(0);
  });

  it('a seeded zoom window forces recreation — the window rides creation', () => {
    const view = render(
      <TimeseriesPlot channels={[CHANNEL]} series={series()} />,
    );
    const first = mocks.graphs[0];

    view.rerender(
      <TimeseriesPlot
        channels={[CHANNEL]}
        series={series()}
        initialDateWindow={[30000, 60000]}
      />,
    );

    expect(mocks.graphs.length).toBe(2);
    expect(first.destroyed).toBe(true);
    expect(mocks.graphs[1].scales.x).toEqual({ min: 30000, max: 60000 });
  });

  it('the dots gate flips in place — points.show reads the live grid', () => {
    const view = render(
      <TimeseriesPlot channels={[CHANNEL]} series={series()} />,
    );
    const g = mocks.graphs[0];
    const show = g.opts.series![3]!.points!.show as () => boolean;
    // 10s buckets against the channel's ~1010ms average interval: the
    // bucket is NOT a sample — no dots.
    expect(show()).toBe(false);

    // The 1s-bucket commit (same layout): the gate flips through the ref
    // on the SAME instance — dots now on.
    view.rerender(
      <TimeseriesPlot channels={[CHANNEL]} series={DEEP_SERIES()} />,
    );
    expect(mocks.graphs.length).toBe(1);
    expect(show()).toBe(true);
  });
});

describe('TimeseriesPlot channel hiding (item 17)', () => {
  // A second channel with a far-higher envelope: with both visible the
  // y frame spans the union ([-10, 2010] + 10% pad); hiding ch-2 refits
  // the frame to ch-1 alone ([-10, 110] + 10% pad). The hidden channel's
  // series still rides the query (the x grid keeps its stamps) — the
  // columns go all-null, which is the gap contract: no band, no line,
  // no dots.
  const TALL: SeriesResult[] = [
    {
      channel: { id: 'ch-2', name: 'ego', unit: null },
      timestamps: [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      values: [1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900, 2000],
      valuesMin: [990, 1090, 1190, 1290, 1390, 1490, 1590, 1690, 1790, 1890, 1990],
      valuesMax: [1010, 1110, 1210, 1310, 1410, 1510, 1610, 1710, 1810, 1910, 2010],
    },
  ];
  const BOTH = [CHANNEL, CHANNEL2];
  const BOTH_SERIES = [...series(), ...TALL];
  const nulls = new Array(11).fill(null);

  it('hides a collapsed channel’s columns and refits the y frame to the visible channels', () => {
    render(
      <TimeseriesPlot
        channels={BOTH}
        series={BOTH_SERIES}
        hiddenChannelIds={['ch-2']}
      />,
    );
    const g = mocks.graphs[0];
    // The hidden channel's three columns (min/max/avg) go all-null — the
    // trace, band, and dots hide with them (the gap contract).
    expect(g.data[4]).toEqual(nulls);
    expect(g.data[5]).toEqual(nulls);
    expect(g.data[6]).toEqual(nulls);
    // The visible channel's columns still carry data.
    expect(g.data[3]).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    // The y frame fits the VISIBLE channel's extent (+ 10% pad) — not the
    // union: a dimmed trace would keep the hidden channel's range hostage.
    expect(g.opts.scales?.y?.min).toBeCloseTo(-22, 6);
    expect(g.opts.scales?.y?.max).toBeCloseTo(122, 6);
  });

  it('a toggle swaps in place: the x window rides, the columns null, and the y frame refits', () => {
    const { rerender } = render(
      <TimeseriesPlot channels={BOTH} series={BOTH_SERIES} />,
    );
    // Both visible: the frame spans the union's extent (+ pad).
    expect(mocks.graphs[0].opts.scales?.y?.min).toBeCloseTo(-212, 6);
    expect(mocks.graphs[0].opts.scales?.y?.max).toBeCloseTo(2212, 6);

    // Zoom in: the window has something to preserve across the toggle.
    zoomWheel(-400);
    const zoomed = { ...mocks.graphs[0].scales.x };

    // Collapse ch-2: the same layout → the IN-PLACE swap (no recreation,
    // the viewport survives) with the null columns and the refit frame.
    rerender(
      <TimeseriesPlot
        channels={BOTH}
        series={BOTH_SERIES}
        hiddenChannelIds={['ch-2']}
      />,
    );
    const g = mocks.graphs[0];
    expect(mocks.graphs).toHaveLength(1);
    expect(g.setDataCalls).toBe(1);
    expect(g.scales.x).toEqual(zoomed);
    expect(g.data[4]).toEqual(nulls);
    expect(g.yScale?.min).toBeCloseTo(-22, 6);
    expect(g.yScale?.max).toBeCloseTo(122, 6);
  });
});

describe('TimeseriesPlot envelope-collapse dots', () => {
  // The avg line of the first channel (series 3): the only series that
  // draws dots, and the only one carrying a filter.
  const avgPoints = () => {
    const pts =
      mocks.graphs[mocks.graphs.length - 1].opts.series![3]!.points!;
    return {
      show: pts.show as () => boolean,
      filter: pts.filter as unknown as DotFilter,
    };
  };

  it('converged buckets draw dots even with the range gate off', () => {
    render(
      <TimeseriesPlot channels={[CHANNEL]} series={COLLAPSED_SERIES()} />,
    );
    const { show, filter } = avgPoints();
    // 10s buckets against the ~1010ms average interval: the gate is off —
    // yet every bucket holds a single distinct value (min == max), the
    // "individual points, no bounds" regime. The filter supplies the dots.
    expect(show()).toBe(false);
    expect(filter(range([0, 10]), 3, false)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
  });

  it('the filter narrows to converged buckets — spread buckets stay band-only', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={MIXED_SERIES()} />);
    const { filter } = avgPoints();
    expect(filter(range([0, 10]), 3, false)).toEqual([
      0, 1, 3, 4, 5, 6, 8, 9, 10,
    ]);
    // The visible range intersects: a window over the spread buckets alone
    // has nothing to draw; a window over one converged + one spread takes
    // the converged.
    expect(filter(range([2, 2]), 3, false)).toBeNull();
    expect(filter(range([1, 3]), 3, false)).toEqual([1, 3]);
  });

  it('gate on: every visible point draws — the filter steps aside', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={DEEP_SERIES()} />);
    const { show, filter } = avgPoints();
    // 1s buckets under the ~1010ms interval: the gate is on.
    expect(show()).toBe(true);
    // With the gate on, uPlot draws every visible point; the filter's job
    // is done (null = no narrowing).
    expect(filter(range([0, 10]), 3, true)).toBeNull();
  });

  it('an in-place swap re-points the filter at the new grid', () => {
    const view = render(
      <TimeseriesPlot channels={[CHANNEL]} series={series()} />,
    );
    // The default fixture spreads every bucket: gate off, nothing
    // converged — no dots beyond the band.
    const { filter } = avgPoints();
    expect(filter(range([0, 10]), 3, false)).toBeNull();

    view.rerender(
      <TimeseriesPlot channels={[CHANNEL]} series={COLLAPSED_SERIES()} />,
    );
    // The SAME instance: the converged flags arrive through the ref, so
    // the filter drawn against the old closure sees the new grid.
    expect(mocks.graphs.length).toBe(1);
    expect(filter(range([0, 10]), 3, false)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
  });

  it('band edges never filter dots in', () => {
    render(
      <TimeseriesPlot channels={[CHANNEL]} series={COLLAPSED_SERIES()} />,
    );
    const g = mocks.graphs[mocks.graphs.length - 1];
    // The min/max edges keep show: false and no filter: uPlot's default
    // filter (undefined) yields no indices, so they never draw dots.
    expect(g.opts.series![1]!.points!.show).toBe(false);
    expect(g.opts.series![1]!.points!.filter).toBeUndefined();
    expect(g.opts.series![2]!.points!.filter).toBeUndefined();
  });
});

describe('TimeseriesPlot cursor snap (nearest drawn point)', () => {
  it('snaps the readout to the nearest row that holds a value, not the empty bucket under the pointer', async () => {
    // The middle bucket holds no samples: null in all three arrays (the
    // server's all-or-nothing gap contract). At dot depth most buckets are
    // empty, so a bare bucket snap would park the hairline between the
    // drawn dots and the readout on nothing.
    const gapped: SeriesResult[] = [
      {
        channel: { id: 'ch-1', name: CHANNEL.name, unit: CHANNEL.unit },
        timestamps: [0, 10, 20],
        values: [5, null, 15],
        valuesMin: [5, null, 15],
        valuesMax: [5, null, 15],
      },
    ];
    render(<TimeseriesPlot channels={[CHANNEL]} series={gapped} />);

    // The pointer sits on the EMPTY middle bucket. The readout must
    // describe a drawn point: the middle row ties both neighbours by
    // distance and the tie takes the left one.
    hover(1);
    await screen.findByText('1970-01-01 00:00:00 UTC');
    expect(hairline()!.classList.contains('hidden')).toBe(false);

    // Nearer the right row, the readout follows it.
    hover(2);
    await screen.findByText('1970-01-01 00:00:20 UTC');
  });

  it('keeps a row that holds data exactly under the pointer', async () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    hover(5);
    await screen.findByText('1970-01-01 00:00:50 UTC');
  });
});

describe('TimeseriesPlot zoom settle report (map-zoom amendment A1)', () => {
  it('the wheel debounce coalesces a burst of notches into ONE report', () => {
    vi.useFakeTimers();
    try {
      const reports: [number, number][] = [];
      render(
        <TimeseriesPlot
          channels={[CHANNEL]}
          series={series()}
          onZoomSettle={(r) => reports.push(r)}
        />,
      );

      // A flick of notches inside the debounce settles into ONE report —
      // the wheel is the accumulating gesture the debounce guards (item
      // 20): a mid-gesture pause must not fire a query.
      zoomWheel(-200);
      zoomWheel(-100);
      expect(reports).toHaveLength(0);
      vi.advanceTimersByTime(499);
      expect(reports).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(reports).toHaveLength(1);
      const { min, max } = mocks.graphs[0].scales.x;
      expect(reports[0]).toEqual([min, max]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a drag-select release settles on the next frame — past the mouseup commit — and clears a pending wheel timer (item 20)', () => {
    vi.useFakeTimers();
    try {
      const reports: [number, number][] = [];
      render(
        <TimeseriesPlot
          channels={[CHANNEL]}
          series={series()}
          onZoomSettle={(r) => reports.push(r)}
        />,
      );
      const container = mocks.containers[mocks.containers.length - 1];

      // A wheel notch arms the debounce…
      zoomWheel(-200);
      const { min, max } = mocks.graphs[0].scales.x;
      // …but the drag-select release is a deliberate act: the 500ms quiet
      // period is gone. The report does NOT fire inside the pointerup
      // handler — uPlot commits the selection's scale in a document-level
      // mouseup the browser fires AFTER the pointerup, so a synchronous
      // read would report the pre-drag window (the deadband would reject
      // the unchanged lens). The read rides the next frame (the
      // reportInterim idiom, the timeout fallback under fake timers):
      // the committed window goes up.
      container.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      expect(reports).toHaveLength(0);
      vi.advanceTimersByTime(16);
      expect(reports).toHaveLength(1);
      expect(reports[0]).toEqual([min, max]);
      // The pending wheel timer was cleared at once — no second report
      // when it would have fired.
      vi.advanceTimersByTime(600);
      expect(reports).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a middle-drag release settles IMMEDIATELY — one report, the drag-select path stays out (item 20)', () => {
    vi.useFakeTimers();
    try {
      const reports: [number, number][] = [];
      render(
        <TimeseriesPlot
          channels={[CHANNEL]}
          series={series()}
          onZoomSettle={(r) => reports.push(r)}
        />,
      );
      const container = mocks.containers[mocks.containers.length - 1];
      // Zoom in first so the pan has room to move; let the zoom's settle
      // fire and clear the report list.
      zoomWheel(-400);
      vi.advanceTimersByTime(600);
      reports.length = 0;

      // The middle-drag: press, move, release. The release settles at
      // once — and ONE report only: the container's pointerup does not
      // also settle through the drag-select path (the pan owns it).
      container.dispatchEvent(
        new MouseEvent('pointerdown', { button: 1, bubbles: true }),
      );
      container.dispatchEvent(
        new MouseEvent('pointermove', {
          button: 1,
          buttons: 4,
          clientX: 100,
          bubbles: true,
        }),
      );
      container.dispatchEvent(
        new MouseEvent('pointerup', { button: 1, bubbles: true }),
      );
      expect(reports).toHaveLength(1);
      const { min, max } = mocks.graphs[0].scales.x;
      expect(reports[0]).toEqual([min, max]);
      // The per-move safety net's timer (armed by the move) was cleared
      // by the immediate settle — nothing fires later.
      vi.advanceTimersByTime(600);
      expect(reports).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays silent without the callback', () => {
    vi.useFakeTimers();
    try {
      render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
      zoomWheel(-200);
      vi.advanceTimersByTime(600);
      // Nothing to assert but the absence of a crash: the settle timer
      // never arms without onZoomSettle.
      expect(mocks.graphs[0].scales.x.min).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TimeseriesPlot envelope + width reporting (plot-resolution D1/D5)', () => {
  it('feeds uPlot per-channel [min, max, avg] columns with a band between the edges; empty buckets stay null gaps', () => {
    // One bucket of the middle has no samples: null in all three arrays
    // (the server's all-or-nothing contract) → a null cell in each column,
    // which breaks the band and the centerline together — not a zero.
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
    const g = mocks.graphs[0];
    // Epoch milliseconds on a `ms: 1` scale (the storage precision's unit).
    expect(g.opts.ms).toBe(1);
    expect(g.data[0]).toEqual([0, 10000, 20000]);
    // Column layout: per channel [min, max, avg].
    expect(g.data[1]).toEqual([4, null, 14]);
    expect(g.data[2]).toEqual([6, null, 16]);
    expect(g.data[3]).toEqual([5, null, 15]);
    // The band spans the channel's min/max columns, filled with the series
    // color at the customBars-equivalent alpha, filling from the LOWER
    // edge (dir: 1) towards the upper one.
    expect(g.opts.bands).toEqual([
      { series: [1, 2], fill: 'rgba(56, 189, 248, 0.15)', dir: 1 },
    ]);
    // The edge series stay invisible (their stroke paths only drive the
    // band's clip geometry); the avg line carries the color.
    expect(g.opts.series?.[1]?.stroke).toBe('transparent');
    expect(g.opts.series?.[2]?.stroke).toBe('transparent');
    expect(g.opts.series?.[3]?.stroke).toBe('#38bdf8');
  });

  it('untiles touching null-run gaps so single populated buckets keep a visible column', () => {
    // The 1 Gsps burst zoomed past its stamp interval: every null run sits
    // between two runs separated by ONE populated bucket, so uPlot's
    // alignGaps: 0 stretch (each gap reaching the flanking populated
    // pixels) tiles the gaps end to end and the clip complement — the
    // visible strips between gaps — collapses to zero width: band and line
    // clip away blank. The refiner on every column nudges each touching
    // junction (and a gap parked on the plot's left edge) apart by a pixel.
    const SPARSE: SeriesResult[] = [
      {
        channel: { id: 'ch-1', name: CHANNEL.name, unit: CHANNEL.unit },
        timestamps: [0, 10, 20, 30, 40, 50, 60, 70, 80],
        values: [1, null, null, 2, null, null, 3, null, null],
        valuesMin: [0.5, null, null, 1.5, null, null, 2.5, null, null],
        valuesMax: [1.5, null, null, 2.5, null, null, 3.5, null, null],
      },
    ];
    render(<TimeseriesPlot channels={[CHANNEL]} series={SPARSE} />);
    const g = mocks.graphs[mocks.graphs.length - 1];
    const refiners = [1, 2, 3].map((i) => g.opts.series?.[i]?.gaps);
    for (const r of refiners) expect(r).toBeTypeOf('function');
    const refiner = refiners[2] as NonNullable<(typeof refiners)[2]>;
    const fake = { bbox: { left: 50 } };

    // clipGaps' rectangle walk: the visible strips are the complements of
    // the gaps, so a populated bucket's pixel must land inside one.
    const clipRects = (
      gaps: [number, number][],
      left: number,
      right: number,
    ): [number, number][] => {
      const rects: [number, number][] = [];
      let prev = left;
      for (const [a, b] of gaps) {
        if (b > a) {
          if (a > prev) rects.push([prev, a]);
          prev = b;
        }
      }
      if (right > prev) rects.push([prev, right]);
      return rects;
    };
    const covers = (rects: [number, number][], px: number) =>
      rects.some(([a, b]) => px >= a && px < b);

    // The degenerate shape read off the live instance: gaps [50,53],
    // [53,56], [56,59] tile exactly, populated buckets at 50/53/56/59.
    const tiled: [number, number][] = [
      [50, 53],
      [53, 56],
      [56, 59],
    ];
    // Unrefined, every interior bucket's column is clipped away — the
    // blank plot. (The leftmost sits at the plot edge; the rightmost would
    // keep a trailing strip, so the failure is the interior ones.)
    const before = clipRects(tiled, 50, 773);
    expect(covers(before, 53)).toBe(false);
    expect(covers(before, 56)).toBe(false);

    const out = refiner(fake, 3, 0, 8, tiled);
    expect(out).toEqual([
      [51, 53],
      [54, 56],
      [57, 59],
    ]);
    const after = clipRects(out, 50, 773);
    for (const px of [50, 53, 56, 59]) expect(covers(after, px)).toBe(true);

    // Gaps that merely sit close are untouched — the full-range shape.
    expect(refiner(fake, 3, 0, 8, [[52, 54], [56, 57]])).toEqual([
      [52, 54],
      [56, 57],
    ]);
  });

  it('pins the y scale to the full data extent, opted out of auto-ranging', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    // The fixture's envelope spans -10..110 across all buckets: the pinned
    // window is that extent ± 10% (uPlot's rangePad). uPlot re-ranges AUTO
    // scales over the visible x window on every explicit x change, so the
    // pin + auto:false are what keep a zoom horizontal-only — without
    // them the y axis rescales vertically as the user zooms in.
    expect(mocks.graphs[0].opts.scales?.y).toMatchObject({
      auto: false,
      min: -22,
      max: 122,
    });
  });

  it('draws points only where a bucket holds ≈ one sample (D5 amendment)', () => {
    // The avg line is the third column of the first channel (index 3).
    // The gate is a FUNCTION uPlot evaluates at draw time: it reads the
    // live grid (an in-place swap flips it without a recreation), so the
    // pin calls it.
    const drewPoints = () => {
      const show =
        mocks.graphs[mocks.graphs.length - 1].opts.series?.[3]?.points?.show;
      return typeof show === 'function' ? show() : show;
    };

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

    // EXACT-WIDTH BOUNDARY: a 5 kHz channel (3,000,001 rows over 600 s →
    // 0.2 ms interval) queried at 200 µs buckets — the depth where the
    // bucket width equals the sample interval and "the dot IS the sample"
    // begins. The seconds axis at epoch magnitudes carries cancellation
    // noise: these two wire values (real, from the pf07-us run) differ by
    // 0.2000332 ms in float64 — over the interval, so the seconds path
    // would withhold the dots at exactly the boundary depth. The exact
    // integer-µs axis resolves to 0.2 ms and passes, deterministically;
    // without the field (server predates it) the gate falls back to the
    // seconds path.
    const BOUNDARY_CHANNEL = {
      ...CHANNEL,
      rowCount: 3000001,
      tsMin: '2026-12-09T12:18:40.770000Z',
      tsMax: '2026-12-09T12:28:40.770000Z',
    };
    const boundarySeries = (withUs: boolean): SeriesResult[] => [
      {
        channel: { id: CHANNEL.id, name: CHANNEL.name, unit: CHANNEL.unit },
        timestamps: [1796818800.908, 1796818800.9082],
        ...(withUs ? { timestampsUs: [1796818800908000, 1796818800908200] } : {}),
        values: [1.5, 2.5],
        valuesMin: [1.5, 2.5],
        valuesMax: [1.5, 2.5],
      },
    ];
    render(
      <TimeseriesPlot
        channels={[BOUNDARY_CHANNEL]}
        series={boundarySeries(true)}
      />,
    );
    expect(drewPoints()).toBe(true);
    render(
      <TimeseriesPlot
        channels={[BOUNDARY_CHANNEL]}
        series={boundarySeries(false)}
      />,
    );
    expect(drewPoints()).toBe(false);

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

  it('reports the measured width upward, and a resize redraws without recreating the plot', () => {
    const ref = createRef<TimeseriesPlotHandle>();
    render(
      <TimeseriesPlot ref={ref} channels={[CHANNEL]} series={series()} />,
    );
    // No measurement yet: jsdom's clientWidth is 0 → "no width" (the
    // parent's pre-measurement fallback case).
    expect(ref.current?.getPlotWidth()).toBeNull();

    resizeTo(820);
    expect(ref.current?.getPlotWidth()).toBe(820);

    // A resize must stay OUT of the plot-creation effect's deps: the plot
    // is redrawn (setSize) but never recreated — a dep would rebuild it on
    // every resize (and reset the zoom with it).
    const graphsBefore = mocks.graphs.length;
    resizeTo(640);
    resizeTo(1280);
    expect(mocks.graphs.length).toBe(graphsBefore);
    expect(ref.current?.getPlotWidth()).toBe(1280);
    expect(mocks.graphs[0].setSizeCalls).toBeGreaterThan(0);
  });

  it('the hover readout shows the AVG — the band middle, not its bounds', async () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    // Row 5's cell is [40, 50, 60] — the readout must show the middle (50).
    hover(5);
    expect(await screen.findByText('50')).toBeInTheDocument();
    expect(screen.queryByText('40')).toBeNull();
    expect(screen.queryByText('60')).toBeNull();
  });

  it('leaves the pointer hides the hairline and the readout', async () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    hover(5);
    await screen.findByText('1970-01-01 00:00:50 UTC');
    // The cursor plugin fires setCursor with a null idx on mouseleave.
    hover(null);
    expect(hairline()!.classList.contains('hidden')).toBe(true);
    await screen.findByText('Hover the chart for values');
  });
});

describe('TimeseriesPlot seeded zoom window (design D7)', () => {
  it('rides creation as the x scale window, and the handle reports it as zoomed', () => {
    const ref = createRef<TimeseriesPlotHandle>();
    render(
      <TimeseriesPlot
        ref={ref}
        channels={[CHANNEL]}
        series={series()}
        initialDateWindow={[20000, 60000]}
      />,
    );
    const g = mocks.graphs[0];
    // The window rode the creation (scales.x min/max) — a post-hoc handle
    // call would not survive the seeded load's (re)creation.
    expect(g.opts.scales?.x).toMatchObject({ min: 20000, max: 60000 });
    expect(ref.current?.getVisibleXRange()).toEqual([20000, 60000]);
    // …so the capture's "zoomed" derivation sees a window inside the extent.
    expect(ref.current?.getZoomedXRange()).toEqual([20000, 60000]);
  });

  it('resetZoom returns to the data extent exactly, clearing the zoomed state', () => {
    const ref = createRef<TimeseriesPlotHandle>();
    render(
      <TimeseriesPlot
        ref={ref}
        channels={[CHANNEL]}
        series={series()}
        initialDateWindow={[20000, 60000]}
      />,
    );
    expect(ref.current?.getZoomedXRange()).not.toBeNull();
    act(() => {
      ref.current?.resetZoom();
    });
    expect(ref.current?.getVisibleXRange()).toEqual([0, 100000]);
    // A window equal to the extent is not a zoom — capture falls back to
    // the queried range.
    expect(ref.current?.getZoomedXRange()).toBeNull();
  });
});

describe('TimeseriesPlot x-axis tick hooks (sub-ms timeAxis)', () => {
  it('a sub-ms window gets 50-µs ticks with five-digit fraction labels', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    const g = mocks.graphs[0];
    const axis = g.opts.axes![0];
    const min = 1_796_854_395_500.0;
    // The hook sees the plot width through bbox/pxRatio — 2000 device px
    // at ratio 2 is the same 1000 CSS px the rest of the stub uses.
    const splits = axis.splits!(g, 0, min, min + 0.5, 1, 50);
    expect(splits.length).toBeGreaterThanOrEqual(8);
    const labels = axis.values!(g, splits);
    expect(labels).toHaveLength(splits.length);
    // The first tick carries the full clock face with the increment's
    // five fraction digits; the rest sit in one second and omit it.
    expect(labels[0]).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{5}$/);
    expect(labels[1]).toMatch(/^:\d{2}\.\d{5}$/);
  });

  it('a ten-second window gets second-scale labels without fractions', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    const g = mocks.graphs[0];
    const axis = g.opts.axes![0];
    const min = 1_796_854_395_000;
    const splits = axis.splits!(g, 0, min, min + 10_000, 1000, 50);
    expect(splits.length).toBeGreaterThanOrEqual(8);
    const labels = axis.values!(g, splits);
    expect(labels[0]).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect(labels[1]).toMatch(/^:\d{2}$/);
  });
});

describe('TimeseriesPlot row mode (row-plot D4; dual cursor)', () => {
  it('reports the RAW pointer time upward — deduped per bucket — and null on leave', () => {
    const seen: (number | null)[] = [];
    render(
      <TimeseriesPlot
        channels={[CHANNEL]}
        series={series()}
        onCursor={(t) => seen.push(t)}
      />,
    );
    // The pointer parked BETWEEN buckets (35 s): the report carries the RAW
    // pointer time, not the snapped bucket's (30 s) — every row floors it to
    // its own data. A second move inside the same bucket is deduped.
    hover(3, 35_000);
    hover(3, 36_000);
    hover(null);
    expect(seen).toEqual([35_000, null]);
  });

  it('places the source row’s PRIMARY hairline at the raw pointer time', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} isCursorSource />);
    // The pointer between buckets (35 s): the primary hairline tracks the
    // raw time, not a data point — its position is the raw time's fraction
    // of the window, not the floored bucket's.
    hover(3, 35_000);
    const primary = hairline('primary');
    expect(primary?.className.includes('hidden')).toBe(false);
    expect(primary?.style.left).toBe(`${(35_000 / 100_000) * WIDTH}px`);
    // The source row shows ONLY its primary: the secondary stays hidden
    // even though a broadcast time is present.
    expect(hairline('secondary')?.className.includes('hidden')).toBe(true);
  });

  it('places a non-source row’s SECONDARY hairline floored to its own data', () => {
    const { rerender } = render(
      <TimeseriesPlot
        channels={[CHANNEL]}
        series={series()}
        externalCursorTime={35_000}
        isCursorSource={false}
      />,
    );
    // The x column spans 0..100000 ms with 10000 ms buckets: 35000 floors
    // DOWN to bucket idx 3 (30000) — the earlier neighbour, never the
    // nearer one — whose position is the plot-area fraction of the window.
    const secondary = hairline('secondary');
    expect(secondary?.className.includes('hidden')).toBe(false);
    expect(secondary?.style.left).toBe(`${(30_000 / 100_000) * WIDTH}px`);
    // A non-source row shows ONLY its secondary: the primary stays hidden.
    expect(hairline('primary')?.className.includes('hidden')).toBe(true);
    // A cleared broadcast hides the secondary again.
    rerender(
      <TimeseriesPlot
        channels={[CHANNEL]}
        series={series()}
        externalCursorTime={null}
        isCursorSource={false}
      />,
    );
    expect(hairline('secondary')?.className.includes('hidden')).toBe(true);
  });

  it('hides the secondary when the broadcast precedes the row’s first data point', () => {
    render(
      <TimeseriesPlot
        channels={[CHANNEL]}
        series={series()}
        externalCursorTime={-5_000}
        isCursorSource={false}
      />,
    );
    // Nothing to floor onto before the first data row: the second cursor
    // hides (the legend reads em dash via the row model's null x).
    expect(hairline('secondary')?.className.includes('hidden')).toBe(true);
  });

  it('floors the secondary to the last data point past the row’s end', () => {
    render(
      <TimeseriesPlot
        channels={[CHANNEL]}
        series={series()}
        externalCursorTime={150_000}
        isCursorSource={false}
      />,
    );
    // Past the last bucket (100000) the floor clamps to it.
    const secondary = hairline('secondary');
    expect(secondary?.className.includes('hidden')).toBe(false);
    expect(secondary?.style.left).toBe(`${WIDTH}px`);
  });

  it('hides the floating readout table when the row legend carries values', () => {
    const { container } = render(
      <TimeseriesPlot
        channels={[CHANNEL]}
        series={series()}
        showReadoutTable={false}
      />,
    );
    expect(container.textContent).not.toContain('Hover the chart for values');
  });
});

describe('TimeseriesPlot row-mode lens + axis (row-plot D3/D5)', () => {
  it('setXWindow pins the x scale — the lens broadcast rides it', () => {
    const ref = createRef<TimeseriesPlotHandle>();
    render(
      <TimeseriesPlot ref={ref} channels={[CHANNEL]} series={series()} />,
    );
    act(() => {
      ref.current?.setXWindow(20_000, 60_000);
    });
    // uPlot's setScale redraws by default — the window moved on the live
    // scale, which is what the handle's getters and the wheel handler read.
    expect(ref.current?.getVisibleXRange()).toEqual([20_000, 60_000]);
    // The pinned window sits inside the data extent: capture's "zoomed"
    // derivation reports it.
    expect(ref.current?.getZoomedXRange()).toEqual([20_000, 60_000]);
  });

  it('setXWindow is a no-op before a plot exists', () => {
    const ref = createRef<TimeseriesPlotHandle>();
    render(<TimeseriesPlot ref={ref} channels={[]} series={[]} />);
    expect(() => ref.current?.setXWindow(0, 100)).not.toThrow();
    expect(ref.current?.getVisibleXRange()).toBeNull();
  });

  it('showXAxis={false} collapses the x-axis band but keeps the gridlines', () => {
    render(
      <TimeseriesPlot
        channels={[CHANNEL]}
        series={series()}
        showXAxis={false}
      />,
    );
    const g = mocks.graphs[0];
    const axis = g.opts.axes![0];
    // The band goes to size 0 — NOT show: false, which uPlot's grid pass
    // skips along with the axis — so the vertical gridlines survive and
    // the stack's shared bottom axis is the only time chrome.
    expect(axis.show).not.toBe(false);
    expect(typeof axis.size).toBe('function');
    expect((axis.size as () => number)()).toBe(0);
    // Tick labels and marks go with the band (the labels would draw in the
    // plot's bottom edge); the grid stroke stays.
    expect(axis.ticks?.show).toBe(false);
    expect(axis.values!(g, [])).toEqual([]);
    expect(axis.grid?.stroke).toBe('rgba(255, 255, 255, 0.10)');
    // The auto-pad strips go too — the row's plot area runs edge to edge.
    expect(g.opts.padding).toEqual([0, 0, 0, 0]);
  });

  it('pins the y-axis band to one fixed width — the plot areas of every row start at the same x', () => {
    // A row whose channel carries a unit and one without: a conditional
    // unit label would reserve a 30px band on the former (uPlot reserves
    // labelSize for any axis label) and push its plot area right of the
    // stack's gridlines. The band is a pinned constant on every plot —
    // the same number for every row — and carries no label.
    render(
      <TimeseriesPlot
        channels={[CHANNEL]}
        series={series()}
        showXAxis={false}
      />,
    );
    render(
      <TimeseriesPlot
        channels={[CHANNEL2]}
        series={series('ch-2')}
        showXAxis={false}
      />,
    );
    expect(mocks.graphs.length).toBe(2);
    const bands = mocks.graphs.map((g) => g.opts.axes![1]);
    for (const axis of bands) {
      expect(typeof axis?.size).toBe('number');
      expect(axis?.size).toBe(bands[0]?.size);
      // The variable band is gone: no row carries a unit label.
      expect(axis?.label).toBeUndefined();
    }
  });

  it('the default keeps the x axis — the standalone chart is unchanged', () => {
    render(<TimeseriesPlot channels={[CHANNEL]} series={series()} />);
    const g = mocks.graphs[0];
    const axis = g.opts.axes![0];
    expect(axis.show).toBeUndefined();
    expect(axis.size).toBeUndefined();
    expect(axis.ticks).toBeUndefined();
    expect(g.opts.padding).toBeUndefined();
    // The tick ladder is still wired.
    expect(typeof axis.splits).toBe('function');
    expect(typeof axis.values).toBe('function');
  });
});
