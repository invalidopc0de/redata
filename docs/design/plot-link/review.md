# Plot Snapshots (plot-link) — Code Review Register

> Living during review rounds; freezes once the Phase 5 gate passes. The CDR
> cites this register.

Feature branch: `feature/plot-link` (base `41adf2c`) — reviewed
commit-by-commit in small batches; see Rounds
Reviewer: `coder` subagent (aptnet-ai/qwen4-35b-a3b) — independent, detection-only
Reviewed against: design.md @ 2026-12-06 (Approved; includes
"Implementation deviations"), `docs/requirements.md` (REQ-ts.plot-link,
REQ-ts.explore-deeplink, REQ-db.migration-snapshots, REQ-api.graphql-snapshots),
`docs/user-stories.md` (US-ts.snapshot server behavior; US-ts.snapshot-explore
loud-failure semantics), `docs/test-plan.md` (planned TEST-ts.plot-link)

## Rounds

| Round | Date | Diff | New findings (B/M/m/N) | Open at round end |
| ----- | ---- | ---- | ---------------------- | ----------------- |
| 1 | 2026-12-06 | `41adf2c..3bf1ba7` — backend chunk, 4 commits: `8cdd0a1` feat(store) migration 00003 + frozen-definition store + resolve-by-ids · `e7475ba` feat(graph) GraphQL surface (capture/get/rename + validation) · `1d0405c` chore(scripts) smoke round-trip (unrun by design; CDR runs it) · `3bf1ba7` docs(site) regenerated schema page | 0/0/1/2 | all three dispositioned and fixed same-day in `0c5b4c5`; closure re-verification rides the next round (frontend batch) |
| 2 | 2026-12-06 | `ecaf190..32243ce` — frontend chunk, 4 commits: `9db8c48` ops+codegen · `e76260e` one-click capture · `f75885b` Explore snapshot mode + strip + rename + e2e specs · `32243ce` `?run=` deep-link + reloadAtRange fix — plus closure verification of CR-1-1/2/3 (`0c5b4c5`) | 0/1/4/3 | all 8 findings dispositioned into the round-3 fix batch (plus the directed zoom-capture refinement); CR-1-x closures verified in code |
| 3 | 2026-12-06 | `a8dc94a..fba2d3b` — round-3 fix batch, 7 commits: `b8a6a73` CR-2-1/2/8 seed state machine + busy windows + announce · `5c95e17` zoom-aware capture (directed refinement) · `6bf1166` CR-2-4/6 name-clear + IME guard · `c4485d6` CR-2-7/5 call count + branch frozen-triple assertions · `654b013` CR-2-3 schema cap comment + regenerated schema page · `876b88e` CR-2-1 hardening (bare-/explore abandonment) · `fba2d3b` e2e echo-precision comparison | 0/1/3 | CR-2-1..8 all **verified fixed** (closed); new CR-3-1..5 (1 major / 1 minor / 3 nits) dispositioned — CR-3-4 fixed in the docs commit, the rest ride the round-4 batch |
| 4 | 2026-12-06 | round-4 fix batch — landed as `1eabc2c` + `6349e59` (post-rebase; pre-rebase `0c9ca61`/`40ce04c`): CR-3-1/3-5 seed settle + rollback unification · CR-3-2/3-3 op-path generation guards + capture-push guard · the reviewer's two repro tests adapted red→green — closure verification folded into the round-5+6 closure review | 0/0/0/0 | CR-3-1/3-2/3-5 closures **verified holding** by the round-5+6 reviewer (round-5/6 rewrote the same code); CR-3-3 closed superseded (redesign removed the push); CR-5-1 recorded against CR-3-1's invariant *comment* (residual, not the fix) |

## Findings

| ID | Round | Severity | Location | Finding | Refs | Disposition | Status |
| -- | ----- | -------- | -------- | ------- | ---- | ----------- | ------ |
| CR-1-1 | 1 | minor (gap) | `graph/convert.go` (`maxSnapshotChannels = 100`) vs `internal/series/series.go` (`MaxChannels = 20`) | The snapshot cap exceeded the series replay bound: a 21–100-channel snapshot could be created but never replayed (the open-time re-query is one `series` call, which rejects >20). UI cannot produce one (capture requires a successful series query); reachable only via direct API use. Design-level gap — D10 chose 100 without discussing the open path. | D10, D2, REQ-ts.plot-link; US-ts.snapshot-explore | fixed in `0c5b4c5`: cap aligned to `series.MaxChannels`; design D10 rewritten with the rationale (an unsplottable snapshot is now structurally impossible) | closed |
| CR-1-2 | 1 | nit | `scripts/smoke_timeseries.py` (metadata-equality ts assertions) | String comparison across two converters with different UTC normalization (`RunChannel.tsMin` pre-existing without `.UTC()`; `PlotSnapshotChannel` normalizes) — same instant can render differently on a non-UTC stack → spurious smoke failure. | smoke script; REQ-testing conventions | fixed in `0c5b4c5`: compares parsed instants (`parse_ts` helper) | closed |
| CR-1-3 | 1 | nit | `graph/convert.go` (`clampSnapshotBuckets`) | Clamp rules duplicated from the series package; a future policy change there would silently diverge capture from replay, breaking D10's "open-time re-query is identical to what was captured" guarantee. | D10 | fixed in `0c5b4c5`: `series.ClampBuckets` exported and shared by the query path and capture | closed |
| CR-2-1 | 2 | major | `src/pages/Explore.tsx:122-139, 199-243` | The seed state machine doesn't survive code changes: one `snapshotOutcome` slot + unguarded async commits → Back/Forward to a previously-fetched code strands the view in permanent "loading" over the wrong plot; a stale in-flight lookup can commit over the current code's state (capture → Back mid-seed). No test covers Back/Forward between codes; the code comment claims the opposite of the implementation. | D4/D7; US-ts.snapshot-explore | fixed in `b8a6a73` (+ hardening `876b88e`): per-code outcome record, generation-guarded async commits, re-apply-or-reseed on code change, Back/Forward + race Vitests — round-3 reviewer verified fixed | closed |
| CR-2-2 | 2 | minor | `Explore.tsx:319-322, 344-349, 386-389, 416-423` | Busy rules miss the capture/seed transition windows: plot operations stay enabled during a transition that will overwrite them → a stranded unremovable chip (removeChannel's `!target` silent no-op) or a silently swallowed add. Narrow windows, reload-recoverable. | US-ts.snapshot busy rule; repo convention | fixed in `b8a6a73`: `capturing` + derived `seeding` guard add/remove/reload/capture; buttons disable over the same windows — round-3 reviewer verified fixed | closed |
| CR-2-3 | 2 | minor | `redata-server/graph/schemas/schema.graphqls:75`; `design.md` GraphQL block + server flow; `docs/site/docs/api/schema.md:82` | CR-1-1's cap alignment left the contract docs stale: schema comment and design blocks still say ≤ 100 while the resolver rejects > 20 — a client would believe 21–100 channels are acceptable. | CR-1-1; D10; REQ-api.graphql-snapshots | design.md fixed in `a8dc94a`; schema comment + regenerated docs-site page in `654b013` — round-3 reviewer verified fixed | closed |
| CR-2-4 | 2 | minor (gap) | `src/components/SnapshotStrip.tsx:72-77`; `schema.resolvers.go:228-241` | The design-defined null-clears-name semantics have no UI path: an empty draft is rejected by the resolver, so a named snapshot can never return to "unnamed" through the UI — the journey fails loudly and dead-ends. | design.md D7 + deviation #2 | fixed in `6bf1166`: trimmed-empty draft submits `null` (clear) + "Empty clears the name" placeholder; unit-tested at strip and Explore level — round-3 reviewer verified fixed | closed |
| CR-2-5 | 2 | minor (test gap) | `e2e/plot-link.spec.ts:319-329` | The branch check never asserts the branch snapshot's frozen content — a buggy capture that froze the baseline instead of the modified session would pass. "Baseline unchanged" is verified only before the branch, not after. | test-plan branch check; D4 branching; US-ts.snapshot | fixed in `c4485d6`: branchUrl opened fresh, modified triple asserted via request-capture, baseline re-asserted after the branch — round-3 reviewer verified fixed | closed |
| CR-2-6 | 2 | nit | `SnapshotStrip.tsx:106-114` | Rename Enter handler lacks an IME-composition guard (`isComposing`) — Enter confirming a CJK candidate submits the pre-composition draft. | WCAG 2.2 AA input-method practice | fixed in `6bf1166` (+ unit test) — round-3 reviewer verified fixed | closed |
| CR-2-7 | 2 | nit | `Explore.test.tsx:395-401` | Seed test's comment claims "ran once" but asserts `toHaveBeenCalledWith` without a call count — a StrictMode double-fetch would pass. | — | fixed in `c4485d6`: call-count assertion mirroring the `?run=` idiom — round-3 reviewer verified fixed | closed |
| CR-2-8 | 2 | nit | `Explore.tsx:208-220, 719-732` | The not-found and lookup-error callouts get no polite `announce()` (the rename and capture paths announce both). Mitigated: Alert renders role="alert" (assertive) — consistent with the repo's callout pattern. | US-ts.snapshot-explore a11y | fixed in `b8a6a73`: polite announce on not-found/lookup-error landings (stale commits never announce) + tests — round-3 reviewer verified fixed | closed |
| CR-3-1 | 3 | major | `Explore.tsx:185/194` (silent stale drop) × `:286-297` (lookup-error) / `:299-308` (not-found) | **Guard-release deadlock:** a seed query in flight when the user navigates to an un-stored code that resolves not-found/error is dropped without committing status, and the first-seed error branches never reset `seriesStatus` → permanent `'loading'`: Reload/Snapshot/chip-remove disabled, frozen spinner, survives navigation to bare `/explore`, re-adds silently swallowed by the idempotency guard; only a page reload escapes. **Reproduced** with a passing test (reviewer's scratch copy). Regression introduced by `b8a6a73`/`876b88e` (pre-batch the stale commit landed and settled); the CR-2-2 test misses exactly this interleaving. | D error table ("unknown code → a normal, fully usable Explore"); US-ts.snapshot-explore; CR-2-2 | fixed in `1eabc2c` (post-rebase; pre-rebase `0c9ca61`): first-seed not-found/error landings settle the abandoned seed (mirror of the re-apply reset), **gated on the stranded precondition** (`seriesStatus === 'loading'`) so a settled prior plot survives — the literal unconditional reset would have broken the CR-2-2 seed-window test (author deviation, sound); invariant documented in the effect header; repro adapted red→green — closure **verified holding** in the round-5+6 review (a narrower double-navigation residual is recorded as CR-5-1) | closed |
| CR-3-2 | 3 | minor | `Explore.tsx:427-433` (add), `:476-482` (remove), `:516-520` (reload) — none pass `isStale`, unlike the seed path | **Plot-op commits have no generation guard:** an op in flight when the user navigates between Explore routes commits over the newly seeded code's state — **reproduced** (add on bare `/explore` → navigate → seed commits → late add resolves: the snapshot URL shows the bare session's channels under "Added … to plot"); remove's `onFailure` likewise rolls back the prior code's channels after the new code committed. Narrow window, recoverable; same class as CR-2-1 on the op path. | CR-2-1 class; D7 consistency contract | fixed in `6349e59` (post-rebase; pre-rebase `40ce04c`): add/remove/reload capture the generation token at call time and pass `isStale`; dropped ops commit/rollback/announce nothing; the token is deliberately NOT bumped on bare navigation (a bump would drop an in-flight seed with nothing on the bare route to settle it — reintroducing the CR-3-1 class); repro adapted red→green — closure **verified holding** in the round-5+6 review | closed |
| CR-3-3 | 3 | nit | `Explore.tsx:595` | `capturePlot`'s `navigate()` is unguarded: Back **during** the capture mutation is overridden by the post-mutation push to the snapshot URL. End state self-consistent, but the Back intent is silently lost. | D7 | fixed in `6349e59`: `capturePlot` records the location key at start and skips the push when it changed (Back wins; clipboard copy + announcement kept); **superseded by the directed zoom-viewport redesign** — capture will no longer navigate at all, and the push + guard are removed together in the round-5 batch | closed (superseded) |
| CR-3-4 | 3 | nit | `design.md:463-465` | The Approved design's Frontend bullet named `getVisibleXRange` as the capture primitive; that primitive cannot detect "not zoomed" (never null). The implementation correctly uses the isZoomed-gated `getZoomedXRange` (`TimeseriesPlot.tsx:70-75`), verified against dygraphs 2.2.2 source by the round-3 reviewer. | design D7/Frontend | design bullet corrected in this docs commit (`getZoomedXRange` + the isZoomed rationale) | closed |
| CR-3-5 | 3 | nit | `Explore.tsx:320-326` vs `:253-260` | First-seed found-failure rolls back to `prevChannels`/`prevRange` — which can be **another code's** plot state under the new URL — while the re-apply path rolls back to EMPTY for exactly that reason; the "returns to a normal, empty Explore" comment is only true when the prior session was empty. Internally consistent and recoverable, but the two paths should share one semantics or the comment should say why. | D4/error table; CR-2-1 rationale | fixed in `1eabc2c`: unified on **rollback-to-EMPTY** for both seed-failure paths (coordinator direction); the "returns to a normal, empty Explore" comment is true by construction; live-mode add/remove rollbacks untouched; test red→green — closure **verified holding** in the round-5+6 review | closed |

## Notes

- **CDR prerequisite (round-1 gap) — CLOSED 2026-12-06:** `scripts/
  smoke_timeseries.py` ran live against the docker-compose stack (:8080, via
  a port-patched copy — the hardcoded 18090 remains the pre-existing quirk
  above) — **ALL E2E CHECKS PASSED**, including the snapshot section:
  metadata equality, rename + unknown-code null, and the centerpiece
  "snapshot survives run deletion; series rejects missing channels" (the
  live proof of the no-FK guarantee and D2's loud failure). Evidence
  freezes into the CDR verification addendum. The production-path e2e
  (compose-served bundle) runs after the round-3 fix batch redeploys.
- **Directed refinement (Mark, 2026-12-06, playing with the feature):**
  capture must maintain the user's current zoom window — "snapshots should
  not reset zoom - they should maintain the same range that user is
  currently zoomed into." Recorded in REQ-ts.plot-link (change log),
  US-ts.snapshot, and design.md (D7 / capture flow / diagrams); implemented
  in `5c95e17` (e2e-proven) with the round-3 batch.
- **Round-3 author notes (2026-12-06):**
  - **Deviation — zoom detection:** the reviewer's suggested
    "getVisibleXRange returns null when unzoomed" does not hold —
    dygraphs `xAxisRange()` never returns null (unzoomed it is the data
    extent, which for a bucketed axis ≠ queriedRange). The author added
    `getZoomedXRange()` to the plot handle via the typed public
    `isZoomed('x')` (`dateWindow_`); `getVisibleXRange`/`reloadAtRange`
    untouched. Round-3 reviewer: assess.
  - **Deferred nit (author-flagged) — sub-second echo:** pixel drags
    produce ms-precision capture ranges, but `toModelPlotSnapshot`
    serializes `from`/`to` with `time.RFC3339` (second precision), so the
    open-time re-query replays the window to within ≤1s per edge
    (visually irrelevant; storage keeps full timestamptz precision).
    Deferral rationale: repo-wide second-precision rendering convention
    (tsMin/tsMax likewise); e2e compares floored-to-second (`fba2d3b`).
    A ms-precision echo is a one-line fix if the owner wants it — surface
    at CDR for acceptance.
  - **Hardening beyond the register (`876b88e`):** the stale-commit guard
    also drops lookups abandoned by navigating to bare `/explore` (a
    hijack window present since the round-2 implementation).
  - **Gates at batch head:** lint 0 errors (2 pre-existing warnings),
    format ✓, build ✓, unit **82/82** (71 existing + 11 new), e2e
    **24/24** dev-path against the live compose stack (:8080). The first
    e2e run caught the echo-precision quirk above (23/24 → fixed in
    `fba2d3b`). Production-path e2e runs post-redeploy (coordinator).
- **Production-path e2e — PASSED 2026-12-06:** the full suite (24/24,
  35.1s) ran against the compose-served production bundle on :8080 after
  the round-3 rebuild — every plot-link spec (baseline round-trip with
  request-capture, zoomed capture, unknown code, deleted source, rename
  journey, `?run=`, axe in snapshot mode) included. Evidence freezes into
  the CDR verification addendum; the plan re-runs against the final tree
  at verification.
- **Round-3 reviewer assessments (2026-12-06):** all CR-2-1..8 verified
  fixed with evidence (closed). `getZoomedXRange` deviation: **sound** —
  verified against dygraphs 2.2.2 source (`isZoomed('x')` ⇔ `dateWindow_`
  set; `xAxisRange()` never null); conversion identical to `reloadAtRange`;
  graph recreation on series change clears the zoom, so post-requery
  capture correctly freezes the queried range. Deferred ms-echo nit:
  **deferral acceptable** — matches the repo-wide second-precision
  rendering convention; storage keeps full timestamptz precision; a ms
  echo would make `from`/`to` the schema's only sub-second timestamps.
  **CDR caveat to surface:** at maximum downsampling (10k buckets over a
  short window) the ≤1s truncation spans several buckets — visually
  irrelevant for citations.
- **Round-3 repro tests:** the reviewer's two passing repro tests live in
  a scratch copy (`/var/folders/zy/pc_ggv8j6n3gtsx3h9gc8mmm0000gn/T/
  opencode/cr3-repro/src/pages/Explore.test.tsx`, describes "REPRO" /
  "REPRO 2") — the round-4 batch adapts them into the repo's Vitest.
- **Pre-existing (recorded, not gated):** no query timeouts anywhere — a
  hung `fetchSeries` leaves the plot in `'loading'` (predates this
  feature); plus the earlier notes (UTC normalization on `toModelRun*`,
  smoke-script hardcoded port). Round-4 note: any *navigation* now settles
  the loading state (CR-3-1), widening the escape beyond pre-feature.
- **Rebase note (2026-12-06):** `feature/plot-link` rebased onto
  develop@`2159af5` (runs-search-nav: Search merged into the Runs page,
  RunFilterBar, `/search` redirect, left-justified nav) — zero conflicts.
  **All shas cited in this register predate the rebase** and refer to the
  pre-rebase history (identical commits, rewritten shas — recoverable via
  `git reflog` / `git log --grep=<subject>` until GC). Post-rebase heads:
  round-4 batch = `1eabc2c` + `6349e59`. Post-rebase gates green:
  go build/vet/test · lint 0 errors (2 pre-existing warnings) · format ·
  build · **unit 98/98** (87 + 11 from develop's `runFilters`); full
  dev-path e2e re-running (coordinator).
- **Directed redesign (Mark, 2026-12-06, playing with the deployed demo):**
  three notes define the zoom-viewport batch. (1) Capture must not redraw
  or modify the user's current view — "a snapshot is just capturing
  metadata about the current view. it should not modify the user's current
  view." (2) "The query range should be the same after a snapshot for the
  current user and even for the snapshot. In addition to the query range,
  store the zoom timestamps so that the same graph is zoomed into the same
  times when the user shares the snapshot" — `from`/`to` revert to the
  QUERIED range; the zoom window moves to dedicated nullable
  `zoomFrom`/`zoomTo` (migration `00004`, additive — `00003` already
  applied on the dev DBs); the recipient is seeded at the queried range
  with the frozen zoom as the initial viewport; Reset-zoom parity for both
  users. (3) "the current user doesn't need to navigate to the snapshot -
  they should be able to create and copy the snapshot as many times as
  they'd like from the current page" — capture is non-navigating and
  repeatable (clipboard + announce only). This supersedes D7's
  navigate-on-success and the same-day "freeze the visible window as
  from/to" refinement (`5c95e17`), which conflated the two ranges;
  CR-3-3's push guard is removed with the push. Requirement/stories/design/
  test-plan updates are committed alongside this note; implementation
  rides the round-5 batch.
- Frontend-chunk test items (Playwright baseline round-trip, Vitest
  seeding/rename/`?run=`, axe scans, the `reloadAtRange` rollback fix) are
  absent by scope — they belong to round 2's diff.
- Pre-existing issues the round did not count (recorded for whoever touches
  those lines next): `toModelRun`/`toModelRunChannel`/`toModelIngestJob`
  render timestamps without UTC normalization (the new snapshot code is
  strictly more correct); the series service resolves channels one-by-one
  (the capture path's batched query is better); the smoke script's
  hardcoded `localhost:18090` + `/tmp/fixture600.parquet`.

### Round 5 — zoom-viewport batch (implemented + gates green; closure verified in the round-5+6 review)

- Implementation (post-rebase, on top of the docs commit `52f5a41`):
  `d1a0968` (server: migration `00004`, store + GraphQL `zoomFrom`/`zoomTo`,
  resolver validation — both-or-neither, ordered, within `[from,to]`),
  `f3cc554` (docs-site schema resync), `c66f396` (frontend: capture pushes
  removed — CR-3-3 retired with them; queried range + zoom window sent
  separately; seeded initial viewport via dygraphs' typed `dateWindow`
  constructor option), `e4be6d9` (ms-echo fix: replay boundaries rendered
  at millisecond precision — the deferred round-3 nit, directed fixed by
  Mark 2026-12-06; `createdAt` deliberately kept at display precision).
- Gates: go build/vet/test ✓; integration tests **8/8** against the
  recreated `redata-test-pg` container (the container had been lost with the
  machine; recreated per the documented `docker run` in
  `postgres_integration_test.go`); `TestPlotSnapshotZoomRoundTrip` proves
  00004 applies; frontend lint 0 errors, format ✓, build ✓, Vitest
  **102/102** ✓. Playwright e2e + compose redeploy ride with the round-6
  batch (parent runs them on the final tree).
- Deviations recorded by the implementer: 00004 wraps its ALTER in goose
  `StatementBegin/End` (repo convention); initial viewport via the typed
  `dateWindow` option rather than post-hoc `setDateWindow` (typings lack
  the method; same `dateWindow_` effect at creation); Reset-zoom parity
  asserted with a 2.5 s tolerance in e2e (axis floors to bucket
  boundaries; the fixture's buckets are ≈0.5 s — 599 s / 1200 — the
  register's earlier "1 s" wording was off, corrected per CR-6-5); clipboard-refused fallback wording referenced the strip —
  mooted by round 6 (the popover carries the fallback).
- **Directed round-6 changes (Mark, 2026-12-06, second demo pass):**
  (1) naming removed entirely — "maybe we just remove the naming
  functionality all together? because one a user start editing it, it's not
  even the same snapshot anyway" → snapshots fully immutable;
  `renamePlotSnapshot` + the `name` field deleted (unused 00003 column
  stays); (2) the provenance strip / "header that appears with the
  snapshot" is replaced by a small **popover** near the Snapshot button
  (confirm + Copy-link fallback; the link is already on the clipboard); the
  recipient view is **indistinguishable** from a self-built session —
  "It's more like a 'hey look at this!' and then be able to get to the same
  view"; (3) defect: "the plot view isn't responsive to window resizes" —
  reproduce, root-cause, fix, regression-test (TimeseriesPlot already has
  the ResizeObserver + `graph.resize` machinery, so the cause is
  subtler). Requirements/stories/design/test-plan updated in the round-6
  docs commit; implementation rides the round-6 batch, then the closure
  review covers rounds 5+6 together.

### Round 6 — naming removal, strip → popover, resize fix (implemented; closure review passed)

- Implementation: `718a766` (naming removed end-to-end — schema/resolver/
  store/codegen/docs-site/smoke; `name` gone from the GraphQL type + Go
  model, 00003 column retained-but-unused; SnapshotStrip deleted; Radix
  non-modal capture popover with the Copy-link fallback; recipient view
  chrome-free) and `9531059` (resize fix). Vitest count moved 102 → 89:
  the strip/rename tests were deleted with their behavior (the reviewer
  verified the deletions correspond to deleted behavior, no coverage
  holes).
- **Resize root cause (verified against dygraphs 2.2.2 source):** the
  observer callback used the two-argument `graph.resize(w, h)`, which
  writes inline px sizes onto the container — on the plot's
  `absolute inset-0` container that over-constrains the box and pins it,
  so the observer never fired again and dygraphs' own zero-arg
  window-resize handler no-opped on the pinned width. Fix: zero-argument
  `graph.resize()`. Proven red→green (viewport 1280→800: pane 678→463 px,
  canvas stuck at 678 pre-fix); the regression spec covers shrink AND
  grow.
- Closure review (rounds 5+6 together, fresh reviewer, all gates
  re-run): **0 blockers, 0 new majors**; all eight verification areas
  sound (zoom correctness, non-mutating capture, ms-precision incl.
  truncation-verified and no missed echo path, naming-removal
  cleanliness, popover a11y, resize root cause, register closures hold,
  test quality). Findings + dispositions:
  - **CR-5-1 (minor, pre-existing residual):** a double-navigation
    interleave (in-flight query → navigate to code → navigate back to
    bare before the lookup resolves) can strand `seriesStatus` at
    `'loading'`; Escape is re-entering any code or reloading. Narrower
    than the original CR-3-1 major and pre-dating rounds 5/6, but it
    invalidates CR-3-1's invariant *comment* verbatim (a seed superseded
    by navigation-to-bare is dropped without settling). **Disposition:
    recorded as a known residual here** (with the no-timeout warts);
    the CR-3-1 closure stands for the tested interleavings. A future
    slice may settle stranded status in the bare branch. **Mark's CDR
    decision (2026-12-06): fix directed** — follow-up slice off develop.
    **Landed: `9a20854`** (2026-12-07; see the follow-up section below —
    residual closed).
  - **CR-6-1 (minor, test gap):** the prop-clearing discipline's
    negative half (no stale zoom on later recreations after a ZOOMED
    seed) was unpinned. **Fixed in `8ff4870`** — new Vitest: zoomed seed
    → user operation → last graph's `dateWindow` is null.
  - **CR-6-2 (nit):** truncation-beyond-ms (`.1239` → `.123`) wasn't
    pinned. **Fixed in `8ff4870`** — case added to
    `TestPlotSnapshotsSubSecondTimestamps`.
  - **CR-6-3 (nit):** stale "rename/capture paths" comments. **Fixed in
    `8ff4870`** (capture/lookup).
  - **CR-6-4 (nit):** `captureAndWaitUrl` misnomer post-round-5.
    **Fixed in `8ff4870`** (`captureViaClipboard`).
  - **CR-6-5 (nit):** "1 s bucket boundaries" wording wrong (≈0.5 s at
    599 s / 1200). **Fixed in `8ff4870` + this register** (the round-5
    deviation note above corrected).
- Parent verification on the final tree (`8ff4870`): compose rebuilt;
  **production-path e2e 24/24** (incl. zoom capture + resize regression);
  smoke (port-patched, :8080) **ALL E2E CHECKS PASSED** (snapshot
  `prkeg3s7wa` survived run deletion while `series` rejects the missing
  channels — D2's loud failure, live); post-disposition gates: go
  vet/test targeted PASS, Vitest **90/90**, plot-link e2e 7/7, lint 0
  errors, format, build.

### Follow-up — CR-5-1 fix (2026-12-07; landed, reviewed, residual closed)

- Fix: `9a20854` `fix(frontend): bare-entry settle releases a stranded
  'loading' status (CR-5-1)` on `fix/cr-5-1-seed-stranding` (off develop
  @ `dbf23ed`), ff-merged into develop after review.
- Mechanism: a gated settle in the seed effect's bare branch — fires only
  when `seriesStatus === 'loading'` AND the newest loader's generation
  token (`lastLoadGenRef`, recorded in `loadSeries` beside the `'loading'`
  set) is superseded by the current `snapshotGenRef` — meaning every
  in-flight loader is stale and none can settle (the busy rule forbids a
  newer op while stranded). Settle value: `series !== null ? 'ok' : 'idle'`
  (what the surviving state shows). **CR-3-2's no-bump decision untouched**;
  the CR-3-1 invariant comment restated truthfully (code route: the
  superseding seed's landing settles; bare: the entry settle does).
- Verification: three new Vitests reproduce the reviewer's exact interleave
  — proven **red pre-fix by execution** (frozen overlay spinner / swallowed
  re-add) and **green post-fix**; a naive status-only settle fails the
  no-clobber guard test, so the generation gate is genuinely pinned.
  Independent review re-ran the gates (Vitest **93/93**, eslint 0 errors,
  prettier, build ✓) and walked all six claims — verdict: **ff-merge YES**
  (0 blockers / 0 majors).
- **Accepted residuals of the fix (record-only, reviewer nits N-1..N-3):**
  - N-1: a dropped *optimistic remove* leaves the removed channel's chip
    over the surviving series; its remove button is a silent no-op until
    re-add or Reload-at-range (which re-queries the reduced set). The
    settle cannot distinguish op types from the token to roll back
    correctly; pre-fix state was a hard strand over the same residual.
  - N-2: a dropped *first seed* (triple-navigation interleave) settles to
    `'idle'` with invisible optimistic `plotChannels`; strictly better than
    the permanent strand, self-heals on the first successful add.
  - N-3: stranding out of status `'error'` settles to `'ok'` with the stale
    `seriesError` callout until the next load clears it. Cosmetic,
    self-healing.

## Gate

- [x] All blockers fixed (or user-approved deferrals recorded)
- [x] All majors fixed, or deferred with rationale presented at CDR
- [x] All minors/nits dispositioned (CR-5-1 recorded as a known
  residual; CR-6-1..5 fixed in `8ff4870`)
- Escalated to user: none

**Gate passed: 2026-12-06** (rounds 5+6 closure review) — CDR may proceed.
