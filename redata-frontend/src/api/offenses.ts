// Offense anchors (reviews amendment A2 + its addendum): the render
// aggregation and the jump's param construction. Pure functions — the
// board's chips merge with them and Explore's landing reads the params
// they build — and the unit tests pin them (the gap threshold, the count
// carrying, the span bounding, the label, the href).
import { parseEpochUs } from './timeseries';

/** The merge-gap threshold (A2 addendum): anchors on ONE channel whose
 * start falls within the gap of the running span's bounding end merge
 * into a single span chip. The default is the addendum's 5 seconds; the
 * merge function takes the threshold as a parameter so a test or a
 * future setting can widen or tighten it without touching callers. */
export const OFFENSE_MERGE_GAP_MS = 5000;

/** A point anchor widens to a readable window centered on the instant
 * when Explore sets the window from a jump: ±30 s (the mockup's nav
 * strip shows a 60-second window around the jumped instant). */
export const POINT_JUMP_WINDOW_MS = 60_000;

/** The board shows at most this many chips per expanded check before the
 * show-all toggle (A2 addendum's density layer). */
export const MAX_CHIPS_BEFORE_TOGGLE = 8;

export interface OffenseAnchor {
  channel: string;
  from: string;
  to: string | null;
}

/** One merged chip: a channel, the span bounding its anchors, and the
 * raw count the chip carries. */
export interface OffenseSpan {
  channel: string;
  from: string;
  to: string | null;
  count: number;
}

const toMs = (iso: string): number =>
  Math.round((parseEpochUs(iso) ?? 0) / 1000);

/**
 * Merge anchors within the gap threshold (A2 addendum): consecutive
 * anchors on one channel whose start falls within `gapMs` of the running
 * span's bounding end join it; the merged span bounds its members (first
 * anchor's from, last member's end) and carries their count. A channel
 * change always starts a new span — anchors of different channels never
 * merge. An unmerged point anchor keeps `to` null; a merged group of
 * points bounds to the last member's instant.
 */
export function mergeOffenses(
  anchors: readonly OffenseAnchor[],
  gapMs: number = OFFENSE_MERGE_GAP_MS,
): OffenseSpan[] {
  const spans: OffenseSpan[] = [];
  let open: (OffenseSpan & { endMs: number }) | null = null;

  for (const anchor of anchors) {
    const startMs = toMs(anchor.from);
    const endMs =
      anchor.to === null ? startMs : Math.max(toMs(anchor.to), startMs);
    if (open !== null && open.channel === anchor.channel) {
      const boundEnd =
        open.to === null ? toMs(open.from) : toMs(open.to);
      if (startMs - boundEnd <= gapMs) {
        open.count += 1;
        // The bounding end only ever grows: a member inside the span
        // changes nothing, one past it extends the span to its end.
        if (endMs > boundEnd) {
          open.to = anchor.to ?? anchor.from;
          open.endMs = endMs;
        }
        continue;
      }
    }
    open = {
      channel: anchor.channel,
      from: anchor.from,
      to: anchor.to,
      count: 1,
      endMs,
    };
    spans.push(open);
  }
  return spans;
}

/** The chip's mono clock: HH:MM:SS with milliseconds when the anchor
 * carries a fraction (the mockup's density), from the stored microsecond
 * layout. */
export function offenseClock(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(
    iso,
  );
  if (!m) return iso;
  const frac = (m[3] ?? '').slice(0, 3).padEnd(3, '0');
  return frac === '000' ? m[2] : `${m[2]}.${frac}`;
}

/** The chip's time label: a point as its instant, a span as "from → to";
 * a merged group carries its count ("… · 23 offenses"). */
export function offenseSpanLabel(span: OffenseSpan): string {
  const from = offenseClock(span.from);
  const withCount = (label: string) =>
    span.count > 1 ? `${label} · ${span.count} offenses` : label;
  if (span.to === null || span.to === span.from) {
    return withCount(from);
  }
  return withCount(`${from} → ${offenseClock(span.to)}`);
}

/**
 * The jump's href (A2's D2): Explore with the additive params that plot
 * the channel as a row and set the window to the anchor — a point anchor
 * carries from == to and Explore widens it to a readable window centered
 * on the instant. `check` rides for the provenance line ("jumped from
 * review check …"); transient navigation, no stored state.
 */
export function offenseJumpHref(
  span: OffenseSpan,
  runId: string,
  checkName: string,
): string {
  const params = new URLSearchParams({
    run: runId,
    chan: span.channel,
    from: span.from,
    to: span.to ?? span.from,
    check: checkName,
  });
  return `/explore?${params.toString()}`;
}
