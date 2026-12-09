# Plot Resolution: Pixel-Density Downsampling with a Min/Max Envelope (plot-resolution) — Design Proposal

Status: approved — PDR passed 2026-12-08 (see `pdr.md`); implementing on `feature/plot-resolution`
Author: OpenCode agent (with Mark Saunders)
Date: 2026-12-08

Design research input: `research/Pixel density time series downsampling.md`
(+ the notes alongside it — algorithm survey, industry-practice survey,
integration map, verified factsheet), commissioned 2026-12-08 after the PF07
demo made the failure concrete: the 5000 Hz `eng.vib` stream plots as a flat
line near zero.

## Problem

The plot path downsamples server-side into **whole-second AVG buckets** with
a **fixed frontend default** (1200 buckets, whatever the window). Three
consequences, all live-observed on the PF07 demo run:

1. **High-rate channels lie.** A 1 s bucket of a 5000 Hz AC-coupled stream
   averages ~5000 samples; tonal content cancels and broadband shrinks by
   √5000 ≈ 70×. The plot shows a flat line where the data has ±0.6–1.0 g of
   amplitude (spike-verified below, on the actual lakehouse table).
2. **Zoom cannot resolve below 1 Hz.** `BucketSeconds` floors bucket width at
   1 s (`series.go:168-176`), so a 10 s window plots 10 points and a 1 s
   window plots 1 — the wheel zoom already reaches a 10 ms window
   (`MIN_HALF_MS = 5`) over data that cannot resolve below 1 s.
3. **The bucket count ignores the display.** Every system surveyed sizes
   buckets from rendered pixels (Grafana, Chronograf, SciChart, Deephaven,
   TradingView); reData's constant 1200 has no counterpart anywhere in the
   survey — it under-resolves zoomed views and over-resolves wide ones.

Mark's constraints (2026-12-08): *"it's okay to downsample, but would it be
possible to downsample based on the pixel density of the window that's
visualizing it? I don't want the data to alias with the pixels but it's also
not worth pulling data that the plot literally can't show."*

Done looks like: the 5 kHz channel draws a filled envelope band of its true
amplitude instead of a flat line; "Reload at this range" on a sub-second
window resolves below the old 1 s floor; nothing finer than the display can
show is ever pulled; snapshots, the Python client, and the smoke's exact-avg
assertions keep working unchanged.

## Requirements (see `docs/user-stories.md` and `docs/requirements.md`)

- **US-ts.plot-resolution** — see high-rate telemetry faithfully at any zoom
  and window size (proposed; acceptance criteria in the story).
- **REQ-ts.plot-resolution** — the new system requirement: ms-granularity
  buckets (1 s floor → 1 ms storage-precision floor), per-bucket min/avg/max
  as additive `valuesMin`/`valuesMax`, pixel-width-derived bucket count for
  live queries, hybrid snapshot semantics.
- Interactions (texts unchanged unless noted):
  - **REQ-ts.plot-query** — contract unchanged (channel ids, range, bucket
    count in; dense grid out); resolution *semantics* refined by the new
    requirement. Its test row stays; the new row extends it.
  - **REQ-ts.plot-link** / **REQ-api.graphql-snapshots** — snapshots keep
    storing and replaying the captured bucket count (D6). The "no new series
    wire types" clause is read as prohibiting new *types*, not additive
    *fields* on the existing `Series` type (Mark approved the report's
    recommendation, 2026-12-08 — flagged here for his veto at the PDR).
  - **REQ-data.ms-precision** — the 1 ms bucket floor is its display-side
    counterpart; the requirement's "telemetry ≤1 kHz makes µs/ns pointless"
    rationale is noted stale by 5 kHz demo data (recorded as an observation
    under Risks, not changed here).
- The timeseries design's out-of-scope item "downsampling variants beyond
  AVG-per-bucket" is closed by this slice (requirements.md out-of-scope +
  change log updated).

## Existing context

The whole plot-query path is small and self-contained (integration map:
`research/redata_integration.md`, file:line cited throughout):

- **Server** — `internal/series/series.go` (296 lines): `BucketSeconds`
  (:168-176, the 1 s floor at :172-174); `BuildSQL` (:186-203,
  `floor(to_unixtime(with_timezone(ts,'UTC'))/N)*N` + `avg(val)` + the
  `cast(AS double)` trino-go-client decode contract); `Assemble`
  (:210-277, dense grid **already ms-anchored** — "full-precision epoch
  seconds derived from `UnixMilli()`" :217-219, with a regression comment
  explaining why); `Result` (:90-97, epoch-seconds floats + nil-gap
  densification); validation clamps buckets 1..10000 and channels ≤20
  (:45-59, :116-127). Resolver is a thin pass-through
  (`graph/schema.resolvers.go:516-592`).
- **Frontend** — `DEFAULT_BUCKETS = 1200` (`api/timeseries.ts:57`);
  `Explore.tsx:373` (`opts?.buckets ?? DEFAULT_BUCKETS`) — the (channels,
  range, buckets) triple commits on success (:382-384); **two of four
  `loadSeries` call sites pass no buckets** (addChannel :674,
  reloadAtRange :939 → silent 1200); wheel zoom is purely local
  (`TimeseriesPlot.tsx:284-318`); a `ResizeObserver` already watches the
  container but only calls `graph.resize()` (:256-269); the graph-creation
  effect's deps (:341) must stay free of width or every resize recreates the
  graph; dygraphs 2.2.2 (`customBars` envelope primitive verified in the
  installed source, `bars-custom.js:44-54`); `fillGraph` unused (and
  incompatible with `customBars`).
- **Snapshots** — `PlotSnapshot.buckets: Int!` fully immutable
  (`schema.graphqls:130-143`); seed commit uses the stored count; five e2e
  pins assert `seeded.buckets === captured.buckets`.
- **Python client** — ignores extra server fields by design
  (`query.py:4-6`); `Series.values` keyed by bare channel name
  (`models.py:111-121`); `to_pandas` hardcodes `unit="s"` (:131).
- **Smoke** — `smoke_timeseries.py:95-124` asserts **exact average values**
  (UTC-pinned) — survives only if `values` stays AVG.
- **Docs** — `queries.md:376-397` ("A bucket is `ceil((to − from) / buckets)`
  seconds wide (minimum 1s) and holds the average") is the document that most
  directly contradicts this design and must be rewritten (docs-policy rule
  4: `yarn sync-schema` + `bun run codegen`, committed outputs; rule 8:
  user-guide coverage).

## Prior art

The research report (`research/Pixel density time series downsampling.md`)
surveys six domains; the load-bearing findings:

- **Pixel-derived sizing is the universal default**: Grafana's maxDataPoints
  = panel pixel width ("you can only visualize as many data points as the
  graph panel has room to display"); Chronograf's `windowPeriod` = "the
  duration of time that each pixel covers… one point per pixel"; SciChart:
  "about two points per pixel column for min-max, four for M4"; Deephaven
  ships ~one bucket per pixel; TradingView lightweight-charts v5.1.0 (Nov
  2025) added DPR-aware "data conflation". QWT's budget sweep puts the
  quality knee at ~2 buckets/column with sharp diminishing returns beyond.
- **Extremum preservation is the non-aliasing primitive, with a formal
  guarantee**: M4 (Jugel et al., PVLDB 7(10), 2014, Theorem 1) — first/min/
  max/last tuples per pixel column reproduce the exact two-color
  rasterization at O(n), expressible as a single SQL query; QWT Prop 1
  (global-extreme preservation: "the y range of the output polyline equals
  that of the input"). Oscilloscopes converged independently: Tektronix
  Peak-Detect keeps min+max per display interval, "a solution for the
  aliasing problem" (app note 55W-17443-2, with a 5 GS/s → 500 MS/s worked
  example). Envelope caveats are documented, not hidden: bounds values, not
  intra-bucket timing or chord shape; "typically not suitable for FFT".
- **AVG is the wrong primitive for AC content by construction** (M4 §4.1:
  "any averaging function… will significantly distort the actual shape";
  the DSP books in the user's library ground the aliasing/decimation theory
  — Lyons ch. 2/10/11, Smith ch. 3, page-cited in the notes).
- **LTTB is preempted for these goals**: measured p99 column-envelope error
  228 px on spike pairs vs 2 px for MinMax (QWT Table 1); pan/zoom
  instability with many peaks (Van Der Donckt et al. 2023); sequential by
  nature — a poor server-side/query-level primitive. MinMaxLTTB's authors
  land on "integrate (arg)min/(arg)max into the database" — exactly reData's
  SQL layer.
- **Storage-side practice agrees avg-only rollups mislead**: Thanos
  AggrChunks retain `raw, count, sum, min, max, counter` (~3× storage,
  deliberately); Timescale continuous-aggregate docs store AVG+MAX+MIN side
  by side.
- **The domain closest to reData's payload runs the two-tier pattern**:
  flight-test review (ETEP D.T.MUX Viewer) draws whole-file "peak envelope
  and average level" with zoom to "sample-by-sample waveform"; vibration
  analysis converges on envelope + per-window statistics. reData's fixed
  1200-AVG view collapses both tiers into one dishonest view.
- **dygraphs mechanics**: no built-in downsampling (maintainer danvk), but a
  native envelope primitive — `customBars` parses cells as
  "low;middle;high" and draws the band with the series through the middle;
  the 1.1.0 dropped-points optimization means render cost scales with
  visible pixels, so the bottleneck is payload, not points — the argument
  for server-side pixel bucketing. kaliatech's dynamic-zooming example
  (server aggregate to chart width; min/max shaded band + avg line; raw data
  when zoomed deep enough) is a working blueprint for this exact goal.

## Spike — Trino ms-bucket verification (2026-12-08, live)

The riskiest unknown (per the repo's convention that Trino/Iceberg behavior
is settled by live verification, `docs/test-plan.md:150-151`): does
`to_unixtime` carry fractional seconds, and does the ms bucket expression
group correctly? Verified on the running compose stack against the PF07 run's
5 kHz table (`run_bfdb7c90…`, `eng_vib_turbine_axial`):

```sql
-- 1. fractional seconds survive to_unixtime (double, epoch seconds):
SELECT to_unixtime(TIMESTAMP '2026-12-08 22:05:40.123456');
--   → 1.796767540123456E9      floor(... * 1000) → 1.796767540123E12 ✓

-- 2. ms bucketing + envelope on real 5 kHz data (100 ms buckets, 1 s window):
SELECT floor(to_unixtime(with_timezone(ts,'UTC')) * 1000 / 100) * 100 / 1000.0
         AS bucket_s, count(*), min(eng_vib_turbine_axial),
        max(eng_vib_turbine_axial), avg(eng_vib_turbine_axial)
FROM iceberg.telemetry.run_bfdb7c9068d542a1a0c0a4bc3ecf2cbc
WHERE stream_id = 'eng.vib' AND ts >= TIMESTAMP '2026-12-08 22:05:40'
  AND ts <  TIMESTAMP '2026-12-08 22:05:41'
GROUP BY 1 ORDER BY 1;
```

Results: **10 buckets per second, exactly 500 samples each** (5000 Hz ×
0.1 s ✓); per-bucket **min/max spread ±0.60–1.04 g while avg ≈ ±0.01 g** —
the envelope captures the true amplitude and AVG flattens it, on the actual
lakehouse. The spike's SQL shape (scale by 1000, floor by the ms bucket
width, rescale to epoch-seconds float) is the expression `BuildSQL` will
emit. Risk retired before design froze.

## Options considered

### Fork A — Envelope wire shape

- **(a) Additive `valuesMin`/`valuesMax` on `Series`** — envelope computed
  and returned always; `values` stays AVG. Python ignores extra fields by
  design; the frontend selects only `timestamps`/`values` today (widens to
  the new fields); the smoke's exact-avg assertions keep passing; `Assemble`'s
  row-width check grows 3 → 5 columns.
- (b) `agg` enum parameter on `SeriesInput` — schema + generated model +
  resolver + client signatures all grow, and snapshots would need to store
  the aggregation choice or replay loses the envelope; with full immutability
  there is no migration path for existing snapshot rows.
- (c) Reshape `values` semantics — breaks `parse_series` float coercion,
  `to_pandas`, frontend types, smoke, e2e.

**→ (a).** The envelope is always meaningful (min ≤ avg ≤ max); a caller-chosen
aggregation is a later slice's question, not this one's. *PDR note (2026-12-08):*
Mark lifted the wire-compatibility constraint ("It's okay to change wire types
right now - we haven't released yet") — a breaking reshape is now *permitted*,
but (a) stands on design merit: the avg centerline keeps slow channels honest,
the Python `values` surface and the smoke's exact-avg assertions stay
meaningful, and min ≤ avg ≤ max is a testable invariant. The latitude is
recorded for future slices.

### Fork B — Timestamp unit on the wire

Keep **epoch-seconds floats** (frontend multiplies by 1000; Python parses
`unit="s"`; the grid anchor is already ms-precision float64 epoch seconds —
~13 significant digits, comfortable at ms resolution) vs switch to epoch-ms
(breaks both clients and the schema docs for no representational gain).
**→ keep epoch-seconds; bucket arithmetic in ms internally.**

### Fork C — Snapshot replay semantics

- (A) always store the count — zero code change; wart: reproduces the
  capturer's bucket *count*, not *pixel density*, on a differently-sized
  recipient window.
- (B) re-derive from the recipient's window — contradicts REQ-ts.plot-link's
  "same… resolution", breaks five e2e pins, and needs width before the graph
  exists at seed-commit time.
- **(C) hybrid** — store for replay fidelity, derive for live queries:
  confines width-derivation to non-seed `loadSeries` calls; touches the
  fewest pinned contracts.

**→ (C).** The report's recommendation; Mark approved the report's
recommendations ("sounds good", 2026-12-08) — flagged for veto at the PDR.

### Fork D — Zoom re-query trigger

The existing **"Reload at this range"** button (builds the range from
`getVisibleXRange()`, respects the one-operation-at-a-time guard) vs a
debounced wheel re-query (new plumbing from a local native listener + guard
interaction). **→ button in this slice; wheel→re-query deferred** (report
out-of-slice list). *(The deferred half landed later as amendment A1 — see
Implementation deviations, item 5.)*

### Fork E — Pixel→bucket policy

CSS pixels (no fetched source supports DPR-scaled *server-side* buckets; the
dominant pattern is CSS-px sizing with client-side DPR rendering) vs device
pixels. Container width as-is vs subtracting dygraphs' reserved axis margins
(the data area is narrower; using container width slightly over-buckets —
harmless density, one less measurement). Per-series budgets: not applicable —
reData returns **one shared bucket grid per query** (all channels on the same
range), so the bucket count is query-level. **→ CSS px, container width as
is, query-level.**

### Fork F — Aggregation set

min/avg/max (**→ chosen**: avg centerline keeps today's visual language for
slow channels — a band that collapses to a line — and the envelope adds the
bounds) vs min/max only (loses the centerline; hover readout gets thinner)
vs adding RMS (no fetched source evaluates RMS as a display primitive; RMS
is the compliance reduction in vibration work but hides peaks and cannot
bound the drawn span — a complement for a later statistics tier, out of
scope here; crest/kurtosis likewise).

## Proposed design

### D1 — Pixel-derived bucket count for live queries

The plot's measured container width (CSS px) becomes the query's bucket
count: one bucket per pixel column = two drawn points per column (min+max),
the industry guidance (SciChart "two points per pixel column for min-max";
QWT's 2W knee in point terms). Mechanics: the existing `ResizeObserver`
(`TimeseriesPlot.tsx:256-269`) reports width upward through a channel that
stays **out of the graph-creation effect's deps** (:341); `Explore` derives
`buckets = measuredWidth` for live (non-seed) `loadSeries` calls — fixing the
two call sites that silently default to 1200 (addChannel :674,
reloadAtRange :939); the server clamps as today (1..10000 — a 4K-wide plot
fits; beyond that the documented clamp-not-reset applies, `series.go:45-50`).
Before first measurement (or when width is unavailable), the default 1200
remains the fallback — behavior identical to today.

### D2 — Millisecond bucketing

`BucketSeconds` becomes a millisecond bucket-width function:
`ceil(span_ms / buckets)`, **floored at 1 ms** (the storage-precision floor,
REQ-data.ms-precision — the natural replacement for the 1 s floor; the
`MaxBuckets = 10000` clamp bounds the finest bucket at span/10000). The SQL
bucket term becomes the spike-verified
`floor(to_unixtime(with_timezone(ts,'UTC')) * 1000 / N) * N / 1000.0`
(epoch-seconds float, ms-anchored — the wire unit is unchanged, Fork B). The
`with_timezone(ts,'UTC')` pinning and the `cast(AS double)` decode contract
survive untouched (a session-zone skew once skewed buckets +8h — the pin is
load-bearing, `docs/test-plan.md:151`).

### D3 — Per-bucket min/avg/max envelope

`BuildSQL` emits `min(val)`, `avg(val)`, `max(val)` per bucket (one UNION ALL
branch per channel as today); `Assemble` widens its row placement from 3 to 5
columns (channel, bucket, min, avg, max) into the existing ms-anchored dense
grid; `Result` grows parallel `valuesMin`/`valuesMax` arrays. Null semantics
unchanged: empty bucket → null in **all** arrays; non-empty → the invariant
`min ≤ avg ≤ max` holds per bucket (pinned by tests). Densification, gap
rendering (dygraphs draws gaps natively), and the grid-anchor regression
protection are untouched.

### D4 — Additive wire fields (Fork A)

`Series` gains `valuesMin`/`valuesMax` mirroring `values`' type and
nullability exactly (elements nullable for gaps); `SeriesInput` gains no
fields (its comment updates: bucket semantics are now ms-wide, and the
frontend's default bucket count is pixel-derived). `PlotSnapshot` and
`PlotSnapshotInput` are untouched — a direct consequence of the envelope
always being computed (replay needs no stored aggregation choice). Schema
docs regenerate per policy rule 4 (`yarn sync-schema` + `bun run codegen`,
committed outputs).

### D5 — Envelope rendering via dygraphs `customBars`

The plot feeds dygraphs `[min, avg, max]` cells to the series'
`customBars` handler (the native envelope primitive — band drawn low↔high,
line through avg; verified in the installed 2.2.2 source). The hover
readout and Explore's `hasData` check update for tuple cells. `fillGraph`
stays unused (incompatible with `customBars`). Two live-verification items
during implementation (the kaliatech blueprint mitigates both): `drawPoints`
markers legibility inside bands, and band behavior under
`connectSeparatedPoints: false` gap semantics. Wide-zoom bands are the
correct picture (peak-detect behavior), not a defect — the guide will say so.

### D6 — Hybrid snapshot semantics (Fork C)

Capture stores the bucket count in effect at capture (for a live-captured
plot, the pixel-derived count — an Int either way); `PlotSnapshot.buckets`
stays `Int!` fully immutable; the seed commit uses the **stored** count (no
width derivation — the recipient's window size must not alter the cited
resolution); all later live queries (zoom re-query, channel adds) derive from
the recipient's measured width. REQ-ts.plot-link's "same… resolution"
promise holds for replay: the same bucket count and range, the citation's
fidelity. The five e2e pins keep passing untouched.

### D7 — Sub-second resolution via "Reload at this range"

The button re-queries with the visible range + the pixel-derived bucket count
(D1) at ms granularity (D2): a 1 s window on a ~1200 px plot resolves ~1 ms
buckets — data the old floor could not show. Wheel zoom stays a local
interaction this slice (Fork D); the readout/crosshair already work at any
zoom. *(Wheel zoom stopped being local-only with amendment A1 —
Implementation deviations, item 5.)*

### D8 — Slice shape

One slice, server-first halves (server + schema + codegen → frontend
rendering + tests + docs), committed in review-sized units per the Phase 5
cadence. Docs obligations in-branch: `queries.md` series-semantics rewrite
(the contradicting document), the exploring-and-plotting guide paragraph
("the shape stays honest at any zoom" finally becomes true), requirements/
test-plan/user-stories/INDEX rows (written in Phase 1–2), and the
docs-policy rule 4 regeneration.

## Interface contracts

Schema delta (the only wire change):

```graphql
type Series {
  timestamps: [Float!]!   # unchanged: epoch seconds, ms-anchored
  values: [Float]!        # unchanged: per-bucket AVG (null = gap)
  valuesMin: [Float]!     # NEW: per-bucket min (null = gap)
  valuesMax: [Float]!     # NEW: per-bucket max (null = gap)
}
```

(Exact nullability mirrors `values` as shipped — confirmed against
`schema.graphqls` when the schema edit lands.) `SeriesInput`,
`PlotSnapshot`, `PlotSnapshotInput`, and every other type are unchanged.
Client impact: the frontend selects the two new fields and renders the
envelope; the Python client ignores them (unchanged behavior, `values` still
AVG); smoke keeps its exact-avg assertions and gains an envelope case.
REQ-api.graphql-snapshots' "no new series wire types" is read as no new
*types* — additive fields on `Series` comply (flagged for Mark's veto).

## Data flow

```d2
direction: right

browser: "Browser — Explore" {
  measure: "ResizeObserver\ncontainer width (CSS px)"
  decide: "live query:\nbuckets = measured width\nsnapshot seed:\nbuckets = stored count"
  plot: "dygraphs\ncustomBars [min, avg, max]\nenvelope band + avg line"
}

api: "GraphQL /query" {
  series: "series(input: SeriesInput)\n→ timestamps, values,\n  valuesMin, valuesMax"
}

server: "redata-server" {
  resolver: "graph resolver\n(pass-through)"
  validate: "series.Service\nclamp buckets 1..10000\n≤ 20 channels, input validation"
  sql: "BuildSQL\nfloor(to_unixtime*1000/N)*N/1000\nmin(v), avg(v), max(v)\nUTC-pinned, cast AS double"
  assemble: "Assemble\nms-anchored dense grid\nempty bucket → null in all arrays"
}

trino: "Trino 484" {
  table: "Iceberg run table\n(one widening table per run)"
}

browser.measure -> browser.decide
browser.decide -> api.series: "channelIds, from, to, buckets"
api.series -> server.resolver
server.resolver -> server.validate
server.validate -> server.sql: "valid input"
server.sql -> trino.table: "GROUP BY channel, ms bucket"
trino.table -> server.assemble: "rows (channel, bucket, min, avg, max)"
server.assemble -> api.series: "Series (epoch-seconds grid)"
api.series -> browser.plot: "envelope render"
server.validate -> api.series: "invalid input → typed error\n(chart kept, alert callout)"
```

Flow description: the ResizeObserver measures the plot container and hands
the width to Explore's query decision; **live** queries (channel add, zoom
re-query) send `buckets = width`, while the **snapshot-seed** path sends the
stored count (D6 — the two paths are the only behavioral fork in the flow).
The resolver passes through to `series.Service`, which validates (clamps and
error strings unchanged) and builds the spike-verified ms-bucket SQL; Trino
runs one UNION ALL branch per channel over the run's Iceberg table, grouping
by (channel, ms bucket) and computing min/avg/max; `Assemble` densifies into
the ms-anchored grid (empty bucket → null in all three arrays) and the
resolver returns the additive `Series`. Error paths: invalid input → typed
GraphQL error (the chart stays, alert callout — existing UX); timeseries
unconfigured → the existing 503-style message; unknown channel → the existing
loud error. No new storage, no new endpoints, no migration.

## Test strategy

See `docs/test-plan.md` → TEST-ts.plot-resolution (matrix row added in
Phase 1): Go unit (ms bucket math replacing the 1 s-floor cases; SQL-text
assertions for the envelope expression; `Assemble` ms-grid + the
min ≤ avg ≤ max invariant + unchanged null gaps), resolver/handler (additive
fields over GraphQL; clamps and error strings unchanged), frontend Vitest
(width→buckets derivation; seed path keeps the stored count; envelope cell
shape — the `ResizeObserver` stub is a no-op in vitest
(`setupTests.ts:26-31`), so a drivable test idiom is needed), e2e
request-capture (pixel-derived buckets on live queries; replay stores/replays
the captured count — the plot-link idiom transfers) + a live visual pass (the
5 kHz envelope band; sub-second reload), and smoke (exact-avg assertions keep
passing + envelope case). Spike evidence (above) is recorded in the matrix
row. Acceptance evidence (report §5): the PF07 5 kHz channel draws a filled
envelope band instead of a flat line; "Reload at this range" on a sub-second
window resolves below the old floor; the full test matrix green with the
additive contract.

## Risks and open questions

1. **dygraphs `customBars` interactions** — `drawPoints` legibility inside
   bands and `connectSeparatedPoints: false` gap semantics are not
   pre-verifiable from docs; both are live-verification items during
   implementation (kaliatech blueprint mitigates; fallback: two dySeries +
   fillAlpha, the documented alternative).
2. **Vitest `ResizeObserver` stub is a no-op** — width→buckets needs a
   drivable idiom (inject a width source or stub the observer properly in
   tests); design choice, not a risk to the contract.
3. **>1 kHz storage quantization (observation, not scope)** — at 5000 Hz the
   0.2 ms sample interval is below the 1 ms storage precision (REQ-data.ms-
   precision's "telemetry ≤1 kHz" rationale predates the demo): ~5 samples
   share each stored millisecond; the envelope preserves *values*, not
   intra-ms timing (msg_id order recovers it). Raising storage precision is
   a separate future question for Mark — recorded, not scheduled.
4. **Container width vs data plot area** — dygraphs' axis margins make the
   data area narrower than the container; using container width
   over-buckets slightly (harmless density, Fork E).
5. **MaxBuckets clamp on extreme windows** — a >10000 CSS-px plot clamps
   (documented clamp-not-reset, `series.go:45-50`); DPR-2 multi-monitor
   setups could clamp silently — accepted, documented.
6. **PDR flags for Mark** — resolved at the PDR (2026-12-08, `pdr.md`):
   (i) additive-fields reading of REQ-api.graphql-snapshots — mooted: wire
   changes are permitted pre-release (Mark's verdict note); additive stands
   on design merit; (ii) hybrid snapshot semantics (D6) — accepted;
   (iii) the ≤1 kHz observation (risk 3) — recorded, not scheduled.

## Requirements traceability (see `docs/test-plan.md`)

US-ts.plot-resolution / REQ-ts.plot-resolution → TEST-ts.plot-resolution
(matrix row added; every acceptance criterion of the story maps to a check:
envelope fields + rendering → server unit + Vitest + e2e visual pass;
pixel-derived count → Vitest derivation + e2e request-capture; 1 ms floor →
bucket-math unit tests + sub-second reload demonstration; hybrid snapshots →
seed-path Vitest + the five existing e2e pins (regression) + replay tests;
additive-wire compatibility → Python-client integration (unchanged behavior)
+ smoke exact-avg assertions; gap nulls → `Assemble` unit tests).

## Implementation deviations

Recorded at close (CDR-2, 2026-12-08) — all three are record-keeping
deltas; no behavioral deviation from the approved design:

1. **D5's `hasData` update proved unnecessary.** The design listed the
   hover readout and Explore's `hasData` check as updating for tuple
   cells; the all-or-nothing null contract (D3) keeps `values` scalar
   AVG with consistent nulls, so the gap check is provably unchanged.
   Kept values-based with a comment naming that dependency.
2. **D6's e2e pins: two count-source assertions adapted.** The five
   seed-replay pins pass untouched, but two plot-link assertions that
   compared the frozen bucket count against the FIRST query's count had
   to move to the LAST committed count: before plot-resolution every
   query carried one constant count; now the first add carries the
   pre-measurement fallback and the frozen count is the width-derived
   one (a consequence of D1, not a semantic change).
3. **D1's width channel is a ref-getter.** Design risk 2 delegated the
   mechanism; the frontend half chose a ref-backed `getPlotWidth()`
   handle getter over a callback prop so the measured width stays out
   of the graph-creation effect's dependencies — a resize redraws,
   never recreates.
4. **Dots gated to real samples (post-CDR amendment, 2026-12-08).**
   Mark's live review of the visual pass: dots riding the bucket mean
   read as samples they aren't ("should data points show if the plot is
   being min/maxed?"), and a 5 kHz bucket never holds fewer than 5
   samples (the 1 ms floor), so zoom could never make them true there.
   Per series, `drawPoints` now turns on only when the grid step is at
   or under the channel's average sample interval (catalog rowCount vs
   ts span) — the regime where the dot IS the sample; dense views carry
   band + centerline. Honest degradation: a single-bucket grid keeps its
   dot; a channel whose catalog bounds are missing draws none. Chosen
   over "dots off under the envelope" (loses true points at deep zoom)
   and "dots on bucket means" (the misread it fixes). Amended 2026-12-09
   (item 8): a per-bucket filter also lights CONVERGED buckets — the
   provable single-value regime the average-interval gate misses.
5. **Map-zoom auto re-query (post-CDR amendment A1, 2026-12-09).** Mark's
   CDR hold on the timestamp-precision slice directed the map-like zoom
   contract onto that branch before its merge: a settled zoom gesture
   re-queries at the resolution the pixels deserve, and Reset zoom returns
   to the full-run overview. Fork D's deferred half and D7's "wheel zoom
   stays local" are superseded. The plot reports the settled visible
   window — half a second of quiet after wheel notches / pointerup /
   pointercancel (Mark's tuning on the A1 re-presentation: a continuous
   zoom sequence, natural notch pauses included, settles into one report
   and the re-query lands after the gesture — never under an in-flight
   lens), one report per gesture; `Explore` re-queries when the window escapes the
   queried range or needs a bucket width more than 2% finer than the
   committed one (the deadband keeps accidental notches and sub-pixel
   resizes from burning queries), committing only on success so the old
   series never blanks the plot, and skipping — not queueing — while
   another plot operation is in flight. "Reload at this range" stays as
   the explicit override; "Reset zoom" re-queries at the union of the
   channels' catalog bounds (`fullRunBounds`). The capture contract is
   unchanged: a settled zoom commits as the QUERIED range, and the zoom
   window rides alongside only when the visible window sits strictly
   inside it — the sub-deadband wheel zoom is the live path that produces
   one now.
 6. **Density floor + full-run lens ceiling (field-report round,
    2026-12-09).** Mark's field review of A1 reported two bugs: zooming
    out got trapped after a zoom-in, and at deep zoom the traces broke
    into disconnected dots. Root causes, both born of the auto re-query
    committing narrow windows:
    - **The trap:** the wheel handler clamped the lens to the committed
      series' extent. Once a settle re-query committed a narrow window as
      the queried range, the committed extent WAS the window — zoom-out
      could never escape it, and no re-query would ever see a wider
      window to rescue with. The lens ceiling is now the FULL-RUN bounds
      (`fullRunBounds`, the same union Reset zoom targets), unioned with
      the data extent defensively: zoom-out past the committed data
      escapes the queried range, the settle re-query widens it, and
      zooming all the way out lands on the Reset-zoom overview.
    - **The fragmentation:** the server assembles a dense bucket grid
      with nulls for empty buckets (no span gaps), so a window narrower
      than pixel-width × sample interval asks for buckets finer than the
      samples can fill — empty buckets between real ones, lines cut into
      dots. The bucket count is now capped at `floor(span / finest sample
      interval)` (min 1), the sample interval estimated from the catalog
      rows the same way the dots gate does (shared
      `sampleIntervalMs`); the deadband went floor-aware in the same
      stroke — the required width never counts finer than the sample
      interval, so a saturated plot stops burning queries on zoom-ins
      that cannot add resolution. The floor uses the FINEST interval
      among the plotted channels: the fastest channel keeps pixel-density
      zoom on a shared grid. The trade-off is inherent — a slower channel
      on the same fine grid still fragments; a coarsest floor would kill
      the deeper re-query on mixed plots instead.
 7. **In-place series swap (field-report follow-up, 2026-12-09).** Mark,
    after the bug-fix round: can the plot "fill in" data while zooming
    the way map tiles do, instead of redrawing? The redraw feel was the
    commit landing: the creation effect carried `series` in its deps, so
    every re-query DESTROYED and rebuilt the uPlot — the stretched lens
    snapped to the new grid in one frame, rebuild gap included. A
    same-layout commit now swaps the data in place (`u.setData()` — the
    update API the maintainer prescribes for exactly this case): the
    canvas, cursor, listeners, and axes persist, `setData`'s default
    scale reset re-ranges x over the new grid (the view a recreation
    would have opened at), and the pinned y frame is re-seeded to the new
    extent. Recreation remains for what genuinely changes the layout
    (chip add/remove — columns, colors, bands) and for seeded zoom-window
    commits (the window rides creation). Three wrinkles the swap had to
    solve: the setCursor hook and the wheel handler outlive a single
    effect run, so the live grid (x column, envelope columns, snap rows,
    lens ceiling) is published through a ref both paths write — never a
    creation-time capture; the dots gate (`points.show`) is a series
    option that can flip when a commit crosses the depth boundary, and
    uPlot's `setSeries` only handles show/focus — so the gate became a
    function reading a ref at draw time (uPlot evaluates a function
    `show` on every render); and the plot lifecycle turned manual —
    destruction is owned by the recreate, empty-channels, and unmount
    paths instead of a per-run effect cleanup. True tile-style
    progressive detail (multi-level fetches streaming in) would need a
    server-side downsample cache — every query is a fresh Iceberg/Trino
    scan today — and stays a Phase-2+ candidate.
 8. **Envelope-converged dots (field-report follow-up, 2026-12-09).** Mark,
    after the in-place swap: once zoomed far enough that individual points
    are visible — no min/max bounds framing them — make sure the data
    points are ENABLED. The D5-amendment gate (item 4) compares the grid
    step against the catalog's AVERAGE sample interval, and that misses
    real data: irregularly sampled channels and the millisecond-fused
    legacy runs collapse the envelope (min == max, the band has no width)
    long before the step drops under the average — the gate stays off and
    the dots stay dark exactly in the regime being pointed at. The fix adds
    a second, per-bucket path: uPlot 1.6.32's `points.filter` (verified in
    the bundled source — the draw loop calls filter with the gate's verdict,
    and its default path builder honors the returned indices, skipping
    nulls: uPlot.esm.js :4237-4243, :2104). A bucket whose min and max
    CONVERGED holds a single distinct value — provable from the bucket
    itself, no catalog row required — and draws a dot even when the range
    gate is off, intersected with the visible range. Gate on: every visible
    point draws, as before; gate off: converged buckets only. Corner
    recorded honestly: a CONSTANT channel converges at every depth, so its
    dots ride the flat line even at vehicle scale — the stored data claims
    one distinct value and the band carries no width anyway. The flags
    publish through a ref (like the rest of the live grid), so an in-place
    swap re-points them; the band edges keep `show: false` and no filter,
    so they never draw dots.
