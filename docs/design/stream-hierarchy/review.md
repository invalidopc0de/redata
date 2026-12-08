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

## Gate

- [x] All blockers fixed (or user-approved deferrals recorded) — CR-1-1 closed, round-2 verified
- [x] All majors fixed, or deferred with rationale presented at CDR — CR-1-2/CR-1-3 closed, round-2 verified
- [x] All minors/nits dispositioned — rounds 1-3: CR-1-4/5/6/7, CR-2-1, CR-3-1/2/3 all closed (CR-1-5 verified round 3; the round-3 nits fixed in `a8345c8` + the docs commit)
- Escalated to user: none

**Server-half gate passed: 2026-12-07** (rounds 1-3). The half-2
frontend/client work (tree, RunInfo cleanup, client polish, e2e) rides its
own rounds before the CDR.
