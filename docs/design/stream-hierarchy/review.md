# Stream Hierarchy (stream-hierarchy) — Code Review Register

> Living during review rounds; freezes once the Phase 5 gate passes. The CDR
> cites this register.

Feature branch: `feature/stream-hierarchy` (base `f429b94` = develop) — reviewed
commit-by-commit in batches; see Rounds.
Reviewer: `coder` subagent (aptnet-ai/qwen4-35b-a3b) — independent, detection-only.
Reviewed against: design.md @ 2026-12-07 (PDR passed; D1–D7 incl. the two
same-day follow-ups), `docs/requirements.md` (REQ-stream.model,
REQ-stream.time-domains), `docs/user-stories.md` (US-stream.hierarchy).

## Rounds

| Round | Date | Diff | New findings (B/M/m/N) | Open at round end |
| ----- | ---- | ---- | ---------------------- | ----------------- |
| 1 | 2026-12-07 | `c30ccfc` — server core: migration 00006 + streams store + stream-aware ingest (staging-first, label resolution, qualification) + additive evolution + qualified-name catalog | 1/2/3/1 | all dispositioned same-day: blocker + both majors fixed in `473a40e`, minors/nit in `3913121`, test gaps in `50b5566`; closure re-verification rides round 2 |
| 2 | 2026-12-07 | `473a40e..50b5566` — the review-response batch, 3 commits: `473a40e` fix(ingest) pre-load catalog collision check (+ pipeline ordering test) · `3913121` fix(server) minors (empty-stream hiding, ts reservation, evolve surface) · `50b5566` chore(server) test-gap closure (backfill, length limits, cascade, mixed-NULL) — plus closure verification of CR-1-1/2/3/4/6/7 | 0/0/0/1 | every round-1 closure **verified** by the reviewer against committed code and live test runs; CR-2-1 (nit) fixed in `6f9246d`; three observations recorded (+ P-5). Next round covers D6 and beyond |
| 3 | 2026-12-07 | `97e07b2` — D6 GraphQL surface: `Stream` type + `runStreams(runId:)`, `RunChannel.{name, qualifiedName, stream}` stamped on both RunChannel paths, `runChannels(runId:, streamId:)` filter, resolver/handler tests, gqlgen + docs-site regen (+ `0c13141` register) — plus CR-1-5 closure verification | 0/0/0/3 | CR-1-5 **verified closed**; CR-3-1/2/3 (nits) fixed in `a8345c8` (tests) + the docs commit (mechanism reword); multi-stream GraphQL live-checked; **server-half gate complete** |
| 4 | 2026-12-08 | `02799f7..c6094ed` — the half-2 frontend: scoped Explore tree + run selector dialog + plot readout/wheel zoom (`02799f7`), UTC x-axis fix (`66ed23f`), demo-pass refinements D12 (`5ccc409`), design-pick record (`2965654`), collapsed-column shrink fix (`c6094ed`) | 0/2/3/4 | Verdict: **ship-with-fixes**. All nine dispositioned same-day in the fix batch (`ad1056b`) + the feature batch (`358eb1a`); Mark's post-review ask (scope removal also drops plotted channels, behind a confirm) folded into the CR-4-1 rework — see Notes. Closure verification rides round 5 |
| 5 | 2026-12-08 | `c6094ed..b7d495b` — the round-4 disposition batch: CR-4-1…9 fixes + the e2e suite repairs (`ad1056b`), the confirm-removal feature + D11 Amendment 2 (`358eb1a`), the run-selector height pin (`b7d495b`) — review unit: the three code commits (`f7e7e88`'s register/test-plan rows checked against reality) | 0/3/0/2 | Verdict: **ship-with-fixes** — all nine round-4 closures **verified** (committed code + green gates + live probes; the `b7d495b` fix re-measured exactly as claimed: 432/432/432 px, 6/6 real-click toggles, dy=0.0). Five new findings + one test gap, all dispositioned same-day: CR-5-1/2/3, the CR-5-4/5 pins, and G-1's confirm-flow e2e + busy pin in `eea4cd4`; the channel-tree e2e + multistream fixtures + shared-helpers extraction in `9967f60`. **Frontend-half gate: PASS** — see Gate |

Docs commits `36450fc` + `22c8524` (D7 row-count removal, RunInfo
"Ingested channels" removal) are design-record commits with no code — not
review rounds; both land with the half-2 frontend work.

## Findings

| ID | Round | Severity | Location | Finding | Refs | Disposition | Status |
| -- | ----- | -------- | -------- | ------- | ---- | ----------- | ------ |
| CR-1-1 | 1 | **blocker** | `internal/ingest/pipeline.go` (step 8 load → step 9 upsert), `internal/store/timeseries.go` (stream guard) | Cross-stream qualified-name collision rejected only *after* the file's rows commit to the shared Iceberg column: the upsert's stream guard is the first detector, but the MERGE/INSERT commit is not rolled back — the lake keeps one column holding two streams' rows, attributed to one channel, with the second stream a zero-channel entity. Also reachable via a plain file whose dotted channel name equals a labeled file's qualified name. | D2/D3, D13; US-stream.hierarchy AC4 | fixed in `473a40e`: `precheckCatalogCollisions` runs after qualification and before table evolution/row load — a qualified name already recorded under a different stream fails the job with no load; per-run serialization (D14) makes the check race-free; re-uploads of the same channel unaffected. Pipeline-level ordering test proves the colliding file's rows never commit | closed (closure rides round 2) |
| CR-1-2 | 1 | major | `pipeline.go` (`qualifyChannels` prefix check) | The "no qualified path is a dotted prefix of another" rule was enforced only within one file: `fc1.altitude` then `fc1.altitude.foo` (stream `fc1`) both succeed across files — exactly the leaf-and-group ambiguity ingest must reject; half-2's trie would inherit undefined nodes. | D3, D7; contract table | fixed in `473a40e`: the pre-load check rejects a dotted-prefix pair in either direction against the run's *existing* channels (the intra-file case stays `qualifyChannels`' job) | closed (closure rides round 2) |
| CR-1-3 | 1 | major | `pipeline.go` (per-file `byIceberg` guard); no catalog uniqueness on `iceberg_column` | Cross-file sanitize collisions map distinct qualified names onto one Iceberg column, silently (`fc1.a`+`b` vs `fc1.a-b`+`b` → both `fc1_a_b`; `...`+`altitude` vs plain `altitude` → both `altitude`). Both channels register, both claim one column; series queries for either return mixed data with no error. Dotted stream labels (new surface, encouraged by D3) open new routes into the pre-existing bare-name class. | D3 ("a distinct column per qualified channel"); P-1 | fixed in `473a40e`: the pre-load check rejects an Iceberg column already recorded under a different qualified name — closing the class for all *new* ingest collisions (the legacy-data residual is recorded under P-1) | closed (closure rides round 2) |
| CR-1-4 | 1 | minor | `pipeline.go` (ResolveStream before qualification), `internal/store/stream.go` (`ListStreams`) | Failed jobs leave orphan zero-channel streams (ResolveStream runs before qualify/evolve/load), and `ListStreams` lists them — the design says "a stream with no channels yet → not listed"; half-2's tree would show empty stream nodes after failed ingests. | D5 error path | fixed in `3913121`: `ListStreams` adds `HAVING count(c.channel_id) > 0`; the orphan row stays (harmless, cascade-deleted with the run) but is never listed; `TestListStreamsHidesEmptyStreams` pins it | closed |
| CR-1-5 | 1 | minor | `graph/` (schema/resolvers/convert) | D6 (GraphQL surface) absent from `c30ccfc`: `RunChannel.name` now carries the within-stream name, so on a multi-stream run two channels share one GraphQL `name` with no `qualifiedName`/`stream` to distinguish them; `ListStreams`/`ListTsChannelsByStream` unwired. Public API ambiguous for exactly the runs this slice enables — until D6 lands. | D6; half-1 sequencing | landed in `97e07b2`: `Stream` type + `runStreams(runId:)` (the design's sanctioned query form — the field form would re-fetch per parent selection; see CR-3-1), `RunChannel.{name, qualifiedName, stream}` stamped on both RunChannel-returning paths, `runChannels(runId:, streamId:)` filter; live-verified on the dev stack (backfilled legacy run + a multi-stream probe). **Round-3 verification: closure confirmed** — stamping complete, generated artifacts faithful, error conventions as documented | closed (round-3 verified) |
| CR-1-6 | 1 | minor (test gaps) | `postgres_integration_test.go`, `pipeline_test.go`, `ts_integration_test.go` | (a) 00006's backfill never exercised (goose runs against an empty DB); (b) no pipeline-level test of the collision ordering; (c) untested error paths: label >255 runes, qualified name >255; (d) cascade test asserts channels, not streams; (e) no test for mixed NULL/non-NULL `stream_id` rows. | design test strategy | (b) fixed in `473a40e` (ordering test); (a)(c)(d)(e) fixed in `50b5566`: scratch-database backfill test (v5 → seed → v6 → assert implicit stream, `qualified_name = name`, constraint swap, and the new model's bite), both length-limit paths, stream-cascade assertion, mixed-NULL resolution (nulls filtered by the staged read; a null means "no label", not "a second stream") | closed |
| CR-1-7 | 1 | nit | `pipeline.go` (`evolveRunTable` return, call site) | The widened-column map return is discarded at the only call site — dead API surface (the old `checkSchemaMatch` consumed such an input). | — | fixed in `3913121`: `evolveRunTable` returns only `error`; the internal merged map stays (compatibility check needs it) | closed |
| CR-2-1 | 2 | nit | `pipeline.go` (precheck prefix branches) / `pipeline_test.go` | The cross-file dotted-prefix check has two branches; the test pinned only "existing is a prefix of the new channel" — the reverse branch (the uploaded channel is the prefix of an existing one) was unpinned, so deleting it would pass the suite, while CR-1-2's disposition claims "both directions". | CR-1-2 | fixed in `6f9246d`: reverse subtest (seed the longer name, upload the shorter), pinning the "channel X is a dotted prefix of existing channel Y" branch | closed |
| CR-3-1 | 3 | nit | `design.md` D6 implementation note (repeated in this register's CR-1-5 disposition) | The note's mechanism claim was false: "gqlgen field resolvers don't receive the parent object". Verified against the gqlgen v0.17.64 source (`codegen/field.go:535-538`): object-field resolvers receive the parent (`obj *model.Run`) when the field is declared `resolver: true` in gqlgen.yml's `models:`; undeclared, modelgen makes the field model-backed (both halves confirmed empirically in a scratch copy). The query-form choice remains sound — the field form fires a `ListStreams` per parent on every selection that asks, with no client control — but the stated reason was wrong. | — | design.md note reworded with the verified mechanism and the real trade-off; the CR-1-5 disposition here aligned | closed |
| CR-3-2 | 3 | nit | `schema.resolvers.go` (series missing-stream branch) | The corruption branch was unpinned: mutation-tested (silent nil pass-through instead of fail-loud) it still passed `go test ./graph/` — it would serialize `stream: null` against `Stream!`. The runChannels twin was pinned; the series one wasn't. Same class as CR-2-1. The code itself was correct. | S-1 discipline | fixed in `a8345c8`: `TestSeriesMissingStreamFailsLoud` (a channel whose StreamID is absent from its run's stream list → internal error) | closed |
| CR-3-3 | 3 | nit | `graph/handler_test.go` | No wire-level coverage of the D6 surface: nothing exercised `runStreams`, the `streamId` arg, or the new fields over HTTP (resolver tests bypass gqlgen's arg marshaling/serialization). Mitigated: generated code verified byte-identical to a fresh regeneration, signatures match the generated interfaces, and the reviewer re-verified every wire case live. | test conventions | fixed in `a8345c8`: the handler test now covers runStreams (labels/counts/run stamping), the streamId filter, the new RunChannel fields, the series channel identity, and both new error paths | closed |
| CR-4-1 | 4 | major | `src/pages/Explore.tsx` (reactive `useEffect` on `[plotChannels]`) | Scope resurrection: D11's amendment made scope shrinkable (the run row's × / Delete), but the union effect re-added every plotted channel's run to scope on ANY later `plotChannels` commit — while a removed run's channels stayed plotted (the old semantics), removing a chip silently resurrected the run's tree row. | D11 amendment; US-stream.hierarchy | Fixed in `ad1056b`: the effect is gone; the union lives in `scopePlottedRuns`, called in the same batch as `setPlotChannels` on both snapshot-seed success paths — scope changes only at the explicit entry points (`?run=` seed, selector dialog, snapshot seed, removal). Page-level scope-removal tests added. **Reworked by Mark's post-review ask (`358eb1a`)**: removing a run now also drops its plotted channels behind a confirm dialog (D11 amendment 2), which closes the resurrection vector by construction — a removed run's channels no longer linger in `plotChannels` for any union to re-add from | closed (round-5 verification) |
| CR-4-2 | 4 | major | `e2e/timeseries.spec.ts`, `e2e/plot-link.spec.ts`, `e2e/run-management.spec.ts`, `src/components/ChannelTree.tsx` | Red browser suite. Reported mechanism: row-count tree locators (`/thrust \(lbf\) 600 rows/`) — the tree renders name+unit only (D7 / PDR follow-up). **The fix exposed six more stacked causes the report missed**: (a) the specs predate D11 scoping — a bare `/explore` starts EMPTY, so every "run rows are listed" expectation hung (the specs never added runs through the selector dialog; the unknown-code snapshot test too); (b) `#group-<runId>` locators stale — the slice's tree ids runs `#group-run-<runId>`; (c) the RunInfo specs assert the removed "Ingested channels" table, the row-based jobs list, the renamed/moved "Explore channels" jump, and the replaced "Set a property" card; (d) the drag test drives a "Drag thrust to plot" grip button that no longer exists — Mark's demo-pass nit made the whole channel row the drag surface; (e) the failed-remove half of the R-4 test asserts a rollback path the demo pass deleted — removal is pure client-side now (no re-query), so it cannot fail; (f) component-side: the empty-scope tree rendered its notice `<p>` INSIDE `role="tree"`, violating ARIA required-owned-elements (axe `aria-required-children`, caught by the snapshot-not-found AA test). `02799f7` touched no e2e file. | D7, D11, D12; test-plan REQ-ts.browse-channels / -explore-page / -runinfo-telemetry | Fixed in `ad1056b`: name+unit locators; a `scopeRuns` helper drives the real "+" dialog (search → dispatched click → "Add N runs"; see the click-race note below) and `gotoExplore` scopes the fixture runs (the deleted-source and unknown-code tests scope their own); group ids corrected; both RunInfo tests rewritten against the columns UI + header jump + explore-jump-lands-on-channels; the property flow through the Add-property dialog; the drag test rewritten as a row pointer-drag (4px threshold, `data-dropping` target→over, drop adds); the R-4 test's (b)/(c) rewritten to the client-side-removal contract (chip leaves under a query outage, zero series requests for the removal, stale error clears on last-channel removal); ChannelTree's empty states moved outside `role="tree"` (the role element stays mounted, empty, so locators are state-invariant). Suite re-run green against the dev stack (24/24 e2e green against the dev stack, 2026-12-08) | closed (re-run evidence) |
| CR-4-3 | 4 | minor | `src/components/ChannelTree.tsx` (models memo seeded `projectChildren` at depth 0) | aria-level off-by-one: the run row AND its direct children (groups/boundaries) rendered `aria-level="1"` — the treegrid level contract violated; the tests' doc comment acknowledged the divergence and pinned the as-rendered values "so a fix flips them deliberately". | WAI-ARIA tree pattern | Fixed in `ad1056b`: seeded at depth 1 (run=1, folders=2, boundaries=3, leaves=4); the pinned assertions flipped | closed |
| CR-4-4 | 4 | minor | `src/components/TimeseriesPlot.tsx` (creation effect) | Stale crosshair across graph recreations: dygraphs' `destroy()` never fires `deselect`, so a chip add/remove, series reload, or seeded-zoom commit left the hairline visible and the readout showing the previous graph's bucket — and the same-bucket dedup guard could swallow the new graph's first select. | D12 | Fixed in `ad1056b`: cleanup resets `lastSelRef` and hides the hairline (ref value captured locally for exhaustive-deps); setup resets the readout. Pinned by the CR-4-7 file's recreation test | closed |
| CR-4-5 | 4 | minor | `src/components/TelemetrySection.tsx` (collapsible job columns) | Dangling `aria-controls`: folding a column unmounted the jobs `<ul>`, so the toggle pointed `aria-controls` at nothing. | ARIA disclosure pattern | Fixed in `ad1056b`: the `<ul>` stays mounted with `hidden={!open}` — the pattern RunSelectorDialog's columns already used | closed |
| CR-4-6 | 4 | nit | `src/api/operations.ts` (:155-157 comment) | Stale comment: "the inspector/RunInfo reuse it" — RunInfo's "Ingested channels" consumer was removed by this slice (`22c8524`). | — | Fixed in `ad1056b`: reworded to the tree + inspector | closed |
| CR-4-7 | 4 | nit (test gap) | `src/components/TimeseriesPlot.test.tsx` (absent) | D12's wheel zoom had no unit coverage: deltaMode normalization, the exponential factor, the degenerate-span and extent clamps, reset-on-full-extent, `preventDefault`, and the crosshair contract were all unpinned. | test strategy | Fixed in `ad1056b`: new test file with a fake dygraphs (mirroring Explore.test.tsx's stub) — 6 tests pinning every clause above plus the CR-4-4 recreation reset | closed |
| CR-4-8 | 4 | nit | `src/components/RunSelectorDialog.tsx` (:223) | `aria-label="Runs by system"` on a bare `<div>` — a label without a role is dropped by some AT. | ARIA | Fixed in `ad1056b`: `role="group"` | closed |
| CR-4-9 | 4 | nit | `src/components/ChannelTree.tsx` (exported `nodeKey`, `TreeNodeRef`) | Non-component exports from a component file → react-refresh warning; the lint known-set grew from the two upstream shadcn files to three. | lint hygiene | Fixed in `ad1056b`: moved to `src/lib/treeKeys.ts`; the known-set is back to 2 | closed |
| CR-5-1 | 5 | minor | `src/pages/Explore.tsx` (`applyRunRemoval`) | The confirm-removal flow left a stale selection: `applyRunRemoval` cleared only `kind:'run'` selections, so a **channel** selection on the removed run survived — the inspector kept offering "Add to plot" for it, and clicking re-plotted a channel whose run had left the tree (reviewer live-verified, reachable in four clicks on both removal paths) — re-creating the exact run/plot split Amendment 2 exists to eliminate. | D11 Amendment 2; US-stream.hierarchy; CR-4-1 lineage | Fixed in `eea4cd4`: the clear covers both kinds (`sel.channel.runId === runId`); a page-level test pins the orphaned "Add to plot" disappearing with the run | closed |
| CR-5-2 | 5 | minor | `src/pages/Explore.tsx`, `src/components/ChannelTree.tsx` | Focus landed on `<body>` after a removal on **both** paths (live-verified): the × trigger and the run row unmount together, so Radix has nowhere to return focus to — Delete/Backspace is the design's named keyboard path, and at vehicle scale every removal ejected the user from the tree (Tab back past the Nav). | D11 (keyboard parity); WCAG 2.4.3 | Fixed in `eea4cd4`: the instant path (nothing plotted / Delete key) restores focus to the tree pane's filter input — an effect on the scoped-run list gated on focus ejection, with the input reached via a new `filterInputRef` prop on ChannelTree; the confirm path uses the dialog's `onCloseAutoFocus` (preventDefault + same target; cancel still restores to the still-mounted ×, Radix's behavior correct there). Two page-level tests pin both paths | closed |
| CR-5-3 | 5 | minor | `src/pages/Explore.tsx` (`confirmScopeRemoval`) | The only plot-operation path without the codebase's staleness/generation guard: the confirm dialog survives browser Back/Forward (inert doesn't block history; Explore renders the same component for `/explore` and `/explore/snapshot/:code`), so a seed landing underneath it could have the confirm filter a plot state the user never saw — stranded, unremovable chips until reload. The busy check also ran only at dialog-open, not at confirm. | CR-2-1/CR-3-2 precedent; D11 Amendment 2 | Fixed in `eea4cd4`: the dialog captures `snapshotGenRef` at open; the confirm drops (announce + close) if the generation changed, and re-checks the busy window at confirm time. The navigation interleaving itself stays a reviewer-verified manual-probe scenario | closed |
| CR-5-4 | 5 | nit | `src/components/TelemetrySection.test.tsx` | The CR-4-5 fix (the `<ul>` stays mounted with `hidden`) was unpinned: `listFor` used `queryByRole('list')`, which excludes hidden elements under **both** the old unmount and the new hidden-mount — reverting to `{open && <ul>}` kept the suite green. | CR-4-5; ARIA disclosure pattern | Fixed in `eea4cd4`: the collapsed-state test asserts the DOM contract directly (`#jobs-queued-list` still in the document with `hidden` + the toggle's `aria-controls` resolving to it) | closed |
| CR-5-5 | 5 | nit | `src/components/TimeseriesPlot.test.tsx` | The CR-4-7 disposition claimed the tests pinned "every clause" of the wheel handler, but `deltaMode === 2` (pages, ×480) was unpinned — deleting the mode-2 branch would pass the suite. | CR-4-7; D12 | Fixed in `eea4cd4`: one assertion pins `wheel(-1, 2)` == `wheel(-480, 0)` from the same start | closed |

### Pre-existing (recorded, not gated)

| ID | Finding | Disposition |
| -- | ------- | ----------- |
| P-1 | Cross-file Iceberg-column collision via bare names (`a.b` vs `a-b`): the old `checkSchemaMatch` also accepted an existing compatible column. CR-1-3 extends, not creates, this class. | The `473a40e` pre-load check closes the class for all *new* ingest collisions (bare-name or dotted). **Residual for CDR:** a legacy run could already hold two channels claiming one column (pre-slice ingests); migration 00006 deliberately does not retro-fix data. A future slice may add a catalog audit. |
| P-2 | A channel name sanitizing to `ts` collides with the fixed time column; the new code fails loud but `evolveRunTable`'s message is misleading (`column "ts" is timestamp(3) but this file provides double`); `qualifyChannels` checked reserved `msg_id`/`stream_id` but not `ts`. | fixed in `3913121` (cheap, strictly clearer): `qualifyChannels` rejects an identifier sanitizing to `ts` with the real reason; pinned by test |
| P-3 | `row_count` double-count on retry after a failure between partial registration and completion: the step-9 comment's guarantee holds only when the failure preceded *all* upserts; MERGE dedup does not reduce the added `schema.RowCount`. Identical ordering existed before this commit. | recorded — pre-existing ordering, untouched by this slice; CDR residual |
| P-4 | Plain-path re-upload after a partially committed load duplicates data. | recorded — already documented in `MarkInterruptedJobs`; pre-existing |
| P-5 | A job that committed its load but failed before the channel upsert leaves *no* catalog row, so a later file sanitizing to the same column passes the (empty-catalog) precheck and silently shares the column. Narrow window (Iceberg commit succeeded, Postgres upsert failed/crashed in between); a re-upload of the orphaned file afterwards fails loud, making the inconsistency visible. (Round-2 observation 3; P-3/P-4 family.) | recorded as a residual — the precheck closes every collision the catalog can see; this window predates the slice and self-reports on re-upload. The precheck cannot close it (the catalog is the only cross-file state). A future catalog audit would cover it alongside P-1's residual |

## Notes

- **Reviewer's verification environment (round 1):** `go build`, `go vet`,
  `go test ./internal/... ./graph/...` green; integration tests skipped (no
  `REDATA_TEST_POSTGRES_URL` in the review environment). Parent verified the
  integration suite against `redata-test-pg` (:55432) at `c30ccfc` and after
  every fix commit — the round-2 reviewer is given the URL and may run them.
- **Round-1 bottom line (reviewer):** the model, migration, and evolution
  mechanics are well-executed; the findings share one root cause — the
  per-file guards never consulted the run's existing catalog before rows
  commit. The fix introduces one catalog read per ingest (pre-load check),
  race-free under D14's per-run serialization.
- **Round-2 scope:** verify closures of CR-1-1/2/3/4/6/7 in `473a40e`,
  `3913121`, `50b5566`; review the three commits as a batch (the pre-load
  check's correctness, the backfill test's hermeticity, the minors); detect
  anything new. CR-1-5 stays open by design until D6 lands.
- **Round-2 verdict (reviewer):** the fix batch is **sound to build on**. All
  round-1 closures verified against committed code and live test runs — not the
  register's claims — and the pre-load check's semantics are complete for
  catalog-visible collisions, with no false-positive risk on legitimate
  re-uploads and race-freeness confirmed against D14's actual (queue-only)
  execution path. One nit (CR-2-1, fixed in `6f9246d`) and three observations.
- **Round-2 observations (recorded, not gated):**
  1. The cross-stream collision error doesn't name the stream that owns the
     existing channel (`TsChannel` carries only `StreamID`; naming it needs a
     lookup/join). Actionable as-is — polish only.
  2. The backfill test's fixed scratch-DB name is safe within a run (no
     `t.Parallel` in the package — verified) and crash-self-healing, but two
     concurrent test processes against one server would race. A derived suffix
     would harden it; deferred — the fixed name's crash self-healing is worth
     more than the rare concurrent-process case.
  3. The P-5 residual above (load committed, upsert failed → no catalog row).
- **Half-1 acceptance spike — PASSED 2026-12-07** (recorded in design.md's
  spike table): the reshaped benchmark (1 run × 50 streams × 20 channels,
  committed `12b1a36`) ran live on the dev stack — RESULT PASS, every check.
  One table evolved through 50 sequential ADD COLUMNs to 1003 columns; 50
  MERGE loads (50k rows) + a redundant re-upload deduplicating 1000/1000;
  catalog exact (1000 channels); series exact (streams 0/25/49). The
  same-bare-name probe (two streams sharing `altitude`/`velocity`) produced
  distinct qualified names, distinct Iceberg columns, exact distinct data;
  the live backfill verified alongside (53 pre-slice streams, zero NULLs).
  Job latency min/med/max 1.0/60.0/311.0 s with 2 workers (per-run
  serialization + widening cost) — recorded for the CDR.
- **Round-3 verdict (reviewer):** the D6 surface is **sound to build the
  half-2 frontend on**. CR-1-5 verified closed: exactly two
  RunChannel-returning paths exist and both stamp run + stream +
  qualifiedName; stream-map misses fail loud on both; both store methods
  are wired with the documented conventions; the gqlgen regeneration is
  byte-identical in a pristine copy (no hand-edits); the docs-site page
  matches `sync-schema.mjs` byte-for-byte; the frontend codegen output is
  correctly unchanged (operations untouched, schema change additive).
  Full suite green including integration; seven read-only live checks on
  the dev stack.
- **Round-3 mechanism verification (parent, independent of the reviewer):**
  gqlgen v0.17.64 `codegen/field.go:535-538` — non-root field resolvers
  receive `obj *<Model>`; `resolvergen` wires only fields declared
  `resolver: true` in gqlgen.yml's `models:` section, and without the
  declaration `modelgen` makes the field model-backed. Both halves were
  confirmed empirically in a scratch copy (the naive probe and the
  configured probe). The design note is reworded on that basis; the
  query-form choice stands on the cost trade-off, not the false mechanism.
- **Multi-stream GraphQL live-checked** (the reviewer's observation that
  the dev DB held no multi-stream run): a two-stream probe (fc1.gps1 /
  fc1.gps2 × altitude/velocity) — `runStreams` returned both labels with
  count 2 each; the per-stream `runChannels(streamId:)` filter returned
  only that stream's qualified channels with the stream label stamped;
  the probe run was deleted afterwards.
- **Round-3 observations recorded (not gated):** `fakeStreamStore`
  deliberately omits the real store's label-ordering/empty-hiding (both
  pinned by the store integration tests — sound division);
  `ListTsChannelsByStream`'s `ORDER BY name` is unpinned (not a wire
  contract; pre-existing class); `runStreams` paying GetRun's properties
  join is justified (`Stream.run.properties` is queryable); the
  `int32(ChannelCount)` cast is safe (Postgres `count(...)::int` is
  32-bit, gqlgen binds Int→Int32).
- Mark's two PDR follow-ups (no row count in the tree; drop RunInfo's
  "Ingested channels" table) are design-record commits `36450fc`/`22c8524`,
  implemented with the half-2 frontend work.

- **Round-4 verdict (reviewer):** the frontend half is **ship-with-fixes** — no
  blockers; the removal/capture/disclosure contracts were verified as pinned;
  the two majors are the scope-resurrection effect and the red browser suite.
- **Round-4 disposition (parent, 2026-12-08):** all nine fixed in the
  disposition batch. CR-4-2's mechanism was far broader than the report:
  fixing the row-count locators exposed six more stacked causes — the specs
  predate D11 scoping entirely (empty scope on bare `/explore`), the slice's
  tree changed the run group ids, the RunInfo/property flows moved, the drag
  test drives a grip button the demo pass deleted (the row is the drag
  surface), the failed-remove test asserts a rollback path the demo pass
  deleted (removal is client-side, no re-query), and the empty-scope tree
  violated axe `aria-required-children` (notice `<p>` inside `role="tree"` —
  the one component-side fix of the batch). `02799f7` touched no e2e file,
  so the whole browser suite had been silently red since the batch landed.
  The fix adds a `scopeRuns` helper (the real "+" dialog path), not locator
  surgery alone.
- **Observation from the CR-4-2 fix (potential component issue, not gated
  here):** in the run selector dialog, a REAL mouse click on a run checkbox
  sometimes does not toggle it — reproducible on the dev server for the
  checkbox that mounts fresh after a search-filter change (a reused row
  clicks fine), consistent with the row's `onFocus → preview` state update
  racing the click. Playwright's `check()` fails the same way ("clicking the
  checkbox did not change its state"); the spec helper therefore dispatches
  the click (React's synthetic-event path, no focus side effect) and asserts
  `toBeChecked`. Open question for round 5: dev-only (StrictMode double
  effects) or does it reproduce on a production build — if users can hit it,
  the dialog needs a fix (e.g. preview not re-rendering the run list).
  **Resolved 2026-12-08 (follow-up to `f7e7e88`): NOT dev-only — reproduced
  10/10 on the production bundle** (served from a fresh `vite build`; the
  dev server showed 6/10 at the same timing). Measured root cause, via
  geometry snapshots around the click: the checkbox physically moves between
  mousedown and mouseup because the dialog is translate-centered
  (`top-1/2 -translate-y-1/2`) and two things change its on-screen size —
  (a) a real reflow: with a short filtered list the old `max-h-72` list
  shrank to its content, so the preview panel (placeholder → loading →
  detail list, driven by the checkbox's `onFocus → preview`) could outgrow
  the left column and resize/re-center the dialog mid-click; and (b) the
  dialog's one-shot 100ms `zoom-in-95` entry animation — `getBoundingClientRect`
  includes the transform, so a click inside that window (only reachable by
  machine-speed scripts, not humans) tracks a moving target. The original
  "focus races the click / node replacement" hypothesis was wrong: the node
  is never replaced (`isConnected` stays true) and the re-render is innocent.
  **Fix:** the run list is a pinned `h-72` instead of `max-h-72` — the left
  column (~324px) now always out-tops the preview panel's worst case
  (~190px), so the dialog's layout height is provably constant across
  filter→preview (measured: 432/432/432 px) and nothing reflows on preview.
  Verified: real mouse clicks at human timing (250ms settle) toggle 6/6 on
  BOTH the production bundle and the dev server, with zero checkbox
  movement (`dy=0.0`); the sub-100ms machine-speed miss remains (entry
  animation) and is not user-reachable — reaction + mouse travel exceeds
  200ms. The `scopeRuns` helpers keep dispatching the click (coordinate-free,
  deterministic); their comments now record the measured cause. Side benefit:
  the dialog no longer collapses ~200px and re-centers when a filter narrows
  the list — rows stopped jumping under the cursor while typing. Residual
  (accepted): a run with ~15+ properties could still out-top the pinned left
  column and resize the dialog when its details land; pathological, and the
  growth then lands after the click window. The stacked (<sm) mobile layout
  still re-centers on preview — desktop-only bug report, no mobile e2e
  surface; noted for a future dialog-design pass.
- **Observation from the drag-test repair (not gated):** the channel row's
  flex layout packs caret-slot + icon + label + the `+`/check affordance to
  the left, so for short channel names the 24px `+` button sits near the
  row's horizontal middle. "Press anywhere on the row and it grabs" is
  therefore "anywhere except the ~24px affordance zone" (interactive
  children opt out — by design). The drag spec presses at 25% of the row
  width (the label). Round-5 may want to confirm the drag surface is large
  enough in practice, or push the affordance to the row's right edge
  (label `flex-1 min-w-0`) — a visual-design change, so not done here.
- **Mark's post-review ask (2026-12-08, after the demo pass):** removing a
  run from the explore scope also removes its plotted channels, behind a
  confirm dialog that lists exactly what the plot loses (a run with nothing
  plotted removes straight away). Recorded as D11 amendment 2; it reworks
  CR-4-1's fix and tests and closes the resurrection vector by construction.
- **D8 client half (`5606193`)** landed alongside round 4; parent-verified
  (69 unit tests + the 4 env-gated `test_streams.py` integration tests
  against the dev stack) — not part of the reviewer's round-4 diff.
- **Lint known-set:** back to the two upstream shadcn files (badge, button)
  after CR-4-9; no project-code warnings.

- **Reviewer's verification environment (round 5):** all five gates re-run
  green (151 vitest / `tsc -b --force` / eslint known-set / build / 24/24
  e2e at review time); live browser probes on the dev stack — empty-tree
  ARIA + axe, aria-levels on the bench probe run, the full confirm flow
  (Esc/Cancel/Confirm/Delete-key, inert, focus, announcements), the
  stale-selection edge, h-72 geometry at 1440×900 / 1024×600 / 375×667,
  real-click timing, drag-surface geometry, axe on all three dialogs
  (settled — mid-animation opacity blending reads as contrast violations;
  the new confirm-dialog scan waits the animation out for exactly this).
  Both recorded observations re-measured independently: the drag-surface
  text is exact (the `+` button's center sits at 51% of a short-name
  row's width; the spec's 25% press point resolves to the label), and the
  `b7d495b` fix measures exactly as claimed (432/432/432 px, 6/6
  real-click toggles at human timing, dy=0.0). The stacked-<sm preview
  residual and the 15+-properties residual stand as recorded.
- **Round-5 disposition batch:** CR-5-1/2/3 + both test pins + G-1's busy
  pin + G-1's confirm-flow e2e in `eea4cd4`; the channel-tree e2e
  (5 tests: merged-segment trie shape + boundary marks + D7 leaf labels,
  per-boundary lazy load, the WAI-ARIA tree keyboard pattern,
  filter-forced subtrees, axe at depth 4) + the multistream fixture pair
  + the shared-helpers extraction (uploadViaApi/jobState/
  uploadAndWaitComplete/scopeRuns → `helpers.ts`; the two specs that
  carried copies now import) in `9967f60`. The fixture pair surfaced two
  server-contract facts now recorded in the generator's comments: the
  reserved `stream_id` column must travel with `msg_id` (the dedup key is
  the pair — the job fails loud without it), and `msg_id` is a STRING
  column by contract. Suite after the batch: 156 vitest / 30/30 e2e.
- **Gate semantics note:** the reviewer's stated pass condition was "fix
  CR-5-1/2/3 (all local and cheap), disposition the nits and G-1, and the
  frontend half can pass" — met within the same batch. Round 5's own
  fixes are therefore verified by their pinning tests (page-level for
  CR-5-1/2, DOM-level for CR-5-4/5, e2e for G-1) plus the green gates
  rather than by a round 6; recorded here so the CDR can spot-check any
  of them.

## Gate

- [x] All blockers fixed (or user-approved deferrals recorded) — CR-1-1 closed, round-2 verified
- [x] All majors fixed, or deferred with rationale presented at CDR — CR-1-2/CR-1-3 closed, round-2 verified
- [x] All minors/nits dispositioned — rounds 1-3: CR-1-4/5/6/7, CR-2-1, CR-3-1/2/3 all closed (CR-1-5 verified round 3; the round-3 nits fixed in `a8345c8` + the docs commit)
- [x] Round 4 (frontend half): all nine findings dispositioned same-day (`ad1056b` + `358eb1a`) — **closures verified round 5** against committed code and a green suite run
- [x] Round 5: all five findings + G-1 dispositioned same-day (`eea4cd4`
  + `9967f60`); the reviewer's pass condition met — fixes land, nits +
  gap dispositioned, suite green (156 vitest / 30/30 e2e)
- Escalated to user: none

**Server-half gate passed: 2026-12-07** (rounds 1-3). The half-2
frontend/client work (tree, RunInfo cleanup, client polish, e2e) rides its
own rounds before the CDR.

**Frontend-half gate passed: 2026-12-08** (rounds 4-5). CDR carry-ins
recorded: the system-tier design question (tree surfacing the run's
system — asked twice, unanswered; considered-and-deferred), the D8
deferreds (`Series.values` keyed by bare channel name; `runChannels`
without the stream filter), the dialog's stacked-<sm re-center residual,
and the drag-surface affordance placement (visual-design follow-up).
