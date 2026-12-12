import { useEffect, useRef, useState } from 'react';
import {
  brushGeometry,
  jumpedWindow,
  pannedWindow,
  pxToTime,
  resizedWindow,
  timeToPx,
} from '@/lib/brush';
import {
  thinTickLabels,
  timeAxisLadder,
  timeAxisValues,
  utcShiftedDate,
} from './timeAxis';

/**
 * The run navigator (CDR item 14, Mark's e-charts dataZoom-slider ask):
 * a strip below the stack's shared time axis showing the FULL run's time
 * range with the current window as a draggable/resizable brush — "minus
 * the data overview" (no series preview: the stack spans multiple rows and
 * one preview line would misrepresent them).
 *
 * The layout (Mark's decision card, 2026-12-10): the track+brush sits
 * BETWEEN the two tick rows — the stack's shared axis above, and this
 * navigator's full-run ladder BELOW the track as its ruler. The ladder is
 * the timeAxis ladder over the union of the plotted channels' bounds with
 * the range's ends pinned (a ruler that stops short reads as a truncated
 * range); the track spans the plot area's x-range (item 15's inset) minus
 * a right gutter, so the brush never sits under the inspector resizer's
 * grab zone.
 *
 * One static window stamp — "Begin:End" at the track's LEFT edge, fixed
 * rather than following the brush (the follow variant jitters per gesture;
 * the trade is the stamp riding on top of the brush when the window sits
 * at the run start or full extent, which the translucent pill and
 * pointer-events-none absorb). It replaces the brush's two in-brush edge
 * stamps, whose collision at narrow widths this absorbs; the ladder
 * carries the UTC/date context, so the stamp stays time-only.
 *
 * The track and brush carry the primary tint so the bar reads as
 * interactive: on the dark theme accent and muted are the same near-
 * invisible grey, and the app's interactive-fill idiom is the primary
 * family at low opacity (the field-checked and splitter-hover precedents).
 *
 * NO keyboard path this round (the register's call: zoom keeps its key
 * set, pan has no keyboard path yet) — aria-hidden like the axis strip
 * above it, whose gridlines/legends the navigator restates.
 *
 * Liveness follows item 13's precedent: a brush gesture writes the window
 * directly (the brush's own style + the interim callback ride per event,
 * no React state per move) and the settle commits lens state; the brush's
 * position catches up with the lens state at the commit, exactly like the
 * axis strip. Every change dispatches into the shared zoom path (items
 * 8/12/13's applyZoomWindow) — no parallel zoom logic.
 */

/** The brush's visible minimum width (px): a window at the zoom floor is
 *  sub-pixel wide at most tracks — the brush stays grabbable. */
const MIN_BRUSH_PX = 3;

/** The gutter (px) between the track's right edge and the strip's: the
 * inspector resizer's grab zone overlaps the column's right edge by ~8px,
 * and an interactive surface must never sit under it. */
const RIGHT_GUTTER_PX = 10;

/**
 * The window stamp: "HH:MM:SS.mmm -> HH:MM:SS.mmm" — the window's edges
 * at chip width (the ladder below carries the UTC/date context), in the
 * app's mono/tabular stamp idiom.
 */
function formatWindowStamp(win: [number, number]): string {
  const fmt = (msEpoch: number): string => {
    if (!Number.isFinite(msEpoch)) return '—';
    const d = new Date(msEpoch);
    if (Number.isNaN(d.getTime())) return '—';
    // toISOString's time portion already carries the milliseconds.
    return d.toISOString().slice(11, 23);
  };
  return `${fmt(win[0])} -> ${fmt(win[1])}`;
}

interface RunNavigatorProps {
  /** The full-run range (epoch ms): the union of the plotted channels'
   *  bounds — the same source `fullRunBounds` anchors the zoom clamps and
   *  "Zoom to Fit" on. */
  fullRange: [number, number];
  /** The current window (epoch ms) — the lens, else the queried range:
   *  the brush's rest position. */
  viewWindow: [number, number];
  /** The plot area's left inset (px): the track spans [inset, width] —
   *  the rows' data region (item 15's measurement). */
  inset: number;
  /** Per-event window write during a brush gesture — the interim
   *  broadcast: every row takes the window live (item 13's mechanism;
   *  the navigator is no row, so no row is skipped). */
  onInterim: (range: [number, number]) => void;
  /** The settled window (a gesture's release, or a track click): the
   *  shared zoom path commits it — broadcast + lens + the triggering-set
   *  re-query (items 8/12/13's one path). */
  onCommit: (range: [number, number]) => void;
}

/** What a brush gesture drags: the body pans, an edge resizes. */
type GestureMode = 'pan' | 'lo' | 'hi';

function RunNavigator({
  fullRange,
  viewWindow,
  inset,
  onInterim,
  onCommit,
}: RunNavigatorProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const brushRef = useRef<HTMLDivElement>(null);
  const stampRef = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);

  const [min, max] = fullRange;
  const fullSpan = max - min;

  // The strip's width rides a ResizeObserver on itself — the same idiom
  // as the shared axis above (entries-carrying fires; the suites drive it
  // with synthetic entries, the drivable resize fires empty ones). The
  // strip's div exists only while a usable range is set, so the observer
  // (re)attaches on that transition: attaching once at mount would run
  // against no element and leave the track without a width.
  const hasStrip = fullSpan > 0;
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      // A fire with no entries carries nothing to read — keep the last
      // width rather than collapsing the track to none.
      if (w === undefined) return;
      setWidth((prev) => (prev === w ? prev : w));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasStrip]);

  const trackWidth = Math.max(0, width - inset - RIGHT_GUTTER_PX);

  if (!(fullSpan > 0)) return null;
  const full: [number, number] = [min, max];
  // The ruler below the track: the ladder with the range's ends pinned.
  const ticks = trackWidth > 0 ? timeAxisLadder(min, max, trackWidth) : [];
  const tickLabels =
    ticks.length > 0 ? timeAxisValues(ticks, utcShiftedDate) : [];
  // UR-1-3's measured-gap thinning, shared with the axis strip: the
  // ladder's estimate thins the ENDS against a worst-case width, but a
  // pinned end and its neighbouring tick can still sit closer than the
  // real glyphs (the first label hangs right of its tick, the last hangs
  // left — deep zoom fuses them into one word). This pass measures what
  // actually renders and drops any label that would touch its neighbour;
  // the ends stay pinned.
  const posOf = (i: number) => inset + timeToPx(ticks[i], trackWidth, full);
  const keep = thinTickLabels(ticks.length, tickLabels, posOf);
  const brush = brushGeometry(viewWindow, trackWidth, full);

  /**
   * The brush's direct style write during a gesture: position AND the
   * window stamp move with the pointer without a React state per move (the
   * no-state-per-move idiom — the cursor hairlines' precedent). A re-render
   * whose window prop is unchanged does not rewrite the style (React diffs
   * the vdom, not the live DOM), so the direct write survives until the
   * commit's lens state lands and React re-renders the brush at the
   * committed window — the catch-up, exactly like the axis strip.
   */
  const writeBrush = (win: [number, number]) => {
    const el = brushRef.current;
    if (!el || trackWidth <= 0) return;
    const g = brushGeometry(win, trackWidth, full);
    el.style.left = `${g.left}px`;
    el.style.width = `${Math.max(MIN_BRUSH_PX, g.width)}px`;
    if (stampRef.current) {
      stampRef.current.textContent = formatWindowStamp(win);
    }
  };

  const startGesture = (mode: GestureMode, event: React.PointerEvent) => {
    if (event.button !== 0 || trackWidth <= 0) return;
    event.preventDefault();
    // The track's jump handler must not also fire for a brush/handle
    // press (the brush sits inside the track).
    event.stopPropagation();
    const startClientX = event.clientX;
    const startWin = viewWindow;
    const pointerId = event.pointerId;
    let latest: [number, number] | null = null;

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = moveEvent.clientX - startClientX;
      // Drag right = LATER in time — the bar moves WITH the pointer
      // (direct control). Deliberately unlike the row content's
      // grab-the-paper pan, which keeps the viewport metaphor.
      const dt = (dx / trackWidth) * fullSpan;
      let next: [number, number];
      if (mode === 'pan') {
        next = pannedWindow(startWin, dt, full);
      } else {
        // The dragged edge follows the pointer; the opposite edge holds.
        const draggedEdgePx =
          timeToPx(mode === 'lo' ? startWin[0] : startWin[1], trackWidth, full) +
          dx;
        next = resizedWindow(
          startWin,
          mode,
          pxToTime(draggedEdgePx, trackWidth, full),
          full,
        );
      }
      latest = next;
      writeBrush(next);
      onInterim(next);
    };
    const finish = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      cleanup();
      // The release is the gesture end: the shared zoom path commits the
      // window (broadcast + lens + the triggering-set re-query). A press
      // that never moved commits nothing.
      if (latest) onCommit(latest);
    };
    const cancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return;
      // The browser took the gesture over: abort — the brush snaps back
      // to the committed window, nothing commits.
      cleanup();
      writeBrush(startWin);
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
  };

  /** A track click outside the brush: jump — the window keeps its span
   *  and centres on the click, clamped at the bounds. One deliberate act:
   *  it commits through the shared path at once (no interim needed — the
   *  commit's visual half lands immediately). */
  const onTrackPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0 || trackWidth <= 0) return;
    const track = trackRef.current;
    if (!track) return;
    event.preventDefault();
    const px = event.clientX - track.getBoundingClientRect().left;
    onCommit(jumpedWindow(viewWindow, pxToTime(px, trackWidth, full), full));
  };

  return (
    <div
      ref={rootRef}
      data-testid="run-navigator"
      aria-hidden="true"
      className="relative h-[46px] shrink-0 border-t text-xs text-muted-foreground"
    >
      {/* The full-run ruler BELOW the track: the ladder with the range's
          ends pinned, inset to the plot area's x-range like the axis
          strip's (item 15) minus the right gutter — every label sits over
          its position on the track, the end labels name the range's
          actual ends, and the measured thinning (UR-1-3) keeps no two
          labels touching. */}
      {keep.map((i) => (
        <span
          key={ticks[i]}
          className="absolute bottom-0.5 whitespace-nowrap font-mono tabular-nums"
          style={{
            // The same anchor the thinning measured against — the label
            // cannot drift off the box that kept it.
            left: `${posOf(i)}px`,
            transform:
              i === 0
                ? 'translateX(0)'
                : i === ticks.length - 1
                  ? 'translateX(-100%)'
                  : 'translateX(-50%)',
          }}
        >
          {tickLabels[i]}
        </span>
      ))}
      {/* The window stamp: static in the strip's LEFT GUTTER, right-aligned
          to the track's left edge — never on top of the track or the brush
          (the track keeps its alignment with the rows' data region in every
          reading). Wider than the gutter, it overflows left as needed —
          the strip clips nothing, and the pill is pointer-events-none,
          inert over whatever it overhangs. Position fixed; content rides
          the gesture's direct writes (no state per move). */}
      <span
        ref={stampRef}
        data-testid="run-navigator-stamp"
        className="pointer-events-none absolute top-1/2 -translate-x-full -translate-y-1/2 rounded-full bg-background/75 px-1.5 py-px font-mono text-[0.6875rem] whitespace-nowrap text-foreground tabular-nums"
        style={{ left: `${inset}px` }}
      >
        {formatWindowStamp(viewWindow)}
      </span>
      {/* The track: the full run's range within the plot area's x-range,
          at the strip's top so the stack's shared axis reads as its upper
          tick row. A press outside the brush jumps the window there. The
          right gutter keeps the surface clear of the resizer's grab zone. */}
      <div
        ref={trackRef}
        data-testid="run-navigator-track"
        className="absolute top-0.5 h-5 rounded-sm bg-primary/25"
        style={{ left: inset, right: RIGHT_GUTTER_PX }}
        onPointerDown={onTrackPointerDown}
      >
        <div
          ref={brushRef}
          data-testid="run-navigator-brush"
          className="absolute inset-y-0 cursor-grab rounded-sm bg-primary/70 active:cursor-grabbing"
          style={{
            left: brush.left,
            width: Math.max(MIN_BRUSH_PX, brush.width),
          }}
          onPointerDown={(event) => startGesture('pan', event)}
        >
          {/* The resize handles: hit zones straddling the brush edges. */}
          <div
            data-testid="run-navigator-handle-lo"
            className="absolute inset-y-0 -left-1 flex w-2.5 cursor-ew-resize items-center justify-center"
            onPointerDown={(event) => startGesture('lo', event)}
          >
            <div className="h-3 w-0.5 rounded-full bg-foreground/50" />
          </div>
          <div
            data-testid="run-navigator-handle-hi"
            className="absolute inset-y-0 -right-1 flex w-2.5 cursor-ew-resize items-center justify-center"
            onPointerDown={(event) => startGesture('hi', event)}
          >
            <div className="h-3 w-0.5 rounded-full bg-foreground/50" />
          </div>
        </div>
      </div>
    </div>
  );
}

export default RunNavigator;
