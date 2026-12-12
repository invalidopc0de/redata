# Reviews — design (at-risk build, 2026-12-11 night)

Mark, going to bed: build the Reviews feature at risk; decisions go in
an HTML report for the morning discussion. This doc is the build's
contract; the report renders the decisions from it.

## What pyreviewer already fixes (read from its source, not guessed)

pyreviewer's model (`src/pyreviewer/model.py`) fixes the vocabulary:
checks report with `Status` pass/fail/error/skip and `Severity`
error/warning; verifications carry an author-declared name unique
within a review; reviews move `pending → running → complete` and end
with a `Verdict` pass/fail/incomplete; sinks stream
`review_started` / `result_recorded` / `review_finished` events, and
`CheckResult.to_dict()` is the recorded shape (check, params,
verification, status, severity, message, details, timestamp). Its
README states the reData sink waits on exactly this API. The slice
absorbs that vocabulary; it does not invent a second one.

## Decisions

**D1 — the wire contract is pyreviewer's event vocabulary, reData owns
the server side.** `createReview` ← review_started; `recordCheckResult`
← result_recorded (the CheckResult dict); `finishReview` ←
review_finished (verdict + finished_at). The redata python library
exposes the same three operations as plain methods
(`create_review`, `record_check`, `finish`) **independent of
pyreviewer** (Mark's constraint), plus an optional sink adapter
(`redata.review_sink.ReDataSink`) implementing pyreviewer's `Sink`
protocol behind a guarded import — running reviews get reported from
pyreviewer when the library is installed, and the client stands alone
when it is not. The pyreviewer-side sink stays a fast-follow in that
repo.

**D2 — storage: two tables, verifications derived.**
`redata_reviews` (id, run_id, name, status, verdict, started_at,
finished_at, metadata jsonb, schema_version) and
`redata_review_checks` (review_id, verification, check, params jsonb,
status, severity, message, details jsonb, recorded_at). No
verifications table: a verification exists the moment its first check
row lands, ordered by first-recorded; its status is the aggregate in
D3. A table would promise lifecycle events pyreviewer's stream does
not emit (no verification-started event exists upstream).

**D3 — derived statuses, with the rule written down.** Check rows keep
pyreviewer's status/severity verbatim. A verification's status is the
worst of its checks: any ERROR-severity FAIL → `fail`; else any
`error` status → `error`; else any FAIL at warning severity →
`warning`; else any pass → `pass`; else `skip`. A review's status is
the client's lifecycle (`running` until `finishReview`), its verdict
is pass/fail/incomplete exactly as pyreviewer computes it.

**D4 — live updates by polling, not subscriptions.** The board
refetches on an interval (3s) while any review is running, and stops
polling when none is. The server has no websocket transport today and
standing one up for a night slice is not the trade; the decision is
reversible when a subscription story lands.

**D5 — the three columns.** Column 1: running reviews grouped by run
(Mark's words); when the page is reached by deep link with a finished
review selected, that review appears under its run's group marked
complete, so the detail columns are never orphaned. Column 2: the
selected review's verifications with the aggregate status icon from
D3. Column 3: the selected verification's checks, each expandable to
its message and details (the mockup's "<Log messages>").

**D6 — the Run info page gains a Reviews section**, grouped by status
(running / complete-pass / complete-fail / complete-incomplete); each
row deep-links to `/reviews?review=<id>`.

**D7 — behind the wall**, like everything else (the auth slice owns
that boundary; no anonymous review surface).

**D8 — idempotent recording.** `recordCheckResult` upserts on the
natural key (review, verification, check, params, recorded timestamp):
a retried mutation cannot duplicate a check row, which matters because
the sink adapter streams over a network and pyreviewer's runner is
thread-safe but the wire is not.

**D9 — schema_version rides per review** (pyreviewer SCHEMA_VERSION
starts at 1): the server stores it, rejects nothing, and reports it —
the additive-evolution path pyreviewer's schema comment reserves.

**D10 — producer identity lives in metadata.** The server mints review
ids; the pyreviewer adapter records pyreviewer's own `review_id` under
`metadata["producer_id"]`. No external-id column: one identity, one
lookup path, provenance preserved.

**D11 — a11y:** columns are lists of buttons with `aria-current` on
the selection; check expansion is a button controlling a region; axe
clean on the board, the review detail, and the Run info section.

**D12 — demo and e2e:** the e2e fixture creates reviews through
GraphQL (no pyreviewer dependency in the suite); a small seed script
gives the morning test-drive a realistic review on the loaded demo
run — one failing check with a message, one warning, one error, so all
three aggregate paths render.

## Open questions for the morning (the report carries them)

- Polling interval and whether a running review should also appear in
  column 1 when it has zero recorded checks yet (a produced-but-unreached
  review is invisible to D2's derivation until its first check lands).
- Whether column 1 should keep finished reviews for a trailing window
  (today's board shows running only, per Mark's words).
- The warning-severity aggregate: is `warning` a verification status
  or a badge on `pass`? D3 chose status; a badge is the alternative.
- Whether the Run info section lists ALL reviews ever for a run or
  only recent ones (unbounded growth per run over a long program).

## Amendment A1 — the two-pane board (Mark, 2026-12-12)

Mark reviewed mockup v1 (`mockups/board-v1.html`, self-contained, the
approved look) and passed it: "that's perfect". The board is
redesigned from three peer columns to the run browser's two-pane shape:

- **No page title.** The nav tab is the only place marker.
- **Left pane:** running reviews grouped by run (review name, status
  dot, elapsed; a deep-linked finished review joins its run's group
  marked complete, D5 unchanged).
- **Right pane (the selected review):** a header with the name, the
  status badge, the started/running/schema stamp in mono, a per-status
  summary chip row, and the client-provided metadata as a properties
  grid (the run browser's Properties idiom); below, verifications as
  collapsible sections carrying their aggregate icon and check counts,
  with checks NESTED inside one scroll — grouped together per Mark, not
  a separate column.
- **Check rows** are compact (status icon, mono check name, severity
  badge on warning-severity failures, truncated message, mono
  timestamp) and expand inline to the full message and the details
  block.
- **Density:** verifications carry 10-20 checks typically (Mark);
  sections collapse to a counting row when closed. Default expansion:
  the first verification whose aggregate is fail or error, else the
  first — recorded as the implementation choice.
- Polling (D4), its selection guard, auto-select (CR-r1-1's fix), the
  wall (D7), and deep links all carry over unchanged; the verification
  selection state dies with the third column.

Supersedes D5's column layout; D5's other clauses (grouping, deep-link
behavior) stand.

## Amendment A2 — offending anchors on checks (Mark, 2026-12-12)

Mark: "could we have a check optionally include a list of offending
times/time ranges + channels, so that a user could follow the story of
'oh I see a failure, let me go look at it' and have it pull up the
channel and the range where the failures are."

- **The shape:** a check result may carry `offenses` — an ordered list
  of `{ channel, from, to }` anchors (channel by name within the run's
  streams; `to` null for a point anchor). Optional everywhere; a check
  without offenses renders exactly as today.
- **First-class on the reData side (D1 of the amendment):** the check
  row gains an `offenses` jsonb column and `record_check` gains the
  param, so the board, the queries, and the client speak one shape
  rather than a convention. pyreviewer stays untouched for now: its
  `CheckOutcome.details` already carries arbitrary JSON, so the sink
  adapter reads offenses from a documented details key
  (`details["offenses"]`) and a check author gets the feature through
  details today; when pyreviewer grows a first-class field, the adapter
  prefers it (recorded, additive path — pyreviewer's schema_version is
  the seam).
- **The jump (D2):** clicking an offense chip navigates to Explore with
  additive query params (`?run=&chan=&from=&to=`) that plot the channel
  as a row and set the window to the anchor (point anchors widen to a
  readable window centered on the instant). This is a deliberate,
  recorded deviation from plot-link's rejection of direct URL encoding:
  that rejection was about SNAPSHOT share identity (staleness, bloat);
  this is a transient navigation with no stored state, and the params
  carry three values.
- **Rendering (D3):** a check row with offenses shows one chip per
  anchor (mono time label, or a span `hh:mm:ss → hh:mm:ss`), colored as
  a link; the chip row sits under the check's message line when
  expanded, and a compact count chip ("3 offenses") on the collapsed
  row. Multiple offenses are distinct rows' chips, never clustered.
- **Gating:** reads ride the board's (authenticated); no new write
  surface — offenses arrive with the check result through the existing
  idempotent record path.
- **Seed:** the demo review's failing checks carry offenses so the
  morning stack shows the chips and the jump.
- **Out of scope:** offense anchors inside review DETAILS blocks beyond
  the chips; auto-plotted channel state persisted from the jump (the
  jump is navigation, not session state).

Mockup: `mockups/offense-anchors-v1.html` (self-contained, the approved
look — Mark, 2026-12-12: "ooo I like that! yeah let's queue that"). Two
frames: the chips on collapsed and expanded check rows, and the Explore
landing with the offending instants marked. Queue position: behind the
artifacts implementation, behind the board redesign round.

## Amendment A2 addendum — density at 10-100s of offenses (Mark, 2026-12-12)

Mark: "there might be potentially 10s to 100s of violations on a
particularly bad channel, so make sure that accounted for." Three
layers, because chips alone do not scale:

- **Author guidance (the cheapest fix):** a check SHOULD cluster its
  violations into meaningful ranges before reporting — per-sample
  offense lists are the wrong shape even before the UI sees them. The
  guidance lives in the client's `record_check` docstring and the
  design doc; it cannot be enforced, so the next two layers assume it
  is not followed.
- **Record-time cap with a loud overflow:** the server accepts at most
  1000 anchors per check result and stores an overflow count when the
  author exceeds it (`offenses_truncated`), surfaced in the details
  block ("N more offenses truncated at record time"). Truncating keeps
  the check's verdict — the thing that matters — while refusing the
  whole result would lose evidence; silently dropping would lose
  honesty. The client's docstring names the cap.
- **Render aggregation:** anchors within a gap threshold (default:
  5 seconds, configurable) merge into one span chip carrying a count
  ("07:52:11 → 07:52:40 · 23 offenses"); the expanded row shows at most
  8 chips with a "show all" toggle, and the collapsed count chip always
  carries the raw total. The jump targets the chip's span — the first
  anchor of a merged group — and Explore's lane marks merged spans as
  bands rather than per-instant ticks past a threshold, so a bad
  channel lands as a few readable bands, not a picket fence.

Unit pins: the merge logic (gap threshold, count carrying, span
bounding), the cap + overflow count, the show-all toggle, and the
collapsed total. The seed review's bad-channel check carries ~40
offenses so the morning stack shows the aggregated shape.

## Amendment A3 — offenses in the inspector (Mark, 2026-12-12)

Mark: "for the offenses - could you make them toggable/clearable in the
inspector (making them into a type of annotation)?"

- **Offense spans render through the annotation band path** — the same
  visual and interaction idiom as tag spans (shaded vertical bands at
  the anchor times in the row lanes), so an offense reads the way an
  annotation reads, on the plot and in the inspector's list.
- **The inspector gains an Offenses section** when the selected run
  has review offenses: the merged spans (time range, channel, check
  name, review name) listed in the Tags-section idiom, each row with a
  clear (×); a section-level toggle shows or hides the offense bands;
  cleared spans dim in the list with a restore, and "restore all"
  undoes a session of clearing.
- **Toggle and clear are view state (session).** Clearing does NOT
  mutate the check result: a review is recorded history, and a "clear"
  that deletes evidence is refused — the band disappears from the plot,
  the offense stays on the check. The fork is flagged for Mark: if
  "clear" was meant as deleting the offense from the check, say so and
  the audit story changes with it.
- **"A type of annotation" means the machinery, not the authorship:**
  offenses reuse the annotation rendering and inspector-list idiom but
  are system-owned (source label review-offense); users never create,
  edit, or delete them as tags.
- Queue: a follow-up round on the offense-anchors child right after its
  landing verifies — before the version micro-slice and the RBAC build.

## Amendment A4 — the board lists every review, sorted and filterable (Mark, 2026-12-12)

Mark: "on the reviews page, could we also show all of the reviews
(including the completed ones), still grouped by run and sorted by most
recently run? also add a filter text box please."

- **Column 1 lists every review**, running and complete, still grouped
  by run. This resolves open question Q2 (the trailing finished window)
  by direction: there is no window because there is no cutoff.
- **Sort:** review rows sort most-recently-run first — proposed
  reading: `started_at` descending, newest start on top — and run
  groups order by their newest review, so a group with a fresh run
  leads. Confirmed by Mark 2026-12-12 ("yeah that sounds good"): the
  sort key is started_at descending; most-recently-active was offered
  and declined.
- **Filter:** a text box above the list, live as typed, matching
  review name or run name, case-insensitive substring; groups with no
  match collapse out of the list; an empty result says so. Flagged:
  matching check names or status in v1 is deferred unless asked.
- **Polling and deep links carry over unchanged**: the poll still
  refreshes while any review runs (complete rows are static data in the
  same query), and the deep-link join from D5 becomes trivial — the
  linked review is simply in the list.
- Completing rows get their verdict visible in the row (pass/fail/
  incomplete chip) so a finished review does not read as a stalled one.
- Queue: a combined micro-round with the version endpoint right after
  the A3 follow-up — two commits, one child, tree discipline intact.

## A4 addendum — cap and density (Mark, 2026-12-12)

Mark, after A4: "maybe cap the limit to like 100 runs or something, and
make the density match that of the other two pages."

- **Cap:** the list shows at most 100 review rows, most-recent first,
  with a footer when truncated ("showing 100 of N — refine with the
  filter") so the cap is never silent. Confirmed reading (Mark, 2026-12-12): the cap applies to review ROWS,
since a run group without a visible review carries no information.
- **Density:** column 1 adopts the unified tree metrics from the
  density round (24px rows, 11px labels, the shared row tokens), so the
  board's list reads at the same density as the run-browser and explore
  trees instead of its own scale.

## Amendment A5 — deleting a review from the Run info UI (Mark, 2026-12-12)

Mark: "could you also add the ability to delete a review from the Run
info UI?"

- **A deleteReview mutation exists for the first time**, and it is the
  first review mutation that destroys evidence: it cascades the review's
  check rows (and with them their offenses, and therefore any
  A3-derived bands), because a review without its checks is not a review.
- **Gate: admin, or the review's creator.** Reviews gain a `created_by`
  column at this migration (backfilled NULL — pre-existing reviews are
  admin-only deletable, which is the safe reading of a missing author).
  The authorship axis idiom again: creator-or-admin, like annotations
  and artifacts.
- **A confirm dialog, always.** Unlike saved views (recreatable chips,
  no confirm), a deleted review is gone; the dialog names the review,
  its check count, and states that the deletion is permanent. No undo in
  v1.
- **Placement:** the Run info Reviews section's row controls (the place
  Mark asked for), not the board — the board is a live operations view,
  not an administration surface.
- **E2E pins:** delete removes the review and its checks (the review
  query then misses loudly); a non-creator non-admin is refused with the
  reason; the confirm dialog cancels cleanly; axe on the dialog.
- **Deferred, noted:** an audit record of deletions (who deleted what,
  when) — evidence deletion eventually wants a tombstone; v1 ships
  without it and the register says so.
- Queue: folds into the combined micro-round after the A3 follow-up as
  its own commit.
