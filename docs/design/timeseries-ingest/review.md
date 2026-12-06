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
| 2 | pending | fix diffs: `ec9ddb3` (series), `edd4229` (ingest), `ae0714f` (deploy pins), `efa9a1f` (frontend) | — | — |

Round 1 verdict: **request-changes (scoped)** — R-1/R-2 to be fixed or waived; no
blockers (no data loss/corruption in the sample store, no security hole on a
documented path, no crash found).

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

Severity ladder: blocker/major/minor/nit per the `code-review` skill. Counts:
**0 blockers, 2 majors, 5 minors, 5 nits.**

## Gate

- [x] All blockers fixed — none found.
- [x] All majors fixed (R-1 `ec9ddb3`, R-2 `edd4229`); none deferred.
- [x] All minors fixed (R-3, R-4, R-5, R-6, R-7, R-12-triaged-up).
- [x] All nits dispositioned: R-9, R-10, R-11 fixed; **R-8 deferred with
      rationale** (presented for acceptance at CDR).
- Escalated to user: none.

**Gate passed: pending round-2 closure verification** (dispatched against the fix
diffs + this register).

## Verification after fixes

- `go build ./...` / `go vet` / `go test ./...` green (unit, integration skipped).
- Store integration tests (incl. the new cumulative-upsert assertions and
  `TestIngestJobChunkConflictAcrossRuns`) green against real Postgres 14
  (`redata_test` db via port-forward; the live cluster db was NOT touched — the
  tests truncate app tables).
- Frontend: 46/46 unit (incl. 3 new TelemetrySection polling tests), lint 0 errors
  (2 known upstream registry warnings), `tsc -b` clean, `prettier --check` clean.
- E2E: **17/17 on the dev path** (vite → proxy) and **17/17 on the production
  path** (Go-served `dist`) after `skaffold run` redeployed the fixed stack —
  including the new R-4 failure-recovery test and the axe AA scans.
- Deployment observation (not a code defect): the redeploy raced — redata
  fail-fasted on startup while seaweedfs was simultaneously restarting (new
  image pin); k8s restart recovered it (REQ-startup.fail-fast working as
  designed). Worth a startup-retry/backoff consideration in a future hardening
  slice, not this one.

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
