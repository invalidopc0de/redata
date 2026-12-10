/**
 * The plot's time axis: tick generation and labelling that speaks below
 * the millisecond.
 *
 * uPlot's built-in time axis cannot go below 1 ms. Its sub-second
 * increment ladder and label templates are built from Date fields, and a
 * Date cannot advance below a millisecond, so its split generator rounds
 * every sub-second split to a whole millisecond (uplot genTimeStuffs /
 * timeAxisSplits). A window narrower than a millisecond gets zero or one
 * gridline and no label finer than ms: the data keeps getting deeper than
 * the axis can speak.
 *
 * This module owns the whole ladder instead, in the axis's unit (epoch
 * ms): 1-2-5 increments from the axis floor up to centuries, wall-clock
 * divisors below a month (15 s and 30 s divide the minute, 4 h and 12 h
 * the day), and whole-month / whole-year calendar walks at or above it.
 * Tick spacing is chosen against the LABEL width the increment needs, so
 * a µs-depth axis (15-character labels) gets fewer, wider ticks than a
 * seconds axis instead of overlapping text.
 *
 * Labels follow the data's depth: clock-face "HH:MM:SS" with the hour and
 * minute omitted where a tick shares them with its predecessor, the exact
 * fraction digits the increment needs (none at second scale, four at
 * 100 µs, six at the microsecond), date forms at day scale and coarser
 * ("MM-DD", "YYYY-MM", "YYYY"). Fractions are read from the exact
 * integer epoch-µs, never from the float, whose ulp at this magnitude is
 * a fraction of a µs and would show in the last digit.
 *
 * The ladder reaches nanoseconds today; what floors it at microseconds is
 * the axis unit, not this module: an epoch-ms float64 cannot represent a
 * nanosecond step (its ulp at ~1.8e12 ms is ~0.24 µs), so AXIS_FLOOR_MS
 * holds the increment at 1 µs. When the nanosecond slice gives the axis a
 * unit that can carry ns, lowering that one constant is the whole change.
 */

const SEC = 1e3;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

// The axis unit's representable floor: 1 µs expressed in epoch ms.
const AXIS_FLOOR_MS = 1e-3;

// Rough glyph width and inter-label gap, in CSS px, for the 11px axis
// font: the tick spacing a label needs to read.
const CHAR_PX = 6.2;
const LABEL_GAP_PX = 12;

const MULTS = [1, 2, 5];

// 1-2-5 powers of ten in ms, from 1 ns to 50 ms (the sub-floor entries
// never win; the floor filters them at selection time).
const powers: number[] = [];
for (let e = -6; e <= 1; e++) for (const m of MULTS) powers.push(m * 10 ** e);

// Wall-clock divisors below a month: the minute/hour/day tables a time
// axis reads best.
const subMonth = [
  100, 200, 500,
  SEC, 5 * SEC, 10 * SEC, 15 * SEC, 30 * SEC,
  MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN,
  HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 8 * HOUR, 12 * HOUR,
  DAY, 2 * DAY, 3 * DAY, 4 * DAY, 5 * DAY, 6 * DAY, 7 * DAY, 8 * DAY,
  9 * DAY, 10 * DAY, 15 * DAY,
];

// Calendar steps: whole months and years past the day table.
const calendar = [
  MONTH, 2 * MONTH, 3 * MONTH, 4 * MONTH, 6 * MONTH,
  YEAR, 2 * YEAR, 5 * YEAR, 10 * YEAR, 25 * YEAR, 50 * YEAR, 100 * YEAR,
];

const LADDER = [...powers, ...subMonth, ...calendar].sort((a, b) => a - b);

/**
 * The fraction digits a label needs to distinguish ticks one increment
 * apart: the exact decimal places of the increment in seconds. 500 ms
 * needs 1, 100 µs needs 4, 1 µs needs 6, 1 ns would need 9. The division
 * by 1000 lands a few ulps off the clean decimal for the finest
 * increments, so the mantissa is bounded and its trailing zeros dropped
 * before counting — the ladder's 1-2-5 values come back exact.
 */
export function fractionDigits(incrMs: number): number {
  const [mant, exp] = (incrMs / 1000).toExponential(12).split('e');
  const trimmed = mant.replace(/0+$/, '');
  const frac = trimmed.includes('.') ? trimmed.split('.')[1].length : 0;
  return Math.max(0, frac - Number(exp));
}

/**
 * The widest label the increment produces, in characters — the tick
 * spacing estimate's input. Clock-face worst case "HH:MM:SS.ffffff";
 * the date regimes are fixed forms.
 */
function labelChars(incrMs: number): number {
  if (incrMs >= YEAR) return 4;
  if (incrMs >= MONTH) return 7;
  if (incrMs >= DAY) return 10;
  const digits = fractionDigits(incrMs);
  return digits > 0 ? 9 + digits : 8;
}

/**
 * The increment a span cuts into: the finest ladder entry (at or above
 * the axis floor) whose ticks still leave every label its estimated
 * width plus a gap at the space available. Finer entries are skipped
 * rather than thinned — a tick that cannot carry its label does not get
 * drawn.
 */
export function timeIncrFor(spanMs: number, spacePx: number): number {
  if (!(spanMs > 0) || !(spacePx > 0)) return LADDER[LADDER.length - 1];
  for (const incr of LADDER) {
    if (incr < AXIS_FLOOR_MS) continue;
    const perTick = labelChars(incr) * CHAR_PX + LABEL_GAP_PX;
    if ((incr * spacePx) / spanMs >= perTick) return incr;
  }
  return LADDER[LADDER.length - 1];
}

/**
 * The tick positions for [minMs, maxMs] in epoch ms: epoch-multiple
 * walks below a month, whole-month and whole-year calendar walks at or
 * above it. Uniform walks step by integer index — multiplying once per
 * tick keeps positions exact where repeated float addition would drift
 * at the µs floor.
 */
export function timeAxisSplits(minMs: number, maxMs: number, spacePx: number): number[] {
  if (!(maxMs > minMs) || !(spacePx > 0)) return [];
  const incr = timeIncrFor(maxMs - minMs, spacePx);
  const splits: number[] = [];

  if (incr >= YEAR) {
    const step = Math.max(1, Math.round(incr / YEAR));
    let year = Math.ceil(new Date(minMs).getUTCFullYear() / step) * step;
    let ts = Date.UTC(year, 0, 1);
    if (ts < minMs) {
      year += step;
      ts = Date.UTC(year, 0, 1);
    }
    for (; ts <= maxMs; year += step, ts = Date.UTC(year, 0, 1)) {
      splits.push(ts);
    }
  } else if (incr >= MONTH) {
    const step = Math.max(1, Math.round(incr / MONTH));
    const d0 = new Date(minMs);
    const y = d0.getUTCFullYear();
    let m = d0.getUTCMonth();
    let ts = Date.UTC(y, m, 1);
    while (ts < minMs) {
      m += step;
      ts = Date.UTC(y, m, 1);
    }
    for (; ts <= maxMs; ) {
      splits.push(ts);
      m += step;
      ts = Date.UTC(y, m, 1);
    }
  } else {
    const first = Math.ceil(minMs / incr);
    for (let i = first; i * incr <= maxMs; i++) splits.push(i * incr);
  }
  return splits;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * The navigator's ruler ladder: the walk's splits with the range's ends
 * pinned. A walk stops at the last whole increment below max, and a ruler
 * that stops short reads as a truncated range — the ends always carry a
 * tick. An interior tick crowding a pinned edge label drops out (the edge
 * wins); the walk's own spacing keeps the next tick clear. The thinning
 * estimates labels at the increment's worst-case width, so it is
 * conservative and the rendered labels (recomputed after thinning, with
 * the clock-face context the kept set implies) never collide.
 */
export function timeAxisLadder(
  minMs: number,
  maxMs: number,
  spacePx: number,
): number[] {
  if (!(maxMs > minMs) || !(spacePx > 0)) return [];
  const splits = timeAxisSplits(minMs, maxMs, spacePx);
  const incr =
    splits.length > 1 ? quantizeIncr(splits[1] - splits[0]) : AXIS_FLOOR_MS;
  const minGap = labelChars(incr) * CHAR_PX + LABEL_GAP_PX;
  const pxOf = (ts: number) => ((ts - minMs) / (maxMs - minMs)) * spacePx;
  const out = [...splits];
  const hasLo = out.length > 0 && out[0] === minMs;
  const hasHi = out.length > 0 && out[out.length - 1] === maxMs;
  if (!hasLo) out.unshift(minMs);
  if (!hasHi) out.push(maxMs);
  if (!hasLo && out.length > 2 && pxOf(out[1]) < minGap) out.splice(1, 1);
  if (
    !hasHi &&
    out.length > 2 &&
    spacePx - pxOf(out[out.length - 2]) < minGap
  ) {
    out.splice(out.length - 2, 1);
  }
  return out;
}

/**
 * The UTC-shift idiom the tick labels render through: a Date whose LOCAL
 * getters read as UTC — the same shift uPlot's tzDate applies. The label
 * formatter reads local getters, so the splits and the labels agree on
 * the shift (tick POSITIONS are UTC-aligned too).
 */
export function utcShiftedDate(ts: number): Date {
  const d = new Date(ts);
  return new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
    d.getUTCMilliseconds(),
  );
}

/**
 * Snap a position difference back to its ladder value: consecutive
 * epoch-ms positions carry float ulp noise (~2.4e-4 ms at 2026
 * magnitudes), and the fraction digits must come from the clean
 * increment, not the noise. Rounding to one significant digit recovers
 * the ladder's 1-2-5 values (and leaves the coarse calendar walks in
 * their regimes).
 */
function quantizeIncr(incrMs: number): number {
  if (!(incrMs > 0)) return AXIS_FLOOR_MS;
  const mag = 10 ** Math.floor(Math.log10(incrMs));
  return Math.round(incrMs / mag) * mag;
}

/**
 * The tick labels for the splits, one string each, in the regime the
 * increment calls for: years ("2026"), months ("2025-07"), days ("MM-DD",
 * carrying the year on the first tick and across a year change), and the
 * clock face below a day — date fields a tick shares with its predecessor
 * omitted the way a clock face omits the hour, seconds carrying the
 * increment's fraction digits from the exact integer epoch-µs.
 */
export function timeAxisValues(splits: number[], dateOf: (ts: number) => Date): string[] {
  // A uniform sub-month grid has one increment; the calendar walks are
  // non-uniform but never need fraction digits, so the floor is inert
  // there and a lone split falls back to it as well.
  const incr =
    splits.length > 1 ? quantizeIncr(splits[1] - splits[0]) : AXIS_FLOOR_MS;
  const digits = fractionDigits(incr);
  const out: string[] = [];
  let prevYear = -1;
  let prevHour = -1;
  let prevMin = -1;

  for (const ts of splits) {
    const d = dateOf(ts);
    const year = d.getFullYear();

    if (incr >= YEAR) {
      out.push(String(year));
    } else if (incr >= MONTH) {
      out.push(`${year}-${pad2(d.getMonth() + 1)}`);
    } else if (incr >= DAY) {
      const md = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      out.push(year !== prevYear ? `${year}-${md}` : md);
    } else {
      const hour = d.getHours();
      const min = d.getMinutes();
      const sec = d.getSeconds();

      // UR-1-3: the hour is never omitted while the minute shows. A bare
      // "MM:SS" reads as a different clock face — "14:00" standing for
      // 22:14 is 2 PM — so the abbreviated form is the unambiguous ":SS"
      // (seconds only) and anything carrying a minute carries the face.
      const showFull = out.length === 0 || hour !== prevHour || min !== prevMin;
      const parts: string[] = [];
      if (showFull) parts.push(pad2(hour), pad2(min));

      let secStr = pad2(sec);
      if (digits > 0) {
        const usInSecond = Math.round(ts * 1000) % 1_000_000;
        secStr += '.' + String(usInSecond).padStart(6, '0').slice(0, digits);
      }
      parts.push(secStr);

      // Clock-face form when only the seconds move: ":15.3501".
      out.push(showFull ? parts.join(':') : ':' + parts.join(':'));
      prevHour = hour;
      prevMin = min;
    }
    prevYear = year;
  }
  return out;
}

// UR-1-3: the real glyph width of an axis label, measured — the tick spacing
// runs on an estimate (CHAR_PX), and this is the truth the gap is validated
// against. A module-level context keeps the canvas off the render path; a
// null context (no DOM) falls back to a monospace per-character estimate.
let labelMeasureCtx: CanvasRenderingContext2D | null | undefined;
function measureLabelPx(text: string): number {
  if (labelMeasureCtx === undefined) {
    labelMeasureCtx =
      typeof document === 'undefined'
        ? null
        : document.createElement('canvas').getContext('2d');
  }
  if (!labelMeasureCtx) return text.length * 7;
  labelMeasureCtx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
  return labelMeasureCtx.measureText(text).width;
}

/**
 * The label indices to render: greedy left-to-right, dropping any label
 * that would touch the previous kept one (measured widths + a gap). The
 * first and last ticks stay — the range's ends are pinned; if the last
 * would touch the previous kept label, that one gives way instead.
 *
 * Shared by the stack's axis strip and the navigator's ruler: both anchor
 * labels the same way (the first hangs right of its tick, the last hangs
 * left, middles center), so both validate the ladder's spacing estimate
 * against the rendered glyphs — where the estimate undershoots, fused
 * ticks read as one word.
 */
export function thinTickLabels(
  count: number,
  labels: string[],
  posOf: (i: number) => number,
): number[] {
  if (count <= 2) return Array.from({ length: count }, (_, i) => i);
  const GAP = 6;
  const box = (i: number): [number, number] => {
    const pos = posOf(i);
    const w = measureLabelPx(labels[i]);
    if (i === 0) return [pos, pos + w];
    if (i === count - 1) return [pos - w, pos];
    return [pos - w / 2, pos + w / 2];
  };
  const keep: number[] = [0];
  let lastRight = box(0)[1];
  for (let i = 1; i < count - 1; i++) {
    const [left, right] = box(i);
    if (left >= lastRight + GAP) {
      keep.push(i);
      lastRight = right;
    }
  }
  const [lastLeft] = box(count - 1);
  if (keep.length > 1 && lastLeft < box(keep[keep.length - 1])[1] + GAP) {
    keep.pop();
  }
  keep.push(count - 1);
  return keep;
}
