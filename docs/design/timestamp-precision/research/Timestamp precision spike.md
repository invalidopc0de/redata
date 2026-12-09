# Timestamp precision spike — wire math, engine truth, and the nanosecond path

**Status:** research complete — every load-bearing claim verified (in-repo citations at
`develop` @ `1975386`, Trino 484 docs at tag `484`, GitHub PR/issue states fetched
2026-12-09, and live probes against the running stack: engine probes §5/§10 and
staging-layer probes §6 item 4/§10). **Decided (Mark, 2026-12-09, decision form):** ns
data is consumed via reData's API/clients and ns channels are plotted at ns → C1 dual
shape + dedicated ns wire fields (§7.3). µs-tier posture: additive-only (§6). Design
proposal: `../design.md`.

**Date:** 2026-12-09
**Slice:** `timestamp-precision` — prerequisite for the plot-UX slice (gap rule +
step rendering need per-channel rate/quantization stats; paired cursors need
sub-second ts round-trips).
**Related:** REQ-data.ms-precision (the floor this revisits), REQ-ts.plot-resolution
(its 1 ms bucket floor and additive-wire precedent), plot-resolution research
(pixel-density downsampling).

---

## 1. Why now

REQ-data.ms-precision was scoped with the rationale *"telemetry ≤1 kHz makes µs/ns
pointless"* (`docs/requirements.md:132`). That premise no longer holds for the
direction the project is heading:

- Mark's FPGA/instrument references (2026-12-08/09) and the calibration note
  (`~/mark-kb/30-notes/instrument-calibration-for-redata-plots.md`): instrument-grade
  sources produce quantized values and timing that matters below a millisecond.
- Mark on ns (2026-12-09): nanosecond precision *"is a real problem that we're going
  to need to have a solution for"* — a watchlist entry is not an acceptable answer.
- The plot-UX direction (server-side sample-gap detection with a per-channel rate
  rule, step rendering for quantized channels, paired cursors) consumes exactly the
  catalog statistics and sub-second timestamp fidelity this spike sizes.

Approved plan (Mark, 2026-12-08): catalog channel stats first, then µs end-to-end;
the ns solution analysis happens in this same spike.

## 2. Method — what was verified how

1. **In-repo code** — file:line citations throughout (§3, §6, §8).
2. **Trino 484 docs** — raw sources from `github.com/trinodb/trino` at tag `484`
   (the docs *site* is JS-rendered; the raw markdown is ground truth for the pinned
   image, `docker-compose.yml:43` → `trinodb/trino:484`).
3. **GitHub states** (fetched 2026-12-09 via API): PR
   [trinodb/trino#27835](https://github.com/trinodb/trino/pull/27835) *"[Iceberg v3]
   Nanosecond precision timestamps"* — **merged 2026-03-25**; Trino **481** released
   2026-05-12, so the pinned 484 contains it. PR
   [trinodb/trino#30513](https://github.com/trinodb/trino/pull/30513) *"Add
   to_unixtime_nanos function"* — **closed unmerged** 2026-09-17; issue
   [trinodb/trino#6819](https://github.com/trinodb/trino/issues/6819) *"Support
   to_unixtime_nanos"* — **open**, no ETA.
4. **Live probes** against the running stack (Trino 484, REST `:8889`) — transcripts
   in §10. Two protocol notes for anyone reproducing: this endpoint takes the SQL
   statement as the **raw POST body** (a JSON `{"sql": …}` envelope is parsed as SQL
   and fails), and `nextUri` pages must be **accumulated** (last-page-only reads
   return empty). Every spike table created by the probes was dropped afterwards.

## 3. Current state — the precision chain, layer by layer

| Layer | Today | Citation |
| --- | --- | --- |
| Ingest wire (client → Parquet) | `pa.timestamp("ms")` — INT64 milliseconds; conversion via float epoch seconds, docstring: *"Sub-millisecond precision is truncated to the ms contract (REQ-data.ms-precision)"* | `clients/python/src/redata/parquet.py:39,116` |
| Demo loaders | `pa.timestamp("ms")`; rf_burst comment: *"timestamp(3) — a million samples share each stored millisecond"* | `scripts/rocket_telemetry_demo.py:462`; `scripts/rf_burst_demo.py:6,121` |
| Staging | uploaded file staged as an external table; the time column is *"declared timestamp(3) per the spike's precision rule (REQ-data.ms-precision)"*; staging catalog default `"staging"` | `redata-server/internal/ingest/pipeline.go:230-242`; `internal/config/config.go:278-279` |
| Run-table DDL | `ts timestamp(3)` at create and evolve | `pipeline.go:393,571,589` |
| Stats decode | Parquet-footer min/max decoded **unit-aware** (`decodeTimestampStat(raw, unit)`) | `internal/ingest/parquet.go:393-398,436-440` |
| Catalog store | Postgres `ts_min`/`ts_max` (`timestamptz` — microsecond-capable), LEAST/GREATEST upsert | `internal/store/timeseries.go:15,65,72,78,81`; `store.go:148,166,303` |
| Catalog render | RFC3339 **second** precision — sub-second silently dropped at the wire, though storage already holds more | `graph/convert.go:130-132` (live channels), `:294-296` (snapshot channels); `store/snapshot.go:163-168` (JSONB wire), parse-back `:207-215` |
| Query wire | `timestamps: [Float!]!` — epoch **seconds** floats; client: *"`timestamps` are epoch seconds (the server's grid)"*, `pd.to_datetime(unit="s")` | `graph/schemas/schema.graphqls:117`; `clients/python/src/redata/models.py:116-120,131` |
| Bucketing | ms-anchored: `floor(to_unixtime(with_timezone(ts,'UTC')) * 1000 / w) * w / 1000.0`, bucket floor 1 ms — *"spike-verified … live-verified on Trino 484"* | `internal/series/series.go:176-184,193-215` |
| Engine | Trino 484; Iceberg connector defaults to spec **v2**; v3 **experimental** | `docker-compose.yml:43`; connector docs §5 |

**Net:** the millisecond ceiling is enforced at four points (client conversion,
staging/run DDL, bucket floor, catalog render), while µs-capable machinery already
exists *below* the render layer: Postgres columns are µs, stats decode is unit-aware,
Iceberg v2 `timestamp` **is** µs (§5), and the bucket literals already carry six
fractional digits (`tsLayout = "2006-01-02 15:04:05.000000"`, `series.go:64`). The µs
tier is a precision-chain promotion, not new storage technology.

## 4. Wire math

### 4.1 float64 epoch seconds (today's query wire)

The unit grid of a float64 is `2^(e−52)` where `e = floor(log2 x)`. At the current
epoch (~1.8×10⁹ s, `e = 30`): **ulp ≈ 238.4 ns**; from 2038-01-19 (2³¹ s): 476.8 ns;
from 2106 (2³² s): 953.7 ns.

Exact-µs recovery through this representation was re-derived carefully (the research
phase said "never" — that is too strong, and the honest version matters):

- A µs integer `k` sent as float64 seconds `w = fl(k·10⁻⁶)` lands within half an ulp:
  `|w − k·10⁻⁶| ≤ 1.19×10⁻⁷ s` → `|w·10⁶ − k| ≤ 0.119 µs`.
- The server's recovery `round(fl(w·10⁶))` adds one product rounding (≤ 0.125 at
  magnitude ~1.8×10¹⁵, ulp 0.25): worst case **≈ 0.244 µs < 0.5 µs** — so exact
  recovery *is provable* while the half-ulp stays under ~0.375 µs (epochs before
  ~2106, given the product-ulp schedule).

But that is **exactness by analysis, not by construction**, and it is the wrong
foundation for a precision tier:

1. The wire *grid* is 238.4 ns, not 1 µs — not every µs value is a grid point.
2. Every arithmetic result computed on the wire value (deltas, bucket offsets,
   cross-channel time differences) carries ±0.119 µs of representation noise — the
   **same order as the µs-scale measurements a calibration system makes**
   (inter-instrument offsets, trigger-to-sampling latency).
3. The guarantee depends on every hop rounding correctly in the right order; a
   truncating conversion (`time.Unix(int64(w), …)`-style, SQL `cast` semantics) loses
   it silently.
4. It degrades at the 2038/2106 ulp cliffs.

**Integer epoch-µs is exact by construction**: `2⁵³ µs ≈ 9.0×10⁹ s ≈ year 2255`
(JSON numbers below 2⁵³ are exact in every float64 parser — Python, Go, JS), deltas
are exact integers, no cliffs before 2255. The µs tier therefore puts integer
epoch-µs on the query wire (§6 item 7); the ingest wire is Parquet INT64 and only
needs the unit switch (§4.3).

### 4.2 Integer epoch units as JSON numbers

| Unit | Exact-integer ceiling (2⁵³) | Verdict |
| --- | --- | --- |
| epoch-µs | 9.0×10¹⁵ µs ≈ 9.0×10⁹ s ≈ **year 2255** | sound query-wire unit |
| epoch-ns | 9.0×10¹⁵ ns ≈ 9.0×10⁶ s ≈ **104 days** — exceeded in April 1970 | **never usable as a JSON number**; any modern timestamp (~1.8×10¹⁸ ns ≈ 2⁶⁰·⁶) is inexact |

(GraphQL `Int` is 32-bit — max 2,147,483,647 — so neither epoch-µs nor epoch-ns fits
an `Int` field; a `Float` field carries integers < 2⁵³ exactly. The ns `nanos`
component (< 10⁹) *does* fit `Int`.)

**Consequence for the ns wire:** ns must ride as a string or split
`{seconds, nanos}` fields — never as a single epoch-ns JSON number.

### 4.3 Parquet ingest wire

Parquet `timestamp(ms|us|ns)` are INT64 in the respective units — exact integers, no
float exposure (ns = the INT64-NANOS logical type). The ingest-side tier promotion is
a unit/DDL change, not a representation change. (This is also why the research's
float analysis applies to the *query* wire only.)

### 4.4 Trino REST JSON timestamp rendering — live-verified gotcha

Probes (§10) on the running 484:

- A v2 `timestamp(6)` column holding `.123456` renders in REST JSON as
  `'2026-06-15 08:30:15.123'` — **milliseconds**.
- A v3 `timestamp(9)` column holding `.123456789` renders the same way — `.123`.
- Meanwhile `cast(ts AS varchar(30))` shows all digits (`.123456` / `.123456789`) and
  `to_unixtime(ts)` shows the full double.

So the REST protocol's JSON rendering of the `timestamp` type is **silently
ms-truncated**, while computed/varchar forms carry full precision. `trino-go-client`
speaks the same protocol: any Go code that `SELECT`s a raw timestamp column receives
ms-truncated values. reData's current paths happen to be safe — series SQL computes
buckets from `to_unixtime` (never selects raw ts), catalog bounds come from Parquet
footers (not REST), dedup merges on `msg_id` — but this is a hard design constraint:
**sub-ms query paths must compute in SQL (or cast to varchar); never read raw ts
columns over REST and assume wire precision.**

## 5. Engine truth — Trino 484, live-verified

Probes against the running stack (§10 transcripts), plus docs at tag `484`:

| Fact | Evidence |
| --- | --- |
| `to_unixtime(timestamp) -> double` | docs + probe: `1781512215.123456` |
| `date_diff('millisecond', …) -> bigint` — **the only exact sub-second epoch unit in 484 SQL** | probe: `1781512215123` (exact) |
| `date_diff('microsecond'/'nanosecond', …)` → **error**: *"'microsecond' is not a valid TIMESTAMP field"* | probe |
| `extract(microsecond …)` → **error**; valid fields end at `SECOND` | probe |
| Timestamp literals keep precision: `typeof(TIMESTAMP '…123456789')` = `timestamp(9)`, `'…123456'` = `timestamp(6)` | probe |
| **v2 `timestamp(6)` Iceberg table stores true µs** | probe: varchar cast → `.123456` |
| **v3 works on 484**: `CREATE TABLE … (ts timestamp(9)) WITH (format_version = 3)` → INSERT `.123456789` → varchar round-trip shows 9 digits; `ts = TIMESTAMP '…123456789'` → **true**; `ts = TIMESTAMP '…123'` → **false** | probe — true ns storage *and* ns comparison, live |
| Connector supports Iceberg spec v1+v2; **v3 is experimental**; `format_version` table property (default `2`, values `1/2/3`, updatable via `ALTER TABLE SET PROPERTIES`) | docs @484 |
| `TIMESTAMP_NS`/`TIMESTAMPTZ_NS` (Iceberg) ↔ `TIMESTAMP(9)`/`TIMESTAMP(9) WITH TIME ZONE` (Trino); ns types **only** on v3 tables | docs @484 |
| v3 limits: row-level updates/deletes via deletion vectors; no `add_files`/`add_files_from_table`; no writes to encrypted tables; `VARIANT` is v3-only | docs @484 |
| Iceberg spec: v1/v2 `timestamp`/`timestamptz` = µs; v3 adds `timestamp_ns`/`timestamptz_ns` (ns) | iceberg.apache.org/spec |

**The two gaps that shape the ns design:**

1. **No exact sub-ms epoch arithmetic in SQL** (`date_diff`/`extract` reject µs/ns;
   `to_unixtime` is double). This is precisely what issue #6819 tracks — and PR
   #30513's upstream discussion endorses the fallback reData would need anyway: a
   **raw nanoseconds column** consumers read as a plain integer.
2. **REST renders raw `timestamp` columns ms-truncated** (§4.4) — ns-exact reads must
   go through computed forms (varchar/bigint/doubles) or integer columns.

## 6. The µs tier — change list

The reachable tier today: v2 `timestamp(6)` stores µs (live-verified), integer
epoch-µs is exact to 2255 (§4.1), and the engine's SQL ergonomics are adequate
(µs bucketing extends the *verified* double-expression pattern with a quantified,
sub-µs boundary error — §6 item 8).

1. **Client — exact-integer µs conversion.** `parquet.py:39` `to_epoch_ms`'s float
   path (`int(round(t.timestamp() * 1000))`) → timedelta arithmetic:
   ```python
   delta = dt_utc - datetime(1970, 1, 1, tzinfo=timezone.utc)
   epoch_us = (delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds
   ```
   (`timedelta` stores days/seconds/microseconds as ints — exact, no float.)
   `parquet.py:116` → `pa.timestamp("us")`.
2. **Demo loaders.** `rocket_telemetry_demo.py:462`, `rf_burst_demo.py:121` →
   `pa.timestamp("us")`; the `rf_burst_demo.py:6` comment's premise (*"a million
   samples share each stored millisecond"*) dies with the ms floor — rewrite at
   design time.
3. **Server DDL `timestamp(3)` → `timestamp(6)`.** `pipeline.go:393` (evolve),
   `:571` (run-table create), `:589`, comment `:236`. **Existing run tables stay
   `timestamp(3)`** — per-run tables, no migration machinery exists; old runs keep
   the ms floor (open question §9.4; Iceberg type-promotion of old tables is a
   design-time investigation, default: leave them).
4. **Staging declaration — verified lever, lockstep constraint.** The Hive connector's
   `hive.timestamp-precision` catalog property (default `MILLISECONDS`) both gates the
   external-table declaration and governs reads: *"values with higher precision than
   configured are rounded"* (connector docs @484). Live-verified on the stack (§10):
   - default config + `timestamp(3)` declaration (today's pipeline): a µs file reads
     **rounded to ms** (`.123456→.123`, `.000001→.000`) — the "accept and truncate"
     behavior is rounding at the Hive read;
   - a `timestamp(6)` declaration is **rejected** under the default config (*"Incorrect
     timestamp precision … the configured precision is MILLISECONDS"*) — the config
     property and the pipeline DDL (`timestamp(3)` → `timestamp(6)`, three sites) are a
     **lockstep pair**: the running server's ingests fail at staging creation if the
     config moves without the DDL (observed live, then reverted);
   - `hive.timestamp-precision=MICROSECONDS` + a **uniform** `timestamp(6)` declaration:
     µs files read intact (`.123456/.654321/.000001`) **and** ms files read losslessly
     widened (`.123000`) — one staging declaration serves every file precision; legacy
     run tables keep `ts timestamp(3)` and the INSERT rounds µs→ms for them (consistent
     with "old runs keep the ms floor").
   The config change was verified then reverted (stack restored; ms ingest sanity-checked
   COMPLETE); it lands with the DDL change in Phase 1.
5. **Stats decode.** `parquet.go:393-398,436-440` is already unit-aware — verify the
   MICROS path end-to-end; no structural change expected.
6. **Catalog bounds render at µs.** `convert.go:130-132`, `:294-296`,
   `snapshot.go:163-168` — RFC3339 (seconds) → a µs-carrying format. Parse-back
   (`snapshot.go:207-215`, `convert.go:47-53`): Go's `time.Parse` accepts fractional
   seconds even when the layout omits them (Go stdlib behavior, from memory — confirm
   at design time), so old snapshot payloads keep parsing and new ones gain fraction
   digits (additive JSONB shape).
7. **Query wire — additive integer-µs field.** `schema.graphqls:117`
   `timestamps: [Float!]!` stays untouched (epoch seconds; existing clients unbroken);
   add `timestampsUs: [Float!]!` carrying **exact integer epoch-µs** (JSON numbers
   < 2⁵³ are exact in every parser — §4.1/§4.2). Follows the plot-resolution
   additive-wire precedent. Rationale for a *new* field rather than re-basing: the
   bucket axis must be integer-exact — rescaled double expressions put bucket values
   back on the 238.4 ns float grid, so even perfectly stored µs data would reach the
   client jittered.
8. **Bucketing.** `series.go:176-184` `BucketMilliseconds` → `BucketMicroseconds`
   (floor **1 µs**); `:210` expression ×1000 → ×1000000; `Assemble`'s grid anchoring
   integer-ms → integer-µs. Boundary-error budget: half-ulp(1.8×10⁹ s)×10⁶ ≈ 0.119 µs
   + product rounding ≤ 0.125 → **≤ ~0.244 µs worst case**, below the 0.5 µs flip
   threshold — the same error class as today's ms expression (±0.000119 ms against a
   1 ms grid), but proportionally tighter relative margin; live-verify the µs
   expression against a known table exactly as the ms spike verified its own. No
   exact-integer alternative exists in 484 SQL (§5) — acceptable at µs: 0.244 µs is
   plot-invisible. (If exactness ever becomes a hard requirement, that is the ns-ticks
   conversation, not a µs blocker.)
9. **Client query model + frontend.** `models.py:116-120,131` — additive µs field,
   `pd.to_datetime(unit="us")` path; Explore consumes the µs axis at deep zoom
   (pixel-derived bucketing already floors at *stored* precision — the floor moves
   1 ms → 1 µs; REQ-ts.plot-resolution's "1 ms storage-precision floor" text wants a
   footnote at design time).
10. **Schema regen (rule 4).** `yarn sync-schema` + `bun run codegen`; gqlgen models
    regenerate with the schema.
11. **Docs.** `docs/site/docs/api/queries.md` + API index (precision statements);
    REQ-data.ms-precision amended (µs supersedes for new tables; ms remains the floor
    for old runs and coarse files); test-plan rows (added — planned).

**Compatibility summary:** old ms clients keep working (Parquet ms → `timestamp(6)`
casts up — verify direction at design time; additive query fields); old runs keep
their ms tables; new runs get µs. No breaking wire change anywhere.

## 7. The ns tier — options matrix

| Option | Shape | Pros | Cons / costs | Dependencies |
| --- | --- | --- | --- | --- |
| **A. Iceberg v3 native `timestamp_ns`** | run tables `WITH (format_version = 3)`, ts `TIMESTAMP(9)` | First-class timestamp type — all timestamp SQL works on it; exact ns; **storage+comparison round-trip live-verified on 484** (§5); the right end-state; migration path exists (`ALTER TABLE SET PROPERTIES format_version = 3`) | **Experimental** in 484 (docs): deletion vectors for row-level updates/deletes, no `add_files`, no encrypted writes; reData's MERGE dedup on v3 **unverified** (dedup deletes rows → deletion-vector path); ecosystem readers (Spark, DuckDB, arrow-iceberg, …) v3 support immature — lakehouse-direct consumers may not read v3 tables today; pipeline CREATE TABLE + staging path changes | v3 out of experimental; ecosystem catch-up; dedup + staging verification |
| **B. BIGINT ticks only** | ns channels carry epoch-ns BIGINT as the time representation | Engine-agnostic; exact integers; trivial to read in Arrow/pandas/polars; matches upstream's endorsed fallback (PR #30513 discussion) | Not a timestamp: SQL consumers lose timestamp semantics (filters, `date_trunc`, plot SQL all key on ts); **no exact ticks→timestamp conversion in 484 SQL** (§5: `date_diff`/`extract` reject µs/ns; `from_unixtime(double)` reintroduces float error); heterogeneous schema (ts type varies per channel); ticks unreadable via the series Float wire (ulp at 1.8×10¹⁸ is 256 — §7.1) | Consumers accept ticks-only; analysis-side epoch math |
| **C. Dual: µs timestamp + ticks** | **C1:** sibling `ts_ns` column; **C2:** ticks as a *value channel* (BIGINT through the existing wide-format path — no DDL/staging changes beyond the µs tier) | Safest interim: ts keeps µs for every existing SQL/plot path; ticks exact for ns consumers; opt-in per channel (+8 B/row for opted-in channels); C2 rides today's ingest path untouched (no ns types anywhere in the pipeline) | Two sources of truth — ts must be defined as floor (or round) of ticks, documented; ns-exact **API** reads need a dedicated wire field anyway (§7.1); C2's ticks are lakehouse-side only | µs tier first (C builds on it); consumer decision (§9.1) |
| **D. Defer** | µs floor only; revisit when v3 matures / #6819 lands | No work now | Rejected as terminal — Mark: ns *"is a real problem"*; plot-UX + calibration stall | — |

### 7.1 The API-exposure fact that shapes C

Series values ride `Float` on the GraphQL wire. ns-exact integers (~1.8×10¹⁸) exceed
2⁵³ — ulp 256 — so **no option exposes ns-exact values through the existing series
wire**; an ns-exact API read needs a dedicated field (string, or split
`{seconds, nanos}` — §4.2), served from ticks storage (B/C) or from the v3 column
(A). The consumer question (§9.1) decides whether that field matters at all.

### 7.2 Recommendation

**Interim: C** (dual), with **C2** as the least-invasive variant when consumers are
lakehouse-direct (ticks ride the existing numeric ingest path; nothing ns-typed
enters the pipeline). **Final: A**, migrated via `ALTER TABLE SET PROPERTIES
format_version = 3` when v3 exits experimental and lakehouse readers catch up — with
the MERGE-dedup-on-v3 and staging-connector verifications as design-time gates. B
only if storage cost dominates and consumers accept ticks-only. D is rejected as
terminal but its sequencing insight stands: build the interim now, migrate to A.

Note even under A, exact ns *arithmetic* in SQL remains missing until #6819 — v3
gives the type and storage, not epoch math. Ticks (or a ticks view over the v3
column) remain the arithmetic surface either way, which is another argument for C's
shape surviving the migration.

### 7.3 Decided shape (Mark, 2026-12-09) and the ns ingest path

Decisions (decision form): ns data is consumed **via reData's API/clients**, and ns
channels are **plotted at ns** (gap rule, downsampling, paired cursors) → **C1 dual**
plus the dedicated ns wire field (§7.1).

Storage mental model, stated precisely (the question was "ms + ns offset?"): not an
offset — each ns row carries **two absolute time representations**: `ts timestamp(6)`
(µs = the *floor* of the exact ns value, so every existing SQL/plot path keeps working
on it unchanged) and a reserved **`ts_ns` BIGINT** column (exact epoch-ns ticks — the
integer-arithmetic surface: exact ns bucketing via `floor(ts_ns / w)`, exact deltas,
exact stats). The API hides the pair from clients (a channel simply has
nanosecond-precision timestamps; ns-exact reads return split `{seconds, nanos}`
fields); the lakehouse exposes both columns to direct readers.

Ingest shape that follows — and de-risks Phase 2: the client writes `ts` as
`timestamp("us")` **plus** `ts_ns` as a reserved BIGINT column (generalizing the
`msg_id`/`stream_id` reserved-column infrastructure); Hive reads BIGINT natively, so
**no `timestamp(9)` and no `NANOSECONDS` precision appears anywhere in the pipeline** —
the verified µs staging config (§6 item 4) is sufficient. Raw third-party ns Parquet
(no ticks column) degrades to µs under the µs config — the same accept-and-round
behavior as today's ns→ms — documented as a v1 limitation, not an error.

## 8. Catalog channel stats (the plot-UX prerequisite)

**Today** (`store.go:148,166,303`; `timeseries.go:15,65,72,78`): per channel —
`rowCount`, `tsMin`/`tsMax` (Postgres µs-capable; rendered at **seconds**, §3),
`unit`, names, source/iceberg columns. No rate, no quantization, no sub-second
bounds on the wire.

**New surface** (proposed REQ-ts.channel-stats):

- **`sampleRateHz`** — mean-from-bounds (`rowCount / (tsMax − tsMin)`) is free from
  existing columns but **not robust**: gaps and dropouts (the demo's dropout variant
  exists precisely because they happen) deflate it. The gap rule Mark sketched
  (`max(1.5×mean, mean+3σ)` threshold + regularity guard, per channel) needs the
  inter-sample delta *distribution* — mean and σ of deltas, not just a mean rate.
  Approach: sampled delta histogram via Trino (`lag()` over a sampled window, or
  per-bucket count histograms); full scans are out at 100M rows (REQ-scale.100m).
- **Quantization** — step size / discrete-level detection: value-histogram modes
  (ADC levels appear as spikes), gcd-like spacing of deltas over a sample, or
  client-declared with server spot-check. Step rendering needs the step (or a
  "continuous" verdict), not the raw values.
- **Compute timing** — ingest-complete hook (once per channel at catalog upsert) vs
  on-demand (first stats query computes, then caches). Sampling makes either viable;
  design-time choice.
- **Bounds render fix** — µs-precision `tsMin`/`tsMax` ships with this (§6 item 6);
  this is the plot-resolution CDR's carried-forward item (*"catalog tsMin/tsMax
  second-truncation → precision slice"*, requirements change log 2026-12-09).

## 9. Open questions (Mark) — resolved 2026-12-09

1. **Consumer path** — **answered: via reData's API/clients** (decision form,
   2026-12-09) → C1 dual + the dedicated ns wire field (§7.3).
2. **Do ns channels need plot/bucket semantics** — **answered: plotted at ns** → gap
   rule, downsampling, and paired cursors operate on ns ticks (§7.3).
3. **µs compatibility posture** — additive-only stands (old clients, old run tables,
   and the epoch-seconds field untouched). Mark's note asked whether the design
   "stores timestamps as ms + ns offset and hides the implementation detail behind the
   API" — answered in §7.3: µs `ts` + **absolute** ns ticks (not ms + offset); clients
   see one time axis, the lakehouse sees the pair. No objection to additive-only raised.
4. **Existing v2 runs** — left at the ms floor (default stands; no objection raised).

## 10. Evidence appendix

### Live probe transcripts (Trino 484, REST :8889, 2026-12-09; raw-body protocol)

```text
SELECT date_diff('microsecond', TIMESTAMP '1970-01-01 00:00:00',
                 TIMESTAMP '2026-06-15 08:30:15.123456')
  -> ERROR: 'microsecond' is not a valid TIMESTAMP field
SELECT date_diff('millisecond', …same…)            -> [[1781512215123]]
SELECT extract(microsecond FROM TIMESTAMP '…')
  -> ERROR: Invalid EXTRACT field microsecond, valid fields are: YEAR … SECOND …
SELECT to_unixtime(TIMESTAMP '2026-06-15 08:30:15.123456')
  -> [[1781512215.123456]]
SELECT typeof(TIMESTAMP '2026-06-15 08:30:15.123456789'),
       typeof(TIMESTAMP '2026-06-15 08:30:15.123456')
  -> [['timestamp(9)', 'timestamp(6)']]
CREATE TABLE iceberg.telemetry.ts_ns_spike (ts timestamp(9)) WITH (format_version = 3)
  -> ok        INSERT … VALUES (TIMESTAMP '2026-06-15 08:30:15.123456789') -> [[1]]
SELECT cast(ts AS varchar(30)), ts = TIMESTAMP '…123456789', ts = TIMESTAMP '…123'
  -> [['2026-06-15 08:30:15.123456789', True, False]]
SELECT ts FROM iceberg.telemetry.ts_ns_spike        -> [['2026-06-15 08:30:15.123']]  (REST render truncates)
CREATE TABLE iceberg.telemetry.ts_us_spike (ts timestamp(6))   (v2 default)
INSERT … VALUES (TIMESTAMP '2026-06-15 08:30:15.123456')       -> [[1]]
SELECT ts, cast(ts AS varchar(30)), to_unixtime(ts) FROM ts_us_spike
  -> [['2026-06-15 08:30:15.123', '2026-06-15 08:30:15.123456', 1781512215.123456]]
DROP TABLE … (both spike tables dropped)
```

### Precision-coercion probes (iceberg layer, 2026-12-09; the D1 legacy-round premise tested)

```text
CREATE probe_cast_src (ts timestamp(6)) v2; INSERT .123456 / .654999 / 16.000001
CREATE probe_cast_dst (ts timestamp(3)) v2;
INSERT INTO dst SELECT ts FROM src                      -- implicit coercion
SELECT cast(ts AS varchar) FROM dst   -> .123456 / .654999 / .000001  (µs PRESERVED)
CREATE probe_cast_dst2 (ts timestamp(3)) v2;
INSERT INTO dst2 SELECT cast(ts AS timestamp(3)) FROM src -- explicit cast
SELECT cast(ts AS varchar) FROM dst2  -> .123000 / .655000 / .000000  (rounded, nearest)
-- stats sampling skeleton (UNION ALL of top-N window branches, varchar ts +
-- double val) parses and runs; varchar renders full µs on both ts(6) and
-- ts(3)-declared columns (the label does not truncate storage — Iceberg v2
-- timestamp is µs-native).
-- µs bucket expression on known timestamps, 250 µs grid:
--   .123456 -> 1781512215.12325   .654999 -> 1781512215.65475
--   16.000001 -> 1781512216.0     (floor, all correct)
-- probe tables dropped
```

### Staging-layer probes (hive connector, 2026-12-09; µs file uploaded through the real pipeline, then manual external tables over the staged bytes)

```text
source epoch-us: 1781512215123456 / 1781512216654321 / 1781512217000001
  (.123456 / .654321 / .000001)
upload µs parquet via client -> job COMPLETE   (accept-and-round works today)
CREATE … ("timestamp" timestamp(3), …)         -> ok
SELECT cast("timestamp" AS varchar(30))        -> .123 / .654 / .000   (rounded to ms)
CREATE … ("timestamp" timestamp(6), …)         -> ERROR: Incorrect timestamp precision
   for timestamp(6); the configured precision is MILLISECONDS
SET SESSION hive.timestamp_precision = …       -> ERROR: Catalog 'hive' not found
   (the catalog is named "staging"; SET SESSION staging.timestamp_precision accepted
   but does NOT persist across separate REST queries — the catalog property is the lever)
-- deploy/trino/catalog/staging.properties + hive.timestamp-precision=MICROSECONDS,
-- trino restarted:
CREATE … ("timestamp" timestamp(6), …)         -> ok
SELECT cast("timestamp" AS varchar(30))        -> .123456 / .654321 / .000001  (µs intact)
CREATE … ("timestamp" timestamp(3), …)         -> ERROR: … the configured precision is
   MICROSECONDS   (declaration must MATCH configured precision — the lockstep constraint)
-- ms file (INT64-MILLIS, hand-PUT to s3a://…/probe/) under the same config:
CREATE … ("timestamp" timestamp(6), …)         -> ok
SELECT cast("timestamp" AS varchar(30))        -> .123000 / .654000  (ms widened losslessly)
-- after probes: config reverted, trino restarted, ms ingest sanity job COMPLETE,
-- probe S3 object deleted (204)
```

### Sources

- Trino 484 docs (raw @ tag 484): `docs/src/main/sphinx/connector/iceberg.md`
  (format_version property, v3-experimental note, TIMESTAMP_NS mapping, v3 limits);
  `docs/src/main/sphinx/functions/datetime.md` (to_unixtime → double; date_diff
  examples).
- Iceberg spec: https://iceberg.apache.org/spec/ (v1/v2 timestamp = µs; v3
  timestamp_ns/timestamptz_ns = ns).
- GitHub (API, 2026-12-09): trinodb/trino#27835 merged 2026-03-25; #30513 closed
  unmerged 2026-09-17; #6819 open; release 481 published 2026-05-12.
- In-repo citations: §3 table, §6 items, §8 — all at `develop` @ `1975386`.
- From memory, flagged for design-time confirmation: Go `time.Parse` fractional-second
  acceptance (§6 item 6); Trino cast-up rounding direction ms→µs (§6 item 4); hive
  connector's Parquet INT64-NANOS ceiling for the staging path (§7 option A/C1).
