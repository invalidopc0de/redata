# Python Reference Client (python-client) — Design Proposal

Status: Draft (PDR pending)
Author: mark + Claude
Date: 2026-12-07
Design folder: `docs/design/python-client/` — this document and the frozen
`pdr.md` / `cdr.md` review records.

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

Today the server pipeline, REST upload, and browser upload UI are implemented
(REQ-ts.ingest-paths paths b and c), but **path (a) — client-library streaming
— is unimplemented** (REQ-ts.ingest-paths status: "client-library streaming
pending (REQ-ts.python-client)"). There is no supported way for a stand's DAQ
code to push live data, or for an analyst to query runs/channels/series from
Python, short of hand-writing GraphQL and multipart requests.

This slice builds that client: `clients/python`, package `redata`.

## Requirements (see `docs/user-stories.md` and `docs/requirements.md`)

| Story / requirement IDs implemented | Notes |
| ----------------------------------- | ----- |
| US-ts.client-push, US-ts.client-upload, US-ts.client-query | The three user-level stories (written this slice) |
| REQ-ts.python-client | Umbrella requirement (scope agreed 2026-12-07) |
| REQ-ts.idempotent-chunk, REQ-ts.ingest-paths | Client-library streaming is ingest path (a) |
| REQ-api.upload, REQ-ts.async-job | REST upload contract + async job the client drives |
| REQ-ts.plot-query, REQ-ts.channel-metadata, REQ-ts.browse-channels | The query API hides these GraphQL surfaces |
| REQ-auth.enforcement | Auth-aware hook ships against the still-open server |

Out-of-scope items live in `docs/requirements.md` under "Out of scope"
(CSV ingest, PyPI publication, streams/multi-time-domain, plot-snapshot
helpers — see below).

## Existing context

- **The server contract is stable and implemented.** This is a **client-only
  slice**: no Go/GraphQL/schema changes are expected. The client depends on
  - REST upload: `POST /api/v1/runs/{runId}/timeseries`, multipart
    (`file`, optional `timeColumn`, `chunkId`, `sessionId`) → `202`+`{id,
    status}` for a new job, `200`+existing job for a repeated `chunkId`,
    `400/404/413/502` error semantics (REQ-api.upload).
  - GraphQL: `runs`, `run(id)`, `runChannels(runId)`, `ingestJobs(runId)`,
    `ingestJob(id)`, `series(input)`, `createRun(input)` (REQ-api.graphql +
    REQ-api.graphql-timeseries).
- **Two decisions are already made** and this slice implements them rather than
  re-litigating:
  - **D11 (timeseries design): chunk idempotency.** Every flush carries a
    client-minted UUID `chunk_id`; the server dedups on it (a repeat returns
    the existing job, 200). Rejected: content hashing (costly at GB scale) and
    server-minted ids (useless across a dead connection).
  - **D12 (timeseries design): client shape.** One Python package in the
    monorepo, package `redata`, core deps `httpx` + `pyarrow`, pandas an
    optional extra; ingest **and** query API; git-install first, PyPI deferred.
- **Prior art in-repo:** `scripts/smoke_timeseries.py` already exercises the
  exact wire patterns the client must generalize — multipart upload with
  `chunkId`, `ingestJobs` polling to settle, `runChannels`, and `series`
  bucket assertions. It is the reference for "what a correct caller does."

## Prior art

- **InfluxDB Python client** (from memory, unverified) — the closest analog:
  one `InfluxDBClient` exposing a write path (`write_api.write_point`) and a
  query path (`query_api.query`), with the wire protocol hidden. **Adopt** the
  ergonomics (a single client object; separate write and query concerns;
  points-in → rows-out). **Reject** the protocol (reData uses REST multipart +
  GraphQL, not the line protocol) and the dependency model (we stay on
  httpx + pyarrow, not a generated client).
- **D12's rejected alternatives** (timeseries design): raw-GraphQL-only
  delivery (fails the ops audience); per-language libraries now (the contract
  is documented, Python is the reference first); PyPI publication now
  (distribution decisions deferred — git-install first).
- **Nothing to reuse code-wise** — reData has no client today; `clients/` does
  not exist yet. The client is new code against a fixed contract.

## Options considered

### Option A: one sync Python package, GraphQL fully hidden (chosen)
- `clients/python`, package `redata`. Core deps `httpx` + `pyarrow`; pandas an
  optional extra. Three surfaces behind one `Client`: **sessions** (buffered
  live push), **upload** (recorded file or DataFrame), **query** (runs /
  channels / series). Sync-only in v1.
- **Pros:** matches D12 + the scope round; one import, one mental model; the
  ops audience never sees GraphQL or multipart; idempotent retries and
  backpressure live in one place.
- **Cons:** a sync-only surface will not fit an asyncio-native DAQ rig (those
  callers block a thread); deferred to a later slice.

### Option B: raw-GraphQL-only delivery
- Ship thin GraphQL helpers and document queries; no push/query abstraction.
- **Rejected:** fails the stated audience ("won't know how to query GraphQL");
  re-implements retry/dedup/backpressure in every caller.

### Option C: async-first (or sync + async) in v1
- **Rejected for v1** by the scope round (Mark, 2026-12-07): sync-only. Async
  roughly doubles the API surface and the test matrix for an audience that does
  not need it yet; it can ride a later slice against the same contract.

### Option D: separate recorder and query libraries
- **Rejected:** one package, one `Client` (D12). The recorder and the
  analysis-driver share the connection, auth hook, and models; splitting them
  would duplicate that plumbing.

## Proposed design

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
with c.session(run) as s:            # client-side buffering; no session state server-side
    while rig.running:
        sample = rig.read()
        s.push(sample.t, {"thrust": sample.thrust, "ego": sample.ego})
        # or s.push_many([(t, {...}), ...])   # batch form
    # __exit__ → close() flushes the remainder

# --- recorded file / DataFrame (US-ts.client-upload) ---
job = c.upload_file(run, "recorded-2026-12-07.parquet")
job = c.upload_dataframe(run, df)    # pandas via the optional extra
settled = job.wait(timeout=60)       # polls ingestJob(id); raises JobFailedError on FAILED

# --- query (analysis driver / phase 3; US-ts.client-query) ---
channels = run.channels()
series = c.series(channels, buckets=1200)          # auto range from ts_min/ts_max
series = c.series(channel, since="-1h")            # relative-time sugar
wide = series.to_pandas()                          # DataFrame(ts, <channel>…)
```

### Key design decisions

- **D1 — sync-only (httpx.Client).** Scope round, 2026-12-07. One HTTP client,
  one test matrix; the `Session` buffer is plain in-memory state (no asyncio).
- **D2 — session buffer + flush policy.** `Session` accumulates samples
  client-side. Flush when **≥ `flush_rows`** (default 1,000,000) **or ≥
  `flush_interval`** (default 30s) elapsed, and always on `close()`. Each
  flush serializes a **snappy Parquet chunk** in the server's wide format
  (REQ-data.parquet: one timestamp column + numeric value columns).
- **D3 — fixed client-minted `chunk_id` per chunk (D11).** The `chunk_id` is
  minted when a chunk is cut and **reused across retries** of that chunk, so a
  network blip re-sends the same id and the server returns the existing job
  (200) instead of ingesting twice. `session_id` (one per `Session`) groups a
  source's flushes — a proto-stream (REQ-ts.idempotent-chunk; the streams
  direction subsumes it later).
- **D4 — blocking backpressure, never silent loss.** The buffer is bounded
  (`max_buffer_rows`). When the endpoint is unreachable and the buffer is past
  the cap, `push()` **blocks with a warning** rather than dropping samples
  (HITL correctness over liveness). Uploads retry with **exponential backoff +
  jitter**. Operators see failures; data does not evaporate.
- **D5 — `SchemaMismatch` surfaced from the server.** A run's first chunk
  fixes its Iceberg table schema. If a later push uses a different channel set
  or an incompatible type, the ingest job FAILS with the server's verbatim
  error; the client raises `SchemaMismatch` carrying it. Additive schema
  evolution is a follow-up, not a v1 promise (timeseries design).
- **D6 — `wait()` job helper.** `upload_file`/`upload_dataframe`/a flush return
  an `IngestJob`-style handle; `wait(timeout)` polls `ingestJob(id)` until
  COMPLETE/FAILED (or timeout) and returns the settled job, raising
  `JobFailedError` with the server's error text on failure. This closes the
  *upload → queryable → analyze* loop the analysis-driver role needs
  (scope round, 2026-12-07).
- **D7 — DataFrame ingest through the same writer.** `upload_dataframe(run,
  df)` converts the DataFrame to the wide Parquet chunk and uploads it via the
  same path as `upload_file` (scope round, 2026-12-07). pyarrow stays core;
  pandas is imported lazily so the **extra** is only required for this method
  (and `Series.to_pandas()`).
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

### Error handling

A typed hierarchy under `RedataError`:

- `RedataConnectionError` — network/unreachable (retried by the session;
  surfaced once retries are exhausted).
- `RedataHTTPError(status, body)` — non-2xx (maps the REST 400/404/413/502 and
  GraphQL error semantics); carries the server's reason.
- `NotFoundError(RedataHTTPError)` — unknown run/channel/code.
- `SchemaMismatch(RedataError)` — D5; carries the server's verbatim error.
- `JobFailedError(RedataError)` — `wait()` on a FAILED job; carries the error.

Server-provided error text is surfaced verbatim (never swallowed), matching the
UI's "fail loudly" contract.

## Interface contracts

| Contract | Direction | Definition | Status |
| -------- | --------- | ---------- | ------ |
| Python client package `redata` | exposes | `Client`, `Session`, models (`Run`, `RunChannel`, `IngestJob`, `Series`), exceptions; sync; pip git-install (`#subdirectory=clients/python`); pandas optional extra | proposed |
| REST upload | depends | `POST /api/v1/runs/{runId}/timeseries` (REQ-api.upload) — multipart `file`/`timeColumn`/`chunkId`/`sessionId` | implemented (server) |
| GraphQL queries | depends | `runs`, `run`, `runChannels`, `ingestJobs`, `ingestJob`, `series`, `createRun` (REQ-api.graphql-timeseries) | implemented (server) |
| Parquet wide format | depends | one timestamp column + numeric value columns, ms precision ceiling (REQ-data.parquet, REQ-data.ms-precision) | implemented (server) |

## Data flow

```d2
direction: right

daq: "DAQ code (stand / rig)"
client: "redata Client (sync)"
session: "Session buffer"
parquet: "Parquet chunk writer"
rest: "REST /api/v1/runs/{id}/timeseries"
server: "reData server"
job: "Ingest job (async worker)"
lake: "Iceberg / Trino"
graphql: "GraphQL /query"
analyst: "Analyst (notebook / script)"

daq -> client: "session.push(t, values)"
client -> session: "buffer sample"
session -> parquet: "flush (rows / interval / close)"
parquet -> rest: "multipart (chunk_id, session_id)"
rest -> server: "stream to staging"
server -> job: "enqueue (RECEIVED)"
job -> lake: "schema + load"
client -> rest: "retry, SAME chunk_id (backoff+jitter)"
rest -> client: "202 new / 200 existing job"
client -> graphql: "ingestJob(id) poll (wait)"
graphql -> client: "status COMPLETE / FAILED"
analyst -> client: "series(...)"
client -> graphql: "series query"
graphql -> lake: "Trino downsample"
graphql -> analyst: "Series (.to_pandas())"

session -> client: "block + warn (past max_buffer_rows)"
job -> client: "FAILED + verbatim error -> SchemaMismatch / JobFailedError"
rest -> client: "4xx -> RedataHTTPError"
```

### Flow description

1. **Record (ingest path a).** DAQ code calls `session.push(t, values)`; the
   sample is buffered client-side (no per-sample network call). On a flush
   threshold (or `close()`), the buffer is serialized to a snappy Parquet
   chunk and POSTed to the REST endpoint with a fixed `chunk_id` + the
   session's `session_id`. The server streams it to staging and returns 202
   (new job) or 200 (a repeated `chunk_id` → existing job, no duplicate).
2. **Settle.** `job.wait()` polls `ingestJob(id)` until the worker marks the
   job COMPLETE (data queryable) or FAILED (verbatim error surfaced).
3. **Query.** The analyst calls `series(...)`; the client builds the GraphQL
   `series` query (auto range / bucket defaults), the server downsamples via
   Trino, and the client returns `Series` objects (optionally `.to_pandas()`).
4. **Error / edge paths.** Network down → retry with the **same** `chunk_id`
   (backoff + jitter); past the buffer cap → `push()` blocks with a warning
   (never drops); schema change → job FAILED → `SchemaMismatch`; 4xx →
   `RedataHTTPError` with the server's reason; `wait()` on FAILED →
   `JobFailedError`.

## Spikes and unknowns

| Unknown / risk | Spike performed? | Learning | Impact on design |
| -------------- | ---------------- | -------- | ---------------- |
| pyarrow wide-format chunk write + DataFrame → table conversion matching REQ-data.parquet | no | — | Verify the client's Parquet matches the server's discovery rule (time-column detection, ms ceiling) early; reuse the smoke fixture shape |
| httpx streaming multipart upload (bounded memory) | no | — | Confirm `httpx` streams the file part without whole-file buffering (mirrors REQ-perf.bounded-memory on the client side) |
| Backpressure mechanics (bounded buffer + blocking push) in a sync client | no | — | Decide buffer representation (list of rows vs. columnar accumulation) and the block-with-warn path; unit-test the cap |
| Retry/backoff + jitter correctness with a fixed `chunk_id` | no | — | Integration test: kill the endpoint mid-flush, restore, assert one job (dedup) |
| pandas lazy-import so the extra is truly optional | no | — | Guard `import pandas` behind the methods that need it; test the import error path |
| Relative-time parsing (`since="-1h"`) + RFC3339 rendering | no | — | Match the server's RFC3339 UTC convention; the smoke script's `parse_ts` idiom is the reference |
| Python version floor (pyarrow's current support) | no | — | Confirm the minimum Python at implementation; declare in `pyproject.toml` |

## Test strategy (see `docs/test-plan.md`)

The authoritative plan + traceability matrix live in `docs/test-plan.md`
(row `REQ-ts.python-client`). Summary for the reviewer:

- **Unit (mocked HTTP, `httpx.MockTransport`):** flush thresholds (rows /
  interval / close), fixed `chunk_id` minted-once-and-reused, retry dedup
  semantics, blocking backpressure past the cap, `SchemaMismatch` mapping,
  `wait()` polling + timeout, query wrappers + sane defaults, DataFrame →
  Parquet conversion, pandas-extra import guard.
- **Integration (env-gated, `REDATA_TEST_SERVER_URL`, skips cleanly when
  unset):** the full-story round trip against a live stack — push synthetic
  samples → jobs COMPLETE → `series()` returns expected downsampled values;
  `upload_file`/`upload_dataframe` → `wait()` settles; the dedup-on-retry
  proof (same `chunk_id` uploaded twice → one job, second response 200).
- **Highest-risk paths:** backpressure (never silent loss) and retry-dedup
  correctness (D3/D4) — both get explicit tests.
- **Passing** means: the `clients/python` suites green on the committed tree,
  and every `REQ-ts.python-client` check in the matrix passes or carries an
  accepted rationale.

## Implementation deviations

<!-- Filled in during/after Phase 4. -->

_None yet — implementation has not started._

## Requirements traceability (see `docs/test-plan.md`)

The matrix mapping every requirement to its verifying check(s) is maintained in
`docs/test-plan.md` (row `REQ-ts.python-client`); it is the required CDR
artifact and is not copied here.

## Reviews (see `pdr.md` / `cdr.md` in this folder)

| Review | Record | Date | Outcome |
| ------ | ------ | ---- | ------- |
| PDR | `pdr.md` | | pending |
| CDR | `cdr.md` | | |
