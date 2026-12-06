---
sidebar_position: 2
---

# Architecture

What exists today, and how the pieces fit. (Planned components — timeseries
via Trino/Iceberg, blobs via S3-compatible storage — are deliberately not
described here; see the README roadmap.)

## Shape

A **single Go binary** serves everything: the GraphQL API, the playground,
and the built web UI. It owns its database schema and applies migrations at
startup. **PostgreSQL** holds all persistent state.

```
                ┌──────────────────────────── one container / process ────────────────────────────┐
                │                                                                                 │
 [Browser] ─────┼──▶  Go server (:8080)                                                           │
   GET /        │    ┌──────────────────────────────────────────────┐                             │
   GET /assets  │    │ HTTP mux (internal/server)                   │                             │
                │    │   /query       ──▶ gqlgen handler            │                             │
   POST /query  │    │   /playground  ──▶ playground                │                             │
                │    │   everything   ──▶ static files (/www/static)│                             │
                │    │                + SPA fallback → index.html   │                             │
                │    └───────────────┬──────────────────────────────┘                             │
                │                    ▼                                                            │
                │            resolvers (graph/)                                                   │
                │                    ▼                                                            │
                │            store layer (internal/store, pgx pool)                               │
                │                    ▼ SQL                                                         │
                └────────────────────┼────────────────────────────────────────────────────────────┘
                                     ▼
                             [PostgreSQL :5432]
                              redata_systems
                              redata_runs
                              redata_run_properties
                              (schema owned by the server:
                               goose migrations embedded in the binary,
                               applied at startup, fail-fast)
```

## Server (`redata-server/`)

Go 1.26 + [gqlgen](https://gqlgen.com), dependencies vendored so builds are
offline and reproducible. Layout:

| Package | Responsibility |
| --- | --- |
| `cmd/` | Wiring: config → store (migrations) → resolvers → HTTP. Any startup failure exits non-zero with a clear log line. |
| `internal/config` | YAML config (`/etc/redata/redata.yaml`, override `REDATA_CONFIG`) + `REDATA_*` environment overrides. The default file is optional — env vars and defaults must then supply everything, and validation enforces the required settings either way. |
| `internal/store` | `SystemStore` / `RunStore` / `PropertyStore` interfaces over a pgx connection pool, plus the embedded goose migrations (`migrations/`). Runs are returned fully loaded (system joined, properties batch-loaded — no N+1). Driver/constraint errors map to `ErrNotFound` / `ErrAlreadyExists` sentinels. |
| `internal/server` | The HTTP mux: `/query`, `/playground`, static serving with SPA fallback, directory-listing disabled. |
| `graph/` | gqlgen-generated schema code and the resolver implementations. Resolvers depend on the store **interfaces**, so they're tested with in-memory fakes. |

 goose requires `database/sql`, so the server briefly opens a stdlib
connection at startup to apply migrations, then serves queries through the
pgx pool.

### Schema ownership

The server owns its Postgres schema exclusively: migrations live in
`internal/store/migrations/` (embedded via `embed.FS`, applied by goose at
startup, tracked in Postgres). The Kubernetes initdb script creates **only**
Trino's Iceberg JDBC-catalog tables — infrastructure for a future slice,
not application schema.

## Database (PostgreSQL 14)

Three tables, created by migration `00001_init`:

- `redata_systems` — `system_id` (uuid PK, `gen_random_uuid()`), `name` (unique).
- `redata_runs` — `run_id` (uuid PK), `name`, nullable `system_id` FK,
  `created_at` / `updated_at` (timestamptz, default `now()`), indexed on
  `created_at DESC` for the run list.
- `redata_run_properties` — `property_id` (uuid PK), `run_id` FK with
  `ON DELETE CASCADE`, `name`, `value`, and `UNIQUE (run_id, name)` — the
  constraint that makes property upserts work.

All ids are server-generated UUIDs; `updated_at` is maintained by the store
on rename (no DB triggers).

## Frontend (`redata-frontend/`)

React 19 + Vite 6 + TypeScript (strict) + shadcn/ui on Radix (Mira dense
style, Sky accent, dark theme, square corners) + Tailwind CSS v4 +
react-router 7; bun is the package manager. shadcn supplies dialogs,
tables, and forms used for their intended purpose; the UI is dense and
keyboard-first (visible focus, Enter/Esc in dialogs and forms).

- **Data layer:** [urql](https://urql.dev) v5 client against same-origin
  `/query` (the Go server serves UI and API from one origin; Vite proxies
  `/query` to `localhost:8080` in frontend-only dev). Network-only by
  design — no document cache, so every read reflects server state (a cache
  served stale results after mutations).
- **Type safety:** `graphql-codegen` generates TypeScript types from the
  server's `schema.graphqls` — the single source of truth for the contract.
  Operations in `src/api/operations.ts` carry `TypedDocumentNode`
  annotations, so queries/mutations are type-checked end to end. Generated
  types are committed; `bun run codegen` regenerates them after schema changes.
- **Pages:** Home (run list + create), Search (client-side name filter over
  the bounded run list), RunInfo (run details, property CRUD, rename,
  delete-with-confirmation). Explorer is an unimplemented stub.

## Deployment

- **Docker image** (`Dockerfile`): multi-stage — `oven/bun:1` builds the
  frontend, `golang:1.27` builds the server (`CGO_ENABLED=0`, vendored
  deps), and a `debian:bookworm-slim` runtime runs it as a non-root user
  (uid 10001) with the frontend baked into `/www/static`
  (`REDATA_STATIC_DIR`). Configuration comes from the environment or a
  mounted config file; the image itself carries no secrets.
- **Kubernetes dev environment** (`k8s/` + `skaffold.yaml`): namespace
  `redata` runs the full stack — Postgres (metadata + Trino's Iceberg
  JDBC-catalog tables), SeaweedFS (S3: staged uploads + Iceberg warehouse),
  Trino pinned to the live-verified 484 (Iceberg + hive-staging catalogs),
  and the reData deployment (config ConfigMap mounted at `/etc/redata`).
  The timeseries pipeline runs end to end in-cluster. `skaffold run`
  port-forwards the server to http://localhost:18090. The README documents
  the minikube/skaffold workflow; `deploy/` + `docker-compose.yml` hold the
  equivalent Compose stack used for backend live-verification.

## Where data goes (and doesn't)

| Data | Store | Notes |
| --- | --- | --- |
| Systems, runs, run properties | PostgreSQL | Application schema (goose migrations in the binary) |
| Run ↔ system association | PostgreSQL (FK) | Set at run creation, immutable |
| Timeseries samples + channel catalog | Iceberg on SeaweedFS (S3) + PostgreSQL | Parquet uploads staged on S3, ingested by Trino; channel/job metadata in Postgres |
| Blobs | — | Not implemented; the schema's Blob types are roadmap placeholders |
