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

## Notes for future rounds

- Round 1 was run against a clean archive extraction because the working tree
  held in-progress work — future rounds should review committed state only.
- The reviewer's probes (edge-case experiments run then deleted) are recorded
  in the round-1 output; their conclusions are folded into the dispositions
  above.
