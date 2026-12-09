# reData — Architecture

Status: Current as of 2026-12-07 (the `feature/python-client` tree).

This is the system-level map: **what components exist and how they relate**.
What each component *does* lives in its feature's design doc
(`docs/design/<feature>/design.md`); requirement text lives in
[`requirements.md`](requirements.md); the traceability matrix in
[`test-plan.md`](test-plan.md). Keep this document lean and link outward —
duplicating per-feature detail here is how it goes stale. The user-facing
architecture page (`docs/site/docs/architecture.md`) serves a different
audience and is refreshed separately.

## System overview

reData is a telemetry data platform for test and mission campaigns.
Recorded or live-generated Parquet telemetry — streamed from test stands by
the `redata` Python client, uploaded as files over REST, or dropped in through
the browser UI — lands in a lakehouse: one Iceberg table per run, widening
additively as each logical **stream**'s files arrive, queried through Trino,
stored S3-compatible (SeaweedFS). A channel's identity is its fully qualified
name (`<stream>.<channel>`), and the stream label is the dedup `stream_id` —
one concept for hierarchy and source redundancy. Catalog metadata (systems,
runs, properties, streams, channels, ingest jobs, plot snapshots) lives in
PostgreSQL, owned exclusively by the server's embedded goose migrations.

One Go binary serves everything: the GraphQL API (the system's single query
surface), the REST upload endpoint, and the built React UI (Home / RunInfo /
Explore) from one origin. Ingest is asynchronous: an upload stages the chunk
on S3, returns a job id immediately, and a worker discovers the Parquet
schema, pre-checks the contract, and MERGE- or INSERT-loads the run's table —
with message-level dedup on `(stream_id, msg_id)` pairs and one job at a time
per run, so redundant uploaders (umbilical and RF) converge without
duplicating data or racing commit conflicts.

Analysts query bucketed series over GraphQL — the Explore page browses a run's
channels through a session-scoped tree (run → stream boundaries → qualified
paths → channels), and the Python client hides GraphQL entirely — while
plot-link captures the current plot's definition (frozen channel catalog rows,
range, buckets, zoom window) as an immutable short-code snapshot that
re-queries the same data on open.

![reData system architecture](architecture-system.svg)

<details>
<summary>d2 source — canonical; regenerate the SVG with `d2` (v0.10.1)</summary>

```d2
direction: right

user: Operator / analyst {
  shape: person
}

server: reData Go server — one binary (API + UI) {
  api: GraphQL /query\nREST /api/v1 upload
  pipeline: async ingest pipeline\nstream qualification · MERGE dedup\nper-run serialization
}

metadata: PostgreSQL\nsystems · runs · properties\nstreams · channels · jobs · snapshots
engine: Trino 484\n(Iceberg catalogs)
s3: SeaweedFS (S3)\nstaging buckets + Iceberg warehouse\n(per-run tables, widening)

user -> server: browser UI (React SPA, same-origin)
user -> server: redata Python client\nlive push · upload · query
api -> metadata: CRUD: runs · properties\ncatalog · jobs · snapshots
api -> engine: bucketed series queries
pipeline -> s3: stage Parquet chunks
pipeline -> engine: MERGE loads\nfirst-writer-wins dedup
engine -> s3: read staging · write run tables
```

</details>

## Components

| Component | Owning feature (design folder) | Purpose | Interface notes |
| --------- | ------------------------------ | ------- | --------------- |
| Go server binary — `cmd/`, `internal/server/`, `graph/` | run-management, timeseries-ingest, plot-link, python-client (server half), stream-hierarchy | One process: GraphQL API, REST upload, static UI, docs site; applies migrations at startup | `/query`, `/playground`, `/api/v1/runs/{id}/timeseries`, `/docs`; SPA fallback; env-only config (`REDATA_*`) |
| GraphQL schema — `graph/schemas/schema.graphqls` | timeseries-ingest (contract owner); stream-hierarchy (Stream surface) | The system's single query surface | Frontend codegen + the `redata` client depend on it; `yarn sync-schema` after any change |
| Postgres store — `internal/store/`, migrations `00001`–`00006` | run-management (runs/props/systems), timeseries-ingest (channel/job metadata), plot-link (snapshots), python-client (dedup count), stream-hierarchy (streams table + channel→stream FK) | All persistent metadata | goose migrations embedded, fail-fast at startup; `ErrNotFound`/`ErrAlreadyExists` sentinels; channels carry `stream_id` + `qualified_name` (unique per run) |
| Ingest pipeline — `internal/ingest/` | timeseries-ingest; python-client (dedup load path); stream-hierarchy (stream resolution + qualification + additive evolution) | Async job ingest: schema discovery, staging, pre-checks, MERGE/INSERT load, per-run serialization | `chunk_id` job idempotency; `(stream_id, msg_id)` row dedup; `deduplicatedRows`; stream-label resolution (reserved `stream_id` column); qualified-name collision prechecks; ALTER-additive table evolution |
| Series query — `internal/series/` + `internal/trino/` | timeseries-ingest; plot-resolution (ms buckets + envelope) | Bucketed series over Iceberg run tables via Trino | `channelIds`/`from`/`to`/`buckets`; millisecond bucket width (1 ms floor); per-bucket min/avg/max envelope (`valuesMin`/`valuesMax`) with live queries bucket-counted at the plot's pixel width; `MaxChannels`; `InvalidError` pass-through |
| React frontend — `redata-frontend/` | run-management, timeseries-ingest, plot-link, stream-hierarchy | Home / RunInfo / Explore; upload dialog; snapshot capture/replay; scoped channel tree + run selector | urql, same-origin `/query`; graphql-codegen types from the schema |
| `redata` Python client — `clients/python/` | python-client; stream-hierarchy (D8) | Sync reference client: live-push sessions, file/DataFrame upload, `wait()`, GraphQL-hiding queries, stream stamping + `run_streams`/`streams()` | pip git-install; httpx + pyarrow core, pandas extra |
| Deployment — `Dockerfile`, `docker-compose.yml`, `k8s/`, `skaffold.yaml`, `deploy/` | cross-cutting (infrastructure) | Image (non-root, UI baked in), compose dev stack, k8s/skaffold environment | `skaffold run` → port-forward :18090; Trino pinned to 484 |
| Smoke scripts — `scripts/` | timeseries-ingest (also run-management) | Live-stack verification of the full pipeline | `smoke.py`, `smoke_timeseries.py` |
| Docs site — `docs/site/` | cross-cutting (contract docs) | Published docs + the generated GraphQL schema page | Docusaurus; `yarn build` fails on broken links; `yarn sync-schema` |

## Shared components

Contracts more than one feature depends on — and who must be told before they
change:

- **GraphQL schema** (`graph/schemas/schema.graphqls`) — the frontend
  (graphql-codegen), the `redata` client, and the docs site (schema page via
  `yarn sync-schema`) all derive from it. Any field/type change: regenerate
  both clients' artifacts and run `sync-schema` (the docs-contract check
  enforces it).
- **Postgres schema** (goose migrations) — server-owned exclusively; changes
  are additive migrations (`00006_streams` is the latest). The k8s
  initdb script creates only Trino's Iceberg JDBC-catalog tables, never
  application schema.
- **Ingest job machinery** — all three upload paths (client library, REST
  file upload, browser UI) flow through the same job/worker/staging pipeline;
  a change to upload semantics affects every path.
- **Iceberg run tables + Trino catalogs** — one table per run, format v2,
  Trino pinned to 484 (live-verified); the reserved `msg_id`/`stream_id`
  columns are adopted onto existing tables via `ALTER` (design D12); tables
  widen additively as each stream's channels arrive (stream-hierarchy D4).
- **SeaweedFS (S3)** — staging buckets (uploaded chunks) and the Iceberg
  warehouse (run tables); path-style access.

## Cross-feature data flow

What moves *between* features. Local flow lives in each feature's design doc
("Data flow"); this is the system-level view only.

![reData cross-feature data flow](architecture-cross-feature.svg)

<details>
<summary>d2 source — canonical; regenerate the SVG with `d2` (v0.10.1)</summary>

```d2
direction: right

runmgmt: run-management
tsingest: timeseries-ingest
plotlink: plot-link
pyclient: python-client
streamhier: stream-hierarchy

pyclient -> streamhier: session(run, stream=...) IS the\nstream binder (D1/D8)
streamhier -> tsingest: qualified identity + additive\nevolution ride the same load path
runmgmt -> tsingest: Run entity — jobs/channels\nreference run_id (FK)
runmgmt -> plotlink: run identity — frozen\ninto snapshots (runId/runName)
tsingest -> plotlink: channel catalog rows —\nfrozen at capture
plotlink -> tsingest: replay re-queries series\nwith the frozen channel ids
pyclient -> tsingest: drives ingest (uploads, msg_id\ndedup) + queries series (GraphQL hidden)
```

</details>

- **run-management → timeseries-ingest**: a run is the unit every ingest and
  query hangs off; channels and jobs reference `run_id` (FK, cascade-delete).
- **run-management → plot-link**: snapshots freeze the run's identity
  (`runId`/`runName`) — a citation names the run its channels came from.
- **timeseries-ingest → plot-link**: capture resolves plotted channel ids to
  frozen catalog rows (the lakehouse is never queried at capture).
- **plot-link → timeseries-ingest**: opening a snapshot re-queries the series
  with the frozen channel ids (data is never stored in the snapshot).
- **python-client → timeseries-ingest**: the client drives the ingest surface
  (sessions/uploads → jobs; its `msg_id`s ride the dedup load path) and the
  series query — hiding GraphQL entirely.
- **python-client → stream-hierarchy**: the session's `stream` label IS the
  stream binder — one concept for hierarchy and dedup redundancy (D1/D8);
  `run_streams`/`streams()` read the same labels back.
- **stream-hierarchy → timeseries-ingest**: qualified-name identity,
  collision prechecks, and additive table evolution generalize the run's load
  path; the stream label is the dedup `stream_id` all along.

## Key decisions

Load-bearing architectural decisions, and where each is recorded:

| Decision | Where it's recorded |
| -------- | ------------------- |
| GraphQL is the single query surface (no REST reads) | `design/timeseries-ingest/design.md` |
| One Iceberg table per run; async-job ingest (staging → Trino load) | `design/timeseries-ingest/design.md` |
| Postgres holds metadata only; snapshots freeze "just enough metadata to requery the same data" | `design/plot-link/pdr.md` (round 1) |
| Message-level, per-stream dedup — MERGE on `(stream_id, msg_id)`, first-writer-wins, NULLs always ingested | `design/python-client/pdr.md` + `design.md` D11–D16 |
| Per-run ingest serialization (concurrent MERGEs commit-conflict) | `design/python-client/design.md` D14 |
| Fail-loud pre-checks (intra-chunk duplicate pairs; contract violations) | `design/python-client/design.md` D13 |
| Sync-only client; GraphQL hidden behind a typed API | `design/python-client/design.md` D1/D8 |
| d2 diagrams render-and-embed (SVG + collapsed source) | `design/python-client/pdr.md` (round 1) |
| A channel's identity is its fully qualified name (`<stream>.<channel>`), unique per run — no qualified path may be a dotted prefix of another | `design/stream-hierarchy/design.md` D3 |
| A run's table widens additively — each stream's file adds its channels; type drift fails loud, never retypes | `design/stream-hierarchy/design.md` D4 |
| The stream label IS the dedup `stream_id` — one concept for hierarchy and source redundancy | `design/stream-hierarchy/design.md` D1 |
| Explore scope is session state — the tree lists scoped runs only; removal confirms and drops the run's plotted channels | `design/stream-hierarchy/design.md` D11 + Amendment 2 |
| Gitflow (`feature/*` → `develop` → `master`), fast-forward-only merges, `master` released only | repo convention — enforced via git config (`merge.ff only`, `pull.ff only`); software-development skill `references/git-conventions.md` |
