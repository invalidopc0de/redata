# Python Reference Client & Message-Level Dedup (python-client) — Design Proposal

Status: Approved (PDR 2026-12-07 — rounds 1–2 folded in; implementation in
progress on `feature/python-client`)
Author: mark + Claude
Date: 2026-12-07
Design folder: `docs/design/python-client/` — this document and the frozen
`pdr.md` / `cdr.md` review records.

**Amendment (2026-12-09):** run properties joined the client surface —
`RunProperty(id, name, value)`, `Client.run_properties(run)` with
`run.properties()` sugar, version 0.2.0. Pyreviewer slice-3 PDR decision 2
(Mark) directed fixing the properties gap upstream rather than working
around it consumer-side; the `query.py` v1-surface comment is amended
accordingly (`system` remains out). No wire or behavior change elsewhere.

## Problem

reData is a self-hosted service, and its product model has three review
phases (README, `docs/requirements.md` vision). Phases 2 and 3 both need a
**client-side driver** that does not exist yet:

- **Phase 2 — automated review ("CI for data").** A run completes, analysis
  runs against its telemetry, results are recorded back. The Python client is
  this phase's foundation — it is the **recorder** (live telemetry push from
  test stands and HITL rigs over flaky connectivity) *and* the
  **analysis-driver** (it pulls data, computes, and — once the phase-2 objects
  land — writes results back).
- **Phase 3 — long-term trends.** The data-analyst stage queries across runs.
  The client is the phase-3 tool: a query abstraction the analyst uses without
  touching GraphQL.

The audience is decisive here: *"mechanical/ops people won't know how to query
GraphQL"* (requirements, REQ-ts.python-client source). The query abstraction is
first-class, not an afterthought.

**PDR round 1 (Mark, 2026-12-07) widened the slice.** The client must accept
**caller-supplied message ids from the telemetry source**, and dedup must
happen **at the message level, at the server**:

> "There's a world where different uploaders might be listening to data
> received at different rates, for example receiving telemetry over umbilical
> vs over RF. So a full 'chunk' might look differently, but the messages being
> dedupped is the important part."

Redundant recorders (umbilical + RF) deliver the **same messages** with
**different rates and different chunk boundaries**. A chunk-level dedup key
cannot catch cross-uploader duplicates when the chunks don't align — and the
current design (random-UUID `chunk_id` per flush) has exactly that hole, which
the repo already documents: *"exact-duplicate content without a shared chunkId
duplicates data"* (test-plan risk area; REQ-ts.idempotent-chunk covers retries
of one uploader's chunks, not redundancy across uploaders).

**PDR round 2 (Mark, 2026-12-07)** refined the key: message ids are unique
**per stream**, not globally — *"A single stream transmitter may keep a counter
for example"* — so two transmitters counting independently from 1 must never
suppress each other. The dedup key is therefore the pair `(stream_id, msg_id)`
(spike-verified, D11/D12). Round 2 also raised uint64-vs-string for the id
column; the analysis keeps string (D11). The same round clarified **stream
semantics**: a stream is a *logical* data stream — a group of channels sharing
sample timestamps from one source at one rate (a flight computer may have IMU
data, IMU health, GPS data, and motor-control command streams), not a
transport path; umbilical vs RF are delivery paths *of* a stream and share one
label (D11). Mark also decided the slice shape: **one slice** (server-first
commits).

So this slice has **two halves**:

1. **Server — message-level dedup:** the ingest pipeline learns a reserved
   `msg_id` column and dedups messages by it at load time.
2. **Client — the `redata` package:** the recorder/analyst surface that
   carries those ids and hides REST/GraphQL.

Today the server pipeline, REST upload, and browser upload UI are implemented
(REQ-ts.ingest-paths paths b and c), but **path (a) — client-library streaming
— is unimplemented**, and there is no message-level dedup at all.

## Requirements (see `docs/user-stories.md` and `docs/requirements.md`)

| Story / requirement IDs implemented | Notes |
| ----------------------------------- | ----- |
| US-ts.client-push, US-ts.client-upload, US-ts.client-query | The three client stories (phase 1 of this slice) |
| US-ts.redundant-upload | **New (PDR round 1)** — the server-side guarantee: each source message stored exactly once across redundant uploaders |
| REQ-ts.python-client | Umbrella (scope agreed 2026-12-07; msg_id support added in round 1) |
| REQ-ts.message-dedup | **New (PDR round 1)** — reserved `msg_id` column, MERGE dedup path, intra-chunk pre-check, per-run serialization, dedup-count observability |
| REQ-ts.idempotent-chunk, REQ-ts.ingest-paths | `chunk_id` = job-level retry idempotency; `msg_id` = row-level redundancy dedup — they compose (D3 + D12) |
| REQ-api.upload, REQ-ts.async-job | The upload contract (msg_id rides **inside the Parquet file** — no endpoint change) and the async-job machinery the dedup loads into |
| REQ-ts.plot-query, REQ-ts.channel-metadata, REQ-ts.browse-channels | The query API hides these GraphQL surfaces |
| REQ-auth.enforcement | Auth-provider hook ships against the still-open server |

**Scope change vs. round 0:** this is **no longer a client-only slice** — the
server ingest pipeline changes (that is the dedup work). One slice vs. two is a
PDR question (see "Scope & slice shape" below).

## Existing context

Server-pipeline internals the dedup work touches
(`redata-server/internal/ingest/pipeline.go`):

- `createRunTableSQL` — `CREATE TABLE iceberg.telemetry.run_<hex>
  (ts timestamp(3), <channel cols>)`, no WITH clause; the catalog default
  applies (spike-verified: existing run tables are **format_version = 2**).
- `insertSQL` — plain `INSERT INTO run (ts, …) SELECT … FROM
  staging.ingest.job_<hex>` (append).
- Staging: one hive external table per job over the staged parquet directory.
- Bounded worker pool (default 2); job lifecycle RECEIVED → INGESTING →
  COMPLETE/FAILED; server restart marks in-flight jobs FAILED "interrupted"
  (timeseries D8).
- The upload handler dedups on `chunk_id` **at request time** (200 existing
  vs 202 new) — job-level, before any worker runs.
- Schema discovery reads the Parquet footer; channel names are sanitized;
  channels upsert on `(run_id, name)`.

The REST/GraphQL wire contracts are otherwise stable; `msg_id` rides **inside
the uploaded Parquet**, so no endpoint signature changes (one new job field,
D15).

## Prior art

- **InfluxDB Python client** (from memory, unverified) — the closest analog on
  the client side: one `InfluxDBClient` exposing a write path and a query path,
  wire protocol hidden. **Adopt** the ergonomics (single client object; write
  and query concerns; points-in → rows-out). **Reject** the protocol (reData
  uses REST multipart + GraphQL) and the dependency model (httpx + pyarrow).
- **Iceberg MERGE-as-upsert** (from memory, unverified) — dedup/upsert against
  a lakehouse table via `MERGE … ON key` is standard practice (Iceberg v2,
  Delta, Hudi all offer forms of it). Trino 484's Iceberg MERGE is the
  in-stack instance — **spike-verified below**, which is what makes it the
  chosen mechanism rather than a hope.
- **D12's rejected alternatives** (timeseries design): raw-GraphQL-only
  delivery; per-language libraries now; PyPI now.
- **`scripts/smoke_timeseries.py`** — the in-repo reference for the exact wire
  patterns (multipart upload with `chunkId`, `ingestJobs` polling, `series`
  assertions) the client generalizes.

## Options considered

### Client shape

- **A (chosen): one sync Python package, GraphQL fully hidden.** `clients/python`,
  package `redata`; httpx + pyarrow core, pandas optional extra; sessions +
  upload + query behind one `Client`. Matches D12 + the scope round.
- **B: raw-GraphQL-only delivery** — rejected: fails the ops audience;
  re-implements retry/dedup/backpressure in every caller.
- **C: async-first (or sync + async) in v1** — rejected by the scope round
  (Mark, 2026-12-07): sync-only; async can ride a later slice against the same
  contract.
- **D: separate recorder and query libraries** — rejected: one package, one
  `Client` (D12); the halves share connection, auth hook, and models.

### Dedup mechanism (PDR round 1)

- **E1 (chosen): lakehouse-side MERGE dedup.** A reserved `msg_id` varchar
  column on the run table; the load path becomes
  `MERGE … ON msg_id WHEN NOT MATCHED THEN INSERT` when an upload carries ids.
  First-writer-wins; NULL ids always ingested. **Spike-verified on the pinned
  Trino 484** stack (spikes table below).
- **E2: anti-join INSERT** (`INSERT … WHERE msg_id NOT IN (SELECT …)`) —
  rejected: the same full-scan cost as E1 with weaker NULL semantics and no
  inserted-count reporting; E1's MERGE yields the dedup count for free (D15).
- **E3: Postgres msg_id registry + Go-side filtering** — rejected: forces the
  worker to read every staged row (against the bounded-memory streaming design,
  REQ-perf.bounded-memory) and re-stage filtered data; cross-system filtering
  fights the architecture.
- **E4: query-time dedup** — rejected: storage still duplicates; the ask is
  dedup at the server layer ("the messages being dedupped is the important
  part").
- **E5: chunk-level only (caller-supplied `chunk_id`, round-1 option A)** —
  rejected on Mark's own rationale: umbilical-vs-RF chunk boundaries differ, so
  a chunk key cannot catch cross-uploader duplicates.

## Proposed design

### Scope & slice shape

One slice, two halves, **server-first commits** — **decided (Mark, PDR round
2, 2026-12-07)**: the dedup pipeline lands and is verified against the live
stack before the client builds on it. Per-commit review cadence keeps the
combined diff digestible. (A two-slice split — server dedup → client — was
weighed and set aside: the halves are one feature for one story,
US-ts.redundant-upload, and the client's `msg_id` support is untestable
without the server path.)

### Package layout

```
clients/python/
  pyproject.toml          # package `redata`; deps httpx+pyarrow; [pandas] extra
  README.md               # install, quickstart, API reference (docs-site source)
  src/redata/
    __init__.py           # public exports: Client, models, exceptions
    client.py             # Client — connection, auth hook, top-level methods
    session.py            # Session — buffer, flush policy, backpressure, retry
    upload.py             # REST multipart upload + job handle (wait)
    query.py              # GraphQL wrappers (runs/runChannels/ingestJob/series)
    parquet.py            # pyarrow wide-format chunk writer; DataFrame → table
    models.py             # Run, RunChannel, IngestJob, Series (+ to_pandas)
    errors.py             # RedataError hierarchy
  tests/
    unit/                 # mocked-HTTP (httpx MockTransport) — no server needed
    integration/          # env-gated against a live stack (REDATA_TEST_SERVER_URL)
```

### Public API (sync)

```python
from redata import Client

c = Client("http://redata.example:18090")   # or base_url=None → $REDATA_URL
# c = Client(url, auth_provider=my_auth)     # optional seam (REQ-auth.enforcement)

# --- runs ---
c.runs()                            # -> list[Run]
run = c.create_run("static-fire-1")
run = c.run("static-fire-1")         # resolve by name or id

# --- live push (recorder; US-ts.client-push) ---
with c.session(run, stream="fc1.imu_data") as s:  # one session = one logical stream; the label stamps stream_id
    while rig.running:
        pkt = rig.read()
        # msg_id = the source's own per-stream message id (e.g. a counter);
        # stringified client-side. Omit it and rows ingest without dedup
        # (unchanged legacy behavior).
        s.push(pkt.t, {"thrust": pkt.thrust, "ego": pkt.ego}, msg_id=pkt.seq)
        # or s.push_many([(t, values), (t, values, msg_id), ...])
    # __exit__ → close() flushes the remainder

# --- recorded file / DataFrame (US-ts.client-upload) ---
job = c.upload_file(run, "recorded-2026-12-07.parquet")   # msg_id + stream_id columns pass through
job = c.upload_dataframe(run, df, stream_id="umbilical")  # df may carry msg_id/stream_id columns;
# the parameter stamps rows lacking a stream_id column; pandas via the extra
settled = job.wait(timeout=60)       # polls ingestJob(id); raises JobFailedError on FAILED
settled.deduplicated_rows            # how many rows this job dropped as duplicates (D15)

# --- query (analysis driver / phase 3; US-ts.client-query) ---
channels = run.channels()
series = c.series(channels, buckets=1200)          # auto range from ts_min/ts_max
series = c.series(channel, since="-1h")            # relative-time sugar
wide = series.to_pandas()                          # DataFrame(ts, <channel>…)
```

**Redundancy example (US-ts.redundant-upload):** one logical stream — say, a
flight computer's IMU data — arrives over two delivery paths, umbilical and
RF. Each path runs its own `Client`/`Session` against the same run **with the
same stream label** (`fc1.imu_data`; transport is not part of stream
identity), pushing the same source messages with their own per-stream
`msg_id`s. Their chunks do not align (different rates); the server stores
each `(stream_id, msg_id)` **once** (first-writer wins), and each job reports
how much it deduplicated. The same flight computer's GPS data stream runs as
a **separate session with a separate label** (`fc1.gps_data`) — its independent
counter never suppresses the IMU data's messages.

### Key design decisions — client

- **D1 — sync-only (httpx.Client).** Scope round, 2026-12-07. One HTTP client,
  one test matrix; the `Session` buffer is plain in-memory state (no asyncio).
- **D2 — session buffer + flush policy.** `Session` accumulates samples
  client-side. Flush when **≥ `flush_rows`** (default 1,000,000) **or ≥
  `flush_interval`** (default 30s) elapsed, and always on `close()`. Each
  flush serializes a **snappy Parquet chunk** in the server's wide format
  (REQ-data.parquet: one timestamp column + numeric value columns — plus the
  reserved `msg_id` + `stream_id` columns when samples carry ids, D11-server).
- **D3 — fixed client-minted `chunk_id` per chunk (timeseries D11).** The
  `chunk_id` is minted when a chunk is cut and **reused across retries** of
  that chunk, so a network blip re-sends the same id and the server returns the
  existing job (200) instead of ingesting twice. `session_id` (one per
  `Session`) groups a source's flushes — a proto-stream; the session's `stream`
  label (D11-server) is the v1 binding of that proto-stream, stamped as
  `stream_id` on every flush — **one session carries one logical stream**
  (channels co-timestamped at one rate; the wide-row model): a second rate or
  channel group is a second session with its own label, matching the streams
  model. **Composition:**
  `chunk_id` makes one uploader's retries idempotent; `msg_id` (server, D12)
  makes redundancy across uploaders idempotent. They are orthogonal and stack.
- **D4 — blocking backpressure, never silent loss.** The buffer is bounded
  (`max_buffer_rows`). When the endpoint is unreachable and the buffer is past
  the cap, `push()` **blocks with a warning** rather than dropping samples
  (HITL correctness over liveness). Uploads retry with **exponential backoff +
  jitter**. Operators see failures; data does not evaporate.
- **D5 — `SchemaMismatch` surfaced from the server.** A run's Iceberg table
  schema is fixed by its first chunk. If a later push uses a different channel
  set or an incompatible type, the ingest job FAILS with the server's verbatim
  error; the client raises `SchemaMismatch` carrying it. Additive channel
  evolution beyond that is a follow-up, not a v1 promise (timeseries design).
- **D6 — `wait()` job helper.** `upload_file`/`upload_dataframe`/a flush return
  an `IngestJob`-style handle; `wait(timeout)` polls `ingestJob(id)` until
  COMPLETE/FAILED (or timeout) and returns the settled job, raising
  `JobFailedError` with the server's error text on failure. The handle exposes
  `deduplicated_rows` (D15). Closes the *upload → queryable → analyze* loop.
- **D7 — DataFrame ingest through the same writer.** `upload_dataframe(run,
  df)` converts the DataFrame to the wide Parquet chunk and uploads it via the
  same path as `upload_file`. pyarrow stays core; pandas is imported lazily so
  the **extra** is only required for this method (and `Series.to_pandas()`). A
  `msg_id`/`stream_id` column in the DataFrame passes through (stringified);
  the `stream_id` parameter (or column) stamps rows (D11-server).
- **D8 — GraphQL fully hidden, sane defaults.** `series()` without an explicit
  range auto-derives it from the channel's `ts_min`/`ts_max`; buckets default
  to 1200 and are clamped per the server rule; `since="-1h"`-style relative
  times are resolved client-side. Unknown run/channel raises a typed error, not
  a silent empty.
- **D9 — auth-provider hook (seam only).** `Client(url, auth_provider=…)`, an
  optional callable that can attach credentials to each request. The server is
  **open** in v1 (REQ-security.no-auth); the hook exists so client v1 ships
  auth-aware and the auth slice can land server-side enforcement without a
  client change (REQ-auth.enforcement sequencing). No OIDC flow in v1.
- **D10 — single time axis.** v1 pushes one timestamp per sample (the server's
  wide format). The API is shaped so the streams/time-domains direction
  (REQ-stream.*) can extend it without rework; `session_id` is the seam that
  already groups a source.

### Key design decisions — server message dedup (new in PDR round 1)

- **D11 — reserved `msg_id` + `stream_id` columns; the dedup key is the pair.**
  An upload's Parquet may carry columns named exactly `msg_id` and `stream_id`
  (case-sensitive; no unit suffix). **Message ids are unique per stream, not
  globally** (Mark, PDR round 2: *"A single stream transmitter may keep a
  counter for example"*) — two transmitters counting independently must never
  suppress each other, so the dedup key is `(stream_id, msg_id)`. Contract:
  a file carrying `msg_id` must also carry `stream_id`; rows with non-NULL
  `msg_id` must have non-NULL `stream_id` (violations fail the job loud at the
  pre-check, D13); `stream_id = ''` denotes the single implicit stream
  (run-wide scope — the simple one-transmitter case). **Stream semantics
  (Mark, round 2):** `stream_id` names a *logical* data stream — a group of
  channels sharing sample timestamps from one source at one rate, the
  REQ-stream.model stream (a flight computer's IMU data, IMU health, GPS
  data, motor-control command streams) — **not** a transport path: umbilical
  vs RF are delivery paths of the same stream and share one label, so the key
  is transport-agnostic. Streams are unique **per system** (Mark, round-2
  clarification): labels namespace by device with a dot convention —
  `fc1.imu_data`, `fc2.imu_data` for a system with two flight computers —
  and runs inherit that namespace through their system association. The same
  label denotes the same logical stream **across runs of that system**
  (identity, not dedup scope: dedup stays per run table — a re-run legitimately
  repeats counters). The convention is guidance, not enforced — labels are
  opaque to the server. When the streams schema lands, the label binds to the
  real stream entity (streams compat below). **Type: string (UTF8)
  for both** — clients stringify (`str()`; int accepted, float/bool rejected
  client-side with a clear error). Type analysis (uint64 raised in round 2):
  Parquet dictionary/delta encoding keeps sequential-counter strings compact
  (bigint-territory storage), MERGE cost is scan-dominated either way, string
  is **redundancy-forgiving** (uploader A's int `42` ≡ uploader B's `"42"` —
  a forgiving key is exactly what cross-uploader dedup needs), and it covers
  non-integer id spaces (UUIDs, hex frame ids). The column type is fixed per
  table at the first msg_id ingest (the D5 schema-fix rule) — a semi-permanent
  choice that favors the universal type. uint64 remains a valid opt-in if an
  entire ID space is integer and maximum compactness is wanted. Discovery
  **excludes** both columns from channels (not registered, not unit-split, not
  counted in rowCount); the staging DDL carries them through verbatim. A
  source column resolving to the channel name `msg_id`/`stream_id` (including
  unit forms) is **rejected at ingest with a clear error** — a reserved-name
  collision fails loudly, never silently remaps.
- **D12 — MERGE-based dedup load path (spike-verified).** When the discovered
  schema carries `msg_id`, the worker loads with:

  ```sql
  MERGE INTO iceberg.telemetry.run_<hex> t
  USING staging.ingest.job_<hex> s
  ON t.msg_id = s.msg_id AND t.stream_id = s.stream_id
  WHEN NOT MATCHED THEN INSERT (ts, msg_id, stream_id, <channels>)
  VALUES (s.ts, s.msg_id, s.stream_id, <channels…>)
  ```

  (Sketch is schematic on the staging side: staging columns keep the exact
  parquet names — the time column is the source's own name, mapped onto the
  run table's `ts` by the same rule as the plain INSERT. The literal
  `s.ts` reading failed live during implementation — "Column 's.ts' cannot
  be resolved" — and the fix is the mapping rule, not the semantics.)

  Spike-verified semantics on Trino 484 + Iceberg v2 (2026-12-07, including
  the two-column ON): an existing `(stream_id, msg_id)` pair is **skipped**
  (first-writer-wins; target values are never updated), a new pair inserts,
  **the same `msg_id` under different `stream_id`s both insert** (per-stream
  uniqueness), the `''` stream scope dedups run-wide, and **NULL-`msg_id` rows
  are always inserted** (NULL never matches; stored as true NULL). Uploads
  **without** `msg_id` take the plain-INSERT path — **existing behavior is
  unchanged** for every current uploader.
- **D13 — intra-chunk pre-checks (fail loud).** Spike finding: MERGE evaluates
  matches against the snapshot at start — **two rows sharing one new
  `(stream_id, msg_id)` pair inside a single chunk are both inserted**. A
  repeated pair within one upload is a source-contract violation, so the
  worker pre-checks the staging table before merging and **fails the job with
  a verbatim error**: (1) duplicate pairs — `GROUP BY stream_id, msg_id
  HAVING count(*) > 1` over non-null ids, naming up to N duplicate keys;
  (2) contract violations — rows with `msg_id IS NOT NULL AND stream_id IS
  NULL`.
- **D14 — per-run ingest serialization.** Spike finding: two **concurrent**
  MERGEs inserting the same new id → Iceberg **detects the commit conflict**
  ("Found conflicting files that can contain records matching
  ref(name=\"msg_id\")…") — no silent duplicates, but the losing job
  **fails**. The umbilical+RF scenario is precisely concurrent redundant
  uploaders, so failed-job thrash is unacceptable: the worker pool processes
  **at most one job at a time per run**; cross-run parallelism is unchanged
  (pool default 2). This also removes adjacent races (concurrent channel
  upserts, concurrent ALTERs). Restart semantics unchanged (timeseries D8:
  in-flight → FAILED "interrupted").
- **D15 — dedup observability.** A deliberate drop must be visible ("operators
  see failures" extends to "operators see dedup"):
  `deduplicated_rows = staged_rows − inserted_rows` — staged rows from the
  Parquet footer (already read during discovery), inserted rows from Trino's
  MERGE result (the CLI reports "MERGE: N rows"; verifying
  `trino-go-client`'s `RowsAffected` exposure is an implementation-time check).
  Persisted on the job (migration `00005`:
  `redata_ts_ingests.deduplicated_rows`) and exposed as
  `IngestJob.deduplicatedRows: Int64`; the client's job handle surfaces it.
  **De-scopable to server-log-only** if the migration + schema delta is judged
  too heavy for v1 — PDR question.
- **D16 — existing-table adoption.** New tables include `msg_id varchar` at
  creation when a msg_id-carrying ingest is discovered. Pre-existing run
  tables adopt the column via `ALTER TABLE … ADD COLUMN msg_id varchar` on the
  first msg_id-carrying ingest — **spike-verified** on Trino 484 (this also
  closes the timeseries design's unverified additive-evolution spike item).
  Format version is a non-issue: the catalog default is already v2 (verified on
  existing run tables), which MERGE requires.
- **Cost honesty.** MERGE's `ON` clause scans the target's `msg_id` per ingest
  (Iceberg has no secondary index) — inherent to any dedup-against-the-table
  design (E2 carries the same cost). Fine at dev-verified scale; at the ≥100M
  extrapolation horizon the per-chunk scan grows — future optimizations
  (summary sidecars, dedup-at-compaction) are follow-ups, not v1 promises.
- **Streams compat.** REQ-stream.model records "a stream may be ingested via
  multiple *sources* (redundancy at the source level)" — msg_id dedup is the
  v1 instantiation of that redundancy. The streams slice should subsume or
  generalize it (a stream's message key is the natural dedup unit), not add a
  parallel mechanism.

### Error handling

Client hierarchy under `RedataError`: `RedataConnectionError` (network/
unreachable — retried by the session, surfaced once retries exhaust),
`RedataHTTPError(status, body)` (non-2xx; maps REST 400/404/413/502 and
GraphQL error semantics), `NotFoundError`, `SchemaMismatch` (D5),
`JobFailedError` (a FAILED job — verbatim server text). Server-side job errors
surfaced through `wait()`: schema mismatch, intra-chunk duplicates (D13),
oversize/bad-magic (existing 4xx/502 semantics). With D14 serialization,
commit-conflict failures should not occur in normal operation; if one appears
(a bug), it surfaces as `JobFailedError` with Trino's verbatim text.

## Interface contracts

| Contract | Direction | Definition | Status |
| -------- | --------- | ---------- | ------ |
| Python client package `redata` | exposes | `Client`, `Session` (`push(t, values, msg_id=None)`, `push_many`), models (`Run`, `RunChannel`, `IngestJob`, `Series`), exceptions; sync; pip git-install (`#subdirectory=clients/python`); pandas optional extra | proposed |
| Message-dedup contract | exposes | Reserved `msg_id` + `stream_id` columns (exact names, string); dedup key `(stream_id, msg_id)` — per-stream uniqueness, `''` = single implicit stream; MERGE dedup semantics (first-wins per stream; NULL msg always ingested); intra-chunk dup pairs or contract violations → FAILED verbatim; per-run serialized ingest | proposed (mechanism spike-verified 2026-12-07, incl. two-column ON) |
| `IngestJob.deduplicatedRows` | exposes | GraphQL field + `redata_ts_ingests.deduplicated_rows` (migration `00005`) | proposed (pending the D15 de-scope decision) |
| REST upload | depends | `POST /api/v1/runs/{runId}/timeseries` (REQ-api.upload) — unchanged; msg_id rides inside the Parquet file | implemented (server) |
| GraphQL queries | depends | `runs`, `run`, `runChannels`, `ingestJobs`, `ingestJob`, `series`, `createRun` | implemented (server) |
| Trino SQL | depends | + MERGE builder (D12), staging pre-check query (D13), `ALTER TABLE ADD COLUMN` (D16) — all spike-verified statement shapes | proposed |
| Parquet wide format | depends | REQ-data.parquet + the reserved `msg_id` string column | implemented + extension |

## Data flow

![Message-level dedup data flow](dataflow.svg)

<details>
<summary>d2 source — canonical; regenerate the SVG with `d2` (v0.10.1)</summary>

```d2
direction: right

stand: "Test stand — redundant recorders (umbilical + RF)"
ca: "redata Client A"
cb: "redata Client B"
buf: "Session buffers (per uploader)"
pq: "Parquet chunks: ts + msg_id + stream_id + channels"
rest: "REST /api/v1/runs/{id}/timeseries"
server: "reData server (chunk_id dedup: 202 new, 200 existing)"
queue: "per-run ingest queue (one job at a time per run)"
job: "Ingest worker"
stg: "hive staging table"
pre: "pre-check: intra-chunk duplicate pairs + contract violations?"
fail: "job FAILED — verbatim error naming the dups"
merge: "Trino MERGE INTO run USING staging ON (stream_id, msg_id)"
lake: "Iceberg run table (msg_id varchar, format v2)"
gql: "GraphQL /query"
analyst: "Analyst (notebook / script)"

stand -> ca: "same messages, different rates"
stand -> cb: "same messages"
ca -> buf: "push(t, values, msg_id); session stamps the stream label"
cb -> buf: "push(t, values, msg_id); session stamps the stream label"
buf -> pq: "flush (fixed chunk_id per chunk)"
pq -> rest: "multipart upload"
rest -> server: "stream to staging (job row)"
server -> queue: "enqueue"
queue -> job: "serialized per run (no concurrent merges)"
job -> stg: "external table over staged dir"
job -> pre: "msg_id column present?"
pre -> fail: "violations found"
pre -> merge: "clean chunk"
merge -> lake: "insert only rows whose (stream_id, msg_id) pair is new (NULL msg always; first writer wins per stream)"
merge -> job: "inserted count becomes deduplicatedRows on the job"
job -> lake: "msg_id absent: plain INSERT (unchanged)"
analyst -> gql: "series(...)"
gql -> lake: "Trino downsample"
gql -> analyst: "Series (.to_pandas())"
```

</details>

### Flow description

1. **Redundant recording.** The umbilical and RF recorders each feed their own
   `redata` client; both push the same source messages with their own
   `msg_id`s. Flushes become Parquet chunks (`ts` + `msg_id` + channel cols),
   each carrying a fixed `chunk_id` (retry idempotency), uploaded through the
   unchanged REST endpoint — chunk-level dedup (202/200) still applies.
2. **Serialized load.** Jobs enter the per-run queue; the worker processes one
   job at a time per run (D14). For a msg_id-carrying chunk: a pre-existing
   table adopts the column once (D16), the pre-check rejects intra-chunk
   duplicates (D13), and MERGE inserts only rows whose `msg_id` is new — NULLs
   always, first-writer-wins (D12). The job records `deduplicated_rows` (D15).
3. **Query.** Unchanged: `series()` → GraphQL → Trino downsample →
   `Series`/DataFrame. Dedup is transparent to readers — every message appears
   exactly once.
4. **Error/edge paths.** Intra-chunk duplicates → job FAILED verbatim (D13);
   schema change → `SchemaMismatch` (D5); no `msg_id` anywhere → plain INSERT
   (legacy path unchanged); network down → retry with the same `chunk_id`
   (D3); past the buffer cap → block + warn (D4); 4xx → typed client error.

## Spikes and unknowns

Spike performed 2026-12-07 against the dev compose stack (Trino 484 + Iceberg
on the JDBC/Postgres catalog + SeaweedFS), in a scratch schema
(`iceberg.spike`, dropped afterwards). Query outputs are summarized; the
evidence is reproducible by re-running the same statements.

| Unknown / risk | Spike performed? | Learning | Impact on design |
| -------------- | ---------------- | -------- | ---------------- |
| MERGE dedup on Trino 484 + Iceberg | **yes (2026-12-07)** | Dedup verified: an existing `msg_id` is skipped (first-wins; target row untouched), a new id inserts, NULL `msg_id` always inserts (stored as true NULL — `msg_id IS NULL` verified). Syntax: `MERGE … USING (…) AS s(cols) ON t.msg_id = s.msg_id WHEN NOT MATCHED THEN INSERT (cols) VALUES (s.…)`; a bare `INSERT *` is rejected by the parser | D12 confirmed; `insertSQL` grows a MERGE variant |
| Stream-scoped dedup (two-column MERGE ON) | **yes (2026-12-07)** | `ON t.msg_id = s.msg_id AND t.stream_id = s.stream_id` verified: same pair skipped (first-wins); the same `msg_id` under different streams **both insert**; `''` scope dedups run-wide; NULL `msg_id` always inserts | D11/D12 per-stream pair key confirmed |
| Iceberg format version on this stack | yes | Catalog default is **v2**; existing `run_*` tables verified `format_version = 2` | No format migration needed (MERGE requires v2) — D16 simplified |
| Intra-chunk duplicate `msg_id`s | yes | MERGE inserted **both** rows (matches evaluate against the start snapshot) — no intra-batch dedup | D13 pre-check is required and fails the job loud |
| `ALTER TABLE ADD COLUMN msg_id` | yes | Works on v2 tables (closes the timeseries design's unverified additive-evolution spike item) | D16: existing run tables adopt the column, no manual migration |
| Concurrent MERGEs, same new id | yes | Iceberg **detected the commit conflict** ("Found conflicting files that can contain records matching ref(name=msg_id)"); count stayed 1 (no silent duplicates) but the losing query **failed** | D14 per-run serialization removes the failed-job class |
| MERGE inserted-row count | yes | Trino reports "MERGE: N rows" (inserted count) | D15's count is cheap: staged − inserted |
| MERGE scan cost | analysis | The `ON` clause scans the target's `msg_id` per ingest (no secondary index in Iceberg) — inherent to dedup-against-table | Honest cost note; ≥100M horizon flagged; optimizations are follow-ups |
| `trino-go-client` RowsAffected exposure | no | — | Verify at implementation (D15); CLI/REST show the count, the Go driver path needs a one-line check |
| Per-run serialization scheduling | no | — | Code-level worker-pool change; unit-tested (D14) |
| pyarrow `msg_id` column write + stringification | no | — | Client-side; simple but tested (D7/D11) |

## Test strategy (see `docs/test-plan.md`)

The authoritative plan + traceability matrix live in `docs/test-plan.md`
(rows `REQ-ts.message-dedup` and `REQ-ts.python-client`). Summary for the
reviewer:

- **Go unit (no stack):** MERGE SQL builder (column mapping; msg_id-present
  branch), pre-check SQL, dedup-count math, discovery's reserved-name exclusion
  + collision rejection, serialization scheduler (one job at a time per run;
  cross-run parallel).
- **Python unit (mocked HTTP):** the client suite above plus `msg_id`
  pass-through (push arg, DataFrame column, stringification, None → NULL).
- **Store/handler:** migration `00005`; `deduplicatedRows` resolver mapping.
- **Integration (live stack, env-gated):** overlapping differently-chunked
  uploads → each `(stream_id, msg_id)` pair exactly once + counts reported;
  **same `msg_id` under different streams → both ingest** (per-stream
  uniqueness); concurrent same-run uploads → serialized, no conflict failures;
  NULL-msg rows always ingested; intra-chunk dup pairs → FAILED verbatim;
  msg_id without stream_id (or NULL stream_id with non-NULL msg_id) → FAILED
  verbatim; a pre-existing table adopts the columns via ALTER; plain-INSERT
  regression (no-msg_id uploads unchanged).
- **Client integration:** push with `msg_id` → job COMPLETE → data queryable;
  `deduplicated_rows` visible on the handle.
- **Highest-risk paths:** dedup correctness under redundancy + serialization
  (D12/D14) and the pre-check (D13) — all carry explicit tests.
- **Passing** means: the `clients/python` suites and the Go integration checks
  green on the committed tree; every matrix row for the two REQs passes or
  carries an accepted rationale.

## Implementation deviations

Implementation followed the design; the recorded deviations are refinements
made during review round 3 (CR-3) and the server-gap work, not retreats from
approved decisions:

1. **Error hierarchy (design "Error handling")** — implemented as named:
   `RedataConnectionError` (transport/malformed only), `RedataHTTPError(status,
   body)` (every non-2xx on both endpoints; `status`/`body` exposed for
   programmatic branching), `NotFoundError`, `SchemaMismatch`, `JobFailedError`.
   Three classes the design's list did not name were added, all under
   `RedataError`: `ApiError` (HTTP-200 GraphQL `errors` arrays — the design
   folds "GraphQL error semantics" into `RedataHTTPError`, but GraphQL errors
   arrive without a non-2xx status, so they need their own class), `UploadError`
   (the upload/session-facing aggregate: retries exhausted, or a buffer that
   could not be drained), and `JobTimeoutError` (D6 describes the behavior;
   the class names it). An unknown *channel* in `series()` surfaces as
   `ApiError` (the server's GraphQL "channel not found"), while unknown
   run/job references raise `NotFoundError` — the split is documented in
   `Client.series`.
2. **`close()` failure keeps the session open** (D4 refinement): a `close()`
   whose drain fails raises `UploadError` but leaves the session open — a
   later `close()`/`flush()` retries the drain under the same fixed
   `chunk_id` (retry-until-success idempotency). The original reading stranded
   data behind a closed flag the error message implied was recoverable
   (CR-3-1); the message now says the data stays buffered and the session
   open.
3. **numpy scalars accepted for `msg_id` and channel values** (D11/D7):
   `numbers.Integral` (minus bool) for `msg_id`, `numbers.Real` (minus bool)
   for values — telemetry code runs on numpy, and `np.int64` is not an `int`
   subclass (CR-3-5). The pandas path was always safe (`tolist()` converts).
4. **Zero-channel chunks rejected client-side** (D13's fail-loud-early
   stance): `Session.push` rejects an empty `values` dict and
   `dataframe_to_chunk` rejects a DataFrame with no value channels — both
   mirror the server's discovery guard ("file has no value channels") so the
   mistake fails before the upload instead of as a doomed job (CR-3-6).
5. **Input validation stays Pythonic**: argument validation raises
   `ValueError` (closed-session use `RuntimeError`), not `RedataError` —
   `RedataError` covers the wire-facing failures; the docstrings and README
   say so (CR-3-3).
6. **Client drops `run_id` from `RunChannel`/`IngestJob`** (server gap S-1,
   see the review register): the schema declared `run: Run!` but the server
   deliberately left it nil, so selecting `run` failed; the field was
   redundant anyway (a caller always holds the `Run`). Mark directed the
   server fix folded into this slice (`95208dc`: the resolvers now populate
   `run` on channels, jobs, and properties — the non-null contract kept, no
   schema change). The client still omits the redundant field; the S-2/S-3
   gaps stay recorded for a follow-up decision.

## Requirements traceability (see `docs/test-plan.md`)

The matrix mapping every requirement to its verifying check(s) is maintained in
`docs/test-plan.md` (rows `REQ-ts.message-dedup`, `REQ-ts.python-client`); it
is the required CDR artifact and is not copied here.

## Reviews (see `pdr.md` / `cdr.md` in this folder)

| Review | Record   | Date | Outcome |
| ------ | -------- | ---- | ------- |
| PDR    | `pdr.md` |      | Round 1 (2026-12-07): two directives — caller-supplied source message ids with **message-level** server dedup (path B; chunk-level rejected on the umbilical-vs-RF rationale), and render-and-embed for d2 diagrams (applied to plot-link on develop; this doc embeds `dataflow.svg`). Round 2 (2026-12-07): slice-shape explanation requested; directive — message ids unique **per stream** (transmitter-counter example) → key becomes `(stream_id, msg_id)`, two-column MERGE spike-verified same day; uint64-vs-string raised → analysis keeps string (D11). Round-2 clarification (same day): stream = *logical* data stream (flight-computer IMU data / IMU health / GPS / motor-control example), not a transport path — umbilical/RF are delivery paths sharing one label; one session = one stream. Clarification 2 (same day): streams are unique per **system** — label convention `<device>.<stream>` (`fc1.imu_data`, `fc2.imu_data`); the same label denotes the same logical stream across runs of a system (identity — feeds phase-3 cross-run correlation; dedup scope stays per run table). **Slice shape decided: one slice** (server-first commits). Decisions confirmed at the verdict (Mark, 2026-12-07): serialization (D14), fail-loud pre-checks (D13), reserved names + string type (D11), `deduplicatedRows` in v1 (D15). **PDR passed 2026-12-07** — frozen record: `pdr.md`. |
| CDR    | `cdr.md` | 2026-12-07 | Round 1 (2026-12-07): presented in two parts — the initial package, then the final package after Mark's three decision-form calls (S-1 folded into the slice and closed; R2-G-2 interpretation accepted; architecture.md drafted; S-2/S-3 recorded without follow-up). Four code-review rounds, Phase 5 gate passed, register frozen. Directed additions recorded: the S-1 server fix, the release-time benchmark stress test, and the vehicle-shape directive (next slice). **CDR passed 2026-12-07** — Mark Saunders: "Let's pass the CDR on the python-client and then immediately start fixing that." Frozen record: `cdr.md`; verification addendum appended in Phase 7. |
