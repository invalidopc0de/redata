import { useEffect, useRef, useState } from 'react';
import { Y_AXIS_WIDTH } from './TimeseriesPlot';

/** One offending-instant mark (reviews amendment A2's D2 frame): the
 * anchor span in epoch milliseconds. `to` null — or equal to `from` —
 * marks the instant with a tick rather than a band, so a point anchor
 * lands as a line and a span as the band the mockup draws. */
export interface OffenseMark {
  from: number;
  to: number | null;
}

interface OffenseMarksProps {
  marks: readonly OffenseMark[];
  /** The shared lens window (epoch ms), the same reference TagOverlay's
   * markers position against — the marks ride the lens, never per-pixel
   * DOM of the plot itself. */
  window: [number, number] | null;
}

/**
 * The offending instants marked in the lane after a board jump (A2's
 * D2): bands for spans, ticks for points, positioned from the shared
 * lens with the TagOverlay mechanism (a ResizeObserver over the layer's
 * measured width, past the fixed y-axis band) and clipped to the visible
 * window. Decorative: pointer-events-none and aria-hidden — the lane's
 * data belongs to the plot, the marks only record where the reader came
 * from.
 */
export function OffenseMarks({ marks, window: win }: OffenseMarksProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  const hasWindow = win !== null && win[1] > win[0];
  // The layer exists only while there is something to mark, and the marks
  // can arrive after the window (the jumped row commits before its marks
  // attach): the observer attaches when both are in place, so the effect
  // keys on the combined condition, not the window alone.
  const active = hasWindow && marks.length > 0;
  useEffect(() => {
    const el = layerRef.current;
    if (!el || !active) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    setWidth(el.clientWidth);
    return () => observer.disconnect();
  }, [active]);

  if (!hasWindow || marks.length === 0) return null;
  const [from, to] = win ?? [0, 0];
  const span = to - from;
  const x = (ms: number) => ((ms - from) / span) * width;

  return (
    <div
      ref={layerRef}
      aria-hidden="true"
      data-offense-layer=""
      className="pointer-events-none absolute inset-y-0 z-10 overflow-hidden"
      style={{ left: Y_AXIS_WIDTH, right: 0 }}
    >
      {width > 0 &&
        marks.map((mark, index) => {
          const x1 = x(mark.from);
          const isBand = mark.to !== null && mark.to > mark.from;
          const x2 = isBand ? x(mark.to ?? mark.from) : x1;
          // Clip to the visible window: a mark straddling the edge draws
          // from the edge (the tag bands' clamping rule).
          if (x2 < 0 || x1 > width) return null;
          const left = Math.max(0, x1);
          const right = Math.min(width, x2);
          return isBand ? (
            <div
              key={`${mark.from}-${index}`}
              className="absolute top-0 bottom-0 border-x border-dashed border-destructive/60 bg-destructive/10"
              style={{ left, width: Math.max(1, right - left) }}
            />
          ) : (
            <div
              key={`${mark.from}-${index}`}
              className="absolute top-0 bottom-0 w-px bg-destructive/80"
              style={{ left }}
            />
          );
        })}
    </div>
  );
}
