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
| 2 | — | `473a40e..50b5566` — the review-response batch (3 commits) + closure verification of CR-1-1/2/3/4/6/7 | — | — |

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
| CR-1-5 | 1 | minor | `graph/` (schema/resolvers/convert) | D6 (GraphQL surface) absent from `c30ccfc`: `RunChannel.name` now carries the within-stream name, so on a multi-stream run two channels share one GraphQL `name` with no `qualifiedName`/`stream` to distinguish them; `ListStreams`/`ListTsChannelsByStream` unwired. Public API ambiguous for exactly the runs this slice enables — until D6 lands. | D6; half-1 sequencing | sequencing confirmed: D6 is the next planned commit of half 1 (schema `Stream` type, `Run.streams`, `RunChannel.{stream,name,qualifiedName}`, `runChannels(runId:, streamId:)` + codegen + resolvers). Recorded here so the ambiguity window is a tracked work item, not an oversight | deferred to D6 (open until it lands) |
| CR-1-6 | 1 | minor (test gaps) | `postgres_integration_test.go`, `pipeline_test.go`, `ts_integration_test.go` | (a) 00006's backfill never exercised (goose runs against an empty DB); (b) no pipeline-level test of the collision ordering; (c) untested error paths: label >255 runes, qualified name >255; (d) cascade test asserts channels, not streams; (e) no test for mixed NULL/non-NULL `stream_id` rows. | design test strategy | (b) fixed in `473a40e` (ordering test); (a)(c)(d)(e) fixed in `50b5566`: scratch-database backfill test (v5 → seed → v6 → assert implicit stream, `qualified_name = name`, constraint swap, and the new model's bite), both length-limit paths, stream-cascade assertion, mixed-NULL resolution (nulls filtered by the staged read; a null means "no label", not "a second stream") | closed |
| CR-1-7 | 1 | nit | `pipeline.go` (`evolveRunTable` return, call site) | The widened-column map return is discarded at the only call site — dead API surface (the old `checkSchemaMatch` consumed such an input). | — | fixed in `3913121`: `evolveRunTable` returns only `error`; the internal merged map stays (compatibility check needs it) | closed |

### Pre-existing (recorded, not gated)

| ID | Finding | Disposition |
| -- | ------- | ----------- |
| P-1 | Cross-file Iceberg-column collision via bare names (`a.b` vs `a-b`): the old `checkSchemaMatch` also accepted an existing compatible column. CR-1-3 extends, not creates, this class. | The `473a40e` pre-load check closes the class for all *new* ingest collisions (bare-name or dotted). **Residual for CDR:** a legacy run could already hold two channels claiming one column (pre-slice ingests); migration 00006 deliberately does not retro-fix data. A future slice may add a catalog audit. |
| P-2 | A channel name sanitizing to `ts` collides with the fixed time column; the new code fails loud but `evolveRunTable`'s message is misleading (`column "ts" is timestamp(3) but this file provides double`); `qualifyChannels` checked reserved `msg_id`/`stream_id` but not `ts`. | fixed in `3913121` (cheap, strictly clearer): `qualifyChannels` rejects an identifier sanitizing to `ts` with the real reason; pinned by test |
| P-3 | `row_count` double-count on retry after a failure between partial registration and completion: the step-9 comment's guarantee holds only when the failure preceded *all* upserts; MERGE dedup does not reduce the added `schema.RowCount`. Identical ordering existed before this commit. | recorded — pre-existing ordering, untouched by this slice; CDR residual |
| P-4 | Plain-path re-upload after a partially committed load duplicates data. | recorded — already documented in `MarkInterruptedJobs`; pre-existing |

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
- Mark's two PDR follow-ups (no row count in the tree; drop RunInfo's
  "Ingested channels" table) are design-record commits `36450fc`/`22c8524`,
  implemented with the half-2 frontend work.

## Gate

- [ ] All blockers fixed (or user-approved deferrals recorded)
- [ ] All majors fixed, or deferred with rationale presented at CDR
- [ ] All minors/nits dispositioned
- Escalated to user: none
