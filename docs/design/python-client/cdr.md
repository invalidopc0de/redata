# Python Reference Client & Message-Level Dedup (python-client) — Critical Design Review

> **Frozen record** (review records survive as of review day; only action
> closures and the verification addendum may be appended). Living design:
> [`design.md`](design.md); frozen PDR: [`pdr.md`](pdr.md); traceability
> matrix: [`docs/test-plan.md`](../../test-plan.md); review register:
> [`review.md`](review.md) (frozen at the Phase 5 gate, round 4).

Date: 2026-12-07 (held; **passed**)
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ `b0e74b8` (PDR-passed state) as realized on
`feature/python-client` (32 commits, base `b48fc5b` on develop)

## Requirements since the PDR baseline

None — the PDR passed 2026-12-07 after rounds 1–2 folded in all feedback, and
no requirement or story changed afterwards. The implementation introduced the
recorded deviations (design.md → "Implementation deviations") and three
directed additions, all recorded below.

| Story / Requirement | Change since PDR | Where recorded |
| ------------------- | ---------------- | -------------- |
| REQ-ts.python-client, REQ-ts.message-dedup | No scope change. Implementation deviations recorded: error-taxonomy detail (`RedataHTTPError(status, body)` as designed + `ApiError`/`UploadError`/`JobTimeoutError`), `close()` retry-until-success, numpy scalar acceptance, client-side zero-channel guards, the Pythonic validation boundary, and the client's redundant `run_id` drop. | design.md → "Implementation deviations"; review.md rounds 3–4 |
| (directed) GraphQL `run` field — server gap S-1 | Mark directed the S-1 fix **folded into this slice** (CDR decision form, 2026-12-07). The schema's non-null `run` is now populated on every returning path (runChannels, ingestJobs, ingestJob, series, runProperties, setRunProperty, updateRunProperty), including the nested `Run.properties[*].run` path (CR-4-1, round 4). The client's `run_id` drop stays — redundancy, not gap. | review.md S-1 (closed); `95208dc`, `7252502` |
| (directed) Benchmark stress test | Mark directed a campaign-scale benchmark as the slice's final test (2026-12-07), positioned as a **release-time** check, not per-commit (test-plan automation policy). | `clients/python/benchmarks/stress_test.py`; test-plan |
| (directed, next slice) Vehicle shape | Mark directed (2026-12-07) that multiple **disjoint streams per run** are "very important" — the flight/test-vehicle shape — with the UI showing run → stream → channel. Requires additive channel evolution (the D5 follow-up) + stream as a first-class hierarchy + the frontend tree. Becomes the next slice. | Actions #1 below; new slice's PDR pending |

## Presented

Presented 2026-12-07 (OpenCode agent → Mark Saunders) in two parts: the
initial CDR presentation, then — after Mark's three decision-form calls — the
final package with the S-1 fix and the round-4 review landed.

1. **What was built and how it maps to the requirements.** One slice, two
   halves, server-first: (a) **server message-level dedup** — reserved
   `msg_id`/`stream_id` Parquet columns, MERGE load (first-writer-wins per
   `(stream_id, msg_id)`, NULLs always ingested), intra-chunk pre-checks
   (fail loud), per-run ingest serialization, `deduplicatedRows` job
   observability, ALTER-based adoption on existing run tables; (b) **the
   `redata` Python client** (sync-only v1) — live-push sessions with blocking
   backpressure and fixed-`chunk_id` retries, file/DataFrame upload with a
   `wait()` job helper, GraphQL-hiding query API, auth-provider seam.
   Requirement → check mapping: [`docs/test-plan.md`](../../test-plan.md)
   rows REQ-ts.python-client + REQ-ts.message-dedup (no uncovered
   requirements; the two REQ rows carry the full check lists).
2. **Deviations from the approved design.** Six, all recorded in design.md →
   "Implementation deviations" with rationale — refinements, not retreats
   (error taxonomy, `close()` retry, numpy, zero-channel guards, validation
   boundary, `run_id` drop). The dataflow diagram is unchanged (the flow
   never changed).
3. **Interface contracts.** As designed. The client models omit the
   redundant `run_id` (a caller always holds the `Run`); the server now
   populates the nested `run` field (S-1 closure), so the contract is whole.
4. **Verification evidence.** Summarized in the addendum below: 68 client
   unit tests, 8/8 env-gated integration tests against a live build, the Go
   suites + store integration vs real postgres:14, live S-1 verification
   (including the depth-2 `properties.run` cycle through the execution
   engine), the recorded manual live runs (register R2-G-1), and the
   release-time benchmark PASS (twice).
5. **Code-review register.** [`review.md`](review.md) — four rounds, the
   Phase 5 gate passed (every blocker/major resolved, every minor/nit
   dispositioned), frozen at round 4. No deferred majors. CR-2-2 (32-bit
   int64 truncation) dispositioned won't-fix; R2-G-2's interpretation
   (contract-violation pre-check names the count, duplicate pairs name their
   keys) accepted by Mark on the decision form.
6. **Deliberately left out / deferred** (Mark confirmed acceptable on the
   decision form unless noted):
   - **S-2** — channel `row_count` over-counts under dedup (staged-count
     semantics). Recorded; no follow-up scheduled (Mark's call).
   - **S-3** — `DeleteRun` does not drop the run's Iceberg table (96 orphans
     on the dev stack). Recorded; no follow-up scheduled (Mark's call).
   - No graceful shutdown in `cmd/server.go` (pre-existing; kill →
     `MarkInterruptedJobs` at next startup = the documented D8 semantics).
   - v1 exclusions by design: asyncio (D1), timer-thread flush, disk spool,
     plot-snapshot helpers, PyPI publication, server-side auth enforcement
     (separate slice), cross-run correlation (phase 3).
   - The docs-site architecture page is stale (predates the timeseries /
     plot-link / python-client work). Mark did not elect a CDR action →
     follow-up task (Actions #2).
   - `RunTag`'s unresolvable `run: Run!` — pre-existing placeholder type
     nothing returns; correctly untouched.

## Questions and feedback

| # | Question / feedback | Resolution |
| - | ------------------- | ---------- |
| 1 | R2-G-2 — the contract-violation pre-check names the violation count, while the requirement wording ("naming the offending keys/rows") is looser than design D13 | Mark (decision form, 2026-12-07): **accept the interpretation** — the implementation stands as built; no requirement-text change. Recorded in review.md. |
| 2 | S-1/S-2/S-3 — pre-existing server gaps surfaced by the client integration suite | Mark (decision form): **fold S-1 into this slice** (done — `95208dc` + `7252502`, live-verified); **S-2/S-3 stay recorded, no follow-up scheduled**. |
| 3 | docs/architecture.md — the workflow calls for it at two-plus implemented features; the system had four and no root architecture doc | Mark (decision form): **draft now as a CDR action** (done — `12ccd24`). The stale docs-site *page* was left as a follow-up (Q6 above). |
| 4 | Benchmark stress test as the slice's final proof | Mark (2026-12-07): create and run it (50 streams × 1000 channels, 100 Hz × 10 s); then positioned it as a **release-process** check, not per-commit (test-plan automation policy; `0a52a6b`, `d4c805e`). Run with `--keep` for Mark's inspection (`bench-14e4fa39-s00..s49`, left on the dev stack). |
| 5 | The vehicle shape — one run with disjoint streams, UI run → stream → channel | Mark (2026-12-07): "all of these streams should exist in the same run … the UI should show the run as the top level element, with streams underneath it, then channels under that" and "having multiple disjoint streams per run is very important." → next slice (Actions #1). Requires additive channel evolution (D5 follow-up) + stream as a first-class hierarchy + the frontend tree. |
| 6 | The stale docs-site architecture page | No explicit call — treated as a follow-up task (Actions #2), not a CDR action. |

## Outcome

**Pass** — Mark Saunders' verdict (2026-12-07): *"Let's pass the CDR on the
python-client and then immediately start fixing that."* The slice proceeds to
Phase 7 verification (addendum below), then merges `feature/python-client` →
`develop` (fast-forward only). The vehicle-shape work Mark directed starts
immediately as the next slice (Actions #1).

## Actions

| # | Action | Owner | Status | Closed |
| - | ------ | ----- | ------ | ------ |
| 1 | **Vehicle-shape slice**: one run, disjoint streams (additive channel evolution — the D5 follow-up), stream as a first-class hierarchy anchoring the existing dedup `stream_id` concept, UI tree run → stream → channel. Requirement + stories + design → PDR, then implement (server, then frontend). | agent (draft) / Mark (approve) | open | |
| 2 | Refresh the docs-site architecture page (`docs/site/docs/architecture.md` — predates timeseries/plot-link/python-client) | agent | open | |
| 3 | S-2 (`row_count` under dedup) + S-3 (`DeleteRun` orphans Iceberg tables) | — | recorded — no follow-up scheduled (Mark's CDR-form call, 2026-12-07) | 2026-12-07 |

## Verification addendum (Phase 7, 2026-12-07)

Executed the slice's test-plan checks against the committed tree at CDR
close-out (the `feature/python-client` tree that merges to `develop`):

| Check | Result |
| ----- | ------ |
| Go unit suites (`go test ./...`, vendored, offline) | **green** — graph, config, ingest, series, server, store, trino all ok |
| Store integration suite (`REDATA_TEST_POSTGRES_URL`, real postgres:14) | **green** |
| Client unit suite (68 tests, `httpx.MockTransport`) | **green** — 68 passed |
| pyflakes (`src/redata/*.py`, `benchmarks/stress_test.py`) | **clean** |
| Client integration suite (8 tests, env-gated `REDATA_TEST_SERVER_URL`) | **8/8 green** against a fresh live build of the committed tree on the dev stack (Trino 484 + Iceberg v2 + SeaweedFS, 2 ingest workers) |
| S-1 live verification (channels / jobs / standalone job / series / all three property paths + the depth-2 `properties.run` cycle through the execution engine) | **green** (round 4, `7252502`) |
| Release-time benchmark (`benchmarks/stress_test.py` — 50 streams × 1000 channels, 100 Hz × 10 s, redundant re-upload) | **PASS ×2** — 50k pushes in 0.3–0.4s, 6.1 MB staged in ~2–3s, 50 jobs settled in ~11–12s, redundancy dedup 1000/1000, 1000 distinct channels, exact row counts, spot-checked runs value-exact |
| Manual server-side live runs (register R2-G-1: ALTER adoption, first-writer-wins, both pre-checks, `deduplicatedRows` over GraphQL, concurrent same-run serialization, per-stream uniqueness, per-run scope) | **recorded, green** (2026-12-07) |

No uncovered requirements: both REQ rows (REQ-ts.python-client,
REQ-ts.message-dedup) map to passing checks in the traceability matrix
(`docs/test-plan.md`). Frontend gates are N/A — the slice touches no frontend
code. Accepted gaps: S-2 / S-3 (recorded, no follow-up scheduled — Mark's
CDR-form call) and the v1 exclusions listed under "Deliberately left out"
above.

Benchmark data left on the dev stack for inspection: runs
`bench-14e4fa39-s00..s49` (data window 2026-12-07T20:35:33Z –
20:35:42.99Z).
