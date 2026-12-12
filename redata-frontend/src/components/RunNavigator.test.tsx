import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { fireEvent, render } from '@testing-library/react';
import RunNavigator from './RunNavigator';
import {
  brushGeometry,
  jumpedWindow,
  pannedWindow,
  pxToTime,
  resizedWindow,
  timeToPx,
} from '@/lib/brush';
import { MIN_SPAN_MS } from '@/lib/zoom';
import { installDrivableResizeObserver } from '@/test-utils/resizeObserver';

// The navigator's geometry and gesture layer are the subject: the brush
// math is pure (the clamps the wheel/toolbar clamps share), and the
// component is driven through the real pointer listeners — the same
// fireEvent idiom the stack's reorder tests use (the navigator is plain
// DOM; no uPlot coupling needs a browser).

const { observers } = installDrivableResizeObserver(
  () => document.createElement('div'),
);

/** Drive the strip's width (the synthetic-entry idiom — the drivable
 *  resize fires empty entries, O7). */
const driveStrip = (width: number) =>
  act(() => {
    for (const observer of observers) {
      observer.callback(
        [{ contentRect: { width } } as unknown as ResizeObserverEntry],
        observer,
      );
    }
  });

const FULL: [number, number] = [0, 100_000];
const INSET = 64;
// The driven width: strip = inset 64 + track 500 + the 10px right gutter
// → track = [64, 564] → 500px of track.
const STRIP_WIDTH = 574;
const TRACK = 500;

const renderNav = (
  overrides: Partial<Parameters<typeof RunNavigator>[0]> = {},
) => {
  const onInterim = vi.fn();
  const onCommit = vi.fn();
  render(
    <RunNavigator
      fullRange={FULL}
      viewWindow={[25_000, 75_000]}
      inset={INSET}
      onInterim={onInterim}
      onCommit={onCommit}
      {...overrides}
    />,
  );
  driveStrip(STRIP_WIDTH);
  return { onInterim, onCommit };
};

const brush = () => document.querySelector<HTMLElement>(
  '[data-testid="run-navigator-brush"]',
)!;
const track = () => document.querySelector<HTMLElement>(
  '[data-testid="run-navigator-track"]',
)!;
const handle = (edge: 'lo' | 'hi') =>
  document.querySelector<HTMLElement>(
    `[data-testid="run-navigator-handle-${edge}"]`,
  )!;

const pointer = (
  el: Element | Window,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  clientX: number,
) => {
  const init = {
    button: 0,
    pointerId: 1,
    clientX,
    clientY: 10,
    bubbles: true,
    cancelable: true,
  };
  switch (type) {
    case 'pointerdown':
      return fireEvent.pointerDown(el, init);
    case 'pointermove':
      return fireEvent.pointerMove(el, init);
    case 'pointerup':
      return fireEvent.pointerUp(el, init);
    case 'pointercancel':
      return fireEvent.pointerCancel(el, init);
  }
};

describe('the run navigator’s brush math (CDR item 14)', () => {
  it('maps px and time through the track, clamped at the edges', () => {
    expect(pxToTime(0, TRACK, FULL)).toBe(0);
    expect(pxToTime(TRACK, TRACK, FULL)).toBe(100_000);
    // The pointer clamps to the track's edges.
    expect(pxToTime(-50, TRACK, FULL)).toBe(0);
    expect(pxToTime(900, TRACK, FULL)).toBe(100_000);
    expect(timeToPx(25_000, TRACK, FULL)).toBe(125);
    // Round trip.
    expect(timeToPx(pxToTime(300, TRACK, FULL), TRACK, FULL)).toBeCloseTo(
      300,
      6,
    );
  });

  it('the brush geometry tracks the window within the track', () => {
    // The unzoomed window spans the whole track.
    expect(brushGeometry([0, 100_000], TRACK, FULL)).toEqual({
      left: 0,
      width: TRACK,
    });
    expect(brushGeometry([25_000, 75_000], TRACK, FULL)).toEqual({
      left: 125,
      width: 250,
    });
  });

  it('panning keeps the span and pins at the full run’s edges', () => {
    const win: [number, number] = [20_000, 40_000];
    expect(pannedWindow(win, 10_000, FULL)).toEqual([30_000, 50_000]);
    // Past the start: pinned, span kept.
    expect(pannedWindow(win, -100_000, FULL)).toEqual([0, 20_000]);
    // Past the end: pinned.
    expect(pannedWindow(win, 100_000, FULL)).toEqual([80_000, 100_000]);
    // A full-span window has nowhere to go.
    expect(pannedWindow([0, 100_000], 5_000, FULL)).toEqual([0, 100_000]);
  });

  it('resizing an edge floors at the shared minimum span', () => {
    const win: [number, number] = [20_000, 80_000];
    expect(resizedWindow(win, 'lo', 30_000, FULL)).toEqual([30_000, 80_000]);
    expect(resizedWindow(win, 'hi', 70_000, FULL)).toEqual([20_000, 70_000]);
    // Dragging the lo edge past the hi edge: the span floors at
    // MIN_SPAN_MS — the same clamp the wheel and the toolbar ride.
    expect(resizedWindow(win, 'lo', 90_000, FULL)).toEqual([
      80_000 - MIN_SPAN_MS,
      80_000,
    ]);
    // The edge never crosses the full run's bounds.
    expect(resizedWindow(win, 'lo', -5_000, FULL)).toEqual([0, 80_000]);
    expect(resizedWindow(win, 'hi', 200_000, FULL)).toEqual([20_000, 100_000]);
  });

  it('jumping keeps the span, centres on the click, and pins at the edges', () => {
    const win: [number, number] = [40_000, 60_000];
    expect(jumpedWindow(win, 80_000, FULL)).toEqual([70_000, 90_000]);
    // Near the edges: the span-preserving clamp pins the window.
    expect(jumpedWindow(win, 5_000, FULL)).toEqual([0, 20_000]);
    expect(jumpedWindow(win, 99_000, FULL)).toEqual([80_000, 100_000]);
    // A full-span window stays put.
    expect(jumpedWindow([0, 100_000], 50_000, FULL)).toEqual([0, 100_000]);
  });
});

describe('RunNavigator (CDR item 14)', () => {
  it('lays the full-run ticks and the brush at the window’s geometry', () => {
    renderNav();
    // The ticks: the ruler over the FULL run with its ends pinned, inset
    // to the plot area — the first label sits at the inset (the track's
    // left edge) and the last at the track's right edge minus the gutter.
    // (The stamp is a direct span child too — the selector keeps to the
    // ruler's labels.)
    const ticks = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="run-navigator"] > span:not([data-testid="run-navigator-stamp"])',
      ),
    ];
    expect(ticks.length).toBeGreaterThan(0);
    expect(parseFloat(ticks[0].style.left)).toBe(INSET);
    expect(parseFloat(ticks[ticks.length - 1].style.left)).toBe(
      INSET + TRACK,
    );
    for (const tick of ticks) {
      const left = parseFloat(tick.style.left);
      expect(left).toBeGreaterThanOrEqual(INSET);
      expect(left).toBeLessThanOrEqual(STRIP_WIDTH);
    }
    // The brush rests at the window’s geometry.
    expect(parseFloat(brush().style.left)).toBe(125);
    expect(parseFloat(brush().style.width)).toBe(250);
    // The window stamp: static in the strip's left gutter — NOT a child of
    // the track or the brush (it never rides either), anchored at the
    // inset and pulled back over the gutter by its -100% translate, so its
    // right edge sits at the track's left edge.
    const stamp = document.querySelector<HTMLElement>(
      '[data-testid="run-navigator-stamp"]',
    );
    expect(stamp).not.toBeNull();
    expect(track().contains(stamp)).toBe(false);
    expect(brush().contains(stamp)).toBe(false);
    expect(stamp?.style.left).toBe(`${INSET}px`);
    expect(stamp?.textContent).toBe('00:00:25.000 -> 00:01:15.000');
  });

  it('thins the ruler where the estimate’s gap undershoots the glyphs (UR-1-3)', () => {
    // A 70-second run at 500px of track: 10s ticks. The pinned start
    // "13:58:50" hangs right of its tick and the minute-rolling walk tick
    // "13:59:00" centres 71.4px later — the ladder's estimated gap
    // (61.6px) clears them, the measured 8-character faces do not (each
    // runs ~56px). The measured pass drops the walk tick; the ends stay.
    const start = Date.UTC(2026, 11, 10, 13, 58, 50);
    const end = Date.UTC(2026, 11, 10, 14, 0, 0);
    renderNav({
      fullRange: [start, end],
      viewWindow: [start + 10_000, start + 40_000],
    });
    const texts = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="run-navigator"] > span:not([data-testid="run-navigator-stamp"])',
      ),
    ].map((el) => el.textContent);
    expect(texts[0]).toBe('13:58:50');
    expect(texts).not.toContain('13:59:00');
    expect(texts[texts.length - 1]).toBe('14:00:00');
  });

  it('renders nothing without a usable full range', () => {
    renderNav({ fullRange: [5_000, 5_000] });
    expect(
      document.querySelector('[data-testid="run-navigator-brush"]'),
    ).toBeNull();
  });

  it('re-attaches its observer when the range becomes usable', () => {
    // The strip's div exists only while a usable range is set, so the
    // observer (re)attaches on that transition (the StackTimeAxis idiom)
    // — a degenerate range at mount must not strand the track without a
    // width once the range widens.
    const nav = (fullRange: [number, number]) => (
      <RunNavigator
        fullRange={fullRange}
        viewWindow={[25_000, 75_000]}
        inset={INSET}
        onInterim={() => {}}
        onCommit={() => {}}
      />
    );
    const { rerender } = render(nav([5_000, 5_000]));
    expect(
      document.querySelector('[data-testid="run-navigator-brush"]'),
    ).toBeNull();
    rerender(nav(FULL));
    driveStrip(STRIP_WIDTH);
    expect(parseFloat(brush().style.left)).toBe(125);
  });

  it('a brush-body drag pans: interim per event, commit at the release', () => {
    const { onInterim, onCommit } = renderNav();
    // Drag the body right by 60px: the window moves LATER (the bar moves
    // WITH the pointer) by 60/500 of the full run = 12000ms.
    pointer(brush(), 'pointerdown', 200);
    pointer(window, 'pointermove', 260);
    expect(onInterim).toHaveBeenCalledWith([37_000, 87_000]);
    // The brush's own position rides the gesture by direct write — no
    // React state per move.
    expect(parseFloat(brush().style.left)).toBeCloseTo(185, 6);
    // The release commits the same window through the shared path.
    pointer(window, 'pointerup', 260);
    expect(onCommit).toHaveBeenCalledWith([37_000, 87_000]);
    // The brush-body press never reached the track's jump handler.
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('a handle drag resizes: the opposite edge holds', () => {
    const { onInterim, onCommit } = renderNav();
    // Drag the lo handle right by 100px: the lo edge moves to px 225 =
    // 45000ms; the hi edge holds at 75000.
    pointer(handle('lo'), 'pointerdown', 125);
    pointer(window, 'pointermove', 225);
    expect(onInterim).toHaveBeenCalledWith([45_000, 75_000]);
    pointer(window, 'pointerup', 225);
    expect(onCommit).toHaveBeenCalledWith([45_000, 75_000]);
  });

  it('a track click jumps: the window keeps its span and centres on the click', () => {
    const { onInterim, onCommit } = renderNav();
    // jsdom reports the track's rect at 0, so the click's px IS its
    // clientX: px 400 = 80000ms. Span 50000 centred there would run past
    // the full run — the span-preserving clamp pins the right edge.
    pointer(track(), 'pointerdown', 400);
    expect(onCommit).toHaveBeenCalledWith([50_000, 100_000]);
    // A click is one deliberate act: it commits at once, no interim.
    expect(onInterim).not.toHaveBeenCalled();
  });

  it('pointercancel aborts the gesture — no commit, the brush snaps back', () => {
    const { onInterim, onCommit } = renderNav();
    pointer(brush(), 'pointerdown', 200);
    pointer(window, 'pointermove', 260);
    expect(onInterim).toHaveBeenCalled();
    // The browser takes the gesture over.
    pointer(window, 'pointercancel', 260);
    expect(onCommit).not.toHaveBeenCalled();
    // The brush rests at the committed window again.
    expect(parseFloat(brush().style.left)).toBeCloseTo(125, 6);
  });
});
