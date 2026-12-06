# reData — Requirements

Status: Baseline 2026-12-05 (restructured from the two slice design docs; IDs
migrated per the appendix — old `FR-`/`IR-`/`NFR-` numbers are frozen in the
review records and map here)
Last updated: 2026-12-05

This is the single authoritative location for system-level requirements. The
user level — who wants what and why — lives in [`user-stories.md`](user-stories.md);
verification and the traceability matrix live in [`test-plan.md`](test-plan.md).
Requirement text lives here and only here; design docs, the test plan, and
reviews cite these IDs instead of restating them.

## Problem and vision

reData is a self-hosted service for storing and retrieving hardware test data
(rocket-engine test campaigns, HITL rigs, flight data). It records runs and
their metadata, ingests high-volume telemetry (timeseries) from test stands and
launch sites, and lets engineers explore and plot that data. Two features are
in play: **run management + properties** (slice 1, complete and verified) and
**timeseries ingest + visualization** (in progress). Everything later on the
roadmap (blobs, badges) builds on this foundation.

## Stakeholders

- **Mark Saunders** — project author and operator; sole approver of changes.
- **Test engineers / review teams** — end users of the run + telemetry UI.
- **Mechanical / ops staff** — consumers of the Python client, which hides
  GraphQL entirely ("mechanical/ops people won't know how to query GraphQL").

## Functional requirements

Type is functional by virtue of this table. Priority: 1 = must ship, 2 = should
ship, 3 = nice to have. Source cites the originating story (US id from
`user-stories.md`) or roadmap/decision where no story applies.

| ID | Requirement | Priority | Source / rationale | Status |
| ---- | ----------- | -------- | ------------------ | ------ |
| REQ-runs.create | The system shall create a run with a name and an optional system association. | 1 | US-runs.create; roadmap item 1; slice-1 schema draft | implemented |
| REQ-runs.rename | The system shall update (rename) a run. | 1 | US-runs.modify; roadmap item 1 | implemented |
| REQ-runs.delete | The system shall delete a run, cascading to its properties. | 1 | US-runs.modify; roadmap item 1 | implemented |
| REQ-runs.list | The system shall retrieve runs by id and as a bounded list (limit/offset, newest first). | 1 | US-runs.browse; frontend pages need data to render | implemented |
| REQ-props.manage | The system shall support run key/value properties: set (upsert on run+name), update value, delete, and list per run. | 1 | US-props.manage; roadmap "Run key/value properties" | implemented |
| REQ-systems.minimal | The system shall provide minimal system support so `Run.system` works and the `createSystem`/`systems` stubs stop panicking: systems table, create, list. | 2 | US-runs.create; existing schema draft; slice-1 D1 | implemented |
| REQ-frontend.wired | The system shall wire the frontend end to end: Home lists recent runs + create-run form; RunInfo shows run details with full property CRUD + rename/delete; Search filters runs by name. | 1 | US-runs.browse, US-runs.inspect; scope agreement "working core first" | implemented |
| REQ-env.dev | The system shall provide a working dev environment: Dockerfile builds the Go server + frontend; `skaffold run`/`dev` produce a working deployment. | 1 | slice-1 Go switch left the Dockerfile stale | implemented (MinIO bucket typo fix superseded by REQ-ts.seaweedfs) |
| REQ-docs.contract | The system shall operate the Docusaurus docs site (`docs/site/`) as a **contract**: only implemented and verified features are documented, each with an explicit verification status; the GraphQL schema reference page is generated from `schema.graphqls`. | 1 | US-runs.browse (docs policy); slice-1 user request 2026-12-05; extended by the timeseries slice | implemented (slice 1); timeseries surface pending |
| REQ-ts.ingest-paths | The system shall accept telemetry through three paths into one server pipeline — (a) client-library streaming (buffered Parquet chunk flushes, primary), (b) programmatic file upload (REST multipart), (c) browser upload UI (convenience) — all streaming to object storage without buffering whole files in server memory and returning a job id immediately. | 1 | US-ts.upload, US-ts.jobs; PDR-round answers ("client-edge buffered flushes", "both live push + file upload", "keep upload UI"); scale answer drives streaming | implemented (server pipeline + upload endpoint); browser UI pending |
| REQ-ts.async-job | The system shall process ingest as an asynchronous job: discover the file's schema, register channels, load the data into the Iceberg warehouse via Trino, and expose job status and terminal errors to the UI. | 1 | US-ts.jobs; spike learning that a 100M-row load takes minutes | implemented |
| REQ-ts.channel-metadata | The system shall store channel metadata in Postgres (name, unit, source column, row count, time range) and power the tree/browse view from it. | 1 | US-ts.browse-channels; Postgres stays the metadata store (slice-1 consistent) | implemented |
| REQ-ts.table-per-run | The system shall use one Iceberg table per run; multiple uploads into the same run append data; a channel name that repeats within a run updates/reuses the same channel. | 1 | US-ts.jobs; slice-1 D2 upsert precedent; timeseries D4 | implemented |
| REQ-ts.browse-channels | The system shall let clients browse channels per run over GraphQL (tree data: runs → channels). | 1 | US-ts.browse-channels; user's "explore a tree of telemetry channels" | implemented |
| REQ-ts.plot-query | The system shall answer a plot query over GraphQL: given channel ids (possibly across runs), a time range, and a bucket count, return server-side downsampled series (dense grid, nulls for empty buckets). | 1 | US-ts.plot; user plotting request + scale answer (client-side downsampling of 100M samples is not viable) | implemented |
| REQ-ts.explore-page | The system shall provide an Explore page (`/explore`) with a channel tree, a dygraphs plot, and a selection-driven inspector; a channel is added to the plot by an explicit action (drag, `+`, inspector button, or Enter on a focused channel) with a keyboard-accessible path; series can be removed; the plot supports zoom and re-query at the zoomed range. | 1 | US-ts.plot, US-ts.inspect, US-ts.series; WCAG 2.2 AA inherited from slice 1 | proposed (frontend not started) |
| REQ-ts.runinfo-telemetry | The system shall add a Telemetry section to RunInfo: an upload control (dialog), live job status, and an ingested-channel list; the UI mints a `chunkId` per submit so an accidental double-submit deduplicates instead of double-ingesting. | 1 | US-ts.upload, US-ts.jobs, US-ts.channels; continuity with slice-1 UI | proposed (frontend not started; backend upload + dedupe implemented) |
| REQ-ts.seaweedfs | The system shall deploy SeaweedFS in place of MinIO everywhere (k8s manifests, root docker-compose for the full local stack); server config gains typed `trino`, `s3`, and `ingest` sections. | 1 | US-ts.ingest-paths; MinIO's Docker Hub repos deleted (Sep 2026), quay.io 401s anonymously; user chose SeaweedFS | in progress (compose done; k8s manifests pending) |
| REQ-ts.python-client | The system shall provide a Python reference client (`clients/python`, package `redata`): live-push sessions (buffer → Parquet flush → upload with idempotent `chunk_id`, bounded retries), recorded-file upload, and a GraphQL-hiding query API (runs, channels, series with sane defaults; optional pandas output). Core deps httpx + pyarrow; pandas an optional extra; pip-installable from git; PyPI publication deferred. | 1 | US-ts.upload, US-ts.plot; "mechanical/ops people won't know how to query GraphQL" — the query abstraction is first-class | proposed (not started) |
| REQ-ts.idempotent-chunk | The system shall make chunk ingest idempotent: every flush carries a client-generated `chunk_id`; the server accepts a repeat of an already-seen `chunk_id` as the same job (no duplicate data), making store-and-forward retries across intermittent stand/launch-site connectivity safe. | 1 | US-ts.upload; design analysis of the HITL/launch-site use case (network blips must not duplicate or lose chunks) | implemented |

## Interface requirements

The contract *definition* lives in the feature design docs; this table records
the requirement and its ID so design and tests reference it. Direction is
exposes (the system offers it) or depends (the system relies on it).

| ID | Contract | Direction | Source / rationale | Status |
| ---- | -------- | --------- | ------------------ | ------ |
| REQ-api.graphql | GraphQL schema: `Query`/`Mutation` fields and inputs for runs, properties, systems. | exposes | slice-1 schema-first gqlgen workflow | implemented |
| REQ-db.schema | Postgres schema: `redata_systems`, `redata_runs`, `redata_run_properties`, versioned via goose migrations embedded in the server binary. | exposes | slice-1 initdb seed; slice-1 D4 | implemented |
| REQ-config.file-env | Config: `/etc/redata/redata.yaml` with a `postgres` section; existing `trino`/`s3` sections; env overrides (`REDATA_*`). | exposes | slice-1 k8s ConfigMap mount | implemented |
| REQ-api.http | HTTP surface: `POST\|GET /query` (GraphQL), `/playground`, and the built frontend served at `/` with SPA fallback. | exposes | slice-1 cmd/server.go | implemented |
| REQ-api.graphql-timeseries | GraphQL schema delta: `RunChannel`, `IngestJob`, `IngestJobStatus`, `SeriesInput`, `Series` types; queries `runChannels`, `ingestJobs`, `ingestJob`, `series`. | exposes | US-ts.browse-channels, US-ts.plot; slice-1 GraphQL-is-the-query-surface convention | implemented |
| REQ-api.upload | REST upload contract: `POST /api/v1/runs/{runId}/timeseries`, `multipart/form-data` with `file` (Parquet), optional `timeColumn`, optional `chunkId` (idempotency key, REQ-ts.idempotent-chunk) and `sessionId`; `202`+`{id,status}` for new jobs, `200`+existing job for a repeated `chunkId`; `400`/`404`/`413`/`502` error semantics. | exposes | US-ts.upload; requirements-round assumption + REQ-ts.idempotent-chunk | implemented |
| REQ-db.migration-ts | Postgres migration `00002`: `redata_ts_channels`, `redata_ts_ingests` (nullable `chunk_id` UNIQUE + `session_id`; goose-owned, slice-1 D4 convention). | exposes | US-ts.channel-metadata; slice-1 schema ownership | implemented |
| REQ-engine.trino | Trino contract: Iceberg catalog `iceberg` (JDBC catalog on the existing Postgres), namespace `telemetry`, table per run `run_<32hex>`; hive staging catalog (file metastore on `s3a://`) with one external table per ingest job, dropped afterwards. | depends | US-ts.async-job; k8s trino.yaml pattern + spike findings | implemented |
| REQ-storage.s3 | S3 layout: staging bucket `redata-timeseries-staging` with keys `uploads/<jobId>/data.parquet` (raw uploads retained for provenance/replay); warehouse bucket `redata-timeseries-storage` (matches trino.yaml `default-warehouse-dir`; Iceberg-managed, never written directly by the server). | depends | US-ts.ingest-paths; spike layout; slice-1 typo-fix note | implemented |
| REQ-data.parquet | Parquet expectations: wide format (logical-timestamp column + numeric columns); time-column detection rule (design D6); millisecond precision ceiling (REQ-data.ms-precision). | depends | US-ts.upload; user's "wide: time + N value columns" answer | implemented |

## Non-functional requirements

Each must be measurable; the metric/target column carries the number.

| ID | Requirement | Metric & target | Source / rationale | Status |
| ---- | ----------- | --------------- | ------------------ | ------ |
| REQ-security.no-auth | The system shall require no authentication at this stage (trusted internal network). | n/a (scope decision) | slice-1 NFR-1 + timeseries NFR-4 (deduped); deferred-slice decision | implemented |
| REQ-repo.conventions | The system shall follow repo conventions: Conventional Commits validated by gitlint (types `fix,feat,chore,build,docs` + commit body), pre-commit hooks, vendored dependencies (`go mod vendor`), fast-forward-only merges. | every commit passes gitlint + hooks | slice-1 NFR-2 + timeseries NFR-5 (deduped); `.gitlint`, `.pre-commit-config.yaml`, user git preferences | implemented |
| REQ-startup.fail-fast | The system shall fail fast at startup: bad config, unreachable DB, or failed migration exits the process with a clear log line; config validation is fail-fast. | process exits non-zero with a clear message on bad config/DB/migration | slice-1 NFR-3 + timeseries NFR-3 config-validation (deduped); standard practice; avoids k8s crash-loops | implemented |
| REQ-testing.no-docker | The system shall pass `go test ./...` without Docker; DB integration tests are env-gated (`REDATA_TEST_POSTGRES_URL`) so they run in verification but skip cleanly elsewhere. | unit suite green with integration tests skipped | slice-1 NFR-4; local Docker daemon not always running | implemented |
| REQ-perf.bounded-memory | The system shall stream upload and schema discovery with bounded memory (no whole-file buffering; Parquet footer via ranged reads). | bounded memory regardless of upload size (cap `ingest.max_upload_bytes`, default 8 GiB) | US-ts.ingest-paths; multi-GB files at target scale | implemented |
| REQ-scale.100m | The system shall scale to ≥100M samples/run; plot queries return ≤ the requested buckets per series. | ≥100M samples/run (design target); dev-verified 1M rows/INSERT ≈1.3s; plot ≤ buckets/series | US-ts.plot-query; user's scale answer; production scale is extrapolation until a larger fixture is run | in progress (1M dev-verified; 100M extrapolated) |
| REQ-data.ms-precision | The system shall store and query timestamps at millisecond precision; files with µs/ns timestamps are accepted and truncated. | ms precision; µs/ns truncated, not rejected | timeseries NFR-6; spike precision quirk; telemetry ≤1 kHz makes µs/ns pointless | implemented |
| REQ-ingest.worker-pool | The system shall run a bounded, configurable ingest worker pool; a server restart marks in-flight jobs FAILED with a clear "interrupted" error (re-ingest is not idempotent in v1, so silent resume would risk duplicates). | `ingest.workers` (default 2); restart → interrupted jobs FAILED | timeseries NFR-7; design decision D8 | implemented |

## Out of scope

Consolidated from both slices; these prevent scope creep and set CDR
expectations.

- CSV ingest (README roadmap item stays open; user chose "Parquet only").
- Blob upload/download (roadmap item 3) and run badges (item 7); `RunTag`/`Blob`
  GraphQL resolvers remain inert placeholders.
- System update/delete; relinking a run to a different system after creation.
- Server-side search / full-text filtering; pagination beyond limit/offset.
- Saved/shareable plot layouts; plot presets; PNG/SVG export; per-series y-axis
  assignment (single autoscaled axis); downsampling variants beyond AVG-per-bucket;
  Iceberg table partitioning/sorting.
- Channel deletion and data deletion/compaction (Iceberg row-level deletes and
  `ALTER TABLE EXECUTE optimize` exist in Trino 484 but are deferred; raw staging
  files are retained, cleanup policy undefined).
- Real-time/streaming *server* ingest (long-lived sessions, gRPC/Arrow-Flight,
  sub-second freshness) — the client-edge flush model covers "streaming" at the
  cadence Iceberg can land anyway; a TSDB is a different storage-engine conversation.
- Non-Python client libraries (Go/C#/LabVIEW): the REST + chunk contract is
  documented so other languages can implement against it; Python is the reference.
- PyPI publication of the client (name squatting, release workflow, distribution
  policy are later; monorepo git-install first).
- Server-side schema evolution of a run's Iceberg table beyond what Trino
  verifiably supports; multi-worker Trino tuning; SeaweedFS erasure coding /
  replication beyond single-node dev defaults; production hardening (auth, TLS,
  ingress, secret management).
- Exact-duplicate *file content* uploaded as two separate uploads without a
  shared `chunkId` (duplicates data; documented limitation of REQ-ingest.worker-pool
  / v1 no-dedup). Both the client and the browser UI mint a `chunkId` per submit,
  so accidental double-submits are deduplicated.

## Assumptions and dependencies

- **Trino + Iceberg + SeaweedFS** is the storage/query engine for telemetry
  (D1–D3). If Trino's Iceberg writer proves unreliable at scale, the warehouse
  path changes. (Spike-verified at 1M rows dev-local.)
- **Parquet timestamps are UTC epochs** stored as naive wall clock; the plot
  path pins UTC (`with_timezone(ts,'UTC')`) so bucketing is independent of the
  Trino session zone. If telemetry sources write local-time naive timestamps,
  the time semantics change.
- **SeaweedFS dev mode is open** (no auth); production needs identity/credentials
  configured. If not configured, S3 access fails.
- **Single-origin deployment**: the Go server serves UI + API (no CORS); the
  docs site is built separately. If split across origins, CORS/auth surface.
- **No auth / trusted network** (REQ-security.no-auth) holds only for the
  internal network; any exposure beyond it invalidates this.

## Change log

| Date | Requirement | Change | Reason | Approved by |
| ---- | ----------- | ------ | ------ | ----------- |
| 2026-12-05 | (all) | Restructured from `run-management-design.md` + `timeseries-design.md` into this authoritative doc; IDs migrated from `FR-`/`IR-`/`NFR-` to `REQ-<feature>.<concern>` per the appendix; shared reqs (no-auth, repo-conventions, fail-fast, docs-contract) deduped. | software-development skill layout + descriptive-tag ID convention | Mark Saunders |

## Appendix — ID migration map

Old IDs are frozen in the slice review records (`docs/design/run-management/cdr.md`,
`docs/design/timeseries-ingest/pdr.md`) and map to these authoritative IDs. Old
numbers were per-slice and collided across slices (both started at `FR-1`); the
`REQ-<feature>.<concern>` tags are unique and self-describing.

| Old ID (slice) | New ID | Old ID (slice) | New ID |
| -------------- | ------ | -------------- | ------ |
| FR-1 (run-mgmt) | REQ-runs.create | FR-1 (timeseries) | REQ-ts.ingest-paths |
| FR-2 (run-mgmt) | REQ-runs.rename | FR-2 (timeseries) | REQ-ts.async-job |
| FR-3 (run-mgmt) | REQ-runs.delete | FR-3 (timeseries) | REQ-ts.channel-metadata |
| FR-4 (run-mgmt) | REQ-runs.list | FR-4 (timeseries) | REQ-ts.table-per-run |
| FR-5 (run-mgmt) | REQ-props.manage | FR-5 (timeseries) | REQ-ts.browse-channels |
| FR-6 (run-mgmt) | REQ-systems.minimal | FR-6 (timeseries) | REQ-ts.plot-query |
| FR-7 (run-mgmt) | REQ-frontend.wired | FR-7 (timeseries) | REQ-ts.explore-page |
| FR-8 (run-mgmt) | REQ-env.dev | FR-8 (timeseries) | REQ-ts.runinfo-telemetry |
| FR-9 (run-mgmt) | REQ-docs.contract | FR-9 (timeseries) | REQ-ts.seaweedfs |
| IR-1 (run-mgmt) | REQ-api.graphql | FR-10 (timeseries) | REQ-docs.contract (deduped) |
| IR-2 (run-mgmt) | REQ-db.schema | FR-11 (timeseries) | REQ-ts.python-client |
| IR-3 (run-mgmt) | REQ-config.file-env | FR-12 (timeseries) | REQ-ts.idempotent-chunk |
| IR-4 (run-mgmt) | REQ-api.http | IR-1 (timeseries) | REQ-api.graphql-timeseries |
| NFR-1 (run-mgmt) | REQ-security.no-auth | IR-2 (timeseries) | REQ-api.upload |
| NFR-2 (run-mgmt) | REQ-repo.conventions | IR-3 (timeseries) | REQ-db.migration-ts |
| NFR-3 (run-mgmt) | REQ-startup.fail-fast | IR-4 (timeseries) | REQ-engine.trino |
| NFR-4 (run-mgmt) | REQ-testing.no-docker | IR-5 (timeseries) | REQ-storage.s3 |
| | | IR-6 (timeseries) | REQ-data.parquet |
| | | NFR-1 (timeseries) | REQ-perf.bounded-memory |
| | | NFR-2 (timeseries) | REQ-scale.100m |
| | | NFR-3 (timeseries) | REQ-startup.fail-fast (deduped) |
| | | NFR-4 (timeseries) | REQ-security.no-auth (deduped) |
| | | NFR-5 (timeseries) | REQ-repo.conventions (deduped) |
| | | NFR-6 (timeseries) | REQ-data.ms-precision |
| | | NFR-7 (timeseries) | REQ-ingest.worker-pool |
