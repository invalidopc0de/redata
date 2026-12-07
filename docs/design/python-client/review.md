# Python Reference Client & Message-Level Dedup (python-client) — Code Review Register

> Living during review rounds; freezes once the Phase 5 gate passes. The CDR
> cites this register.

Feature branch: `feature/python-client` (base `b48fc5b` on develop) — reviewed
commit-by-commit; see Rounds.
Reviewer: `coder` subagent (aptnet-ai/qwen4-35b-a3b) — independent,
detection-only.
Reviewed against: design.md @ `b0e74b8` (Approved; PDR rounds 1–2 folded in),
`docs/requirements.md` (REQ-ts.message-dedup, REQ-ts.python-client),
`docs/user-stories.md` (US-ts.redundant-upload), `docs/test-plan.md`
(REQ-ts.message-dedup rows), `pdr.md` (slice shape).

## Rounds

| Round | Date | Diff | New findings (B/M/m/N) | Open at round end |
| ----- | ---- | ---- | ---------------------- | ----------------- |
| 1 | 2026-12-07 | `b0e74b8..d072a6b` — first server commit, 1 commit: `d072a6b` feat(ingest) reserved-column discovery + DDL plumbing + ALTER adoption. Reviewer ran build/vet/tests on a clean `git archive` extraction (working tree held in-progress D12/D13 work), probed 7 edge cases against the committed tree, and verified the parquet-go string-annotation path in library source. | 0/0/3/3 (+7 gaps, 1 pre-existing) | all fixed same-day: minors/nits + gap tests in `c117ba8`; pre-existing P-1 in `a25abd4`. Closure verification rides round 2 (commits `7795457`, `e682fff`, + follow-ups). |
| 2 | 2026-12-07 | `d072a6b..f6bca09` — server dedup commits, 6 commits: `7795457` MERGE load + pre-checks · `e682fff` deduplicatedRows persistence · `c117ba8` round-1 fixes · `a25abd4` vendor chore · `e19991a` register · `f6bca09` per-run serialization. Reviewer re-ran build/vet/gofmt/full suite fresh, race-detector on the concurrency tests, the store integration suite against real postgres:14, a fresh-archive build (P-1 re-verified), and checked the vendored driver's RowsAffected/UpdateCount path in source. All 14 round-1 items verified **fixed**. | 0/0/1/1 (+3 gaps, 3 pre-existing notes) | CR-2-1 + gap 3 + two pre-existing notes fixed in `16f449a`; CR-2-2 dispositioned won't-fix; gaps 1–2 dispositioned below. Closure verification rides round 3 (the client commits). |
| 3 | 2026-12-07 | `39a3bbd..4968fdc` — the client package, 6 commits: `39a3bbd` scaffold + core client · `3534832` parquet writer + upload + session · `ba31170` series query + `wait()` + wide frame · `2c5d031` run_id drop (S-1 workaround) · `3a8a5ac` README · `4968fdc` integration suite. Reviewer checked the wire contract field-for-field against server source (`ingest/upload.go`, `schema.graphqls`, resolvers, converters, `series.go`, store), ran the unit suite and the D14 closure test, probed 9 edge cases, and verified the four round-2 closures. The S-1 client workaround was judged sound. | 0/0/6/2 (+4 gaps) | all fixed in `963e4b5`: minors CR-3-1..6 + nits CR-3-7/8 (documented) + R3-G-1 test; R3-G-2/G-3 dispositioned (cited at CDR); R3-G-4 filled design.md's deviations section. Round-2 closures: all four verified **fixed**. Integration suite re-run 8/8 green on the fix tree. |

## Findings

| ID | Round | Severity | Location | Finding | Refs | Disposition | Status |
| -- | ----- | -------- | -------- | ------- | ---- | ----------- | ------ |
| CR-1-1 | 1 | minor | `parquet.go` valueChannels | The reserved-name skip `continue`d before the duplicate-name check, so a file with two columns named `msg_id` (or `stream_id`) passed discovery (probe-confirmed; pre-commit `sqlTypeOf` rejected them). The staging DDL declares each reserved column once → ambiguous mapping. | D11 fail-loud; REQ-ts.message-dedup | fixed in `c117ba8`: `reservedColumns` rejects a duplicated reserved name; fixture test added (the reflect writer accepts duplicate tags — schema carries both) | closed (closure rides round 2) |
| CR-1-2 | 1 | minor | `parquet.go` DiscoverFileSchema | No zero-value-channel guard: ts + `msg_id` + `stream_id` (three leaves, past the `<2` guard) completed a job with `ChannelCount=0`, contradicting the guard's stated intent and the slice's fail-loud stance. | D11/D13 fail-loud | fixed in `c117ba8`: `len(channels) == 0` rejected with a clear error; test added | closed (closure rides round 2) |
| CR-1-3 | 1 | minor | `parquet.go` valueChannels | A string-typed unit-form collision (`msg_id [counts]` as a string column) hit `sqlTypeOf` first — "must be numeric" masked the reserved collision (probe-confirmed; the float-typed case reported correctly). | D11 "clear error" | fixed in `c117ba8`: the reserved-name check runs before the type check; test pins the collision message, not the type error | closed (closure rides round 2) |
| CR-1-4 | 1 | nit | `parquet.go` FileSchema | The both-or-neither invariant lived on the constants, not the struct; downstream code branches on the two bools independently. | D11/D12 | fixed in `c117ba8`: the field comment states the invariant and that consumers may still branch on either | closed (closure rides round 2) |
| CR-1-5 | 1 | nit | `pipeline.go` adoptReservedColumns | Comment over-promised "the returned map is a copy" — the no-missing path returns the caller's map unchanged (behavior safe, probe-confirmed). | — | fixed in `c117ba8`: comment matches the behavior; no-mutation now asserted by a test (G-2) | closed (closure rides round 2) |
| CR-1-6 | 1 | nit | `pipeline.go` checkSchemaMatch | Reserved columns compared against the raw `ReservedColumnSQLType` while channel types go through `NormalizeType` — harmless today ("varchar" is already normalized), asymmetric for the future. | — | fixed in `c117ba8`: `NormalizeType` applied to the reserved requirement | closed (closure rides round 2) |
| P-1 | 1 | pre-existing | `.gitignore:47` + `vendor/github.com/parquet-go/parquet-go/internal/debug/` | Fresh clones could not build: the repo-wide `debug/` ignore rule excluded the vendored parquet-go `internal/debug` package that the vendored code imports and `vendor/modules.txt` lists; local trees built because the files were on disk but never tracked (verified by `git archive` extraction; identical in parent `b0e74b8`). Not a finding against `d072a6b` (it touches no vendor files). | build hygiene | fixed in `a25abd4`: negation for the one path + the three files committed; fresh `git archive` extraction now builds/vets/tests clean under default `-mod=vendor` | closed |
| CR-2-1 | 2 | minor | `pipeline_test.go` TestServiceSerializesSameRunJobs (gate; deferred cancel+Wait) | The D14 serialization test deadlocked its own teardown on any assertion failure: a worker blocked in a gated load ignores ctx, so the deferred `cancel(); svc.Wait()` hung the suite — exactly when the D14 invariant regressed, CI would time out instead of reporting the violation. | D14 test goal; test-plan serialization row | fixed in `16f449a`: the defer closes the gate first (sends only happen in the release loop, so close-on-defer is safe); verified by simulating the regression (route by job id) — the test fails with its diagnostic in 0.16s instead of hanging | closed (closure rides round 3) |
| CR-2-2 | 2 | nit | `graph/convert.go` toModelIngestJob | `int(*job.DeduplicatedRows)` truncates on a 32-bit platform (gqlgen binds Int64 to Go int); unreachable in practice given the upload size cap. | D15 | dispositioned **won't-fix**: the repo already relies on the same 64-bit assumption for `SizeBytes`; 32-bit builds are out of scope for this project | closed (disposition recorded) |
| CR-3-1 | 3 | minor | `session.py` close() | A failed `close()` stranded the data: `_closed=True` was set before the drain, so when the retry policy was exhausted `push`/`flush` raised "session is closed" and no public API could re-deliver — yet the error said the data "stays on the session object", implying recoverability that didn't exist. Probe-confirmed. | D4 | fixed in `963e4b5`: close() marks the session closed only after a successful drain (retry-until-success idempotency — a later close()/flush() re-sends the pending chunk under the same fixed chunk_id); the stuck-data message now says the session stays open; pinned by `test_failed_close_stays_open_and_retries` (asserts the retry re-sends the original chunk_id) | closed |
| CR-3-2 | 3 | minor | `errors.py`, `client.py`, `upload.py` | The error hierarchy deviated from the approved design without being recorded: the design names `RedataHTTPError(status, body)` but the implementation shipped no status/body-carrying class; non-2xx `/query` answers (incl. 4xx — probe: HTTP 405 → `RedataConnectionError`) and REST upload 4xx (status + snippet baked into a message) left callers unable to branch programmatically (409 vs 413 vs 400 needs string matching). | design "Error handling"; D8 | fixed in `963e4b5`: `RedataHTTPError(status, body)` added and raised for every non-2xx on both endpoints; upload 4xx fails loud as it (no retry); `RedataConnectionError` is transport/malformed-JSON only; the hierarchy detail recorded in design.md's deviations section (R3-G-4) | closed |
| CR-3-3 | 3 | minor | `errors.py`, README | "Every failure the client raises is a `RedataError`" over-promised: input validation raises plain `ValueError`, closed-session use `RuntimeError`, and `upload_file` on a missing path leaks `FileNotFoundError` (probe-confirmed). Callers catching only the family would miss these. | errors.py docstring | fixed in `963e4b5`: docstrings + README now state the boundary — wire-facing failures are `RedataError` subclasses; input validation stays Pythonic (`ValueError`/`RuntimeError`) | closed |
| CR-3-4 | 3 | minor | `upload.py`, `session.py` | `Session(max_attempts=0)` → bare `AssertionError` from `assert last_error is not None` (probe-confirmed), untyped and unhelpful; under `python -O` the assert vanishes and `raise None` becomes a `TypeError`. The constructor validated `flush_rows`/`max_buffer_rows` but not `max_attempts` or the backoff bounds. | D4 | fixed in `963e4b5`: `upload_parquet` validates `max_attempts >= 1` up front; `Session` validates max_attempts/backoff/interval; the assert replaced with a real guard; `test_upload_rejects_zero_attempts` + `test_session_rejects_bad_flush_and_retry_policy` pin both | closed |
| CR-3-5 | 3 | minor | `parquet.py` | numpy scalars — the lingua franca of telemetry code — were rejected with misleading messages: `isinstance(np.int64(5), int)` is False, so `push(..., msg_id=np.int64)` said "must be an int, a string, or None" and channel values said "is not numeric" (probe-confirmed; `np.float64` passed as a float subclass). The pandas path was safe (`tolist()` converts); the raw push path was not. | D11-server, D7 | fixed in `963e4b5`: `numbers.Integral` (minus bool) for msg_id, `numbers.Real` (minus bool) for channel values; `np.bool_`/arrays still rejected; `test_stringify_msg_id_accepts_numpy_integers` + `test_build_chunk_accepts_numpy_scalars` pin the acceptance and the rejections | closed |
| CR-3-6 | 3 | minor | `session.py`, `parquet.py` | `push(t, {})` was accepted and uploaded a timestamp-only chunk (probe-confirmed); the server fails such jobs at discovery ("file has no value channels"). Worse, the session counted the 202 as accepted and removed the rows from the buffer — data went into a doomed job while the session reported delivery. The only client-emittable shape that guarantees a failed job. | D13 fail-loud-early; CR-1-2 precedent | fixed in `963e4b5`: push rejects an empty `values` dict; `dataframe_to_chunk` rejects a frame with no value channels (incl. reserved-columns-only); both mirror the server's discovery guard; tests pin both | closed |
| CR-3-7 | 3 | nit | `client.py` series() | A single-sample channel (`ts_min == ts_max`) makes auto-range raise `ValueError "empty series range"` (probe-confirmed) — loud, not silent, but undocumented; the caller must know to pass explicit bounds. | D8 | fixed in `963e4b5`: documented in `series()`'s docstring + the README table (explicit bounds for single-sample channels) — not widened, so the auto-range stays honest about empty data | closed |
| CR-3-8 | 3 | nit | `client.py` series() | Unknown-channel errors surface as `ApiError` (the server's GraphQL "channel not found" text, `series.go`) while unknown run/job surface as `NotFoundError` — same "does not exist" concept, two types. | D8 | fixed in `963e4b5`: the split is documented in `series()`'s docstring + README — mapping the server's message text to `NotFoundError` would be brittle string-matching, and D8's "typed error" is met either way | closed |

## Gaps (round 1)

Test gaps the reviewer surfaced; all pinned by tests in `c117ba8` unless noted.

| ID | Gap | Disposition |
| -- | --- | ----------- |
| G-1 | Steady-state repeated msg_id upload (table already carries both reserved columns — the common path for every redundant upload after the first) untested. | fixed: `TestRunJobSteadyStateDedupTable` (no re-ALTER, MERGE straight through) |
| G-2 | Adoption's copy/no-mutation invariant unasserted (CR-1-5). | fixed: `TestRunJobAdoptsReservedColumns` asserts the fake's static table map is untouched |
| G-3 | Partial adoption (table has one reserved column, not the other) untested. | fixed: `TestRunJobPartialAdoption` (only the missing column adopted) |
| G-4 | ALTER failure path untested (wrapped error; retry-adopts-only-the-remainder). | fixed: `TestRunJobAdoptionFailure` (wrapped `adopting reserved column` error, no MERGE after); the remainder logic is the same per-column check G-3 pins |
| G-5 | Reserved column present in table with a wrong type → loud rejection untested. | fixed: `TestRunJobReservedColumnTypeMismatch` (mismatch, no retype-ALTER) |
| G-6 | Only msg_id collision variants tested; stream_id side unpinned. | fixed: `Stream_id` (sanitizes to `stream_id`) added to the collision test |
| G-7 | The CR-1-1/CR-1-2 pathological shapes had no tests pinning intended behavior. | fixed: `TestDiscoverRejectsDuplicateReservedColumns`, `TestDiscoverRejectsZeroChannels` |

## Gaps (round 2)

| ID | Gap | Disposition |
| -- | --- | ----------- |
| R2-G-1 | Live-stack integration is not automated: the test-plan row for REQ-ts.message-dedup lists env-gated live checks (first-writer-wins, per-stream uniqueness, serialization, NULL-always-ingests, pre-check failures, ALTER adoption, plain-path regression); the committed tests are Go-unit + store/handler, and the live runs behind the commit messages are manual. | Two-track, both now landed: (a) the client slice's env-gated integration suite (`REDATA_TEST_SERVER_URL`) covers the dedup behaviours end-to-end through the public API — committed as `4968fdc`, verified 8/8 green against a live build; (b) the manual server-side live runs (2026-12-07, dev stack: plain→msg_id→plain with ALTER adoption; redundant upload deduped to 0 with first-writer-wins values kept; both pre-checks failing loud; deduplicatedRows 0→3 over GraphQL; two concurrent redundant uploads serialized; per-stream uniqueness + per-run scope) are recorded here as the accepted rationale and cited at CDR. |
| R2-G-2 | The contract-violation pre-check names the violation **count**, not individual rows ("2 row(s) carry msg_id without stream_id"); REQ-ts.message-dedup's wording ("naming the offending keys/rows") is ambiguous, while design D13 promises key-naming only for duplicate pairs (which the implementation does). | Interpretation recorded: the implementation follows the approved design (D13) — duplicate pairs name their keys; contract violations name the count. The REQ wording is looser than the design; flagged for the CDR to align the requirement text or accept the interpretation. |
| R2-G-3 | The store integration test didn't pin the initial-NULL half of D15 (`deduplicated_rows` nil on a freshly created job). | fixed in `16f449a`: `TestIngestJobLifecycle` asserts nil on creation. |

## Gaps (round 3)

| ID | Gap | Disposition |
| -- | --- | ----------- |
| R3-G-1 | No unit test pinned that a **failed `flush()`** leaves the rows retryable by a later `flush()` (the `close()` analogue was tested; the flush path shares the mechanism but was unpinned). | fixed in `963e4b5`: `test_failed_flush_leaves_rows_retryable` (failed flush keeps the rows pending; the retry re-sends the same chunk_id and returns the handle). |
| R3-G-2 | The test-plan's "fixed `chunk_id` retry dedup (repeat → 200, **one job**)": the client half is pinned (same id re-sent; 200 treated as success), but no automated test exercises the repeat→200→single-job outcome end to end (needs a live server or a stateful mock). | noted: the server-side half is covered by the Go job-idempotency tests and the recorded manual live runs (R2-G-1); the client half by the unit tests; cited at CDR. |
| R3-G-3 | The integration suite doesn't cover ALTER adoption, concurrent same-run serialization, or msg_id-without-stream_id-**column** discovery rejection. | noted: all three are covered by the Go unit/store tests and the recorded manual live runs per R2-G-1's two-track disposition; cite both at CDR. |
| R3-G-4 | design.md's "Implementation deviations" section was empty although CR-3-2 was a real deviation from the approved error hierarchy. | fixed in `963e4b5`: the section is filled — error-taxonomy detail (incl. the ApiError/UploadError/JobTimeoutError additions and the channel-not-found split), close() retry semantics, numpy acceptance, zero-channel guards, Pythonic validation boundary, and the S-1 run_id drop. |

## Pre-existing notes (round 2; outside the gate unless fixed)

| Note | Disposition |
| ---- | ----------- |
| `fakeJobs` kept the old `Error` when an update carried nil, while the real store applies it verbatim (nil clears) — latent fake/real divergence. | fixed in `16f449a`: the fake now applies Error verbatim. |
| `MarkInterruptedJobs`'s comment ("re-ingesting … would duplicate data") became half-true with D12: msg_id-carrying files are data-safe on re-upload (MERGE dedup); plain files still duplicate. | fixed in `16f449a`: the comment says both. |
| `cmd/server.go` has no graceful shutdown (ctx never canceled; kill → `MarkInterruptedJobs` at next startup = the documented D8 semantics); `Service.Wait` is test-only. | noted, out of scope — unchanged by this slice; graceful shutdown is a separate concern. |

## Server-side gaps surfaced by the client integration suite (2026-12-07)

The client integration suite (`4968fdc`) ran the slice end to end against a
live build of the current tree on the dev stack and surfaced three
**pre-existing server** gaps. None blocks the client slice, and all three are
server-side behaviour / design decisions outside this slice's scope — recorded
here and reported to Mark for a follow-up decision.

| ID | Gap | Evidence | Disposition |
| -- | --- | -------- | ----------- |
| S-1 | The GraphQL schema declares `run: Run!` (non-null) on `RunChannel` and `IngestJob` (and `PlotSnapshotChannel`), but no converter populates the field and no field resolver backs it — selecting `run` fails with "the requested element is null which the schema does not allow". The frontend never selects `run` on these types, so the gap stayed latent; this client was the first consumer to hit it. | Every integration test selecting `run { id }` failed until the client stopped selecting it. | Client workaround shipped (`2c5d031`): dropped the redundant `run_id` from `RunChannel`/`IngestJob` and stopped selecting `run` (a caller always already holds the `Run`). A proper server fix — populate `run`, or make it nullable — is a server-slice decision. |
| S-2 | Under dedup a channel's `row_count` over-counts: `UpsertTsChannel` sums `row_count` and the pipeline registers the **staged** row count (`schema.RowCount`), not the **stored** (inserted) count, so redundant uploads inflate the stat (4+4 staged → `row_count` 8 while only 6 rows are stored). Pre-dedup staged == stored, so it was invisible. The design does not specify `row_count` under dedup; a correct fix touches stat semantics broadly (row_count, and the `ts_min`/`ts_max` range nuance — the chunk's range is registered, not the stored subset's). | Integration run observed `row_count` 8 vs 6 stored; `deduplicated_rows` was correct (2). | Reported to Mark. The integration suite asserts dedup via `deduplicated_rows` (the design-specified "counts reported" signal), not `row_count`. A server stat fix is a follow-up decision. |
| S-3 | `DeleteRun` removes only the Postgres row (run + cascaded jobs/channels); it does not drop the run's Iceberg table, so deleted runs orphan their tables. | The dev stack held 96 orphaned run tables against 5 live runs (`SHOW TABLES IN iceberg.telemetry`). | Reported to Mark. Server-side fix (drop the run table on delete, or a cleanup path) — the client cannot drop Iceberg tables (no API). Integration tests delete the run (metadata) but leave the table, matching the existing smoke-script pattern. |

## Notes for future rounds

- Round 1 was run against a clean archive extraction because the working tree
  held in-progress work — future rounds should review committed state only.
- The reviewer's probes (edge-case experiments run then deleted) are recorded
  in the round-1 output; their conclusions are folded into the dispositions
  above.
- Round 3 (the client package) verified the four closures claimed in
  `16f449a` (CR-2-1's fail-not-hang teardown — re-ran the test; R2-G-3's
  initial-NULL assertion; the fakeJobs error fix; the MarkInterruptedJobs
  comment) — all four **fixed** — and judged the S-1 client workaround sound.
- The Phase 5 gate is now satisfied on the committed tree: three review rounds
  with every blocker/major resolved, 68 client unit tests + the Go suites green,
  and the env-gated integration suite re-run 8/8 green on the fix tree
  (`963e4b5`). The CDR cites this register, the manual live runs recorded under
  R2-G-1, and the S-1/S-2/S-3 dispositions above.
