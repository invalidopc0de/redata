---
sidebar_position: 3
---

# Development

How to run re:Data locally. Every workflow on this page has been executed and
verified on the development machine (macOS, Apple Silicon).

## Prerequisites

- **Go 1.26+** (the module requires 1.26)
- **bun 1.4+** (frontend) and **Node 26+ / yarn 1.x** (docs site)
- **Docker** (local PostgreSQL and image builds)

## Run the server locally

1. Start a PostgreSQL 14 (the same major the Kubernetes manifests use):

   ```bash
   docker run -d --name redata-dev-pg \
     -e POSTGRES_DB=redata -e POSTGRES_USER=redata -e POSTGRES_PASSWORD=redata \
     -p 55432:5432 postgres:14
   ```

2. Run the server with environment overrides — no config file needed:

   ```bash
   cd redata-server
   REDATA_POSTGRES_HOST=localhost \
   REDATA_POSTGRES_PORT=55432 \
   REDATA_POSTGRES_DATABASE=redata \
   REDATA_POSTGRES_USER=redata \
   REDATA_POSTGRES_PASSWORD=redata \
     go run ./cmd
   ```

   Migrations apply automatically at startup (the process fails fast with a
   clear log line on any problem). The server listens on `:8080` (`PORT`
   overrides): API at `/query`, playground at `/playground`, and `/` falls
   back to the playground when no static directory is configured.

3. To serve the web UI from the same process, build the frontend and point
   the server at it:

   ```bash
   cd redata-frontend && bun install && bun run build
   cd ../redata-server
   REDATA_STATIC_DIR="$PWD/../redata-frontend/dist" \
   REDATA_POSTGRES_HOST=localhost REDATA_POSTGRES_PORT=55432 \
   REDATA_POSTGRES_DATABASE=redata REDATA_POSTGRES_USER=redata \
   REDATA_POSTGRES_PASSWORD=redata \
     go run ./cmd
   ```

### Configuration

Settings come from a YAML file — `/etc/redata/redata.yaml` by default, or
`REDATA_CONFIG=/path/to/file` — and/or `REDATA_*` environment variables
(which win over the file). The default file location is **optional**: when
absent, the environment must supply the settings, and validation enforces
the required ones either way.

| Setting | Env override | Default / notes |
| --- | --- | --- |
| `postgres.host` | `REDATA_POSTGRES_HOST` | required |
| `postgres.port` | `REDATA_POSTGRES_PORT` | `5432` |
| `postgres.database` | `REDATA_POSTGRES_DATABASE` | required |
| `postgres.user` | `REDATA_POSTGRES_USER` | required |
| `postgres.password` | `REDATA_POSTGRES_PASSWORD` | optional |
| `postgres.sslmode` | `REDATA_POSTGRES_SSLMODE` | `disable` |
| `static_dir` | `REDATA_STATIC_DIR` | unset → `/` serves the playground |
| `docs_dir` | `REDATA_DOCS_DIR` | unset → no `/docs` mount; the image bakes the docs build at `/www/docs` and serves it same-origin at `/docs` |
| `trino.url` | `REDATA_TRINO_URL` | timeseries ingest |
| `trino.user` | `REDATA_TRINO_USER` | timeseries ingest |
| `trino.catalog` | `REDATA_TRINO_CATALOG` | Iceberg catalog for run tables (compose: `iceberg`) |
| `trino.namespace` | `REDATA_TRINO_NAMESPACE` | run-tables namespace (compose: `telemetry`) |
| `trino.staging_catalog` | `REDATA_TRINO_STAGING_CATALOG` | staging catalog (compose: `staging`) |
| `s3.endpoint` | `REDATA_S3_ENDPOINT` | timeseries ingest (compose: `http://seaweedfs:8333`) |
| `s3.region` | `REDATA_S3_REGION` | e.g. `us-east-1` |
| `s3.access_key` / `s3.secret_key` | `REDATA_S3_ACCESS_KEY` / `REDATA_S3_SECRET_KEY` | timeseries ingest; dev credentials |
| `s3.staging_bucket` | `REDATA_S3_STAGING_BUCKET` | timeseries ingest — uploaded chunks land here |
| `s3.warehouse_bucket` | `REDATA_S3_WAREHOUSE_BUCKET` | timeseries ingest — the Iceberg warehouse |
| `s3.path_style` | `REDATA_S3_PATH_STYLE` | `true` for SeaweedFS |
| `ingest.workers` | `REDATA_INGEST_WORKERS` | ≥ 1 for timeseries ingest (compose: 2) |
| `ingest.max_upload_bytes` | `REDATA_INGEST_MAX_UPLOAD_BYTES` | ≥ 1 for timeseries ingest — the upload size cap |

See the ConfigMap in `k8s/redata.yaml` and `docker-compose.yml`'s environment
for complete examples. The `trino`/`s3`/`ingest` settings are optional at
boot — the server starts and the metadata UI works without them — but the
timeseries endpoints answer 503 with the reason ("timeseries ingest not
configured, missing: …") until they are supplied: the check fails fast at
the feature boundary rather than at startup.

## Run the frontend in dev mode

```bash
cd redata-frontend
bun install
bun run dev
```

Vite serves on `http://localhost:5173` and proxies `/query` to
`http://localhost:8080`, so start the server first (previous section).

## Build and run the Docker image

```bash
docker build -t redata .
docker run --rm -p 8080:8080 \
  -e REDATA_POSTGRES_HOST=host.docker.internal \
  -e REDATA_POSTGRES_PORT=55432 \
  -e REDATA_POSTGRES_DATABASE=redata \
  -e REDATA_POSTGRES_USER=redata \
  -e REDATA_POSTGRES_PASSWORD=redata \
  redata
```

One container, everything in it: UI at `/`, API at `/query`, playground at
`/playground`. The process runs as non-root (uid 10001).
`host.docker.internal` reaches a PostgreSQL on the Docker host; on Linux,
use `--network host` or the bridge gateway IP instead.

The image can carry a build stamp — what `GET /api/v1/version` reports
for an authenticated caller. For the compose stack, `scripts/build-image.sh`
computes the stamps from the host's git (commit, branch, build time, dirty
flag) and rebuilds and recreates the `redata` service. A plain
`docker build` or `docker compose build` leaves them empty — the image
carries no git metadata to look up, so the server reports its `buildinfo`
defaults (version `dev`); dev runs of the server itself fill the gap with
a startup git lookup of the live tree.

## Tests

```bash
# Go unit tests (no database required)
cd redata-server && go test ./...

# Go integration tests — real PostgreSQL; skipped when the URL is unset
REDATA_TEST_POSTGRES_URL='postgres://redata:redata@localhost:55432/redata?sslmode=disable' \
  go test ./internal/store/ -v -count=1

# Frontend: strict typecheck + production build + lint
cd redata-frontend && bun run lint && bun run build

# Docs site (syncs the schema page automatically on start/build)
cd ../docs/site && yarn start    # or: yarn build
```

The built docs site ships inside the Docker image (`/www/docs`) and the
server serves it same-origin at `/docs` (`REDATA_DOCS_DIR`); the app
header's **Docs** link opens it. For a local `go run` with docs, point
`REDATA_DOCS_DIR` at `docs/site/build` (the Vite dev server proxies
`/docs` to `REDATA_DEV_PROXY`).

After changing `redata-server/graph/schemas/schema.graphqls`, regenerate the
downstream artifacts and commit them:

```bash
cd redata-frontend && bun run codegen   # typed GraphQL client
cd ../docs/site && yarn sync-schema       # generated schema page
```

## End-to-end API smoke test

`scripts/smoke.py` (repo root) exercises the whole GraphQL surface against a
running instance — happy paths, property upsert, cascade deletes, every
error message, limit clamping — plus static serving and the SPA fallback:

```bash
python3 scripts/smoke.py http://localhost:8080
```

It uses only the Python standard library and exits non-zero on any failed
check. This is the suite referenced by the verification statuses on the
[overview](index.md) page.

## Browser end-to-end tests (Playwright)

`redata-frontend/e2e/` drives the real UI in Chromium against a running
instance: a full run-lifecycle journey (create → inspect → property CRUD →
rename → delete) driven exclusively through accessible queries — so it
doubles as a keyboard/AT sanity check — plus search filtering, the
run-not-found state, and axe WCAG 2.x AA scans of every page and the
destructive dialog. Any console error fails the journey tests.

```bash
cd redata-frontend
bunx playwright install chromium   # once per machine
REDATA_E2E_BASE_URL=http://localhost:8080 bun run test:e2e
```

The base URL defaults to `http://localhost:8080`. Tests create and delete
their own runs via the API, so they are safe against a shared dev
database.
