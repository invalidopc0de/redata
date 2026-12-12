# reData — Test Plan

Status: Active — covers slices 1–2 (run management & properties; timeseries
ingest) and carries planned checks for the roadmap slices (incl. plot-link /
plot snapshots). Last updated: 2026-12-09.

The executable test plan: an engineer who did not write the code should be
able to bring up the environment described below, run every check, and confirm
each requirement in [`requirements.md`](requirements.md) is met. The
traceability matrix maps every REQ to its checks; PDR/CDR and verification
consume it. **This plan records no outcomes, and no outcomes log is
committed**: slice-level verification evidence is frozen in each slice's CDR
(`docs/design/<feature>/cdr.md`), and the full-plan report is a
regenerated release-time artifact (see "Verification records" below).
Stories' conditions of satisfaction live in [`user-stories.md`](user-stories.md);
design-time testing rationale lives in the feature design docs
(`docs/design/<feature>/design.md`).

## Scope and objectives

Covers the two implemented slices — **run management & properties** (slice 1)
and **timeseries ingest** (slice 2) — plus the deployment artifacts around
them (Docker image, docs site contract). The goal: minimize the risk that a
serious defect ships in the self-hosted core, at the lowest reasonable cost
for a single-maintainer project.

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
| Client unit / integration | the `redata` Python package (`clients/python`): session/upload/query/wait behaviour; dedup end to end | white box (`httpx.MockTransport`) + black box against a live server, env-gated (`REDATA_TEST_SERVER_URL`) | REQ-ts.python-client + REQ-ts.message-dedup client-side checks (test-plan matrix rows) |
| Benchmark (release-time) | campaign-scale load through the client's public API | black box against a live full stack, manual trigger (`benchmarks/stress_test.py`) | REQ-ts.python-client + REQ-ts.message-dedup at scale; release verification, not per-commit |
| System / live e2e | full stack (server + Postgres + SeaweedFS + Trino/Iceberg) through GraphQL and REST | black box | `scripts/smoke.py` (24 checks), `scripts/smoke_timeseries.py` (upload → job → channels → exact downsample → gaps → dedup → errors) |
| Frontend unit | component logic, a11y-adjacent behavior, and pure transforms in jsdom | Vitest + Testing Library (white box, hand-rolled fakes) | series transforms (`src/api/timeseries.ts`) + every interactive component (tree, splitter, inspector, upload dialog); complements — does not replace — the browser e2e |
| Frontend e2e | real UI through accessible queries (role/label/name) | black box + axe WCAG 2.x AA | every story's acceptance criteria; console-error watchers |
| Acceptance | stories' conditions of satisfaction end to end | Playwright journeys | every approved story; the timeseries frontend contract is defined in `user-stories.md` |

Acceptance coverage includes (Wiegers p. 410): expected behavior under normal
conditions; handling of anticipated error conditions; and quality expectations
(response times, accessibility, effort to accomplish a task).

## Coverage and done criteria

- Every requirement in `requirements.md` maps to ≥ 1 check below; a check that
  cannot run yet names its prerequisite (e.g. REQ-artifact.manage: requirement
  planned; check detailed at design time).
- A slice's testing is **done** when: a verification run against the live
  stack has every matrix row passing (or carrying an accepted rationale) —
  the evidence is frozen in the slice's CDR; the Playwright suite is green
  including axe AA scans on **both** the dev and the production path; the
  smoke suites pass; and strict `tsc`/`vite build`/`eslint`/`prettier
  --check` are clean.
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

How to bring up each environment, and what runs against it:

- **Go suites**: `go test ./...` from `redata-server/` (deps vendored, no
  network). Integration tests activate with `REDATA_TEST_POSTGRES_URL`
  (PostgreSQL 14 — the compose stack or the k8s dev environment); S3-gated
  tests activate with `REDATA_TEST_S3_ENDPOINT/ACCESS_KEY/SECRET_KEY`
  (SeaweedFS dev).
- **Live stack (smoke scripts)**: docker-compose (SeaweedFS :8333, Trino
  :8889, Postgres :5432, redata :18080) or a local `go run` (:18090).
- **Python client suites**: `clients/python` pytest (`pip install -e '.[dev]'`)
  — the unit layer (`tests/unit`, mocked HTTP via `httpx.MockTransport`) runs
  anywhere; integration tests (`tests/integration`) activate with
  `REDATA_TEST_SERVER_URL` (a running stack: compose, or a local `go run`
  server against the dev stack) and skip cleanly otherwise
  (REQ-testing.no-docker precedent). The release-time benchmark
  (`benchmarks/stress_test.py`, same URL resolution) is the campaign-scale
  load check — see the automation policy.
- **Standing frontend-e2e environment**: the k8s stack deployed with
  `skaffold run` (namespace `redata`: Postgres, SeaweedFS, Trino, redata)
  plus `kubectl -n redata port-forward svc/redata 18090:8080`. Run the suite
  against **both** paths per slice: the vite dev server (API proxied via
  `REDATA_DEV_PROXY`) and the Go server serving the built `dist`
  (production path, single origin).
- **Fixtures**: `smoke_timeseries.py` consumes a 600-row wide Parquet
  (`thrust[i] = i`, `temp[i] = 20 + i%10`, `timestamp` column) — currently
  generated ad hoc at `/tmp/fixture600.parquet`; committing a generator is a
  tracked follow-up (risk areas). The frontend e2e fixtures are committed
  (`redata-frontend/e2e/fixtures/`) with their generators in `generators/`
  (regeneration procedure and provenance documented in
  `generators/README.md`).
- **Frontend gates** (from `redata-frontend/`, bun): Playwright + axe-core
  e2e (`bun run test:e2e`, see `docs/site/docs/development.md`); Vitest +
  Testing Library unit layer (`bun run test:unit`, jsdom) — catches
  logic/markup-class defects earlier but is explicitly not a replacement for
  the browser-level contract; lint (`bun run lint`: typescript-eslint +
  react-hooks + react-refresh + jsx-a11y) and format
  (`bun run format:check`: prettier). jsx-a11y suppressions for the canonical
  ARIA tree/splitter patterns are recorded in `eslint.config.js`.
- **Docs site**: `docs/site` — `yarn build` fails on broken links
  (`onBrokenLinks`/`onBrokenMarkdownLinks: throw`); `yarn sync-schema`
  regenerates the GraphQL schema page from `schema.graphqls` (run it after
  any schema change, before the docs-contract check is meaningful).

## Automation policy

- **Automated** (run repeatedly; maintained with the code): Go unit + gated
  integration suites; frontend unit (Vitest) + Playwright e2e + axe; both
  smoke scripts (stdlib-only, reproducible); docs site build (link
  checking); frontend lint + format gates.
- **Release-time automated** (not per-commit): the benchmark stress test
  (`clients/python/benchmarks/stress_test.py`) — a campaign-scale load
  through the client's public API (50 streams × 1000 channels at 100 Hz,
  dedup under a redundant re-upload, exact-value verification). It needs a
  live full stack and takes minutes, so it stays out of the per-commit
  suites; it runs as part of the release verification (see "Verification
  records").
- **Manual/exploratory**: real-mouse feel of the pointer-drag plot path (the
  drop-on-plot path is automated in e2e through Playwright's real mouse
  pipeline; design decision D9 chose pointer events over HTML5 DnD, and the
  keyboard path remains the hard contract); exploratory review of new UI
  states.

## Risk areas

| Area | Risk | How the plan addresses it |
| ---- | ---- | ------------------------- |
| Trino/Iceberg at scale | ≥100M samples/run untested; 1M rows/INSERT ≈1.3s is the only measured point | matrix notes extrapolation; a larger fixture run is a tracked follow-up; plot queries bounded by bucket count; the release-time benchmark (`clients/python/benchmarks/stress_test.py`) gives a repeatable campaign-scale measurement point (50 streams / 1000 channels / dedup under redundancy) |
| Session-timezone skew | naive timestamps bucketed in the Trino *session* zone skewed +8h on a PST coordinator (found in live verification) | UTC-pinned bucketing (`with_timezone(ts,'UTC')`, deviation 1); smoke asserts *exact* bucket averages |
| gqlgen regeneration | `schema.resolvers.go` is rewritten; non-resolver code there is commented out | resolver helpers live in `graph/convert.go` (deviation 6); regeneration covered by build |
| Frontend drag timing | pointer-drag automation is flaky by nature | keyboard path is the contract (parity is a hard requirement, D9); drop-on-plot is automated via Playwright's real mouse pipeline; real-mouse feel stays manual |
| Fixture durability | smoke fixture lives in `/tmp` (ephemeral) | frontend e2e fixtures + generators committed (regeneration procedure in `generators/README.md`); committing a smoke fixture generator remains a tracked follow-up |
| SeaweedFS dev mode | open (no auth), single-node defaults | production hardening out of scope; gated S3 test documents the dev contract |
| Upload idempotency boundaries | exact-duplicate *content* without a shared chunkId duplicates data | documented limitation (requirements.md out-of-scope); both client and UI mint a chunkId per submit |

## Traceability matrix

Every requirement maps to ≥ 1 check; every check traces to ≥ 1 requirement.
`TEST-` tags name the acceptance-level check (concrete test names in
parentheses, with their files); a check covering both a story and a
requirement cites both in `user-stories.md`'s verification mapping. The
matrix records **coverage**, not outcomes — outcomes are frozen in the slice
CDRs and regenerated at release time.

### Functional

| Requirement | Method | Test(s) / check | Notes / prerequisites |
| ----------- | ------ | --------------- | --------------------- |
| REQ-runs.create | test | TEST-runs.create — `store.TestRunLifecycle`, `TestRunWithSystem`, `TestRunUnknownSystem` (store/postgres_integration_test.go); `graph.TestCreateRunHappyPath`, `TestCreateRunUnknownSystem`, `TestCreateRunInvalidSystemID` (graph/resolver_test.go); `handler.TestFullRunLifecycleOverGraphQL`; smoke.py "createRun"; e2e lifecycle | — |
| REQ-runs.rename | test | TEST-runs.rename — `store.TestRunLifecycle` (update step); `graph.TestUpdateRunNotFound`; smoke.py "updateRun"; e2e rename step | — |
| REQ-runs.delete | test | TEST-runs.delete — `store.TestDeleteRunCascadesProperties`; `graph.TestDeleteRun`; smoke.py "deleteRun", "properties cascade-deleted with run"; e2e delete step | — |
| REQ-runs.list | test | TEST-runs.list — `store.TestListRunsOrderAndPaging`, `TestListRunsPreloadsProperties`; `graph.TestRunsClampLimitAndOffset`, `TestRunsEmptyListIsNotNull`, `TestRunQueryMissingIsNull`, `TestRunQueryInvalidID`; smoke.py "runs list", "oversized limit clamped" | — |
| REQ-props.manage | test | TEST-props.manage — `store.TestPropertyUpsert`, `TestPropertyUpdateAndDelete`, `TestPropertyUnknownRun`, `TestGetRunPreloadsProperties`; `graph.TestSetRunProperty`, `TestSetRunPropertyUnknownRun`, `TestUpdateRunPropertyNotFound`, `TestDeleteRunProperty`, `TestRunPropertiesEmptyForUnknownRun`; handler lifecycle; smoke.py upsert/update/delete; e2e property steps | — |
| REQ-systems.minimal | test | TEST-systems.minimal — `store.TestSystemCreateAndList`, `TestSystemDuplicateName`; `graph.TestCreateSystemDuplicate`, `TestCreateSystemRejectsEmptyName`; smoke.py "createSystem", "duplicate system", "systems list" | — |
| REQ-frontend.wired | test | TEST-frontend.wired — e2e run-management.spec.ts (lifecycle journey, search filter, not-found state) + accessibility.spec.ts (3 axe WCAG 2.x AA scans); strict `tsc -b` + `vite build` + `eslint` + `prettier --check` | — |
| REQ-runb.groups, REQ-runb.discover, REQ-runb.browse, REQ-runb.saved-views, REQ-runb.deeplink | test | TEST-runb.* — Go store integration: `TestMigration00008GroupsBackfill`, `TestSystemGroupNameUniquenessPerParent`, `TestListGroupsSubtreeRollups`, `TestListRunsSystemFilter`, `TestListRunsGroupSubtreeFilter`, `TestListRunsNameFilter`, `TestListRunsDateRangeFilter`, `TestListRunsPropertyFilter`, `TestListRunsCombinesFilters`; graph resolver unit (validation/clamping); FE unit: browserState, runMatch, treeModel, savedViews; e2e run-browser.spec.ts (11 journeys: search, facets-then-cuts translation, saved views incl. property chips, tree expand/lazy-load/select, deep link, empty + failure states) + translated run-management.spec.ts and accessibility.spec.ts (axe) | realizes US-runb.find/tree/inspect/saved-views; row added for code-review round 1 gap G1 (2026-12-11) — the slice shipped without a matrix row |
| REQ-ann.model, REQ-ann.create, REQ-ann.view, REQ-ann.manage, REQ-ann.snapshot, REQ-ann.api | test | TEST-ann.* — Go: store integration (table, constraints, embed/replay freeze), graph resolvers (validation rejections persist nothing; mutation errors verbatim); FE unit: placement form, visibility rules, Tags list/select, cluster badge; e2e annotations.spec.ts (point place, span place, list + bring-into-view, channel-link visibility, snapshot freeze, replay read-only) | row added for code review round 1 gap G1 (the same retro-fill the run-browser row needed); the delete-flow coverage gap CR-ann-1 fix is queued |
| REQ-channel-types.catalog-type, REQ-channel-types.boolean-ingest, REQ-channel-types.enum-codes | test | TEST-channel-types.* — Go: TestDiscoverAcceptsBoolean, TestTsChannelValueTypeRecorded, TestRunChannelValueTypeWire (+ assertion pins in the pipeline happy path and the null-wire test); client pytest (bool acceptance, value_type parse); FE unit (inspector Type row); e2e channel-types.spec.ts (skips without a loaded demo run — by design) | row added for code review round 1 gap G-1; capture is PROPOSED pending Mark sign-off in the morning |
| REQ-env.dev | demonstration | TEST-env.dev.image — `docker build`; `docker run` (non-root, env-only config) passes the full smoke.py suite incl. static serving; local `go run` workflow; k8s/skaffold environment (`skaffold run` + port-forward :18090) | k8s/skaffold setup recorded in the slice review record |
| REQ-docs.contract | test + inspection | TEST-docs.contract.build — `docs/site` `yarn build` (broken links throw); `yarn sync-schema` regenerates the schema page from `schema.graphqls`; policy: `docs/site/docs/docs-policy.md` | the contract grows with each slice: run `yarn sync-schema` after any schema change |
| REQ-stream.model | test | TEST-stream.model — Go store: migration `00006` backfill `TestMigration00006BackfillsLegacyChannels` (pre-feature channels land in the implicit `''` stream, no re-hiving); store ts `TestStreamResolveAndList` (implicit-stream resolve is idempotent), `TestListStreamsHidesEmptyStreams`, `TestStreamSameBareNameDistinctStreams`, `TestStreamQualifiedCollisionFails` (the fully qualified `<stream>.<channel>` name is the unique identity); ingest pipeline `TestResolveStreamLabel`, `TestRunJobAdditiveEvolution` (new channels add without disturbing other streams'), `TestRunJobCrossStreamCollisionFailsBeforeLoad` (mixed labels fail loud, verbatim, before load); graph `TestRunStreams`, `TestRunChannelsStreamFilter`, `TestSeriesMissingStreamFailsLoud`; Python client unit (stream stamping: `test_msg_id_stringification_and_stream_stamp`, `test_dataframe_basic_and_stream_param`, `test_dataframe_msg_id_without_stream_fails_client_side`, `test_dataframe_stream_id_both_ways_conflict`) + env-gated integration (`tests/integration/test_streams.py`: runStreams lists implicit + labeled streams; same bare name across streams stays distinct; dotted channel qualifies under its stream; series carries stream + qualified name); the browser/Vitest surface is tracked under REQ-ts.browse-channels / REQ-ts.explore-page | realizes US-stream.hierarchy; REQ-stream.time-domains is a compat constraint honored by design (D9) — multiple timestamps stay unblocked, not implemented here; demo run: 50 streams × 20 channels; four review rounds closed — register `design/stream-hierarchy/review.md` |
| REQ-ts.ingest-paths | test + demonstration | TEST-ts.ingest.paths — ingest/upload_test.go (`TestUploadAccepted`, `TestUploadErrorPaths`, `TestUploadFilenameSanitized`, `TestUploadStagingFailureRollsBack`, `TestUploadDedupWhenFieldsFollowFile`); `server.TestUploadRouteMounted`; pipeline happy path; smoke_timeseries.py upload → COMPLETE; e2e RunInfo upload dialog (browser path) | client-library path covered by the `redata` package (REQ-ts.python-client): buffered session flushes → upload exercised by the `clients/python` suites; server/REST and browser upload paths covered here |
| REQ-ts.async-job | test | TEST-ts.jobs — ingest/pipeline_test.go (`TestRunJobHappyPath`, `TestRunJobSchemaMismatch`, `TestRunJobInsertFailureStillDropsStaging`, `TestRunJobExistingTableWithWidenedTimestampPasses`, `TestProcessJobMarksFailed`, `TestProcessJobRecoversFromPanic`, `TestProcessJobSkipsNonReceived`, `TestMarkFailedTruncates`, `TestTypesCompatible`); store ts `TestIngestJobLifecycle`, `TestIngestJobDelete`; graph `TestIngestJobsMapsEveryStatus`, `TestIngestJobUnknownIsNull`; smoke_timeseries.py job polling | — |
| REQ-ts.channel-metadata | test | TEST-ts.channels-meta — store ts `TestTsChannelUpsertAndList`, `TestTsChannelCascadeDelete`, `TestTsChannelUpsertUnknownRun`, `TestGetTsChannel`; `graph.TestRunChannelsListsAndErrors`; ingest/sanitize_test.go (`TestSanitizeColumn`, `TestSplitUnit`); smoke_timeseries.py runChannels (names, rowCount, tsMin/tsMax) | — |
| REQ-ts.table-per-run | test | TEST-ts.table-per-run — pipeline `TestRunJobExistingTableWithWidenedTimestampPasses` (append into an existing run table); store ts `TestTsChannelUpsertAndList` (channel-name reuse within a run) | multi-upload append covered at the pipeline unit level only; no live multi-upload check defined |
| REQ-ts.browse-channels | test | TEST-ts.browse — `graph.TestRunChannelsListsAndErrors`; store `TestTsChannelUpsertAndList`; smoke_timeseries.py runChannels; e2e timeseries.spec.ts tree tests (streams skeleton → lazy per-stream channels, qualified-path labels name+unit, filter, selection-never-plots) + Vitest `ChannelTree` (qualified-path trie with merged segments, stream boundaries, lazy per-stream load, keyboard/ARIA tree pattern) | — |
| REQ-ts.plot-query | test | TEST-ts.plot-query — series/series_test.go (`TestBuildSQLStructure`, `TestBuildSQLLiteralSafety`, `TestBucketSeconds`, `TestAssembleDenseGrid`, `TestAssembleMultipleChannelsInterleaved`, `TestAssembleRejectsBadRows`, `TestServiceQueryClampsBuckets`, `TestServiceQueryDedupsAndOrders`, `TestServiceQueryPropagatesReaderError`, `TestServiceQueryValidatesInput`); graph `TestSeriesResolverHappyPath`, `TestSeriesResolverPassesThroughInvalid`, `TestSeriesResolverUnconfigured`; handler `TestTimeseriesQueriesOverGraphQL`; smoke_timeseries.py exact bucket averages (UTC-pinned), gap nulls, unknown-channel rejection | — |
| REQ-ts.plot-resolution | test | TEST-ts.plot-resolution — series/series_test.go (ms bucket-width math replacing the 1 s-floor cases; SQL-text assertions for the min/avg/max envelope expression + the ms bucket term; `Assemble` ms-grid densification with min ≤ avg ≤ max and unchanged null-gap semantics); graph `TestSeriesResolver*` (envelope fields over GraphQL; clamps and error strings unchanged); handler `TestTimeseriesQueriesOverGraphQL` (additive fields); frontend Vitest (width→buckets derivation for live queries; snapshot-seed path keeps the stored count; envelope cell shape for dygraphs customBars); e2e request-capture (pixel-derived buckets on live queries; replay stores/replays the captured count) + live visual pass (the 5 kHz channel draws an envelope band; sub-second "Reload at this range" resolves below 1 s); smoke_timeseries.py (exact-avg assertions keep passing — `values` stays AVG — plus an envelope case: min ≤ avg ≤ max, raw extremes present in the envelope) | spike evidence 2026-12-08: Trino 484 `to_unixtime` fractional seconds + the ms bucket expression live-verified against the PF07 5 kHz table (10×100 ms buckets/s, 500 samples each; min/max spread ±0.6–1.0 g vs avg ≈ 0 — the envelope-vs-AVG case on real data) |
| REQ-ts.explore-page | test | TEST-ts.explore — Playwright `timeseries.spec.ts` (explore tests: tree lazy-load (streams skeleton, qualified-path labels)/filter/accident-guard, keyboard plot path, `+` run-selector + inspector adds, cross-run, drag drop path, confirm-removal flow (dialog lists the loss by name+unit; cancel keeps; confirm drops run + its rows in one commit; axe on the open dialog after the entry animation settles), series zoom (saturation suppression, zoom-out escape re-query) + row remove, splitter keyboard/drag/persistence, inspector collapse, add/remove failure recovery, axe WCAG 2.x AA) + `channel-tree.spec.ts` (5 tests on the multistream-imu/gps fixture pair — one run, two streams sharing a label prefix: merged-segment trie shape + boundary marks + D7 leaf labels, per-boundary lazy load, the WAI-ARIA tree keyboard pattern (single tab stop, arrows/Home/End/Enter), filter-forced loaded subtrees, axe at depth 4) + Vitest unit layer (`ChannelTree`, `TimeseriesPlot` (wheel pan + modifier-wheel zoom incl. deltaMode normalization, drag-select settle deferral, crosshair/readout + in-place-update reset, in-place series swap pins, envelope-collapse dots pins), `Explore` (scope/seed/removal page contracts incl. selection-clearing + focus restoration), `RunSelectorDialog`, `Splitter`, `ExploreInspector`, `UploadTelemetryDialog`, `TelemetrySection`, `timeseries` transforms); run on both the dev path (vite → proxy) and the production path (Go-served `dist`); rework batch 1: the toolbar (zoom group left — Zoom In / Zoom Out / Zoom to Fit / Refresh — Snapshot right, all riding ONE shared zoom path in `src/lib/zoom.ts`), the QuestaSim-derived hotkeys (f/F, i/I/+, o/O/-, c/C with input/dialog guards, riding the shared actions), the shortcuts quick guide (? button + ? key → non-modal popover mirroring the final gesture map), scrollbar-gutter stability, and added-row lens inheritance (a row added onto a zoomed stack opens at the settled lens; the lens survives the add) | — |
| REQ-ts.row-create | test | TEST-ts.row-create — Vitest `rowModel.test.ts` (a drag/keyboard set creates a row; a channel lives in exactly one row; move-on-redrop; row removal with no dead ends), `Explore.test.tsx` (Enter/inspector adds create a row; snapshot/deep-link seeding as a single row; empty state; seed-failure rollback), `RowStack.test.tsx`/`RowPanel.test.tsx` (row + legend rendering, loading/error states) + Playwright `timeseries.spec.ts` (Enter keyboard path, empty state, failed-add recovery), `row-stack.spec.ts` (drag onto empty plot space starts a row), `plot-link.spec.ts` (seeded session lands as one row; deep links); CDR-feedback rework: the drag preview — an in-flow reserved slot at the stack's end footprints the landing mid-gesture, the drop appends the row there (the e2e "the placeholder footprints the END-of-stack landing") | checks implemented (Vitest + Playwright); verification evidence freezes in the row-plot CDR addendum |
| REQ-ts.row-merge | test | TEST-ts.row-merge — Vitest `rowModel.test.ts` (drop onto legend column or plot area merges; over-cap merge rejects with a reason naming the cap and touches nothing), `Explore.test.tsx` (merge fan-out: the row is the query unit — one `series` query carrying the merged channels) + Playwright `row-stack.spec.ts` (drag onto an existing row merges — row count unchanged, legend gains the channel, exactly one new query carries both ids; ring highlight mid-gesture; a plotted channel MOVES on redrop) | checks implemented; the 20-channel cap rejection is unit-only (no 21+ fixture; the rejection's visibility is register TW-G1, pending at CDR); evidence freezes in the row-plot CDR addendum |
| REQ-ts.row-cursor | test | TEST-ts.row-cursor — Vitest `Explore.test.tsx` (two-row broadcast pin: a settled zoom on one row re-queries only the rows its per-row deadband triggers, and the visual lens lands on the non-triggering rows through setXWindow; cursor/expand state clears when the referenced row is removed), `rowModel.test.ts` (legend values at the cursor time keyed by channel id, null on empty buckets), `TimeseriesPlot.test.tsx` (hairline DOM, broadcast mechanics) + Playwright `row-stack.spec.ts` (hovering one row reads every legend + hairline; leaving clears; a triggered zoom and an escape zoom each re-query every row at the shared range; the axis strip follows) + live visual pass on the burst runs (register G-2's named checks: gridlines under the size-0 axis, stack-axis alignment post-settle); CDR-feedback rework: the dual cursor — the hovered row's hairline tracks the raw pointer while the others floor a distinctly colored second cursor in time to their own data (the e2e "dual cursor: the hovered row tracks the pointer..."); live gesture sync — the visual half rides per event (rAF-throttled interim broadcast), the re-query half stays at the settle ("a deep drag-zoom keeps the whole stack following"); the gesture map — wheel pans, Ctrl/Cmd+wheel zooms at the cursor, drag-select zooms a range, middle-drag pans ("middle-drag pans a row; the stack follows and a pan past the committed range re-queries"); the settle debounce guards wheel gestures only — drag/pan releases settle at once, drag-select reading one frame past uPlot's mouseup commit (the regression fix); the run navigator below the axis — full-run strip, brush = current window riding the shared zoom path, compact UTC edge chips, hidden on an empty stack ("the run navigator brush pans the window..."); the time axis insets to the data region so labels sit on their gridlines | checks implemented except the live visual pass (scheduled in verification); evidence freezes in the row-plot CDR addendum |
| REQ-ts.row-expand | test | TEST-ts.row-expand — Vitest `RowStack.test.tsx`/`Explore.test.tsx` (expand fills the plot area, others collapse to header strips; restore; resolved-expanded guards on reorder/removal) + Playwright `row-stack.spec.ts` (expand/restore journey — aria-expanded, strips carry expand + remove, canvases survive; axe WCAG scan passes in focus mode); rework note: the control cluster re-glyphed Windows-window-style (fold, focus, close) with full-screen focus glyphs — see REQ-ts.row-view; focus mode itself unchanged | checks implemented; evidence freezes in the row-plot CDR addendum |
| REQ-ts.row-arrange | test | TEST-ts.row-arrange — Vitest `rowModel.test.ts` (`reorderRows` placement; the `Record<RowKind, …>` min-height map pins the numeric minimum) + `RowStack.test.tsx` (per-kind min-height, scroll-as-list, insertion line by drop half, 4 px threshold, button opt-out, focus-mode disable) + Playwright `row-stack.spec.ts` (dragging a legend above another reorders — insertion line, DOM order swaps, canvases survive the keyed move) | checks implemented; the keyboard-reorder clause (WCAG 2.5.7) is a recorded fast-follow (register G2, pending at CDR); evidence freezes in the row-plot CDR addendum |
| REQ-ts.row-view | test | TEST-ts.row-view — Vitest `rowModel.test.ts` (the fold flag is session-only view state; removal kills it; per-channel visibility + y-refit math), `RowStack.test.tsx` (fold-to-strip without entering focus; strips restore and reorder; merge-onto-folded restores; the fold survives focus cycles), `RowPanel.test.tsx` ("N of M channels" + expand-all while folded; dimmed entries; the Windows-ordered control cluster), `Explore.test.tsx` (the cluster's actions ride the row model) + Playwright: browser coverage rides the existing row journeys + the axe scans (the fold/toggle interactions are unit-covered; the navigator's e2e journey is tracked under TEST-ts.row-cursor) | checks implemented (rework batch 2: +20 unit — items 17-19); evidence freezes in the row-plot CDR re-presentation |
| REQ-ts.row-query | test | TEST-ts.row-query — Vitest `Explore.test.tsx` (bucket count from each row's rendered pixel width under the existing density caps — per-row counts asserted; capture cites the single committed count when rows agree, else the flat-set rule) + Playwright `row-stack.spec.ts` (two rows query as one series request each — channels partitioned, no flat-set query rides the wire, every operation name pre-existing) + `timeseries.spec.ts` (pixel-derived counts; snapshot replay freezes the stored count) | checks implemented; server contract unchanged — no Go tests added; evidence freezes in the row-plot CDR addendum |
| REQ-ts.row-types | inspection + test | TEST-ts.row-types — inspection at review (rounds 1–2: RowStack dispatches row rendering by kind; the numeric path is the only dispatch target) + Vitest `rowModel.test.ts` (the model carries `kind: 'numeric'`; the `Record<RowKind, …>` map is what forces a future kind to declare its own minimum — the type-level seam pin) | checks implemented (inspection + type-level pin); runtime dispatch for future kinds arrives with those kinds; evidence freezes in the row-plot CDR addendum |
| REQ-ts.runinfo-telemetry | test | TEST-ts.runinfo-telemetry — Playwright timeseries.spec.ts RunInfo tests (upload dialog focus/native validation/in-dialog error keeps file; fixture upload → job settles into the Ingested column → "Explore channels" header jump lands on the run's channels in the tree; FAILED job shows the destructive strip with the server's verbatim error + retry note, and the explore jump stays always-available) + Vitest `UploadTelemetryDialog` unit tests | — |
| REQ-ts.seaweedfs | test + demonstration | TEST-ts.seaweedfs — compose stack (SeaweedFS :8333 + Trino + Iceberg) exercised live by smoke_timeseries.py; ingest/s3_test.go `TestEnsureBucketsIdempotent` (gated on `REDATA_TEST_S3_*`); k8s/skaffold stack (`skaffold run`, namespace `redata`) — run the full ingest pipeline in-cluster (upload → COMPLETE → channels → bucketed series) | — |
| REQ-ts.message-dedup | test | Go unit (MERGE SQL builder, pre-check SQL, count math, reserved-name discovery exclusion + collision rejection, per-run serialization scheduler); store/handler (migration `00005`, `deduplicatedRows` resolver; lifecycle: initial-NULL → steady-state dedup → ALTER adoption → type-mismatch/adoption-failure paths); client-side live-stack integration (env-gated, `clients/python/tests/integration`): overlapping differently-chunked uploads → each (stream_id, msg_id) pair exactly once + counts reported; same msg_id under different streams → both ingest (per-stream uniqueness); NULL-msg rows always ingested; intra-chunk dup pairs → FAILED verbatim; msg_id without stream_id → FAILED verbatim; no-msg_id plain-INSERT regression | checks implemented for US-ts.redundant-upload; four review rounds closed — register `design/python-client/review.md`; ALTER adoption + concurrent same-run serialization covered by the Go tests + the recorded manual live runs (register R2-G-1); mechanism spike-verified 2026-12-07 (design doc spikes table); release-time benchmark: dedup under a redundant re-upload at campaign scale |
| REQ-ts.python-client | test | pytest (`clients/python`) — unit (mocked HTTP; 69 tests): session flush thresholds (rows/interval), fixed `chunk_id` retry (same id re-sent; 200 = success), blocking backpressure, close/flush retry-until-success, `upload_file`/`upload_dataframe` → job handle, `wait()` COMPLETE/FAILED/timeout/SchemaMismatch, query-API parsing (runs/channels/series + `.to_pandas()`), `msg_id` pass-through + stringification (Python + numpy ints; float/bool rejected), typed error taxonomy, D8 stream stamping + `run_streams`/`streams()` surface; integration (env-gated `REDATA_TEST_SERVER_URL`, skips cleanly when unset; 12 tests): push → COMPLETE → queryable, redundant upload → `deduplicated_rows`, overlapping differently-chunked uploads, per-stream uniqueness, NULL-msg always ingests, plain-upload regression, both server pre-check failure paths, D8 streams (`test_streams.py`: listing, same-bare-name distinctness, dotted qualification, series stream identity) | checks implemented for US-ts.client-push / -upload / -query / -redundant-upload (+ US-stream.hierarchy client half, D8 `5606193`); four review rounds closed — register `design/python-client/review.md`; scope agreed 2026-12-07; release-time benchmark (`benchmarks/stress_test.py`): the client end to end at campaign scale |
| REQ-ts.idempotent-chunk | test | TEST-ts.chunk-dedup — store ts `TestIngestJobChunkDedup`, `TestIngestJobChunkReviveAfterFailure`; upload `TestUploadEarlyChunkDedup`, `TestUploadDedupWhenFieldsFollowFile`; smoke_timeseries.py dedup resubmit → 200 + existing job | — |
| REQ-ts.plot-link | test | TEST-ts.plot-link — Go store tests (snapshot lifecycle; snapshot **fully immutable — no update path exists** (rename removed, round 6); zoom round-trip + sub-second timestamp echo; code-collision retry), graph resolver tests (create: happy path, unknown channel id → error naming the ids, empty ids, channel cap, range validation, zoom both-or-neither; plotSnapshot: unknown code → null), handler-over-GraphQL; smoke_timeseries.py round-trip (create → plotSnapshot metadata equality → delete run → definition still returned while the `series` query rejects the missing ids — the loud-failure proof); e2e baseline round-trip (one-click Snapshot → clipboard + capture popover → open in a fresh context → request capture asserts the `series` query carries the captured channelIds/from/to/buckets → the seeded row's legend shows the frozen labels; **zoom capture**: zoom into a window first → the mutation carries the queried range as from/to AND the visible window as zoomFrom/zoomTo; capture navigates nowhere and re-queries nothing (URL + request count unchanged — non-mutating, repeatable); the recipient's seeded view opens zoomed to the frozen window and Reset zoom returns to the queried range; **freedom check**: add/remove from the seeded session with the snapshot row verified untouched server-side; **branch check**: re-capture from the modified session → new code, baseline unchanged; **resize reflow**: viewport resize → the plot canvas reflows (round-6 defect regression)); unknown code → normal Explore + notice; deleted-source callout + usable workspace; axe scans (snapshot mode + not-found notice) | checks implemented (Go/Vitest/Playwright/smoke); frozen evidence in `design/plot-link/cdr.md` (2026-12-06) |
| REQ-ts.explore-deeplink | test | e2e: RunInfo "Explore channels" header jump → `/explore?run=<id>` → that run auto-expands in the tree (channels lazy-load; nothing auto-plotted); unknown run id ignored without an error state; Vitest: param-parse + auto-expand-once effect | checks implemented (`plot-link.spec.ts` deep-link spec; Explore Vitests); frozen evidence in `design/plot-link/cdr.md` |
| REQ-artifact.manage | test (planned) | Go handler tests (upload/list/download, size caps) + e2e upload → download round-trip | requirement planned; check detailed at design time |
| REQ-review.status | test | realized by the reviews slice: the Run info Reviews section lists a run's reviews grouped by status with verdicts, deep-linking to the board (rows below carry the checks) | the placeholder row is realized by REQ-review.run-section + the board; see the four rows below |
| REQ-review.model | test | Go unit (`graph/reviews.go`: the D3 aggregate table-tested per branch, precedence chains, unknown-status rejection; derived-verifications grouping and first-appearance ordering), store integration (migration 00016 natural-key UNIQUE incl. the quoted `check` column; params jsonb semantic-equality collisions; first-write-wins; identical-timestamp tie-break pinned as the derivation contract), graph resolver tests (lifecycle mutations, query shapes, schema_version pass-through) | the vocabulary is absorbed from pyreviewer's model verbatim; PENDING never crosses the wire (recorded forced choice) |
| REQ-review.report | test | client pytest (`clients/python`: create_review / record_check / finish over the GraphQL contract; `redata.review_sink` adapter — guarded ImportError both directions (`_Sink is None` without pyreviewer, ABC lineage with it), duck-typed dispatch over synthetic events, duplicate review_started dedup, v0.4.0 surface) | pyreviewer-side sink stays a fast-follow in that repo; the client is independent of pyreviewer (Mark's constraint) |
| REQ-review.board | test | Vitest (`ReviewBoard`: grouping by run, selection incl. deep-link, polling interval start/stop/cleanup, auto-select per US-review.board after the CR-r1-1 fix) + e2e (`e2e/reviews.spec.ts`: column-1 grouping, verification selection updating column 3, check expansion showing the message, deep-link selection of a finished review, the 15s polling window pin, anonymous wall on /reviews, axe scans on board and detail) | the polling window is honest by construction: with polling broken nothing else refetches a headless page and the pin asserts column 3 |
| REQ-review.run-section | test | Vitest (Run info Reviews section: grouping running / complete-pass / complete-fail / complete-incomplete, fetch on mount) + e2e (section renders for a seeded run, row deep-links to /reviews?review=<id> with that review selected, axe clean) | lists ALL of a run's reviews per the unbuilt limiter — open question Q4 pending Mark |
| REQ-automation.webhooks | test (planned) | handler tests (event → delivery, retry semantics) + integration against a sink | requirement planned; check detailed at design time |
| REQ-automation.turnkey-jobs | test (planned) | integration: job lifecycle against a k8s test namespace | requirement planned; check detailed at design time |
| REQ-ts.derived-channel | test (planned) | pipeline/series tests (derived data through the same surface) + e2e plot of a derived channel | requirement planned; check detailed at design time |
| REQ-ts.channel-stats | test | TEST-ts.channel-stats — internal/stats/stats_test.go (sample SQL: `TestBuildSQLWindows`, `TestBuildSQLZeroSpan`; parse: `TestParseTrinoTimestamp`, `TestParseRows`; estimates: `TestDeltaStats`, `TestQuantizationStepKnownGrid`, `TestQuantizationStepSparseLevels`, `TestQuantizationStepContinuousIsNull`, `TestQuantizationStepTooFewUniques`; cache lifecycle: `TestEnsureComputesAndCaches`, `TestEnsureStaleKeyRecomputes`, `TestEnsureCoalescesConcurrentReaders`, `TestEnsureErrors`; edge cases: `TestEnsureSingleSample`, `TestEnsureZeroSpanCollidingTimestamps`, `TestEnsureNoTimeRangeIsNull`, `TestEnsureDropoutRate`); store integration `TestTsChannelUpdateStats` (migration 00007 columns; re-ingest accumulates row_count/ts_max but leaves the cache key — the mismatch is the staleness signal; persisting nulls clears); graph/handler `TestRunChannelStatsAndBoundsOverGraphQL` (the four fields + six-digit bounds over GraphQL), `TestRunChannelStatsNilService` (metadata-only server → nulls, never failures), `TestRunChannelStatsResolverError` (engine failure → generic internal error, detail logged); live synthetic-channel verification (1 kHz grid + known-step comb) — evidence frozen in the slice CDR | the GraphQL surface is what this slice ships; the planned "stats visible in the channel tree/inspector" e2e belongs to the plot-UX consumer slice (REQ-ts.channel-stats' stated purpose is feeding the gap rule + step rendering there); null means "not computed or unsupported", never a guess |
| REQ-data.us-precision | test | TEST-data.us-precision — client pytest (`test_epoch_us_naive_is_utc_and_aware_converts`, `test_epoch_us_known_values`, `test_epoch_us_preserves_every_microsecond`, `test_epoch_us_pre_1970_is_negative`, `test_epoch_us_past_2038_stays_exact`, `test_build_chunk_round_trips_microseconds`, `test_dataframe_preserves_microseconds`, `test_series_parses_timestamps_us`, `test_series_to_pandas_prefers_the_us_axis`; graceful absent-field degradation in `test_series_multi_channel_shared_grid` + misaligned-`timestampsUs` rejection); ingest DDL lockstep (pipeline_test.go timestamp(6) staging + run-table DDL; `deploy/trino/catalog/staging.properties` `hive.timestamp-precision=MICROSECONDS` — the pair, verified in both directions on Trino 484 in the spike); series (`TestBucketMicroseconds`, `TestAssembleMicrosecondGrid`, integer-µs anchoring); bounds rendering (handler `TestRunChannelStatsAndBoundsOverGraphQL` six-digit fixed layout; `TestPlotSnapshotsSubSecondTimestamps` ms replay-boundary echo unchanged; store `TestSnapshotChannelWireRoundTrip` + `TestUnmarshalSnapshotChannelsLegacyBounds`); e2e sub-second zoom (existing timeseries.spec.ts suite, unchanged); live µs-ingest + `timestampsUs` exactness + sub-ms buckets — evidence frozen in the slice CDR | additive wire: `timestamps` (epoch seconds) unchanged, `timestampsUs` joins it; legacy runs keep the ms floor for already-ingested data — new µs ingests into legacy tables preserve µs (D1 deviation, design.md appendix) |
| REQ-data.ns-precision | test (planned) | pending the shape decision (consumer path); candidate: ns round-trip ingest→query for opted-in channels, ticks/v3 storage assertions, ns-exact wire-field tests | requirement planned; check detailed at design time |
| REQ-auth.rbac | test (planned) | authorization tests per action class (global admin; system admin/writer/reviewer/viewer; device approval org-wide for device admins + per-system for system admins) + e2e role flows | requirement planned; action→role mapping + the global admin's full per-system authority TBC at design time; device-approval routing decided |
| REQ-auth.sso | test (planned) | OIDC flow against the Keycloak test provider (in skaffold) + e2e login journey | requirement planned; OIDC-only + Keycloak decided |
| REQ-auth.service-identities | test (planned) | enrollment-flow tests (registration token → request → approve/auto-approve + system assignment at approval) incl. offline retry interacting with chunk-id idempotency | requirement planned; enrollment model, approval routing, and assignment timing decided; assignment-capture mechanics + post-approval credential mechanics TBC |
| REQ-auth.enforcement | test (planned) | dev-open vs. prod-enforce config tests; client migration harness | requirement planned; sequence decided (auth-aware client v1 first) |
| REQ-security.audit-log | test (planned) | audit-write tests per mutation class + authorization tests on read access | requirement planned; event scope/retention TBC at design time |
| REQ-admin.dashboard | test (planned) | e2e: approval + audit + settings journeys behind the admin role; axe scan of the dashboard | requirement planned; server-wide-settings occupant decided; settings boundary (file vs. DB) TBC at design time |

### Interface

| Requirement | Method | Test(s) / check | Notes / prerequisites |
| ----------- | ------ | --------------- | --------------------- |
| REQ-api.graphql | test | TEST-api.graphql — handler lifecycle + error tests; smoke.py; generated docs page matches `schema.graphqls` (sync script) | — |
| REQ-db.schema | test | TEST-db.schema — integration tests apply goose migrations on a real postgres:14 and exercise every table/constraint (unique, FK, cascade) | — |
| REQ-config.file-env | test | TEST-config.file-env — config_test.go (`TestLoadParsesFile`, `TestLoadEnvOverridesFile`, `TestLoadAppliesDefaults`, `TestLoadInvalidYAML`, `TestLoadMissingFile`, `TestLoadValidation`, `TestLoadRejectsBadPortEnv`, `TestDSN`, `TestLoadUsesRedataConfigEnv`, `TestLoadWithoutDefaultFile*`) | — |
| REQ-api.http | test | TEST-api.http — server_test.go (`TestRoutesGraphQLAndPlayground`, `TestStaticServingWithSPAFallback`, `TestSPAFallbackPicksUpIndexChanged`, `TestPathTraversalFallsBackInsideStaticDir`, `TestStaticWithoutIndexServesFilesOnly`, `TestPlaygroundFallbackWithoutStaticDir`, `TestUploadRouteMounted`, `TestDocsServedAtDocsPrefix`, `TestDocsBarePrefixRedirects`, `TestDocsUnmountedWithoutDir`, `TestDocsPathTraversalStaysInsideMount`); smoke static checks | — |
| REQ-api.graphql-timeseries | test | TEST-api.graphql-timeseries — graph `TestTimeseriesQueriesOverGraphQL` (handler), `TestRunChannelsListsAndErrors`, `TestIngestJobsMapsEveryStatus`, `TestIngestJobUnknownIsNull`, `TestSeriesResolver*`, `TestInternalErrorsDoNotLeak` | — |
| REQ-api.upload | test | TEST-api.upload — ingest/upload_test.go (`TestUploadAccepted`, `TestUploadErrorPaths`, `TestUploadEarlyChunkDedup`, `TestUploadDedupWhenFieldsFollowFile`, `TestUploadFilenameSanitized`, `TestUploadStagingFailureRollsBack`, `TestUnavailableHandler`, `TestSafeFilename`); `server.TestUploadRouteMounted`; smoke_timeseries.py 202 + error paths | — |
| REQ-db.migration-ts | test | TEST-db.migration-ts — store/ts_integration_test.go (9 tests) apply migration 00002 on a real postgres and exercise chunk_id UNIQUE, session_id, cascade | — |
| REQ-engine.trino | test + demonstration | TEST-engine.trino — trino `TestBuildDSN`; pipeline tests (fake SQL exec); live: compose Trino + Iceberg exercised by smoke_timeseries.py (schema discovery, warehouse loads, series queries) | unit level uses fakes; the integration evidence is the live stack (compose or k8s) |
| REQ-storage.s3 | test | TEST-storage.s3 — s3_test.go `TestEnsureBucketsIdempotent`, `TestSplitEndpoint` (gated on `REDATA_TEST_S3_*` against SeaweedFS); live: staging + warehouse buckets exercised by smoke | gated test requires the SeaweedFS env; without it the check is skipped |
| REQ-data.parquet | test | TEST-data.parquet — ingest/parquet_test.go (9 tests: wide discovery, time-column detection + override, not-first column, second timestamp rejected, non-numeric rejected, sanitize collision, single column, not-Parquet, no timestamp column) | — |
| REQ-db.migration-snapshots | test | migrations 00003 + 00004 apply on a real postgres (store integration-test convention, as TEST-db.migration-ts); the no-cascade deletion-resistance behavior is verified under TEST-ts.plot-link | checks implemented (store integration suite; `TestPlotSnapshotZoomRoundTrip` proves 00004; smoke proves deletion-resistance live); frozen evidence in `design/plot-link/cdr.md` |
| REQ-api.graphql-snapshots | test | handler-over-GraphQL create/get tests (under TEST-ts.plot-link); docs-site schema page regenerates via `yarn sync-schema` after the schema delta | checks implemented (handler tests incl. zoom + sub-second echo); schema page regenerated; frozen evidence in `design/plot-link/cdr.md` |

### Non-functional

| Requirement | Method | Test(s) / check | Notes / prerequisites |
| ----------- | ------ | --------------- | --------------------- |
| REQ-security.no-auth | demonstration | smoke suites run unauthenticated by design | holds until the auth slice lands (REQ-auth.* planned); after it, the smoke suites run with test credentials |
| REQ-repo.conventions | inspection | every commit passes gitlint (types/body) + pre-commit hooks (local enforcement) | — |
| REQ-startup.fail-fast | test + inspection | config validation tests (`TestLoadValidation`, `TestLoadRejectsBadPortEnv`, `TestValidateTimeseries`, `TestLoadInvalidYAML`); store.Open error paths wrapped → `cmd` exits non-zero; missing-DB startup observed failing fast during smoke debugging | DB-down *mid-flight* is inspection-only (its error mapping is unit-tested); no automated check |
| REQ-testing.no-docker | test | `go test ./...` run repeatedly with integration tests skipped (no `REDATA_TEST_POSTGRES_URL`) | — |
| REQ-perf.bounded-memory | inspection + analysis | streaming upload (temp-file spool under the cap), ranged Parquet footer reads; `ingest.max_upload_bytes` cap (default 8 GiB) | no multi-GB fixture run; bounded memory is by construction (code review) |
| REQ-scale.100m | analysis + demonstration | 1M rows/INSERT ≈1.3s dev-verified; plot queries return ≤ requested buckets/series (series tests + smoke); 100M is extrapolation | ≥100M out of scope; the 1M point is the extrapolation anchor; a larger fixture run is a tracked follow-up |
| REQ-data.ms-precision | test | parquet tests + pipeline `timestamp(3)` staging + series ms bucketing; smoke exact averages at ms precision | — |
| REQ-ingest.worker-pool | test | pipeline `TestServicePoolProcessesJobs`; store ts `TestMarkInterruptedJobs` (restart → interrupted jobs FAILED); config `TestTimeseriesDefaults`, `TestValidateTimeseries` (workers) | — |
| REQ-arch.config-agnostic | inspection | schema + client API surface contain no source-of-truth entity; external truth is an opaque input | constraint on planned work; verified by inspection at each slice's CDR |

## Per-test detail

Scripted/manual checks that are not unit tests:

| Test | Requirement | Input / procedure | Expected result |
| ---- | ----------- | ----------------- | --------------- |
| smoke.py (24 checks) | REQ-runs.*, REQ-props.manage, REQ-systems.minimal, REQ-api.http, REQ-security.no-auth | start server (container or local); `python3 scripts/smoke.py` against it | all 24 checks pass (createRun → property CRUD → systems → list/clamp → delete cascade; runs unauthenticated) |
| smoke_timeseries.py | REQ-ts.ingest-paths, REQ-ts.async-job, REQ-ts.channel-metadata, REQ-ts.plot-query, REQ-ts.idempotent-chunk | compose stack or local `go run` :18090 + 600-row fixture Parquet; `python3 scripts/smoke_timeseries.py` | create run → upload 202 → job COMPLETE (2 channels, timeColumn) → runChannels stats → exact bucket averages (thrust 60k+29.5; temp 24.5) → gap range all-null → unknown channel rejected → "ALL E2E CHECKS PASSED" |
| Frontend e2e — dev path | REQ-frontend.wired, REQ-ts.explore-page, REQ-ts.runinfo-telemetry | `bun run dev` (API proxied via `REDATA_DEV_PROXY`); `REDATA_E2E_BASE_URL=http://localhost:5173 bun run test:e2e` | every test passes; axe scans report zero violations; console-error watchers report none |
| Frontend e2e — production path | REQ-frontend.wired, REQ-ts.explore-page, REQ-ts.runinfo-telemetry | `bun run build`; serve `dist` from the Go server (or the skaffold k8s stack + `kubectl -n redata port-forward svc/redata 18090:8080`); `REDATA_E2E_BASE_URL=http://localhost:18090 bun run test:e2e` | same as the dev path — the built bundle, served single-origin, behaves identically |
| Vitest unit layer (frontend) | REQ-ts.explore-page, REQ-ts.runinfo-telemetry (component contracts) | `bun run test:unit` (jsdom; 351 tests: series transforms, ChannelTree, TimeseriesPlot, RowStack/RowPanel/rowModel, the run navigator, zoom math + actions, timeAxis, ShortcutGuide, Explore page, RunSelectorDialog, Splitter, ExploreInspector, UploadTelemetryDialog, TelemetrySection polling) | all tests pass; this layer complements — does not replace — the browser e2e. jsdom lacks click→submit activation, so dialog unit tests dispatch the form's submit event directly (the real button-click path is covered by e2e) |
| Pointer-drag plot path (frontend) | REQ-ts.explore-page | automated in timeseries.spec.ts through Playwright's real mouse pipeline (channel row → ≥4px drag → plot panel; the whole row is the drag surface — no grip button); asserts drop-target highlight (`data-dropping`) and the chip on drop | series plotted on drop over the panel; the drop-elsewhere negative case is not asserted (the select-never-plots accident guard covers the accidental-add class); documented in the slice CDR |
| Lint/format gates (frontend) | REQ-frontend.wired (tooling extension) | `bun run lint` (eslint: typescript-eslint, react-hooks, react-refresh, jsx-a11y) + `bun run format:check` (prettier) | 0 errors; the 2 upstream registry warnings (badge/button `*Variants` exports) are known and intentionally left as shipped; jsx-a11y suppressions for the canonical ARIA tree/splitter patterns are recorded in `eslint.config.js` |
| docs site build | REQ-docs.contract | `cd docs/site && yarn build` | build succeeds; broken internal links throw |
| sync-schema | REQ-docs.contract, REQ-api.graphql | `yarn sync-schema` (also prestart/prebuild) | `docs/site/docs/api/schema.md` matches `schema.graphqls` |
| axe WCAG 2.x AA scans | REQ-frontend.wired, REQ-ts.explore-page | automated in Playwright (home, search, run info + delete dialog; `/explore` idle + plotted states; RunInfo Telemetry) | zero violations |

## Verification records

Outcomes are not committed. Two places hold them:

- **Slice level (committed, frozen):** the slice's CDR
  (`docs/design/<feature>/cdr.md`) records the verification evidence as of
  its review day — that is the authoritative "this slice was verified"
  record, and review records survive frozen as of their review dates.
- **Release level (regenerated, not committed):** whenever a release is cut,
  execute every check in this plan against the release candidate — including
  the release-time benchmark (`clients/python/benchmarks/stress_test.py`) —
  and write the resulting report to `docs/verification-log.md` (gitignored).
  The report is a byproduct of the release run — regenerated each time, never
  hand-maintained, never committed.
