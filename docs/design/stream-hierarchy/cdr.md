# Stream Hierarchy & Additive Channel Evolution (stream-hierarchy) — Critical Design Review

> **Frozen record** (review records survive as of review day; only action
> closures and the verification addendum may be appended). Living design:
> [`design.md`](design.md); frozen PDR: [`pdr.md`](pdr.md); traceability
> matrix: [`docs/test-plan.md`](../../test-plan.md); review register:
> [`review.md`](review.md) (frozen at the Phase 5 gate — server half rounds
> 1–3, frontend half rounds 4–5).

Date: 2026-12-08 (held; **passed**)
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ `ddef53a` (as updated through the slice — D11/D12/
Amendment 2 recorded inline) as realized on `feature/stream-hierarchy`
(33 commits, base `f429b94` on develop)

## Requirements since the PDR baseline

No requirement or story **text** changed since the PDR passed (2026-12-07).
Three directives grew the design inline — all Mark's, all recorded in
design.md:

| Story / Requirement | Change since PDR | Where recorded |
| ------------------- | ---------------- | -------------- |
| US-stream.hierarchy / REQ-stream.model | **D11 — Explore run scoping + the reusable run selector** (mid-slice directive, 2026-12-07): the tree lists session-scoped runs only (default empty; `?run=` seeds), added through a two-column run-selector dialog; its **Amendment** made scope shrink in a session. | design.md D11 + Amendment; review.md round 4 |
| (UI) | **D12 — demo-pass refinements** (2026-12-08): plot crosshair + UTC readout, wheel zoom, channel-row drag, tree label refinements (name + unit, no row count). | design.md D12; review.md round 4 |
| US-stream.hierarchy (browse) | **Amendment 2 — confirm-removal** (Mark, 2026-12-08, post-demo): removing a run from scope also removes its plotted channels, behind a confirm dialog listing exactly what the plot loses; a run with nothing plotted removes straight away. | design.md D11 Amendment 2; `358eb1a` |

## Presented

Presented 2026-12-08 (OpenCode agent → Mark Saunders): the CDR package
below, then four decision-form calls (system tier; deferrals & residuals;
docs-site staleness; verdict) — all answered on the decision form the same
day.

1. **What was built and how it maps to the requirements.** Server-first
   halves, one slice: (a) **streams as first-class per-run entities** —
   migration `00006` (streams table + backfill of pre-feature channels into
   the implicit `''` stream), stream-label resolution from the reserved
   `stream_id` column (one concept with the dedup label), the **fully
   qualified channel name** (`<stream>.<channel>`) as the unique identity
   with fail-loud collision prechecks before any load, and **additive
   channel evolution** (the run's Iceberg table widens via `ALTER` as each
   stream's file arrives; type drift fails loud, never retypes); (b) the
   **GraphQL surface** — `Stream`, `runStreams(runId:)`,
   `runChannels(runId:, streamId:)`, `RunChannel.{stream, name,
   qualifiedName}`; (c) the **frontend** — the session-scoped Explore tree
   (run → stream boundaries → merged qualified paths → channel leaves,
   per-boundary lazy load, keyboard/ARIA tree model, filter-forced
   subtrees), the run-selector dialog, plotting refinements (crosshair,
   wheel zoom, row drag), and confirm-removal; (d) the **client** (D8:
   subsume, don't parallel — stream stamping via
   `session(run, stream=...)`, `run_streams`/`streams()`, `qualified_name`
   on `RunChannel`). US-stream.hierarchy's acceptance criteria, checked
   off: disjoint streams in one run (✓ benchmark-shaped 50×20 demo run +
   the e2e multistream fixture run); additive evolution with correct row
   counts (✓ `TestRunJobAdditiveEvolution` + counts in the catalog); the
   qualified-path tree with boundary marks, lazy load, keyboard/ARIA model,
   and plotting (✓ `channel-tree.spec.ts` + the explore suites); duplicate
   qualified names rejected (✓ `TestStreamQualifiedCollisionFails` + the
   pre-load prechecks); plain uploads land in the implicit stream (✓
   backfill test); mixed labels fail loud verbatim (✓
   `resolveStreamLabel` + pipeline test); type drift → `SchemaMismatch`
   (✓ evolution tests); pre-feature channels belong to the implicit stream,
   no re-hiving (✓ `TestMigration00006BackfillsLegacyChannels`).
2. **Traceability.** `docs/test-plan.md` rows REQ-stream.model (Go store /
   pipeline / graph suites, the client's D8 unit + integration tests, the
   browser surfaces cross-referenced), REQ-ts.python-client (69 unit + 12
   integration), REQ-ts.explore-page (9 explore tests + the 5-test
   channel-tree suite + the Vitest unit layer), and the two e2e gate rows
   (dev + production paths). No uncovered requirements; REQ-stream.time-
   domains remains direction — the compat constraint is honored by design
   (D9), not implemented, so it carries no check by definition.
3. **Deviations from the approved design.** Recorded in design.md →
   "Implementation deviations": the tree's ARIA/markup refinements beyond
   D7's literal sketch (empty-state notices outside `role="tree"`;
   depth-based aria-levels; sr-only boundary marks), the run-selector's
   pinned list height (`h-72` — the click-race finding, `b7d495b`), and the
   two D8 polish items deferred (now scheduled — Decisions #2). The
   dataflow diagram was reviewed at CDR: still accurate (the UI-tree node
   and per-boundary lazy load shipped as drawn; scoping is UI state over
   the same flows).
4. **Interface contracts.** The GraphQL stream surface shipped as designed
   (D6) and the generated schema docs were regenerated with it; the REST
   upload endpoint is unchanged (the stream arrives as a reserved Parquet
   column, not a parameter); the client surface follows D8.
5. **Verification evidence.** Fresh runs at close-out, frozen in the
   addendum below: Go unit + store-integration suites green; the frontend
   gates green (156 vitest / `tsc -b --force` / eslint known-set / build);
   e2e **30/30 on the dev path and 30/30 on the production path** (the
   Docker image rebuilt from the committed tree, bundle contents verified);
   the Python client's 69 unit + 12 integration tests green against the
   fresh build; pyflakes clean. The release-time benchmark is a
   release-process check (test-plan policy) — not re-run here.
6. **The review register.** Five rounds; 25 findings (1 blocker / 4 major /
   9 minor / 11 nit), every one dispositioned; server-half gate passed
   2026-12-07 (rounds 1–3), frontend-half gate passed 2026-12-08 (rounds
   4–5, including the independent re-verification of both recorded
   observations and the `b7d495b` fix). **No deferred majors** — the gate
   needed no CDR acceptance.
7. **Deliberately left out / deferred.** Time-domains (compat only); the
   two D8 client-polish items; the P-1 residual (legacy runs may hold two
   channels claiming one Iceberg column — migration deliberately does not
   retro-fix); the UI residuals (dialog stacked-`<sm` re-center, drag-surface
   affordance placement, 15+-property dialog growth); the system-tier
   design question. All dispositioned in Decisions below.

## Decisions (CDR form, 2026-12-08 — Mark Saunders)

| # | Question | Call |
| - | -------- | ---- |
| 1 | System tier — should the explore tree surface the run's system as a top-level tier above runs? (open since PDR; asked twice) | **Schedule as a follow-up slice** (Action #1). |
| 2 | Deferrals & residuals — D8 client polish (`Series.values` bare-name keying; `run_channels` without the stream filter); P-1 residual; UI residuals | **Schedule the D8 client polish** (Action #2). P-1 residual **accepted**: "don't worry about fixing retro data — interfaces and schemas are allowed to change until a proper version has been tagged and released" (no catalog-audit slice scheduled). UI residuals stand as recorded. |
| 3 | Docs-site staleness (open action from the python-client CDR — index + architecture pages predate four slices) | **Refresh now, as part of this close-out** (Action #3), including a maintained **user guide**. Standing rule recorded: **features are not considered complete unless they are tested AND documented in the user guide** (codified as docs-policy rule 8). |
| 4 | Verdict | **PASS** — proceed to verification + close-out; ff-merge into `develop` (fast-forward only; stays local until Mark says push). |

## Actions

| # | Action | Owner | Status | Closed |
| - | ------ | ----- | ------ | ------ |
| 1 | System-tier slice: runs grouped under their system in the explore tree (stories → PDR → implement) | — | scheduled (follow-up slice) | |
| 2 | D8 client-polish slice: `Series.values` qualified keying + `run_channels` stream filter | — | scheduled (follow-up slice) | |
| 3 | Docs-site refresh + maintained user guide (index, architecture, development, docs-policy rule 8, api queries/mutations/index, six guide pages) | agent | open — closes with the docs-site commit of this close-out | |
| 4 | P-1 catalog audit (legacy runs may hold two channels claiming one Iceberg column) | — | not scheduled — Mark's call: retro data out of scope until the first tagged release (schemas/interfaces may still change) | 2026-12-08 (dispositioned) |

## Verification addendum (Phase 7, 2026-12-08)

Executed against the committed tree at CDR close-out — the
`feature/stream-hierarchy` tree that ff-merges to `develop`:

| Check | Result |
| ----- | ------ |
| Go unit suites (`go test ./...` from `redata-server/`, vendored, offline; integration skipped without the env var) | **green** — 7 packages ok, no failures |
| Store integration suite (`REDATA_TEST_POSTGRES_URL`, real postgres:14) | **green** (2.6s) |
| Frontend unit layer (`npx vitest run`) | **green** — 156 passed |
| Frontend gates (`npx tsc -b --force`; `npx eslint src`; `bun run build`) | **clean** — tsc clean; eslint at the 2-warning known upstream set; build ✓ |
| e2e — dev path (`REDATA_E2E_BASE_URL=http://localhost:5173`) | **30/30** (1.3m) |
| e2e — production path (`REDATA_E2E_BASE_URL=http://localhost:8080`, Docker image rebuilt from the committed tree; bundle contents spot-verified) | **30/30** (46s) |
| Python client unit suite (69 tests, `httpx.MockTransport`) | **green** |
| Python client integration suite (12 tests, env-gated `REDATA_TEST_SERVER_URL=http://localhost:8080` — the fresh build) | **green** (10.7s) |
| pyflakes (`src/redata/*.py`, `benchmarks/stress_test.py`) | **clean** |
| Docs-site build (`yarn build` in `docs/site/` — broken links fail) | **green** |
| Reviewer live verifications (rounds 4–5: confirm-flow probes, h-72 geometry at three viewports, real-click timing, axe scans, drag-surface geometry) | **recorded green** in `review.md` |
| Release-time benchmark (`clients/python/benchmarks/stress_test.py`) | **not run** — a release-process check by design (test-plan automation policy) |

No uncovered requirements: REQ-stream.model maps to passing checks in the
traceability matrix (Go suites + client integration + the browser surfaces);
REQ-stream.time-domains is a compat constraint honored by design, carrying
no check by definition (direction, no slice scheduled). Accepted gaps: the
P-1 residual and the UI residuals (Decisions #2 — recorded, dispositioned);
the D8 polish items moved from "deferred" to scheduled follow-up (Action
#2). The system-tier question is a scheduled slice (Action #1), not a gap.
