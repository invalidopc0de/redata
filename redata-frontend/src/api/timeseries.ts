// Timeseries plot support: the imperative `series` query (the plot owns its
// data lifecycle — US-ts.plot / US-ts.series failure paths differ from what
// the declarative hooks give), range math, and the shared UTC formatting
// helpers used by the inspector, the plot caption, and the RunInfo tables.
import { client } from './client';
import { seriesQuery } from './operations';
import type { PlotSnapshotQuery, RunChannelsQuery } from './generated/graphql';

/** One catalog row from `runChannels` (the tree/inspector channel shape). */
export type ChannelRow = RunChannelsQuery['runChannels'][number];

/**
 * A channel as the plot tracks it: the catalog fields the plot needs plus
 * its run — channel names can repeat across runs, and labels/chips
 * disambiguate with the run name (US-ts.plot's cross-run case).
 *
 * This is deliberately the SNAPSHOT's frozen-row shape (SnapshotChannel)
 * plus the run pair, not `ChannelRow`: a seeded session's channels come
 * from a frozen definition that predates nothing but simply never carried
 * the hierarchy fields. Tree rows (ChannelRow) additionally have
 * qualifiedName + stream and stay structurally assignable here, so the
 * same value flows from both paths — the plot never reads those two.
 */
export interface PlotChannel {
  id: string;
  name: string;
  unit: string | null;
  sourceColumn: string;
  /**
   * The channel's Iceberg/Trino column type (channel-types Option 2) —
   * "tinyint"/"smallint"/"integer"/"bigint"/"real"/"double"/"boolean"/
   * "decimal(p, s)" (decimals carry the space, as the ingest path
   * renders them). Optional: catalog rows carry it (null = "not
   * recorded", legacy channels), while a snapshot's frozen rows
   * predate the field and simply never carried it.
   */
  valueType?: string | null;
  /**
   * The channel's declared metadata object as a JSON string — the enum
   * label map and whatever else the source declares per channel (the
   * round-2 follow-up moved it off the run's properties). Optional: the
   * catalog carries it ("{}" when undeclared), while a snapshot's frozen
   * rows predate the field and simply never carried it.
   */
  metadata?: string | null;
  rowCount: number | null;
  tsMin: string | null;
  tsMax: string | null;
  runId: string;
  runName: string;
}

/**
 * Parse an RFC3339 UTC timestamp to integer epoch microseconds.
 *
 * Date.parse stops at milliseconds — V8 drops any fraction digits past
 * the third — and the catalog bounds, query ranges and snapshot echoes
 * now carry six (the storage precision the plot's deep zoom queries
 * at): a 300µs span would parse as zero width and a sub-ms bound as its
 * millisecond floor. This parser keeps every digit the string carries;
 * fraction digits past the sixth truncate, matching the server's fixed
 * six-digit rendering. Shapes without a fraction parse at whole seconds.
 */
export function parseEpochUs(iso: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (!m) return null;
  const ms = Date.parse(`${m[1]}Z`);
  if (Number.isNaN(ms)) return null;
  const fracUs = m[2] ? Number(m[2].padEnd(6, '0').slice(0, 6)) : 0;
  return ms * 1000 + fracUs;
}

/**
 * The full-run time window of the plotted channels, in epoch milliseconds:
 * the union of their catalog bounds. The map-zoom contract (plot-resolution
 * amendment A1) anchors the x-scale's extent, the Ctrl+wheel zoom-out reset
 * and "Zoom to Fit" here — the overview is the whole run, not the window the
 * series happen to be queried at. Channels without usable bounds contribute
 * nothing; null when no channel carries bounds (nothing to anchor on).
 */
export function fullRunBounds(
  channels: PlotChannel[],
): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of channels) {
    if (c.tsMin === null || c.tsMax === null) continue;
    const aUs = parseEpochUs(c.tsMin);
    const bUs = parseEpochUs(c.tsMax);
    if (aUs === null || bUs === null) continue;
    const a = aUs / 1000;
    const b = bUs / 1000;
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    if (a < lo) lo = a;
    if (b > hi) hi = b;
  }
  return lo <= hi ? [lo, hi] : null;
}

/**
 * The channel's average sample interval in milliseconds, derived from its
 * catalog row: the bounds span over the gaps between samples. Null when the
 * row cannot vouch for an interval (missing rowCount or bounds, a
 * non-positive span, a single sample) — callers treat "unknown" as "no
 * opinion", never as zero. The drawPoints gate ("dot depth") keys on the
 * same estimate, so the gate and the density floor below agree on one
 * number per channel.
 */
export function sampleIntervalMs(c: PlotChannel): number | null {
  if (c.rowCount === null || c.rowCount <= 1 || !c.tsMin || !c.tsMax) {
    return null;
  }
  const fromUs = parseEpochUs(c.tsMin);
  const toUs = parseEpochUs(c.tsMax);
  if (fromUs === null || toUs === null) return null;
  const spanMs = (toUs - fromUs) / 1000;
  return spanMs > 0 ? spanMs / (c.rowCount - 1) : null;
}

/**
 * The finest (smallest) sample interval among the plotted channels — the
 * density floor of the shared bucket grid. The server buckets every channel
 * of a query identically, so the grid can never usefully be finer than the
 * fastest channel's own samples: below that width buckets start coming back
 * EMPTY, and an empty bucket is a null that breaks the line and the band —
 * a connected trace fragments into disconnected dots. Channels whose rows
 * cannot vouch for an interval are skipped; null when none carries bounds.
 */
export function finestSampleIntervalMs(channels: PlotChannel[]): number | null {
  let finest: number | null = null;
  for (const c of channels) {
    const interval = sampleIntervalMs(c);
    if (interval !== null && (finest === null || interval < finest)) {
      finest = interval;
    }
  }
  return finest;
}

/**
 * Applies the density floor to a requested bucket count: never more buckets
 * than the span can fill at the finest plotted sample interval
 * (floor(span / interval), minimum 1). A query asking for finer buckets than
 * the data can fill gets the finest resolution the data actually renders —
 * the extra columns would be empty (null gaps), not detail. The cap is
 * deterministic from the channels' frozen rows and the range, so a snapshot
 * replay of the stored count re-derives the same grid. Passes the request
 * through unchanged when no channel vouches for an interval.
 *
 * A second cap keeps the grid inside the span at the STORAGE floor: the
 * server's bucket width ceils at 1 µs, so a window finer than the bucket
 * count would otherwise come back as a grid wider than the window it was
 * queried for (700 empty µs-buckets for a 1-µs lens). Capping at the span
 * in microseconds makes the grid's width the window's width at the floor.
 */
export function densityCappedBuckets(
  channels: PlotChannel[],
  range: Range,
  requested: number,
): number {
  const fromUs = parseEpochUs(range.from);
  const toUs = parseEpochUs(range.to);
  if (fromUs === null || toUs === null) return requested;
  const spanMs = (toUs - fromUs) / 1000;
  if (!(spanMs > 0)) return requested;
  // Rounded, not floored: the µs difference of two parsed bounds carries
  // float noise (~1e-13 ms at a 300µs span) that would floor one bucket
  // short of the window's own width.
  const storageCap = Math.max(1, Math.round(spanMs * 1000));
  const interval = finestSampleIntervalMs(channels);
  if (interval === null) return Math.min(requested, storageCap);
  return Math.max(
    1,
    Math.min(requested, Math.floor(spanMs / interval), storageCap),
  );
}

/** A frozen plot definition (the GraphQL `PlotSnapshot`, non-null). */
export type Snapshot = NonNullable<PlotSnapshotQuery['plotSnapshot']>;

/** One frozen channel row of a snapshot (`PlotSnapshotChannel`). */
export type SnapshotChannel = Snapshot['channels'][number];

/** One channel's server-side-downsampled series (the GraphQL `Series`). */
export interface SeriesResult {
  channel: { id: string; name: string; unit: string | null };
  /** Complete bucket axis, Unix epoch seconds. */
  timestamps: number[];
  /**
   * The same axis as exact integer epoch microseconds (timestamp-precision
   * slice). Float64 epoch seconds cannot carry a microsecond exactly at
   * these magnitudes (the grid is ~238 ns wide), so consumers that need
   * exact widths — the plot's drawPoints gate — use this axis; the seconds
   * axis stays for display. Absent when the server predates the field.
   */
  timestampsUs?: number[] | null;
  /** Same length as timestamps; null where a bucket holds no samples. */
  values: (number | null)[];
  /**
   * Per-bucket envelope bounds (plot-resolution D3/D4), parallel to
   * `values`: the same length, null in ALL arrays where a bucket holds no
   * samples, min <= avg <= max otherwise. `values` stays the AVG centerline
   * (Fork A — additive fields only).
   */
  valuesMin: (number | null)[];
  valuesMax: (number | null)[];
}

export interface Range {
  from: string;
  to: string;
}

/**
 * Fallback bucket count for a plot query (the schema's default) — used only
 * before the plot's pixel width has been measured (plot-resolution D1):
 * live queries derive their count from the measured container width, and
 * the snapshot-seed path replays its stored count.
 */
export const DEFAULT_BUCKETS = 1200;

/**
 * Fetch all plotted channels in one query (ids may span runs). Errors throw
 * with the server's message — the caller routes it to the alert callout and
 * the polite live region (the add path plots nothing new; the reload path
 * keeps the previous chart). `buckets` is the count actually queried —
 * callers pass the pixel-derived width for live queries (D1) or a snapshot's
 * stored count for the seed path (D6); the default is the pre-measurement
 * fallback.
 */
export async function fetchSeries(
  channels: PlotChannel[],
  range: Range,
  buckets = DEFAULT_BUCKETS,
): Promise<SeriesResult[]> {
  const result = await client
    .query(seriesQuery, {
      input: {
        channelIds: channels.map((c) => c.id),
        from: range.from,
        to: range.to,
        buckets,
      },
    })
    .toPromise();
  if (result.error) {
    throw new Error(result.error.message);
  }
  return (result.data?.series ?? []).map((s) => ({
    channel: s.channel,
    timestamps: s.timestamps,
    timestampsUs: s.timestampsUs,
    values: s.values,
    valuesMin: s.valuesMin,
    valuesMax: s.valuesMax,
  }));
}

/**
 * RFC3339 (UTC) from Unix epoch seconds, at SIX fractional digits — the
 * microsecond precision the lakehouse stores and the plot's deep zoom
 * queries at. A sub-ms window's bounds collapse to the same millisecond
 * under Date's three digits, and a zero-width range is rejected
 * server-side; six digits keep every queried window non-empty down to
 * the storage floor. (Rounded to the nearest µs: the float's ulp at this
 * magnitude is a fraction of one.)
 */
export function toRFC3339(epochSeconds: number): string {
  const totalUs = Math.round(epochSeconds * 1e6);
  const sec = Math.floor(totalUs / 1e6);
  const us = totalUs - sec * 1e6;
  const base = new Date(sec * 1000).toISOString();
  return `${base.slice(0, 19)}.${String(us).padStart(6, '0')}Z`;
}

/**
 * The smallest window a plot query may carry: one microsecond, the
 * storage precision floor. A lens deeper than this still renders its
 * dots, but the query bounds would round onto the same microsecond and
 * the server rejects a from == to range — so a settle or reload at this
 * depth widens the window about its centre to the floor instead.
 */
export const MIN_QUERY_SPAN_MS = 0.001;

/**
 * A plot query's RFC3339 range from a visible window in epoch ms, widened
 * to at least MIN_QUERY_SPAN_MS about its centre (see the constant).
 */
export function plotQueryRange(fromMs: number, toMs: number): Range {
  const span = toMs - fromMs;
  if (span >= MIN_QUERY_SPAN_MS) {
    return { from: toRFC3339(fromMs / 1000), to: toRFC3339(toMs / 1000) };
  }
  const centre = (fromMs + toMs) / 2;
  const half = MIN_QUERY_SPAN_MS / 2;
  return {
    from: toRFC3339((centre - half) / 1000),
    to: toRFC3339((centre + half) / 1000),
  };
}

/**
 * Seed mapping: a snapshot's frozen catalog rows → the plot's channel shape.
 * The frozen rows carry every field PlotChannel requires (the channel
 * selections never included createdAt), so this is a direct field copy — no
 * resolution, no invented data. Labels come from the frozen rows, so renames
 * after capture don't leak into a seeded session (design D2/D4).
 */
export function toPlotChannels(rows: SnapshotChannel[]): PlotChannel[] {
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    unit: r.unit,
    sourceColumn: r.sourceColumn,
    rowCount: r.rowCount,
    tsMin: r.tsMin,
    tsMax: r.tsMax,
    runId: r.runId,
    runName: r.runName,
  }));
}

/**
 * The range for a (re)query: the union of the plotted channels' catalog
 * bounds with the current range — adding a channel widens the view to cover
 * its data, a zoom re-query keeps its own range. Channels without bounds are
 * skipped; if nothing has bounds (not expected for ingested channels, but
 * the schema allows null), fall back to the last hour so the query always
 * has from/to.
 */
export function plotRange(
  channels: PlotChannel[],
  current: Range | null,
): Range {
  let min = current
    ? (parseEpochUs(current.from) ?? Number.POSITIVE_INFINITY) / 1e6
    : Number.POSITIVE_INFINITY;
  let max = current
    ? (parseEpochUs(current.to) ?? Number.NEGATIVE_INFINITY) / 1e6
    : Number.NEGATIVE_INFINITY;
  for (const c of channels) {
    if (c.tsMin) {
      const a = parseEpochUs(c.tsMin);
      if (a !== null) min = Math.min(min, a / 1e6);
    }
    if (c.tsMax) {
      const b = parseEpochUs(c.tsMax);
      if (b !== null) max = Math.max(max, b / 1e6);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    const now = Math.floor(Date.now() / 1000);
    return { from: toRFC3339(now - 3600), to: toRFC3339(now) };
  }
  return { from: toRFC3339(min), to: toRFC3339(max) };
}

function utcParts(iso: string): { day: string; time: string } | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const s = d.toISOString();
  return { day: s.slice(0, 10), time: s.slice(11, 19) };
}

/** "HH:MM:SS" in UTC; "—" when missing or unparseable. */
export function formatUtcTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return utcParts(iso)?.time ?? '—';
}

/** "HH:MM:SS → HH:MM:SS UTC" within one UTC day; full dates across days. */
export function formatUtcRange(
  min: string | null | undefined,
  max: string | null | undefined,
): string {
  if (!min || !max) return '—';
  const a = utcParts(min);
  const b = utcParts(max);
  if (!a || !b) return '—';
  return a.day === b.day
    ? `${a.time} → ${b.time} UTC`
    : `${a.day} ${a.time} → ${b.day} ${b.time} UTC`;
}

/** "YYYY-MM-DD HH:MM:SS UTC" — the snapshot's captured stamp; "—" if unparseable. */
export function formatUtcDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const p = utcParts(iso);
  return p ? `${p.day} ${p.time} UTC` : '—';
}

/**
 * "YYYY-MM-DD HH:MM:SS.ffffff UTC" — the hover readout's stamp from the
 * raw epoch-ms x value: the fraction carries the bucket's position within
 * the second at microsecond precision (the axis unit's floor — see
 * timeAxis.ts), omitted at whole-second depth where every fraction is
 * zero. Rounded to the nearest µs, since the float's ulp at this
 * magnitude is a fraction of one.
 */
export function formatEpochMsUtc(msEpoch: number): string {
  if (!Number.isFinite(msEpoch)) return '—';
  const totalUs = Math.round(msEpoch * 1000);
  const wholeMs = Math.floor(totalUs / 1000);
  const d = new Date(wholeMs);
  if (Number.isNaN(d.getTime())) return '—';
  const s = d.toISOString();
  const usInSecond = totalUs - Math.floor(totalUs / 1_000_000) * 1_000_000;
  const frac = usInSecond > 0 ? '.' + String(usInSecond).padStart(6, '0') : '';
  return `${s.slice(0, 10)} ${s.slice(11, 19)}${frac} UTC`;
}

/** Human byte size for the ingest-jobs table ("8.4 KB"). */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(1)} ${units[i]}`;
}

/**
 * Series display labels: "name (unit)", disambiguated with the run name when
 * the same label appears more than once (channels from different runs can
 * share a name). Always unique — the hover readout's rows and the plot's
 * series labels key on them.
 */
export function seriesLabels(channels: PlotChannel[]): string[] {
  const seen = new Set<string>();
  return channels.map((c) => {
    const base = c.unit ? `${c.name} (${c.unit})` : c.name;
    let label = base;
    if (seen.has(label)) label = `${base} — ${c.runName}`;
    for (let n = 2; seen.has(label); n += 1) {
      label = `${base} — ${c.runName} ${n}`;
    }
    seen.add(label);
    return label;
  });
}
