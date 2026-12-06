---
sidebar_position: 3
---

# Development

How to run reData locally. Every workflow on this page has been executed and
verified on the development machine (macOS, Apple Silicon); the steps are
tool-agnostic apart from the noted platform bits.

## Prerequisites

- **Go 1.26+** (the module requires 1.26)
- **Node 26+** and **yarn 1.x** (frontend and docs site)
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
   cd redata-frontend && yarn install && yarn build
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

See the ConfigMap in `k8s/redata.yaml` for a complete file example. Unknown
YAML sections (`trino`, `s3`) are ignored — they are reserved for future
slices and the server does not use them today.

## Run the frontend in dev mode

```bash
cd redata-frontend
yarn install
yarn dev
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

## Tests

```bash
# Go unit tests (no database required)
cd redata-server && go test ./...

# Go integration tests — real PostgreSQL; skipped when the URL is unset
REDATA_TEST_POSTGRES_URL='postgres://redata:redata@localhost:55432/redata?sslmode=disable' \
  go test ./internal/store/ -v -count=1

# Frontend: strict typecheck + production build + lint
cd redata-frontend && yarn lint && yarn build

# Docs site (syncs the schema page automatically on start/build)
cd ../docs && yarn start    # or: yarn build
```

After changing `redata-server/graph/schemas/schema.graphqls`, regenerate the
downstream artifacts and commit them:

```bash
cd redata-frontend && yarn codegen   # typed GraphQL client
cd ../docs && yarn sync-schema       # generated schema page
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
yarn playwright install chromium   # once per machine
REDATA_E2E_BASE_URL=http://localhost:8080 yarn test:e2e
```

The base URL defaults to `http://localhost:8080`. Tests create and delete
their own runs via the API, so they are safe against a shared dev
database.
