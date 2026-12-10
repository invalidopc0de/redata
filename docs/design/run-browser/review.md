# Run browser — review register

Slice: two-pane run browser (search-first discovery, seeded group tree,
saved views, deep links). Design frozen at `design.md` (PDR passed);
amendments A1 (shared tree scaffold, in-slice) and A2 (implementation-
filled gaps) recorded there. Requirements: REQ-runb.*; stories
US-runb.find/tree/inspect/saved-views.

## Slice landing (2026-12-10)

Four commits on `feature/row-plot`, gates per commit (unit, app tsc,
lint), full e2e after the last:

| # | Commit | Scope | Gates |
|---|--------|-------|-------|
| 1 | `4c36b6a` | server: SystemGroup + faceted runs query | Go unit + 11 integration pass; FE baseline untouched |
| 2 | `4bc2ec2` | browser: two-pane browser replaces flat list | unit 377, tsc clean, lint 0 err |
| 3 | `763b3d4` | browser: cross-filtered facets + saved views | unit 397, tsc clean, lint 0 err |
| 4 | `23c8081` | browser: drill-in scope, journeys, a11y | unit 403, tsc clean, lint 0 err |

Final e2e (docker rebuild, :8080): **55/55** — baseline 44 plus 11 new
`run-browser.spec.ts` journeys; `run-management` (4) and `accessibility`
(2) translated in place from the old surfaces. Tests added: Go resolver
+6, Go integration +11, FE unit +62 (browserState, runMatch, treeModel,
facets, savedViews) after deleting 14 old-surface tests — net 355→403.

Orchestrator's independent gate re-run is pending the tree going quiet
(commit 5, below, is in flight).

## At-risk dispositions (orchestrator, 2026-12-10; Mark's review welcome)

1. **`snapshotCitations(runId): Int!` is not in frozen D2.**
   US-runb.inspect requires the citation count and D2 names no surface
   for it. Added additively (+ `CountCitingRun`, a JSONB scan); no
   existing caller affected. ACCEPTED; recorded as design amendment A2.
2. **Tree drill-in scope.** D4 lists `group`/`system` URL params but
   never says what sets them or whether clicking a group/system filters
   vs expands. Implementation reads row-click as set-scope-and-expand
   (file-browser "navigate into") via a pure `scopeForest` pruning to
   the selected branch. ACCEPTED; recorded as A2.
3. **Server `name`/`propertyKey`/`propertyValue` filters are API-only.**
   Search must match system names and property VALUES (server ILIKE
   covers run names only) and property selections OR within a key
   (server does a single exact pair), so the browser applies q + props
   client-side per D3's bounded-fetch facet model. The server filters
   are implemented and Go-tested (D2 requires them) but the browser
   uses the systemId/groupId/from/to subset. ACCEPTED.
4. **"New Run" dialog kept** (header button). The design is silent on
   creation; removing it would drop the UI's only create path and the
   lifecycle e2e. ACCEPTED.
5. **System-less runs surface only in Recent** — no system node to hang
   under, invisible in the tree while filtering. Edge case; real runs
   have systems. ACCEPTED as a known limitation.
6. **Recent stays user-controlled under filter/scope** so a run is never
   rendered twice (Recent mirror + system branch). ACCEPTED.
7. **timeseries "RunInfo telemetry" naming is stale** — those tests now
   run against the browser's detail pane via the `/run/:id` redirect and
   pass legitimately (the lifted TelemetrySection keeps its
   roles/labels). Cosmetic; left functionally untouched. ACCEPTED.

## Coverage note

The group tree ships EMPTY by design (D5: migration-seeded, deploy data,
no v1 mutation surface). US-runb.tree's "groups render with subtree
counts" AC is therefore covered by Go integration (subtree rollups) and
treeModel unit tests (client assembly) but NOT by e2e — there are no
groups in the deploy DB to drive. By design, not a conflict; an e2e
journey for groups becomes possible once a management surface or seeded
deploy data exists.

## Post-landing feedback (live test-drive, 2026-12-10)

Mark, on the running build, two cuts (design amendment A3):

1. The property facet wall removed for now — demo property values are
   free-text notes and the discovered-key chips truncate into noise;
   cross-filtered facets pay off only with short-enum values. Search
   keeps property-value matching; saved-view presets may still carry
   property pairs (the active-filter bar shows them as removable
   chips); date ranges, recents, tree unchanged. Re-add candidate when
   deploy data shows the value shape.
2. The visible "Runs" page heading removed — it duplicates the nav tab
   and diverges from Explore's sr-only h1.

Both land in the pre-review follow-up round (with the row-plot
navigator visual batch), after commit 5, so the code-review gate and
CDR see the shipped shape. The facet e2e journeys in
run-browser.spec.ts translate in the same round.

Second round, same day (design amendment A4): the "Found via"
provenance block removed from the detail pane (the server's
`snapshotCitations` stays, unconsumed, reserved for a future
review-document provenance surface); and the run tree's flat-list
defect diagnosed live — and corrected during the round: the real defect
was a collapsed visual indent (day sections had no indent group of their
own), not flat aria-levels or misapplied carets; the orchestrator's probe
read both wrong by probing the wrong node. Design amendment A4 carries
the corrected diagnosis. Both items land in the follow-up round below.

Third item, same day (Mark: "why not put new run in the navbar?"): the
"+ New Run" entry point moves from the browser's left pane to the
navbar's right cluster, before the theme toggle — creation is a global
action (reachable from Explore too), and the dense discovery pane starts
at search instead. The dialog and lifecycle flow are unchanged; this
amends at-risk disposition 4's pane placement (the button stays, its
home moves). Lands as commit 10 of the follow-up round.

### Commit 5 — shared tree scaffold (amendment A1), 2026-12-10

`c18ea7c` feat(tree): the shared tree scaffold both trees ride — new
`src/components/tree/{scaffold.tsx, useTreeNav.ts, tokens.ts}`;
ChannelTree and browser/RunTree rewired onto it. Gates: unit 403/403
(every ChannelTree pin included), app tsc clean, lint 0 errors (the 2
pre-existing ui/ warnings), full e2e 55/55 after docker rebuild
(implementer evidence; the orchestrator's fast gates re-ran
independently at 403/403, and the independent full e2e lands with the
follow-up round's shipping shape).

Seam measurement (the amendment's rule): the shared surface was ~90
lines of keyboard model (roving-tabindex resolution, focusNode,
entryFromEvent, arrows/Home/End/Enter/Space incl. the Space
keydown-prevent/keyup-activate split) + the ~18-line caret idiom + the
treeitem aria-attribute set, slots, and indent wrapper. Per-surface and
large: ChannelTree's trie/projection/drag-multi-select/Delete-Escape/
plot integration; RunTree's group→system→day assembly, lazy per-system
fetch, scope drill-in, counts. Choice: the amendment's first branch —
useTreeNav hook + TreeRow/TreeGroup/TreeCaret row primitives +
TREE_TOKENS; a Tree component with per-kind renderers ruled out by
measurement (both trees compose nested role=group + aria-owns row-only
treeitems and own their focusable walk).

ChannelTree rewiring: zero behavior changes. Two cosmetic deltas,
recorded: TreeRow emits an additive data-expandable attribute (nothing
pinned its absence) and caret class order changed (identical computed
CSS). Placeholder rows ("no channels"/Loading) stay per-surface, not
focusable scaffold rows.

### Follow-up round (commits 6-10 + fix), overnight 2026-12-10/11

| Commit | Scope |
|--------|-------|
| `8f65810` | 6 — facet wall out (A3 rewiring; the module deletions had been swept into the orchestrator's `2aabbc0` via the shared index — not rewritten) |
| `f7e7f0c` | 7 — navigator visual batch (A3): ladder with pinned ends, track between the two tick rows, static Begin:End pill, highlight, gutter, eye toggle |
| `35853ec` | 8 — Found via out (A4); the Go surface untouched, snapshotCitations reserved |
| `1711d1a` | 9 — tree tiers: per-day TreeGroup nesting fixes the collapsed indent; axe nameExtraIds fix for the count chip |
| `47da304` | 10 — New Run to the navbar right cluster (no theme toggle exists yet; the pin records that it follows) |
| `53fda93` | fix — the systems query pauses until the dialog's first opening (caught by the row-stack series-shape journey) |

Gates per commit: unit 392-400, app tsc clean, lint at the 2-warning
baseline; targeted e2e per commit. Final full e2e after docker rebuild:
**55/55** (first attempt 54/55, closed by `53fda93`). Orchestrator's
independent re-runs at round landing: fast gates (400/400, tsc, lint)
and the FULL e2e — 55/55 passed, 1.2m, against the shipping build.

Judgment calls recorded (implementer-flagged, orchestrator accepted):

1. The brush moved with the track at primary-at-opacity (`bg-primary/25`
   track, `bg-primary/70` brush): the dark theme has accent == muted ==
   the near-invisible grey, and primary-at-opacity is the app's
   interactive-fill idiom; the relative brightness still reads.
2. The axe `label-content-name-mismatch` fix: the chip id joins
   `aria-labelledby` through a new scaffold `nameExtraIds` passthrough
   with an sr-only "runs" unit, plus a leading space inside the chip
   (visually identical, closes the concatenated-text gap). Pre-existing
   defect, proven on the commit-5 build — not introduced by the round.
3. "Just before the theme toggle" landed as the nav's current right end
   — no toggle exists (dark is hardcoded in index.html); the Nav comment
   and unit pin record that it follows when it lands.
4. The systems query pauses until the dialog's first opening — strictly
   better than a per-page-view chrome query.

## Open

- Orchestrator's independent full e2e at the round's landing: in flight.
- Independent code review (workflow gate) and the UI review Mark asked
  for: next, against the shipping shape.
- Implementation dispatches queued behind the reviews: the annotations
  slice (design + delegated PDR decisions recorded) and the
  channel-types v1 slice (proposal + Mark's demo-channel list: enum
  state machine, boolean valves, boolean limit switches, int64
  timestamps, int64 config-hash).
- Then: CDR with the verdict held for Mark.

### Code review, round 1 (subagent reviewer, overnight 2026-12-10/11)

No blockers, no majors. Fifteen findings, all minor or nit, plus five
gaps. The reviewer re-ran the gates independently (go build/vet, vitest
400/400, tsc, lint) and matched the register's claims.

Fix round — scheduled once the in-flight implementation streams land
(the tree must be quiet; the overlap with the annotations and
channel-types work is `schema.resolvers.go` and RowPanel):

- CR-1 rename/delete never invalidate the tree (only `redata:run-created`
  bridges the bounded fetch) and CR-2 the lifecycle assertion passes
  vacuously because of it: extend the event bridge; assert the
  currently displayed name is gone.
- CR-3 the Recent mirror and an expanded branch can render the same run
  twice under one node key (two tabIndex=0 rows; the walk resolves the
  first copy): namespace the mirror's keys.
- CR-4 carets are dead controls under forced expansion: render the leaf
  spacer in that mode.
- CR-5 the lazy per-system fetch hides truncation at the 5000 cap (D3
  forbids silent truncation): surface the note at cap.
- CR-6 the recursive CTEs are UNION ALL with no cycle guard (seed data
  is manual SQL by D5's own account): UNION, whose dedup terminates
  cycles.
- CR-7 `SubtreeSystemIDs` is dead production code, called only by its own
  test: delete the method and its test.
- CR-8 preset-name collisions duplicate chips and React keys: reject or
  auto-rename on save; namespace the chip keys.
- CR-9 two comments describe memoization that is not in the code: rewrite
  them to match reality.
- CR-10 "run-browser D11" cites a section that does not exist: fix the
  citation.
- CR-12 the dead `toIso` parameter chain: remove until an end-bound
  filter exists.
- CR-13 a stale drill-in scope shows a misleading empty state: a
  scope-specific empty state offering Clear all.
- CR-14 propertyKey without propertyValue binds an empty value: ignore
  the filter when the value is empty.
- CR-15 groups/systems query errors are swallowed: surface them alongside
  the metadata alert.
- G4 the truncation AC is untestable as written: extract a pure
  predicate and unit-test it.

Disposition-only:

- CR-11 decision-date attributions in new comments: the flagged instance
  loses its date; the repo-wide idiom is pre-existing and pervasive —
  recorded as a sweep candidate, since the policy-vs-convention tension
  is Mark's to settle, not ours to enforce unilaterally overnight.
- G5 the group-row drill-in click is untested (D5 ships an empty tree):
  recorded as a known untested seam; scopeForest is unit-tested and
  system drill-in is e2e-tested.

Resolved in the orchestrator docs this round:

- G1 test-plan carried no run-browser row: the matrix row is added with
  the real Go test names.
- G2 US-runs.browse and US-runs.inspect carry superseded markers.
- G3 US-runb.inspect's AC over-specified a run "status" the model never
  had: the AC is corrected.

Gate semantics: no blockers and no majors, so CDR may proceed on the
findings alone; the fix round lands before the slice's CDR presentation
so Mark reviews fixed code.

### UI review, round 1 (subagent reviewer, overnight 2026-12-10/11)

Live-app review (mode B) of both surfaces at 1440x900 plus 900px/700px
and keyboard-only passes; 31 screenshots captured and opened before
claims; zero console errors across eleven sessions. Counts: 0 blocker,
2 major, 3 minor, 2 nit. Evidence paths under the session temp dir
`opencode/ui-review/`.

Findings and dispositions (all fixes land in the unified fix round with
the code-review CR items — one round, one dispatch, once the tree is
quiet):

- UR-1-1 (major, FIX): a focused row whose lane went through merge +
  per-channel hide/show + another row's fold/restore renders grid and
  y-axis but no trace, surviving Refresh and Zoom to Fit — the toolbar's
  own recovery actions cannot recover the user's view. The fix round
  bisects the trigger, forces a redraw from the committed series on
  layout change, and adds the regression test (focus a merged row after
  a fold/restore cycle, assert trace pixels).
- UR-1-2 (major, FIX): `:focus-visible` on shadcn buttons computes to a
  2px ring at ~1.4:1 against the dark chrome, below the >=3:1 focus
  indicator contrast the declared WCAG 2.2 AA target requires, while
  native controls keep the browser's visible ring — inconsistent focus
  strength on one page. Raise the ring contrast in `ui/button.tsx` and
  keep one focus language.
- UR-1-3 (minor, FIX): the time axis prints touching/fused tick labels
  at some zooms and omits the hour in a way that reads as a different
  clock face (08:16 rendered as 16:00) — an engineer can misread an
  analysis instant (B30, p.193). Validate the label gap against the
  measured glyph width and never omit the hour when the remainder parses
  as a plausible clock time.
- UR-1-4 (minor, FIX): applying a saved view replaces the whole param
  set and silently drops the selected run, while clearing the same chip
  preserves it — the two directions of one control disagree. Carry the
  run param through applyView.
- UR-1-5 (minor, FIX): no active state on the nav links (no aria-current,
  no distinct treatment) and one document.title for every route — the
  bar and the tab never say where you are (B13/B14). Add aria-current +
  an active treatment + per-route titles.
- UR-1-6 (nit, FIX if cheap): the legend header truncates to "1 of 2
  cha..." exactly when a channel is folded and the count matters. Shorten
  to "1/2" in the folded case.
- UR-1-7 (nit, DEFER with rationale): a row whose span is ~1e6x shorter
  than another's draws sub-pixel at the union lens with no cue that data
  exists. The shared lens is the approved contract (US-ts.row-cursor);
  a per-row cue or fit-on-first-add is a follow-up candidate, not a fix
  to this round.
- Search input drops characters at machine-typed speed (deterministic
  over 3 runs; converges at >=30ms inter-key): a controlled-input /
  URL-sync race worth hardening in the fix round so e2e fills stop being
  flaky-adjacent.

Unverified (recorded, not judged): second-cursor hue difference; the
row-level drop ring during a merge drag; the fetch-cap truncation banner
(demo data never reaches the cap); the real delete-run flow (exercised
via unknown-id URL, non-destructive); snapshot capture/replay; touch
input.

Data observations, not UI findings: 40+ zero-run e2e systems clutter the
discovery tree (e2e hygiene — journeys should clean up what they create;
follow-up candidate); the "Vehicle V42" preset matches nothing in this
database (illustrative preset; real deploy data would populate it).

### Fix round (commits, overnight 2026-12-11)

| Commit | Findings landed |
|--------|-----------------|
| `3e1dd58` | fix(store): CR-6 cycle-safe UNION CTEs, CR-7 dead SubtreeSystemIDs dropped, CR-14 property pair binds only when both present |
| `f6094b5` | fix(run-browser): CR-1 event bridge + metaRev, CR-2, CR-3, CR-4, CR-5 + G4 (fetchTruncated), CR-8 preset collision, CR-9/10/11-date/12, CR-13, CR-15 |
| `a6a38b0` | fix(plot): UR-1-3 hour-omission + measured-gap thinning, UR-1-6 collapsed count |
| `80e2a53` | fix(plot): UR-1-1 hardening + regression e2e |
| `9f50adb` | fix(a11y): UR-1-2 opaque focus ring, UR-1-5 nav aria-current + per-route titles |
| `7eff998` | fix(browser): UR-1-4 applyView carries the run, search race (local mirror + focus guard) |

Gates per commit: tsc, vitest 432 -> 434, lint baseline; the store
commit on go build/vet/unit plus store/graph integration against the
test Postgres. Final full e2e after docker rebuild: **63/63** (60
baseline plus three regression tests), independently re-run by the
orchestrator at landing (63 passed, 1.4m).

UR-1-1 integrity note (implementer, recorded as reported): the symptom
never reproduced — every ordered permutation of fold/focus/merge/
hide-show/restore/exitFocus and a probe of the reviewer's exact scenario
kept the trace healthy, and the only blank states were the
all-channels-hidden state (blank by design). The isolated defect fixed:
an in-place re-query committing a ZERO-ROW grid called setData (blanking
the trace) and re-pinned the stale live window; the pinned window
survives later in-place swaps, so a lane whose data misses it stays
empty — surviving Refresh and Zoom to Fit. The fix routes a zero-row
commit to recreation. The regression e2e passes both before and after
the fix — a guard, not proof. If the blank-lane symptom recurs, the
zero-row path is the suspect (also carried in cdr.md's held conditions).

Further notes: the regression test omits the merge step (the fixture's
two runs share channel labels and the tree DOM carries no run id, so a
merge target cannot be addressed unambiguously) — the same fold/restore
+ hide/show + focus surface is pinned on a single-channel row. The
search race needed two passes: the local mirror alone still dropped a
mid-string space because the reverse-sync effect rolled searchText back
to a lagging state.q mid-typing; the focus guard fixes it, validated by
the test failing on the stale build and passing after. The 80e2a53
message cites the cumulative vitest count (434) at its commit; the
isolated commit is 432 — not rebased for the count nuance.

### Feature request, morning 2026-12-11: favorite systems

Mark: "it would really nice if a user could 'favorite' a system in the
run browser to have it always appear at the top."

Design (orchestrator; queued for the round-3 dispatch once the round-2
follow-up lands — RunTree and DiscoveryPane are outside that round's
files, but two code children racing one tree's gates is the confusion
this session has avoided all night):

- A star/pin toggle on system rows in the discovery tree: a sibling
  button inside the treeitem (never nested in the expand button),
  aria-pressed, labelled "Favorite <name>" / "Unfavorite <name>".
- A Favorites section at the very top of the tree, above the groups:
  favorite systems there with the same expand and lazy per-system run
  loads; a favorite system ALSO stays under its group (mirror), with
  namespaced node keys per the CR-3 idiom (`fav-system:<id>` vs
  `system:<id>`) so the DOM and the focus walk stay 1:1; selection
  treats both copies as the same system.
- Persistence: localStorage `redata.favoriteSystems.v1` — client-side,
  consistent with saved views and hidden presets while there is no auth
  model.
- No Favorites section at all when nothing is favorited.
- Pins: unit (ordering, toggle, persistence, namespaced keys), e2e
  (star puts the system at the top; unstar restores it), axe clean.

Out of scope for v1: favoriting groups or runs; server-side favorites
(per-user identity waits on the auth slice).

### Round-3 landing (morning 2026-12-11): favorite systems

`afb4127` implements the recorded design as written:

- Star toggle as a sibling button inside the treeitem (never nested in
  the expand button), tabIndex -1, aria-pressed, "Favorite/Unfavorite
  <name>", propagation stopped.
- Favorites section first in the tree (above Recent), absent when
  nothing is favorited; default collapsed with STARRING OPENING it, so
  the system appears at the top immediately.
- The mirror carries the namespaced-key discipline through the WHOLE
  subtree: `fav-system:<id>` beside `system:<id>`, and the mirror's run
  leaves `fav-run:<id>` beside `run:<id>` — RunRow's mirror flag
  generalized to an `ns` parameter threaded through SystemRuns and
  DaySections (the CR-3 lesson applied beyond the system row).
- Focus walk: the section pushes first (DOM order), parentKey chains
  run -> fav-system -> favorites, so ArrowLeft/Right and the roving
  tabindex stay 1:1 and focusNode resolves one element per key.
- Selection: selectionKey gained a third fallback (run: wins, then
  recent-run:, then fav-run:) so the Tab stop lands on the copy the
  walk shows; system selection is systemId-based — both copies share
  the drill-in highlight and the star's pressed state, and either
  copy's click selects the same system.
- Persistence: localStorage `redata.favoriteSystems.v1`, in star order,
  with the saved-views tolerance.
- Favorites look up in the CURRENT forest: a drill-in prune hides
  out-of-branch favorites, and filtering hides favorites the filter
  drops — the matched-systems rule every system row follows.

Honest test adjustments: the CR-4 "no dead caret" test asserted no
buttons at all in a row — the star is now a legitimate one, so the
assertion scoped to caret labels; the selection-equivalence test needed
filtering mode because selectedSystem forces expansion into SystemRuns
(the urql provider is absent in the harness).

Noted, not invented: the star has no keyboard path in v1 — the same
trade-off as the channel tree's remove button; the design was silent.

Gates: tsc, unit 479/479 (467 baseline + 8 RunTree + 4 persistence),
lint at baseline; full e2e after docker rebuild: **69/69** (68 baseline
+ the favorites journey, confirmed running by name). Demo run
pf07-flight-v5 survived the rebuild; the enum pin still discovers it.
Orchestrator independent re-runs at record time: fast gates 479/479,
tsc, lint at baseline; full e2e independently re-run at record time:
69/69 passed.
