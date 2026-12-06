# Timeseries Ingest & Visualization — Code Review Register

Feature branch: `feature/timeseries-ingest` (backend base `e541ddc`, frontend base
`2a7cd1d`). Reviewed **commit-by-commit going forward** (user directive 2026-12-06,
encoded in the software-development skill); round 1 is the whole-slice exception —
the slice was developed as one batch before the directive.

Reviewer: independent `coder` subagent (fresh context; dispatched with the
software-development Phase 5 template, then a convergence follow-up when the user
deprecated whole-slice reviews on duration grounds). Detection-only; the main
session dispositions and fixes.

Reviewed against: `design.md` (decisions D1–D12 + deviations 1–13),
`docs/requirements.md`, `docs/test-plan.md`, `docs/user-stories.md` (US-ts.*).

## Rounds

| Round | Date | Diff | New findings (B/M/m/N) | Open at round end |
| ----- | ---- | ---- | ---------------------- | ----------------- |
| 1 | 2026-12-05 → 06 | whole-slice: backend `e541ddc..` + frontend `2a7cd1d..` at dispatch (code unchanged between the feature commits `b49416f`/`15a606b` and the fix rounds) | 0/2/5/5 | 1 (R-8, deferred) |
| 2 | 2026-12-06 | closure verification of the fix diffs: `ec9ddb3` (series), `edd4229` (ingest), `ae0714f` (deploy pins), `efa9a1f` (frontend) | 0/0/0/1 (R2-1) | 0 (R2-1 fixed same day, `f2888f1`) |

Round 1 verdict: **request-changes (scoped)** — R-1/R-2 to be fixed or waived; no
blockers (no data loss/corruption in the sample store, no security hole on a
documented path, no crash found).

Round 2 verdict: **pass** — all 11 fixed findings verified closed with real
evidence (closure table below), R-8 deferral judged sound, new tests judged real
coverage. One new minor (R2-1, a concurrent-interleaving race the round-1 fixes
surfaced) was fixed at the root the same day rather than deferred.

## Findings

| ID | Round | Severity | Location | Finding (abridged) | Disposition | Status |
| -- | ----- | -------- | -------- | ------------------ | ----------- | ------ |
| R-1 | 1 | major | `internal/series/series.go` BuildSQL/Assemble | Decimal channels: `avg(decimal)` decodes as a string (vendored trino-go-client `stringDecoder`); Assemble rejects non-float64 → every decimal-channel plot 500s. Mixed-type UNION ALL branches may also fail Trino type resolution. | Fixed: value columns cast to double in BuildSQL (also unifies UNION ALL branch types; covers the int64 path). `TestServiceQueryCastsValues` added. Live-Trino decimal coercion not exercised (see Not-verified). | fixed `ec9ddb3` |
| R-2 | 1 | major | `internal/store/timeseries.go` UpsertTsChannel + pipeline ordering | Channel stats last-writer-wins per chunk — multi-chunk runs (the flagship store-and-forward workflow) showed only the last file's row_count/ts range in RunInfo and Explore's default window. Design text arguably sanctioned it. | Fixed: upsert accumulates (row_count COALESCE-sums; ts_min/ts_max LEAST/GREATEST-union, NULL-skipping), and channel registration moved AFTER the successful load — a failed job leaves no stats and a revived retry cannot double-count. Design doc flow updated. Integration test asserts accumulation against real Postgres. | fixed `edd4229` |
| R-3 | 1 | minor | upload dedup paths (early + late) | Chunk dedup global, not run-scoped: run A's chunkId submitted to run B short-circuited 200 with A's job — B's data silently dropped. | Fixed: `store.ErrChunkConflict` sentinel; both dedup paths compare RunID; handler maps to 409. Unit (handler) + integration (store) coverage added. | fixed `edd4229` |
| R-4 | 1 | minor | `src/pages/Explore.tsx` plot state | Failed add dead-ends (channel stuck in plotChannels, no chip, idempotency guard swallows retries); failed remove leaves a stale chip with a dead button. | Fixed: adds commit plot state only after the query succeeds (retryable on failure); removes stay optimistic with rollback. `loadSeries` grew onCommit/onFailure hooks. e2e `plot: failed add/remove recover — no dead ends` (route-stubbed failures). | fixed `efa9a1f` |
| R-5 | 1 | minor | series.go Assemble grid count | Whole-second truncation of `to` for the grid while SQL used full-precision literals → spurious "bucket outside grid" error on sub-second ranges (API-reachable only). | Fixed: grid computed at ms precision matching the literals. `TestAssembleSubSecondRange` (fails on old code). | fixed `ec9ddb3` |
| R-6 | 1 | minor | upload.go 500 paths | Raw internal error text on 500s (run check, job create, temp reopen) vs the GraphQL surface's log+generic discipline. 502 staging stays verbatim per design. | Fixed: logged + generic client messages; 502 unchanged. | fixed `edd4229` |
| R-7 | 1 | minor | upload.go multipart fields | Per-part cap (4 KiB) but unbounded part count/total — fields map grows without limit against REQ-perf.bounded-memory (absolute text). | Fixed: caps at 64 parts / 64 KiB total → 400; `TestUploadTooManyFields`. | fixed `edd4229` |
| R-8 | 1 | nit | schema.graphqls `RunChannel.run` / `IngestJob.run` | Non-null relation fields never populated — querying `.run` errors instead of returning data. Follows the slice-1 `RunProperty.run` precedent; frontend never queries it. | **Deferred**: consistency with the slice-1 precedent argues for fixing both surfaces together, not one; the GraphQL schema will grow anyway for streams/time-domains (REQ-stream.* direction) — batch the fix with that schema work. No client impact until then. User acceptance at CDR. | deferred |
| R-9 | 1 | nit | series.go bucket clamp | Out-of-range buckets reset to the default (1200) while design D5 + the schema comment say "clamped to 1..10000". | Fixed: clamp to bounds (schema is the client-facing contract; a client asking 50000 gets 10000, not 1200). Test updated to clamp semantics. | fixed `ec9ddb3` |
| R-10 | 1 | nit | varchar(255) vs parquet column names | >255-char column names fail the channel upsert with a raw Postgres "value too long" mid-job. | Fixed: discovery rejects over-long names with a clear message (rune-count, since the limit is characters); fixture-based test. | fixed `edd4229` |
| R-11 | 1 | nit | compose vs k8s image pins | Compose used `trinodb/trino:latest` (seaweedfs `latest` in both) while k8s pinned Trino 484 — fresh compose up could drift from the verified stack. | Fixed: compose pins trino:484; seaweedfs pins 4.56 in compose AND k8s (the version the cluster runs; Docker Hub tag verified to exist). | fixed `ae0714f` |
| R-12 | 1 | nit | `TelemetrySection.tsx` polling | Transient poll error emptied `jobsState.data` → inflight false → polling stopped with the error callout persisting; jobs keep settling server-side. | Fixed (triaged up to minor — it breaks the US-ts.jobs poll-until-settled contract on a network blip): polling falls back to the last successful read while a read errors; stops only when a good read says settled. `TelemetrySection.test.tsx` (3 tests, mocked useQuery + fake timers). | fixed `efa9a1f` |
| R2-1 | 2 | minor | `src/pages/Explore.tsx` plot operations | The R-4 remove-rollback restores `prevChannels` unconditionally → a failed re-query can clobber a newer committed op (remove A in flight → add C commits → rollback drops C). Re-deriving showed the same class on the add side: two rapid adds compute from stale `plotChannels`, the later commit drops the earlier channel. | Fixed at the root rather than patching the rollback: **one plot operation at a time** — add/remove/reloadAtRange decline while `seriesStatus === 'loading'` (with an announcement for assistive tech); the chip's remove button is disabled during a query (same busy = disabled + spinner affordance as Reload; disabled also leaves the tab order, so keyboard activation cannot race). The e2e zoom-re-query test surfaced the mid-query removal race live; the disabled affordance resolves it via Playwright actionability. | fixed `f2888f1` |

Severity ladder: blocker/major/minor/nit per the `code-review` skill. Counts:
round 1 — **0 blockers, 2 majors, 5 minors, 5 nits**; round 2 — **0/0/0/1**
(R2-1). Cumulative: 13 findings, 12 fixed, 1 deferred (R-8, pending CDR
acceptance).

## Gate

- [x] All blockers fixed — none found.
- [x] All majors fixed (R-1 `ec9ddb3`, R-2 `edd4229`); none deferred.
- [x] All minors fixed (R-3, R-4, R-5, R-6, R-7, R-12-triaged-up; R2-1 `f2888f1`).
- [x] All nits dispositioned: R-9, R-10, R-11 fixed; **R-8 deferred with
      rationale** (presented for acceptance at CDR; round-2 reviewer judged the
      deferral sound).
- [x] Round-2 closure verification: **pass** (below).
- Escalated to user: R-8 deferral + the no-auth-vs-"across the company" posture,
  both for CDR.

**Gate passed: round 2 verified closure of all 11 round-1 fixes.**

## Round-2 closure verification (2026-12-06)

Independent `coder` reviewer, closure-verification scope (two earlier dispatches
died on harness timeouts; the third ran with a timeboxed output contract).

Closure per finding (all verified against the fix commits + current code):

| ID | Verdict | Evidence (abridged) |
| ---- | ------- | ------------------- |
| R-1 | Closed | `series.go` casts `%s AS double` in every UNION branch; SQL-shape test. |
| R-2 | Closed | Cumulative upsert (COALESCE-sum + LEAST/GREATEST-union); registration physically after the INSERT; integration test asserts 10000+20000=30000 + ts-range union against real Postgres. |
| R-3 | Closed | `ErrChunkConflict` sentinel; RunID compared in both dedup paths; 409 mapped; unit + integration coverage. |
| R-4 | Closed | Adds commit only on success; removes optimistic + rollback; remove-last commits immediately; drag-drop delegates to `addChannel`. (One narrow race remained → R2-1.) |
| R-5 | Closed | Grid at ms precision matching literals; test fails on old code by construction. |
| R-6 | Closed | Logged + generic text on all three 500 paths; 502 verbatim unchanged. |
| R-7 | Closed | Caps 64 parts / 64 KiB enforced → 400. (Round-2 gap: byte cap untested → added.) |
| R-8 | Deferred | Schema unchanged; no client queries `.run`; deferral rationale stands (reviewer: sound). |
| R-9 | Closed | Clamps to 1 / MaxBuckets; test asserts both bounds. |
| R-10 | Closed | Rune-count check on the raw name; derived names verified never to exceed it. |
| R-11 | Closed | compose + k8s pins match (seaweedfs 4.56, trino 484). |
| R-12 | Closed | Last-good fallback keyed on `!error && data`; poll continues through blips, stops on a settled good read; piggyback unaffected. |

Test-quality judgment: backend Go tests are real coverage (clamp asserts both
bounds with distinct widths; sub-second test fails on old code; cross-run conflict
checks 409 + no staged bytes + no enqueue; integration asserts accumulation
arithmetic). TelemetrySection unit test drives the exact in-flight → error →
settled transition. E2E failure-recovery is genuine bidirectional coverage. Two
gaps named and closed same day: (a) failed-load channel-upsert assertion added to
`TestRunJobInsertFailureStillDropsStaging` (`f2888f1`); (b) `TestUploadFieldBytesCap`
for the 64 KiB total cap on its own (`f2888f1`).

R-8 verdict (round 2): deferral sound — the field is unqueried by any client, and
fixing it alone would diverge from the slice-1 `RunProperty.run` precedent the
disposition wants resolved together with the streams schema work.

## Verification after fixes (final tree, incl. `f2888f1`)

- `go build ./...` / `go vet` / `go test ./...` green (unit, integration skipped
  w/o PG); re-run after `f2888f1`'s test additions (failed-load channel-upsert
  pin, `TestUploadFieldBytesCap`) — green.
- Store integration tests (incl. the cumulative-upsert assertions and
  `TestIngestJobChunkConflictAcrossRuns`) green against real Postgres 14
  (`redata_test` db via port-forward; the live cluster db was NOT touched — the
  tests truncate app tables).
- Frontend: 46/46 unit, lint 0 errors (2 known upstream registry warnings),
  `tsc -b` clean, `prettier --check` clean — re-run after `f2888f1`.
- E2E: **17/17 on the dev path** (vite → proxy) and **17/17 on the production
  path** (Go-served `dist`) on the final tree — the production run followed a
  `skaffold run` rebuild/redeploy carrying `f2888f1`. Includes the R-4
  failure-recovery test and the axe WCAG 2.x AA scans.
  Note: the dev-path run surfaced the mid-query chip-removal race live
  (R2-1's class); the disabled-while-busy affordance resolved it via
  Playwright actionability.
- Deployment observation (not a code defect, seen on both redeploys): redata
  fail-fasted on startup while dependencies were simultaneously restarting
  (image pins / pod replacement); k8s restart recovered it (REQ-startup.fail-fast
  working as designed), and the `kubectl port-forward` died with the replaced
  pod each time — re-establishing it after `skaffold run` is part of the
  verification ritual. Startup-retry/backoff worth considering in a future
  hardening slice, not this one.

## Not verified in this run (carried from round 1)

- **Live-Trino decimal coercion** (R-1's mechanism was read from the vendored
  driver, not observed): no decimal fixture exists; the cast is standard Trino
  SQL and unit-tested at the SQL-shape level. If decimal channels become common,
  add a decimal fixture to the smoke/e2e suite.
- Live-stack behavior during round 1 itself (the reviewer was barred from e2e;
  the post-fix runs above cover the current tree).
- Python client (REQ-ts.python-client) — not written; out of scope.
- Worker-pool/concurrency windows (double-enqueue on concurrent revive, shutdown
  mid-job) reasoned about, not exercised; `cmd/server.go` has no graceful
  shutdown (consistent with D8's restart-marks-failed model).
- Iceberg DDL against a live coordinator (timestamp widening, hive metastore) —
  taken from design/spike records; the e2e pipeline exercises the happy path.
- Runtime axe/a11y relied on e2e-green + the static jsx-a11y gate (round 1 did
  not re-run browsers; the post-fix e2e runs do).
- Full contents of some frontend unit test assertions and gqlgen Int64 marshaling
  internals (relied on green tests).
