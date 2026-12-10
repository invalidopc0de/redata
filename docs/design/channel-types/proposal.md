# Channel Types: How reData Should Handle Non-Float Channels — Design Proposal

**Status:** proposal — research + design for Mark's PDR review. No code
changed; this document is the only artifact.
**Date:** 2026-12-10 (record date; grounding read against `feature/row-plot`).
**Relates:** the out-of-scope channel-type queue
(`docs/requirements.md:203-212`); REQ-ts.row-types, REQ-ts.plot-resolution,
REQ-ts.channel-stats, REQ-data.us-precision, REQ-data.ns-precision,
REQ-arch.config-agnostic; US-ts.row-types (`docs/user-stories.md:1297-1314`).

---

## Context

Mark queued the channel-type discussion (2026-12-09) to happen after the
row-plot slice closes. The row slice has closed — CDR passed 2026-12-10
(`docs/requirements.md:310`). The queue's framing
(`docs/requirements.md:203-212`):

> Iceberg storage IS typed per channel from the uploaded Parquet (integers
> stay integers, decimals preserved — ingest/parquet.go sqlTypeOf), but the
> plot/stat read path casts every value to double, the Postgres channel
> catalog records no type, and ingest rejects non-numeric value columns
> ("telemetry = numbers"). Consequences to discuss: int64 channels lose
> precision past 2^53 in the read path; and what enum/log/bus row types (the
> row-plot row-kind discriminator) and annotation key/values need from
> storage. Until that discussion lands, the frontend treats every channel as
> a float.

Sharpened, the question is: **how should reData handle non-floating-point
channels — int64s, booleans, and enums in particular?**

Why now. The row-plot slice shipped a row-kind discriminator
(`redata-frontend/src/components/rowModel.ts:11-13`, kind `'numeric'` only)
as the seam for enum, log, and digital-bus rows (REQ-ts.row-types,
`docs/requirements.md:85`), and Mark named FPGA simulation ingest as the
expansion path where "digital rows would land"
(`docs/design/row-plot/design.md:32-36`). Every one of those future row kinds
must know *what a channel is* before it can render it. Today the catalog has
no answer, so the seam has nothing to dispatch on.

This proposal analyzes the three candidate approaches the queue names,
grounds each in the current code, recommends one, and leaves Mark the
decisions only he can make.

## Ground truth

Everything below was read against the working tree; line numbers are as of
this proposal's date.

### Storage is already typed — per run, fixed at first ingest

Ingest maps each Parquet leaf to a real Trino/Iceberg type
(`redata-server/internal/ingest/parquet.go:311-343`, `sqlTypeOf`):
int32 → `tinyint`/`smallint`/`integer` by width, int64 → `bigint`,
float → `real`, double → `double`, decimal → `decimal(p,s)`. The type
rides on `ChannelSpec.SQLType` (`parquet.go:32`) and is written into the run
table's DDL — `createRunTableSQL` declares one column per channel with its
own type (`redata-server/internal/ingest/pipeline.go:582-596`). So a run's
Iceberg table genuinely carries `bigint` for an integer channel and `double`
for a float channel. The demo data already exercises this: the GPS `sats`
channel is `np.int64` (`scripts/rocket_telemetry_demo.py:274-289`) and is
written as `pa.int64()` (`scripts/rocket_telemetry_demo.py:466-469`), so it
lands as `bigint`.

The type is **semi-permanent per (run, channel)**. Run tables are one Iceberg
table per run (`REQ-ts.table-per-run`, `docs/requirements.md:72`), append-only
(multiple uploads append; the MERGE dedup path is insert-only, first-wins,
never updates — `pipeline.go:637-668`). Evolution is additive-only: new
columns are `ALTER TABLE ADD COLUMN`'d in, and a channel whose column already
exists must keep a compatible type or the job fails loud — "evolution is
additive, never a retype" (`pipeline.go:386-389`, check at `:428-430`;
`typesCompatible` relaxes only for timestamp precision, `:762-771`). The
stream-hierarchy design records the same rule: type drift → `SchemaMismatch`
(`docs/design/stream-hierarchy/design.md:312`). Schema evolution beyond what
Trino verifiably supports is explicitly out of scope
(`docs/requirements.md:231-236`). Consequence: **a channel's type is a fact
fixed at its first ingest**, exactly like the reserved dedup columns' type
("the column type is fixed per table at first msg_id ingest",
`docs/requirements.md:281`). Type evolution is therefore *not* a live concern
for data already on the ground — the type is already chosen and cannot drift.

### The type is dropped at catalog registration

The pipeline registers each channel after the load
(`pipeline.go:337-357`). The upsert input
(`store.TsChannelUpsert`, `redata-server/internal/store/store.go:244-258`)
carries name, unit, source column, iceberg column, row count, and time
bounds — **no type field**. `UpsertTsChannel`
(`redata-server/internal/store/timeseries.go:72-101`) writes exactly those.
The catalog table `redata_ts_channels`
(`redata-server/internal/store/migrations/00002_ts_metadata.sql:9-22`) has no
type column, and the `TsChannel` Go struct
(`store.go:203-229`) has no type field. `ChannelSpec.SQLType` is computed for
the DDL and then discarded.

### The read path casts every value to double

The plot query builds one `UNION ALL` branch per channel and casts the value
column: `cast(%s AS double) AS val`
(`redata-server/internal/series/series.go:219-224`). The rationale is in the
package comment (`series.go:204-210`): trino-go-client decodes Trino decimal
as a string and integer columns as int64, while `Assemble` only accepts
float64/null; the cast also unifies the branch types when one query mixes
decimal, integer, and double channels. Aggregation is the numeric envelope —
`min(val), avg(val), max(val)` per bucket (`series.go:226-228`,
REQ-ts.plot-resolution). `Assemble` rejects anything that is not float64 or
null (`series.go:304-313`), and `Result` carries `Values/ValuesMin/ValuesMax`
as `[]*float64` (`series.go:101-108`).

The stats path does the same: the sampling query casts the value to double
(`redata-server/internal/stats/sample.go:58`) and `parseRows` accepts only
float64/null (`sample.go:91-97`). Quantization detection
(`redata-server/internal/stats/quantize.go`) therefore runs on doubles — an
inherently-integer channel is indistinguishable from a float channel whose
values happen to be whole.

### The catalog and wire carry no type

GraphQL `RunChannel` (`redata-server/graph/schemas/schema.graphqls:59-86`)
exposes id, run, name, qualifiedName, stream, unit, sourceColumn, rowCount,
tsMin/tsMax, and the four stats fields — no type. `toModelRunChannel`
(`redata-server/graph/convert.go:135-161`) maps the catalog row and has
nothing more to give. `Series.values/valuesMin/valuesMax` are `[Float]`
(`schema.graphqls:151-158`). The schema defines an `Int64` scalar
(`schema.graphqls:1-2`) for row counts and sizes, but it marshals as a JSON
number and binds to Go `int` (`convert.go:148`) — it fixes the server-side
range, not JS-side exactness (see the precision precedent below).

### The frontend treats every channel as a float

`PlotChannel` (`redata-frontend/src/api/timeseries.ts:24-34`) and
`SeriesResult` (`timeseries.ts:168-190`) carry plain numbers; `seriesQuery`
selects `channel { id name unit }` plus the value arrays
(`redata-frontend/src/api/operations.ts:295-311`). Legend and readout values
go through `formatValue`
(`redata-frontend/src/components/seriesStyle.ts:41-46`): grouped with up
to 3 decimals, exponential for extremes, em dash for gaps —
a numeric-only formatter. The row model's kind is `'numeric'` only
(`rowModel.ts:11-13`), and `ROW_MIN_HEIGHT` is keyed by that single kind
(`rowModel.ts:50-52`). There is no code path that would render a channel
differently because it is an integer, a boolean, or an enum code.

### Ingest rejects non-numeric values today — on both sides

Server discovery rejects anything `sqlTypeOf` cannot map: booleans, strings,
dates, and extra timestamps are rejected by name
(`parquet.go:68-75`; the generic rejection is `parquet.go:342`,
"telemetry channels must be numeric"; date/time at `:321-322`; pinned by
`redata-server/internal/ingest/parquet_test.go:152-165`). The Python client
mirrors this: an all-integral (bool-free) channel is written as `pa.int64()`,
otherwise `pa.float64()`, and a boolean raises "telemetry channels are
numbers (booleans are not accepted)"
(`clients/python/src/redata/parquet.py:77-96`); the DataFrame path rejects
boolean dtype the same way (`parquet.py:194-198`). The client's query side
returns float64 (`clients/python/src/redata/models.py:126-142`). So int64 is
already a first-class *stored* type (via the client's int64 path and the demo
data), while boolean and enum/string channels are rejected end to end.

### Precedent: how reData has handled precision before

The timestamp-precision slice is the closest precedent, and its shape is
consistent:

- **Additive over breaking.** The µs query wire is an additive
  `timestampsUs` field; the epoch-seconds `timestamps` field is untouched
  (`docs/design/timestamp-precision/design.md:117-126`, Fork C). The
  plot-resolution envelope is additive `valuesMin`/`valuesMax` beside the
  existing avg `values` (`docs/design/plot-resolution/design.md:191-211`,
  Fork A). Mark lifted the wire-compatibility constraint for
  plot-resolution ("It's okay to change wire types right now - we haven't
  released yet", `docs/requirements.md:288`) — but the additive shape stood
  on design merit anyway.
- **Exact by construction where the magnitude allows.** "JSON numbers below
  2⁵³ are exact in every float64 parser — Python, Go, JS"
  (`docs/design/timestamp-precision/research/Timestamp precision
  spike.md:112-113`); the slice puts integer epoch-µs on the wire because
  it is exact by construction, where float epoch-seconds is only "exact by
  analysis" with a quantified noise budget (`spike.md:99-116`). Where
  exactness is impossible
  (epoch-ns as a JSON number, 2⁵³ ns ≈ 104 days), the answer is a split or
  string field, never a lossy number (`spike.md:118-130`;
  REQ-data.ns-precision, `docs/requirements.md:154`).
- **No migration of existing run tables.** Legacy `timestamp(3)` run tables
  keep their precision — "no migration machinery, no type-promotion gamble"
  (`docs/design/timestamp-precision/design.md:152-160`, D1); old runs keep the
  ms floor (REQ-data.us-precision, `docs/requirements.md:153`).

The pattern reData follows for precision decisions: **additive wire, exact
integers below 2⁵³, documented ceilings or split representations above, and
zero migration of existing per-run tables.**

## Options

### Option 1 — Iceberg typed per channel, end to end

Real column types per run table (already true) **plus** a typed read path:
the plot query stops casting to double, decodes int64/bool/string per channel
type, and the wire carries typed values.

**What it buys.** Full fidelity. int64 stays int64 to the client (exact past
2⁵³ via a string or split field, the ns-precision pattern); a boolean renders
as a boolean; an enum code can carry its label. The numeric-only ceiling is
removed, and the FPGA / enum / digital-bus expansion path gets a real
foundation instead of a seam with nothing to dispatch on.

**What it costs.**

- *Read path.* `BuildSQL`'s cast becomes type-aware; `Assemble` decodes
  int64/bool/string; the min/avg/max envelope is only meaningful for ordered
  numeric types. Booleans and enums need redefined bucket semantics (hold /
  last-value / mode for a digital lane) — a change to the plot-resolution
  contract, not just its implementation.
- *Per-type SQL must be live-verified.* Trino's numeric aggregates do not
  accept boolean, and boolean/varchar aggregate behavior on the pinned
  Trino 484 must be confirmed, not assumed. The project's discipline is to
  live-verify generated SQL before merge (plot-resolution D2 and
  timestamp-precision D5 both did); a typed read path multiplies that
  verification surface by the type set.
- *Wire.* `Series.values` is `[Float]` (`schema.graphqls:155-157`). Typed
  values need a union or parallel additive fields, rippling through the
  frontend, the Python client, the smoke tests, and snapshot replay.
- *Frontend.* `SeriesResult`, `formatValue`, and the row-kind seam all
  change; enum rows need a symbol table, and where that table lives is a
  config-agnostic question (below).
- *Stats.* Quantization and rate interpretation becomes per-type.
- *Ingest.* Boolean and enum/string columns must be accepted
  (`parquet.go:342`; client `parquet.py:89-93,194-198`) — which drags in the
  aggregation contract above.
- *Scale.* This is a multi-slice program (ingest acceptance + read path +
  wire + aggregation contract + frontend row kinds + stats), not a slice.

**Blast radius.** Largest: server (series, stats, ingest, schema), the
GraphQL wire, frontend, Python client, smoke/e2e.

**Migration.** None for run tables — they are already typed. The cost is
entirely in the read path and the contract, not in storage. That is the one
part that is cheap, and it is the part Option 2 also needs.

### Option 2 — float64 read path retained, type metadata in the catalog

The wire and the plot path stay exactly as they are (values cast to double,
min/avg/max envelope, `[Float]` fields). The catalog **records the Iceberg
column type** at registration, exposes it as an additive field, and the UI
uses it to format and interpret — integer channels render as integers, enum
channels can map codes to labels, boolean channels can render as digital once
ingest accepts them.

**What it buys.**

- The catalog records the fact Iceberg already holds; the information loss at
  registration stops. This is the cheapest, highest-leverage fix in the
  queue.
- Additive and low-risk: one nullable Postgres column, one nullable GraphQL
  field, no wire change, no run-table change, no ingest behavior change.
- Follows every precision precedent (additive, exact below 2⁵³, documented
  ceiling, no migration — see above).
- Gives the row-kind seam its dispatch input: enum / digital / numeric row
  kinds derive from the channel type.
- Is a **strict prerequisite for Option 1 later**: a typed read path resolves
  channels through the catalog (`series.go:154-172`, `resolve` →
  `GetTsChannel`), so the catalog type is the foundation Option 1 builds on,
  not a detour.
- int64 is exact below 2⁵³ on the existing Float wire — the `timestampsUs`
  rule (`spike.md:112-127`) — with a documented ceiling above.

**What it costs.**

- int64 past 2⁵³ still loses precision on read. Documented, same class as the
  ns-epoch wire problem; the spike's answer when a real channel needs it is a
  split/string field added then, not a guess now.
- Boolean and enum channels are **still not accepted at ingest** — Option 2
  alone does not open them. That is a decoupled decision (PDR question 1).
- Aggregation semantics for non-numeric data are unchanged (moot today since
  such channels are rejected; if bools open later, avg-of-bool is a duty
  cycle and avg-of-enum is meaningless — a future contract decision).
- An integer-channel display subtlety: the wire's `values` is the per-bucket
  **avg**, so an integer channel's centerline can be fractional (avg of
  [1,2] = 1.5). The type field tells the UI the *samples* are integers, not
  that every bucket value is; the formatting rule is a design detail to fix
  in the slice, not a blocker.

**Blast radius.** Small: server ingest registration + store + additive
GraphQL field + frontend formatting; the Python client optionally exposes the
type. No wire change, so no client breakage.

**Migration.** Additive column; existing channels backfilled from Iceberg
`SHOW COLUMNS` (`TableColumns`, `redata-server/internal/trino/client.go:135-169`
— already used by the evolve path at `pipeline.go:290`) or left NULL with a
graceful float fallback. No run-table touched.

### Option 3 — typeless catalog (status quo), document what breaks

Change nothing; write down the consequences.

**What it buys.** Zero cost now.

**What breaks (the documentation, made concrete).**

- *int64 precision loss is silent.* Past 2⁵³ the read path rounds with no
  catalog record and no documented ceiling — the one consequence the queue
  calls out by name.
- *Enum display is impossible.* Codes render as bare numbers; there is no
  label source and no field saying a channel is an enum.
- *Boolean semantics are lost.* Bools are rejected at ingest; users cast to
  0/1 and the intent (a digital state) is gone before it is stored.
- *The row-kind seam has nothing to dispatch on.* REQ-ts.row-types shipped a
  discriminator, but no catalog field says what a channel is, so the first
  non-numeric row kind has no input.
- *Aggregation for non-numeric data is undefined.* The min/avg/max contract
  has no answer for a bool or an enum; the question is deferred, not answered.
- *The frontend keeps treating every channel as a float*
  (`docs/requirements.md:212`) — the status quo the queue exists to move off.

**Blast radius.** None — it is the status quo. Its cost is the accumulated
deferral, not a change.

## Recommendation

**Option 2, scoped to the channels ingest already accepts** — record the
Iceberg column type in the catalog at registration, expose it additively, and
let the UI format and derive row kinds from it. Keep the float64 read path and
the min/avg/max wire. Treat boolean/enum ingest acceptance and non-numeric
bucket semantics as a **decoupled follow-up decision** that consumes the type
field, not as part of this slice.

Reasoning:

1. **The fix is at the drop, not the storage.** Storage is already typed; the
   type is discarded at registration (`pipeline.go:337-357`) and at read
   (`series.go:219-224`). Recording it at registration is the cheapest
   change that stops the loss, and it is the change everything else needs.
2. **The type is a stable fact, so recording it is safe.** Run tables are
   append-only per-run Iceberg tables; a channel's type is fixed at its first
   ingest and evolution never retypes (`pipeline.go:386-389`). The catalog
   column therefore records a semi-permanent fact — the same posture as the
   reserved columns' fixed type — and type evolution is not a live risk for
   existing data.
3. **It follows every precision precedent.** Additive over breaking; exact
   below 2⁵³ on the Float wire; documented ceiling above; zero migration of
   existing run tables (timestamp-precision D1/Fork C, plot-resolution Fork
   A, spike §4.1-4.2). reData has made precision decisions this shape twice
   already; a third in a different shape would be the outlier.
4. **It is a prerequisite, not a fork.** Option 1's typed read path resolves
   channels through the catalog, so the catalog type is the foundation Option
   1 builds on. Choosing Option 2 now keeps Option 1 open; choosing Option 3
   leaves Option 1 with nothing to build on.
5. **It gives the row-kind seam its input.** REQ-ts.row-types exists so enum /
   log / bus rows can be added without reworking the numeric path. Those
   kinds derive from the channel type; Option 2 supplies the derivation
   input without touching the wire or the numeric read path.
6. **Option 1 is the right end-state but the wrong next slice.** It is a
   multi-slice program (read path + wire + aggregation contract + frontend +
   stats + ingest acceptance), and the row slice just closed on a "no server
   change" constraint (`docs/design/row-plot/design.md:36`,
   `docs/requirements.md:298`). Sequencing a server-wide typed-read-path
   program now is a large ask; Option 2 is the conservative step that keeps
   the program available.

**What Option 2 does not solve** (stated so the recommendation is not
oversold):

- int64 exactness past 2⁵³ on the wire — a documented ceiling now; add the
  ns-precision split/string treatment if a real channel needs it.
- Enum labels — needs a symbol source, and where it lives is a
  config-agnostic question (PDR question 2).
- Boolean/enum ingest acceptance and non-numeric bucket semantics — the
  decoupled follow-up (PDR question 1).
- Non-numeric row rendering — the kind seam waits for both the type field and
  the ingest decision.

## Migration

If Option 2 is adopted, the path is additive end to end:

1. **Schema.** Goose migration `00009`:
   `ALTER TABLE redata_ts_channels ADD COLUMN value_type varchar(32)` —
   nullable; holds the normalized Iceberg/Trino column type (`integer`,
   `bigint`, `double`, `real`, `decimal(p,s)`; later `boolean`, `varchar`).
   Nullable means "not recorded" (legacy rows).
2. **Pipeline.** Persist `ChannelSpec.SQLType` (already computed,
   `parquet.go:32`) through `TsChannelUpsert` (`store.go:244-258`) into
   `UpsertTsChannel` (`timeseries.go:72-101`). One field added to each; the
   value is in hand at registration.
3. **Backfill.** A one-shot operator command (or lazy-on-read) fills NULL
   types from Iceberg via `TableColumns`/`SHOW COLUMNS`
   (`trino/client.go:135-169`) — the evolve path already proves this works
   (`pipeline.go:290`). Channels whose run table is unreachable stay NULL and
   fall back to float formatting (today's behavior). Lazy-on-read avoids an
   operator step but adds a lakehouse call to channel reads; the one-shot is
   simpler. Either is acceptable; the choice is a slice detail.
4. **GraphQL.** Additive nullable `valueType: String` on `RunChannel`
   (`schema.graphqls:59-86`; `convert.go:135-161`). Null on legacy/unrecorded
   channels — the same "null means not computed or unsupported" honesty the
   stats fields use (`schema.graphqls:70-84`).
5. **Frontend.** `PlotChannel`/`ChannelRow` gain an optional `valueType`
   (`timeseries.ts:24-34`); `formatValue` gains a type-aware path
   (`seriesStyle.ts:41-46`) — integer-typed channels render integer-valued
   buckets without spurious decimals and are flagged for future hold/step
   rendering; enum channels get label mapping once a symbol source exists.
6. **Python client.** Expose `value_type` on `RunChannel`
   (`models.py:98-107`, additive); `to_pandas` may honor it later
   (`models.py:126-142`, float64 today).
7. **Store the fact, derive the kind.** The catalog records the raw
   Iceberg/Trino type; the coarse display kind (int / float / decimal / bool /
   enum) is derived read-side. This avoids a second taxonomy in the catalog
   and keeps the catalog honest about what Iceberg holds. (Design note;
   confirmable at PDR.)

**What breaks in existing deploys: nothing.** An additive nullable column, an
additive nullable GraphQL field, no wire change, no run-table change, no
ingest behavior change. An old server ignores the new column; a new server
reads NULL as "unknown" and formats as float. The only operational step is the
optional backfill, and skipping it degrades gracefully to today's behavior.

## PDR questions

1. **Bucket semantics for non-numeric channels (sharpest — answer first).**
   When reData ingests a boolean or an enum-coded channel, what does a bucket
   mean? The min/avg/max envelope is a numeric contract: avg-of-bool is a
   duty cycle, avg-of-enum-code is meaningless, and Trino's numeric aggregates
   do not accept boolean at all. Does the float64 wire + avg envelope survive
   as the read contract for non-numeric channels (with hold/step rendering
   deferred to the row-kind seam), or does handling them require a typed read
   path (Option 1)? This answer sets the slice's scope and decides whether
   Option 2's "keep the wire" premise holds for the data Mark actually wants
   to ingest.

2. **Enum symbol table.** REQ-arch.config-agnostic says reData does not store
   vehicle configuration or mission parameters
   (`docs/requirements.md:156`). Is an enum's code→label map channel metadata
   (declared by the source at ingest, stored in the catalog) or external
   truth (resolved client-side / by analysis)? This decides whether enum rows
   can render labels in reData at all, and where the mapping lives.

3. **int64 wire ceiling.** Is "exact below 2⁵³, documented loss above"
   acceptable for the plot/query wire, or do real reData channels (cumulative
   counters, packed 64-bit words, ns-as-value) need the ns-precision
   split/string treatment now? The spike's rule was exact-by-construction or
   documented-degradation (`spike.md:99-130`) — which side of that line do
   reData's int64 channels fall on?

4. **Integer display.** The wire's `values` is the per-bucket avg, so an
   integer channel's centerline can be fractional (avg of [1,2] = 1.5). Should
   integer-typed channels render with integer formatting only when the bucket
   value is integer-valued (today's formatter behavior), or should the type
   switch the row to a hold/step rendering (Mark's FPGA step-rendering
   direction) that shows sample values rather than averages?

5. **Sequencing.** Does this land as a small additive slice now (catalog type
   + backfill + formatting), with boolean/enum ingest and non-numeric row
   kinds as the follow-up slice the row-kind seam waits for — or does Mark
   want the typed read path (Option 1) scoped as the next program, accepting
   the wire/contract change?

---

*Grounding read against `feature/row-plot` on 2026-12-10. No code, schema, or
wire was changed; this document is the only artifact.*
