# Run Management & Properties (Core Slice) — Design Proposal

Status: Approved (PDR 2026-12-04; CDR 2026-12-05)
Author: Mark Saunders
Date: 2026-12-04
Branch: `feature/runs-and-properties` (off `feature/go-server`)
Design folder: `docs/design/run-management/` — this document plus the frozen review records `pdr.md` / `cdr.md`.

## Problem

reData is a self-hosted service for storing and retrieving hardware test data
(rocket engine test campaigns, HITL, flight data). The repo currently has a
GraphQL skeleton (gqlgen, every resolver panics "not implemented"), stub
frontend pages with no API integration, and a Dockerfile that still builds the
**deleted** Rust server — so `skaffold build` fails and nothing is runnable.

This slice makes the project real for the first time: fix the Go-server switch
so the environment builds and runs, then deliver roadmap items 1–2 end to end —
**run management (create/update/delete)** and **run key/value properties** —
across schema, Postgres, resolvers, and frontend. Everything later in the
roadmap (blobs, timeseries, plotting, badges) builds on this foundation.

## Requirements

Requirement text lives in [`docs/requirements.md`](../../requirements.md) —
the authoritative record, now consolidated across slices. This slice's
requirements, by category:

- **Functional:** REQ-runs.create, REQ-runs.rename, REQ-runs.delete,
  REQ-runs.list, REQ-props.manage, REQ-systems.minimal, REQ-frontend.wired,
  REQ-env.dev, REQ-docs.contract
- **Interface:** REQ-api.graphql, REQ-db.schema, REQ-config.file-env,
  REQ-api.http
- **Non-functional:** REQ-security.no-auth, REQ-repo.conventions,
  REQ-startup.fail-fast, REQ-testing.no-docker

Out of scope for this slice: consolidated in `docs/requirements.md`
("Out of scope"). At slice time that meant: timeseries ingest/plotting,
blobs and badges, system management beyond create/list, run relinking,
server-side search, auth/TLS/ingress/secret management, and frontend
automated test infrastructure (the last closed during implementation by the
Playwright suite — deviation 14).

## Existing context

- **Server**: Go 1.23 module `github.com/invalidopc0de/redata-server`,
  gqlgen v0.17.64, deps vendored. `graph/schemas/schema.graphqls` defines
  System/Run/RunProperty/RunTag/Blob; `cmd/server.go` wires a bare handler
  (playground + `/query`, PORT env). Resolvers panic. `internal/` is empty.
- **Frontend**: React 18 + Vite 6 + TypeScript + Mantine 7 + react-router 7 +
  Chart.js. Pages Home/Search/RunInfo/Explorer are ~15-line stubs. **No
  GraphQL client dependency exists yet.**
- **k8s (dev, minikube + skaffold)**: postgres:14 (initdb ConfigMap creates
  `redata_runs` + Trino's Iceberg JDBC-catalog tables), trino (Iceberg catalog
  on JDBC/postgres + S3/Minio warehouse `s3a://redata-timeseries-storage`),
  minio (init script creates `redata-blob-storage` and — misspelled —
  `redata-timeseres-storage`), redata deployment (image `redata`, config
  ConfigMap at `/etc/redata`, ClusterIP :8080, skaffold port-forward 8080).
  Postgres has **no PVC** — data is ephemeral per pod, which makes schema
  ownership changes safe in dev.
- **Dockerfile**: stale — builds Rust from `src/redata-server` (path gone) and
  sets `ROCKET_*` env vars. Skaffold builds this image, so the dev loop is
  broken today.
- **Conventions**: gitlint restricts commit types to `fix,feat,chore,build,docs`;
  pre-commit runs whitespace/YAML/large-file checks; README roadmap tracks
  progress with checkboxes.

## Prior art

- **pgx/v5** (jackc) — *adopt*: the standard pure-Go Postgres driver,
  `database/sql`-compatible, works with `CGO_ENABLED=0`. Used directly in a
  thin store layer rather than through an ORM.
- **goose** (pressly) — *adopt* for migrations: Go-native, SQL-first,
  embeds migration files via `embed.FS`, keeps a history table. Chosen over
  golang-migrate (equally rated, more CLI-oriented) and Atlas (declarative,
  heavier than needed); chosen over the status quo (initdb ConfigMap scripts:
  no versioning, no upgrade path for self-hosted installs).
- **sqlc** — *reject for now*: type-safe generated queries would add a second
  codegen toolchain; the SQL surface here is ~8 statements. Revisit if the
  query surface grows.
- **ORMs (gorm, ent)** — *reject*: implicit schema/SQL fights explicit goose
  migrations and the project's small, hand-shaped schema.
- **urql** (~8 KB, React hooks, exchange-based) — *adopt* as the frontend
  GraphQL client, over Apollo Client (~33 KB, normalized cache not needed at
  this stage) and bare `graphql-request`/TanStack Query (fine, but The Guild's
  codegen integration is tighter with urql).
- **graphql-codegen** (typescript + typescript-operations + urql plugins) —
  *adopt*: generates TS types from `redata-server/graph/schemas/schema.graphqls`
  so the frontend compiles against the real contract. Hand-written types
  rejected (drift risk as the roadmap grows).
- **Serving the SPA from the Go server** — *adopt*: parity with the old
  Dockerfile (`/www/static`), one container instead of an nginx sidecar.

## Options considered

Key decisions; the rest of the design follows from them.

### D1: Role of `System` in this slice

- **Option A (chosen): optional link + minimal system support.** `Run.system`
  becomes nullable; add `redata_systems` table, `createSystem`, `systems`
  query. Systems are set at run creation and immutable afterwards.
  - Pros: the existing schema draft's intent works; no resolver panics; the
    domain (tests run against hardware systems) is represented; cheap (~1
    table, 2 resolvers).
  - Cons: slightly more than the strict roadmap minimum.
- **Option B: delete `System` from the schema entirely until system
  management is a roadmap item.**
  - Pros: smallest possible slice. Cons: throws away drafted design; re-adding
    later is churn; `createSystem` stub still has to be removed.

### D2: Property mutation semantics

- **Chosen: `setRunProperty` upserts on `(runId, name)`** (UNIQUE constraint +
  `ON CONFLICT DO UPDATE`), plus `updateRunProperty(id, value)` and
  `deleteRunProperty(id)`.
  - Pros: setting a known key is one call — natural for key/value metadata;
    the UI never hits duplicate-name errors.
  - Alternative (create/update only) rejected: pushes conflict handling onto
    every caller for no benefit at this stage.

### D3: Listing runs

- **Chosen: `runs(limit, offset)` with defaults (50/0), newest first.**
  - Pros: bounded queries, trivial SQL, enough for the stub pages.
  - Alternative (cursor pagination) rejected as premature; limit/offset can be
    swapped for cursors later without breaking clients.

### D4: Schema ownership

- **Chosen: goose migrations embedded in the server, run at startup.**
  - Pros: versioned, works for self-hosted upgrades, single source of truth.
  - The k8s postgres-init ConfigMap keeps **only** Trino's Iceberg catalog
    tables (infrastructure, not app schema); its `redata_runs` table is
    removed. Postgres pods are ephemeral (no PVC), so existing dev clusters
    pick this up on restart with no data-loss concerns.
  - Alternatives: extend initdb scripts (no versioning — rejected);
    golang-migrate (viable; goose preferred for embed simplicity).
  - Note: goose + single replica is safe; if replicas ever scale >1, migration
    locking needs revisiting (recorded under spikes).

### D5: Frontend data layer

- **Chosen: urql + graphql-codegen reading the server schema by relative
  path** (`../redata-server/graph/schemas/schema.graphqls`).
  - Pros: type-safe operations from the single source of truth; tiny bundle;
    same-origin `/query` in-cluster needs no proxy config, and Vite proxies in
    local dev.
  - Alternatives: Apollo (weight), hand-written types (drift).

### D6: Serving the frontend

- **Chosen: Go server serves static files from a configurable dir (default
  `/www/static`) with SPA fallback to `index.html`; playground moves to
  `/playground`; if the static dir is absent (local `go run`), `/` serves the
  playground instead.**
  - Alternative (separate nginx container/service) rejected: extra k8s surface
    in dev for no gain while the API and UI ship in one image.

### D7: Delete semantics

- **Chosen: hard delete with `ON DELETE CASCADE`** for run properties.
  - Soft delete rejected for now (no compliance/audit requirement at this
    stage; easy to add later as a `deleted_at` column + migration).

## Proposed design

### Server layout

```
redata-server/
├── cmd/server.go                 # wiring: config → DB (+migrate) → resolvers → HTTP
├── internal/
│   ├── config/config.go          # YAML load + env overrides; DSN building
│   ├── store/
│   │   ├── store.go              # domain types + SystemStore/RunStore/PropertyStore interfaces
│   │   ├── postgres.go           # pgxpool open, goose embed.FS migrate-up on startup
│   │   ├── system.go, run.go, property.go   # pgx implementations
│   │   └── migrations/00001_init.sql
│   └── server/server.go          # HTTP mux: /query, /playground, static+SPA fallback
└── graph/                        # gqlgen generated code + resolver implementations
```

- `graph.Resolver` holds the three store interfaces (dependency injection in
  `cmd/server.go`); resolvers stay thin — validate input, call store, map
  errors.
- Error mapping: not-found → `run(id:)` returns null / mutations return a
  user-facing GraphQL error; unique-violation on property set is impossible
  (upsert); FK violation on `createRun.systemId` → clear "unknown system"
  error. All store errors wrap `log` + surface as GraphQL errors, never panics.
- `updated_at` is maintained app-side in `UpdateRun` (no DB trigger).

### GraphQL schema (delta from current draft)

```graphql
type System  { id: ID!  name: String! }

type Run {
  id: ID!
  name: String!
  system: System              # now nullable
  properties: [RunProperty!]!
  createdAt: String!          # RFC3339; custom Time scalar is a later upgrade
  updatedAt: String!
}

type RunProperty { id: ID!  run: Run!  name: String!  value: String! }

input NewSystem       { name: String! }
input NewRun          { name: String!  systemId: ID }
input UpdateRun       { id: ID!  name: String! }
input NewRunProperty  { runId: ID!  name: String!  value: String! }
input UpdateRunProperty { id: ID!  value: String! }

type Query {
  systems: [System!]!
  run(id: ID!): Run
  runs(limit: Int, offset: Int): [Run!]!
  runProperties(runId: ID!): [RunProperty!]!
}

type Mutation {
  createSystem(input: NewSystem!): System!
  createRun(input: NewRun!): Run!
  updateRun(input: UpdateRun!): Run!
  deleteRun(id: ID!): Boolean!
  setRunProperty(input: NewRunProperty!): RunProperty!
  updateRunProperty(input: UpdateRunProperty!): RunProperty!
  deleteRunProperty(id: ID!): Boolean!
}
```

`RunTag`, `Blob`, `BlobParent` stay as inert placeholders (future roadmap
items). UUIDs are generated by Postgres (`gen_random_uuid()`); the API
exposes them as GraphQL `ID` strings.

### Postgres schema (migration `00001_init.sql`)

```sql
CREATE TABLE redata_systems (
    system_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name      varchar(255) NOT NULL UNIQUE
);

CREATE TABLE redata_runs (
    run_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       varchar(255) NOT NULL,
    system_id  uuid REFERENCES redata_systems(system_id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX redata_runs_created_at_idx ON redata_runs (created_at DESC);

CREATE TABLE redata_run_properties (
    property_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id      uuid NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    name        varchar(255) NOT NULL,
    value       text NOT NULL,
    UNIQUE (run_id, name)
);
```

The k8s `postgres-init` ConfigMap loses its `redata_runs` table (server-owned
now) and keeps the Iceberg catalog tables for Trino.

### Config (REQ-config.file-env)

`/etc/redata/redata.yaml` (path overridable via `REDATA_CONFIG`):

```yaml
postgres:
  host: postgres
  port: 5432
  database: redata
  user: redata
  password: <dev secret>
  sslmode: disable
static_dir: /www/static        # optional; absent → playground at /
# trino: ... (unchanged, unused this slice)
# s3: ...    (unchanged, unused this slice)
```

Loaded with `gopkg.in/yaml.v3` (already vendored transitively; becomes a
direct dep). Env overrides for anything sensitive-ish
(`REDATA_POSTGRES_HOST/PORT/DATABASE/USER/PASSWORD`, `REDATA_STATIC_DIR`) so
local `go run` needs no file. `k8s/redata.yaml`'s ConfigMap gains the
`postgres` section (dev secrets, consistent with the existing README NOTE).

### Dockerfile (replaces the stale Rust one)

```
node:23            → yarn install --frozen-lockfile; yarn build   (frontend dist)
golang:1.23-bookworm → COPY redata-server (vendor/ included);
                       CGO_ENABLED=0 go build -o /redata-server ./cmd
debian:bookworm-slim → binary → /app/redata-server; dist → /www/static;
                       non-root user; ENV PORT=8080; ENTRYPOINT binary
```

No `ROCKET_*` env vars. Skaffold needs no changes (same image name/context).

### Frontend

- **Deps**: `@urql/react`, `@urql/core`, `graphql`; dev:
  `@graphql-codegen/cli`, `@graphql-codegen/typescript`,
  `@graphql-codegen/typescript-operations`, `@graphql-codegen/urql-integration`.
  `codegen.ts` points at `../redata-server/graph/schemas/schema.graphqls`,
  emits `src/api/generated/`; script `yarn codegen`.
- **Client**: `src/api/client.ts` — urql `Client` with `url: '/query'`
  (same-origin in-cluster; Vite dev proxy forwards `/query` →
  `http://localhost:8080` in `vite.config.ts`).
- **Pages**:
  - *Home*: recent runs table (name, system, created) + "New Run" modal
    (name + optional system picker fed by `systems` query); rows link to
    `/run/:id`. Errors render as Mantine `Alert`s.
  - *Search*: `runs` query, client-side name filter (server-side search is a
    later roadmap-adjacent item).
  - *RunInfo*: run header (name — editable via modal, system, created/
    updated), properties table with add (upsert by name), inline edit value,
    delete row; "Delete run" with Mantine confirmation modal; navigate back
    after delete.
  - *Explorer*: unchanged stub.
- `.gitignore` additions repo-root: `.DS_Store`, `.idea/` (chore commit).

### Housekeeping included in this branch

- `docs:` commit — this design doc.
- `chore:` commit — `.gitignore` (.DS_Store, .idea).
- `fix(k8s)` — MinIO bucket typo; postgres-init ConfigMap cleanup; redata
  ConfigMap postgres section. (Trino ClusterIP fix already landed on
  `feature/go-server` as `0b07d77`.)
- README roadmap: check off items 1–2 at CDR (`docs:` commit).

## Interface contracts

| Contract | Direction | Definition | Status |
| -------- | --------- | ---------- | ------ |
| GraphQL schema (REQ-api.graphql) | exposes | Schema delta above; resolvers implement all listed fields/inputs | proposed |
| HTTP surface (REQ-api.http) | exposes | `POST/GET /query`, `/playground`, `/` + `/assets/*` static w/ SPA fallback | proposed |
| Config file (REQ-config.file-env) | depends | `postgres` section + `static_dir`; env overrides `REDATA_*` | proposed |
| Postgres schema (REQ-db.schema) | exposes (owns) | 3 tables, goose-managed; initdb keeps only Iceberg catalog tables | proposed |
| `schema.graphqls` file path | depends (frontend) | codegen reads `../redata-server/graph/schemas/schema.graphqls` | proposed |

## Data flow

```
                 ┌─────────────────────────── k8s ns: redata ───────────────────────────┐
                 │                                                                      │
 [Browser] ──────┼──▶ [redata pod :8080]                                                │
   GET /         │      ┌──────────────────────────────┐                                 │
   GET /assets/* │      │ Go server (one process)      │                                 │
                 │      │                              │                                 │
   POST /query   │      │  mux ──▶ /query ──▶ gqlgen ──┼──▶ store layer (pgx/v5)         │
   (GraphQL ops) │      │   │         handler   resolvers        │  SQL                  │
                 │      │   │                        │            ▼                      │
   GET /playground│     │   └──▶ /playground    ┌─────┴─────┐  [postgres :5432]          │
                 │      │                       │ goose     │   redata_systems           │
                 │      │        startup: ─────▶│ migrate   │   redata_runs              │
                 │      │        (fail-fast)    └───────────┘   redata_run_properties    │
                 │      │                                           ▲                   │
                 │      │  static ──▶ /www/static (SPA fallback)     │ initdb (Trino     │
                 │      │                                            │ Iceberg catalogs)│
                 │      └──────────────────────────────┘                                 │
                 │                                                                      │
                 │   later slices: server ──▶ [trino] ──▶ Iceberg/Parquet on [minio]     │
                 │                   server ──▶ S3 API on [minio] (blobs)                │
                 └──────────────────────────────────────────────────────────────────────┘
```

### Flow description

1. **GraphQL reads** — Browser `POST /query` → mux → gqlgen handler →
   resolver → store method → pgx pool → Postgres → rows mapped to domain
   types → resolver maps to GraphQL models → JSON response. `Run.properties`
   and `Run.system` are resolved per-run by the store (single queries with
   JOINs; no N+1 at this scale — a DataLoader can come later if lists grow).
2. **GraphQL writes** — same path; mutations `INSERT`/`UPDATE`/`DELETE` in one
   statement where possible (`ON CONFLICT DO UPDATE` for property upsert;
   `RETURNING` for fresh rows incl. `updated_at = now()`), then re-read via
   the same mappers.
3. **Static/SPA** — `GET /` and unknown non-`/query` paths → static file
   server rooted at `static_dir`; missing file → `index.html` (client-side
   routing). If `static_dir` is absent, `/` serves the playground (local dev).
4. **Startup** — config load (file + env) → fail fast on parse errors →
   open pgx pool (ping) → `goose Up` embedded migrations → bind resolvers →
   listen. Any failure logs clearly and exits non-zero (k8s surfaces it as
   CrashLoopBackOff with readable logs).
5. **Error paths** — SQL no-rows: `run(id:)` → `null`; mutations → GraphQL
   error with user-facing message (e.g. "run not found", "unknown system").
   FK/unique violations → mapped messages, never stack traces. Transport
   errors (DB down mid-flight) → GraphQL `errors` entry + server log. Bad
   input (empty name, bad UUID) → validation error before hitting the DB.
6. **Edge cases** — `deleteRun` cascades properties (DB-enforced);
   `setRunProperty` on a missing run → FK error mapped to "run not found";
   `limit`/`offset` clamped (1–500 / ≥0); concurrent rename loses to last
   writer (acceptable, no optimistic locking this slice).

## Spikes and unknowns

| Unknown / risk | Spike performed? | Learning | Impact on design |
| -------------- | ---------------- | -------- | ---------------- |
| gqlgen codegen + resolver wiring works against vendored deps | no (first task in implementation) | `go generate` uses vendored gqlgen via `tools.go`; verify before building features | Low — skeleton already generated once |
| pgx/v5 pure-Go static build (`CGO_ENABLED=0`) | no | pgx is pure Go; standard pattern | Low — confirmed by first Docker build |
| goose embed + startup migration on ephemeral dev Postgres | no | dev pods have no PVC → fresh schema each pod start; migration is idempotent-by-history-table | Low |
| goose behavior with >1 replica (migration race) | n/a | replicas: 1 in dev; goose locking semantics to revisit if scaled | Recorded, no design impact now |
| urql + codegen across the two-package layout | no | relative schema path in `codegen.ts`; verify with first `yarn codegen` | Low |
| Full `skaffold dev` E2E | blocked until verification | Docker daemon not currently running on this machine; start Docker/minikube at verification time | Verification plan step 1 |

## Test strategy

The authoritative test plan and traceability live in [`docs/test-plan.md`](../../test-plan.md); this section records the design-time testing approach.

- **Go unit tests** (no Docker needed): config parsing + env overrides;
  resolver logic against hand-written fake stores (not-found mapping, input
  validation, error wrapping); HTTP mux behavior via `httptest` (static +
  SPA fallback, playground fallback when no static dir, `/query` routing).
- **Go integration tests** (gated on `REDATA_TEST_POSTGRES_URL`, skipped
  otherwise): full CRUD for runs/systems/properties against real Postgres —
  upsert conflict behavior, cascade delete, list ordering + limit/offset
  clamping, FK violation mapping. These run during verification against a
  Dockerized Postgres (same image as k8s).
- **Frontend**: `tsc -b` (includes codegen'd types) + `eslint` must pass;
  manual smoke checklist per page during E2E (create → set props → edit →
  delete; search filter; deep-link `/run/:id`).
- **E2E**: `skaffold dev` on minikube; GraphQL ops via curl/playground
  against the port-forward; UI exercised in the browser; MinIO bucket typo
  fix confirmed (`mc ls` shows `redata-timeseries-storage`); Trino still
  starts with its Iceberg catalog tables present.
- **Passing** means: all of the above green, roadmap items 1–2 demonstrable
  end to end, and no resolver panics remain on the implemented surface.

## Implementation deviations

Everything below diverged from the approved design; each was decided during
implementation and is reflected in the shipped code and the docs site.

1. **Config: the default file location is optional.** The design implied a
   config file is required; the local-dev story (`REDATA_*` env overrides,
   no file) only works if a missing `/etc/redata/redata.yaml` is tolerated.
   An *explicitly* requested file (`REDATA_CONFIG`/argument) is still
   mandatory; validation enforces required settings either way, so
   fail-fast (REQ-startup.fail-fast) is preserved. Found by the first end-to-end smoke run.
   Commit `8c6dafd`.
2. **Store bug found by E2E:** `GetRun` returned runs without their attached
   properties (it mutated a slice copy and returned the original). Fixed by
   reading the run back out of the slice; added `TestGetRunPreloadsProperties`
   — the integration coverage whose absence let it through. Commit `acfce97`.
3. **Docker image fixes found by building/running it:** `.dockerignore`
   still referenced deleted Rust-era paths (node_modules leaked into the
   build context); `node:23` is an unsupported engine for `graphql@17`
   (needs ^22/^24/>=26) → frontend stage on `node:26-bookworm`, matching
   local dev runtimes; recent node images no longer bundle yarn →
   `npm install -g yarn@1.22.22`; and the runtime stage needed
   `REDATA_STATIC_DIR=/www/static` — without it `/` fell back to the
   playground instead of the baked-in frontend. Commit `c203f0f`.
4. **Go directive 1.23 → 1.26.** goose v3.30 requires it; the Dockerfile's
   build stage follows (`golang:1.26-bookworm`). Local toolchain 1.27.
5. **urql v5 reality.** `@urql/react` no longer exists as a package — the
   React bindings are consolidated into `urql` (v5, on `@urql/core` v6).
   Hook APIs changed: `useQuery` takes a single args object
   (`{query, variables}`), mutation execute accepts variables directly
   (not `{variables}`), and query re-fetch is `void`. The design's
   "urql + codegen" decision stands; only the package/API details moved.
6. **Codegen: `typescript-operations` plugin only.** With the `typescript`
   plugin too, codegen v8 emitted input types (`NewRun`, `UpdateRun`, …)
   twice → duplicate-identifier build errors. The operations-only output is
   self-contained; nothing imports schema types. Generated types are
   committed so the Docker build needs no codegen step.
7. **`tools.go` was missing its `//go:build tools` tag** (lost in the
   Rust→Go switch), so `go build ./...` failed on every run. Commit
   `0aa5b2d`.
8. **Vite dev proxy target is overridable** (`REDATA_DEV_PROXY`, default
   unchanged at `http://localhost:8080`). Motivation: on the dev machine
   OrbStack occupies :8080, so the default proxy target can collide; the
   override makes the dev loop work regardless. Verified end to end.
9. **Docs site (REQ-docs.contract) added mid-implementation** per user request:
   Docusaurus 3.10 in `docs/site/`, `url`/`baseUrl` set to the GitHub Pages
   project-site convention (the site is not deployed anywhere yet). The
   schema reference page is generated by `docs/site/scripts/sync-schema.mjs`
   (auto-runs on `yarn start`/`yarn build`). The E2E smoke suite became a
   repo tool (`scripts/smoke.py`) so verification is reproducible.
10. **Browser verification went beyond the plan:** instead of a manual-only
    smoke, the UI read path was verified with headless Chrome DOM dumps
    against the live server (Home list + RunInfo deep link render real API
    data). UI-driven mutation flows remain exercised at the API layer.
    (Superseded by deviation 14: mutation flows are now e2e-tested.)
11. **UI framework: Mantine 7 → Blueprint.js 6.** User decision made after
    the PDR: "keyboard optimized with a clean, but information dense UI"
    — Blueprint is dense and keyboard-first by design, and its dialogs,
    tables, and forms are used for their intended purpose. All pages were
    rewritten; the requirements were captured as user stories first
    (`docs/user-stories.md`, US-runs.* stories + flow map). The
    frontend data-layer decisions (urql + codegen, D5) are unchanged.
12. **SPA fallback stale-snapshot bug found by e2e:** `spaHandler` read
    `index.html` once at construction, so a frontend rebuild (new bundle
    hashes) under a running server left it serving a stale entry point
    referencing deleted chunks — the app rendered blank with a MIME-type
    error. Fixed to read per request (plus `Cache-Control: no-cache` on
    the fallback); regression test `TestSPAFallbackPicksUpIndexChanged`.
13. **urql document cache removed (network-only):** with `cacheExchange`
    enabled, refetches after mutations served stale query results — the
    e2e suite caught a property row not updating after an upsert. The
    client now uses `fetchExchange` only; the query surface is small and
    always-fresh beats instant-paint here. Rationale documented in
    `src/api/client.ts`.
14. **Automated browser e2e added (beyond the plan's manual smoke):**
    Playwright + axe-core suite in `redata-frontend/e2e/` — a
    role/label-driven lifecycle journey (create → inspect → property CRUD →
    rename → delete), search filtering, run-not-found state, console-error
    assertions, and WCAG 2.x AA scans of every page and the destructive
    dialog. This closes the REQ-frontend.wired gap noted in deviation 10.

15. **UI framework: Blueprint.js 6 → shadcn/ui (post-CDR, 2026-12-05).**
    User decision after the slice shipped: swap to shadcn/ui with the Mira
    style ("a lot cleaner"), plus Phosphor icons, no corner radius, dark
    theme, and a Sky accent — timed before the timeseries frontend build so
    the larger /explore UI would not be written twice. Stack: shadcn/ui on
    Radix (Mira dense style), Tailwind CSS v4, React 19 (the new radix-ui
    passes refs as props — React 18 warned and dropped them), Phosphor
    icons; the package manager moved to bun (text lockfile). In-content
    links use a dedicated `--link` token: Sky's dark `--primary` is tuned
    for button backgrounds and fails text contrast on the dark background.
    The e2e contract is unchanged — role/label-driven queries carried the
    migration: 6/6 green on dev and production paths, axe WCAG 2.x AA
    clean. Stories updated to match (`docs/user-stories.md` context +
    criteria wording); the docs site stack description updated with it.

No changes to the approved dataflow, interface contracts, or the store's
eager-loading/no-N+1 invariant.

## Requirements traceability

The living traceability matrix (REQ-/TEST- IDs, both slices) lives in
[`docs/test-plan.md`](../../test-plan.md); the CDR record
([`cdr.md`](cdr.md)) carries the verification addendum and the CDR-time
matrix.

## Review record

Frozen review records live next to this document:

- [`pdr.md`](pdr.md) — PDR 2026-12-04: **Pass** (D1–D7 accepted, no actions)
- [`cdr.md`](cdr.md) — CDR 2026-12-05: **Pass**; verification complete
  2026-12-05 (addendum + frozen traceability table inside)

They are frozen as of their review dates; the CDR traceability table uses
the current REQ- IDs.
