/**
 * The zoom window math (CDR item 8) — the ONE path the toolbar buttons,
 * the hotkeys, and the wheel handler all ride, so there is no parallel
 * zoom logic to drift. Pure and total: it takes the current window, a
 * factor, an anchor, and the clamp bounds, and returns the next window.
 */

/**
 * The minimum window span (epoch ms) — the zoom-in floor. A window at or
 * below this never degenerates (the wheel handler's 10ms clamp lives
 * here, shared by every zoom path).
 */
export const MIN_SPAN_MS = 10;

/**
 * The window after zooming `current` (epoch ms) by `factor` (< 1 zooms in,
 * > 1 zooms out) about `anchor` (epoch ms) held at fractional position
 * `pct` of the window — 0.5 centres the window on the anchor (the toolbar
 * buttons and the window-centred hotkeys); the cursor's fraction anchors a
 * cursor-centred zoom. The anchor stays at its fractional position across
 * the zoom (centring the window ON the anchor value instead would walk the
 * window toward the near edge on successive steps). Clamped to
 * [clampLo, clampHi] with the span preserved: zooming all the way out
 * lands on the full-run overview; zooming in floors at MIN_SPAN_MS.
 */
export function zoomedWindow(
  current: [number, number],
  factor: number,
  anchor: number,
  pct: number,
  clampLo: number,
  clampHi: number,
): [number, number] {
  const [lo, hi] = current;
  const span = Math.max((hi - lo) * factor, MIN_SPAN_MS);
  if (span >= clampHi - clampLo) return [clampLo, clampHi];
  let from = anchor - pct * span;
  let to = from + span;
  // Clamp to the bounds, keeping the span.
  if (from < clampLo) {
    from = clampLo;
    to = clampLo + span;
  }
  if (to > clampHi) {
    to = clampHi;
    from = clampHi - span;
  }
  return [from, to];
}
