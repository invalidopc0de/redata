---
sidebar_position: 2
---

# Architecture

What exists today, and how the pieces fit. The engineering-side detail —
component inventory, shared contracts, cross-feature data flow — lives in
the repo's `docs/architecture.md`; this page is the same picture at a glance.
Blobs remain roadmap; nothing here describes them.

## Shape

A **single Go binary** serves everything: the GraphQL API, the playground,
the REST upload endpoint, and the built web UI from one origin. It owns its
metadata schema and applies migrations at startup. Behind it, two storage
systems split the work:

- **PostgreSQL** holds all catalog metadata — systems, runs, properties,
  streams, the channel catalog, ingest jobs, plot snapshots.
- **A lakehouse** holds the telemetry itself: Parquet chunks staged on
  **SeaweedFS** (S3-compatible), loaded by **Trino** (pinned to 484) into
  **Iceberg** tables — one widening table per run.

```
                  ┌────────────────── one Go process (:8080) ──────────────────┐
 [Browser UI] ───▶│  GraphQL API ──▶ resolvers ──▶ store (pgx pool)            │
 [Python client]─▶│                    │                    │                  │
   queries,       │                    ▼                    ▼                  │
   uploads        │            [PostgreSQL :5432]     series ──▶ Trino 484     │
                  │  REST upload ──▶ ingest pipeline        (Iceberg engine)   │
                  │                    │ (async jobs)           ▲              │
                  └────────────────────┼────────────────────────┼──────────────┘
                                       ▼ stage chunks           │ MERGE load ·
                              [SeaweedFS (S3)] ─────────────────┘ bucketed reads
                               staging buckets +
                               Iceberg warehouse
                               (one widening table per run)
```

Ingest is asynchronous: an upload stages the chunk on S3 and returns a job
immediately; a worker discovers the Parquet schema, resolves the file's
stream, pre-checks the contract, and MERGE- or INSERT-loads the run's table
— with message-level dedup on `(stream_id, msg_id)` pairs and one job at a
time per run, so redundant uploaders (umbilical and RF) converge without
duplicating data or racing commit conflicts.

## Server (`redata-server/`)

Go + [gqlgen](https://gqlgen.com), dependencies vendored so builds are
offline and reproducible. Layout:

| Package | Responsibility |
| --- | --- |
| `cmd/` | Wiring: config → store (migrations) → resolvers → HTTP. Any startup failure exits non-zero with a clear log line; an incomplete timeseries config degrades instead — the upload endpoints answer 503 with the reason until it is supplied. |
| `internal/config` | YAML config (`/etc/redata/redata.yaml`, override `REDATA_CONFIG`) + `REDATA_*` environment overrides. The default file is optional — env vars and defaults must then supply everything, and validation enforces the required settings either way. |
| `internal/store` | Store interfaces (systems, runs, properties, channels, jobs, streams, snapshots) over a pgx connection pool, plus the embedded goose migrations (`migrations/`). Runs are returned fully loaded (system joined, properties batch-loaded — no N+1). Driver/constraint errors map to `ErrNotFound` / `ErrAlreadyExists` sentinels. |
| `internal/ingest` | The upload handler and async job pipeline: multipart streaming with size caps, schema discovery, stream-label resolution from the reserved `stream_id` column, qualified-name prechecks, ALTER-additive table evolution, MERGE/INSERT load, per-run serialization, `deduplicatedRows` accounting. |
| `internal/series` + `internal/trino` | Bucketed series over the Iceberg run tables via Trino — server-side downsampling at microsecond bucket granularity (1 µs floor), a per-bucket min/avg/max envelope, channel-count caps, typed invalid-input errors. |
| `internal/stats` | Lazy catalog channel statistics over the same tables: sampled inter-sample deltas (rate, mean, spread) and quantization-step detection, coalesced per channel (singleflight) and cached in the catalog row under a (row-count, ts-max) key — a data change invalidates, a repeat read is free. |
| `internal/server` | The HTTP mux: `/query`, `/playground`, the REST upload route, static serving with SPA fallback, the docs site at `/docs` (`REDATA_DOCS_DIR` — a separate static app, its own 404 page), directory-listing disabled. |
| `graph/` | gqlgen-generated schema code and resolver implementations. Resolvers depend on the store **interfaces**, so they're tested with in-memory fakes. |

goose requires `database/sql`, so the server briefly opens a stdlib
connection at startup to apply migrations, then serves queries through the
pgx pool.

### Schema ownership

The server owns its Postgres schema exclusively: migrations live in
`internal/store/migrations/` (embedded via `embed.FS`, applied by goose at
startup, tracked in Postgres). The Kubernetes initdb script creates **only**
Trino's Iceberg JDBC-catalog tables — lakehouse infrastructure, never
application schema.

## Database (PostgreSQL)

Six migrations (`00001_init` … `00006_streams`), seven tables:

- `redata_systems` — `system_id` (uuid PK), `name` (unique).
- `redata_runs` — `run_id` (uuid PK), `name`, nullable `system_id` FK
  (immutable after creation), timestamps, indexed on `created_at DESC`.
- `redata_run_properties` — `run_id` FK with `ON DELETE CASCADE`,
  `UNIQUE (run_id, name)` — the constraint that makes property upserts work.
- `redata_ts_channels` — the channel catalog: qualified name (unique per
  run), bare name, unit, Iceberg column, row counts, and the `stream_id` FK.
- `redata_ts_ingests` — ingest jobs: status, verbatim error, chunk id
  (idempotent retries), dedup count.
- `redata_plot_snapshots` — frozen plot definitions under a short code
  (channels + range + buckets + zoom window); metadata only, never data.
- `redata_streams` — the run's logical streams; the label *is* the dedup
  `stream_id` value (one concept for hierarchy and redundancy).

All ids are server-generated UUIDs.

## The lakehouse

One Iceberg table per run, format v2, on SeaweedFS (S3), written and read
through Trino pinned to 484 — the pin is live-verified, and the dedup
mechanism (MERGE first-writer-wins on `(stream_id, msg_id)`, NULLs always
ingested) was spike-verified on exactly this stack. The table **widens
additively**: each stream's file adds its channels via `ALTER`, and a type
drift against an existing channel fails the job loudly with a schema-mismatch
error —
evolution never retypes. Reserved columns (`msg_id`, `stream_id`) are
adopted onto pre-existing tables the same way.

## Frontend (`redata-frontend/`)

React 19 + Vite + TypeScript (strict) + shadcn/ui on Radix (Mira dense
style, Sky accent, dark theme, square corners) + Tailwind CSS v4 +
react-router 7; bun is the package manager. shadcn supplies dialogs, tables,
and forms used for their intended purpose; the UI is dense and
keyboard-first (visible focus, Enter/Esc in dialogs and forms; the channel
tree is a single-tab-stop roving-focus tree).

- **Data layer:** [urql](https://urql.dev) v5 client against same-origin
  `/query` (the Go server serves UI and API from one origin; Vite proxies
  `/query` in frontend-only dev). Network-only by design — no document
  cache, so every read reflects server state (a cache served stale results
  after mutations).
- **Type safety:** `graphql-codegen` generates TypeScript types from the
  server's `schema.graphqls` — the single source of truth for the contract.
  Operations carry `TypedDocumentNode` annotations, so queries/mutations are
  type-checked end to end. Generated types are committed; `bun run codegen`
  regenerates them after schema changes.
- **Pages:** Home (run list + create + client-side filter), RunInfo (run
  details, property CRUD, rename, delete-with-confirmation, and the Telemetry
  section — collapsible job columns, the upload dialog, the channel list, and
  the "Explore channels" jump), and Explore (session-scoped channel tree with
  stream boundaries and qualified paths, plotting with gesture zoom/pan +
  range re-query + crosshair, snapshot capture/replay, run-selector dialog).

## Deployment

- **Docker image** (`Dockerfile`): multi-stage — `oven/bun:1` builds the
  frontend, a `node:22` stage builds the Docusaurus docs site, Go builds
  the server (`CGO_ENABLED=0`, vendored deps), and a `debian:bookworm-slim`
  runtime runs it as a non-root user (uid 10001) with the frontend baked
  into `/www/static` (`REDATA_STATIC_DIR`) and the docs into `/www/docs`
  (`REDATA_DOCS_DIR`, served same-origin at `/docs`). Configuration
  comes from the environment or a mounted config file; the image carries no
  secrets. `docker-compose.yml` brings up the full local stack (server +
  Postgres + SeaweedFS + Trino) at http://localhost:8080.
- **Kubernetes dev environment** (`k8s/` + `skaffold.yaml`): namespace
  `redata` runs the same stack — Postgres (metadata + Trino's Iceberg
  JDBC-catalog tables), SeaweedFS, Trino 484 (Iceberg + hive-staging
  catalogs), and the re:Data deployment (config ConfigMap mounted at
  `/etc/redata`). `skaffold run` port-forwards the server to
  http://localhost:18090; the timeseries pipeline runs end to end in-cluster.

## Where data goes (and doesn't)

| Data | Store | Notes |
| --- | --- | --- |
| Systems, runs, run properties | PostgreSQL | Application schema (goose migrations in the binary) |
| Run ↔ system association | PostgreSQL (FK) | Set at run creation, immutable |
| Streams, channel catalog (qualified names, units, Iceberg columns), ingest jobs | PostgreSQL | The catalog the tree, plots, and job views read |
| Plot snapshots | PostgreSQL | Frozen definitions — metadata only; replay re-queries the lakehouse |
| Timeseries samples | Iceberg on SeaweedFS (S3), via Trino | One widening table per run; Parquet chunks staged on S3 first |
| Dedup keys | Iceberg columns + catalog | `(stream_id, msg_id)` MERGE first-writer-wins; per-run job serialization |
| Blobs | — | Not implemented; the schema's Blob types are roadmap placeholders |

Deleting a run cascades its metadata (properties, channels, jobs) but does
**not** drop its Iceberg table — no garbage collection exists in this slice;
the lake data stays until removed out-of-band (recorded residual, S-3).
