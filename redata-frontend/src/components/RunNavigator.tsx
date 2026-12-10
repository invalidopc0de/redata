import { useEffect, useRef, useState } from 'react';
import {
  brushGeometry,
  jumpedWindow,
  pannedWindow,
  pxToTime,
  resizedWindow,
  timeToPx,
} from '@/lib/brush';
import { timeAxisSplits, timeAxisValues, utcShiftedDate } from './timeAxis';

/**
 * The run navigator (CDR item 14, Mark's e-charts dataZoom-slider ask):
 * a strip below the stack's shared time axis showing the FULL run's time
 * range with the current window as a draggable/resizable brush — "minus
 * the data overview" (no series preview: the stack spans multiple rows and
 * one preview line would misrepresent them). The full-run ticks are the
 * timeAxis ladder over the union of the plotted channels' bounds; the
 * track spans the plot area's x-range (item 15's inset), so the brush's
 * geometry lines up with the rows' data region.
 *
 * NO preview, NO keyboard path this round (the register's call: zoom keeps
 * its key set, pan has no keyboard path yet) — aria-hidden like the axis
 * strip above it, whose gridlines/legends the navigator restates.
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

/**
 * The brush-edge stamp: "HH:MM:SS.mmm UTC" — the window's absolute edge
 * times at chip width (the full-run ladder above carries the date
 * context), in the app's mono/tabular stamp idiom.
 */
function formatBrushStamp(msEpoch: number): string {
  if (!Number.isFinite(msEpoch)) return '—';
  const d = new Date(msEpoch);
  if (Number.isNaN(d.getTime())) return '—';
  // toISOString's time portion already carries the milliseconds.
  return `${d.toISOString().slice(11, 23)} UTC`;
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
  const stampStartRef = useRef<HTMLSpanElement>(null);
  const stampEndRef = useRef<HTMLSpanElement>(null);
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

  const trackWidth = Math.max(0, width - inset);

  if (!(fullSpan > 0)) return null;
  const full: [number, number] = [min, max];
  const ticks = trackWidth > 0 ? timeAxisSplits(min, max, trackWidth) : [];
  const tickLabels =
    ticks.length > 0 ? timeAxisValues(ticks, utcShiftedDate) : [];
  const brush = brushGeometry(viewWindow, trackWidth, full);

  /**
   * The brush's direct style write during a gesture: position AND stamps
   * move with the pointer without a React state per move (the no-state-
   * per-move idiom — the cursor hairlines' precedent). A re-render whose
   * window prop is unchanged does not rewrite the style (React diffs the
   * vdom, not the live DOM), so the direct write survives until the
   * commit's lens state lands and React re-renders the brush at the
   * committed window — the catch-up, exactly like the axis strip.
   */
  const writeBrush = (win: [number, number]) => {
    const el = brushRef.current;
    if (!el || trackWidth <= 0) return;
    const g = brushGeometry(win, trackWidth, full);
    el.style.left = `${g.left}px`;
    el.style.width = `${Math.max(MIN_BRUSH_PX, g.width)}px`;
    if (stampStartRef.current) {
      stampStartRef.current.textContent = formatBrushStamp(win[0]);
    }
    if (stampEndRef.current) {
      stampEndRef.current.textContent = formatBrushStamp(win[1]);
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
      // Drag right = EARLIER in time — the "grab the paper" metaphor the
      // middle-drag pan and the wheel share.
      const dt = (-dx / trackWidth) * fullSpan;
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
      className="relative h-[46px] shrink-0 overflow-hidden border-t text-xs text-muted-foreground"
    >
      {/* The full-run ticks: the timeAxis ladder over the union bounds,
          inset to the plot area's x-range like the axis strip's (item
          15) — every label sits over its position on the track. */}
      {ticks.map((t, i) => (
        <span
          key={t}
          className="absolute top-0.5 whitespace-nowrap font-mono tabular-nums"
          style={{
            left: `${inset + timeToPx(t, trackWidth, full)}px`,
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
      {/* The track: the full run's range within the plot area's x-range.
          A press outside the brush jumps the window there. */}
      <div
        ref={trackRef}
        data-testid="run-navigator-track"
        className="absolute bottom-1 right-0 h-5 rounded-sm bg-muted/40"
        style={{ left: inset }}
        onPointerDown={onTrackPointerDown}
      >
        <div
          ref={brushRef}
          data-testid="run-navigator-brush"
          className="absolute inset-y-0 cursor-grab rounded-sm bg-accent/70 active:cursor-grabbing"
          style={{
            left: brush.left,
            width: Math.max(MIN_BRUSH_PX, brush.width),
          }}
          onPointerDown={(event) => startGesture('pan', event)}
        >
          {/* The window's edge stamps ride the brush (children: they move
              with its direct writes during a drag, and re-render with the
              committed window at the settle). */}
          <span
            ref={stampStartRef}
            data-testid="run-navigator-stamp-start"
            className="pointer-events-none absolute left-1 top-1/2 -translate-y-1/2 whitespace-nowrap font-mono text-[0.6875rem] tabular-nums"
          >
            {formatBrushStamp(viewWindow[0])}
          </span>
          <span
            ref={stampEndRef}
            data-testid="run-navigator-stamp-end"
            className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 whitespace-nowrap font-mono text-[0.6875rem] tabular-nums"
          >
            {formatBrushStamp(viewWindow[1])}
          </span>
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
