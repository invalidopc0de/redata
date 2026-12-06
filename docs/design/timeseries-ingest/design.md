# Timeseries Ingest & Visualization — Design Proposal

Status: Approved (PDR 2026-12-05; CDR pending — backend implemented + live-verified, frontend awaits story approval)
Author: mark + Claude
Date: 2026-12-05
Design folder: `docs/design/timeseries-ingest/` — this document, the frozen `pdr.md`, the pending `cdr.md`, and `mockups/` (wiremd design-review artifacts).

## Problem

reData stores run metadata and key/value properties today, but the actual
hardware-test telemetry — timestamped channel data at rates up to ~1 kHz per
channel — has nowhere to live and no way to be seen. Test and review teams
need to: ingest telemetry files (Parquet, wide format: one timestamp column
plus one column per channel) attached to a run, browse the channels a run
contains, and plot selected channels together to explore what happened during
a test. The expected scale is large: **>100M samples per run**, which rules
out the metadata Postgres as the sample store and motivates the lakehouse
path (Trino + Iceberg + S3-compatible object storage) the k8s environment was
already scaffolded for.

Plotting uses **dygraphs** (user's explicit choice): a fast canvas time-series
chart with built-in zoom/pan/cursor/legend. The exploration UI is a tree of
telemetry channels on the left that the user **drags onto the graph** to plot.

**Who ingests (user correction during PDR review):** the primary clients are
*test software, not browsers* — HITL rigs, test stands / launch sites, and
developers running tests at their desks, streaming data into reData mid-test.
Browser upload stays as a convenience, but the real ingest contract is
programmatic: a **Python reference client** that (a) buffers live samples and
flushes Parquet chunks, (b) uploads recorded files, and (c) **hides GraphQL
entirely** for the query side — mechanical/ops users will not write GraphQL
queries, so runs/channels/series must be ordinary Python calls returning
analysis-friendly data.

## Requirements

Requirement text lives in [`docs/requirements.md`](../../requirements.md) —
the authoritative record, now consolidated across slices. This slice's
requirements, by category:

- **Functional:** REQ-ts.ingest-paths, REQ-ts.async-job,
  REQ-ts.channel-metadata, REQ-ts.table-per-run, REQ-ts.browse-channels,
  REQ-ts.plot-query, REQ-ts.explore-page, REQ-ts.runinfo-telemetry,
  REQ-ts.seaweedfs, REQ-ts.python-client, REQ-ts.idempotent-chunk
- **Interface:** REQ-api.graphql-timeseries, REQ-api.upload,
  REQ-db.migration-ts, REQ-engine.trino, REQ-storage.s3, REQ-data.parquet
- **Non-functional:** REQ-perf.bounded-memory, REQ-scale.100m,
  REQ-data.ms-precision, REQ-ingest.worker-pool; shared with slice 1:
  REQ-startup.fail-fast, REQ-security.no-auth, REQ-repo.conventions

Out of scope: consolidated in `docs/requirements.md` ("Out of scope") —
CSV ingest, blobs/badges, system update/delete, run relinking, server-side
search, saved/shareable plot layouts, presets, PNG/SVG export, per-series
y-axes, downsampling variants, Iceberg partitioning, channel/data deletion
& compaction, server-side streaming ingest (gRPC/Arrow-Flight), non-Python
client libraries, PyPI publication, schema evolution beyond verified Trino
support, multi-worker Trino tuning, SeaweedFS erasure coding/replication,
production hardening (auth/TLS/ingress/secrets), and exact-duplicate file
uploads submitted without a shared chunkId.

## Existing context

- Slice 1 (merged to `develop`, CDR-passed): Go gqlgen server (Postgres via
  pgx, goose migrations), Blueprint.js 6 UI (Home/Search/RunInfo), urql v5
  network-only client + graphql-codegen, Playwright e2e + axe, Docusaurus
  contract docs, single Docker image, k8s/skaffold dev env.
- k8s manifests already scaffold the lakehouse: `trino.yaml` (Iceberg JDBC
  catalog on postgres, `fs.native-s3` + `s3.*` endpoint override pointing at
  minio), `postgres.yaml` (init SQL creating the Iceberg catalog tables),
  `minio.yaml` (now dead: `quay.io/minio/minio` 401s; Docker Hub repos
  deleted), `redata.yaml`.
- Server config today: `postgres` + `static_dir` sections only; the package
  doc comment says trino/s3 sections "may appear ... ignored until those
  slices land" — this slice makes them real (and the docs site's claim that
  they "exist" gets corrected either way).
- Frontend: `Explorer.tsx` is a 17-line stub — the natural home for the
  explore page.
- Spike (throwaway, scratch dir, 2026-12-05): docker compose with
  postgres:14 + chrislusf/seaweedfs:latest + trinodb/trino:484 proved the
  full path: parquet → S3 staging → hive external table → Iceberg INSERT →
  downsampled SELECT. See "Spikes and unknowns" below and the scratch
  `spike-notes.md` (not committed).

## Prior art

- **Trino Iceberg connector** (trinodb/trino 484) — *adopt*: writes Iceberg
  tables (data parquet + avro manifests + json metadata + stats) to any
  S3-compatible store via `fs.native-s3`; JDBC catalog on the existing
  Postgres; `INSERT INTO ... SELECT` from a hive external table is the
  community-standard raw-parquet ingest pattern (AWS "Trino as compute engine"
  lab). Rejected alternative writers below.
- **Apache Iceberg + JDBC catalog** — *adopt* (via Trino): table format with
  snapshot isolation; catalog tables already scripted in k8s postgres init.
- **SeaweedFS** (chrislusf/seaweedfs) — *adopt* as the S3 store: Apache-2.0,
  most mature MinIO successor (50M+ pulls, updated daily), spike-proven with
  Trino's native S3 client including path-style + dummy-credential dev auth.
  MinIO rejected (company archived community edition Feb 2026; Docker Hub
  repos deleted Sep 2026; quay.io now auth-walled). RustFS rejected as
  primary (its own maintainer: alpha, not for large-scale production); kept
  as fallback if SeaweedFS S3 semantics fail later. Garage rejected (AGPL).
- **trinodb/trino-go-client** — *adopt*: official `database/sql` driver for
  Trino over HTTP; the Go server stays a thin orchestrator (no JDBC, no JVM).
- **parquet-go/parquet-go** (v0.32, Apache Arrow Go ecosystem) — *adopt for
  schema discovery only*: read the parquet footer (column names/types, row
  count, timestamp min/max statistics) via ranged S3 reads. The data
  conversion itself is Trino's job — no Go-side parquet decoding.
- **minio-go** — *adopt* as the S3 client library (endpoint-agnostic, Apache
  2.0, streaming PutObject with automatic multipart >5 GiB). Note: maintained
  by MinIO Inc — if that becomes a risk, aws-sdk-go-v2 is the drop-in
  alternative (heavier). Rejected: hand-rolled SigV4 (never).
- **dygraphs 2.2.2** (MIT, npm, maintained; v2 files renamed `dygraph.js`) +
  **@types/dygraphs 2.2.0** — *adopt* per user's explicit choice. No official
  React wrapper exists; thin hand-rolled wrapper component (ref + effect
  lifecycle, destroy on unmount) instead of an unmaintained third-party one.
- **iceberg-go** (Apache, Go Iceberg implementation) — *reject for v1*: the
  server would need to implement/verify JDBC-catalog layout compatibility with
  Trino's writer and own parquet→Iceberg file writing; W1 (Trino-as-writer,
  below) uses only battle-tested components. Revisit if Trino write latency or
  orchestration ever hurts.
- **Apache Spark** — *reject*: a whole cluster for one INSERT; operationally
  wrong for a self-hosted single-node dev/prod story.
- **Channel tree component** — shadcn/Radix ship no tree component, so the
  tree is hand-built against the WAI-ARIA tree view pattern (roving
  tabindex, `tree`/`treeitem` roles), with custom node content carrying
  drag/keyboard affordances. (Design-time this entry adopted Blueprint's
  TreeView; the UI migrated to shadcn/ui after the PDR — see deviation 15
  in `../run-management/design.md`.)

## Options considered

### D1: Sample storage engine — Trino + Iceberg + S3 (chosen)

- **A: Trino + Iceberg + SeaweedFS S3 (chosen, user decision + spike-proven).**
  Pros: scales to the >100M/run target; snapshot-isolated batch loads; SQL
  downsampling with parquet stats pruning; k8s scaffolding already assumes it;
  warehouse files are open formats (no vendor lock-in). Cons: three moving
  parts (SeaweedFS, Trino, catalog) vs one Postgres; dev-environment weight;
  Trino query latency (~100ms+) per plot query.
- **B: Postgres-native samples (partitioned table).** Rejected: user's scale
  answer (>100M/run) makes partition maintenance, vacuum, and downsampling
  scans a losing fight; also contradicts the user's explicit choice.
- **C: DuckDB/SQLite embedded.** Rejected: same scale problem, plus a
  single-writer file database is wrong for a server process.

### D2: S3 implementation — SeaweedFS (chosen)

MinIO is dead as a dependency (see Prior art). SeaweedFS vs RustFS vs Garage
vs real AWS S3 compared with the user; SeaweedFS chosen: maturity + Apache
2.0 + spike-proven against Trino. RustFS is the documented fallback.

### D3: Who writes Iceberg — Trino SQL (chosen) over Go-side iceberg-go

- **A: Trino-as-writer (chosen).** Server streams the upload to S3, reads the
  parquet footer (parquet-go), generates hive DDL + `INSERT INTO iceberg…
  SELECT`, executes via trino-go-client. Pros: conversion done by Trino's
  tested parquet reader + Iceberg writer; Go stays thin; one writer engine.
  Cons: needs the hive staging catalog (file metastore on s3a — Trino 484
  forbids local-FS metastore dirs); per-job DDL generation.
- **B: iceberg-go direct writes.** Rejected for v1 (Prior art): catalog-layout
  compatibility risk with Trino's JDBC catalog, less-proven Go writer path,
  more Go surface to test. The spike made A's remaining risks concrete and
  small.
- **C: Spark/Flink jobs.** Rejected: operational weight.

### D4: Iceberg table layout — one table per run (chosen)

- **A: table per run `telemetry.run_<hex>` (chosen).** Pros: mirrors the
  upload shape 1:1 (wide parquet → wide Iceberg table); `INSERT SELECT *`
  without column remapping; channel schemas differ per run, so a shared table
  would need a union schema; cross-run plotting = UNION ALL over a few tables.
  Cons: table count grows with runs (Iceberg catalogs handle thousands fine);
  no cross-run partition pruning (irrelevant — queries are run-scoped or a
  small union).
- **B: one tall table per channel** (`run_id, ts, value`). Rejected: millions
  of tables or heavy partitioning; ingest would need row-shape transforms.
- **C: single table, partitioned by run.** Rejected: heterogeneous channel
  schemas across runs don't unify.

### D5: Plot data transport — GraphQL `series` query (chosen)

REST read endpoint rejected for consistency (GraphQL is the query surface;
slice-1 convention). Client-side fetching of raw samples rejected at scale
(REQ-scale.100m). Columnar wire format (`timestamps: [Float!]!`, `values: [Float!]!`,
epoch millis, dense grid with nulls) keeps the JSON small and maps directly
onto dygraphs' array-of-pairs input after a zip.

### D6: Time-column convention — heuristic + explicit override (chosen)

- **A (chosen):** upload may pass `timeColumn`; else the first column whose
  parquet type is a logical timestamp wins; else fail the job with a clear
  error listing candidate columns. Non-numeric value columns are rejected
  (telemetry = numbers); boolean/string columns error out at ingest with the
  offending name.
- **B: first column always.** Rejected: fragile against real exporters.
- **C: always require explicit override.** Rejected: annoying for the common
  case.

### D7: Explore UI placement — repurpose the Explorer stub at `/explore`

RunInfo keeps run-scoped concerns (upload, job status, channel list); the
cross-run tree+plot exploration lives on its own page (the user's described
workflow). A RunInfo-only plot would force back-and-forth for the core
"explore telemetry" job. Nav gains "Explore".

### D8: Job recovery — mark interrupted jobs FAILED (chosen)

Resume-on-boot is unsafe without idempotent ingest (re-running an INSERT
duplicates rows; Iceberg deletes are out of scope). v1: on startup, any
job not COMPLETE/FAILED is marked FAILED with "interrupted by server
restart; re-upload". Re-upload duplication is a documented limitation.

### D9: Drag interaction — pointer-events drag + mandatory keyboard path

Per Modern Web Guidance's drag guide: pointer capture model (not HTML5 DnD),
dedicated drag affordance on tree nodes, `cursor: grab/grabbing`,
`touch-action: none`, ~4px threshold before drag state, primary button only.
WCAG: every drag action has an equivalent keyboard operation (focused node +
Enter, or an explicit "Add to plot" button), with `aria-live` announcements
when series are added/removed. Drag-only interaction would fail the slice-1
accessibility target.

### D10: Ingest transport — client-edge buffered flushes over plain HTTP (chosen)

- **A (chosen):** test software buffers samples client-side and POSTs Parquet
  chunks (REST multipart) on a time/size threshold; the server pipeline is
  exactly the spike-validated one. Pros: the wire is not the bottleneck (a
  100-channel 1 kHz stand pushes ~800 KB/s ≈ 6.4 Mbps; Parquet compresses
  3–10×); blips retry a *chunk*, not a session; store-and-forward falls out
  of chunk idempotency (D11); zero new server protocols; near-real-time =
  flush interval. Cons: landing latency = flush interval (Iceberg commits are
  micro-batches anyway); small-file growth per run table (levers: flush
  thresholds; compaction deferred).
- **B: server-side streaming sessions (gRPC bidi / chunked HTTP).** Rejected:
  big server build (session lifecycle, backpressure, server-side Parquet
  writing — unspiked, crash recovery), and the payoff (landing latency) is
  capped by Iceberg/Trino micro-batch commits regardless of transport.
- **C: Arrow Flight (gRPC-based columnar transfer).** Rejected for the same
  reason; it is the right prior art only if a future slice demands true
  real-time landing — which would mean a different storage engine (TSDB),
  not a protocol swap on this one.

### D11: Chunk idempotency — client-minted `chunk_id`, server dedups (chosen)

Every flush carries a UUID minted when the chunk is cut; retries reuse it.
`redata_ts_ingests.chunk_id` is UNIQUE (nullable — Postgres unique indexes
ignore NULLs, so non-client uploads are unaffected); an upload bearing a
seen `chunk_id` returns the existing job (200) instead of ingesting twice.
Rejected: content hashing (expensive at GB scale, false-positive prone);
server-minted ids (useless across a dead connection — the client never
learns the id it should retry with).

### D12: Client shape — one Python package, GraphQL fully hidden (chosen)

`clients/python` in the monorepo, package `redata`, core deps httpx +
pyarrow (Parquet writing), pandas as an optional extra for DataFrame output.
Ingest API (sessions/push/upload_file) **and** query API (runs/channels/
series with auto ranges/buckets) — the ops-facing half exists precisely
because "mechanical/ops people won't know how to query GraphQL". Rejected:
raw-GraphQL-only delivery (fails the audience); per-language libraries now
(contract documented, Python reference first); PyPI now (distribution
decisions deferred — git-install first).

## Proposed design

### Architecture overview

```
                        ┌────────────────────────── reData server (Go) ──────────────────────────┐
 UI (React/shadcn)      │  HTTP mux                                                     workers │
  /explore  /run/:id ───┼─▶ GraphQL /query ──▶ resolvers ──▶ store (pgx) ──▶ Postgres (metadata) │
  dygraphs plot         │                                                                        │
  redata py client ─────┼─▶ REST /api/v1/runs/{id}/timeseries ─▶ ingest service ─▶ job queue ──▶│
  (stand/HITL/desktop)  │        (multipart stream + chunkId/sessionId)          (goroutines)   │
                        └────────────────────────────────────────────┼────────────────────────────┘
                                                                     │ parquet footer (range GET)
                                                                     ▼
   browser ──dygraphs──▶ GraphQL series query ──▶ Trino SQL (UNION ALL, bucketed AVG) ──▶ Iceberg
                                                                     ▲                        ▲
                                                          hive ext tables (per job)      data files
                                                                     │                        │
                                                               SeaweedFS S3: staging bucket + warehouse bucket
```

Three stores, one owner each: **Postgres** owns relational metadata (channels,
jobs) via goose; **SeaweedFS** owns bytes (raw uploads + Iceberg warehouse);
**Trino** owns the Iceberg catalog tables in Postgres (it writes them; the Go
server never touches `iceberg_*` tables) and converts loaded data.

### Postgres schema (migration `00002_ts_metadata.sql`)

```sql
CREATE TABLE redata_ts_channels (
    channel_id     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id         UUID NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    name           TEXT NOT NULL,             -- channel name (parquet column, unsanitized)
    unit           TEXT,                      -- optional, from naming convention (D6b) or null
    source_column  TEXT NOT NULL,             -- parquet column name as uploaded
    iceberg_column TEXT NOT NULL,             -- sanitized Trino/Iceberg identifier
    row_count      BIGINT,                    -- rows contributed by the latest/known upload
    ts_min         TIMESTAMPTZ,               -- from parquet footer statistics
    ts_max         TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (run_id, name)                     -- upsert precedent (slice-1 D2)
);
CREATE INDEX redata_ts_channels_run_idx ON redata_ts_channels (run_id);

CREATE TABLE redata_ts_ingests (
    ingest_id      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id         UUID NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    filename       TEXT NOT NULL,
    size_bytes     BIGINT NOT NULL,
    status         TEXT NOT NULL,             -- received|ingesting|complete|failed
    error          TEXT,
    channel_count  INT,
    time_column    TEXT,                      -- resolved time column name
    chunk_id       UUID UNIQUE,               -- client-minted idempotency key (REQ-ts.idempotent-chunk); NULL for plain uploads (unique indexes ignore NULLs)
    session_id     UUID,                      -- client session grouping tag; server holds no session state
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX redata_ts_ingests_run_idx ON redata_ts_ingests (run_id, created_at DESC);
```

Conventions verified against `00001_init.sql`: `<entity>_id` primary keys,
`UNIQUE (run_id, name)` upsert pattern, FK cascade to `redata_runs(run_id)`,
goose `StatementBegin/End` wrappers and a `Down` section (the migration file
follows the same shape).

### Ingest pipeline (job lifecycle)

1. **Upload (REST, synchronous part):** `POST /api/v1/runs/{runId}/timeseries`
   → validate run exists (404) → **chunk dedup (REQ-ts.idempotent-chunk):** if a `chunkId`
   field was parsed before the file part (client convention: scalar fields
   first) and is already known, return the existing job (200) without reading
   the body; otherwise stream → `r.MultipartReader()` → enforce
   `ingest.max_upload_bytes` via counting writer (413 on breach, before any
   202) → check `PAR1` magic in the first bytes as they stream (400 on
   mismatch) → stream body to `s3://redata-timeseries-staging/uploads/<jobId>/data.parquet`
   (minio-go PutObject; automatic multipart >5 GiB) → insert job row
   (`received`, with `chunk_id`/`session_id` when provided; a late duplicate
   `chunk_id` surfaces here → return the existing job 200 and abandon the
   staged object — staging GC deferred) → enqueue → **202** `{id, status:"received"}`.
   S3 failure → 502 with a clear message; job row is removed (nothing to
   recover).
2. **Worker (async, pool size `ingest.workers`, default 2):** mark `ingesting`
   → open the staged object and read the **parquet footer only** through a
   range-backed `io.ReadSeekAt` over minio-go (parquet-go schema/row-count/
   column-stats) → resolve the time column (D6) → validate value columns are
   numeric (reject with the offending names; column names over 255 chars are
   rejected at discovery — the varchar limit) → sanitize column names (below) →
   conflict-check sanitized duplicates within the run (reject) → ensure the Iceberg table exists
   (`CREATE SCHEMA IF NOT EXISTS` guarded + `CREATE TABLE IF NOT EXISTS
   iceberg.telemetry.run_<hex> (ts timestamp(3), <col> double, ...)` —
   double for all numeric parquet types in v1? **No**: map parquet types
   properly — int→bigint, float/double→double, decimal→decimal(p,s); see
   implementation note) → create hive external table
   `staging.ingest.job_<hex>` over `s3a://redata-timeseries-staging/uploads/<jobId>/`
   with the discovered schema (time column `timestamp(3)` per spike) →
   `INSERT INTO iceberg.telemetry.run_<hex> SELECT <cols> FROM
   staging.ingest.job_<hex>` → `DROP TABLE staging.ingest.job_<hex>` (metastore
   hygiene; S3 bytes retained) → upsert channel rows (existing `name` reuses
   the channel; stats accumulate across chunks — `row_count` sums,
   `ts_min`/`ts_max` union; registration happens *after* the successful load,
   so a failed job leaves no stats and a revived retry cannot double-count) →
   mark `complete` (+ channel_count).
3. **Failure path:** any error → job `failed` with the error text surfaced
   verbatim to the UI (truncated at a sane length); partial Iceberg writes are
   invisible (snapshot isolation — a failed INSERT commits nothing); the staged
   file stays for diagnosis.
4. **Boot recovery:** jobs left in `received`/`ingesting` → `failed`
   ("interrupted by server restart; re-upload") — D8.

### Streaming ingest: the Python reference client

`clients/python`, package `redata` (D12). Core deps: `httpx`, `pyarrow`;
optional extra: `pandas`. Distributed from the monorepo for now:
`pip install git+https://github.com/invalidopc0de/redata.git#subdirectory=clients/python`.
The server holds **no session state** — a session is purely client-side; the
server sees idempotent chunk jobs tagged with `session_id`.

**Ingest API (sketch):**

```python
from redata import Client

c = Client("http://redata.example:8080")   # or $REDATA_URL

run = c.create_run("static-fire-1")
session = c.session(run)                   # client-side buffering

with session:
    while rig.running:                     # caller's DAQ code
        s = rig.read()
        session.push(s.t, {"thrust": s.thrust, "ego": s.ego})
# close() flushes the remainder; retries reuse a chunk's fixed chunk_id

c.upload_file(run, "recorded-2026-12-05.parquet")   # recorded-file path
```

- **Flush policy:** flush when ≥ `flush_interval` (default 30s) **or**
  ≥ `flush_rows` (default 1,000,000) elapsed; always on `close()`. Each flush
  serializes a snappy Parquet chunk with a **fixed `chunk_id`** minted when
  the chunk is cut, so retries reuse it (D11).
- **Backpressure, never silent loss:** bounded buffer (`max_buffer_rows`);
  when the network is down past the cap, `push()` blocks with a warning
  (HITL correctness over liveness); uploads retry with exponential backoff
  and jitter. Operators see failures; data does not evaporate.
- **Schema rule (v1):** a run's first chunk fixes its Iceberg table schema
  (channel names → sanitized columns; value types from pushed data). Later
  sessions on the same run must push the **same channel set with compatible
  types**; a mismatch fails the job with a verbatim error and the client
  raises `SchemaMismatch`. Additive evolution via Trino `ALTER TABLE ... ADD
  COLUMN` is an implementation-verify item (Spikes table); relaxing the rule
  is a follow-up, not a v1 promise.
- **Query API (GraphQL fully hidden — the mechanical/ops audience):**
  `c.runs()`, `c.create_run(name)`, `c.run(name_or_id)`, `run.channels()`,
  `c.series(channel, since="-1h")` / `c.series(channels=[...], from_, to,
  buckets=1200)` → `Series` objects with `.timestamps`/`.values` and (pandas
  extra) `.to_pandas()` → wide `DataFrame(ts, <channel>…)`. Sane defaults:
  auto range from the channel's `ts_min`/`ts_max`, bucket clamp per REQ-api.graphql-timeseries.
- **Docs:** contract page on the docs site (install, quickstart, API
  reference) — the client is a shipped artifact, so the docs policy covers it.

### Identifier sanitization & name mapping

- Iceberg/Trino column: lowercase; every character outside `[a-z0-9]` becomes
  `_` and runs collapse (including source underscore runs); leading/trailing
  underscores trimmed; leading digit → `_` prefix; trailing `_` if reserved
  word (best-effort keyword list). Two source columns that sanitize to the
  same identifier are **rejected** at ingest with a clear error — silent `_2`
  suffixes would decouple channel names from column names.
- The **original** parquet column name is preserved as `source_column` and the
  channel `name` (display); `iceberg_column` is the sanitized identifier. All
  SQL is built from validated UUIDs and sanitized identifiers only — no user
  string is ever interpolated raw (injection-safe by construction; unit-tested).
- Channel `name` uniqueness within a run is enforced by `UNIQUE (run_id, name)`;
  two source columns mapping to the same sanitized identifier are rejected at
  ingest with a clear error.
- **Units (D6b):** optional convention `name [unit]` or `name (unit)` in the
  parquet column header → `name` + `unit` split; otherwise `unit` is null.
  Display name keeps the full original header.

### Series (plot) query

`series(input: {channelIds, from, to, buckets})` → for each channel, one
UNION ALL branch over its run's table:

```sql
SELECT channel_id, bucket, avg(val) AS val FROM (
  SELECT '<channel-uuid>' AS channel_id,
         floor(to_unixtime(with_timezone(ts, 'UTC')) / <bucket_seconds>) * <bucket_seconds> AS bucket,
         <iceberg_column> AS val
  FROM iceberg.telemetry.run_<run-hex>
  WHERE ts >= TIMESTAMP '<from-utc-wallclock>' AND ts < TIMESTAMP '<to-utc-wallclock>'
  UNION ALL ...
) GROUP BY channel_id, bucket ORDER BY channel_id, bucket
```

- `with_timezone(ts, 'UTC')` pins the stored naive wall clock (the pipeline
  stores parquet timestamps as-is; telemetry timestamps are UTC epochs) to
  UTC before `to_unixtime`, so bucketing is independent of the Trino session
  time zone and matches the Go grid anchor. Found necessary during live
  verification (a PST-session coordinator skewed buckets by +8h otherwise).
- `<bucket_seconds>` = max(1, ceil((to−from)/buckets)); `buckets` clamped
  1–10000 (default 1200); `channelIds` ≤ 20 (**error**, not truncation —
  dropping plotted channels silently would confuse the UI); `from < to`
  enforced.
- One Trino round-trip per plot query regardless of channel count.
- Go assembles the **dense grid**: full bucket axis × channels, `null` where
  the SQL returned nothing (dygraphs renders gaps natively). The axis is
  anchored to the first bucket boundary at or before `from`.
- All interpolated literals are numeric or validated UUIDs/hex table names.

### GraphQL surface (REQ-api.graphql-timeseries detail)

```graphql
type RunChannel { id: ID!  run: Run!  name: String!  unit: String
                  sourceColumn: String!  rowCount: Int  tsMin: DateTime  tsMax: DateTime
                  createdAt: DateTime! }
enum IngestJobStatus { RECEIVED INGESTING COMPLETE FAILED }
type IngestJob { id: ID!  run: Run!  filename: String!  sizeBytes: Int!
                 status: IngestJobStatus!  error: String  channelCount: Int
                 timeColumn: String  chunkId: ID  sessionId: ID
                 createdAt: DateTime!  updatedAt: DateTime! }
input SeriesInput { channelIds: [ID!]!  from: DateTime!  to: DateTime!  buckets: Int }
type Series { channel: RunChannel!  timestamps: [Float!]!  values: [Float!]! }

# Query additions
runChannels(runId: ID!): [RunChannel!]!
ingestJobs(runId: ID!): [IngestJob!]!          # newest first
ingestJob(id: ID!): IngestJob
series(input: SeriesInput!): [Series!]!
```

`Run.channels` is intentionally not embedded in the run list payload (the tree
lazy-loads per run via `runChannels`).

### Frontend

- **Route `/explore`** (replaces the Explorer stub; nav "Explore"): two-pane
  layout — left: channel tree panel (fixed ~300px, collapses under it on
  narrow viewports); right: plot panel.
- **Tree:** hand-built against the WAI-ARIA tree view pattern (shadcn/Radix
  ship no tree component); top-level nodes = runs (lazy: channels fetched on
  expand via `runChannels`), channel nodes show name + unit + row count.
  Search/filter input above the tree (client-side over loaded nodes).
- **Drag (D9):** pointer-events drag from the channel node's drag handle
  (grip icon, `button` role, accessible name "Drag {name} to plot");
  `setPointerCapture`, 4px threshold, `cursor: grab/grabbing`, drop target =
  plot panel (rect hit-test on pointerup; panel highlights during drag via
  `data-dropping`). On drop: add series, `aria-live` announce.
- **Keyboard path (mandatory):** channel node is focusable; Enter/Space or the
  node's "Add to plot" icon-button adds the series; series chips (below the
  toolbar) each carry a remove button; announcements via a polite live region.
- **Plot:** thin `<TimeseriesPlot>` wrapper over dygraphs 2.2.2 (create on
  mount, destroy on unmount, recreate on series/data change — ≤20 series ×
  ≤10k points is well within canvas performance). Options: legend always,
  colors from a fixed palette cycling per series, `axisLabelFormatter` with
  units when present, zoom enabled (dygraphs native drag-select) + "Reset
  zoom" + **"Reload at this range"** (re-query `series` with the visible x
  range — server-side re-downsample; this is what makes deep zoom into a
  100M-sample run usable).
- **Data flow:** selecting channels (drop/keyboard) sets plot state →
  `series` query (range defaults to the selected channels' min tsMin..max
  tsMax; buckets default 1200) → chart updates. Polling: none needed on this
  page (ingest jobs are watched from RunInfo).
- **RunInfo Telemetry section:** upload control (`input[type=file]` +
  optional time-column override; native validation), active-jobs list with
  status (poll `ingestJobs(runId)` every 2s while any job is RECEIVED/INGESTING,
  stop when settled), ingested-channels table (name, unit, rows, time range),
  link to `/explore`.
- **Accessibility:** axe scans extend to `/explore` (tree semantics, live
  region, contrast); keyboard parity is a hard requirement (slice-1 stories'
  context). User stories for the UI get written (and approved) before
  implementation, per the ui-design workflow — same as slice 1.

### Configuration (typed sections; fixes the docs inaccuracy)

```yaml
trino:
  url: http://trino:8080          # REDATA_TRINO_URL
  catalog: iceberg                # SQL catalog name (REDATA_TRINO_CATALOG)
  namespace: telemetry            # REDATA_TRINO_NAMESPACE
  staging_catalog: staging        # hive catalog name (REDATA_TRINO_STAGING_CATALOG)
s3:
  endpoint: http://seaweedfs:8333 # REDATA_S3_ENDPOINT
  region: us-east-1               # REDATA_S3_REGION
  access_key: ""                  # REDATA_S3_ACCESS_KEY
  secret_key: ""                  # REDATA_S3_SECRET_KEY
  path_style: true                # REDATA_S3_PATH_STYLE
  staging_bucket: redata-timeseries-staging   # REDATA_S3_STAGING_BUCKET
ingest:
  workers: 2                      # REDATA_INGEST_WORKERS
  max_upload_bytes: 8589934592    # 8 GiB (REDATA_INGEST_MAX_UPLOAD_BYTES)
```

Validation (fail-fast, REQ-startup.fail-fast): when any timeseries feature is used, trino.url,
s3.endpoint, s3.access_key/secret_key, and both bucket names are required; a
server configured without them starts fine but returns clear 503s on
timeseries endpoints (metadata features unaffected) — documented behavior.

### Deployment

- **`docker-compose.yml` (repo root, new):** postgres:14 (Iceberg catalog init
  SQL in `deploy/postgres/init-iceberg-catalog.sql`, content-identical to the
  k8s ConfigMap), seaweedfs (all-in-one: `server -master -volume -filer -s3`),
  trino (configs in `deploy/trino/`: iceberg JDBC + hive file-metastore on
  s3a; S3 endpoint → seaweedfs), redata (built image; waits for postgres
  healthy). This is the documented full-stack local dev environment (replaces
  "docker run + external postgres" for this slice's features). The **server
  provisions both S3 buckets at startup** (idempotent MakeBucket for staging +
  warehouse) — SeaweedFS does not auto-create buckets for Trino's S3 client,
  and the hive metastore dir lives in the staging bucket.
- **k8s:** `minio.yaml` → `seaweedfs.yaml` (single-node, ephemeral like the
  postgres dev deployment — documented); `trino.yaml` gains the hive staging
  catalog + endpoint/credential swap; `redata.yaml` ConfigMap gains trino/s3/
  ingest sections; postgres init unchanged.
- **Dockerfile:** unchanged (server binary grows deps; frontend gains dygraphs).

## Interface contracts

| Contract | Direction | Definition | Status |
| -------- | --------- | ---------- | ------ |
| REST upload | exposes | `POST /api/v1/runs/{runId}/timeseries` (multipart: file, timeColumn?, chunkId?, sessionId?) → 202 `{id,status}` / 200 on known chunkId / 400 / 404 / 413 / 502 | proposed |
| Python client package | exposes | `redata` (`clients/python`): `Client`, sessions/`push`, `upload_file`, runs/channels/series query API; pip git-install; pandas optional extra | proposed |
| GraphQL types/queries | exposes | REQ-api.graphql-timeseries (`RunChannel`, `IngestJob`, `Series`, 4 queries) | proposed |
| Postgres migration | exposes | `00002_ts_metadata.sql` (channels, ingests) | proposed |
| Iceberg layout | depends | `iceberg.telemetry.run_<32hex>`, `ts timestamp(3)` + mapped numeric columns | proposed (spike-verified) |
| Hive staging catalog | depends | file metastore on `s3a://redata-timeseries-staging/hivemeta`; per-job external table `ingest.job_<hex>`, dropped after | proposed (spike-verified) |
| S3 keys | depends/exposes | `uploads/<jobId>/data.parquet` (retained); warehouse `redata-timeseries-storage` (Iceberg-managed) | proposed |
| Trino SQL | depends | trino-go-client `database/sql`; single UNION ALL bucketed query per plot | proposed |
| dygraphs | depends | npm dygraphs 2.2.2 + @types/dygraphs 2.2.0 | proposed |

## Data flow

```
 INGEST:
 [test stand / HITL rig / desk] --> [redata py client: buffered samples]
   --flush (parquet chunk + fixed chunkId) --+
 [browser file input / recorded file] --------+--multipart-->
   [server: validate run/size/magic/chunkId-dedup]
   --stream--> [SeaweedFS s3a://redata-timeseries-staging/uploads/<job>/data.parquet]
   --202 (or 200 + existing job when chunkId is known)--> [job row: received] --> [worker pool]
   worker: [parquet footer via range GETs] --schema--> [channels upsert: Postgres]
         --> [hive DDL: staging.ingest.job_<hex>] --> [Trino INSERT INTO iceberg... SELECT]
         --> [Iceberg data+manifests+metadata: SeaweedFS warehouse]
         --> [job: complete]                     [job: failed + error text]

 PLOT:
 [tree node] --drag/keyboard--> [plot state: channelIds] --> [GraphQL series(from,to,buckets)]
   --> [server: validate+clamp --> Trino UNION ALL bucketed AVG] --> [Iceberg scan (stats-pruned)]
   --> [dense grid in Go] --> [JSON columnar] --> [dygraphs canvas] --> [user zoom]
   --"Reload at this range"--> series(from=visible range) --> ...
```

### Flow description

1. Uploads — Python-client Parquet flushes from stands, recorded files, or
   the browser convenience UI — stream through the server to SeaweedFS; only
   the job row is written to Postgres synchronously; 202 returns immediately
   (REQ-perf.bounded-memory: bounded memory at every step). A repeated `chunkId` short-circuits
   to 200 with the existing job and never ingests twice (REQ-ts.idempotent-chunk).
2. The worker reads only the parquet footer (range GETs), registers channels
   (Postgres upsert on `(run_id, name)`), and drives Trino to convert the
   staged file into the run's Iceberg table; the hive table is dropped after.
3. Plot queries validate/clamp inputs, build one parameterless-literal SQL
   (UUIDs/hex/numbers only), run it through Trino, and densify the result in
   Go before returning columnar arrays.
4. Error/edge paths: bad magic/size → 4xx at upload, no job row; schema/type
   errors, Trino/S3 outage → job `failed` with verbatim error, partial Iceberg
   writes invisible (snapshots); empty time range or no channels → empty
   series (chart shows empty state); unknown run id on `runChannels` → 404-style
   GraphQL error; restart mid-job → D8 FAILED marking.

## Spikes and unknowns

| Unknown / risk | Spike performed? | Learning | Impact on design |
| -------------- | ---------------- | -------- | ---------------- |
| SeaweedFS S3 semantics vs Trino native S3 client | yes (trino 484, path-style, dummy creds) | Works: CREATE SCHEMA/TABLE, INSERT, manifests+stats+data files all land correctly | D2 confirmed; k8s+compose config pattern fixed |
| Iceberg JDBC catalog on postgres:14 | yes | Works out of the box; image bundles the postgres driver; existing k8s init SQL (2 tables) suffices | REQ-engine.trino confirmed; no driver-jar plumbing |
| Reading staged parquet without a metastore DB | yes | hive connector + **file metastore on s3a** works; local-FS metastore dir is rejected (Trino disables local FS) | D3 staging design; Trino config pinned in compose/k8s |
| Parquet schema inference in Trino | yes | **None** — external tables require declared columns | Go server must read the footer (parquet-go) and generate DDL |
| Timestamp precision mapping | yes (partial) | parquet `timestamp[us]` must be declared `timestamp(3)` in hive DDL; values read at µs, `timestamp(6)` declaration rejected | REQ-data.ms-precision ms ceiling; per-unit rule to confirm in implementation tests |
| Ingest throughput at scale | yes (1M rows) | ~1.3s/1M rows dev-local (single node, warm JVM) → 100M ≈ minutes | REQ-scale.100m extrapolation, honestly labeled; async job model required |
| Range-backed parquet footer reads (minio-go + parquet-go) | no | — | Implementation risk; fallback = temp-file download (bounded by max_upload_bytes) |
| dygraphs v2 + TS types + React lifecycle | no (types exist: @types/dygraphs 2.2.0) | — | Render smoke test early in implementation |
| SeaweedFS S3 auth beyond open dev mode | no | — | Production note: configure identity/credentials; dev compose stays open |
| Trino Iceberg `ALTER TABLE ... ADD COLUMN` (additive schema evolution) | no | — | v1 session schema rule is fixed-per-run (clear `SchemaMismatch` errors); if ALTER works on Trino 484 iceberg, relax the rule in a follow-up |
| Playwright HTML5-vs-pointer DnD | n/a (design uses pointer events per guidance) | — | e2e drives the keyboard path primarily; drag verified manually + best-effort automation |

## Test strategy

The authoritative test plan and traceability live in [`docs/test-plan.md`](../../test-plan.md); this section records the design-time testing approach.

- **Go unit** (no external deps): name sanitization + collision rejection + reserved words;
  time-column resolution (D6) incl. failure messages; unit/ name-split
  convention; series SQL builder (clamp rules, literal safety — no user string
  reaches SQL raw); dense-grid assembly (nulls, ordering); config validation
  (required-when-used rules); D8 boot-recovery marking.
- **Store integration** (real postgres:14, `REDATA_TEST_POSTGRES_URL` gate,
  slice-1 pattern): channels upsert/cascade, job lifecycle transitions,
  indexes.
- **Pipeline integration** (compose stack, gated on `REDATA_TEST_TIMESERIES_URL`
  or compose profile; skipped otherwise — NFR/slice-1 precedent): test-written
  parquet via parquet-go (wide, 3 channels, ~10k rows + an error-case file with
  a string column) → upload handler → job completes → channels registered →
  `series` query returns correct downsampled values (assert against known
  synthetic signal) → error paths (bad magic → 400; unknown run → 404;
  oversize → 413; Trino stopped → job failed with message).
- **API smoke**: extend repo tooling — `scripts/smoke_timeseries.py` (stdlib
  only) runs the full ingest+plot flow against a running stack; wired into the
  verification plan.
- **Frontend e2e** (Playwright, slice-1 harness): committed small fixture
  parquet (`redata-frontend/e2e/fixtures/`); upload via RunInfo UI → job
  completes → RunInfo channel list; `/explore`: tree expand shows channels,
  **keyboard path** adds/removes series (primary automated path), chips
  update, "Reload at this range" re-queries (assert via network stub or
  observed axis change), axe WCAG 2.x AA scan of `/explore` incl. open tree +
  plotted state; pointer-drag path exercised manually (documented) and
  best-effort automated.
- **Python client** (pytest: unit with mocked HTTP + integration against the
  compose stack): flush thresholds (time/rows), fixed `chunk_id` across
  retries, dedup acceptance (same chunk uploaded twice → one job, second
  response 200), `SchemaMismatch` on a changed channel set, blocking
  backpressure when the endpoint is down, query wrappers (runs/channels/
  series + pandas extra), and the full-story round trip: push synthetic
  samples → jobs complete → `c.series(...)` returns the expected downsampled
  values.
- **Scale honesty**: verification records the 1M-row dev measurement and
  labels ≥100M as extrapolation unless a larger fixture run is performed
  (optional, timeboxed).

Passing means: all suites green on the committed tree; every requirement row
in the traceability matrix (`docs/test-plan.md`) passes or carries an
explicit rationale.

## Future direction: streams + time domains

Recorded 2026-12-06 as product direction (`REQ-stream.model`,
`REQ-stream.time-domains`, `REQ-ts.plot-axis` in `docs/requirements.md`);
**no slice is scheduled** and this slice's schema/design is unchanged by it.
What the direction does bind today is the compat constraint: current and
planned work must not design out the ability to handle multiple timestamps
per sample.

A future streams slice would evolve these seams of this design — recorded so
the analysis is not lost when the slice opens:

1. **Single time axis.** The run table's one `ts timestamp(3)` column, D6's
   single logical time column, the channel metadata's one tsMin/tsMax per
   channel, and the series query's one from/to axis all assume one time
   domain. Time domains (commonly sample/vehicle + ground record; the set is
   generic per Mark) evolve here: additional typed timestamp columns or a
   side time-index, with the domain set declared rather than hardcoded. The
   series query grows an axis parameter (default: sample/primary where
   present).
2. **Wide file = implicit aligned group.** A wide Parquet file's row *is* a
   stream sample today (one timestamp + co-occurring values) — the model
   just doesn't know it. Streams make the grouping explicit: one packet = one
   sample; a device may produce multiple streams at different rates; a
   channel belongs to exactly one stream; a stream may be ingested via
   multiple sources (redundancy lives at the source level — which interacts
   with REQ-ts.table-per-run's name-reuse rule: two sources recording the
   same channel name within one run currently share one channel row).
3. **Plot-axis UX.** `REQ-ts.plot-axis`: the user picks which time domain a
   series plots against and can inspect a data point's other recorded
   timestamps — the dygraphs wrapper's tooltip/inspector surface is where
   that lands.
4. **Client sessions.** The client's `session_id` (REQ-ts.idempotent-chunk)
   already groups flushes from one source — a session is a proto-stream. The
   streams slice should subsume or generalize it rather than adding a
   parallel concept.
5. **Calculated channels.** `REQ-ts.derived-channel` needs sample alignment
   to be well-defined; streams are that foundation — the two are designed
   together (noted on the REQ).

## Implementation deviations

<!-- Filled in during/after Phase 4. -->

1. **Plot bucketing pins UTC** (`internal/series`): the design's
   `to_unixtime(ts)` bucket expression interpreted the stored naive timestamp
   in the Trino *session* zone; live verification against a PST-session
   coordinator skewed buckets +8h. Implemented as
   `to_unixtime(with_timezone(ts, 'UTC'))`, making bucketing independent of
   the session zone (verified end-to-end, exact bucket averages).
2. **GraphQL timestamps are RFC3339 strings, not a `DateTime` scalar**
   (REQ-api.graphql-timeseries): matches the slice-1 `createdAt`/`updatedAt` convention and avoids
   a new scalar; `SeriesInput.from/to` parse with `time.RFC3339` and reject
   anything else with a clear message.
3. **`Series.values` is `[Float]!`** (nullable elements), not
   REQ-api.graphql-timeseries' `[Float!]!`: gaps must serialize as `null` inside the list for dygraphs;
   a non-null element list cannot carry them.
4. **`sizeBytes`/`rowCount` use an `Int64` scalar** (REQ-api.graphql-timeseries originally said `Int`): an
   8 GiB upload cap exceeds GraphQL's 32-bit Int; the scalar binds to Go
   `int` (64-bit platforms).
5. **Trino identity**: `trino.user` config (default `redata`) is injected as
   DSN userinfo → `X-Trino-User`; deployments without anonymous statement
   submission 401 the startup ping otherwise (found during live
   verification).
6. **Resolver helpers live in `graph/convert.go`**, not
   `graph/schema.resolvers.go`: gqlgen rewrites the latter and comments out
   non-resolver code; keeping helpers in a separate file survives
   regeneration.
7. **The GraphQL client forces POST** (`redata-frontend/src/api/client.ts`):
   urql v6 defaults queries to GraphQL-over-GET within the URL limit
   (`preferGetMethod: 'within-url-limit'`). The client sets
   `preferGetMethod: false` so query variables stay out of server/proxy
   access logs and e2e request captures are deterministic (the spec parses
   `postData()`).
8. **Channel tree structure: row-only treeitems + sibling `role="group"`**
   (`ChannelTree.tsx`). The design specified the WAI-ARIA treeview pattern
   but not the node structure; implementation found that a treeitem whose
   box spans its expanded children breaks click-center hit-testing on run
   rows, and axe's `label-content-name-mismatch` fires when the treeitem's
   visible label and accessible name diverge. Each treeitem is now row-only;
   the child container is a sibling `role="group"` attached with `aria-owns`
   (preserving the parent/child hierarchy for assistive tech).
9. **Accessible-name composition convention** (cross-cutting). Two defects
   the unit layer caught, fixed in the components: (a) separator spaces in
   labeled content must be **direct text nodes** of the referenced span —
   accessible-name computation trims leading whitespace at span boundaries,
   so a nested span starting with a space silently collapsed
   "thrust (lbf) 600 rows" to "thrust(lbf) 600 rows"; (b) shadcn's `Spinner`
   carries `role="status" aria-label="Loading"`, so inside a labeled button
   the button's name became "LoadingUpload" — spinners are now `aria-hidden`
   wherever adjacent text already conveys the state (upload button, INGESTING
   badge, loading rows, reload button).
10. **SeaweedFS volume cap removed** (`k8s/seaweedfs.yaml`,
    `docker-compose.yml`): the design-era `-volume.max=10` is exhausted by
    the staging + warehouse + `_meta` volume collections, after which S3
    bucket assignments fail hard. The flag is gone from both environments.
11. **Dockerfile changed** (the design said "unchanged"): the server stage is
    `golang:1.27-bookworm` (go.mod requires ≥ 1.27); the frontend stage builds
    with bun and bakes `dist` to `/www/static` (`REDATA_STATIC_DIR`).
12. **dygraphs v2 findings** (`TimeseriesPlot.tsx`): the design's "zoom
    enabled" maps to no v2 option — drag-select zoom is built in and always
    on (there is no `zoomEnabled` flag). v2.2.2 also renders **two** canvases
    natively (overlay + plot area; e2e locators use `.first()`), exposes axis
    labels/legend as CSS-styleable DOM (`dygraph.css` + dark overrides in
    `index.css`), and `labelsUTC` pins axis rendering to UTC — consistent
    with deviation 1's UTC-pinned bucketing.
13. **Static a11y lint added with three documented suppressions**
    (`eslint.config.js`): `eslint-plugin-jsx-a11y` joins the lint gate; its
    `interactive-supports-focus` / `click-events-have-key-events` /
    `no-noninteractive-*` rules false-positive on the canonical ARIA
    treeview (focus on treeitems, ancestor keydown handler) and the
    focusable `role="separator"` resize handle, and on one registry addon's
    click-to-focus convenience. Suppressing them per-file with rationale
    keeps the rules active everywhere else; axe-core — the runtime gate the
    e2e suite enforces — accepts all three patterns as written.

## Requirements traceability

The living traceability matrix (REQ-/TEST- IDs) lives in
[`docs/test-plan.md`](../../test-plan.md) — executable checks only, no
results. Verification evidence freezes in the CDR at review; release-level
reports are regenerated per the test plan's "Verification records". The CDR
(and its frozen matrix) is pending — [`cdr.md`](cdr.md).

## Review record

- [`pdr.md`](pdr.md) — PDR 2026-12-05: **Pass** (first presentation
  challenged on ingest transport; revised with decisions D10/D11/D12, delta
  passed)
- [`cdr.md`](cdr.md) — CDR: **pending** (backend implemented + live-verified;
  frontend implemented + verified — Vitest unit layer and Playwright e2e
  green on the dev and production paths; deviations 7–13 recorded above)

Records are frozen as of their review dates; current IDs live in
[`docs/requirements.md`](../../requirements.md).
