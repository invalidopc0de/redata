# reData — Test Plan

Status: Active (slice 1 complete & verified; timeseries backend verified; timeseries frontend pending story approval)
Last updated: 2026-12-05

The authoritative test plan: it verifies every requirement in
[`requirements.md`](requirements.md), carries the traceability matrix that
PDR/CDR and verification consume, and logs results. Stories' conditions of
satisfaction live in [`user-stories.md`](user-stories.md); design-time testing
rationale lives in the feature design docs (`docs/design/<feature>/design.md`).

## Scope and objectives

Covers the two implemented slices — **run management & properties** (slice 1,
complete) and **timeseries ingest** (backend complete; visualization frontend
pending story approval) — plus the deployment artifacts around them (Docker
image, docs site contract). The goal: minimize the risk that a serious defect
ships in the self-hosted core, at the lowest reasonable cost for a
single-maintainer project.

Deliberately out of scope: production-scale (≥100M samples) performance
fixtures (extrapolation noted in the matrix), production hardening (auth/TLS/
ingress/secrets), SeaweedFS erasure coding/replication, multi-worker Trino
tuning, PyPI client distribution.

## Testing against requirements, not code

Tests derive from `requirements.md` and the acceptance criteria in
`user-stories.md` — the product is tested against what it was *intended* to
do, not against its implementation. The matrix below maps every REQ to at
least one check; orphan checks are resolved or explained rather than left to
drift.

## Test levels and types

| Level | Purpose | Technique | Coverage basis |
| ----- | ------- | --------- | -------------- |
| Unit | config parsing, store error mapping, series SQL/assembly, ingest pipeline logic (fakes), resolvers, sanitization | white box, hand-written fakes | every package with logic; `go test ./...` with integration tests skipped |
| Integration (DB) | store layer against real PostgreSQL 14: migrations, constraints (unique/FK/cascade), upsert, paging, chunk dedup, interrupted-job recovery | black box, env-gated (`REDATA_TEST_POSTGRES_URL`) | every table and constraint exercised |
| Integration (S3, gated) | SeaweedFS bucket operations | black box, env-gated (`REDATA_TEST_S3_*`) | ensure-buckets idempotency |
| System / live e2e | full stack (server + Postgres + SeaweedFS + Trino/Iceberg) through GraphQL and REST | black box | `scripts/smoke.py` (24 checks), `scripts/smoke_timeseries.py` (upload → job → channels → exact downsample → gaps → dedup → errors) |
| Frontend e2e | real UI through accessible queries (role/label/name) | black box + axe WCAG 2.x AA | every story's acceptance criteria; console-error watchers |
| Acceptance | stories' conditions of satisfaction end to end | Playwright journeys | every approved story; timeseries frontend contract defined in `user-stories.md` |

Acceptance coverage includes (Wiegers p. 410): expected behavior under normal
conditions; handling of anticipated error conditions; and quality expectations
(response times, accessibility, effort to accomplish a task).

## Coverage and done criteria

- Every requirement in `requirements.md` maps to ≥ 1 check below; a row that
  cannot pass yet names its rationale and the prerequisite (e.g. frontend
  pending story approval).
- A slice's testing is **done** when: all its matrix rows pass (or carry an
  accepted rationale), the Playwright suite is green including axe AA scans,
  the smoke suites pass against the live stack, and strict
  `tsc`/`vite`/`eslint` are clean.
- No resolver panics remain on the implemented surface; no orphan tests.

## Verification methods

Per requirement (Wiegers p. 411), recorded in the matrix's Method column:

- **Test** — execute the software to look for defects (the default).
- **Inspection** — examine code/design to confirm the requirement is met.
- **Demonstration** — show the product working as expected (container runs,
  compose-stack smoke).
- **Analysis** — reason through behavior (scale extrapolation, bounded-memory
  construction).

## Test environment and tooling

- **Go**: `go test ./...` (deps vendored, no network). Integration tests
  activate with `REDATA_TEST_POSTGRES_URL` (PostgreSQL 14 — compose stack or
  the legacy test container); S3-gated tests activate with
  `REDATA_TEST_S3_ENDPOINT/ACCESS_KEY/SECRET_KEY` (SeaweedFS dev).
- **Live stack**: docker-compose (SeaweedFS :8333, Trino :8889, Postgres
  :5432, redata :18080) or local `go run` (:18090) for the smoke scripts.
- **Fixtures**: `smoke_timeseries.py` consumes a 600-row wide Parquet
  (`thrust[i] = i`, `temp[i] = 20 + i%10`, `timestamp` column) — currently
  generated ad hoc at `/tmp/fixture600.parquet`; committing a generator is a
  tracked follow-up (risk areas). The frontend e2e will use a committed
  small fixture Parquet.
- **Frontend**: Playwright + axe-core (`redata-frontend/e2e/`), run with
  `bun run test:e2e` against a running instance (see
  `docs/site/docs/development.md`).
- **Docs site**: `docs/site` — `yarn build` fails on broken links
  (`onBrokenLinks`/`onBrokenMarkdownLinks: throw`); `yarn sync-schema`
  regenerates the GraphQL schema page from `schema.graphqls`.

## Automation policy

- **Automated** (run repeatedly; maintained with the code): Go unit + gated
  integration suites; Playwright e2e + axe; both smoke scripts (stdlib-only,
  reproducible); docs site build (link checking).
- **Manual/exploratory**: the pointer-drag plot path (timing-sensitive;
  design decision D9 chose pointer events over HTML5 DnD — the keyboard path
  is the automated contract, drag is exercised manually and documented in the
  CDR, with best-effort dispatched-pointer-event automation); exploratory
  review of new UI states.

## Risk areas

| Area | Risk | How the plan addresses it |
| ---- | ---- | ------------------------- |
| Trino/Iceberg at scale | ≥100M samples/run untested; 1M rows/INSERT ≈1.3s is the only measured point | matrix notes extrapolation; a larger fixture run is a tracked follow-up; plot queries bounded by bucket count |
| Session-timezone skew | naive timestamps bucketed in the Trino *session* zone skewed +8h on a PST coordinator (found in live verification) | UTC-pinned bucketing (`with_timezone(ts,'UTC')`, deviation 1); smoke asserts *exact* bucket averages |
| gqlgen regeneration | `schema.resolvers.go` is rewritten; non-resolver code there is commented out | resolver helpers live in `graph/convert.go` (deviation 6); regeneration covered by build |
| Frontend drag timing | pointer-drag automation is flaky by nature | keyboard path is the contract (parity is a hard requirement, D9); drag manual + best-effort |
| Fixture durability | smoke fixture lives in `/tmp` (ephemeral) | commit a fixture generator (follow-up); frontend e2e gets a committed fixture |
| SeaweedFS dev mode | open (no auth), single-node defaults | production hardening out of scope; gated S3 test documents the dev contract |
| Upload idempotency boundaries | exact-duplicate *content* without a shared chunkId duplicates data | documented limitation (requirements.md out-of-scope); both client and UI mint a chunkId per submit |

## Traceability matrix

Every requirement maps to ≥ 1 check; every check traces to ≥ 1 requirement.
`TEST-` tags name the acceptance-level check (concrete test names in
parentheses, with their files); a check covering both a story and a
requirement cites both in `user-stories.md`'s verification mapping. Status:
pass / partial / untested.

### Functional

| Requirement | Method | Test(s) / check | Status | Rationale if not fully tested |
| ----------- | ------ | --------------- | ------ | ----------------------------- |
| REQ-runs.create | test | TEST-runs.create — `store.TestRunLifecycle`, `TestRunWithSystem`, `TestRunUnknownSystem` (store/postgres_integration_test.go); `graph.TestCreateRunHappyPath`, `TestCreateRunUnknownSystem`, `TestCreateRunInvalidSystemID` (graph/resolver_test.go); `handler.TestFullRunLifecycleOverGraphQL`; smoke.py "createRun"; e2e lifecycle | pass | — |
| REQ-runs.rename | test | TEST-runs.rename — `store.TestRunLifecycle` (update step); `graph.TestUpdateRunNotFound`; smoke.py "updateRun"; e2e rename step | pass | — |
| REQ-runs.delete | test | TEST-runs.delete — `store.TestDeleteRunCascadesProperties`; `graph.TestDeleteRun`; smoke.py "deleteRun", "properties cascade-deleted with run"; e2e delete step | pass | — |
| REQ-runs.list | test | TEST-runs.list — `store.TestListRunsOrderAndPaging`, `TestListRunsPreloadsProperties`; `graph.TestRunsClampLimitAndOffset`, `TestRunsEmptyListIsNotNull`, `TestRunQueryMissingIsNull`, `TestRunQueryInvalidID`; smoke.py "runs list", "oversized limit clamped" | pass | — |
| REQ-props.manage | test | TEST-props.manage — `store.TestPropertyUpsert`, `TestPropertyUpdateAndDelete`, `TestPropertyUnknownRun`, `TestGetRunPreloadsProperties`; `graph.TestSetRunProperty`, `TestSetRunPropertyUnknownRun`, `TestUpdateRunPropertyNotFound`, `TestDeleteRunProperty`, `TestRunPropertiesEmptyForUnknownRun`; handler lifecycle; smoke.py upsert/update/delete; e2e property steps | pass | — |
| REQ-systems.minimal | test | TEST-systems.minimal — `store.TestSystemCreateAndList`, `TestSystemDuplicateName`; `graph.TestCreateSystemDuplicate`, `TestCreateSystemRejectsEmptyName`; smoke.py "createSystem", "duplicate system", "systems list" | pass | — |
| REQ-frontend.wired | test | TEST-frontend.wired — e2e run-management.spec.ts (lifecycle journey, search filter, not-found state) + accessibility.spec.ts (3 axe WCAG 2.x AA scans); strict `tsc -b` + `vite build` + `eslint` | pass | — |
| REQ-env.dev | demonstration | TEST-env.dev.image — `docker build`; `docker run` (non-root, env-only config) passes the full smoke.py suite incl. static serving; local `go run` workflow; k8s/skaffold recorded in the review record | pass | — |
| REQ-docs.contract | test + inspection | TEST-docs.contract.build — `docs/site` `yarn build` (broken links throw); `yarn sync-schema` regenerates the schema page from `schema.graphqls`; policy: `docs/site/docs/docs-policy.md` | pass | timeseries surface pending — the contract grows with the slice (docs site update is tracked slice work) |
| REQ-ts.ingest-paths | test + demonstration | TEST-ts.ingest.paths — ingest/upload_test.go (`TestUploadAccepted`, `TestUploadErrorPaths`, `TestUploadFilenameSanitized`, `TestUploadStagingFailureRollsBack`, `TestUploadDedupWhenFieldsFollowFile`); `server.TestUploadRouteMounted`; pipeline happy path; smoke_timeseries.py upload → COMPLETE | partial | server pipeline + REST upload verified live; client-library path pending (REQ-ts.python-client), browser upload UI pending (story approval) |
| REQ-ts.async-job | test | TEST-ts.jobs — ingest/pipeline_test.go (`TestRunJobHappyPath`, `TestRunJobSchemaMismatch`, `TestRunJobInsertFailureStillDropsStaging`, `TestRunJobExistingTableWithWidenedTimestampPasses`, `TestProcessJobMarksFailed`, `TestProcessJobRecoversFromPanic`, `TestProcessJobSkipsNonReceived`, `TestMarkFailedTruncates`, `TestTypesCompatible`); store ts `TestIngestJobLifecycle`, `TestIngestJobDelete`; graph `TestIngestJobsMapsEveryStatus`, `TestIngestJobUnknownIsNull`; smoke_timeseries.py job polling | pass | — |
| REQ-ts.channel-metadata | test | TEST-ts.channels-meta — store ts `TestTsChannelUpsertAndList`, `TestTsChannelCascadeDelete`, `TestTsChannelUpsertUnknownRun`, `TestGetTsChannel`; `graph.TestRunChannelsListsAndErrors`; ingest/sanitize_test.go (`TestSanitizeColumn`, `TestSplitUnit`); smoke_timeseries.py runChannels (names, rowCount, tsMin/tsMax) | pass | — |
| REQ-ts.table-per-run | test | TEST-ts.table-per-run — pipeline `TestRunJobExistingTableWithWidenedTimestampPasses` (append into an existing run table); store ts `TestTsChannelUpsertAndList` (channel-name reuse within a run) | pass | live compose e2e exercised single-upload-per-run + dedup resubmit; multi-upload append covered at the pipeline unit level |
| REQ-ts.browse-channels | test | TEST-ts.browse — `graph.TestRunChannelsListsAndErrors`; store `TestTsChannelUpsertAndList`; smoke_timeseries.py runChannels | pass | UI tree pending (frontend) |
| REQ-ts.plot-query | test | TEST-ts.plot-query — series/series_test.go (`TestBuildSQLStructure`, `TestBuildSQLLiteralSafety`, `TestBucketSeconds`, `TestAssembleDenseGrid`, `TestAssembleMultipleChannelsInterleaved`, `TestAssembleRejectsBadRows`, `TestServiceQueryClampsBuckets`, `TestServiceQueryDedupsAndOrders`, `TestServiceQueryPropagatesReaderError`, `TestServiceQueryValidatesInput`); graph `TestSeriesResolverHappyPath`, `TestSeriesResolverPassesThroughInvalid`, `TestSeriesResolverUnconfigured`; handler `TestTimeseriesQueriesOverGraphQL`; smoke_timeseries.py exact bucket averages (UTC-pinned), gap nulls, unknown-channel rejection | pass | — |
| REQ-ts.explore-page | test (planned) | TEST-ts.explore — Playwright `timeseries.spec.ts` per the user-stories.md verification mapping (tree, inspector, keyboard plot path, splitters, axe) | untested | frontend not implemented (awaiting story approval); e2e contract defined |
| REQ-ts.runinfo-telemetry | test (planned) | TEST-ts.runinfo-telemetry — RunInfo upload dialog → jobs poll-then-stop → channels table → "Explore these channels" e2e | untested | frontend not implemented; backend pieces verified under REQ-ts.ingest-paths / REQ-ts.async-job / REQ-ts.idempotent-chunk |
| REQ-ts.seaweedfs | test + demonstration | TEST-ts.seaweedfs — compose stack (SeaweedFS :8333 + Trino + Iceberg) exercised live by smoke_timeseries.py; ingest/s3_test.go `TestEnsureBucketsIdempotent` (gated on `REDATA_TEST_S3_*`) | partial | compose verified; k8s manifests (`seaweedfs.yaml`, trino/redata updates) pending |
| REQ-ts.python-client | test (planned) | client integration tests (httpx + pyarrow against the live stack: session flush, retry dedup, recorded-file upload, query API) | untested | not started |
| REQ-ts.idempotent-chunk | test | TEST-ts.chunk-dedup — store ts `TestIngestJobChunkDedup`, `TestIngestJobChunkReviveAfterFailure`; upload `TestUploadEarlyChunkDedup`, `TestUploadDedupWhenFieldsFollowFile`; smoke_timeseries.py dedup resubmit → 200 + existing job | pass | — |

### Interface

| Requirement | Method | Test(s) / check | Status | Rationale if not fully tested |
| ----------- | ------ | --------------- | ------ | ----------------------------- |
| REQ-api.graphql | test | TEST-api.graphql — handler lifecycle + error tests; smoke.py; generated docs page matches `schema.graphqls` (sync script) | pass | — |
| REQ-db.schema | test | TEST-db.schema — integration tests apply goose migrations on a real postgres:14 and exercise every table/constraint (unique, FK, cascade) | pass | — |
| REQ-config.file-env | test | TEST-config.file-env — config_test.go (`TestLoadParsesFile`, `TestLoadEnvOverridesFile`, `TestLoadAppliesDefaults`, `TestLoadInvalidYAML`, `TestLoadMissingFile`, `TestLoadValidation`, `TestLoadRejectsBadPortEnv`, `TestDSN`, `TestLoadUsesRedataConfigEnv`, `TestLoadWithoutDefaultFile*`) | pass | — |
| REQ-api.http | test | TEST-api.http — server_test.go (`TestRoutesGraphQLAndPlayground`, `TestStaticServingWithSPAFallback`, `TestSPAFallbackPicksUpIndexChanged`, `TestPathTraversalFallsBackInsideStaticDir`, `TestStaticWithoutIndexServesFilesOnly`, `TestPlaygroundFallbackWithoutStaticDir`, `TestUploadRouteMounted`); smoke static checks | pass | — |
| REQ-api.graphql-timeseries | test | TEST-api.graphql-timeseries — graph `TestTimeseriesQueriesOverGraphQL` (handler), `TestRunChannelsListsAndErrors`, `TestIngestJobsMapsEveryStatus`, `TestIngestJobUnknownIsNull`, `TestSeriesResolver*`, `TestInternalErrorsDoNotLeak` | pass | — |
| REQ-api.upload | test | TEST-api.upload — ingest/upload_test.go (`TestUploadAccepted`, `TestUploadErrorPaths`, `TestUploadEarlyChunkDedup`, `TestUploadDedupWhenFieldsFollowFile`, `TestUploadFilenameSanitized`, `TestUploadStagingFailureRollsBack`, `TestUnavailableHandler`, `TestSafeFilename`); `server.TestUploadRouteMounted`; smoke_timeseries.py 202 + error paths | pass | — |
| REQ-db.migration-ts | test | TEST-db.migration-ts — store/ts_integration_test.go (9 tests) apply migration 00002 on a real postgres and exercise chunk_id UNIQUE, session_id, cascade | pass | — |
| REQ-engine.trino | test + demonstration | TEST-engine.trino — trino `TestBuildDSN`; pipeline tests (fake SQL exec); live: compose Trino + Iceberg exercised by smoke_timeseries.py (schema discovery, warehouse loads, series queries) | pass | unit level uses fakes; integration evidence is the live stack |
| REQ-storage.s3 | test | TEST-storage.s3 — s3_test.go `TestEnsureBucketsIdempotent`, `TestSplitEndpoint` (gated on `REDATA_TEST_S3_*` against SeaweedFS); live: staging + warehouse buckets exercised by smoke | pass | gated test requires the SeaweedFS env; verified in that environment |
| REQ-data.parquet | test | TEST-data.parquet — ingest/parquet_test.go (9 tests: wide discovery, time-column detection + override, not-first column, second timestamp rejected, non-numeric rejected, sanitize collision, single column, not-Parquet, no timestamp column) | pass | — |

### Non-functional

| Requirement | Method | Test(s) / check | Status | Rationale if not fully tested |
| ----------- | ------ | --------------- | ------ | ----------------------------- |
| REQ-security.no-auth | demonstration | smoke suites run unauthenticated by design | pass | — |
| REQ-repo.conventions | inspection | every commit passes gitlint (types/body) + pre-commit hooks (local enforcement) | pass | — |
| REQ-startup.fail-fast | test + inspection | config validation tests (`TestLoadValidation`, `TestLoadRejectsBadPortEnv`, `TestValidateTimeseries`, `TestLoadInvalidYAML`); store.Open error paths wrapped → `cmd` exits non-zero; missing-DB startup observed failing fast during smoke debugging | pass | DB-down *mid-flight* verified by inspection only (its error mapping is unit-tested) |
| REQ-testing.no-docker | test | `go test ./...` run repeatedly with integration tests skipped (no `REDATA_TEST_POSTGRES_URL`) | pass | — |
| REQ-perf.bounded-memory | inspection + analysis | streaming upload (temp-file spool under the cap), ranged Parquet footer reads; `ingest.max_upload_bytes` cap (default 8 GiB) | pass | no multi-GB fixture run; bounded memory is by construction (code review) |
| REQ-scale.100m | analysis + demonstration | 1M rows/INSERT ≈1.3s dev-verified; plot queries return ≤ requested buckets/series (series tests + smoke); 100M is extrapolation | partial | ≥100M untested; larger fixture run is a tracked follow-up |
| REQ-data.ms-precision | test | parquet tests + pipeline `timestamp(3)` staging + series ms bucketing; smoke exact averages at ms precision | pass | — |
| REQ-ingest.worker-pool | test | pipeline `TestServicePoolProcessesJobs`; store ts `TestMarkInterruptedJobs` (restart → interrupted jobs FAILED); config `TestTimeseriesDefaults`, `TestValidateTimeseries` (workers) | pass | — |

## Per-test detail

Scripted/manual checks that are not unit tests:

| Test | Requirement | Input / procedure | Expected result |
| ---- | ----------- | ----------------- | --------------- |
| smoke.py (24 checks) | REQ-runs.*, REQ-props.manage, REQ-systems.minimal, REQ-api.http, REQ-security.no-auth | start server (container or local); `python3 scripts/smoke.py` against it | all 24 checks pass (createRun → property CRUD → systems → list/clamp → delete cascade; runs unauthenticated) |
| smoke_timeseries.py | REQ-ts.ingest-paths, REQ-ts.async-job, REQ-ts.channel-metadata, REQ-ts.plot-query, REQ-ts.idempotent-chunk | compose stack or local `go run` :18090 + 600-row fixture Parquet; `python3 scripts/smoke_timeseries.py` | create run → upload 202 → job COMPLETE (2 channels, timeColumn) → runChannels stats → exact bucket averages (thrust 60k+29.5; temp 24.5) → gap range all-null → unknown channel rejected → "ALL E2E CHECKS PASSED" |
| docs site build | REQ-docs.contract | `cd docs/site && yarn build` | build succeeds; broken internal links throw |
| sync-schema | REQ-docs.contract, REQ-api.graphql | `yarn sync-schema` (also prestart/prebuild) | `docs/site/docs/api/schema.md` matches `schema.graphqls` |
| Pointer-drag plot path (frontend, pending) | REQ-ts.explore-page | manual: drag a channel grip onto the plot; best-effort: dispatched pointer events | series plotted on drop over the panel; nothing plotted on drop elsewhere; documented in the slice CDR |
| axe WCAG 2.x AA scans | REQ-frontend.wired (and future REQ-ts.explore-page) | automated in Playwright (home, search, run info + delete dialog; later `/explore` states + RunInfo Telemetry) | zero violations |

## Results log

| Date | Run | Scope | Result | Notes / defects filed |
| ---- | --- | ----- | ------ | --------------------- |
| 2026-12-05 | Slice-1 verification | 51 Go tests (unit + 12 integration vs postgres:14); 24-check smoke.py; 6/6 Playwright e2e (journeys + axe WCAG 2.x AA); strict tsc/vite/eslint; docs site build; Docker image built + run-verified | pass | CDR 2026-12-05; frozen record: `docs/design/run-management/cdr.md` |
| 2026-12-05 | Timeseries backend live verification | smoke_timeseries.py against the stack (upload → COMPLETE → channels → exact bucket averages → gap nulls → dedup 200 → error paths); full Go suite incl. ts integration + gated SeaweedFS test | pass | caught Trino session-timezone bucket skew (+8h on a PST coordinator) → UTC-pinned bucketing (deviation 1); exact averages re-verified after the fix |
| 2026-12-05 | Docs-restructure verification | `docs/site` `yarn build` + `sync-schema`; `go build ./...`; full `go test ./...` with DB integration + gated SeaweedFS tests enabled | pass | 119 top-level Go tests green (193 incl. subtests), 0 skipped / 0 failed — the 21 DB integration tests (postgres:14) and the SeaweedFS bucket test ran against the live test env; site moved to `docs/site/`; IDs migrated to REQ-/US-/TEST-; design docs split into feature folders |
