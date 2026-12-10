import { MIN_SPAN_MS } from '@/lib/zoom';

/**
 * The run navigator's brush math (CDR item 14) — pure and total helpers
 * over the full-run bounds; the component owns the px↔gesture layer and
 * these own the window math, so the clamps are unit-testable without a
 * DOM. Every result stays inside `full` (the union of the plotted
 * channels' bounds — the range the zoom clamps ride).
 */

/**
 * The time (epoch ms) under a track pixel — the pointer clamps to the
 * track's edges.
 */
export function pxToTime(
  px: number,
  trackWidth: number,
  full: [number, number],
): number {
  const [lo, hi] = full;
  const clamped = Math.min(Math.max(px, 0), trackWidth);
  return lo + (clamped / trackWidth) * (hi - lo);
}

/** The track pixel a time (epoch ms) lands on. */
export function timeToPx(
  timeMs: number,
  trackWidth: number,
  full: [number, number],
): number {
  const [lo, hi] = full;
  return ((timeMs - lo) / (hi - lo)) * trackWidth;
}

/**
 * The brush's track-space geometry for a window: exact, unclamped (a
 * window is always inside `full` by construction — the math below keeps
 * it there); the component applies the visible minimum width.
 */
export function brushGeometry(
  win: [number, number],
  trackWidth: number,
  full: [number, number],
): { left: number; width: number } {
  const left = timeToPx(win[0], trackWidth, full);
  const right = timeToPx(win[1], trackWidth, full);
  return { left, width: Math.max(0, right - left) };
}

/**
 * Pan: shift the window by `deltaTimeMs` at CONSTANT span (the wheel-pan
 * and middle-drag semantics), clamped to the full run keeping the span.
 * A window at the full span has nowhere to go.
 */
export function pannedWindow(
  win: [number, number],
  deltaTimeMs: number,
  full: [number, number],
): [number, number] {
  const [lo, hi] = full;
  const span = win[1] - win[0];
  if (span >= hi - lo) return [lo, hi];
  let from = win[0] + deltaTimeMs;
  let to = from + span;
  if (from < lo) {
    from = lo;
    to = lo + span;
  }
  if (to > hi) {
    to = hi;
    from = hi - span;
  }
  return [from, to];
}

/**
 * Resize: drag one edge to `edgeTimeMs`; the opposite edge holds. The
 * span never drops below the shared zoom floor (MIN_SPAN_MS — the same
 * clamp the wheel and the toolbar ride), and the edge never crosses the
 * full run's bounds.
 */
export function resizedWindow(
  win: [number, number],
  edge: 'lo' | 'hi',
  edgeTimeMs: number,
  full: [number, number],
): [number, number] {
  const [lo, hi] = full;
  if (edge === 'lo') {
    const from = Math.min(Math.max(edgeTimeMs, lo), win[1] - MIN_SPAN_MS);
    return [from, win[1]];
  }
  const to = Math.max(Math.min(edgeTimeMs, hi), win[0] + MIN_SPAN_MS);
  return [win[0], to];
}

/**
 * Jump (a track click): the window KEEPS its span, centres on
 * `centerTimeMs`, and clamps to the full run keeping the span — the same
 * span-preserving clamp the wheel's zoom-out rides.
 */
export function jumpedWindow(
  win: [number, number],
  centerTimeMs: number,
  full: [number, number],
): [number, number] {
  const [lo, hi] = full;
  const span = win[1] - win[0];
  if (span >= hi - lo) return [lo, hi];
  let from = centerTimeMs - span / 2;
  let to = from + span;
  if (from < lo) {
    from = lo;
    to = lo + span;
  }
  if (to > hi) {
    to = hi;
    from = hi - span;
  }
  return [from, to];
}
