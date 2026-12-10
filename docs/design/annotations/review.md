# Annotations — review register

## Slice landing (overnight 2026-12-10/11)

Commits `0e8506c` (server annotations), `8f8224a` (snapshot tag embed),
`78429dc` (annotations UI). Design: `design.md`, including the delegated
PDR decisions recorded there (embedded set = ALL the run's tags at
capture; tag-mode placement gesture; insertion-order metadata;
last-write-wins concurrent edits; cluster badge for dense anchors) —
Mark's morning review can veto any of them.

Gates at landing: Go unit + integration green, gofmt; unit 421/421 at
the UI commit; app tsc clean; lint at the 2-warning baseline;
annotations e2e 4/4 plus the row-stack allowlist journey; the round's
final full e2e 60/60 after docker rebuild, independently re-run by the
orchestrator at landing. Tests added: Go unit+integration (graph wire,
resolvers, store integration, snapshot embed/replay), FE unit +21
(placement form, visibility rules, list/select), e2e +4 (point place,
span place, list + bring-into-view, channel-link visibility, snapshot
freeze).

Spec errors found and resolved in code (recorded here so the design doc
is not silently contradicted):

1. D2's `[KeyValue!]` in input positions is spec-invalid GraphQL — the
   implementation splits output `type KeyValue` from input
   `input KeyValueInput`.
2. The inspector Tags section's "selected row" does not exist — keyed on
   the tree-selection's run instead (interpretation recorded).
3. Replay made read-only for tags — a replayed tag would violate
   REQ-ann.snapshot's freeze (judgment call).
4. The proposal's migration number was stale — 00009/00010 belong to
   this slice; the channel-types slice landed as 00011.

## Open

- Code review gate (workflow Phase 5): dispatched, pinned to the three
  commits.
- CDR: held for Mark.
- Python client tag methods: fast-follow slice — this slice delivers the
  contract only (REQ-ann.api).

### Code review, round 1 (subagent reviewer, overnight 2026-12-11)

One major, seven minors, two nits, five gaps. The reviewer re-verified
the gates at the pinned commits (go build/vet/gofmt/unit, tsc, vitest
421/421, lint baseline), confirmed all four register resolutions sound,
and confirmed all five delegated PDR decisions conformed (all-run-tags
embed, tag-mode toggle with off-mode gestures inert, insertion-order
metadata, LWW, cluster badge).

Findings and dispositions — the code fixes land in the follow-up fix
round after the current one:

- CR-ann-1 (major, FIX): the delete-confirm flow and the marker popover
  have zero UI coverage — no TagDeleteDialog unit test, no e2e positive
  delete journey, no TagOverlay unit tests. Add the dialog unit test
  (confirm calls the mutation; error path shows the reason and
  announces; success calls onDeleted), an e2e delete journey (list ->
  confirm -> marker and list entry gone), and a popover journey
  (marker click -> popover -> Edit prefilled).
- CR-ann-2 (minor, FIX): the list-to-view jump centers unconditionally
  while D4 cites the navigator's jump semantics, which clamp — reuse
  jumpedWindow against the full-run bounds and add an edge-anchored tag
  to the e2e journey.
- CR-ann-3 (minor, FIX): RunTagFeed ignores state.error — a failed feed
  reads as "No tags yet.", a quiet lie; surface it through the
  plot-notice idiom.
- CR-ann-4 (minor, FIXED this round): the committed schema doc carried
  zero Annotation content; yarn sync-schema ran and the result is
  committed.
- CR-ann-5 (minor, FIX): five NEW ruled comments violate the comment
  policy; rewrite as plain section wraps.
- CR-ann-6 (minor, FIX): six new files fail prettier --check while the
  plan lists it under REQ-frontend.wired; format the six and keep the
  gate and the plan in agreement.
- CR-ann-7 (minor, FIXED + FIX): a run added during replay showed the
  misleading "No tags yet." — the decision is recorded in design D3
  (no feed for replay-added runs; run-specific message), and the
  message fix lands with the round.
- CR-ann-8 (nit, FIX if cheap): a zero-width span is list-only by the
  clamp guard; keep as-is with a one-line comment saying so.
- CR-ann-9 (nit, FIX if cheap): 59.95s formats as "60s"; carry the
  minute before rounding.

Gaps:

- G1 (FIXED this round): the test-plan row is added.
- G2 (record for CDR): annotations(runId) is unbounded — no limit, no
  truncation notice, unlike METADATA_FETCH_LIMIT; record whether
  unbounded is intended for v1 (phase 2 implies per-run growth).
- G3 (record for CDR): no cross-viewer propagation — feeds refetch on
  local mutation or remount only; the sibling of the recorded LWW
  limitation.
- G4 (record for CDR): placement is pointer-only; WCAG 2.1.1
  consideration, not a stated-requirement violation.
- G5 (recorded): the Python client tag methods are correctly out of
  scope (D7 fast-follow); the contract-only delivery is verified.

### Follow-up fix round (overnight 2026-12-11)

Commit `03151ff` (amended once, with a bug fix) carries every
dispositioned annotations finding: CR-ann-1 (TagDeleteDialog and
TagOverlay unit tests; e2e delete and popover journeys), CR-ann-2
(handleJumpToTag rides jumpedWindow against the full-run bounds; the
clamp leg pinned through the navigator's brush), CR-ann-3 (feed errors
through the plot-notice idiom, deduped once per failure), CR-ann-5 (the
five ruled comments rewritten as plain wraps), CR-ann-6 (six files
prettier-formatted), CR-ann-7 (frozenRunIds + the run-specific replay
message, unit-tested), CR-ann-8 (the guard comment), CR-ann-9 (the
duration carry, unit-tested: 59.95s reads "1m 0s"). Gates: unit
450/450, tsc clean, lint at baseline.

The round's new popover coverage caught a real product bug the unit
tests structurally cannot see: the popover card inherited
`pointer-events: none` from the overlay root, so its Edit and Delete
buttons could never receive a click (jsdom does not model
pointer-events). Fixed with `pointer-events-auto` on the card, recorded
in the commit message via fixup+autosquash, rebuilt and re-run to
65/65. The first full run was 64/65 — the trace pointed at the popover,
which is how the bug surfaced.

Orchestrator independent re-run at landing: 65/65 passed.
