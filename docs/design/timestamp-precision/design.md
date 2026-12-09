# Timestamp Precision: µs End-to-End, Channel Stats, and the Nanosecond Path (timestamp-precision) — Design Proposal

**Status:** PDR approved (Mark, 2026-12-09, "approved as written") — locks additive-only
µs wire (`timestampsUs`), legacy runs keep the ms floor, stats field names
(`sampleRateHz`/`deltaMeanNs`/`deltaStddevNs`/`quantizationStep`), and the Phase 1
(D1–D9) / Phase 2 (D10) split. Implementation complete on `feature/timestamp-precision`
(commits `7dcf778`…`737a87e`); verification record: `cdr.md`.
**Branch:** `feature/timestamp-precision`
**Evidence base:** `research/Timestamp precision spike.md` (every engine/wire claim below
was verified there — in-repo citations, Trino 484 docs at tag, GitHub states, and live
probes on the running stack; transcripts in the spike's §10).
**Relates:** REQ-data.ms-precision (the floor this builds on; old runs keep it),
REQ-ts.plot-resolution (additive-wire precedent; its "1 ms storage-precision floor"
becomes "the stored-precision floor" — µs for new runs, ms for legacy).

---

## Problem

The millisecond ceiling (REQ-data.ms-precision — scoped when "telemetry ≤1 kHz made
µs/ns pointless") is enforced at four points: the client's float-seconds→ms conversion,
the staging/run-table `timestamp(3)` DDL, the ms bucket floor, and the RFC3339-seconds
catalog render. Meanwhile:

- **ns is a real problem** (Mark, 2026-12-09) — instrument-grade/FPGA sources and
  calibration workflows need timing below µs, and it needs a solution, not a watchlist
  entry.
- **The plot-UX direction** (server-side sample-gap detection with a per-channel rate
  rule, step rendering for quantized channels, paired cursors) consumes exactly what the
  catalog doesn't expose yet: robust per-channel rate, quantization verdicts, and
  sub-second time bounds.
- The plot-resolution CDR carried the catalog `tsMin`/`tsMax` second-truncation forward
  into this slice.

Mark's decisions (2026-12-09, decision form) fix the ns shape: ns data is consumed
**via reData's API/clients**, and ns channels are **plotted at ns**. His clarifying
question — "store timestamps as ms + ns offset and hide the implementation detail
behind the API?" — is answered by D10: **not an offset; two absolute representations**
(µs `ts` + exact ns ticks), hidden from API clients, exposed to the lakehouse.

## Requirements (see `docs/user-stories.md` and `docs/requirements.md`)

- **REQ-ts.channel-stats** (proposed, P1) — catalog per-channel statistics: robust
  sampling-rate estimate, quantization detection, µs-precision bounds.
- **REQ-data.us-precision** (proposed, P1) — µs end-to-end: ingest, storage, query wire,
  bucketing, catalog bounds; additive wire; old runs keep the ms floor.
- **REQ-data.ns-precision** (proposed, P2, shape decided) — ns-capture channels:
  split {seconds, nanos} wire, dual µs-ts + ticks storage, plotted at ns; final form
  Iceberg v3 native.

## Existing context

The precision chain, layer by layer (full table with file:line in spike §3): client
`parquet.py:39,116` (float→ms, `timestamp("ms")`) → hive staging declaring `ts
timestamp(3)` (`pipeline.go:230-242,589`) → run-table DDL `timestamp(3)`
(`pipeline.go:393,571`) → unit-aware footer stats decode (`parquet.go:393-440`) →
Postgres µs-capable `ts_min`/`ts_max` (`timeseries.go:15-81`) → **RFC3339-seconds
render** (`convert.go:130-132,294-296`; `snapshot.go:163-168`) → epoch-seconds float
query wire (`schema.graphqls:117`; `models.py:116-131`) → ms-anchored double bucket
expression with a 1 ms floor (`series.go:176-215`).

Below the render layer, µs-capable machinery already exists: Postgres columns are µs,
stats decode is unit-aware, Iceberg v2 `timestamp` *is* µs, and bucket literals already
carry six fractional digits.

## Prior art

- The timeseries-ingest spike's "precision quirk" (the original ms-floor rationale).
- plot-resolution's ms bucket expression — spike-verified live on Trino 484; this design
  extends the same pattern to µs and live-verifies it the same way.
- The reserved-column infrastructure (`msg_id`/`stream_id`: discovery, both-or-neither
  rules, MERGE column lists) — D10's `ts_ns` generalizes it.

## Spike verification (2026-12-09, live — transcripts in the spike's §10)

| Verified fact | Consequence |
| --- | --- |
| v2 `timestamp(6)` Iceberg tables store true µs; v3 `timestamp(9)` + `format_version=3` stores and compares true ns (experimental in 484) | µs needs no new engine tech; ns has a verified end-state |
| No exact sub-ms epoch arithmetic in 484 SQL (`date_diff`/`extract` reject µs/ns; `to_unixtime` is double; `date_diff('millisecond')` is the only exact unit) | µs bucketing extends the double expression with a quantified budget; ns bucketing must ride integer ticks |
| Trino REST JSON renders raw `timestamp` columns **ms-truncated**; varchar casts and computed values carry full precision | sub-ms query paths compute in SQL; never read raw ts over REST assuming precision (trino-go-client speaks the same protocol) |
| float64 epoch seconds: 238.4 ns grid; exact-µs recovery provable but only "by analysis"; every delta carries ±0.119 µs noise | the µs query wire must be integer epoch-µs (exact to 2255); epoch-ns as a JSON number is impossible (2⁵³ ≈ 104 days) |
| `hive.timestamp-precision` (default MILLISECONDS) gates both external-table declarations and read rounding; µs files read **rounded** to ms today; `timestamp(6)` declarations rejected at default; `MICROSECONDS` + uniform `timestamp(6)` declaration reads µs intact **and** widens ms losslessly; `timestamp(3)` declarations rejected at MICROSECONDS | the config property and the pipeline DDL are a **lockstep pair** (D2); one staging declaration serves every file precision |

## Options considered

### Fork A — ns storage shape

- **A. Iceberg v3 native `timestamp_ns`** — verified working on 484 (storage + ns
  comparison), but experimental (deletion vectors, no `add_files`, no encrypted writes),
  MERGE dedup on v3 unverified, and lakehouse readers' v3 support is immature.
- **B. BIGINT ticks only** — exact and engine-agnostic, but loses timestamp semantics
  for SQL, and 484 has no exact ticks→timestamp conversion.
- **C. Dual: µs `ts` + ticks** — C1 sibling column / C2 ticks-as-value-channel. Every
  existing path keeps working on `ts`; ticks are the exact integer surface.
- **D. Defer** — rejected as terminal (Mark).

**Decided: C1 dual** (Mark's decisions: API/client consumption + plotted-at-ns both
require the timestamp column to stay first-class *and* an exact arithmetic surface).
**A is the final form**, migrated via `ALTER TABLE SET PROPERTIES format_version = 3`
when v3 exits experimental and readers catch up; ticks survive the migration as the
arithmetic surface either way (exact ns epoch math is missing until #6819 regardless).

### Fork B — ns ingest transport

- **(i) `timestamp("ns")` Parquet + `hive.timestamp-precision=NANOSECONDS`** — puts ns
  types through the staging layer; NANOSECONDS read behavior unverified; the run table
  would need `timestamp(9)` or a ticks derivation in SQL (no exact conversion exists).
- **(ii) Reserved `ts_ns` BIGINT + `timestamp("us")` ts** — the client derives both from
  its exact source; Hive reads BIGINT natively; **no ns types anywhere in the pipeline**;
  the verified µs staging config suffices.

**Decided: (ii)** — the reserved-column infrastructure (`msg_id`/`stream_id`) already
proves the pattern (discovery, both-or-neither, MERGE column lists). Raw third-party ns
Parquet without a ticks column degrades to µs under the µs config — the same
accept-and-round behavior as today's ns→ms — a documented v1 limitation, not an error.

### Fork C — µs query wire

- **(i) Additive `timestampsUs: [Float!]!`** — exact integer epoch-µs (JSON numbers
  < 2⁵³ are exact in every parser); the epoch-seconds `timestamps` field untouched.
- **(ii) Re-base `timestamps` to µs** — breaking for every existing client.
- **(iii) RFC3339Nano strings** — unambiguous but heavy, and slower to parse; the
  bucket axis needs numeric arithmetic client-side (dygraphs).

**Decided: (i)** — the plot-resolution additive-wire precedent; (iii)'s exactness is
already covered where strings live (catalog `tsMin`/`tsMax`).

### Fork D — stats compute timing

- **(i) Ingest-complete hook** — stats ready before anyone looks, but computes for
  channels nobody queries and needs a pipeline hook + staleness handling on evolution.
- **(ii) Lazy on-demand + self-invalidating cache** — first stats read pays a bounded
  sampled query; persistence keyed on `(row_count, ts_max)` invalidates itself when new
  data lands (both columns already exist and change on every ingest).

**Decided: (ii)** — no pipeline coupling, no staleness bugs; the sampled query is
bounded (D7) so first-read latency is sub-second-to-few-seconds.

### Fork E — quantization detection

- **(i) Value-histogram comb detection on a sample** — ADC quantization appears as
  equally-spaced histogram modes; source-agnostic, no client changes.
- **(ii) Delta-spacing/gcd over sampled values** — fragile under noise (gcd of noisy
  deltas is ill-conditioned).
- **(iii) Client-declared step + server spot-check** — needs client API surface and
  trusts the declarer; useful later as a hint, not as v1's mechanism.

**Decided: (i)**, with acceptance criteria in D8; (iii) is a plausible refinement.

## Proposed design

### D1 — µs storage floor for new runs

Run tables created from now on declare `ts timestamp(6)`; **existing run tables keep
`timestamp(3)`** (no migration machinery, no type-promotion gamble). The INSERT from a
`timestamp(6)` staging table into a legacy `timestamp(3)` run table rounds µs→ms
exactly as today's behavior — "old runs keep the ms floor" needs no special-casing in
the load path. The evolve path's required-`ts` check (`pipeline.go:393`) compares
against the run table's *existing* declared type (already inspected via `TableColumns`)
instead of a hard-coded `timestamp(3)`.

### D2 — Staging lockstep pair

`deploy/trino/catalog/staging.properties` gains `hive.timestamp-precision=MICROSECONDS`
**in the same change** as the pipeline DDL (`pipeline.go:393,571,589` + the `:236`
comment): the verified rejection behavior (spike §10) means config-without-DDL breaks
every ingest at staging creation, and DDL-without-config breaks µs files at the
declaration. The staging declaration becomes a **uniform `timestamp(6)`** for every file
precision — µs files read intact, ms files widen losslessly (verified), so no
per-file-precision declaration logic is needed. K8s manifests (if the staging catalog is
configured there too) ship the same property. Verified-then-reverted during the spike;
the stack was restored and ms ingest sanity-checked.

### D3 — Client exact-integer µs

`parquet.py`'s `to_epoch_ms` float path (`int(round(t.timestamp() * 1000))`) is replaced
by exact timedelta arithmetic (timedelta stores days/seconds/microseconds as ints — no
float):

```python
delta = dt_utc - datetime(1970, 1, 1, tzinfo=timezone.utc)
epoch_us = (delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds
```

The time column becomes `pa.timestamp("us")`. Demo loaders
(`rocket_telemetry_demo.py:462`, `rf_burst_demo.py:121`) follow; `rf_burst_demo.py:6`'s
comment premise ("a million samples share each stored millisecond") is rewritten — at
µs, a 1 MHz burst shares each stored *microsecond*, which is the honest statement of the
stress shape. Old ms-producing uploaders keep working (D2's widening path, verified).

### D4 — Additive integer-µs query field

`Series` gains `timestampsUs: [Float!]!` — the same bucket axis as `timestamps`, as
**exact integer epoch-µs** (Float type carries integers < 2⁵³ exactly; GraphQL `Int` is
32-bit and cannot). `timestamps` (epoch seconds) is unchanged: existing clients and the
dygraphs render path (which needs float seconds anyway) keep working; exact-value
consumers (cursors, calibration, ns reads in Phase 2) use `timestampsUs`. The server
computes the bucket axis in integer µs and renders both fields from it — the seconds
field is the µs integer / 10⁶, so the two fields never disagree.

### D5 — µs bucketing

`BucketMilliseconds` → `BucketMicroseconds` (floor **1 µs**); the bucket expression
extends the verified ms pattern: `floor(to_unixtime(with_timezone(ts,'UTC')) * 1000000 /
w) * w / 1000000.0`. Boundary-error budget: half-ulp(≈1.8×10⁹ s)×10⁶ ≈ 0.119 µs +
product rounding ≤ 0.125 → **≤ ~0.244 µs worst case**, below the 0.5 µs flip threshold —
the same error class as today's ms expression, proportionally tighter. As with the ms
spike, the expression is **live-verified against a known table** before merge (insert
timestamps straddling bucket boundaries at known µs, assert assignment). `Assemble`'s
grid anchoring moves to integer-µs arithmetic. Legacy `timestamp(3)` data simply has no
sub-ms samples — the finer floor is harmless for them.

### D6 — µs catalog bounds

`tsMin`/`tsMax` render with six fractional digits (`2006-01-02T15:04:05.000000Z07:00` —
fixed-width, unlike RFC3339Nano's zero-trimming) at `convert.go:130-132,294-296` and
`snapshot.go:163-168`. Parse-back (`snapshot.go:207-215`, `convert.go:47-53`): Go's
`time.Parse(time.RFC3339, …)` accepts fractional seconds even when the layout omits
them (stdlib behavior — confirmed by test), so **old snapshot payloads keep parsing and
new ones gain fraction digits** — additive JSONB shape, no migration.

### D7 — Channel stats: robust rate

Per-channel `sampleRateHz` plus the delta distribution the gap rule needs
(`deltaMeanNs`, `deltaStddevNs`; Mark's rule `max(1.5×mean, mean+3σ)` + regularity
guard is computed by the consumer). Mean-from-bounds (`rowCount/(tsMax−tsMin)`) is
**not** the estimate — gaps and dropouts deflate it. Method: **multi-window sampling** —
k time-windows spread across the run's span, each window read fully ordered (bounded
rows), inter-sample deltas via `lag()` in one Trino query per window (or one UNION ALL
query), histogrammed pooled. Unbiased within windows (no Bernoulli-delta bias), bounded
cost at 100M rows (REQ-scale.100m). Single-sample channels: deltas null, rate null —
loud, not wrong.

### D8 — Channel stats: quantization

`quantizationStep` (Float, nullable): **value-histogram comb detection** on the same
sampled values — a quantized channel's histogram shows equally-spaced modes at the step;
detect via mode-spacing (autocorrelation of the histogram or top-peak spacing), with a
significance threshold so noisy/continuous channels report `null` (continuous) rather
than a spurious step. Acceptance: synthetic known-step data (e.g. 8-bit ADC on a
ramp+sine) detected within one step; noisy continuous data reports null; bounded sample
cost shared with D7's windows (one scan, both stats).

### D9 — Stats surface, caching, migration

Goose migration adds to `redata_ts_channels`: `sample_rate_hz`, `delta_mean_ns`,
`delta_stddev_ns`, `quantization_step` (all nullable), `stats_row_count`,
`stats_ts_max` (the cache key), `stats_computed_at`. First GraphQL read of a channel's
stats with a stale/missing key triggers the sampled computation (D7/D8), persists it,
and serves it; concurrent readers coalesce on the key. `RunChannel` gains the additive
fields (`sampleRateHz`, `deltaMeanNs`, `deltaStddevNs`, `quantizationStep`) — null until
computed. No ingest-path changes (Fork D(ii)).

### D10 — ns shape (Phase 2, locked; sketch for the follow-up slice)

An **ns run** carries, per row: `ts timestamp(6)` = the *floor* of the exact ns value
(monotone, never ahead of truth) and reserved **`ts_ns` BIGINT** = exact epoch-ns ticks.
Two absolute representations — not "ms + offset". The client ingest writes
`timestamp("us")` ts + `ts_ns` ticks (both derived from the client's exact source, so
the floor relationship holds by construction); discovery applies the `msg_id`
both-or-neither rule to `ts_ns` (a run's table is µs or ns, decided by its first file;
a conflicting later file fails loud, mirroring the stream-label contract). Wire: ns-exact
reads use a dedicated additive field — split `{seconds: Int!, nanos: Int!}` (nanos <
10⁹ fits GraphQL Int; epoch-ns as a JSON number is impossible, spike §4.2) — because the
series Float wire's ulp at 1.8×10¹⁸ is 256. Bucketing/plot on ns channels: **exact
integer arithmetic on ticks** (`floor(ts_ns / w)` — better than the double expression;
the µs-tier budget question doesn't apply), gap rule and paired cursors at ns. Stats:
delta histograms from ticks. Final migration to Iceberg v3 native `timestamp_ns` when it
exits experimental and readers catch up; ticks remain the arithmetic surface (no exact
ns epoch SQL until #6819 regardless). v1 limitation, documented: raw third-party ns
Parquet (no ticks column) degrades to µs via the accept-and-round path.

### D11 — Slice shape

**Phase 1 (this slice): D1–D9** — channel stats + µs end-to-end. Self-contained,
additive, verified-path work; the plot-UX slice consumes D7–D9. **Phase 2 (follow-up
slice): D10** — the ns tier, after the µs floor ships (C1's `ts` *is* the µs column;
Phase 2 builds on Phase 1, not beside it). Release gate unchanged: `stress_test.py` +
client pytest + e2e + the D5 live bucket-expression verification.

## Interface contracts

GraphQL deltas (schema regen per rule 4: `yarn sync-schema` + `bun run codegen`):

```graphql
type Series {
  timestamps: [Float!]!      # unchanged — bucket axis, epoch seconds
  timestampsUs: [Float!]!    # new — same axis, exact integer epoch-µs
  values: [Float]            # unchanged
  valuesMin: [Float]         # unchanged
  valuesMax: [Float]         # unchanged
}

type RunChannel {
  # ... existing fields unchanged ...
  tsMin: String              # unchanged field name; now renders µs (D6)
  tsMax: String
  sampleRateHz: Float        # new — null until computed / single-sample
  deltaMeanNs: Float         # new
  deltaStddevNs: Float       # new
  quantizationStep: Float    # new — null = continuous or not computed
}
```

Phase 2 (D10) adds, sketch: `RunChannel.timePrecision` (or an ns flag), a
`NsTimestamp { seconds: Int! nanos: Int! }` type, and `Series.timestampsNs` for ns
channels — additive, same precedent.

Python client deltas: `Session`/`upload_*` accept µs-capable datetimes (exact int
conversion, D3); query models gain the `timestampsUs` mapping (`pd.to_datetime(unit="us")`
path) behind the existing `Series` surface — additive, old code untouched.

## Data flow

```
ingest (µs):   client datetime ─exact int µs─> timestamp("us") parquet
               ─> hive staging (ts timestamp(6), MICROSECONDS config)
               ─> INSERT ─> run table ts(6) [new runs: µs intact]
                              [legacy runs ts(3): rounds — unchanged behavior]
stats:         first stats read ─cache miss─> sampled Trino windows
               ─> rate + quantization ─> Postgres cache ─> RunChannel fields
query:         series SQL (×10⁶ bucket expr) ─> integer µs buckets
               ─> Assemble grid ─> timestamps (s) + timestampsUs (exact int)
```

## Test strategy

Traceability in `docs/test-plan.md` (rows added — implemented checks; the
outcome record is the CDR's verification addendum):

- **Client pytest**: exact-µs conversion round-trips (including the `.000001` boundary
  and pre-1970/2038 edges); `timestamp("us")` wire shape; additive query model.
- **Go ingest tests**: staging DDL declares `timestamp(6)`; evolve check compares the
  run table's existing ts type; µs stats decode path (MICROS); legacy-table behavior
  (µs file → ts(3) run table PRESERVES µs — the D1 deviation, probe-verified; an
  explicit cast is what rounds).
- **Series tests**: µs bucket expression against a known table (the D5 live-verify,
  encoded as a test); boundary-straddle assignments; `Assemble` integer-µs anchoring.
- **Stats tests**: synthetic 1 kHz with dropouts → rate within tolerance; known-step
  synthetic → step detected; noisy continuous → null; cache key invalidation on new data.
- **e2e**: µs ingest → sub-second zoom → exact cursor values; legacy run (ms)
  unchanged end-to-end. (Stats visible in the channel tree/inspector deferred to
  the plot-UX consumer slice — CDR action; the stats wire itself is covered by the
  store integration and the Go resolver tests.)
- **Deploy check**: the lockstep pair (D2) — compose/k8s config + DDL in one change;
  a stack with config-but-no-DDL fails loudly at the first ingest (verified behavior).
- **Release gate**: `stress_test.py` (ms files through the new staging path must PASS —
  the widening regression), plus the existing suites.

## Risks and open questions

1. **Lockstep deploy coupling (D2)** — the sharpest operational risk: verified that
   config-without-DDL breaks every ingest. Mitigation: single change, single release
   note, and the loud-failure behavior is already proven.
2. **Dygraphs float display vs exact values** — the render path stays float seconds
   (visually lossless at any zoom); exact values travel in `timestampsUs`. Cursor
   readouts in Phase 1 should read from `timestampsUs` to avoid float formatting
   surprises (design-time UI detail).
3. **Stats sampling fidelity (D7/D8)** — window count/size is a tunable; acceptance
   criteria (D7/D8) bound the error; wrong-but-null beats wrong-and-confident.
4. **Go `time.Parse` fractional acceptance (D6)** — stdlib behavior from memory; the
   test strategy pins it with a test either way.
5. **Phase 2 unknowns (deliberately deferred)**: MERGE dedup with the `ts_ns` reserved
   column in its column lists; NANOSECONDS config behavior (not needed by D10(ii));
   v3 migration mechanics. Each gets its own spike-verification in the Phase 2 slice.
   One already-probed behavior (CDR, 2026-12-09): a Parquet `timestamp(ns)` column
   under the MICROSECONDS config is ACCEPTED and its ns digits are dropped by
   truncation (floor, not rounding — `…123456789 ns` stores as `…123456 µs`). Phase 2
   must either gate ns columns until native support lands or make that truncation an
   explicit, documented contract; silent loss is not acceptable there.
6. **PDR confirmations wanted**: additive-only µs posture (Fork C(i)); old runs keep ms
   (D1); stats surface field names (D9); Phase 1/Phase 2 split (D11).

## Requirements traceability (see `docs/test-plan.md`)

| Requirement | Design decisions | Verification |
| --- | --- | --- |
| REQ-data.us-precision | D1–D6, D11 | client pytest, Go ingest/series tests, e2e sub-second zoom, stress gate |
| REQ-ts.channel-stats | D7–D9, D11 | stats tests (synthetic), cache-invalidation test, e2e visibility |
| REQ-data.ns-precision | D10 (Phase 2) | Phase 2 slice's own test plan (shape locked; mechanics spike-verified there) |
| REQ-ts.plot-resolution (interacts) | D4/D5 (floor text footnote) | existing suite + µs extension |
| REQ-data.ms-precision (amends) | D1 (legacy runs keep the floor) | legacy-run regression e2e |

## Implementation deviations

### D1 — legacy run tables PRESERVE µs on new ingests (verified; better than assumed)

The design assumed the load path would round µs into a legacy `timestamp(3)`
run table ("old runs keep the ms floor" via the INSERT). Live probes (spike
§10, precision-coercion probes) show the engine does better:

- Iceberg v2 timestamp storage is µs-native, and Trino reports the run
  table's `ts` column as `timestamp(6)` regardless of the declaration
  (`SHOW COLUMNS` and `information_schema` both verified on a
  `timestamp(3)`-declared table).
- The implicit `timestamp(6)` → `timestamp(3)` INSERT SELECT coercion
  **preserves** the value (`.123456` in, `.123456` out); an *explicit*
  cast is what rounds (to nearest).

Consequences: legacy run tables keep the ms floor only for data already
ingested (rounded at the old staging read); new µs ingests into them
preserve µs. The evolve check's required `timestamp(6)` matches what the
catalog reports for every run table, legacy included — no exemption
machinery. The load path emits no ts cast: the target column's (reported)
type governs, and it preserves. Risk note: preservation is Trino 484 +
Iceberg v2 implicit-coercion behavior; if a future engine rounds instead,
the degradation is the old ms-floor behavior, not corruption.

### Post-CDR amendment (2026-12-09): sub-ms axis, µs query wire, 1 Msps loader

Three follow-ons off the verified µs plane, all additive and all driven by
deep-zoom plots on the kept 1 Gsps burst run:

1. **Sub-millisecond time axis.** uPlot's built-in time ladder is
   Date-based and floors at 1 ms, so a window deeper than that rendered
   duplicate or empty labels. The plot now owns the whole ladder in
   `timeAxis.ts`: width-aware 1-2-5 increment selection (label chars × px
   + gap), integer-step epoch-multiple walks below a month and whole-month
   / whole-year calendar walks above it, label regimes clock-face /
   `MM-DD` / `YYYY-MM` / `YYYY`, and `AXIS_FLOOR_MS = 1e-3` as the single
   constant Phase 2 (ns) lowers. The hover readout renders the µs
   fraction of the second (six digits, omitted at whole-second depth).
2. **µs query wire.** `toRFC3339` quantized to milliseconds, so a
   sub-ms window collapsed `from`/`to` onto the same ms and the server
   rejected it (`from must be before to`). The frontend now sends fixed
   six-digit RFC3339 bounds, widens a lens below the 1 µs storage floor
   about its centre (`plotQueryRange`), and parses boundary strings at µs
   (`parseEpochUs` — `Date.parse` drops fraction digits past the third).
   The server matches: snapshot replay boundaries echo at six digits
   (`snapshotTimeLayout`), the same layout the catalog bounds already
   used, and the frontend caps the bucket grid at the span in
   microseconds so a floor-width window never asks for a grid wider than
   itself.
3. **1 Msps burst loader.** `scripts/rf_burst_demo.py` ran at 1 Gsps to
   stress the ns→µs coercion; with the coercion verified (kept run
   `rf-1gsps-burst-ns`), the loader's shape becomes the precision the
   lakehouse supports: 1 Msps, stamps at exact µs multiples (the
   connector's round-to-nearest is the identity), stored stamps
   consecutive end to end. Run `rf-1msps-burst`, 12/12 checks.
