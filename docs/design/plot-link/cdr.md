# Plot Snapshots (plot-link) — Critical Design Review

> **Frozen once held** (review records survive as of review day). Living
> design: [`design.md`](design.md); living traceability matrix:
> [`docs/test-plan.md`](../../test-plan.md); review register:
> [`review.md`](review.md).

Date: 2026-12-06 (held; **passed**)
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ `f947f6b` (round-6 doc state — decisions D1–D10
including the round-5 zoom-viewport refinement and the round-6 naming
removal/popover direction)

## Requirements since the PDR baseline

Directed changes and implementation deviations recorded during the six review
rounds (full detail: [`review.md`](review.md) + the requirements change log):

| Story / Requirement | Change since PDR | Where recorded |
| ------------------- | ---------------- | -------------- |
| REQ-ts.plot-link | **Round-5 zoom-viewport redesign** (Mark, demo playtest): capture non-mutating + repeatable (no navigation/re-query/redraw); the queried range stays `from`/`to` and the visible zoom window rides alongside as nullable `zoomFrom`/`zoomTo`; recipient opens zoomed to the same times; Reset-zoom parity. **Round-6**: naming removed entirely (snapshots fully immutable); recipient view indistinguishable from a self-built session; capture confirmation is a popover near the button. Superseded refinements: navigate-on-success (round 2), freeze-visible-window-as-from/to (round 3). | design.md D4/D7; requirements change log 2026-12-06 |
| REQ-db.migration-snapshots | Additive migration `00004` (`zoom_from`/`zoom_to`, goose `StatementBegin/End`-wrapped per repo convention); the 00003 `name` column is retained-but-unused (00003 already applied on dev DBs; the store neither reads nor writes it). | design.md → Postgres schema; review.md round-5 deviations |
| REQ-api.graphql-snapshots | `zoomFrom`/`zoomTo` on input + type (server validates both-or-neither, ordering, containment); `renamePlotSnapshot` + the `name` field deleted; replay boundaries render at **millisecond precision** (the round-3 deferred nit, directed fixed by Mark — truncates beyond ms, byte-identical round trip; `createdAt` keeps the second-precision display convention). | design.md → GraphQL surface; `convert.go` `snapshotTimeLayout` |
| REQ-ts.explore-deeplink | Unchanged from the PDR baseline. | — |
| (defect) US-ts.plot | **Resize reflow fix** (Mark's demo observation): dygraphs' two-argument `graph.resize(w, h)` writes inline px sizes onto the container, over-constraining the `absolute inset-0` plot box and starving the ResizeObserver; the zero-argument `graph.resize()` never pins. Regression spec covers shrink AND grow (proven red→green). | design.md → Frontend; review.md round 6 |

No scope changes: every row above is a discovered constraint, a tooling
finding, or Mark's direction during playtesting — the PDR's decisions (D1–D3,
D5, D6, D8–D10) stand as approved.

## Presented

Presented 2026-12-06 (OpenCode agent → Mark Saunders). Scope: the plot-link
slice — snapshot capture/replay through the Explore workspace, the RunInfo
deep-link, and the plot resize defect fix.

1. **Design + deviations.** D1–D10 implemented as designed; the five
   recorded deviations (table above) are all live-verified. The feature went
   through **two directed redesigns from Mark's own demo playtesting**
   (round-5 zoom viewport; round-6 naming removal + popover) — both recorded
   as requirements changes with the directing quotes, not silent drift.
2. **Code review record.** Six rounds, independent reviewer per round
   (register: [`review.md`](review.md)): round 1 backend (0/0/1/2), round 2
   frontend (0/1/4/3), round 3 fix batch (0/1/3 → CR-3-1..5), round 4 fix
   batch (0 new), rounds 5+6 combined closure review (0/0/2/4). Cumulative:
   **22 findings — 0 blockers, 2 majors, 8 minors, 12 nits; 21 fixed or
   closed, 1 recorded as a known residual (CR-5-1, below)**. The closure
   reviewer re-ran every gate and verified all eight areas sound, including
   that the round-4 closures survived the round-5/6 rewrites of the same
   code. **Gate passed 2026-12-06.**
3. **Verification.** Frozen addendum below (final tree `8ff4870`).
4. **Decision 1 — CR-5-1 residual (acceptance requested).** A double-
   navigation interleave (in-flight plot query → navigate to a snapshot code
   → navigate back to bare `/explore` before the lookup resolves) can strand
   `seriesStatus` at `'loading'`; Escape is re-entering any code or reloading.
   Both windows are sub-second, it pre-dates rounds 5/6, and it is narrower
   than the original CR-3-1 major — but it invalidates CR-3-1's invariant
   *comment* verbatim. **Mark's decision (2026-12-06): fix in a follow-up
   slice** — it stays recorded in the register as a known residual until
   the fix lands (branch off develop after this merge).
5. **Decision 2 — retired `name` column (confirmation).** The 00003 `name`
   column stays in the schema, unused (dropping it would need another
   migration for a cosmetic gain; the snapshot is fully immutable at the API
   level). **Confirmed (2026-12-06).**
6. **No-auth posture (inherited, no new decision).** Snapshot codes are
   unguessable citations, not access control (D8), consistent with the
   slice-2 standing constraint: no production deployment before the auth
   slice.

## Outcome

**Approved** (2026-12-06). The slice meets its design and requirements as
directed through the two playtest redesigns; review and verification are
complete (register: [`review.md`](review.md); frozen evidence: addendum
below). Decisions recorded:

1. **CR-5-1 — fix directed.** Mark chose to fix the double-navigation
   `'loading'` stranding in a follow-up slice rather than accept it; the
   residual stays recorded in the register until the fix lands.
2. **Retired `name` column — confirmed** (unused, kept because 00003 is
   applied).
3. **Merge — approved now:** `feature/plot-link` → `develop`
   (fast-forward); `master` stays behind until a release.

## Actions

- [x] CR-5-1 residual recorded + dispositioned — **fix directed** (CDR
      2026-12-06; follow-up slice off develop; register Notes).
- [x] Requirement statuses in `docs/requirements.md` flipped approved →
      implemented (the CDR gate the "approved until CDR/merge" rule held on
      has passed).
- [x] `docs/design/INDEX.md` row flipped approved → implemented.
- [x] Story statuses in `docs/user-stories.md` flipped (US-ts.snapshot,
      US-ts.snapshot-explore, US-ts.runinfo-explore → implemented & verified).
- [x] Merge `feature/plot-link` → `develop` (fast-forward only; `develop`
      @ `2159af5` is an ancestor) — approved 2026-12-06, executed as the
      ff of this commit; `master` stays behind until a release.

## Verification addendum (frozen at CDR — 2026-12-06)

Per [`docs/test-plan.md`](../../test-plan.md) → "Verification records", no
results log is committed; this section is the slice's frozen verification
record at review day. Final tree: `feature/plot-link` @ `8ff4870` (the
docs/register commits after it change no code).

**Backend (redata-server/):**

- `go build ./...`, `go vet ./...`, `go test ./...` green (all packages).
- Integration suites green against real Postgres 14 (`redata_test` on
  :55432 — the documented `redata-test-pg` container, recreated this round
  after the machine lost it; the compose dev DB was never touched): store
  **35 PASS** + graph **34 PASS**, 0 failures — including
  `TestPlotSnapshotZoomRoundTrip` (proves 00004 applies),
  `TestPlotSnapshotSurvivesRunDeletion`, the zoom validation table, and
  `TestPlotSnapshotsSubSecondTimestamps` (ms echo + the `.1239`→`.123`
  truncation case).
- `gofmt -l` clean on project code (vendor/ carries 36 pre-existing flags,
  identical pre/post).

**Frontend (redata-frontend/):**

- Vitest **90/90** (includes the CR-6-1 seeded-zoom-clearing test and the
  ms round-trip pass-through).
- Playwright e2e, **production path** (compose :8080, Go-served `dist`):
  **24/24 on the final tree `8ff4870`** — the plot-link suite (baseline
  round-trip with non-mutating repeatable capture, zoom capture + recipient
  initial viewport + Reset-zoom parity, unknown code, deleted-source loud
  failure, `?run=` deep-link, the round-6 resize regression, axe scans)
  alongside the run-management/search and timeseries/explore suites. The
  plot-link spec was re-run post-disposition-batch (7/7). The dev path
  (vite → proxy) ran 24/24 at the rebase checkpoint before rounds 5–6; the
  final tree was verified on the production path.
- Gates: eslint 0 errors (2 pre-existing registry warnings), prettier
  clean, `tsc -b && vite build` clean.

**Live smoke (`scripts/smoke_timeseries.py`, port-patched copy for :8080):**

- **ALL E2E CHECKS PASSED**: ingest → series values + gap check → unknown
  channel rejected → snapshot create + metadata equality → unknown-code
  null → **run deleted: `plotSnapshot` still returns the definition while
  the `series` query rejects the missing channels** — D2's loud-failure
  contract, proven live.

**Code review:** six rounds, independent reviewer — register
[`review.md`](review.md), gate passed 2026-12-06 (rounds 5+6 closure
review: 0 blockers / 0 new majors; all findings dispositioned).

**Known residual gaps (carried, disclosed):**

- **CR-5-1** (Decision 1): the double-navigation `'loading'` stranding —
  recorded, sub-second windows, reload-recoverable.
- No fetch timeouts anywhere in the frontend (pre-existing wart, recorded
  in the register's Notes).
- `toModelRun*` timestamps lack UTC normalization (pre-existing; the
  snapshot code is strictly more correct).
- The smoke script hardcodes its port and fixture path (a port-patched copy
  was used for :8080; fixing the script itself is unscheduled).
- `plotSnapshotQuery` still selects `createdAt` with no UI consumer since
  the strip's removal (harmless; the field stays on the type as capture
  metadata).
- The e2e chrome-absence assertion is keyed to the deleted strip's exact
  role+accessible name — a real regression guard against strip
  resurrection, though it cannot catch differently-named chrome (axe scans
  and the component's deletion carry the rest).
