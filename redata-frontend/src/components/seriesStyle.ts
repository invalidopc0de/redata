/**
 * Chart-side visual constants shared by the chart and the row legends: the
 * series palette (a fixed 400-weight cycle, legible on the dark background),
 * the envelope band's fill alpha (dygraphs' customBars default), and the
 * readout value formatting. Kept out of the component files so the legends'
 * dots and value columns match the traces exactly.
 */

export const PALETTE = [
  '#38bdf8', // sky-400
  '#fbbf24', // amber-400
  '#34d399', // emerald-400
  '#fb7185', // rose-400
  '#a78bfa', // violet-400
  '#22d3ee', // cyan-400
  '#fb923c', // orange-400
  '#e879f9', // fuchsia-400
];

/** The trace color of the i-th series in a chart. */
export function seriesColor(i: number): string {
  return PALETTE[i % PALETTE.length];
}

/**
 * The envelope band's fill: the series color at low alpha — dygraphs'
 * customBars painted its low↔high band the series color at its fillAlpha
 * default (0.15, "same color as the lines but only 15% opaque"), so the
 * band reads as a tinted region with the avg line through the middle.
 */
export const BAND_ALPHA = 0.15;

/** #rrggbb → rgba() with the given alpha (canvas-side color math). */
export function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Readout value formatting: grouped with up to 3 decimals, exponential for
 * extreme magnitudes, em dash for gaps (null buckets). */
export function formatValue(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs !== 0 && (abs < 0.001 || abs >= 1e6)) return v.toExponential(2);
  return v.toLocaleString(undefined, { maximumFractionDigits: 3 });
}
