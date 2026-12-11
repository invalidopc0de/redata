# Reviews — review register

## The at-risk build (night 2026-12-11→12)

Mark's night direction: build at risk, decisions documented for the
morning report. Four commits atop 409f560, per
`design.md`'s twelve decisions:

| commit | scope |
|--------|-------|
| `124578a` | server: migration 00016, ReviewStore, GraphQL lifecycle + queries, D3 aggregate |
| `69fba3e` | client: create_review / record_check / finish, redata.review_sink, v0.4.0 |
| `450d374` | frontend: /reviews board (D4/D5/D11), Run info Reviews section (D6), nav tab |
| `d5fb1d4` | e2e (8 pins) + scripts/seed_demo_review.py (ran once; live on pf07-flight-v6) |

- **Gates:** go build/vet/test (store integration against the
  documented redata-test-pg); tsc; unit **504/504** (488 + 16); lint at
  the 2-warning baseline; client pytest **105** (90 + 15); full e2e
  **95/95, 0 skipped** (87 + 8), independently re-run by the
  orchestrator at landing.
- **Derived verifications (D2/D3):** `review(id:)` returns
  `verifications { name status firstRecordedAt checks { … } }` with no
  verifications table — the resolver groups check rows (recorded_at →
  verification → check; first appearance IS first-recorded) and derives
  status via the D3 rule in graph/reviews.go, table-tested across every
  branch, precedence chain, and unknown-status rejection.
- **Natural key (D8):** no surrogate id on redata_review_checks;
  identity is UNIQUE (review_id, verification, "check", params,
  recorded_at) — `check` quoted, a Postgres reserved word. params is
  jsonb NOT NULL DEFAULT '{}' so the constraint covers it (NULL params
  would defeat it); jsonb equality is semantic, so key-order-normalized
  retries still collide (integration-pinned). Upsert is
  INSERT … ON CONFLICT DO NOTHING plus read-back (first write wins).
  recordedAt is optional on the wire; absent means the server clock —
  a non-idempotent retry, documented; the adapter always supplies the
  event timestamp.
- **Client (D1):** three plain write methods, zero pyreviewer;
  `redata.review_sink.ReDataSink` behind a guarded ImportError — with
  pyreviewer installed it subclasses the Sink ABC (nominal validation
  passes), without it the class stands alone (verified: `_Sink is
  None`). Dispatch is duck-typed so tests drive the same path with
  synthetic events; a duplicate review_started reuses the existing
  review (adapter-side dedup — createReview has no natural key).
- **Forced choices (all in commit bodies):** params NOT NULL DEFAULT
  '{}' · recordedAt optional · finishReview overwrites an
  already-complete review · wire statuses RUNNING/COMPLETE only
  (pyreviewer's PENDING never crosses) · run populated by query
  resolvers · review times at TsBoundLayout (µs) · JSON-string payloads
  validated as objects · no delete mutation in v1 · client surface is
  the three write methods only · verification selection is local state
  with auto-select · Run info section fetches on mount (D4 polling is
  the board's) · seed review stays RUNNING and exercises four aggregate
  paths (D12's three plus pass).
- **The four open questions stayed open** (design.md): zero-check
  running reviews, the trailing finished window, warning-as-status vs
  badge (the build adds a check-level badge WITHOUT changing D3's
  aggregate — recorded, the question still stands), run-section
  recency.

## Code review (overnight, read-only)

Dispatched against the four commits with the design and pyreviewer's
model.py as contracts; findings register appended on its wake.

Orchestrator independent re-runs at record time: fast gates 504/504,
tsc, client pytest 105, go build/vet clean; full e2e independently re-run
at record time: 95/95 passed.

## Code review register (overnight, read-only; subagent, gates re-run
in a clean clone at d5fb1d4)

Verdict: **ready for the morning CDR, no blockers.** Two majors on the
agenda; six minors and one nit dispositioned or fixed below.

| ID | Sev | Finding (abridged) | Disposition |
|----|-----|--------------------|-------------|
| CR-r1-1 | major | US-review.board's AC says column 1 "selects the first"; the board never auto-selects and the e2e pins the opposite — an unrecorded deviation | FIX in the follow-up round: auto-select the first running review when no `?review=` is present; the e2e pin flips with it. Not an AC amendment — the AC wins |
| CR-r1-2 | major | the three review mutations carry no role gate — any logged-in user, viewer included, may create/record/finish any run's review; the auth design says "roles gate writes" | CDR AGENDA: Mark ratifies "no role gate in v1" or schedules the editor gate (`targetForRun` + `requireRole` already exist). Recorded, not silently changed |
| CR-r1-3 | minor | the poll tick refetches the paused detail query with `id: ''` every 3s (urql refetch bypasses pause) — real traffic and server error noise per open board | FIX in the follow-up round: guard the refetch on a selection |
| CR-r1-4 | minor | the adapter's duplicate-review_started dedup is check-then-act outside the lock; safe only while pyreviewer serializes events | Dispositioned with rationale: the assumption is stated in code; hardening (per-key in-flight lock) is a follow-up candidate if pyreviewer's fan-out slice changes threading |
| CR-r1-5 | minor | a start-time create failure poisons the stream (every later event LookupErrors into sink_errors; the review never appears) | Dispositioned: it is pyreviewer's best-effort sink contract and the docstring says so; a create-path retry is a follow-up candidate that first wants producer-keyed idempotency on createReview |
| CR-r1-6 | minor | seed idempotency is by name; a mid-seed failure leaves a partially seeded review forever | Dispositioned: demo-tool scope, low stakes; the morning artifact is re-seedable by hand today |
| CR-r1-7 | minor | the test-plan matrix had no rows for the four REQ-review.* requirements | FIXED at record time (matrix rows added) |
| CR-r1-8 | minor | nothing pins the D3 aggregate's RENDERING mapping — swapping ERROR and WARNING style entries passes every test | FIX in the follow-up round: one FE unit assertion per aggregate status (sr-only label) |
| CR-r1-9 | nit | three ruled section comments in new client code — file-consistent with the existing pattern in those files | Dispositioned only: convention wins within a file; a sweep would be a separate housekeeping commit |

Observations carried to the report: the cold-start polling gap (a board
opened with zero running reviews never begins polling — inherent to
D4's letter, a CDR mention); prettier fails repo-wide and is in no hook
(not a slice defect); `createReview` has no natural key so a plain-client
retry duplicates (adapter dedup covers the pyreviewer path; D8 scopes
idempotency to recordCheckResult — recorded); open question Q4 is
effectively committed to "all reviews" by the unbuilt limiter — the
morning should confirm.

## Fix round (2026-12-12): `66a975a`

The three actionable findings, fixed and pinned:

- **CR-r1-1:** the board auto-selects column 1's first running review
  when no `?review=` is present; the selection lands in the URL via
  `replace` (shareable landing state, one source of truth for the
  detail query and `aria-current`), the deep-link path untouched, and an
  empty `?review=` counts as no selection so the detail query can never
  run with `id: ''`. The flipped e2e pin asserts the first running
  review's `aria-current`, its first verification auto-selected, and
  column-3 content rendering without any click — the old "Select a
  review." prompt is gone and its count of 0 is the regression signal.
  The fixture's live review carries a pinned past `started_at` so the
  auto-selection is deterministic against the seeded demo review.
- **CR-r1-3:** the poll tick guards the detail refetch on a selection;
  the unit pin holds the selection absent through a `useSearchParams`
  override because auto-select makes the no-selection state otherwise
  unreachable through real navigation.
- **CR-r1-8:** one assertion per aggregate status (fail / error /
  warning / pass / skip) covering the sr-only label AND the icon's tone
  class — swapping any two STATUS_STYLE entries now fails.

Gates: tsc; unit **507/507** (504 + 3); lint at baseline; full e2e
**95/95, 0 skipped** against the docker-rebuilt stack (the first
post-flip run failed on the stale baked bundle — the reason the gate
mandates the rebuild). Client code unmoved.

CR-r1-2 (the role gate) untouched by design: it is the morning CDR's
agenda.

Orchestrator independent re-runs at record time: fast gates 507/507,
tsc, lint at baseline; full e2e independently re-run at record time:
95/95 passed.

## Morning feedback, 2026-12-12: board redesign, mockup-first

Mark, after the morning read:

1. No "Reviews" page title — the nav bar already says where we are.
2. Verifications and checks should be grouped together with review
   details (started, how long it's been running, the client-provided
   key/value properties) — "almost similar to how the run browser page
   is set up": a list pane plus a detail pane, not three peer columns.
3. Typically 10-20 checks per verification — the detail pane must carry
   that density.

Direction: mockup first, iterate on the mockup. This register entry
records the feedback; the design amendment follows the approved mockup.

## Board redesign (amendment A1): `47a781f`

The two-pane shape of the approved mockup, built and gated:

- **Gates:** tsc; unit **511/511** (507 + 4 net; the board suite went
  14 → 18 tests); lint at baseline; e2e **96/96, 0 skipped** (95 + 1
  net: the retired verification-selection test split into header pins
  and section-fold tests) on the docker-rebuilt stack. Client and
  server code did not move.
- **No page title**; left pane = running reviews grouped by run; right
  pane = the detail: header (name, status badge, started/running/schema
  mono stamp, per-status chips, metadata properties grid) over
  collapsible verification sections with nested, expandable checks.
- **Chips compute client-side** from the check rows `review(id)`
  already returns — fail counts error-severity FAILs, warning counts
  warning-severity FAILs (D3's split), error/skip/pass take status,
  total is the partition sum. No server field, no schema change.
  Verified live: 53 checks / 41 pass / 2 fail / 1 error / 1 warning /
  8 skip — the mockup's arithmetic exactly.
- **Default expansion:** seeded at mount from the first verification
  whose aggregate is FAIL or ERROR, else the first; the pane is keyed
  by review id, so switching reviews restarts from the default while a
  poll refetch of the same review preserves what the reader opened.
- **A11y:** always-mounted regions hidden when folded, so `aria-controls`
  never dangles; sections and check rows are buttons with
  `aria-expanded`; axe passes on board, detail, and Run info.
- **Seed:** 53 checks over four verifications (14/12/16/11 — all inside
  the 10-20 band), check names from pyreviewer's catalog classes across
  the five family modules, messages in pyreviewer design A-3's verbatim
  shapes, metadata carrying the mockup's four property keys. The exact
  deletion before re-seeding: review `6858a48b…` (4 check rows + 1
  review row); the new review is `9db8dbc9-fda1-4db8-bc37-62f7f1b3b338`.
- **What resisted:** Playwright strict mode collided with the truncated
  row message carrying the same text as the expanded paragraph (pins
  scoped to the region id); two run-browser e2e failures in the first
  full run were load flakes (pass in isolation and on re-run — noted,
  not chased); the properties-grid key order follows the server's jsonb
  order (deterministic, the run-browser's idiom — the mockup's order is
  content, not contract).

Orchestrator independent re-runs at record time: fast gates 511/511,
tsc, lint at baseline; full e2e independently re-run at record time:
96/96 passed.

## Offense-anchors round (amendment A2 + addendum): `8bd6650`, `08f2985`, `724d0f2`, `13ff7c6`, `3189b94`

- **Gates:** unit **535/535**; tsc; lint at baseline; e2e **106/106,
  0 skipped** (102 + 4 new) on the rebuilt image; go and client pytest
  untouched since their green runs at `8bd6650`.
- **`8bd6650` (server + client):** the offenses jsonb column with the
  overflow count, recordCheckResult accepting offenses, the review
  query returning them per check row; the client's record_check param
  with the author guidance in its docstring; the sink adapter reading
  the documented details key.
- **`08f2985` (board + jump):** chips on check rows (collapsed count
  with the raw total, show-all past 8), the Explore jump with additive
  params, point anchors widened ±30 s and clamped to the run, the
  dismissible provenance line.
- **`724d0f2` (two e2e-caught defects):** the mark layer's
  ResizeObserver keyed on the window alone — but marks arrive after the
  window (rows commit first), so the lane stayed empty; and the chip
  clock's text used `--primary` (a button-background token that fails
  4.5:1 on the pale tint in both themes), moved to the app's
  accessible-text `--link` token.
- **`13ff7c6` (seed):** the demo review's bad-channel check carries 40
  anchors in six merged bursts plus four lone points, offsets resolved
  against the channel's tsMin at seed time; the old review replaced via
  recorded SQL (in the commit message); the new review verified at 40
  anchors with offensesTruncated 0.
- **`3189b94` (e2e):** offenses.spec — collapsed raw total + show-all,
  chip jump landing (URL params verbatim, row present, first axis label
  at the span start, lane band, provenance dismissal), the wall over
  the params surface, axe with chips open.
- **Constants and homes:** `OFFENSE_MERGE_GAP_MS = 5000` in
  `src/api/offenses.ts`, configurable via the mergeOffenses parameter
  (a test pins widening to 30 s without touching callers);
  `POINT_JUMP_WINDOW_MS = 60_000`; provenance dismissal lives in
  sessionStorage keyed by check name, chosen over per-mount so a
  remount cannot resurrect a dismissed line.
- **What resisted:** Explore's jump params versus the existing `?run=`
  effect (additive coexistence works, but addChannels' view fallback
  reads the synchronous seededZoom mirror at commit time — forcing a
  two-pass set-window-then-add); Strict-mode text collisions on the
  provenance and chip locators (scoped to span filters and accessible
  names); docker serving a stale container until `--force-recreate`
  preceded `--build`.

Orchestrator independent re-runs at record time: fast gates 535/535,
tsc, go build/vet clean; full e2e independently re-run at record time:
106/106 passed.

## A3 follow-up (offenses in the inspector): `5e971fd`, `9413a18`, `5987430`, `2e16b68`

- **Gates:** unit **555/555**; tsc; lint at baseline; e2e **110/110, 0
  skipped** (106 + 4 A3 pins); go 10/10 packages; the docker bundle
  md5-verified against a fresh local build.
- **Implementation:** `mergeReviewOffenses` / `offenseSpanKey` /
  `OffenseSpanView` in src/api/offenses.ts; the `RunReviewOffenses`
  operation; `TagOverlay.offenseBands`; RowPanel/RowStack wiring; the
  inspector's OffensesSection with its session state.
- **Band layering:** offense bands render inside TagOverlay's existing
  always-mounted overlay — after the tag-span band block, before the
  point markers — decorative (`aria-hidden`, no handlers, no focus), so
  tagMode placement gestures pass through and the A2 lesson of 724d0f2
  was sidestepped by design: no new observer, no mount-time geometry
  race. Distinct data attributes keep the three band sources
  separable; the annotations toggle gates the tag feeds only, the
  offenses toggle is separate session state, so neither moves the
  other's bands.
- **Cleared state:** sessionStorage `redata:explore-offenses-cleared`
  ({runId: spanKey[]}, keyed by the same offenseSpanKey as the chips)
  and `redata:explore-offense-bands-hidden` ({runId: boolean}).
- **`9413a18`:** the plural `Reviews(runId:)` resolver now derives
  verifications per review (mirroring the singular resolver) — the
  list/detail split was intentional but A3's query drills through the
  list; pinned in TestReviewQueries; `runningReviews` left at its
  lightweight shape as its test pins.
- **`5987430`:** the jump-provenance line's text token moved to the
  accessible-text link token — axe contrast, first measured by A3's own
  pin.
- **`2e16b68`:** four e2e pins in offenses.spec plus the operation
  allowlist update.
- **What resisted:** the plural-resolver gap surfaced only at e2e; two
  locator snags (the `restore` substring matching the "Restore all
  cleared" footer; focus-selects legitimately firing RunReviewOffenses
  in the allowlist test); three run-browser flakes on the first full run
  that cleared on re-run.

Orchestrator independent re-runs at record time: fast gates 555/555,
tsc, go build/vet clean; full e2e independently re-run at record time:
110/110 passed.

## Micro-round (amendments A4 + A5 + version endpoint): `8d74182`, `b2d4fdf`, `1b0e06e`

The last build before the pause (Mark, 2026-12-12: "wrap this up right
now" — the client meeting; RBAC integration deferred to the next slice).
Three commits, each gated before the next; the orchestrator implemented
them directly when the coder child's model provider became unreachable
(`ECONNREFUSED 10.7.30.101:8000`), so the child's round never landed.

- **Gates:** unit **571/571**; tsc; lint at the 2-warning baseline; go
  build/vet/test clean; full e2e **116/116, 0 skipped** (110 + 6 pins)
  on the rebuilt, version-stamped image. Client pytest untouched (no
  client code moved).
- **`8d74182` (A4 — the board lists every review):** column 1 carries
  every review, running and complete, grouped by run, rows sorted
  `started_at` descending, groups ordered by their newest review; a live
  filter box (review or run name, case-insensitive substring) collapses
  empty groups and says so on no match; the list caps at 100 review rows
  with a visible "showing 100 of N — refine with the filter" footer;
  complete rows carry their verdict chip; the visible "Running reviews"
  title is removed (the runs page carries none; the region keeps an
  accessible name) and the rows adopt the unified tree density (24px
  rows, 11px labels via the shared row tokens). Auto-selection lands on
  the most recent running review, falling back to the newest review
  overall. Server: `reviews(runId)` becomes optional — omitted lists
  every review newest first, kept lightweight (no per-review check rows,
  the poll's shape) — and the now-readerless `runningReviews` field and
  its partial index go (migration 00019). D5's deep-link join dies with
  the list's cutoff.
- **`b2d4fdf` (A5 — deleting a review):** `deleteReview` is the first
  review mutation that destroys evidence — it cascades the review's check
  rows (and with them their offenses) with it. The `created_by` column
  rides the row (NULL backfill: pre-existing reviews are admin-deletable,
  the safe reading of a missing author), and the gate follows the
  tag-management idiom: creator, or admin on the review's run's system.
  The Run info section's row controls carry the delete button; the
  always-on confirm dialog names the review, its check count (fetched on
  open — the list query carries no check rows), and the permanence. The
  server's refusal surfaces its reason in the dialog — the control is not
  client-gated, as the tag controls are not. The deletion audit/tombstone
  stays deferred (noted in the CDR packet).
- **`1b0e06e` (REQ-ops.version — the version endpoint):** authenticated
  `GET /api/v1/version` reports `{version, commit, branch, builtAt,
  dirty}` behind the wall (anonymous 401). The docker image stamps at
  build via linker flags: compose maps the stamps from build args and
  `scripts/build-image.sh` computes them from the host's git (the dirty
  flag counts tracked changes only). An unstamped build falls back to a
  cached startup git lookup — dev runs report the live tree — and a
  container without git metadata answers the buildinfo defaults (version
  `dev`), recorded because the image carries no repo.
- **What resisted:** the EOF-fixer pre-commit hook aborted the first
  commit attempt on each of the three rounds (re-stage and retry, the
  documented pattern); the board's row button lost its flex layout when
  the density tokens replaced the old class string (restored alongside
  the tokens); the section test's `@/api/operations` mock needed the
  dialog's documents once the delete dialog rendered inside it; the
  version codegen "no-op" was a red herring — codegen emits types for
  operations, and the delete document did not exist in `operations.ts`
  yet.

Orchestrator independent re-runs at record time: fast gates 571/571,
tsc, go build/vet/test clean; full e2e independently re-run at record
time: 116/116 passed.
