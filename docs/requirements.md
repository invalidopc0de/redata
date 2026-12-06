# reData — Requirements

Status: Baseline 2026-12-05 (restructured from the two slice design docs);
roadmap revision 2026-12-05 (three-phase model — see change log)
Last updated: 2026-12-06

This is the single authoritative location for system-level requirements. The
user level — who wants what and why — lives in [`user-stories.md`](user-stories.md);
verification and the traceability matrix live in [`test-plan.md`](test-plan.md).
Requirement text lives here and only here; design docs, the test plan, and
reviews cite these IDs instead of restating them.

## Problem and vision

reData is a self-hosted service for storing and retrieving hardware test data
(rocket-engine test campaigns, HITL rigs, flight data). It records runs and
their metadata, ingests high-volume telemetry (timeseries) from test stands and
launch sites, and lets engineers explore and plot that data.

Hardware test data moves through **three review phases**, and the product must
support all three — concurrently, across different vehicles and teams (the
public version lives in the README):

1. **Exploratory review** — early in a campaign the shape of the data is
   unknown; engineers plot it and annotate manually to see "what the system
   did," distilling findings into review documents with links to reData
   plots. Served by run management + properties (slice 1) and the timeseries
   explore UI (slice 2).
2. **Automated review** — manual checks become routine; engineers develop
   their checks of channels against a source of truth (vehicle configuration,
   mission parameters — which reData deliberately does **not** store; see
   REQ-arch.config-agnostic). reData then behaves like a CI tool for data: a
   run completes, analysis kicks off (webhooks into existing tooling, or
   turnkey k8s-native jobs), and results — file artifacts/reports, derived
   channels, run review statuses with pass/fail criteria — are recorded back
   with the run. The Python client is this phase's foundation.
3. **Long-term trends** — the data-analyst stage: cross-run queries (typically
   selected by properties) for variance and trend analysis. Requires nothing
   special beyond a solid API + client; the cross-run `series` query and
   property-filtered run lists already provide the primitives.

Slice state lives in the Status column below and in the CDR records, not in
this vision text; the README roadmap orders the planned work by phase.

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
| REQ-ts.ingest-paths | The system shall accept telemetry through three paths into one server pipeline — (a) client-library streaming (buffered Parquet chunk flushes, primary), (b) programmatic file upload (REST multipart), (c) browser upload UI (convenience) — all streaming to object storage without buffering whole files in server memory and returning a job id immediately. | 1 | US-ts.upload, US-ts.jobs; PDR-round answers ("client-edge buffered flushes", "both live push + file upload", "keep upload UI"); scale answer drives streaming | implemented (server pipeline + REST upload + browser UI); client-library streaming pending (REQ-ts.python-client) |
| REQ-ts.async-job | The system shall process ingest as an asynchronous job: discover the file's schema, register channels, load the data into the Iceberg warehouse via Trino, and expose job status and terminal errors to the UI. | 1 | US-ts.jobs; spike learning that a 100M-row load takes minutes | implemented |
| REQ-ts.channel-metadata | The system shall store channel metadata in Postgres (name, unit, source column, row count, time range) and power the tree/browse view from it. | 1 | US-ts.browse-channels; Postgres stays the metadata store (slice-1 consistent) | implemented |
| REQ-ts.table-per-run | The system shall use one Iceberg table per run; multiple uploads into the same run append data; a channel name that repeats within a run updates/reuses the same channel. | 1 | US-ts.jobs; slice-1 D2 upsert precedent; timeseries D4 | implemented |
| REQ-ts.browse-channels | The system shall let clients browse channels per run over GraphQL (tree data: runs → channels). | 1 | US-ts.browse-channels; user's "explore a tree of telemetry channels" | implemented |
| REQ-ts.plot-query | The system shall answer a plot query over GraphQL: given channel ids (possibly across runs), a time range, and a bucket count, return server-side downsampled series (dense grid, nulls for empty buckets). | 1 | US-ts.plot; user plotting request + scale answer (client-side downsampling of 100M samples is not viable) | implemented |
| REQ-ts.explore-page | The system shall provide an Explore page (`/explore`) with a channel tree, a dygraphs plot, and a selection-driven inspector; a channel is added to the plot by an explicit action (drag, `+`, inspector button, or Enter on a focused channel) with a keyboard-accessible path; series can be removed; the plot supports zoom and re-query at the zoomed range. | 1 | US-ts.plot, US-ts.inspect, US-ts.series; WCAG 2.2 AA inherited from slice 1 | implemented |
| REQ-ts.runinfo-telemetry | The system shall add a Telemetry section to RunInfo: an upload control (dialog), live job status, and an ingested-channel list; the UI mints a `chunkId` per submit so an accidental double-submit deduplicates instead of double-ingesting. | 1 | US-ts.upload, US-ts.jobs, US-ts.channels; continuity with slice-1 UI | implemented |
| REQ-ts.seaweedfs | The system shall deploy SeaweedFS in place of MinIO everywhere (k8s manifests, root docker-compose for the full local stack); server config gains typed `trino`, `s3`, and `ingest` sections. | 1 | US-ts.ingest-paths; MinIO's Docker Hub repos deleted (Sep 2026), quay.io 401s anonymously; user chose SeaweedFS | implemented |
| REQ-ts.python-client | The system shall provide a Python reference client (`clients/python`, package `redata`): live-push sessions (buffer → Parquet flush → upload with idempotent `chunk_id`, bounded retries), recorded-file upload, and a GraphQL-hiding query API (runs, channels, series with sane defaults; optional pandas output). Core deps httpx + pyarrow; pandas an optional extra; pip-installable from git; PyPI publication deferred. | 1 | US-ts.upload, US-ts.plot; "mechanical/ops people won't know how to query GraphQL" — the query abstraction is first-class; three-phase model (Mark, 2026-12-05): the client is the phase-2 foundation (recorder *and* analysis-driver) and the phase-3 tool | proposed (not started; ordered next after phase 1 is finished) |
| REQ-ts.idempotent-chunk | The system shall make chunk ingest idempotent: every flush carries a client-generated `chunk_id`; the server accepts a repeat of an already-seen `chunk_id` as the same job (no duplicate data), making store-and-forward retries across intermittent stand/launch-site connectivity safe. | 1 | US-ts.upload; design analysis of the HITL/launch-site use case (network blips must not duplicate or lose chunks) | implemented |
| REQ-ts.plot-link | The system shall capture the current plot's definition (plotted channels with their resolved catalog metadata, the queried time range, and the bucket count) as a snapshot stored in Postgres and addressed by a short code in a shareable URL (`/explore/snapshot/<code>`), such that opening the link sets up the Explore workspace with that definition — the same channels (labels as captured), range, and resolution — as a baseline the recipient is free to explore from; the recipient's edits are local and shall never modify the snapshot. A snapshot's plot content (channels, range, buckets) is immutable — no mutation shall modify it; its optional name is the single editable field. Opening a snapshot whose channels no longer exist shall surface the server's message loudly and leave the recipient in a normally usable Explore session. | 1 | three-phase model, phase 1 (Mark, 2026-12-05); slice-2 gap: review-doc links cannot reproduce a plot today; scope round 2026-12-06 (Mark): "no way to change the plot after it's been snapshot... links don't go stale years down the line"; channel information stored in Postgres behind a short link code; direct URL encoding rejected (URL bloat, staleness); PDR round 1 (Mark, 2026-12-06): Postgres holds "just enough metadata to requery the same data" — freezing series payloads rejected ("data is going to get out of hand"); one-click capture default (quick Slack/Teams share), name added later; PDR round 2 (Mark, 2026-12-06): the snapshot "opens in the Explore window" — "the purpose of the snapshot is to setup the data the same as the original user, but the receiving user should be free to explore the data themselves"; snapshots are "a way to 'reset' or create a baseline for exploring data" | approved (PDR 2026-12-06 passed, rounds 1–2 incorporated; design: `docs/design/plot-link/`) |
| REQ-ts.explore-deeplink | The system shall provide a deep link from a run's RunInfo page to `/explore` carrying the run as an entry hint (`?run=<runId>`), so that Explore opens with that run expanded in the channel tree; nothing is auto-plotted (plotting remains a deliberate action), and an unknown run id is ignored without an error state. | 1 | scope round Q3 (Mark, 2026-12-06): "Include the RunInfo deep-link"; extends US-ts.channels' plain `/explore` link | approved (PDR 2026-12-06; design: `docs/design/plot-link/`) |
| REQ-artifact.manage | The system shall accept raw file artifacts per run (upload, store, list, download) — the carrier for analysis reports and, later, logs/video (special-cased when scoped). | 2 | three-phase model, answers 2+5 (Mark, 2026-12-05): "API support for uploading/storing artifacts (which we already need)"; "to start, just allow raw files" | proposed (not started) |
| REQ-review.status | The system shall let analysis results attach a review status to a run (pass/fail plus details — the checks run and their criteria), recorded along with the run. | 2 | three-phase model, phase 2: "pass/fail criteria ... recorded along with the run"; README "Run badges" | proposed (not started) |
| REQ-automation.webhooks | The system shall emit webhooks on run lifecycle events (e.g. ingest complete) so external tooling can kick off analyses. | 2 | three-phase model, answer 2 (Mark, 2026-12-05): "integrate with their existing tooling" | proposed (not started) |
| REQ-automation.turnkey-jobs | The system shall offer a turnkey option for running analyses: kubernetes-native jobs kicked off by reData (alongside the webhook path), so users choose turnkey or their own CI. | 3 | three-phase model, answer 2 (Mark, 2026-12-05): "turnkey solution" | proposed (not started) |
| REQ-ts.derived-channel | The system shall support derived channels: channels whose data is computed from existing channel data, exposed through the same channel/series surface as ingested channels (no separate object type). | 3 | three-phase model, answer 3 (Mark, 2026-12-05): "another channel, same as other telemetry channels but just based on existing data"; streams (REQ-stream.*) are the sample-alignment foundation derived channels need — design them together | proposed (not started) |
| REQ-auth.rbac | The system shall enforce role-based access control over its entire surface (GraphQL, REST upload, UI): a **global admin** able to change server-wide settings sits above the per-system roles — **system admin, data writer, reviewer, viewer** — which gate action classes within a system. Device-approval authority (REQ-auth.service-identities) is org-wide for the **device admin** role (e.g. an IT/security engineer); system admins additionally approve devices belonging to their own system. A principal's permissions are system-scoped. | 1 | Mark (2026-12-05): "RBAC system based on OpenID auth"; per-system scoping confirmed; role list "system admins, data writers, reviewers, and viewers"; "there should be a global admin who's able to change server-wide settings"; "there should probably be a 'device admin' role (for example an IT/security engineer) who has permission to approve device requests"; approval scope resolved: "an org-wide permissions, a system admin would be able to approve devices for the system". The exact action→role mapping + the global admin's full per-system authority: PDR question | proposed (planning; scoping, roles, global tier, device admin + approval routing decided; action→role mapping to the PDR) |
| REQ-auth.sso | The system shall authenticate human users through SSO using **OpenID Connect only**; a SAML-speaking company IdP is bridged at the IdP layer (e.g. Keycloak in front), not implemented in reData. A Keycloak instance runs in the skaffold dev environment as the OIDC test provider. | 1 | Mark (2026-12-05): "OIDC only is a good path. I'm happy to use keycloak in the skaffold as a test provider" | proposed (planning; OIDC-only + Keycloak test provider decided) |
| REQ-auth.service-identities | The system shall authenticate service users — devices (HITL racks, launch-site telemetry recorders, ATP racks) that may not be associated with a human user at a given time — via **Tailscale-style enrollment**: a long-lived registration token establishes the device's ID; the device submits a registration request; a principal holding device-approval authority approves it — device admins org-wide, or system admins (REQ-auth.rbac) — or policy auto-approves (with no expiry); **the device is assigned to its system at the moment of first approval**; the approved device operates under a scoped, revocable identity that survives the offline-retry ingest model (REQ-ts.idempotent-chunk). Approvals, the auto-approve policy, and revocation are managed from the admin surface (REQ-admin.dashboard). | 1 | Mark (2026-12-05): "long lived registration tokens which mostly establish an ID for the rack ... Essentially a very similar model to the way the Tailscale device registration works"; approval routing + assignment timing per "the device would be assigned to a system when it's first approved". Design questions: how the assignment is captured (system-scoped registration tokens vs. the approver choosing at approval; what pending requests look like to system admins before assignment; whether a system-less approval is allowed for org-facility devices) + post-approval credential mechanics (device key vs. token, rotation): PDR questions | proposed (planning; enrollment model, approval routing, and assignment timing decided; capture mechanics + credential mechanics to the PDR) |
| REQ-auth.enforcement | The system shall make auth deployment-configurable: dev environments may run open (preserving current workflows and the test harnesses), production deployments enforce; enabling auth migrates existing clients via documented token plumbing. Supersedes REQ-security.no-auth when it lands. **Sequencing (decided):** the Python client v1 ships auth-aware (optional auth-provider hook) against an open server; the auth slice lands server-side enforcement — after client v1, before the phase-2 objects. | 1 | Mark (2026-12-05): option (c) accepted — auth-aware client, open server, enforcement in the auth slice | proposed (planning; sequence decided) |
| REQ-stream.model | The system shall model telemetry as runs → **streams** → channels: a stream is a group of channels sharing the same sample timestamp (one recorder packet = one stream sample); a device may produce multiple streams at different rates; a channel belongs to exactly one stream; a stream may be ingested via multiple **sources** (recorder, etc.). | 2 | Mark (2026-12-06): "A 'stream' is a group of channels that all share the same sample timestamp"; "A device may have multiple streams, as each stream may have a separate rate... Multiple channels might be updated in a single packet, with a single packet representing a stream"; "a channel only comes via a single stream, but a stream may come in via multiple 'sources', where a source is a recorder" | proposed (direction — no slice scheduled; the compat constraint lives in REQ-stream.time-domains) |
| REQ-stream.time-domains | Samples may carry multiple timestamps in generic **time domains** (commonly "sample" — vehicle time — and "ground record"); the model shall not hardcode a fixed domain set and shall not design out the ability to handle additional domains or cross-stream clock semantics. | 2 | Mark (2026-12-06): "Usually it's just 'sample' and then 'ground record', but it might make sense to make this generic"; "Naw, we just need to make sure we don't design ourselves out of the ability to handle multiple timestamps" | proposed (direction — no slice scheduled) |
| REQ-ts.plot-axis | The plot shall let the user pick which time domain a series is plotted against, and — for a specific data point — inspect the other recorded timestamps at that point. (Default domain and missing-sample-time behavior: design-time decisions.) | 2 | Mark (2026-12-06): "ideally the user would pick the timestamp that is being plotted against (and for a specific data point, be able to see what the other recorded timestamps are for that point)" | proposed (direction — no slice scheduled; builds on REQ-stream.time-domains) |
| REQ-security.audit-log | The system shall record an audit log of state-changing actions (which principal did what to which run/system/channel/status, when) and expose it to authorized principals via the admin surface. | 2 | Mark (2026-12-05): "We can add an audit log, it doesn't seem like a big lift". Event scope (which mutations) + retention: PDR questions | proposed (planning; rides with the auth slice) |
| REQ-admin.dashboard | The system shall provide an admin dashboard — the UI surface for authorized principals — starting with the auth-slice occupants: device-registration approvals (+ auto-approve policy), revocation, the audit log, and — for the global admin — **server-wide settings** (stored server-side: the first DB-backed settings surface, distinct from the deployment file/env config of REQ-config.file-env). Which settings are server-wide (dashboard-editable) vs. deployment-level (file/env): PDR question. | 2 | Mark (2026-12-05): "maybe we add an admin dashboard as a place to start putting config settings"; "there should be a global admin who's able to change server-wide settings" | proposed (planning; occupants incl. server-wide settings decided; settings boundary to the PDR) |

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
| REQ-db.migration-snapshots | Postgres migration `00003`: `redata_plot_snapshots` — short-code primary key, optional name, created_at, frozen range + bucket count, and the frozen channel catalog rows as JSONB — **metadata only**: no series data (the view re-queries the lakehouse on open); deliberately **no** FK to runs/channels (deleting a run must not silently erase the citation). | exposes | REQ-ts.plot-link; scope round ("Store the channel information in the postgres database and generate a short link code to them"); PDR round 1 ("just enough metadata to requery the same data") | approved (PDR 2026-12-06) |
| REQ-api.graphql-snapshots | GraphQL schema delta: `createPlotSnapshot(input)` — captures the plot definition (channel ids + range + buckets; the server resolves and freezes the channel catalog rows; the lakehouse is never queried at capture), `renamePlotSnapshot(code, name)` — the only mutation that touches an existing snapshot (the label), and `plotSnapshot(code)` returning the frozen definition (`null` when the code is unknown, mirroring the run-not-found convention). Open-time series data comes from the existing `series` query — no new series wire types. | exposes | REQ-ts.plot-link; slice-1/2 GraphQL-is-the-query-surface convention | approved (PDR 2026-12-06) |

## Non-functional requirements

Each must be measurable; the metric/target column carries the number.

| ID | Requirement | Metric & target | Source / rationale | Status |
| ---- | ----------- | --------------- | ------------------ | ------ |
| REQ-security.no-auth | The system shall require no authentication at this stage (trusted internal network). | n/a (scope decision) | shared across slices (deduped); deferred-slice decision; the "across the company" exposure put auth on the roadmap (Mark, 2026-12-05) | implemented (holds until the auth slice lands; superseded by the planned REQ-auth.* family) |
| REQ-repo.conventions | The system shall follow repo conventions: Conventional Commits validated by gitlint (types `fix,feat,chore,build,docs` + commit body), pre-commit hooks, vendored dependencies (`go mod vendor`), fast-forward-only merges. | every commit passes gitlint + hooks | shared across slices (deduped); `.gitlint`, `.pre-commit-config.yaml`, user git preferences | implemented |
| REQ-startup.fail-fast | The system shall fail fast at startup: bad config, unreachable DB, or failed migration exits the process with a clear log line; config validation is fail-fast. | process exits non-zero with a clear message on bad config/DB/migration | shared across slices (deduped); standard practice; avoids k8s crash-loops | implemented |
| REQ-testing.no-docker | The system shall pass `go test ./...` without Docker; DB integration tests are env-gated (`REDATA_TEST_POSTGRES_URL`) so they run in verification but skip cleanly elsewhere. | unit suite green with integration tests skipped | slice 1; local Docker daemon not always running | implemented |
| REQ-perf.bounded-memory | The system shall stream upload and schema discovery with bounded memory (no whole-file buffering; Parquet footer via ranged reads). | bounded memory regardless of upload size (cap `ingest.max_upload_bytes`, default 8 GiB) | US-ts.ingest-paths; multi-GB files at target scale | implemented |
| REQ-scale.100m | The system shall scale to ≥100M samples/run; plot queries return ≤ the requested buckets per series. | ≥100M samples/run (design target); dev-verified 1M rows/INSERT ≈1.3s; plot ≤ buckets/series | US-ts.plot-query; user's scale answer; production scale is extrapolation until a larger fixture is run | in progress (1M dev-verified; 100M extrapolated) |
| REQ-data.ms-precision | The system shall store and query timestamps at millisecond precision; files with µs/ns timestamps are accepted and truncated. | ms precision; µs/ns truncated, not rejected | timeseries design; spike precision quirk; telemetry ≤1 kHz makes µs/ns pointless | implemented |
| REQ-ingest.worker-pool | The system shall run a bounded, configurable ingest worker pool; a server restart marks in-flight jobs FAILED with a clear "interrupted" error (re-ingest is not idempotent in v1, so silent resume would risk duplicates). | `ingest.workers` (default 2); restart → interrupted jobs FAILED | timeseries design decision D8 | implemented |
| REQ-arch.config-agnostic | The system shall remain agnostic to the source of truth for vehicle configuration / mission parameters: it shall not require or provide a built-in configuration store; analysis tooling brings its own truth and records results back. | no source-of-truth entity in the schema; client/analysis APIs treat external truth as an opaque input | three-phase model, answer 4 (Mark, 2026-12-05): "reData doesn't store it. Every company has a different solution for this, which is why reData will try to be agnostic to it" | held (vacuously — no config store exists; binds the planned phase-2 work) |

## Out of scope

Consolidated from both slices; these prevent scope creep and set CDR
expectations.

- CSV ingest (README roadmap item stays open; user chose "Parquet only").
- Saved/shareable plot *layouts* and presets as a feature; PNG/SVG export
  (Mark flagged in-browser screenshots/export as a future candidate for the
  design-review workflow — 2026-12-06, unscheduled); per-series y-axis
  assignment (single autoscaled axis); downsampling variants beyond
  AVG-per-bucket; Iceberg table partitioning/sorting. (Shareable plot *state*
  moved to the roadmap as REQ-ts.plot-link — server-side snapshots of the
  plot *definition*; layouts/presets remain out of scope: a snapshot
  *captures* a plot, it is not a reusable template.)
- Snapshot *management*: listing, renaming via the UI beyond the snapshot
  view's single-field edit, deleting, and expiring snapshots are deferred —
  v1 snapshots are write-once plot content (the name is editable), read by
  code, and never expire (review documents cite them for years); the
  SQL-level access path remains for operators. Annotations stay deferred
  (phase 2); the snapshot payload leaves room for them without a format
  revision.
- Source-of-truth storage (vehicle configuration, mission parameters):
  reData stays agnostic by design — every company's solution differs;
  integrations bring their own truth and record results back
  (REQ-arch.config-agnostic).
- Special log handling (parsing/indexing/search) and video: deferred until
  raw-file artifacts (REQ-artifact.manage) exist; until then raw files are
  the carrier for both.
- Blob upload/download and run badges (old README roadmap items 3/7) moved to
  the roadmap as REQ-artifact.manage / REQ-review.status; the inert
  `RunTag`/`Blob` GraphQL resolvers remain until that work lands.
- System update/delete; relinking a run to a different system after creation.
- Server-side search / full-text filtering; pagination beyond limit/offset.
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
  replication beyond single-node dev defaults; production hardening (TLS,
  ingress, secret management). Auth is carved out of this bullet: planned as
  the REQ-auth.* family (OpenID-based RBAC; human SSO + service-user
  identities), with the sequence TBC.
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
| 2026-12-05 | (all) | Restructured from the two slice design docs into this authoritative doc; requirement IDs use `REQ-<feature>.<concern>` tags; shared reqs (no-auth, repo-conventions, fail-fast, docs-contract) deduped. | software-development skill layout + descriptive-tag ID convention | Mark Saunders |
| 2026-12-05 | (all) | Three-phase data-review model added to the vision; planned REQs from the roadmap answers added (REQ-ts.plot-link, REQ-artifact.manage, REQ-review.status, REQ-automation.webhooks, REQ-automation.turnkey-jobs, REQ-ts.derived-channel) plus the source-of-truth agnosticism constraint (REQ-arch.config-agnostic); out-of-scope revised (plot deep links, artifacts, statuses, logs/video moved to the roadmap); README roadmap re-cut by phase; REQ-ts.python-client ordered next after phase 1. | Three-phase product model + roadmap answers from Mark Saunders (2026-12-05): finish phase 1 first, then the Python client; analysis runs via webhooks or turnkey k8s jobs; derived channels share the channel abstraction; reData never stores the source of truth; raw files first for blobs. | Mark Saunders (direction; text pending his review) |
| 2026-12-05 | REQ-auth.*, REQ-security.audit-log, REQ-admin.dashboard | Auth decisions recorded: OIDC only (SAML bridged at the IdP; Keycloak as the skaffold test provider); per-system RBAC with roles system admin / data writer / reviewer / viewer; Tailscale-style device enrollment (registration token → request → approval or auto-approve); sequencing = auth-aware client v1 against an open server, enforcement in the auth slice (after client v1, before phase-2 objects); audit log + admin dashboard planned (device approvals, audit; config-settings occupant tentative). Open PDR questions: global admin tier, action→role mapping, post-approval device credential mechanics, audit event scope/retention, dashboard config-editing vs. file-config display. | Mark Saunders' answers to the five auth planning questions (2026-12-05). | Mark Saunders (direction; text pending his review) |
| 2026-12-05 | REQ-auth.rbac, REQ-admin.dashboard | Global admin tier resolved: a global admin sits above the per-system roles and can change server-wide settings; server-wide settings become a dashboard occupant (the first DB-backed settings surface — the file-vs-DB settings boundary replaces the old edit-vs-display question as the PDR item). Remaining open PDR questions: action→role mapping (+ the global admin's full per-system authority), post-approval device credential mechanics, audit event scope/retention, settings boundary. | Mark Saunders (2026-12-05): "there should be a global admin who's able to change server-wide settings". | Mark Saunders (text pending his review) |
| 2026-12-05 | REQ-auth.rbac, REQ-auth.service-identities | Device-admin role added: a role (e.g. an IT/security engineer) holds the device-approval authority — it approves (or auto-approves policy is set for) service-user registration requests, managed from the admin dashboard. Open sub-question: org-wide vs. per-system scope for device admin (the IT/security example reads org-wide; devices attach to systems). | Mark Saunders (2026-12-05): "there should probably be a 'device admin' role (for example an IT/security engineer) who has permission to approve device requests". | Mark Saunders (text pending his review) |
| 2026-12-05 | REQ-auth.rbac, REQ-auth.service-identities | Device-approval scope resolved: org-wide for device admins; system admins additionally approve devices belonging to their own system. Follow-on PDR question recorded: how a registration request carries its system association (so system-admin approval can route), and what happens for devices not attached to any system (presumably device-admin-only). | Mark Saunders (2026-12-05): "I think it would be a org-wide permissions, a system admin would be able to approve devices for the system". | Mark Saunders (text pending his review) |
| 2026-12-05 | REQ-auth.service-identities | System-assignment timing resolved: a device is assigned to its system at the moment of first approval (the approver's system selection is the assignment event). The earlier "how a request carries its system association" question is replaced by narrower design questions: system-scoped registration tokens vs. approver-chosen-at-approval; what pending requests look like to system admins before assignment; whether system-less approvals exist for org-facility devices. | Mark Saunders (2026-12-05): "I think the device would be assigned to a system when it's first approved". | Mark Saunders (text pending his review) |
| 2026-12-06 | REQ-stream.model, REQ-stream.time-domains, REQ-ts.plot-axis | Streams + time domains recorded as product direction (no slice scheduled): runs → streams → channels; a stream = channels sharing a sample timestamp (one packet = one stream sample); a device has multiple streams at different rates; a channel belongs to one stream; a stream may be ingested via multiple sources. Time domains are generic (commonly sample + ground record); sample time may be missing; the user picks the plot axis domain and can inspect a data point's other timestamps. Compat constraint: current and planned designs must not design out multi-timestamp handling. Cross-noted on REQ-ts.derived-channel (streams are calculated channels' alignment foundation). | Mark Saunders' answers to the streams discussion (2026-12-06). | Mark Saunders (text pending his review) |
| 2026-12-06 | REQ-ts.explore-page, REQ-ts.runinfo-telemetry, REQ-ts.seaweedfs, REQ-ts.ingest-paths | Slice-2 (timeseries ingest + `/explore` + RunInfo telemetry) CDR approved; statuses flipped to implemented. Two decisions recorded: R-8 deferral accepted (populate `RunChannel.run`/`IngestJob.run` with the streams schema work); no-auth posture confirmed dev-only — standing constraint: no production deployment before the auth slice. | Slice-2 CDR held 2026-12-06 (Mark Saunders approved; `design/timeseries-ingest/cdr.md`); review rounds 1–2 closed (`design/timeseries-ingest/review.md`). | Mark Saunders |
| 2026-12-06 | REQ-ts.plot-link (revised), REQ-ts.explore-deeplink, REQ-db.migration-snapshots, REQ-api.graphql-snapshots | Plot-link slice scope round: REQ-ts.plot-link revised from "encode plot state in a shareable URL" to **immutable server-side snapshots** (channel metadata + frozen downsampled series stored in Postgres behind a short-code URL); added the RunInfo deep-link requirement and the two interface requirements. Annotations deferred (payload is channels + range + data only). Slice ordering resolved: plot-link before the Python client. | Mark Saunders' scope-round answers (2026-12-06): snapshots are shared in design reviews and official documentation — "no way to change the plot after it's been snapshot", "links don't go stale years down the line", "do *not* encode this information directly into the URL... store the channel information in the postgres database and generate a short link code"; the address bar stays plain until capture (snapshot-only); RunInfo deep-link included. | Mark Saunders (direction; requirement text + design pending his PDR review) |
| 2026-12-06 | REQ-ts.plot-link (re-revised), REQ-db.migration-snapshots, REQ-api.graphql-snapshots | PDR round 1 feedback on the plot-link design: frozen-payload fidelity (level C) rejected — "the data is going to get out of hand"; snapshots store frozen metadata only (channel catalog rows + range + buckets) and the view re-queries the series on open, so a deleted source fails loudly (never a silent partial plot) and re-ingested data shifts the plot — both accepted trades. Capture becomes one click (no dialog; quick Slack/Teams share), the link auto-copies on capture, and naming moves to an optional later rename — the name is the single mutable field, plot content stays immutable. The design-review-deck (PowerPoint + screenshot) and quick-flag (Slack/Teams) workflows recorded as the motivating stories; PNG/SVG export & screenshots flagged as a future candidate (unscheduled). | Mark Saunders (PDR round 1, 2026-12-06). | Mark Saunders (direction; text pending re-review) |
| 2026-12-06 | REQ-ts.plot-link (re-re-revised) | PDR round 2 feedback: D4 revised — the snapshot URL **opens the Explore workspace seeded from the frozen definition** (an exploration baseline), replacing the pure-artifact view; the recipient explores freely (add/remove/zoom/re-query — local, never written back); capturing from a modified baseline creates a new snapshot (new code — baselines are reset points, never edited in place); unknown code or deleted source degrades to a normally usable Explore session with a loud notice. Stories updated accordingly (US-ts.snapshot-view renamed US-ts.snapshot-explore). | Mark Saunders (PDR round 2, 2026-12-06): "the purpose of the snapshot is to setup the data the same as the original user, but the receiving user should be free to explore the data themselves (and that's frequently the whole reason for sharing the line over a screenshot)… The snapshots become more of a way to 'reset' or create a baseline for exploring data." | Mark Saunders (direction; text pending re-review) |
| 2026-12-06 | REQ-ts.plot-link, REQ-ts.explore-deeplink, REQ-db.migration-snapshots, REQ-api.graphql-snapshots | Plot-link PDR **passed** (2026-12-06; rounds 1–2 feedback incorporated — frozen-metadata snapshots + re-query-on-open, one-click capture + rename-later, Explore-as-exploration-baseline). Requirement texts approved as written; statuses flipped proposed → approved; implementation starts on `feature/plot-link` with per-commit code review. | PDR verdict — Mark Saunders: "approved! pass" (2026-12-06); frozen record: `design/plot-link/pdr.md`. | Mark Saunders |
