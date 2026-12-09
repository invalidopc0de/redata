# Timestamp Precision — µs End-to-End, Channel Stats, and the Nanosecond Path (timestamp-precision) — Critical Design Review

> **Record** (drafted 2026-12-09; review outcomes and decisions are appended
> on review day — the record survives as of that day). Living design:
> [`design.md`](design.md); decision form + staging verification: commit
> `44fee04`; spike evidence:
> [`research/Timestamp precision spike.md`](research/Timestamp%20precision%20spike.md);
> traceability matrix: [`docs/test-plan.md`](../../test-plan.md) (REQ-ts.channel-stats,
> REQ-data.us-precision rows).

Date: 2026-12-09 (held twice — the map-zoom contract, then the settle
tuning; **passed** same day)
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ `f03b6b4` (PDR approved as written, Mark,
2026-12-09) as realized on `feature/timestamp-precision` (29 commits at
pass, base `4f217e7` on develop)

## Requirements since the PDR baseline

No requirement or story **text** changed since the PDR passed (2026-12-09,
"approved as written"). One implementation deviation was recorded during the
build — **D1: legacy `timestamp(3)` run tables PRESERVE µs on new ingests**
(probe-verified, better than the design assumed; full record in design.md's
"Implementation deviations" appendix). Phase 2 (nanoseconds, D10) is
deliberately untouched by this slice: shape locked (C1 dual — µs `ts` floor +
reserved `ts_ns` BIGINT ticks; v3 native as the final migration), its own
slice after this one ships.

## Presented

*(walked with Mark across the 2026-12-09 rounds recorded below)*

1. **What was built and how it maps to the requirements.**

   - **REQ-data.us-precision** (µs end-to-end, additive-only):
     - *Ingest*: the client converts datetimes to exact integer epoch µs
       (`to_epoch_us`, timedelta integer arithmetic — the float epoch-seconds
       path lands on a ~238 ns grid and carries representation noise) and
       writes `pa.timestamp("us")` Parquet; the server's staging declaration
       and run-table DDL become `timestamp(6)`, locked step with
       `hive.timestamp-precision=MICROSECONDS` in the Trino staging catalog
       (commit `7dcf778`; the pair fails loud in both directions — verified
       in the spike and re-verified live during this slice's deploy).
     - *Query wire*: `Series.timestampsUs` — the same bucket axis as exact
       integer epoch microseconds; the epoch-seconds `timestamps` field is
       unchanged (commit `93d0415`). Float carries integers < 2⁵³ exactly
       (to year 2255); the two fields never disagree.
     - *Bucketing*: `BucketMicroseconds` floors at 1 µs; the bucket
       expression extends the verified ms pattern by the same scale (×10⁶),
       worst-case boundary error ~0.244 µs — below the 0.5 µs flip
       threshold; the grid anchors on integer epoch microseconds.
     - *Catalog bounds*: `tsMin`/`tsMax` (channels and snapshot channels)
       render at stored precision — fixed six fractional digits
       (`store.TsBoundLayout`); the parse side still accepts any
       fraction-less string, so older payloads keep parsing (commit
       `d33dfe8`). Plot-snapshot replay boundaries deliberately keep the
       millisecond echo (they are re-query parameters; the frontend sends
       ms-precision strings and the echo stays byte-identical).
     - *Client*: `Series.timestamps_us` (None when the server predates the
       field — graceful degradation), `to_pandas()` builds its UTC `ts`
       column from the exact axis when present (commit `737a87e`).
   - **REQ-ts.channel-stats** (sampled catalog statistics):
     - `internal/stats` computes, per channel, from a bounded sample (8
       evenly-spaced windows × up to 10k rows): the inverse mean inter-sample
       interval (`sampleRateHz`), the interval distribution's mean and
       standard deviation (ddof=1, within-window only — a window seam never
       injects a spurious gap), and quantization-step detection (top-64
       mode-bin candidates by support, winner by explain-score; null for
       continuous/noisy values, <16 unique levels, or score < 0.9).
     - Computed **lazily on the first read after a data change** and cached
       in the catalog row under the key (row count, ts max): a repeat read
       is free, a re-ingest that moves either invalidates. Concurrent readers
       coalesce (singleflight). Null means *not computed or unsupported* —
       never a guess (single sample → no deltas; no time range → nothing;
       metadata-only server → nulls, not failures).
     - Surface: four additive nullable `RunChannel` fields resolved through
       gqlgen's field-level resolver binding (commit `d33dfe8`).
   - **Docs**: test-plan rows moved to implemented checks; docs site (series
     wire, runChannels stats, timestamps convention, architecture, guides,
     status table) and `docs/design/INDEX.md` updated; `schema.md`
     regenerated (commit `f03b6b4`).

2. **Verification** — every gate green on HEAD, evidence in the addendum
   below: Go unit + store integration (real Postgres, migration 00007),
   client pytest 77/77, frontend e2e 32/32, campaign-scale stress benchmark
   PASS, and a live synthetic verification of the exact things the
   requirements name (µs ingest exactness through the real pipeline, stats
   on a 1 kHz channel and a known-step comb, `timestampsUs` exactness,
   sub-millisecond buckets).

3. **Judgment calls recorded for the record** (none deviates from the
   approved design):
   - **D1 deviation** (design.md appendix): legacy run tables preserve µs on
     new ingests — Iceberg v2 timestamp storage is µs-native and the
     implicit INSERT coercion preserves (an explicit cast is what rounds).
     Flagged for the CDR per the review plan. Risk note recorded: if a
     future engine rounds instead, the degradation is the old ms-floor
     behavior, not corruption.
   - **gqlgen mechanics** (v0.17.64): no type-level `resolver:` binding key
     exists, and a `model:` binding pointing at the auto-generated model
     package is circular (gqlgen unlinks `models_gen.go` before resolving
     bindings) — so the stats fields bind field-level (`resolver: true`),
     which generates a `RunChannelResolver` interface for exactly those
     fields; every other RunChannel field stays model-backed. The resolver
     implementations live in `schema.resolvers.go` (gqlgen's stub-merge
     convention); the shared helper lives in `graph/stats.go` because gqlgen
     quarantines helpers defined in the resolvers file.
   - **Wire shape of `timestampsUs`**: it rides GraphQL `Float`; gqlgen's
     Float encoding may render large integers in exponent notation
     (`1.796817601e+15`). A JSON number's notation is not its value: every
     JSON parser yields the same exact float64 for integers < 2⁵³, and the
     client normalizes with `int()`. No precision is carried by the format.
   - **Deploy operations note**: a running Trino does not pick up
     `hive.timestamp-precision` changes without a restart (or catalog
     reload). During this slice's deploy the first ingest against the
     not-yet-restarted engine failed loud — "Incorrect timestamp precision
     for timestamp(6); the configured precision is MILLISECONDS" — the
     lockstep enforced by the engine itself, exactly as designed. Operators
     changing the property must restart Trino in the same change.

## Review register (Phase 5)

Independent review (subagent, whole-feature range `4f217e7`..HEAD at review
time) returned **no blockers**: one major, five minors, two nits, three gaps.
Dispositions and fixes, all on `feature/timestamp-precision`:

| ID | Sev | Finding | Disposition | Commit |
| -- | --- | ------- | ----------- | ------ |
| CR-1-1 | major | `k8s/trino.yaml` staging ConfigMap never got `hive.timestamp-precision=MICROSECONDS` — skaffold would run the new server against a MILLISECONDS engine and fail every ingest at staging CREATE TABLE (the same lockstep failure observed live on compose) | Fixed: property + why-comment added, mirroring `deploy/trino`; YAML-validated | `f2e49eb` |
| CR-1-2 | minor | ns Parquet file under the µs config unverified (accepted? rounded? truncated? rejected?) | Probed live 2026-12-09: **accepted**, ns digits dropped by **truncation** (`…123456789 ns` → `…123456 µs`, floor not round); job COMPLETE, catalog + wire agree. Recorded as a Phase 2 obligation (gate ns columns or make the truncation an explicit contract) in design.md risk 5 and the Actions below | this record |
| CR-1-3 | minor | singleflight captures the first caller's context: a disconnecting reader cancels the shared flight and fails every coalesced waiter | Fixed: flight body runs on `context.WithoutCancel(ctx)` (values kept, cancellation dropped; the Trino client's HTTP timeout bounds the hang); regression test cancels the first reader mid-flight | `e274e57` |
| CR-1-4 | minor | four per-field stats resolvers fan out per channel read (4 resolver calls where one compute would do) | Accepted for this slice: `Ensure` caches under the (row count, ts max) key, so calls 2-4 of a read hit the cached row and concurrent computes coalesce (singleflight, CR-1-3 fix). A batched/DataLoader pass belongs to the plot-UX consumer slice, which reads stats across a whole tree — recorded as an Action | accepted |
| CR-1-5 | minor | docs channels example shows a stats state that cannot occur (null rate + null deltas + 0.001 quantization step) | Fixed: example becomes the real burst shape (10⁶ samples on one timestamp: zero deltas, null rate, null step); field notes and schema doc name the zero-mean-interval case | `f391ecd` |
| CR-1-6 | minor | `docs/requirements.md` rows for REQ-ts.channel-stats / REQ-data.us-precision still "proposed (not started)" while the code ships | Fixed: rows flipped to implemented (CDR pending review); changelog entry added with the deviation pointer | `7be3956` |
| CR-1-7 | nit | `quoteIdent` triplicated (ingest, series, stats) with identical bodies | Fixed: exported `trino.QuoteIdent` next to `SQLLiteral`; three packages call it; the pinning test moved with it | `e5d167f` |
| CR-1-8 | nit | docs example writes `timestampsUs` as plain integers; the wire may render exponent notation | Fixed: the field note now names the notation and that a JSON number's format is not its value (client normalizes with an integer conversion) | this record |

Gaps: (1) the ns probe/deferral — resolved by the probe above; (2) stats-in-
tree/inspector e2e — deferred to the plot-UX consumer slice (Action); (3)
design.md test-strategy staleness — fixed in this record's commit: the
legacy-round bullet now states the D1-verified preserve behavior, the planned
rows read implemented, and the e2e bullet carries the deferral.

**Post-review slice additions** (found in Mark's live testing of `pf07-us`,
not review findings; both tested, e2e re-run green after):

- `3806262` — the drawPoints gate computed the grid step by subtracting two
  float64 epoch **seconds** at ~1.8e9 magnitudes: ~0.24 µs of cancellation
  noise flipped the comparison exactly at bucket width == sample interval,
  withholding dots at the boundary depth on exact µs data. The gate now
  reads the exact integer `timestampsUs` axis (the series query selects it;
  frontend codegen is no longer a no-op), falling back to seconds when the
  field is absent.
- `1508714` — the cursor snapped to the nearest **bucket** of the query grid;
  at dot depth most buckets are empty, so the hairline floated between the
  drawn dots (measured live: 7 px off at a 10 ms window). The setCursor hook
  now remaps the snapped bucket to the nearest row holding a value.

Gate outcome on the final HEAD: Go unit + vet + gofmt green; store
integration green (real Postgres, migration 00007); client pytest 77/77
(unchanged since); frontend vitest 172/172 and e2e 32/32 (re-run after both
post-review fixes, stack rebuilt); docs site build clean.

### Post-CDR addition: map-zoom amendment A1 (2026-12-09)

Mark's CDR answer was **Hold — changes needed**: the map-like zoom contract
lands on this branch before its merge, amending plot-resolution's Fork D /
D7 — a settled zoom gesture re-queries at pixel density, Reset zoom returns
to the full-run overview, and "Reload at this range" stays as the explicit
override.

Frontend-only implementation on `feature/timestamp-precision`:
`TimeseriesPlot` reports the settled visible window (500 ms debounce after
wheel notches / pointerup / pointercancel, one report per gesture);
`Explore`'s settle handler re-queries when the window escapes the queried
range or needs a bucket width more than 2% finer than the committed one
(the deadband), committing only on success (the old series stays on screen)
and skipping — not queueing — while a plot operation is in flight; "Reset
zoom" re-queries at the union of the channels' catalog bounds
(`fullRunBounds`). Recorded in the plot-resolution design (Implementation
deviations item 5; Fork D / D7 pointers), requirements (REQ-ts.plot-link
reset clause + changelog row), user stories (US-ts.series,
US-ts.plot-resolution), and both user guides.

Tests: the Vitest map-zoom block (auto re-query after a gesture, deadband
pin, settle reports on fake timers, `fullRunBounds`) — frontend vitest
178/178; the two e2e zoom pins reworked for the new semantics: the manual
"Reload at this range" commit step gives way to waiting for the settle
re-query, the `zoomFrom`/`zoomTo` wire pin rides the sub-deadband wheel
path (the live path that leaves the visible window strictly inside the
queried range), and the Reset-zoom parity pins the full-run overview.
Gates re-run on the final HEAD: frontend e2e 32/32 (48.3 s, stack rebuilt);
docs site build clean. Go and client gates unchanged — A1 touches no
server code.

Re-presentation round (2026-12-09): Mark held again — the feature was
"looking much better", with two tuning asks: wait about a second after a
zoom gesture before querying, and fetch/reload in the background without
interrupting the zoom. The first is applied — `ZOOM_SETTLE_MS` raised
from 250 ms: a continuous zoom sequence, natural notch pauses included,
settles into one report, and the re-query lands after the gesture instead
of replacing the lens mid-zoom (the 250 ms period fired between notches,
so the landing rebuilt the plot under an active gesture). Mark then
tuned the quiet period down to 500 ms — the shipped value. The second was
already the design and needs no service worker: the fetch is an async
urql call — nothing runs on the main thread while the network is in
flight — the old series stays on screen until the new one lands, and the
wheel/drag gestures stay live during the load; a service worker would add
cache staleness for live telemetry with no gain. The one remaining
interruption is deliberate-pause territory: a pause longer than the
debounce followed by further zooming can still land mid-gesture (the
rebuild snaps the lens to the queried range); the next settle re-reports
the window, so it converges. Gates re-run after the tuning: frontend
vitest 178/178; frontend e2e 32/32 (stack rebuilt); docs site build
clean.

Field-report round (2026-12-09): Mark reported two bugs from live use —
"zooming out seems to be broken - also once you zoom in far enough, the
data points aren't connect anymore". Both are consequences of A1's
re-query committing narrow windows, and both are fixed frontend-only:

1. **Zoom-out trap.** The wheel handler clamped the lens to the
   committed series' extent. Once a settle re-query committed a narrow
   window as the queried range, the committed extent WAS the window:
   zoom-out could never escape it, and no re-query would ever see a
   wider window to rescue with. The lens ceiling is now the full-run
   bounds (`fullRunBounds`, the same union Reset zoom targets), unioned
   with the data extent defensively. Zoom-out past the committed data
   escapes the queried range → the settle re-query widens it → repeated
   notches widen iteratively; zooming all the way out lands on exactly
   the Reset-zoom overview.

2. **Trace fragmentation at depth.** Buckets are sized to the plot's
   pixel width; once the visible window is narrower than pixel-width ×
   sample interval, the grid is finer than the samples and the empty
   buckets between real ones (the server's dense grid carries nulls;
   the plot draws no span gaps) cut lines into disconnected dots. Fix:
   a **density floor** — every live query's bucket count is capped at
   floor(span ÷ finest sample interval, min 1), the interval estimated
   from the catalog rows the same way the dots gate derives it (the gate
   now shares the helper). The deadband went floor-aware in the same
   stroke: the required width never counts finer than the sample
   interval, so a saturated plot stops burning queries on zoom-ins that
   cannot add resolution. The floor uses the FINEST interval among the
   plotted channels — the fastest channel keeps pixel-density zoom on a
   shared grid. Trade-off, stated plainly: a slower channel on the same
   fine grid still fragments; a coarsest floor would kill the deeper
   re-query on mixed plots instead.

Tests: six new unit pins for the floor helpers (`sampleIntervalMs`,
`finestSampleIntervalMs`, `densityCappedBuckets`), the trap pin (one
zoom-out notch past a narrow committed series escapes; more notches land
on the full-run bounds exactly), and two Explore pins — a saturated
1 Hz plot burns no query on five zoom-in notches, and a committed deep
window escapes on zoom-out and re-queries wider. The fixture thrust
channel now carries 6000 samples (~100 ms) so the deeper-re-query path
stays exercised; the density-floor pins use the 1 Hz shape. E2e pins
moved to the paths the floor shapes: the drag-zoom settle now pins
suppression on the 1 Hz fixture (saturation), the escape path is pinned
via "Reload at this range" → wheel-out past the committed edges →
auto re-query, and the bucket pins moved to the capped counts.

Gates re-run on the final HEAD: frontend vitest 187/187; frontend e2e
32/32 (stack rebuilt); `bun run build` + eslint clean; docs site build
clean. Go and client gates unchanged — no server code touched.

Follow-up polish (2026-12-09, after the fix round): Mark asked whether
the plot could "fill in" data while zooming the way map tiles do,
instead of redrawing. The redraw feel was the commit landing — the
creation effect carried `series` in its deps, so every re-query destroyed
and rebuilt the uPlot. A same-layout commit now swaps the data IN PLACE
(`u.setData()`, the update API the maintainer prescribes): canvas,
cursor, listeners, and axes survive; x re-ranges over the new grid and
the pinned y frame is re-seeded. The setCursor hook and the wheel
handler read the live grid through a published ref (closures captured at
creation would go stale under a swap), and the dots gate became a
function reading a ref at draw time (uPlot's `setSeries` only handles
show/focus). Layout changes (chip add/remove) and seeded zoom-window
commits still recreate — the window rides creation. Unit pins: the
in-place swap (same instance, no destroy, data + extent swap), recreate
on layout change, recreate on seeded window, dots-gate flip on the same
instance; e2e pins the canvas surviving a commit via a marker attribute.
Gates: frontend vitest 191/191; frontend e2e 32/32 (stack rebuilt);
`bun run build` + eslint clean; docs site build clean.

Second follow-up the same day: Mark, zoomed deep with the envelope gone
("no min/max bounds"), asked that the data points be ENABLED there. The
D5-amendment gate compares the grid step against the catalog's AVERAGE
sample interval — it misses irregularly sampled and ms-fused data, whose
envelope converges (min == max, the band has no width) long before the
step drops under the average: the dots stayed dark exactly in the regime
being pointed at. The avg line now carries uPlot 1.6.32's `points.filter`
(verified in the bundled source: the draw loop passes the gate's verdict,
and the default path builder honors the returned indices, skipping
nulls): converged buckets draw dots even with the gate off, intersected
with the visible range; gate on, every visible point draws as before.
The flags ride a published ref, so in-place swaps re-point them; the band
edges keep `show: false` and no filter. Unit pins: a converged grid draws
with the gate off, a mixed grid narrows to converged buckets only
(visible-range intersection included), gate on steps the filter aside, an
in-place swap re-points the filter, band edges never filter dots in.
Gates: frontend vitest 196/196; frontend e2e 32/32 (stack rebuilt);
`bun run build` + eslint clean; docs site build clean.

## Decisions (CDR form)

**Verdict:** **Approved** (2026-12-09, Mark Saunders — sign-off in chat:
"I'll pass the CDR now on these features"). The slice meets its design and
requirements; review and verification are complete (register above; frozen
evidence: addendum below). Three rounds on 2026-12-09: held for the map-zoom
contract (A1 — settled before the merge), held for the settle tuning (the
500 ms value), passed after the field-report round and the two rendering
follow-ups (the in-place series swap, the envelope-converged dots —
`design/plot-resolution/design.md` items 7-8; neither changes requirement
semantics). Statuses flipped at sign-off: design INDEX row,
REQ-ts.channel-stats, REQ-data.us-precision → implemented. Phase 2
(REQ-data.ns-precision) is untouched by this verdict: shape locked (C1
dual), its own slice, not started. Carried forward as Actions, not
conditions: the ns-handling decision (Action 1) and the plot-UX consumer
slice (Action 2). Merge: fast-forward `feature/timestamp-precision` →
`develop` on this record; `master` waits for the release.

## Actions

1. **Phase 2 (REQ-data.ns-precision)**: decide how ns Parquet columns are
   handled once native ns storage lands — gate them until then, or make the
   µs-config truncation (floor) an explicit documented contract. Silent loss
   is not acceptable (CR-1-2 probe, 2026-12-09).
2. **Plot-UX consumer slice**: batched stats reads for tree/inspector
   consumers (DataLoader or one resolver per query — CR-1-4) and the
   stats-in-tree/inspector e2e deferred from this slice's test strategy.

## Verification addendum

All results below are from 2026-12-09 on the feature branch HEAD, against
the live dev stack (compose: redata server + Trino 484 + Postgres 14 +
SeaweedFS) unless noted.

### Automated gates

| Gate | Command | Result |
| ---- | ------- | ------ |
| Go unit | `cd redata-server && go test ./...` | green (all packages) |
| Go vet + gofmt | `go vet ./...`; `gofmt -l` (non-vendor) | clean |
| Store integration (real Postgres) | `REDATA_TEST_POSTGRES_URL='postgres://redata:redata@localhost:55432/redata_test?sslmode=disable' go test ./internal/store/ -count=1` | green, including `TestTsChannelUpdateStats` (migration 00007 applied cleanly: seven nullable columns + Down) |
| Client unit | `clients/python/.venv/bin/python -m pytest tests/unit -q` | 77/77 passed |
| Frontend e2e | `cd redata-frontend && REDATA_E2E_BASE_URL=http://localhost:8080 bun run test:e2e` | 32/32 passed (48.4s) |
| Stress benchmark | `clients/python/.venv/bin/python clients/python/benchmarks/stress_test.py --url http://localhost:8080` | PASS — 50 streams × 20 channels (1000 channels), 50k rows / 1M values, all jobs COMPLETE, row counts exact, dedup re-upload verified (182.1s settle) |
| Docs site build | `cd docs/site && yarn build` | success (broken-links throw) |
| Frontend codegen | `cd redata-frontend && bun run codegen` | no-op, as expected (no operation selects the new fields yet) |

### Live synthetic verification (the requirements' named behaviors)

A 2000-row chunk through the real client → upload → Trino → Iceberg →
GraphQL path, stamped on a grid anchored at a `.123456`-second offset:

- **µs ingest exactness**: catalog `tsMin` renders
  `2026-12-09T12:00:00.123456Z` and `tsMax`
  `2026-12-09T12:00:02.122456Z` on both channels — the microsecond
  fraction survived client conversion, the staging read, the Iceberg v2
  table, and the catalog round trip, rendered at the D6 six-digit layout.
- **Stats, 1 kHz channel** (exact 1000 µs intervals): `sampleRateHz` =
  1000, `deltaMeanNs` = 1000000.0, `deltaStddevNs` = 0,
  `quantizationStep` = null (continuous values — no comb, correctly not a
  guess).
- **Stats, known-step comb** (32 levels at 0.03125): `quantizationStep` =
  0.03125 exactly.
- **Cache**: a second read returns identical values (cache-key hit; no
  recompute).
- **`timestampsUs` + sub-ms buckets**: a 4 ms window at 8 buckets returns
  a 9-point grid, 500 µs wide, anchored on integer microseconds
  (`…1796817601000000` stepping by exactly 500), `timestampsUs` all exact
  integers agreeing with `timestamps × 10⁶` within 1, and 4/9 buckets
  populated (1 kHz data on 500 µs buckets — alternating, as it must be).
- The verification run was deleted afterward (stack left clean).

### Deploy (lockstep, observed)

`docker compose up -d --build redata` (new server image; migration 00007
applied at startup — the seven columns confirmed on the live catalog), then
`docker compose restart trino` to load `hive.timestamp-precision=MICROSECONDS`
(the running engine had the old property). Before the restart, an ingest
attempt failed loud with the engine's precision-mismatch error — the DDL ↔
connector lockstep enforced by Trino itself, in the field.
