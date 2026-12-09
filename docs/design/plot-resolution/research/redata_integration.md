# Pixel-density-aware, non-aliasing downsampling — reData integration map

Read-only analysis of `/Users/mark/Projects/redata` @ branch `develop`, commit `5fa6ce1` (December 2026).
Every claim below cites `file:line` from the repo as it stands. "Design" = the candidate under evaluation:
frontend measures plot pixel width → passes it as bucket count; server drops the 1 s floor and buckets in
epoch milliseconds; aggregation becomes per-bucket min/max envelope (optionally avg centerline), floored at
the ms storage precision.

Scope note: this is the integration half only — what changes where, and what existing contracts force.
It does not choose between the design's open forks; forks are presented with code-level consequences.

---

## 1. Server: `internal/series`, GraphQL schema, resolver layer

### Takeaway
The whole plot-query path is one self-contained package (`redata-server/internal/series/series.go`, 296
lines) plus a thin resolver; the design's server-side changes concentrate in four functions —
`BucketSeconds`, `BuildSQL`, `Assemble`, `Result` — but the wire contract they feed
(`Series.timestamps`/`values` in the GraphQL schema) is documented as epoch-seconds averages and is
consumed by three clients (React, Python, e2e/smoke), so the aggregation and timestamp-unit decisions
are schema-level forks, not internal details. The 1 s floor lives in exactly one place
(`BucketSeconds`), and the ms grid anchor already exists in `Assemble`.

### Cited Findings — `internal/series`

**The 1 s floor and bucket-width math** (`redata-server/internal/series/series.go`):
- `BucketSeconds(from, to, buckets)` = `ceil(span/buckets)` floored at 1 — the floor is lines 172–174
  (`if n < 1 { n = 1 }`); the function itself is `series.go:168-176`. Tests pin it: "floors at 1s",
  "sub-second span floors at 1s", "single second many buckets" → all 1
  (`redata-server/internal/series/series_test.go:86-88`).
- Constants: `DefaultBuckets = 1200`, `MaxBuckets = 10000`, `MaxChannels = 20` (`series.go:39-43`).
  `ClampBuckets` clamps (never resets) to 1..10000 (`series.go:51-59`), shared with snapshot capture
  "so the open-time re-query is identical to what was captured" (`series.go:48-50` comment).
- `Service.Query` validation order: empty ids → `"channelIds must not be empty"` (`series.go:116-118`);
  >20 channels → `"too many channels: at most 20 per series query"` (`series.go:119-121`, documented as
  an error not a truncation, `series.go:36-38`); `from` must be before `to` (`series.go:122-124`);
  buckets clamped (`series.go:125-127`); unknown id → `"channel not found: %s"` (`series.go:150-156`).
  Request-caused errors are `*InvalidError` and pass through to the client; anything else is internal
  (`series.go:77-88`, resolver side `redata-server/graph/schema.resolvers.go:542-548`).

**The SQL** (`BuildSQL`, `series.go:178-203`):
- One `UNION ALL` branch per channel: `SELECT <uuid> AS channel_id,
  floor(to_unixtime(with_timezone(ts, 'UTC')) / N) * N AS bucket, cast(<col> AS double) AS val FROM
  <catalog.ns.run_table> WHERE ts >= TIMESTAMP '<from>' AND ts < TIMESTAMP '<to>'`
  (`series.go:194-198`), wrapped in `SELECT channel_id, bucket, avg(val) AS val FROM (…) GROUP BY
  channel_id, bucket ORDER BY channel_id, bucket` (`series.go:200-202`).
- The value `cast(… AS double)` exists because trino-go-client decodes Trino `decimal` as string and
  integers as int64, while `Assemble` only accepts float64/null; it also unifies UNION ALL branch types
  (`series.go:180-185` comment). Any new aggregate (min/max) must keep this cast and the float64/null
  decode contract (`series.go:261-269`).
- Time semantics: Iceberg `ts` is a naive timestamp whose wall clock is UTC; bucketing pins it with
  `with_timezone(ts, 'UTC')` before `to_unixtime()` so epoch math is session-timezone-independent
  (`series.go:12-17`). A live-verification history exists: session-zone bucketing skewed +8h
  (`docs/test-plan.md:151`).
- Timestamp literals render with microsecond precision: `tsLayout = "2006-01-02 15:04:05.000000"`
  (`series.go:61-63`, `timestampLiteral` at `series.go:279-283`). Literal safety: only parsed UUIDs,
  derived table names, sanitized identifiers, and formatted times reach SQL (`series.go:7-10`,
  `series.go:285-296`; test `series_test.go:145-173`).
- `to_unixtime` in Trino 484 returns epoch **seconds**; the current expression divides by a whole-second
  width. For ms buckets the expression must scale by 1000 (e.g. bucket on
  `floor(to_unixtime(…)*1000 / bucketMs) * bucketMs` and render back to seconds, or keep bucket in ms
  end-to-end). I did not verify Trino 484's fractional-second behavior of `to_unixtime` against docs —
  flagged in Gaps.

**The grid** (`Assemble`, `series.go:205-277`):
- Anchor: `floor(fromSec/bucketSec)*bucketSec` where `fromSec`/`toSec` are **full-precision epoch
  seconds derived from `UnixMilli()`** (`series.go:217-219`) — i.e. the ms-anchored grid the design wants
  already exists; the comment at `series.go:212-216` explains why truncating to whole seconds caused a
  spurious "bucket falls outside the requested grid" error (regression test
  `TestAssembleSubSecondRange`, `series_test.go:175-204`).
- Grid count = `ceil((toSec - anchor)/bucketSec)`, min 1 (`series.go:220-224`); timestamps ascend by
  `bucketSec` from the anchor (`series.go:235-237`).
- Row placement: bucket → grid index by `(bucket - anchor)/bucketSec`; out-of-grid buckets are a hard
  error `"series bucket %v falls outside the requested grid"` (`series.go:270-273`), bad row shapes are
  errors (`series.go:241-259`, test `series_test.go:295-329`).
- `Result` shape: `Timestamps []float64` (epoch **seconds**, ascending) + `Values []*float64` (nil =
  empty bucket) per channel (`series.go:90-97`). One shared bucket axis per query; `Assemble` densifies
  with nulls "that clients (dygraphs) render gaps natively" (`series.go:1-5`).

### Cited Findings — GraphQL schema & resolvers

- `SeriesInput { channelIds, from, to, buckets }` — buckets is `Int`, optional; the schema comment
  documents "buckets clamps server-side to 1..10000 (default 1200)"
  (`redata-server/graph/schemas/schema.graphqls:84-91`). **There is no aggregation parameter** —
  `buckets` is the only resolution knob on the wire.
- `type Series { channel: RunChannel!, timestamps: [Float!]!, values: [Float]! }` with the comment
  "Timestamps is the complete bucket axis (Unix epoch seconds); Values is the same length with null
  where a bucket holds no samples" (`schema.graphqls:105-112`). The epoch-seconds unit and avg semantics
  are part of the documented contract.
- `series(input: SeriesInput!): [Series!]!` (`schema.graphqls:203`).
- Resolver `queryResolver.Series` (`redata-server/graph/schema.resolvers.go:516-592`): parses ids and
  RFC3339 bounds, defaults buckets to `series.DefaultBuckets` when absent (`schema.resolvers.go:536-539`),
  calls `Plot.Query` (`:541`), passes `*series.InvalidError` through and wraps everything else
  (`:542-548`), then stamps each channel's parent run/stream (S-1 convention, `:550-584`) and builds
  `model.Series{Channel, Timestamps, Values}` straight from the service result (`:585-589`). The
  resolver does no bucketing of its own — all resolution logic is in `internal/series`.
- Generated model (`redata-server/graph/model/models_gen.go`): `SeriesInput.Buckets *int32`
  (`models_gen.go:135-140`); `Series.Timestamps []float64`, `Values []*float64` (`models_gen.go:130-133`).
  gqlgen regeneration is manual: `//go:generate go run github.com/99designs/gqlgen generate`
  (`redata-server/graph/resolver.go:8`); the resolver struct is the DI root holding
  `Plot *series.Service` (`resolver.go:18-32`) and is not regenerated.
- `createPlotSnapshot` clamps and **stores** the bucket count: "the clamped value is what gets stored,
  so the open-time re-query replays the captured resolution exactly" (`schema.resolvers.go:221-227`,
  stored via `store.PlotSnapshotCreate.Buckets` at `:255-262`; store type
  `redata-server/internal/store/store.go:314-317`, SQL insert/read
  `redata-server/internal/store/snapshot.go:87,114`).

### What the schema forces (the aggregation fork)

The envelope needs per-bucket min (and max, and optionally avg) where today there is one `values`
array. Three schema-level options, each with concrete consequences:

1. **Additive fields on `Series`** (e.g. `valuesMin: [Float]`, `valuesMax: [Float]`, keep `values` =
   avg or make it optional). Consequences: `Series` type + gqlgen model grow
   (`models_gen.go:128-133`); resolver mapping at `schema.resolvers.go:585-589` grows; `Assemble` must
   place multiple aggregates per row (row width check `series.go:242-244` currently demands exactly 3
   columns — becomes 5+); **both existing clients keep working untouched** because the Python client
   ignores extra fields by design ("extra server fields are ignored",
   `clients/python/src/redata/query.py:4-6`) and its `SERIES_QUERY` selects only
   `timestamps`/`values` (`clients/python/src/redata/query.py:116-140`), while the frontend's
   `seriesQuery` selects `timestamps`/`values` (`redata-frontend/src/api/operations.ts:221-234`) and
   codegen types regenerate via `bun run codegen` (`operations.ts:3-4`). Cost: `Result` grows parallel
   arrays; null-gap semantics must be defined for each array (a bucket with samples has min≤max; an
   empty bucket is null in all).
2. **Aggregation parameter on `SeriesInput`** (e.g. `agg: SeriesAggregation` enum: AVG / MINMAX / …).
   Consequences: schema + generated model + resolver validation + `Service.Query` signature all grow;
   clients that don't send it get the default (today's behavior); the Python client's clamp logic and
   `series()` signature (`clients/python/src/redata/client.py:194-243`) are unaffected unless it opts in.
   More wire surface, but keeps `Series.values` single-valued per response and lets snapshots freeze the
   aggregation choice (see §3).
3. **Change `values` semantics** (e.g. tuples, or min/max replacing avg). Breaking for every consumer:
   Python `parse_series` expects flat `list[float|None]` per channel
   (`clients/python/src/redata/query.py:212-223`) and `Series.to_pandas` maps them 1:1 to DataFrame
   columns (`clients/python/src/redata/models.py:123-135`); frontend `SeriesResult.values` is
   `(number|null)[]` (`redata-frontend/src/api/timeseries.ts:42-49`); smoke asserts exact average
   values (`scripts/smoke_timeseries.py:111-118`); e2e/unit tests assert shapes (see §6).

**Timestamp-unit fork** (independent of aggregation): `Result.Timestamps`/schema `timestamps` are
documented epoch **seconds** (`series.go:90-97`, `schema.graphqls:105-112`), and every consumer assumes
it — frontend multiplies by 1000 (`redata-frontend/src/components/TimeseriesPlot.tsx:159-162`
`new Date(t * 1000)`, `:281-282` data extent; `timeseries.ts:91-93` `toRFC3339`), Python parses with
`unit="s"` (`clients/python/src/redata/models.py:131`). Note the grid anchor is *already* ms-precision
as a float64 of epoch seconds (`series.go:217-218`), and float64 carries ~15–16 significant digits
(epoch seconds ≈ 1.8e9 + 3 decimals = 13 digits — comfortable). So **ms bucketing does not force a unit
change**: buckets can be computed in ms while `Timestamps` stays epoch-seconds floats at ms resolution.
Switching the wire to epoch-ms would break both clients and the schema docs for no representational
gain. (Inference from cited facts; the design should state this explicitly.)

### Gaps (server)
- Trino 484 `to_unixtime(timestamp)` fractional-second behavior not verified against Trino docs —
  determines whether the ms bucket expression can stay in one `to_unixtime` call or needs
  `×1000` scaling and whether rounding at the ms boundary is exact. The repo's own
  `docs/test-plan.md:150-151` notes Trino/Iceberg behaviors found only in live verification.
- Whether Iceberg/Trino min/max on a `double`-cast column has any pushdown/plan consequence at 3.67M
  rows — not investigable from the repo (no query-plan artifacts committed).

---

## 2. Frontend: plot width, the Explore query flow, dygraphs bands

### Takeaway
The plot's pixel width is already measurable in exactly one place — `TimeseriesPlot`'s container
(`absolute inset-0`, `TimeseriesPlot.tsx:346-347`) which a `ResizeObserver` already watches, but today
the observer only calls `graph.resize()` and never reports width upward (`TimeseriesPlot.tsx:256-269`).
Explore's query flow threads `buckets` through a single `loadSeries` callback with a committed
(channels, range, buckets) triple, but **two of the four call sites don't pass buckets at all** (they
silently use `DEFAULT_BUCKETS = 1200`), and wheel-zoom is purely local (no re-query) — so "pass pixel
width as buckets" touches the loader's defaults, the reload button, and a new width-reporting channel
from the plot component. For rendering, dygraphs 2.2.2 has a native min/max envelope mechanism
(`customBars` with `[low, mid, high]` cells) that the current chart setup does not use; adopting it
changes the row/cell shapes that the hover readout and the `hasData` check assume.

### Cited Findings — where width is known

- `TimeseriesPlot` renders `<div className="absolute inset-0" ref={containerRef}>` inside another
  `absolute inset-0` wrapper (`redata-frontend/src/components/TimeseriesPlot.tsx:345-347`); the parent
  (Explore) renders it inside a `figure`/plot pane that is itself flex/absolute-sized
  (`redata-frontend/src/pages/Explore.tsx:1416-1425`, pane div at `:1400-1424`).
- A `ResizeObserver` already exists in the component, created per graph and observing the container
  (`TimeseriesPlot.tsx:256-269`); its callback only calls `graph.resize()` (zero-arg form, with a
  comment explaining why the two-arg form pinned the container — round-6 defect,
  `TimeseriesPlot.tsx:258-266`). It does **not** expose the measured width to the parent; the component
  exposes only `resetZoom`/`getVisibleXRange`/`getZoomedXRange` via `useImperativeHandle`
  (`TimeseriesPlot.tsx:42-56`, `:103-119`).
- ResizeObserver is stubbed no-op in unit tests (`redata-frontend/src/setupTests.ts:12,26-31`), so any
  width-driven logic must be drivable another way in vitest (the existing `FakeDygraph` at
  `redata-frontend/src/components/TimeseriesPlot.test.tsx:43` shows the mocking idiom).
- The container width is the right measurement point but note dygraphs draws its own canvas inside the
  container; the pixel count relevant to bucketing is the container's client width (what
  `graph.resize()` reads, `TimeseriesPlot.tsx:258-259` comment: "dygraphs reads the container's LIVE
  size").

### Cited Findings — Explore's query/zoom/re-query flow

- State: `queriedBuckets` initialized to `DEFAULT_BUCKETS` (`Explore.tsx:266-267`); `loadSeries` takes
  `opts.buckets ?? DEFAULT_BUCKETS` (`Explore.tsx:339-373`) and commits the triple on success:
  `setQueriedBuckets(buckets)` alongside the series (`Explore.tsx:382-384`, comment: "The committed
  (channels, range, buckets) triple stays consistent: buckets move with the successful load, like the
  range commit").
- Call sites of `loadSeries` (all four, via grep of `loadSeries(`):
  - re-apply seed: passes `buckets: stored.snapshot.buckets` (`Explore.tsx:481-482`);
  - fresh seed: passes `buckets: snap.buckets` (`Explore.tsx:580-581`);
  - **addChannel**: `Explore.tsx:674` — no `buckets` opt → defaults to 1200;
  - **reloadAtRange** ("Reload at this range" button, `Explore.tsx:1272-1292`): `Explore.tsx:939-950` —
    no `buckets` opt → **a zoom re-query today resets buckets to 1200**, it does not carry the previous
    count. (This is a fact about current behavior the design must decide on: carry `queriedBuckets`,
    or re-derive from width.)
  - Seed-failure paths reset `queriedBuckets` to `DEFAULT_BUCKETS` (`Explore.tsx:497,508,543,602`).
- `queriedBuckets` is consumed in exactly one place: snapshot capture freezes it into the mutation input
  (`Explore.tsx:998-1009`, `buckets: queriedBuckets` at `:1002`).
- `removeChannel` is pure client-side — **no re-query** ("The remaining channels' buckets at the queried
  range are exactly what the server already returned", `Explore.tsx:721-731`); it filters `series`
  in-place (`Explore.tsx:748-750`). A pixel-derived design does not break this (per-channel aggregation
  independence is the stated rationale, `Explore.tsx:723-726`), but it does mean the drawn band for
  survivors keeps the old width-derived resolution until the next query.
- **Wheel zoom does not re-query.** `onWheel` (`TimeseriesPlot.tsx:284-318`) adjusts `dateWindow`
  locally via `g.updateOptions({ dateWindow: [from, to] })` (`:317`), clamps the span at `MIN_HALF_MS =
  5` (10 ms window, `:283,301`), clamps to the data extent (`:308-316`), and resets when zoomed past
  the full extent (`:302-305`). There is no callback to the parent on wheel events. Sub-second zoom
  already exists client-side, but the *data* under it is still the old 1 s-floor buckets — which is
  exactly the design's "zooming cannot beat the 1 s bucket floor" complaint. A re-query-on-zoom design
  would need either (a) a debounced wheel→parent callback (new plumbing; the wheel handler is a native
  non-passive listener on the container, `TimeseriesPlot.tsx:271-283,319`) or (b) keep the explicit
  "Reload at this range" button as the re-query trigger and only change what buckets it sends. The
  one-plot-operation-at-a-time guard (`seriesStatus === 'loading' || capturing || seeding`,
  `Explore.tsx:659,714,847,920`, announced as "Plot is updating — try again shortly") would gate any
  automatic re-query.
- `reloadAtRange` builds the range from `plotRef.current?.getVisibleXRange()` (epoch ms → RFC3339,
  `Explore.tsx:914-927`) and moves the range commit into the success path (`:943-949`).
- Snapshot seeding: the seed effect runs the normal load-and-commit path with the frozen parameters
  ("the open re-queries through the exact series path, error semantics included", `Explore.tsx:401-404`);
  the frozen zoom window becomes `initialDateWindow` committed in the same batch as the series
  (`Explore.tsx:485-489,584-590`; `TimeseriesPlot` applies it as dygraphs' `dateWindow` **at creation**
  because recreation clears it, `TimeseriesPlot.tsx:63-72,245-252`).
- `fetchSeries(channels, range, buckets = DEFAULT_BUCKETS)` is the single wire call
  (`redata-frontend/src/api/timeseries.ts:65-88`); `DEFAULT_BUCKETS = 1200` is exported from the api
  layer (`timeseries.ts:56-57`) and imported by Explore (`Explore.tsx:21`).

### Cited Findings — dygraphs band rendering

- Version: `"dygraphs": "^2.2.2"` dependency, installed `node_modules/dygraphs` reports 2.2.2;
  types from `@types/dygraphs ^2.2.0` (`redata-frontend/package.json`; verified in node_modules).
- Current chart setup (`TimeseriesPlot.tsx:214-253`): one row per bucket —
  `[new Date(t * 1000), ...oneNumberOrNullPerChannel]` (`:159-162`); options include
  `drawPoints: true`, `pointSize: 2` (`:228-229`), `connectSeparatedPoints: false` (null gaps stay
  gaps, `:232-233`), `labelsUTC: true`, `legend: 'never'` (replaced by the hover readout panel),
  `colors: PALETTE`, `strokeWidth: 1.5`, `plugins: [cursorPlugin]`. **No `fillGraph`, `sigma`,
  `errorBars`, `customBars`, or `valueRange` is used anywhere in the current setup** (grep over
  `TimeseriesPlot.tsx` returns nothing; options object read in full at `:214-253`).
- **dygraphs 2.2.2 has a native per-point high/low band mechanism: `customBars`.** Evidence from the
  installed package:
  - Option doc string: "When set, parse each CSV cell as \"low;middle;high\". Custom high/low bands
    will be drawn for each point between low and high, with the series itself going through middle."
    (`node_modules/dygraphs/dist/dygraph.js:3549-3553`; typed at
    `node_modules/@types/dygraphs/index.d.ts:506`).
  - The `CustomBarsHandler` data handler expects each y cell to be a **3-element array
    `[low, mid, high]`** in JS data (not just CSV): `extractSeries` reads `point[0]`/`point[1]`/
    `point[2]` and emits the band `[low, high]` around mid (`node_modules/dygraphs/src/datahandler/
    bars-custom.js:44-54`); handler selection at `dist/dygraph.js:8208-8209`; CSV parsing of
    `"low;centre;high"` tuples at `dist/dygraph.js:8915-8930`.
  - Constraints: `fillGraph` is **incompatible** with `errorBars`/`customBars` — dygraphs warns
    "Can't use fillGraph option with customBars or errorBars option" (`dist/dygraph.js:1358-1362`,
    option doc `:3390`). The current chart doesn't use `fillGraph`, so no conflict today.
  - The alternative band mechanism `errorBars` + `sigma` shades ±N standard deviations using a stddev
    column in the data (`dist/dygraph.js:255-295` `ErrorBarsHandler.extractSeries`; option docs
    `@types/dygraphs/index.d.ts:615,830-833`) — that is a σ-band, **not** a per-bucket min/max
    envelope; the source itself calls errorBars bands "historically misnamed" vs true high/low bands
    (`dist/dygraph.js:1559-1560`).
- Consequences of adopting `customBars` for the envelope (inferences from the cited code):
  - `TimeseriesPlot`'s row construction (`:144-162`) changes from scalar-per-channel cells to
    `[min, mid, max]` tuples (or `[min, max]` + separate mid if avg is dropped — note the handler
    requires the 3-tuple shape; a 2-value cell would need a custom data handler or the min/max-as-two-
    series approach).
  - The hover readout plugin reads `columns.map((col) => col[rowIdx] ?? null)` (`TimeseriesPlot.tsx:201-205`)
    and formats scalars via `formatValue` (`:33-40`) — tuples would need mid-extraction (or a min/max
    display decision).
  - The cursor plugin itself is unaffected (it keys off `selectedX`/`selectedRow`, `:176-213`).
  - `drawPoints: true` + `customBars`: the band renderer draws the series through mid (`bars-custom.js:46-48`);
    whether point markers still render legibly at pointSize 2 inside bands is a visual question the
    e2e/a11y passes would settle (not determinable from source alone).
  - Explore's `hasData` check is `series.some((s) => s.values.some((v) => v !== null))`
    (`Explore.tsx:1179-1182`) — if `SeriesResult.values` becomes tuples, this check and the
    "No samples in this range" empty state (`Explore.tsx:1405-1408`) need updating.
  - The unit-testing layer mocks dygraphs wholesale (`FakeDygraph`, `TimeseriesPlot.test.tsx:43`), so
    option-shape changes don't break existing wheel-zoom tests (`:149-227`) directly, but any new
    width-reporting effect lands in the same creation effect (`TimeseriesPlot.tsx:121-341`) whose deps
    are `[channels, series, initialDateWindow]` (`:341`) — adding width to the effect deps would cause
    graph recreation on every resize, which the current design deliberately avoids (resize only redraws,
    `:256-269`). This is the main structural friction: **width must reach the query layer without
    entering the graph-creation effect's deps.**

### Gaps (frontend)
- Exact pixel-to-bucket policy (devicePixelRatio? subtract axis margins? dygraphs reserves left/bottom
  axes inside the container — the data plot area is narrower than the container; not derivable from the
  code, a design choice).
- Whether dygraphs' `customBars` band renders acceptably with `connectSeparatedPoints: false` gap
  semantics and `labelsUTC` date axis — needs a live pass, as all visual decisions in this codebase
  have been (the comments record demo-pass origins, e.g. `TimeseriesPlot.tsx:150-158,223-227`).

---

## 3. Snapshot interplay (plot-link)

### Takeaway
Snapshots store the bucket count as an immutable integer column and today's code treats that stored
count as *the* replay resolution — the seeded session re-queries with "exactly the frozen triple"
(schema comment + e2e assertions pin it). A pixel-derived bucket count makes the stored number
window-size-dependent, which collides with both the requirement language ("the same … resolution") and
the e2e contract (`seeded.buckets === captured.buckets`); the replay fork is therefore store-vs-rederive,
and each option has concrete code and contract costs.

### Cited Findings
- Design: snapshots store "resolved channel rows + range + buckets; series re-queried on open" (D2
  chosen over frozen payload, `docs/design/plot-link/design.md:170-178`); the SQL column is
  `buckets integer NOT NULL` (`design.md:389`); "stored clamped, so the open-time re-query is identical
  to what was captured" (`design.md:359-365`); server flow: "Explore seeds
  `plotChannels`/`queriedRange`/buckets from the definition and re-queries the data through the
  **existing** `series` query" (`design.md:486-499`).
- Schema: `PlotSnapshotInput.buckets` "optional; default 1200; clamped 1..10000 (series rules)" +
  `zoomFrom`/`zoomTo` both-or-neither (`schema.graphqls:96-103`); `PlotSnapshot.buckets: Int!`
  (`schema.graphqls:134-143`, "FULLY IMMUTABLE … no field can be modified", `:130-133`).
- Requirement: REQ-ts.plot-link stores "the queried time range, **the bucket count**, and … the visible
  zoom window", and the recipient gets "the same channels (labels as captured), queried range, **and
  resolution**, initially zoomed to the frozen window" (`docs/requirements.md:81`).
  REQ-db.migration-snapshots: "frozen queried range + bucket count" (`requirements.md:116`).
  REQ-api.graphql-snapshots: "Open-time series data comes from the existing `series` query — no new
  series wire types" (`requirements.md:117`) — a constraint any envelope-field schema change must
  respect or explicitly amend.
- Store: `PlotSnapshotCreate.Buckets int` / read back into `PlotSnapshot.Buckets int`
  (`redata-server/internal/store/store.go:314-317,334`); insert/read at `snapshot.go:87,114`;
  integration tests round-trip buckets 1200/10 (`snapshot_integration_test.go:80-105,156-180,207-222`).
- Frontend replay: both seed paths pass the stored count (`Explore.tsx:482,581`); seed-failure paths
  reset to `DEFAULT_BUCKETS` (`Explore.tsx:497,508,543,602`); capture freezes `queriedBuckets`
  (`Explore.tsx:1002`).
- E2E pins: `expect(captured.buckets).toBe(1200)` on a default add
  (`redata-frontend/e2e/plot-link.spec.ts:214-218`); `expect(seeded.buckets).toBe(captured.buckets)`
  (`plot-link.spec.ts:294`), reopen (`:334`), branch (`:386,:398`), zoom-capture frozen triple
  (`:521,:559`); the request-capture idiom inspects the raw GraphQL body for `series(input`
  (`plot-link.spec.ts:36-59`).
- Resolver tests pin default+clamp on capture (`resolver_test.go:1411-1413,1450-1478`) and the
  open-time-replay rationale in comments (`schema.resolvers.go:221-223`).

### The fork, with code-level consequences

**Option A — keep storing the count (status quo semantics, pixel-derived values).**
- Code change: none in the snapshot path; `buckets` simply carries a (possibly large, window-dependent)
  integer. Clamp ceiling 10000 (`series.go:41,51-59`) already bounds it — a 4K-wide plot (~3800 px) fits;
  a multi-monitor or DPR-2 setup could exceed 10000 and would clamp silently (documented clamp-not-reset
  behavior, `series.go:45-50`).
- Contract: REQ-ts.plot-link's "resolution" language stays literally true. E2E assertions keep passing
  *if* capture and replay happen in equal-size windows (the e2e runs at a fixed viewport).
- Semantics wart: the recipient's window differs from the capturer's, so replaying the stored pixel
  count reproduces the capturer's *bucket count*, not the capturer's *pixel density* — on a narrower
  window the band is over-dense, on wider it's under-dense (buckets wider than a pixel). The stored
  number becomes "resolution as captured" rather than "resolution as seen". The zoom-window refinement
  (D7) already accepts a similar asymmetry for the *viewport* (recipient opens zoomed to the captured
  window, `design.md:528`, `Explore.tsx:584-590`), so this is consistent with existing philosophy —
  but it should be a stated decision, not an accident.
- If the aggregation choice becomes queryable (option 2 in §1), `PlotSnapshotInput`/`PlotSnapshot`
  would need an aggregation field too, or replay loses the envelope semantics — and "fully immutable"
  (`schema.graphqls:130-133`) means no migration path for existing rows (they'd need a default, e.g.
  AVG, keeping old snapshots avg-only).

**Option B — re-derive buckets from the recipient's window on replay.**
- Code change: seed paths stop passing `snap.buckets` (`Explore.tsx:482,581`) and instead measure the
  plot width at seed time (which requires the width-reporting plumbing from §2 to exist *before* the
  first seeded query — the graph doesn't exist yet at seed commit; the measurement would have to come
  from the pane container or a default fallback). The stored `buckets` column becomes advisory (or is
  dropped — but the column is `NOT NULL`, `design.md:389`, and snapshots are immutable, so dropping
  means a migration + requirement amendment).
- Contract: contradicts REQ-ts.plot-link's "the same … resolution" (`requirements.md:81`) and the
  stored-count rationale comments (`schema.resolvers.go:221-223`, `series.go:48-50`); breaks the five
  e2e assertions listed above and the resolver tests; the design doc's "re-queries with exactly that
  triple" (`design.md:724`) and test-plan rows (`docs/test-plan.md:193`) would need rewriting.
- Semantics win: every viewer gets pixel-density-correct downsampling for *their* window — the design's
  actual goal — at the cost of snapshots no longer freezing resolution.

**Hybrid worth noting (inference):** store the count (A) but let the *live* (non-seeded) session
re-derive on every query (width-driven), i.e. snapshots freeze the capturer's resolution while live
browsing adapts. This keeps every stored artifact and requirement intact and confines the width-derivation
to `Explore`'s non-seed `loadSeries` calls — but it means the same snapshot can look different on two
viewports *after* the recipient explores (add/remove/zoom re-queries), which the freedom-check e2e
(`plot-link.spec.ts:365-398`) already tolerates for data but not for resolution.

### Gaps (snapshots)
- No code exists today for any option; the above is mapped from current contracts. Whether Mark's
  "resolution" wording in REQ-ts.plot-link was meant as bit-exact replay or "a reasonable baseline" is
  a product question the cited texts don't settle (the requirement also says the recipient "is free to
  explore", `requirements.md:81`).

---

## 4. Python client

### Takeaway
`Client.series` passes `buckets` through to the wire and parses `timestamps`/`values` as flat epoch-
second/float arrays keyed by channel name; it ignores unknown server fields by design, so an *additive*
schema change (option 1 in §1) leaves it compiling and working untouched — but the public `Series`
model (`values: dict[str, list[float | None]]`) cannot express a min/max envelope without a model
change, and `to_pandas` hardcodes `unit="s"`, so any wire unit change breaks it.

### Cited Findings
- `Client.series(channels, *, buckets: int = 1200, since=None, until=None)`
  (`clients/python/src/redata/client.py:194-201`); client-side clamp to the server's 1..10000 rule
  (`client.py:221-222`, docstring `:208`); auto-range from channels' `ts_min`/`ts_max` with relative
  offset support (`client.py:224-230,245-260`); sends `input: {channelIds, from, to, buckets}`
  (`client.py:232-242`).
- `SERIES_QUERY` selects `channel {...} timestamps values` (`clients/python/src/redata/query.py:116-140`);
  the module docstring states the parsing policy: "Every parse is defensive about the fields the public
  models actually use — **extra server fields are ignored**" (`query.py:4-6`).
- `parse_series` folds per-channel rows into one wide `Series`: timestamps shared (misalignment is a
  server fault error, `query.py:213-219`), duplicate channel names rejected (`query.py:206-211`),
  `values[channel.name] = [None if v is None else float(v) …]` (`query.py:221-223`).
- Public model: `Series.timestamps: list[float]` (epoch seconds, per docstring
  `clients/python/src/redata/models.py:110-121`), `values: dict[str, list[float | None]]`;
  `to_pandas()` does `pd.to_datetime(self.timestamps, unit="s", utc=True)` and one float64 column per
  channel (`models.py:123-135`).
- Unit tests pin the wire shape: default `buckets == 1200`
  (`clients/python/tests/unit/test_query.py:144`), clamps 99999→10000 and 0→1
  (`test_query.py:180-188`), flat `values` lists incl. None gaps (`test_query.py:133,150,172,202-203`).
- User-guide doc: "`series(channels, buckets=1200, since=..., until=...)` — … `buckets` clamps to
  1..10000" (`docs/site/docs/guide/python-client.md:89-90`); user-stories:
  "`client.series(channel(s), from_, to, buckets)`" (`docs/user-stories.md:921`).

### What the design would force (options)
- **Additive envelope fields** (server returns e.g. `valuesMin`/`valuesMax` alongside `values`):
  Python client keeps working (fields ignored, `query.py:4-6`); the public `Series` model simply doesn't
  expose them until a deliberate addition (e.g. `values_min`/`values_max` dicts + pandas columns).
  No breaking change; `unit="s"` survives if timestamps stay epoch-seconds floats.
- **Aggregation parameter**: `Client.series` would grow an `agg=` kwarg (or a second method); the clamp
  and range logic are untouched. Existing callers keep the default.
- **Timestamp unit switch to epoch-ms**: breaks `to_pandas` (`models.py:131`) and every smoke/e2e
  consumer of `timestamps`; also the docstring contract (`models.py:116-117`). Strongly argues for
  keeping epoch-seconds floats (see §1 unit fork).
- **Values-as-tuples**: breaks `parse_series`'s float coercion (`query.py:221-223`) and the wide-frame
  contract (`models.py:123-135`) — a public-model redesign (e.g. long-format or stacked columns).

### Gaps (Python)
- Whether the client should expose the envelope at all in this slice (the assignment's question) —
  the code permits deferral via the ignore-extra-fields policy; no TODO or roadmap note about it exists
  in the client (checked `clients/python/src/redata/` — nothing about min/max).

---

## 5. Docs / contract surface

### Takeaway
The repo's docs policy makes this change docs-mandatory in the same branch: a schema edit forces
`yarn sync-schema` (docs/site) + `yarn codegen` (frontend) with both generated outputs committed
(policy rule 4), behavior changes must update affected docs (rule 3), and the feature isn't "done"
until the user guide covers it (rule 8). The bucket-semantics prose lives in at least six documents
plus the requirements/test-plan/user-stories trio; the schema page itself is generated.

### Cited Findings — the policy
- `docs/site/docs/docs-policy.md`: rule 3 "Docs ship with the change… A behavior change without a docs
  change is incomplete work" (`:17-19`); rule 4 "Changing `redata-server/graph/schemas/schema.graphqls`
  → run `yarn sync-schema` in `docs/site/` … **and** `yarn codegen` in `redata-frontend/`. Commit both
  generated outputs" (`:20-25`); rule 8 "Tested AND documented in the user guide" (`:34-38`).
- The sync machinery exists: `docs/site/package.json:10-12` (`sync-schema`, wired to prestart/prebuild);
  `docs/site/scripts/sync-schema.mjs:4,21`; `docs/site/docs/api/schema.md` header "GENERATED FILE — do
  not edit by hand. Source: redata-server/graph/schemas/schema.graphqls" (`schema.md:3-5`).
- Frontend codegen: "After changing the server schema or these documents, run `bun run codegen`"
  (`redata-frontend/src/api/operations.ts:3-4`); generated types at `src/api/generated/graphql.ts`
  (imported by `timeseries.ts:7`).

### Cited Findings — documents that state today's contract
- `docs/site/docs/api/queries.md:376-397`: the series semantics block — "A bucket is
  `ceil((to − from) / buckets)` seconds wide (minimum 1s) and holds the average of the samples inside
  it. `buckets` defaults to `1200` and **clamps** to `1..10000`"; timestamps "Unix epoch seconds,
  ascending, anchored at the first bucket boundary at or before `from`"; the error strings verbatim;
  examples with `"buckets": 4` (`:359,:413,:439`) and avg-valued responses (`:362-374`). **This is the
  document that most directly contradicts the design** and must be rewritten.
- `docs/site/docs/api/schema.md:92,97,107,146`: generated mirror of the schema comments (SeriesInput,
  PlotSnapshotInput, PlotSnapshot buckets).
- `docs/site/docs/guide/exploring-and-plotting.md:50-51`: "Scroll to zoom; **Reload at this range**
  re-queries the series at the visible window (server-side downsampling, so the shape stays honest at
  any zoom)" — the user-guide sentence the design changes (and, per §2, wheel-zoom itself doesn't
  re-query today; the guide's "Scroll to zoom" + "Reload at this range" pairing is the current UX).
- `docs/site/docs/guide/python-client.md:89-90`: series signature + clamp rule.
- `docs/site/docs/architecture.md:89`: snapshot stores "(channels + range + buckets + zoom window);
  metadata only, never data."
- `docs/site/docs/index.md:33`: status table row — "Plot snapshots — immutable short-code capture
  (definition + range + buckets + zoom window)…" (policy rule 2: status rises only with evidence).
- `docs/user-stories.md`: ":417" (plot seeds "buckets default 1200"), ":556" (snapshot stores buckets),
  ":629" (immutability covers buckets), ":658" (seed replays "the captured buckets"), ":921"
  (client.series signature).
- `docs/requirements.md`: ":81" REQ-ts.plot-link (bucket count in the definition; "resolution" replay),
  ":116" REQ-db.migration-snapshots ("frozen queried range + bucket count"), ":117"
  REQ-api.graphql-snapshots ("no new series wire types" — the constraint option 1 in §1 must respect),
  ":131" REQ-data.ms-precision ("store and query timestamps at millisecond precision; files with µs/ns
  timestamps are accepted and truncated" — the precision floor the design cites; status "implemented").
- `docs/test-plan.md`: ":186" TEST-ts.plot-query enumerates every Go test by name; ":193"
  TEST-ts.plot-link enumerates the e2e contract incl. "request capture asserts the `series` query
  carries the captured channelIds/from/to/buckets"; ":150-151" known-issues rows (Trino scale
  extrapolation; the UTC-pinning history — "smoke asserts *exact* bucket averages"); ":151" also notes
  the smoke's exact-average assertion as evidence.
- `docs/design/plot-link/design.md`: the frozen-triple language throughout (`:120-121`, `:177`,
  `:359-365`, `:486-499`, `:724`) — a design doc, updated per the repo's design-doc convention if the
  slice amends plot-link semantics (the doc's review-history table, `:788`, shows amendments are
  recorded).

### Inferences
- Minimum docs delta for any version of this design: `schema.graphqls` comments (SeriesInput/Series/
  PlotSnapshot*), regenerated `api/schema.md`, rewritten `api/queries.md` series section, the
  exploring-and-plotting guide paragraph, python-client guide (if the signature changes), plus
  requirements/test-plan/user-stories edits if the requirement wording is amended. Rule 8 makes the
  user-guide update part of "done".

---

## 6. Tests: what pins today, what the design needs

### Takeaway
Today's bucketing behavior is pinned at four layers — Go unit tests (bucket math, SQL text, grid
assembly, clamps), Go resolver tests (grid size/values, snapshot buckets default+clamp), frontend unit
tests (the committed triple, seed replay with captured buckets, capture mutation payload), and e2e
request-capture specs (exact `buckets` values on the wire, frozen-triple replay), plus a Python smoke
that asserts *exact average values* and Python unit tests that pin the wire shape. Every layer has
assertions that a ms/min-max design breaks or must extend; the e2e request-capture idiom
(`plot-link.spec.ts:36-59`) is the cheapest place to pin new wire semantics.

### Cited Findings — Go server tests
- `redata-server/internal/series/series_test.go`:
  - `TestBucketSeconds` (`:77-98`) — pins the 1 s floor (cases at `:86-88`).
  - `TestBuildSQLStructure` (`:102-143`) — asserts the SQL contains bucket width 60 and
    `GROUP BY channel_id, bucket` (`:131,:140`); a min/max rewrite changes this text.
  - `TestBuildSQLLiteralSafety` (`:145-173`).
  - `TestAssembleSubSecondRange` (`:175-204`) — the ms-anchor regression (row at +10.2 s in a 10 s-wide
    bucket).
  - `TestAssembleDenseGrid` (`:206-255`) — anchor + `bucketSec`-spaced timestamps (`:234-236`), filled
    vs nil-gap values (`:240-253`), "bucket 9 (all-NULL avg) = %v, want nil" (`:253`) — the all-NULL
    avg→nil semantics is asserted here.
  - `TestAssembleMultipleChannelsInterleaved` (`:257-293`), `TestAssembleRejectsBadRows` (`:295-329`,
    incl. "bucket outside grid" `:319-329`).
  - `TestServiceQueryValidatesInput` (`:331-368`) — error strings; `TestServiceQueryDedupsAndOrders`
    (`:370-395`); `TestServiceQueryPropagatesReaderError` (`:397-411`);
    `TestServiceQueryClampsBuckets` (`:413-435`, asserts clamped SQL contains "bucket width 3600" for
    buckets=0 and "bucket width 1" for huge — i.e. it inspects generated SQL text);
    `TestServiceQueryCastsValues` (`:437+`).
- `redata-server/graph/resolver_test.go`:
  - `fakeSeriesReader` captures the SQL and feeds canned rows (`:784-793`) — the harness for any new
    resolver-level assertion.
  - `TestSeriesResolverHappyPath` (`:1220-1268`) — "10s span, default buckets -> width 1; the grid is
    10 dense points" (`:1258-1261`), value 42 at bucket 0, nil gap at bucket 1 (`:1262-1267`).
  - `TestSeriesStampsRunOncePerDistinctRun` (`:1270+`), `TestSeriesMissingStreamFailsLoud` (`:1336+`),
    `TestSeriesResolverPassesThroughInvalid` (`:1361+`), `TestSeriesResolverUnconfigured` (`:1386+`).
  - Snapshot buckets: default-when-nil (`:1411-1413`), model buckets (`:1431-1432`),
    `TestCreatePlotSnapshotBucketsClamp` (`:1450-1478`, incl. 50000→10000).
- `redata-server/internal/store/snapshot_integration_test.go`: buckets round-trip 1200/10
  (`:80-105,:156-180,:207-222`).
- `redata-server/graph/handler_test.go`: `TestTimeseriesQueriesOverGraphQL` (named in
  `docs/test-plan.md:186`).

### Cited Findings — frontend tests
- `redata-frontend/src/pages/Explore.test.tsx` (157-test vitest layer is repo-wide; this file is the
  big one): capture mutation carries `buckets: 1200` (`:414-423`); seed fixture with `buckets: 300`
  (`:753`) and "seeds the plot from the frozen definition and re-queries with the captured buckets"
  (`:787-816`, `expect(mocks.fetchSeries).toHaveBeenCalledWith(…)` at `:807`); re-apply seed
  (`:852`); seed-failure reset (`:925` area); `fetchSeries` call-count assertions for no-re-query
  paths (`:459,:501,:972,:989,:1012,:1360,:1657,:1673,:1763,:1790`); `fetchSeries` is mocked at the
  module boundary (`:33,:79`) so series *shapes* in unit tests are whatever the mock returns — the
  shape contract is pinned by types + e2e, not by these mocks.
- `redata-frontend/src/components/TimeseriesPlot.test.tsx`: wheel-zoom suite (`:149-227`) and
  recreation-reset suite (`:228+`) run against `FakeDygraph` (`:43`) — they pin wheel behavior
  (deltaMode normalization, span clamp, extent clamp, reset-past-extent) that the design keeps but
  would extend if wheel triggers re-query.
- `redata-frontend/src/api/timeseries.test.ts`: pins `plotRange`, `seriesLabels`, formatters,
  `toRFC3339`, `toPlotChannels` (`:28-208`) — **no buckets assertions** (grep for "buckets" in this
  file returns nothing); `DEFAULT_BUCKETS` itself is untested at unit level.
- `redata-frontend/e2e/timeseries.spec.ts`: "series: zoom re-query at the visible range; chip remove"
  (`:505`) — drag-select zoom (`:550`), "Reload at this range" click (`:568-570`), asserts the zoomed
  query's from/to are strictly inside the full range (`:574-576`), Reset zoom (`:581-582`). It does
  not assert buckets (grep) — the buckets-on-the-wire pins live in plot-link.spec.ts.
- `redata-frontend/e2e/plot-link.spec.ts`: the request-capture idiom (`:36-59` — captures every
  `series(input` GraphQL body); `captured.buckets === 1200` (`:214-218`); replay equality
  (`:294,:334,:386,:398,:559`); frozen triple incl. buckets (`:521`); zoom-window capture
  (`:415-521`, bucket-boundary alignment note at `:579`).
- `redata-frontend/e2e/accessibility.spec.ts` + axe scans (per `docs/test-plan.md:193`) — band
  rendering must not break a11y scans (canvas-only changes are usually invisible to axe, but the
  readout panel is DOM).

### Cited Findings — Python tests
- `clients/python/tests/unit/test_query.py`: default buckets 1200 (`:144`), clamp high/low
  (`:180-188`), flat values with None (`:133,:150,:172`), multi-channel shared grid (`:202-203`).
- `scripts/smoke_timeseries.py`: the exact-average smoke — 600 s span, 10 buckets → 60 s width,
  "bucket k … averages 60k + 29.5", constant-residue channel "every bucket holds each residue 6x ->
  24.5" (`:95-98`), asserts `values == expected` (`:111-118`), all-null channel → all None (`:124`),
  snapshot buckets round-trip (`:141-165`, `assert got["buckets"] == inp["buckets"]` at `:165`).
  `docs/test-plan.md:151` names this smoke as the UTC-pinning evidence. **Exact-average assertions
  break under any aggregation change** — min/max buckets have different (widened) values; the smoke
  would need envelope-aware expected values or a separate envelope case.

### New test surfaces the design would need (inferences from the cited gaps)
- Go: `BucketMilliseconds` (or renamed) unit tests replacing the 1 s-floor cases; `BuildSQL` text tests
  for the ms bucket expression + min/max/avg aggregates (the existing structure test is the template,
  `series_test.go:102-143`); `Assemble` ms-grid tests (anchor/count/placement at sub-second widths —
  `TestAssembleSubSecondRange` is the template); row-width/aggregate-type rejection tests
  (`TestAssembleRejectsBadRows` template); resolver tests for the new `Series` fields (or agg param);
  snapshot tests if the aggregation choice is stored.
- Frontend unit: width→buckets derivation (needs a ResizeObserver-driving test idiom; the current
  stub is a no-op, `setupTests.ts:26-31`); row construction for `[min, mid, max]` cells; readout
  formatting with tuples; `hasData` with tuples; the no-recreation-on-resize property (width must not
  enter the creation-effect deps, `TimeseriesPlot.tsx:341`).
- E2e: request-capture assertions for pixel-derived buckets (the `plot-link.spec.ts:36-59` idiom
  transfers directly); band-rendering verification is canvas-only — realistically asserted via query
  parameters + a visual/manual pass, consistent with how the repo has verified dygraphs visuals
  (demo-pass comments throughout `TimeseriesPlot.tsx`).
- Python/smoke: envelope-aware smoke expectations (the exact-average block, `smoke_timeseries.py:95-124`,
  must be reworked); unit tests if the client exposes min/max.

---

## Cross-cutting observations for the designer (inferences)

1. **The slice is smaller than it looks on the server, larger on the contract.** `internal/series` is
   one file; the changes are localized (floor, SQL expression, grid math, Result fields). The cost is
   in the wire contract's three consumers and the docs/requirements/e2e surface that pins it (§5, §6).
2. **Two independent forks compound**: aggregation shape (additive fields vs agg param vs values
   change) × timestamp unit (keep epoch-seconds floats vs switch to ms). Keeping epoch-seconds floats
   is strongly favored by the code (every consumer multiplies/parses seconds; the grid is already
   ms-anchored in float seconds, `series.go:217-218`). The aggregation fork decides whether Python and
   e2e break or merely grow.
3. **The snapshot fork is a requirements question, not a code question**: stored-count replay is what
   every layer implements and asserts today (§3); re-derivation is what pixel-density semantics
   actually want for recipients. The hybrid (store for replay fidelity, derive for live queries) is
   the option that touches the fewest pinned contracts.
4. **Wheel-zoom is local today** (`TimeseriesPlot.tsx:284-318`); "zoom beats the 1 s floor" only
   becomes true if either the explicit Reload button's query changes resolution (cheap, keeps the
   one-op-at-a-time guard) or wheel events gain a debounced re-query path (new plumbing + guard
   interaction, `Explore.tsx:659,920`).
5. **dygraphs already has the band primitive** (`customBars`, §2) — the rendering work is data-shape
   plumbing (rows, readout, hasData), not a new chart library or custom canvas renderer. The friction
   point is keeping width measurement out of the graph-creation effect's deps
   (`TimeseriesPlot.tsx:341`).
