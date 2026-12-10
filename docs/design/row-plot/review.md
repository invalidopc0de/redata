# Row plot — code review register

Round 1 · reviewer: independent subagent (code-review skill) · date: 2026-12-09
Review unit: `feature/row-plot` commits e769840 (row model + cursor-broadcast
props), 7cf886d (row-arrange amendment docs — skimmed for consistency), 79c1063
(row stack components). Range `e769840~1..79c1063`, 12 files, +1439/−56.

## Summary table

| Round | Commits | blocker | major | minor | nit | Total |
| ----- | ------- | ------- | ----- | ----- | --- | ----- |
| 1 | e769840, 7cf886d, 79c1063 | 0 | 2 | 8 | 4 | 14 |

Gates (run on the review unit): `bun run test:unit` — 257 passed (15 files);
`bunx tsc --noEmit` — clean; `bun run lint` — 0 errors, the 2 known
badge/button react-refresh warnings (documented in test-plan.md). No committed
debris in the diff; the two untracked tree files (`.vscode/extensions.json`,
`redata-frontend/check-axis-depth.mjs`) predate the slice.

### Summary

The slice is well-built: the row model is pure and thoroughly pinned, the
cursor-broadcast props are additive and the standalone chart's behavior is
untouched, and the gesture tests pin the real contract (threshold, button
opt-out, insertion edge, focus-mode disable, min-height/scroll). Two majors
stand in the way of mounting it. First, RowStack rebuilds every row's resolved
`channels` array inline on every render, which re-enters TimeseriesPlot's
creation effect on every cursor step and fires `setData` — a full canvas
redraw per row per bucket step whose documented scale-reset silently wipes any
row whose zoom window deviates from its data extent (mid-gesture zooms are
eaten before settle). Second, D5's shared bottom time axis — an explicit
clause of REQ-ts.row-cursor and of the design's interface contract (the
"axis-visibility prop") — has no implementation and no recorded deferral. The
minors are mostly latent contract hazards for the rewiring commit (series/
channel alignment, the React 19 ref churn, the stale-cursor-on-removal class)
plus the unimplemented drop highlight the component's own docs promise.

### Coverage

Reviewed: rowModel.ts + tests, TimeseriesPlot.tsx diff + new row-mode tests,
seriesStyle.ts (pure extraction — verified move-as-is), RowStack.tsx + tests,
RowPanel.tsx, and the docs commit against design.md/requirements.md/
user-stories.md/test-plan.md/pdr.md. Cross-checked against the server's series
contract (redata-server/internal/series/series.go: order preserved, unknown
ids rejected, MaxChannels=20) and the existing Explore usage (channels identity
stability). Not reviewed: the e2e suite (not runnable here — needs the live
stack), and anything the rewiring commit will introduce.

## Findings

### CR-1-1 · major · RowStack.tsx:192-194 → TimeseriesPlot.tsx:965, 551-564

**What's wrong:** `panelFor` builds each row's `channels` prop with an inline
`row.channelIds.map(...).filter(...)` — a NEW array identity on every RowStack
render. RowStack re-renders on every cursor step (cursorTime is parent state by
D4), on every `hoverRowId` change during a tree drag, and on every `busy`
toggle. TimeseriesPlot's creation effect deps include `channels`
(TimeseriesPlot.tsx:965), so the identity churn re-enters the effect, hits the
`sameLayout` branch, and calls `existing.setData(data)` (line 560) — for EVERY
row, on EVERY cursor step.

**Evidence:** (a) The component's own comment at 551-559 documents that
"setData's default scale reset re-ranges x over the new grid" — so every
churn-driven setData resets that row's x window to its data extent. A row
whose live window deviates from its extent (a wheel/drag-zoom in flight inside
A1's 500 ms settle window — pointer jitter during the gesture fires setCursor →
onCursor → parent state → re-render → this row's setData) gets its zoom
silently wiped before settle can commit it; the settle then reports the extent
and the deadband burns no re-query. Drag-zoom on the hovered row is hit even
harder: every drag move is a cursor event. (b) Performance: per bucket step,
per row, the effect rebuilds the union axis + all columns (O(N·C)) and
redraws the canvas — at 10k buckets × K rows that is heavy (numbers unverified,
but the work is unconditional). (c) The existing Explore does NOT hit this: it
passes the state-held `plotChannels` (Explore.tsx:1563), identity-stable across
unrelated re-renders — the churn is introduced by this slice's components.

**Suggested fix:** Resolve channels once per (rows, channelsById) in RowStack
via `useMemo` (a `Map<rowId, PlotChannel[]>` or per-row memo), so
cursor-only re-renders hand TimeseriesPlot a stable `channels` identity and the
creation effect is not re-entered. Defense-in-depth: skip the `setData` when
neither `channels` nor `series` content changed. Must land before or with the
Explore rewiring; it becomes a blocker the moment the components are mounted
unfixed.

**Refs:** REQ-ts.row-cursor ("a settled zoom or pan gesture on any row shall
apply to the whole stack"); design D3/D4, Risk 3 (refactor regression).

### CR-1-2 · major · design.md:118-121 (D5), 158-162 · TimeseriesPlot.tsx:721-750 · RowStack.tsx:188-224

**What's wrong:** The shared bottom time axis is not implemented, and the
axis-visibility prop the interface contract promised does not exist. Every row
renders a full TimeseriesPlot with its own time axis and tick labels (axes[0]
is unconditional), so a K-row stack draws K time axes; RowStack has no lens
prop from which a stack-bottom axis could be drawn.

**Evidence:** D5: "The time axis … renders **once at the bottom of the stack**
for the shared lens; each row keeps its own auto-scaled y-axis." Interface
contract: "TimeseriesPlot refactors into a per-row chart component with an
axis-visibility prop." REQ-ts.row-cursor's last clause: "the stack's time axis
shall render once at the bottom of the stack." test-plan.md's REQ-ts.row-cursor
row lists "axis renders once at the stack bottom" as verification. Grep
confirms design.md has no "Implementation deviations" section recording a
deferral — the deviation is undocumented.

**Suggested fix:** Either implement (axis-visibility prop on TimeseriesPlot +
a stack-bottom axis fed by the shared lens — which the rewiring commit's state
container would own), or record the deferral explicitly in design.md's
implementation deviations and the test plan so the traceability stays honest.
Undocumented deviations are findings by the review checklist; a recorded
deferral is context.

**Refs:** REQ-ts.row-cursor; design D5, Interface contracts; test-plan
REQ-ts.row-cursor.

### CR-1-3 · minor · RowPanel.tsx:75-81, 166-169 · rowModel.ts:189-207

**What's wrong:** The legend's value column indexes `readout.values[i]` by the
position in `channels`, but `valuesAtCursorTime` builds its columns — and
returns values — parallel to the input `series` array. The alignment between
`data.series` order and `row.channelIds` order is an implicit, undocumented
contract.

**Evidence:** TimeseriesPlot's own props contract says the opposite — "Series
results, matched to channels by id (server order is irrelevant)"
(TimeseriesPlot.tsx:147-148) — and it matches by `byId`. rowModel's
`valuesAtCursorTime` ignores `s.channel.id` entirely. Its doc comment claims a
parity the code does not have: "a channel missing from the result contributes
an all-null column, as the plot does" (rowModel.ts:201-202) — true for a
channel missing from a series' AXIS (the test at rowModel.test.ts:138-145
covers that), but false for a series missing entirely: the plot's columns are
driven by `channels` (missing → all-null column at the right position), while
rowModel's are driven by `series` (missing → no column → every subsequent value
shifts onto the wrong channel's legend row — silent wrong telemetry). The
server makes this unreachable through the intended wiring (order preserved,
unknown ids rejected — series.go:123-125, resolve()), which is why this is
minor and not major; but the slice's two components disagree about whether
order matters, and the comment actively misleads.

**Suggested fix:** Key columns by `s.channel.id` (pass `channels` into
`valuesAtCursorTime`, or return a map), making the function order-independent;
at minimum, document the ordering contract on `RowData.series` and correct the
comment. Add a test with a reordered/partial series to pin whichever contract
is chosen.

**Refs:** REQ-ts.row-cursor (legend values at the cursor); design Fork F, D2.

### CR-1-4 · minor · RowPanel.tsx:195

**What's wrong:** `ref={(h) => registerHandle(row.id, h)}` is an inline arrow —
new identity every render. RowPanel re-renders on every cursor step, so
`registerHandle(row.id, null)` then `registerHandle(row.id, handle)` fires on
every step, per row: the parent's handle registry churns null↔handle on the
hottest path, and if the parent's `registerHandle` updates state (the natural
React implementation), inline-ref + state is an infinite render loop.

**Evidence:** React 19 specifics checked: the arrow returns `registerHandle`'s
result — typed `void`, `undefined` at runtime — so React 19's cleanup-function
path does NOT trigger (tsc clean, verified; React 19.3.1 installed). Runtime
semantics are the classic detach(null)/attach(handle) on every ref-identity
change. The latent hazards are for the (unwritten) parent: (a) a state-based
registry loops; (b) if `registerHandle` ever grows a function return value,
React 19 silently switches to cleanup semantics and the null-detach stops
happening.

**Suggested fix:** Stabilize the callback (`useCallback` in RowPanel keyed on
`[row.id, registerHandle]`, parent's `registerHandle` also `useCallback`), and
document the contract at the prop: "must return void; called with null on
detach; store handles in a ref, never state."

**Refs:** design Interface contracts (per-row handles for width/lens);
React 19 ref-callback semantics.

### CR-1-5 · minor · TimeseriesPlot.tsx:973-995 (external-cursor effect), 769-818 (setCursor hook)

**What's wrong:** Two temporal couplings in the cursor broadcast. (1) The
external-cursor effect writes `lastIdxRef` — the same ref the setCursor hook's
dedup guard reads. On a direct handoff (pointer moves from source row A onto
non-source row B): A's leave clears the stack, but if B's pointerenter
dispatches before React commits the clear, B's hook compares its new idx
against the STALE `lastIdxRef` the external effect wrote; if equal, the hook
early-returns without reporting, and the cursor stays cleared until the next
pointermove on B (self-healing, one-move flicker). (2) The effect's deps are
`[externalCursorTime, isCursorSource]` only — it does not re-run when the row's
grid changes (in-place swap or recreation), so the hairline sits at a stale
pixel position until the next broadcast; on recreation the creation effect
hides the hairline (line 359) while the stack's broadcast is still live, so the
row shows no hairline until the next cursor step.

**Evidence:** Both paths read by inspection; the handoff ordering (DOM leave
before enter) is the only thing keeping (1) from persisting, and it is neither
documented nor tested. Transient and self-correcting in all cases observed —
hence minor — but the dedup-guard sharing is the kind of implicit coupling the
checklist flags (temporal coupling).

**Suggested fix:** Give non-source hairlines their own dedup ref (or compare a
grid-identity token alongside idx), include the grid/series identity in the
external effect's deps, and comment the leave-before-enter ordering the
contract relies on.

**Refs:** design D4, Risk 1 (cursor sync across N uPlot instances).

### CR-1-6 · minor · RowStack.tsx:85, 183-186, 213

**What's wrong:** Focus-mode detection is inconsistent. The layout branch keys
on `expanded` (the FOUND row — a stale `expandedId` falls back to rendering the
plain stack), while the reorder guards key on `expandedId === null` /
`!== null` (lines 213, 85). A stale `expandedId` (pointing at a removed row —
the parent must clear it on removal; an unwritten contract) therefore renders
all rows as panels while silently disabling reorder: no drag handles, and
`startReorder` early-returns.

**Evidence:** `expanded = expandedId !== null ? rows.find(...) : undefined`
(line 183-184); the ternary at 231 branches on `expanded` (falsy → stack mode),
but `reorderDraggable={expandedId === null}` (213) and the guard at 85 still
see the stale id. The two decisions disagree exactly in the stale case.

**Suggested fix:** Derive once — `const focusMode = expanded != null` — and use
it for both the layout branch and the reorder guards. Route to the rewiring
commit: it must clear `expandedId` (and `sourceRowId`/`cursorTime`, see Gaps)
when the referenced row is removed.

**Refs:** design D6; REQ-ts.row-expand, REQ-ts.row-arrange.

### CR-1-7 · minor · RowStack.tsx:228, 32-35 · RowStack.test.tsx:122-126

**What's wrong:** The promised drop highlight is not implemented.
`dropActive`/`hoverRowId` only toggle the `data-dropping` attribute; nothing
consumes it visually. The prop docs promise "rows light up as drop surfaces"
and "the row under the dragged channel, for the drop highlight" — during a tree
drag over the stack there is zero visual feedback.

**Evidence:** Verified no `[data-dropping]` CSS rule exists anywhere
(index.css or otherwise); the attribute is an e2e/test hook (Explore's current
panel uses the same idiom — e2e/timeseries.spec.ts:799-808 — but its VISIBLE
highlight comes from explicit `ring-2 ring-link/70` / `bg-accent/50` classes,
Explore.tsx:1398-1401, which the row components never apply). The test named
"lights the row under a dragged channel" asserts only the attribute — it pins
the implementation, not the promised behavior (a test that passes for the wrong
reason, per the checklist).

**Suggested fix:** Apply the highlight classes in RowStack — section-level ring
when `dropActive`, per-row ring/background when `hoverRowId` matches (the
per-row part can only live here, not in the parent). Or, if the rewiring commit
intends to handle it at the section level, drop the per-row claim from the prop
docs and rename/repair the test.

**Refs:** design D2 (whole row is the drop surface), D10; REQ-ts.row-create.

### CR-1-8 · minor · RowPanel.tsx:158-165

**What's wrong:** The legend tooltip duplicates the unit. `seriesLabels`
already renders "name (unit)" (timeseries.ts:414-427), so
`title={c.unit ? \`${labels[i]} (${c.unit})\` : labels[i]}` produces "alpha
(lbf) (lbf)" for a channel with a unit. The displayed text is correct; only
the hover tooltip is wrong, and no test covers the title.

**Suggested fix:** `title={labels[i]}` — the ternary and its redundant
`as string` cast both go away (seriesLabels returns `string[]`).

**Refs:** design D2 (legend names each channel and its unit).

### CR-1-9 · minor · RowPanel.tsx:75-81 · rowModel.ts:189-225

**What's wrong:** Hot-path cost of the legend readout. The `readout` useMemo
deps are `[cursorTime, data.series]` — so on EVERY cursor bucket step, EVERY
row rebuilds the union axis (Set + sort, O(N log N)) and all per-channel maps
(O(N·C)). Even after CR-1-1's identity fix, this per-step React work remains;
hover is the most frequent interaction in the feature.

**Evidence:** By inspection; at 10k buckets × 20 channels × K rows this is
~200k map ops per row per step (numbers unverified — measure on the live pass
with the kept burst runs, per the design's test strategy).

**Suggested fix:** Split the memo: axis + columns + dataRows per `data.series`
(rebuild only when a query lands), then snap per `cursorTime` (binary search
over the precomputed dataRows). The snap logic is already a separate concern
inside the function.

**Refs:** design Fork F, D3 (per-row density caps); test strategy (live visual
pass).

### CR-1-10 · minor · design.md:156-162 vs shipped shape

**What's wrong:** The interface contract names modules the slice does not
ship, with no recorded deviation. The contract: "the row-stack state (model +
actions create/merge/move/remove/expand)" and "the lens+cursor sync module";
Fork B(i)'s rationale: "a stack-level module broadcasts the lens and cursor";
D3/D4: "the stack owns one lens" / "One cursor time, owned by the stack."
Shipped: rowModel.ts has create/merge/move/remove/reorder but NO expand action;
there is no sync module — the cursor broadcast is TimeseriesPlot props
(onCursor/externalCursorTime/isCursorSource) with parent-owned state, and
RowStack is a pure pass-through that owns neither lens nor cursor.

**Evidence:** The behavior contract (one shared cursor, one shared lens) is
preserved once the parent wires it — the deviation is structural, not
behavioral, which is why this is minor rather than the checklist's default
(major for undocumented deviations). But a future maintainer following
design.md looks for a sync module that does not exist, and the traceability
table's "Vitest sync" verification now means prop-level tests, not module
tests.

**Suggested fix:** Record the deviation in design.md (props-based broadcast +
parent-owned stack state; expand state rides the parent's expandedId), or land
the state container/sync module with the rewiring commit and update the
traceability wording to match.

**Refs:** design D3/D4, Interface contracts, Fork B(i), Risk 1.

### CR-1-11 · nit · design.md:3

Status header still reads "**proposed** — PDR pending (2026-12-09)" although
the PDR passed (dab26db, verdict recorded) and the same docs commit (7cf886d)
flipped user-stories.md and requirements.md statuses to approved. Stale
self-description; the docs commit's own message says the status columns "had
been missed" — this one was missed too.

### CR-1-12 · nit · TimeseriesPlot.tsx:579, 1039 vs seriesStyle.ts:21-23

The extraction left the chart on `PALETTE[i % PALETTE.length]` inline at both
sites while seriesStyle exports `seriesColor(i)` for exactly this (the legend
uses it). Use the helper at both sites so the palette has one call pattern.

### CR-1-13 · nit · rowModel.test.ts:184-189

"declares a minimum for every row kind" only checks `numeric > 0`. The Record
type (rowModel.ts:30) is the real enforcement — the test is fine as a smoke
test, but its name overclaims what it verifies; the inline comment already
half-admits it. Either iterate the (single) kind honestly or let the comment
carry the point.

### CR-1-14 · nit · RowStack.tsx:285-289

The row wrapper's `min-h-0` class is dead — the inline `style={{minHeight}}`
always wins (inline beats class), so the wrapper can never shrink below 180px
regardless of the class. Harmless, but it reads as if shrinking were possible;
drop the class or comment why it is there.

## Gaps

- **G1 — cursor state outlives its source (rewiring-commit contract).**
  `destroy()` fires no null-idx setCursor (the CR-4-4 parity note,
  TimeseriesPlot.tsx:344-348, 997-999). Removing the HOVERED row, or any
  layout-change recreation of the source row's plot, leaves the parent's
  `cursorTime`/`sourceRowId` stale: other rows keep their hairlines and legend
  values at a dead row's last time. The rewiring commit must clear (or re-sync)
  cursor state when the source row is removed or recreated, and the test plan
  should grow a row for it.
- **G2 — reorder is pointer-only.** No keyboard path to reorder rows, and the
  insertion line is visual-only (`aria-hidden`, no live-region announcement).
  REQ-ts.row-arrange mandates drag as the mechanism and is silent on keyboard,
  so this is not a requirement violation — but WCAG 2.5.7 (AA, Dragging
  Movements) asks for a single-pointer alternative for non-essential drag
  interactions, and axe scans will not catch it (manual only). The design's
  a11y risk note (#4) covers focus-mode controls, not reorder. Route to Mark
  as a gap: keyboard reorder affordance (move-up/down controls or arrow keys on
  the handle) or an explicit acceptance of drag-only.
- **G3 — untested paths worth adding:** (a) gesture-level UPPER-half drop
  (only lower-half is pinned at the gesture level, RowStack.test.tsx:156-181;
  the model covers both); (b) `pointercancel` aborts the drag and restores the
  body cursor (RowStack.tsx:149-155, untested); (c) `valuesAtCursorTime` with a
  cursor outside the data range (clamps to first/last data row — verified by
  reading, untested); (d) a misaligned/partial series (CR-1-3's failure mode —
  would pin the fix); (e) cross-row cursor sync (hover one row → another
  row's hairline moves) is not unit-testable without a parent; the planned
  e2e must cover it (test-plan's REQ-ts.row-cursor row already says so).
- **G4 — PDR default "drag auto-scrolls when dropping near a stack edge"
  (design.md:224-225).** Unimplemented for the reorder gesture (A1 does not
  mention it) and still pending for the tree→stack drag (next commit). On a
  scroll-as-list stack — A1's whole point — off-screen rows are unreachable by
  direct drop; the workaround (wheel-scrolling over a legend mid-drag; pointer
  capture does not redirect wheel events) is undiscoverable. Implement in the
  rewiring commit or record the removal in A1.

## Observations

- **O1 — per-row legend timestamps can differ.** RowPanel shows
  `formatEpochMsUtc(readout.x)` — the row's OWN snapped axis value
  (RowPanel.tsx:174-178), so with differing per-row grids two legends can show
  marginally different instants for "the shared cursor." Inherent to D3's
  per-row density caps; worth a UX eyeball on the live pass — if it reads as
  inconsistent, display the raw `cursorTime` instead.
- **O2 — handoff flicker.** Pointer A→B: A's leave clears the stack before
  B's enter re-sets it; depending on React batching, non-source hairlines may
  flicker off for a frame. Transient; verify on the e2e/live pass (related to
  CR-1-5).
- **O3 — cap parity confirmed.** ROW_CHANNEL_CAP=20 matches the server's
  MaxChannels=20 (series.go:49); merge/move cap errors name the cap, as
  REQ-ts.row-merge requires ("visible" rendering is the parent's job at
  rewiring).
- **O4 — reorderRows math is correct.** Verified all four adjacency cases
  (drag-over/under, adjacent pair swap, no-op) plus self/unknown-id identity
  returns; the model tests pin them well (rowModel.test.ts:148-181).
- **O5 — snap parity confirmed.** `valuesAtCursorTime`'s tie rule (`<=` →
  left) matches the plot's `nearestDataRow` exactly (rowModel.ts:221-224 vs
  TimeseriesPlot.tsx:417-419), and snapping an already-snapped time is
  idempotent — the legend and the crosshair describe the same drawn point, as
  the doc claims. The only divergence is under server-contract violation
  (avg-only dataRows vs envelope-cell dataRows) — defensive note, not a
  finding.
- **O6 — docs commit is consistent otherwise.** The requirements changelog
  (2026-12-09, REQ-ts.row-arrange row) records A1/A2 and the status flips;
  the test plan gained the row-arrange row and dropped the stale Enter/+ path;
  US-ts.row-arrange's acceptance criteria match A1's text (threshold, opt-out,
  focus disable, insertion line, min-height/scroll). The only inconsistency is
  CR-1-11.
## Triage & dispositions (orchestrator, 2026-12-09)

Commit 3 (the Explore rewiring) was already in flight when round 1 landed;
the in-scope findings ride that commit, the rest go to a small fix pass or
are deferred with reasons. Dispositions below are final once commit 3 lands
(shas recorded there).

| Finding | Disposition |
| --- | --- |
| CR-1-1 (major) | FOLDED into the rewiring commit: resolve per-row channels once (useMemo keyed on rows/channelsById) so cursor-only re-renders never re-enter the creation effect. Verify on landing — reviewer is right that it becomes a blocker mounted unfixed. |
| CR-1-2 (major) | COVERED by the rewiring brief §4: `showXAxis` prop on TimeseriesPlot + a stack-bottom shared axis fed from the lens state. Verify on landing. |
| CR-1-3 | FOLDED: RowPanel keys legend values by channel id (map built from `data.series`), not series order; partial/missing series read null. |
| CR-1-4 | FOLDED: per-row stable ref callback in RowPanel; Explore's handle registry is a ref-based useCallback (never state — the render-loop hazard the reviewer flagged). |
| CR-1-5 | DEFERRED: transient and self-healing per the reviewer's own reading. Watch O2's handoff flicker on the live/e2e pass; if observed, fix with a separate dedup ref for non-source hairlines + grid-identity deps on the external effect. |
| CR-1-6 | FOLDED: reorder guards key on the RESOLVED expanded row; row removal clears expandedId/sourceRowId/cursorTime (also closes G1). |
| CR-1-7 | FOLDED: real highlight classes — section-level ring while dropActive, per-row ring/tint on hoverRowId — and the test asserts the visible effect, not the attribute. |
| CR-1-8 | FOLDED: `title={labels[i]}`. |
| CR-1-9 | DEFERRED: measure on the live pass against the kept burst runs; if hover is hot, split the memo (axis/columns per series, snap per cursorTime). |
| CR-1-10 | The rewiring lands parent-owned stack state (props-based broadcast, expand via parent state). Record the structural deviation in design.md's interface contracts when commit 3 lands. |
| CR-1-11 | FIXED 2026-12-09: design.md status header flipped to approved (rides the post-rewiring docs commit). |
| CR-1-12/13/14 | FIX PASS after the rewiring: `seriesColor(i)` at both TimeseriesPlot sites; honest name (or iteration) for the ROW_MIN_HEIGHT test; drop the dead `min-h-0` class on the row wrapper. |
| G1 | FOLDED with CR-1-6 (clear cursor/expand state when the referenced row is removed); test-plan row for it joins the fix pass. |
| G2 | DEFERRED to fast-follow, flagged to Mark for slice acceptance: keyboard reorder (Alt+ArrowUp/Down on the focused row handle + live-region announcement). Not inflating commit 3; WCAG 2.5.7 gap stands until then. |
| G3 | PARTIALLY FOLDED: upper-half drop + pointercancel tests ride the rewiring; the out-of-range-cursor clamp test and the partial-series test (CR-1-3's failure mode) join the fix pass. |
| G4 | DEFERRED + RECORDED: A1 now notes the auto-scroll default is unimplemented (wheel-then-drag reaches off-screen rows); fast-follow candidate, flagged to Mark. |
| O1 | WATCH on the live pass: if per-row legend timestamps read as inconsistent, switch the legend to the raw cursorTime. |
| O2 | WATCH with CR-1-5 on the e2e/live pass. |

---

# Round 2 — the Explore rewiring

Round 2 · reviewer: independent subagent (code-review skill) · date: 2026-12-09
Review unit: `feature/row-plot` commits 1b2ba90 (rewire the plot surface to the
row stack), db93ddc (capture cites the queried bucket count), da39814 (round-1
fix pass). Range `79c1063..da39814`, 11 files, +1595/−942.

## Summary table

| Round | Commits | blocker | major | minor | nit | Total |
| ----- | ------- | ------- | ----- | ----- | --- | ----- |
| 2 | 1b2ba90, db93ddc, da39814 | 0 | 0 | 2 | 3 | 5 |

Gates (run on the review unit): `bun run test:unit` — 267 passed (15 files);
`bunx tsc -p tsconfig.app.json --noEmit` — clean; `bun run lint` — 0 errors,
the 2 known badge/button react-refresh warnings. e2e not run (parallel agent
owns the stack; the Playwright rework is in flight, uncommitted — see Gaps).

### Summary

The rewiring lands the hard parts of the design in a testable shape: rows are
the source of truth, the fan-out/deadband/escape rules are per row, the
generation discipline (the stale-drop guards the code comments carry —
CR-2-1/CR-3-2/CR-5-1, plot-link-lineage IDs, not this register's) transfers
cleanly to the rows model and is pinned by interleaved-promise tests that
reproduce the exact navigation races, and every round-1 FOLDED disposition is
verifiably closed in
code — the memoized channels, the id-keyed readout, the stable ref callbacks,
the resolved-expanded guards, the visible drop highlight, the title fix, and
the whole fix pass. The shared bottom axis (CR-1-2) is implemented and its
collapse mechanism checks out against the pinned uPlot 1.6.32 source
(`size: () => 0` keeps the grid pass alive where `show: false` would skip it;
`padding: [0,0,0,0]` retires the auto-pad strips). Two minors stand: the
agreed design.md recording of the structural deviation (CR-1-10's disposition)
never happened, and the multi-row lens broadcast + triggering-set fan-out — the
core clause of REQ-ts.row-cursor — has no Vitest coverage even though the
Explore harness can now pin it. The nits are comment-accuracy and scoping
items. No correctness defect found in the fan-out, the seed/rollback, the
capture rule, or the busy/generation state machine; the riskiest remaining
areas are the transient lens/data mismatch classes (all self-healing — see
Observations) and the not-yet-reworked e2e suite.

### Coverage

Reviewed: Explore.tsx in full (final state + diff), Explore.test.tsx (harness,
helpers, and every describe block; test-name diff old-vs-new: 49→49, two
renames, no deletions), RowStack.tsx + tests, RowPanel.tsx, TimeseriesPlot.tsx
diff + new row-mode lens/axis tests, rowModel.test.ts diff, ChannelTree.tsx +
test diff (A2), test-utils/resizeObserver.ts. Cross-checked against design.md
(D1–D10, A1/A2), requirements.md REQ-ts.row-*, user-stories.md "Stories — row
plot", test-plan.md row-* rows, and the uPlot 1.6.32 source in node_modules
(grid pass, axis sizing, autoPadSide, setData scale reset). Not reviewed: the
e2e suite (stale at the review unit's commits; rework in flight, uncommitted —
a parallel agent owns the stack), and the live visual pass (not runnable here).

## Round-1 closure verification

| ID | Disposition | Status | Evidence |
| -- | ----------- | ------ | -------- |
| CR-1-1 (major) | FOLDED | **VERIFIED CLOSED** | RowStack.tsx:178-189 — `channelsByRow` useMemo keyed `[rows, channelsById]`; cursor-only re-renders hand TimeseriesPlot a stable `channels` identity, so the creation effect (deps TimeseriesPlot.tsx:1010) is not re-entered. Pinned by RowStack.test.tsx:167-196 ("a cursor-only re-render hands the plots a stable channels identity" — `toBe` on the array across renders, the identity test the disposition asked for). |
| CR-1-2 (major) | COVERED by brief §4 | **VERIFIED CLOSED** | `showXAxis` prop on TimeseriesPlot (docs at :199-204, default true; collapse at :768-781 + padding :704-711) and the stack-bottom shared axis (RowStack.tsx:31-100 `StackTimeAxis`, rendered once at :417-419 below the scroll column AND the focus strips) fed by `axisRange` (Explore.tsx:1673-1680 — lensWindow, else the queried range). The interface contract's "axis-visibility prop" now exists. Collapse mechanism verified against uPlot 1.6.32 source: `drawAxesGrid` skips `!axis.show` axes wholesale (grid included) but a `size: () => 0` axis stays in the grid pass — `axis._size = ceil(axis.size(...))` (:4520), `sidesWithAxes` skips zero-size axes (:3789), and `autoPadSide` would otherwise reserve a strip on the top/bottom sides whenever the y axis remains — which the `padding: [0,0,0,0]` override retires. Tests pin the option shape (TimeseriesPlot.test.tsx:1157-1193) and the axis renders once (RowStack.test.tsx:162-165). |
| CR-1-3 | FOLDED | **VERIFIED CLOSED** | RowPanel.tsx:90-96 — the readout builds a `Map<channel.id, value>` from `data.series` and reads `channels.map((c) => byId.get(c.id) ?? null)`: order-independent, missing series → null. Pinned by RowStack.test.tsx:355-393 (reversed-series and partial-series cases, fix pass). |
| CR-1-4 | FOLDED | **VERIFIED CLOSED** | RowPanel.tsx:101-106 — `attachPlot` useCallback keyed `[row.id, registerHandle]`, block body (returns void — React 19 cleanup path not triggered). Explore.tsx:328-338 — `registerHandle` is a ref-based useCallback (a `Map` in a ref, never state — the render-loop hazard is gone); the prop contract is documented at RowPanel.tsx:38-43 ("must return void; called with null on detach; store handles in a ref, never state"). |
| CR-1-5 | DEFERRED | **STILL OPEN (deferred), no regression** | Untouched by the diff: the external-cursor effect's deps remain `[externalCursorTime, isCursorSource]` (TimeseriesPlot.tsx:1044); the comment now argues the shared dedup guard is safe by construction (non-source rows only; source change re-runs). The grid-change staleness half (hairline pixel position after an in-place swap or a `setXWindow` broadcast) remains as round 1 described — transient, self-healing. Watch conditions (O2, live/e2e) stand. |
| CR-1-6 | FOLDED | **VERIFIED CLOSED** | RowStack.tsx:195-196 — `expandedRow` resolved ONCE (found row, not the id); `startReorder` guards on it (:203) and `reorderDraggable={expandedRow === null}` (:331) — layout, strips, and reorder guards can no longer disagree. Row removal clears `expandedId` on every path: removeChannel (Explore.tsx:965-967), removeRow (:1004), confirmScopeRemoval (:1153-1155), resetPlotToEmpty (:597). |
| CR-1-7 | FOLDED | **VERIFIED CLOSED** | Visible highlight: section-level ring while `dropActive` (RowStack.tsx:349; the plot pane mirrors it at Explore.tsx:1750-1754), per-row ring on `dropHovered` (RowPanel.tsx:113) and on focus-mode strips (RowStack.tsx:367). The test now asserts the visible effect — `ring-2` on the stack and the hovered row, absent on the others (RowStack.test.tsx:132-146) — not just the attribute. |
| CR-1-8 | FOLDED | **VERIFIED CLOSED** | RowPanel.tsx:185 — `title={labels[i]}`; the unit-duplicating ternary and its cast are gone. |
| CR-1-9 | DEFERRED | **STILL OPEN (deferred), no regression** | The readout memo's deps remain `[cursorTime, data.series, channels]` (RowPanel.tsx:96) — the union-axis rebuild per cursor step stands; the fix pass added the byId map INSIDE the same memo (O(S) per step), which the deferral subsumes. Measure-on-live-pass condition stands. |
| CR-1-10 | record when commit 3 lands | **CODE CLOSED, RECORDING NOT DONE** | The shipped shape matches the disposition's description (parent-owned stack state in Explore; props-based broadcast; expand via parent `expandedId`; rowModel has no expand action). But design.md's Interface contracts (:157-163) still promise "the row-stack state (model + actions create/merge/move/remove/expand)" and "the lens+cursor sync module", and no doc records the deviation (grep: no "deviation"/"parent-owned" in the row-plot docs; the post-rewiring docs commits touched only the status header, A1, and the test plan). → carries forward as CR-2-1. |
| CR-1-11 | FIXED | **VERIFIED FIXED** | design.md:3 — "Status: **approved** — PDR passed (2026-12-09…)". |
| CR-1-12 | FIX PASS | **VERIFIED CLOSED** | `seriesColor(i)` at both TimeseriesPlot sites (:599, :1088); the `PALETTE` import is gone. |
| CR-1-13 | FIX PASS | **VERIFIED CLOSED** | rowModel.test.ts:194-200 — the test now pins the shipped value (`toBe(180)`) and names the Record type as the enforcement, honestly. |
| CR-1-14 | FIX PASS | **VERIFIED CLOSED** | RowStack.tsx:409 — the dead `min-h-0` is off the row wrapper (inline `minHeight` remains). |
| G1 | FOLDED with CR-1-6 | **CODE VERIFIED CLOSED; Vitest coverage delegated** | Every removal path clears the cursor/focus state when the referenced row goes: removeChannel (Explore.tsx:961-967), removeRow (:1000-1004), confirmScopeRemoval (:1149-1155), and resetPlotToEmpty (:597-599, used by every seed rollback). The test-plan row-cursor line carries the clause (60ee883). No Vitest drives it — the Explore harness's uPlot stub cannot emit setCursor events, so cursor state cannot be set there; the clause rides the planned Playwright rework (test-plan delegates cross-row behavior to it). |
| G3a/b | ride the rewiring | **VERIFIED CLOSED** | RowStack.test.tsx — "dropping on a row's UPPER half inserts above it" (insertion line at `top`, `onReorder(…, false)`) and "pointercancel aborts the drag — no reorder, the cursor is restored". |
| G3c/d | join the fix pass | **VERIFIED CLOSED** | rowModel.test.ts:146-155 — out-of-range cursor clamps to first/last data row; RowStack.test.tsx:355-393 — id-keyed alignment under a reordered series + em dash for a channel missing from the series (CR-1-3's failure mode). |
| G2 | DEFERRED fast-follow | **STILL OPEN (deferred)** | Out of this commit's scope per disposition; flagged to Mark for slice acceptance. |
| G4 | DEFERRED + RECORDED | **AS DISPOSED** | design.md A1 (:252-256) records the auto-scroll default as unimplemented; fast-follow candidate. |
| O1 / O2 | WATCH | **STILL WATCHING** | O1 stands (RowPanel.tsx:199 still formats the row's OWN snapped `readout.x`); O2 folds into the CR-1-5 watch. |

## Findings

### CR-2-1 · minor · design.md:157-163 (Interface contracts)

**What's wrong:** The CR-1-10 disposition's recording half never happened. The
contract still names modules the slice does not ship — "the row-stack state
(model + actions create/merge/move/remove/expand)" and "the lens+cursor sync
module" — while the shipped shape is parent-owned state inside Explore,
props-based broadcast, and expand as parent `expandedId` state (rowModel.ts
ships create/merge/move/remove/reorder only). The triage table's own words:
"Record the structural deviation in design.md's interface contracts when commit
3 lands." Commit 3 landed; the two docs commits after it (60ee883, e998401)
touched design.md only for the status header and A1. An undocumented
structural deviation is a finding by the checklist; the behavior contract is
intact, so this stays minor (as round 1 rated CR-1-10), but the agreed record
is now two commits late.

**Evidence:** design.md:159-161 (verbatim contract text); grep for
"deviation"/"parent-owned"/"sync module" across docs/design/row-plot/ and
docs/test-plan.md — only the stale contract line matches; `git show 60ee883`
(design.md changes: status header + A1 auto-scroll note only).

**Suggested fix:** One paragraph under Interface contracts (or a short
"Implementation deviations" section): the stack state is parent-owned (Explore
holds rows/rowsData/lensWindow/cursorTime/expandedId), the cursor+lens
broadcast rides component props and the per-row handle registry (no sync
module), and expand state rides the parent's `expandedId` (no model action).
Update the traceability wording ("Vitest sync") to prop-level tests in the
same pass.

**Refs:** CR-1-10 disposition (triage table), design D3/D4, Interface
contracts; review checklist §1 (undocumented deviations).

### CR-2-2 · minor · Explore.tsx:1284-1322 (handleZoomSettle) · Explore.test.tsx:1320-1502

**What's wrong:** The multi-row half of the shared-lens clause has no Vitest
coverage. REQ-ts.row-cursor: "a settled zoom or pan gesture on any row shall
apply to the whole stack"; test-plan's row-cursor line lists "settled zoom
re-queries every row under the existing deadband" as Vitest verification. The
suite pins single-row settle re-query (wheel → re-query at the narrower window,
deadband hold, density-floor saturation, escape re-query) and multi-row ADD
fan-out — but never a settle on a two-row stack: the broadcast loop
(Explore.tsx:1307-1310 — `setXWindow` to every OTHER row, skipping the
triggering row) and the triggering-set filter (:1284-1304 — per-row deadband
across rows with differing committed counts) are exercised only with one row.
A regression that broadcasts to the triggering row itself, skips non-triggering
rows, or mis-filters the set would pass the whole suite.

**Evidence:** The map-zoom describe (Explore.test.tsx:1320-1502) renders one
row in every test; no test asserts another row's window moved or that a
non-triggering row burned no query. Unlike cross-row CURSOR sync (round 1's
G3e — not unit-testable without a parent; the stub cannot emit setCursor),
this is testable in the existing harness today: FakeUPlot records `setScale`
calls and the live `scales.x` window (Explore.test.tsx:134-141), and the
density-cap test already builds a two-row stack with differing committed
counts (:1230-1239).

**Suggested fix:** One two-row settle test: zoom the fast row past the
deadband; assert (a) the slow row's graph window equals the lens window
(the broadcast landed, `setScaleCalls` ≥ 1), (b) the triggering row was not
re-broadcast, (c) `fetchSeries` fanned out over exactly the triggering set
with the per-row capped counts. The e2e rework covers the same ground at the
journey level; this pins the wiring at the unit level where it can fail
fast.

**Refs:** REQ-ts.row-cursor; design D3 ("settle broadcasts the visual window
to every row — and the re-query fans out"); test-plan REQ-ts.row-cursor;
review checklist §7 (required behavior tested).

### CR-2-3 · nit · Explore.tsx:1419-1435 (capturePlot committed-count rule)

**What's wrong:** The rule is sound (see Observations O3), but the fallback
comment oversells it: "derive the flat set's count instead — deterministic
from the channel list and the range." Deterministic, yes — but for diverging
per-row caps the flat derivation can be FINER than the slowest row's actual
committed count (the suite's own case: thrust commits 900, ego commits 599,
capture cites 900 — Explore.test.tsx:1279-1317). A replay seeds one overlay
row at the stored count, and the server buckets every channel identically, so
the slow channel comes back with empty buckets — gapped traces the captured
session never showed connected. That is the pre-slice flat-plot semantics
(db93ddc's message documents the trade), not a regression — but a maintainer
reading the code finds no hint that the cited count may describe no row's
actual query.

**Evidence:** Explore.tsx:1443-1450 (fallback branch + comment);
Explore.test.tsx:1304-1316 (the 900 citation over a 599-committed row);
timeseries.ts:139-159 (`densityCappedBuckets` caps at the FLAT set's finest
interval — ≥ every single-row cap).

**Suggested fix:** One comment line on the fallback: the flat derivation is
the legacy snapshot rule — deterministic, but a slow row's replayed trace can
gap where its own row rendered connected; the single-count contract (D8)
leaves no better option this slice.

**Refs:** design D8; db93ddc commit message; REQ-ts.row-query.

### CR-2-4 · nit · Explore.tsx:1543-1559 (hitRow)

**What's wrong:** The drop hit-test queries the whole document for
`[data-row-id]`; RowStack's own reorder hit-test is scoped to `stackRef`
(RowStack.tsx:216). Today only RowPanel and the focus strips carry the
attribute (grep-verified), so behavior is correct — but any future component
that tags a surface `data-row-id` silently becomes a drop target for tree
drags, and the failure mode (drops landing on the wrong surface) is exactly
the kind a scoped query prevents at zero cost.

**Suggested fix:** Scope to the plot pane: `plotPanelRef.current?.querySelectorAll(...)`
(the ref is already on the drop-target section, Explore.tsx:1744-1745).

**Refs:** design D2 (the row is the drop surface); review checklist §5
(hard to misuse).

### CR-2-5 · nit · Explore.tsx:1238 (reloadAtRange onFailure)

**What's wrong:** `onFailure: () => setQueriedRange(prevRange)` is a no-op:
`prevRange` is captured from `queriedRange` before the load, the range commit
moves into `onCommit` (success only), and the busy window blocks every
concurrent mutator — so at failure time `queriedRange` still equals
`prevRange`. Harmless defense-in-depth, but it reads as if the range advanced
optimistically and rolled back, which the design deliberately does not do.

**Suggested fix:** Drop the line (the comment above already states the
success-path-commit rule), or keep it with a one-line "belt-and-suspenders:
queriedRange never advances before onCommit" note.

**Refs:** review checklist §6 (names tell the truth); the add/remove
onCommit/onFailure pattern this mirrors.

## Gaps

- **G-1 (round 2) — e2e rework in flight, not yet committed.** The review
  unit's commits leave `redata-frontend/e2e/` untouched (timeseries.spec.ts
  still drives the old flat-plot DOM at 79c1063). The rework is visibly in
  progress in the working tree (uncommitted, owned by the parallel agent:
  row-legend/`data-row-id` locators and the empty-state reads are landing as
  of this review), but until it is committed and green, the cross-row clauses
  (hover one row → every hairline moves; one `series` query per row at the
  shared range; the drag journeys; axe in focus mode) are unverified
  end-to-end — the Vitest suite cannot cover cursor sync (the uPlot stub
  cannot emit setCursor) or the drag journeys at all. The test plan's row-*
  rows stay "planned" until then; the register should carry this until the
  rework lands (and CR-2-2's unit-level pin should land with it, not instead
  of it).
- **G-2 (round 2) — collapsed-axis rendering is source-verified only.** The
  gridlines-survive claim is verified against the uPlot 1.6.32 source and the
  option shape is pinned, but jsdom has no canvas: the visual result (gridlines
  present, no bottom band, no stray border at the size-0 axis's basePos, the
  stack axis's labels aligning with the rows' gridlines post-settle) needs the
  design's live visual pass on the kept burst runs. Not a finding — the
  design's test strategy already schedules it — but name the checks so the
  live pass looks for them.

## Observations

- **O3 — the capture rule is sound; the diverging case is the legacy rule.**
  Walked every edge from the brief: rows in error with stale series and rows
  never loaded are both unreachable at capture (the guard requires every row
  `'ok'`, Explore.tsx:1386-1392 — the button's `disabled` mirrors it); mixed
  counts fall back to the flat derivation, which is exactly the pre-slice
  behavior; the single-count cases are provably identical to the flat
  derivation EXCEPT the seeded session — where db93ddc's citation of the
  stored count is the fix (re-capture keeps 300, not a re-derived 1200;
  Explore.test.tsx:1188-1203). For a single row the two rules always agree
  (same channels, range, width → same derivation). `committed.length === 0`
  is unreachable behind the guard; the `buckets > 0` filter is defensive
  (the server validates 1..10000 at capture).
- **O4 — the generation discipline transfers intact.** Every loader passes its
  gen (seed, add, reload, settle, reset-zoom, retry — all six call sites), so
  `lastLoadGenRef` always names the latest loader; the bare-entry settle's
  stranded-vs-live test (token ≠ current → settle; token === current → leave
  the live loader alone) is pinned by three interleaved-promise tests
  (Explore.test.tsx:2361, 2438, 2486) plus the CR-3-1/CR-3-2 pairs. The
  sharpest edge traced — a newer loader SKIPPING a row an older, stale loader
  left 'loading' — is unreachable: every gen bump either wipes statuses
  synchronously (seedFound's `setRowsData({})`, resetPlotToEmpty) or opens the
  busy window until a landing settles them, and no loader can start while
  busy. StrictMode's double-effect is guarded by the ref (and the harness
  renders Explore in StrictMode, so the seed tests exercise it).
- **O5 — transient lens/data mismatch classes, all self-healing.** (a) A
  failed zoom re-query leaves `lensWindow` set over a stale `queriedRange`
  (no onFailure on the settle path) — the axis and the broadcast rows show the
  failed lens until Reset zoom / Reload / the row's Retry; (b) a partially
  failed settle commits some rows at the new range while `queriedRange` stays
  old — the deadband reads a slightly wrong `queriedSpan/buckets` for the
  winners until the next commit; (c) focus-mode toggling remounts every
  RowPanel (different DOM position), so a gesture in flight at the toggle is
  visually lost (recreation opens at the data extent; the pending settle timer
  dies with the teardown) and `resetToOverview`'s broadcast during busy can be
  wiped by an in-flight landing's setData scale reset. All three recover via
  documented controls and converge on the next successful commit; none
  corrupts state. Worth an eyeball on the live pass (G-2's list).
- **O6 — render-time ref mirrors (Explore.tsx:415-422).** `rowsDataRef` /
  `channelsByIdRef` are assigned in the render body — a concurrent-mode
  discarded render can leave the mirror one step stale, and the loader reads
  it for the in-flight skip and channel resolution. Blast radius is tiny (one
  discarded render behind; worst case an extra or skipped query in one
  fan-out, corrected by the next op), the pattern is the codebase's
  established latest-value idiom (TimeseriesPlot's `onCursorRef` /
  `onZoomSettleRef` predate the diff), and an effect-synced mirror has its own
  event-timing gap. No action; noted so the next maintainer knows the trade
  was seen.
- **O7 — the drivable resize observer cannot reach the shared axis.**
  `resizeTo` fires callbacks with empty entries (resizeObserver.ts:77-81), and
  `StackTimeAxis` reads `entries[0].contentRect.width` — so in jsdom the strip
  keeps width 0 and renders no labels (the existence test passes; the label
  ladder is covered at the `timeAxis` unit level and the strip wiring only by
  e2e/live). The fire-all change itself is sound for the other suites:
  single-plot suites hold one live observer at a time (recreation disconnects
  the retired one — the new `disconnect()` splice), stale observers' callbacks
  are inert (`uplotRef.current === graph` guards), and the act() wrap still
  flushes. No masking observed; 267 green.
- **O8 — adds fan out over every row.** `addChannels` re-queries all rows
  (range re-affirmed or widened by `plotRange` over the flat set) — K rows →
  K queries per add, where the flat era sent one. Correct (the range is a
  union property) and consistent with the design's acknowledged fan-out risk
  (Risk 2: "watch request counts in e2e"); the reload-rollback test's 3→4
  call-count change is this fan-out, explained in-test
  (Explore.test.tsx:2092-2097), with the rollback invariant itself preserved.
- **O9 — seedError is deliberately session-level.** A failed seed's callout
  survives code→bare navigation (it describes the seed, not the URL) and
  clears on the next query start, removal, or code revisit (Explore.tsx:500,
  730, 971, 1006, 1158) — as documented at :319-323. Noted so the live pass
  does not read the lingering callout as a bug.
- **O10 — A2 removal is clean.** `plottedChannelIds` is gone from the prop
  surface and the whole src tree (grep: zero references); the widget, its
  tests, and the CheckIcon import are out; Enter-on-focus still routes through
  `activate()` → `onAddToPlot` (ChannelTree.tsx:503-510) and the inspector's
  Add path is untouched (ExploreInspector.test.tsx pins it); the three add
  paths (drag, Enter, inspector) each keep a covering test or the planned
  e2e. Ruled section banners are converted to plain wraps across the diff's
  files (grep: none remain) per the comment policy.

## Triage & dispositions (orchestrator, 2026-12-09)

All five round-2 findings closed in the fix pass (ba60280); none deferred.
The e2e rework landed as b1e14a1 (32/32 green against the live stack, axe
clean on the new aria surface, zero dropped assertions). Note the 32/32 ran
against the bundle built BEFORE ba60280's src changes — the re-run against
the rebuilt stack is the verification gate for the final state.

| Finding | Disposition |
| --- | --- |
| CR-2-1 (minor) | CLOSED with the docs commit carrying this triage: design.md gains an "Implementation deviations" section recording the shipped shape (parent-owned stack state in Explore, props-based broadcast + handle registry instead of a sync module, rowModel ships create/merge/move/remove/reorder only — expand is layout state, the axis prop shipped as `showXAxis`), and the traceability matrix's row-cursor cell now reads prop-level/page-level tests. |
| CR-2-2 (minor) | CLOSED in ba60280: the two-row broadcast pin ("a settled zoom on one row broadcasts the lens to the stack and re-queries only the triggering set") asserts the triggering set (the saturated 1 Hz row burns no query), the visual lens landing on the NON-triggering row through setXWindow (setScale counter + window match within 2 ms of the queried range), and the triggering row's re-query carrying the narrower range. Plot resolution goes through each row's container: adding a row re-computes the channels memo and recreates the other rows' plots, so graph indexes lie. |
| CR-2-3 (nit) | CLOSED in ba60280: the capture fallback comment names the legacy semantics (the flat derivation can gap a slow row's replay where its own row rendered connected). |
| CR-2-4 (nit) | CLOSED in ba60280: the drop hit-test scopes to the plot pane's `[data-row-id]` surfaces; a matching surface outside the pane can never become a drop target. |
| CR-2-5 (nit) | CLOSED in ba60280: reloadAtRange's no-op `onFailure` removed — the range commit lives in the success path alone (the now-unused `queriedRange` dep goes with it; lint back to the 2 known warnings). |
| G-1 (gap) | CLOSED by b1e14a1 + ba60280 landing together — the reviewer's caveat (the pin lands WITH the rework, not instead of it) holds. The cross-row clauses' e2e coverage is what remains: see the gaps below. |
| G-2 (gap) | STAYS OPEN — a live visual pass item, scheduled by the design's test strategy: gridlines survive the size-0 axis, no bottom band, no stray border at the axis basePos, stack-axis labels aligning with the rows' gridlines post-settle. The checks are named here so the live pass looks for exactly them. |

### E2E observations (from the rework report)

- **E2E-OBS-1 — cross-run legend ambiguity: DEFERRED.** Rows carry no run
  attribution, so the same channel plotted from two runs into separate rows
  renders identical legends (the old chips disambiguated with a "— runName"
  suffix; within-row multi-run legends do disambiguate). Low frequency — a
  deliberate two-run plot of one channel. Fast-follow candidate: a row-level
  run badge or suffix when the stack spans runs. Flagged for Mark's slice
  acceptance.
- **E2E-OBS-2 — failed adds are announcement-only: DEFERRED.** A failed add
  commits no row (R-4), so no row-level strip can render; the status
  announcement is the only reason, and a user who misses it sees the plot
  stay empty. Fast-follow candidate: a session-level callout mirroring
  seedError. Watch condition: reported on the live/e2e pass.
- **E2E-OBS-3 — per-row queries break the wire premise: NO ACTION.** "The
  last series query" is no longer the flat plotted set; plot-state assertions
  must read the createPlotSnapshot mutation. The translated specs encode
  this; recorded here for future contributors.

### Playwright coverage gaps (translation preserved the old; the new clauses did not land)

The rework translated the existing specs to the new DOM; the test plan's
row-* Playwright clauses for the NEW behaviors remain planned:

- **row-cursor** — hover on one row moves the whole stack (crosshair on every
  row, legend values at cursor). The unit pin is prop-level; the uPlot stub
  cannot emit setCursor, so e2e is the only true check.
- **row-merge** — drag onto an existing row merges + the ring highlight; cap
  rejection announced.
- **row-create** — tree drag → new row (the Enter path is covered by the
  translation).
- **row-expand** — expand/restore journey + axe in focus mode.
- **row-arrange** — legend drag-reorder journey (G2's keyboard clause stays
  deferred as recorded).
- **row-query** — request-capture per-row query shape (the capture-mutation
  read covers the snapshot clause).

Disposition: a coverage dispatch lands these as additional specs against the
rebuilt stack before the verification pass, so the test plan's row-* rows can
move off "planned". Zoom capture rode the translation (the plot-link zoom
fields' semantics are unchanged).

### Security-review judgment (Phase 5)

No `security-review` pass on this slice: the diff is entirely client-side
presentation and state (Explore's rows model, RowStack/RowPanel rendering,
the tree's widget removal). No authentication, authorization, sessions, input
parsing or validation, file handling, payments, cryptography, secrets, or
untrusted-input endpoints changed; the capture mutation and the series query
shape are untouched (the per-row fan-out is client-side over the existing
operations). Recorded per the workflow's skip-with-note rule.

## Documentation review (technical-writer, 2026-12-09)

(The pass's product gaps carry TW-G prefixes: round 1 already spent the
bare G1-G4 ids, and register ids stay unambiguous.)

The DoD's user-facing-docs pass ran over the docs site after the guide
rewrite. The reviewer verified every Plot-section claim against the shipped
code (add paths, merge/move, reorder, focus mode, shared cursor + lens,
stack-bottom axis, the per-row re-query rule, band/dot/gap, axis ladder,
empty-state text, one-row snapshot seeding) — the rewrite is accurate — and
swept all of docs/site: no chips/overlay/readout-table residue survives
anywhere. Findings and dispositions:

| Finding | Disposition |
| --- | --- |
| TW-1 (must-fix) | FIXED: the quickstart's first plot step names the shipped add paths (drag / Enter / inspector) — the removed + button is gone. |
| TW-2 | FIXED: the tree's keyboard list gains Delete/Backspace (run removal — the × is mouse-only in the tab order) and Escape (clears multi-selection); the run-removal section names the keyboard path. |
| TW-3 | FIXED (doc half): the guide names the 20-channel row cap. The requirement half — "rejected with a visible reason" vs the shipped sr-only announce — is TW-G1, below. |
| TW-4 | FIXED (doc half): the guide notes the capture carries every plotted channel in row order, capped at 20. The guard question is TW-G2, below. |
| TW-5 | FIXED: "Multi-select channels" (the Plot section's "row" means stack rows everywhere else). |
| TW-6 | FIXED: Enter/Space toggles "a run, a stream boundary, or a group". |
| TW-7 | FIXED: queries.md's series entry reads "one request per plot row". |
| TW-8 | FIXED: the schema.md comment re-wrapped. |
| TW-9 | FIXED: docs/index.md's Explore line names row-stack plotting + focus mode. |
| TW-G3 (coverage alignment) | RESOLVED by the in-flight coverage dispatch: merge-onto-row, reorder, focus mode, shared-cursor hover, tree-drag create, and per-row request capture are landing as Playwright specs — the reviewer's snapshot predated the dispatch. |

### Open product decisions for the CDR (from the docs pass)

- **TW-G1 — the cap rejection is announce-only, but the requirement says "visible".**
  REQ-ts.row-merge and US-ts.row-merge require an overflow add to be
  "rejected with a visible reason naming the cap"; the shipped rejection
  announces through the sr-only status region (Explore's single role=status
  region), so a sighted user sees nothing happen. Options: (a) a small
  visible plot-notice surface — the seedError callout pattern — which also
  covers the failed-add and busy announcements (E2E-OBS-2's class) in one
  stroke; (b) amend the requirement to "announced reason". Recommendation:
  (a) — it satisfies the requirement as approved and fixes the
  see-nothing-happens UX; it is a design addition, so it waits for Mark's
  call.
- **TW-G2 — capture past the 20-channel cap is unguarded.** A stack taller
  than 20 channels total (20/row, unbounded rows) captures unguarded and
  fails server-side, surfaced through the same sr-only channel. Options:
  disable/guard the Snapshot button past the cap (a disabled state naming
  the reason is cheap), or accept the loud failure and keep the documented
  cap. Recommendation: guard the button. Flagged either way.

### Observation (out of this slice's scope)

The dygraphs→uPlot migration (717274f) left renderer references behind in
docs/design/INDEX.md's timeseries-ingest and plot-resolution rows and in
plot-resolution's design doc — historical drift from the migration spike,
not the row slice; a dedicated docs pass should sweep it.

## CDR feedback (Mark, 2026-12-09) — rework before the verdict

Mark's CDR round raised five notes against the presented slice. Triage:
two are defects in shipped behavior (fixed inside the slice), two are
frontend scope changes (requirements amended, implemented in the rework),
one is a server-side scope change (requirements amended, scheduled as a
follow-on slice).

| # | Note | Triage |
| --- | --- | --- |
| 1 | While dragging, show a placeholder where the new row will land — "hard to see right now"; the ring highlight over an existing row is fine | Scope change — REQ-ts.row-create + US amended (drop-target preview); frontend rework. |
| 2 | Plot-area left edges misalign across rows (screenshot: a 1-channel row vs a 2-channel row — the y-axis width varies with the tick labels, so the rows' plot areas and gridlines don't line up vertically) | Defect — fix in the slice: a fixed y-axis width so every row's plot area starts at the same x; regression pin. |
| 3 | Row configuration should be preserved as part of a snapshot | Server-side scope change — the snapshot payload gains an additive rows field (grouping + order); REQ-ts.row-create + US amended; scheduled as a follow-on slice (this slice's contract was "no server change"). Proposed to ride the annotations slice's payload revision (one schema change carrying tags + rows) — flagged for Mark. |
| 4 | Zooming too far on one row (drag-select) stops the other rows from following | Defect — fix in the slice. Suspects to check first: the settle skip-while-busy is NOT queued (the lens broadcast rides the settle, so a gesture landing during an in-flight re-query never broadcasts and the others never catch up); the in-place swap's scale re-range over a widened query range; extreme windows vs the query-range widening. Reproduce first (e2e, two rows), then fix. |
| 5 | Cursor model: (a) the cursor under the mouse always tracks the plot under the mouse, (b) a second cursor in a different color on the other plots, (c) always rounding down in time — "a powerful tool for looking what all the other channels were doing at a given point in time" | Scope change — REQ-ts.row-cursor + US amended (dual cursor: raw-pointer crosshair on the hovered row, floor-snapped second cursor on the others, per-row legend reads); frontend rework. |

The CDR verdict is held until the rework lands and the CDR is
re-presented. The four decision cards (verdict, TW-G1, TW-G2, deferral
acceptance) predate this feedback and remain open.

### Defect fixes landed (2026-12-09, 9f244e8)

Items 2 and 4 fixed and gated: 272 unit · app tsc clean · lint 0 errors
(2 known warnings) · 40/40 e2e against the rebuilt stack.

- **Item 2 root cause (corrects the triage's hypothesis):** uPlot's y
  axis `size` is fixed (50px by default); the variable band is the axis
  LABEL — `calcPlotRect` adds a 30px band when an axis carries a label,
  and TimeseriesPlot set `label: units[0]` only when a row's channels
  shared one unit. Live measurement pre-fix: the unit-carrying row's
  plot area started at 80px, the unit-less row's at 50px — Mark's "the
  units cause…" was literal. Fix: `Y_AXIS_WIDTH = 64` pinned on the y
  axis, no label (the legend carries each channel's unit); labels past
  ~6 significant digits clip at the canvas edge — alignment outranks
  their legibility, documented at the constant.
- **Item 4 root cause:** the triage's busy-skip suspect was real but
  secondary; the deterministic primary was the broadcast gated behind
  the triggering-set check — a settle that burned no query also
  broadcast no lens (reproduced on the pre-fix stack: two saturated 1 Hz
  rows, deep drags #2/#3 triggered nothing, the axis froze while row 1
  kept zooming on its own scale). Fix: the visual half (broadcast +
  shared axis + lens state) rides EVERY settle ahead of both gates; the
  re-query keeps the deadband, the triggering set, and skip-not-queue.
  Two coupled hardenings: a lens-broadcast generation counter keeps
  range commits (add/reload/reset/zoom) from clearing a newer settle's
  lens, and the in-place swap captures and restores the live x window
  over the landing's re-range — "the landing changes data, never
  viewport" (this also closes the CR-1-1 class: a genuine landing
  mid-gesture no longer eats the zoom).
- **Behavior changes for the CDR re-presentation:** non-triggering
  settles now align the stack (previously silent); the rotated y-axis
  unit label is gone (the legend keeps units); every row's band is 64px.
  A settle skipped by busy leaves the stack visually aligned at the newer
  window with the in-flight older data until the next gesture re-queries
  — self-healing per the skip semantics. Known edge (pre-existing class,
  reshaped): adding a channel while a settled zoom is active — existing
  rows keep the zoom (the swap preserves it), the new row opens at the
  queried extent, and the next gesture re-aligns the stack.

### Second test-drive round (Mark, 2026-12-09) — two more defects

- **Item 6 — scrollbar jitter at the exact overflow boundary.** Sized
  exactly at the overflow threshold, the explore area oscillates between
  needing scrollbars, fast. Leading mechanism: a classic (non-overlay)
  scrollbar taking layout width when it appears; the width change reflows
  the content (tree/inspector labels wrap), which flips the overflow
  verdict, which toggles the scrollbar — the loop. Fix:
  `scrollbar-gutter: stable` on the app's scrollers (the stack's scroller,
  the tree, the inspector, the legend column) — the gutter is reserved
  whether or not the bar shows, so the toggling can never move the
  layout. Reproduce at the boundary to confirm the loop before fixing.
  Predates the scrollbar theming (color-only; no layout effect).
- **Item 7 — a row added onto a zoomed stack doesn't match the zoom.**
  Dropping a channel onto rows that are zoomed in: the new row opens at
  the queried extent while the others keep their settled window — the
  defect-fix record's "known edge", promoted to a bug by Mark's use. Fix
  direction: the new row's plot creation inherits the active lens window
  — `initialDateWindow` currently rides only the seed path (Explore passes
  `seededZoom`); the lens-aware value (`lensWindow ?? seededZoom`) reaches
  the new row's creation and is inert for the already-created rows, whose
  live windows the swap already preserves. The add fan-out's data range
  (the union) is unchanged — the view is the lens, the data is the
  committed range.

Both fixes queue behind the item 1/5 rework (same files — serialized to
keep the diffs reviewable) and ride the next stack rebuild.

### Product direction (Mark, 2026-12-09) — toolbar rework (item 8)

Mark: "Reload at this range" becomes **Refresh**, and the toolbar grows
a zoom group — **Zoom In / Zoom Out / Zoom to Fit**. Design decisions
carried at risk (flagged for veto):

- ×2 per step, centered on the visible window's centre (cursor-centred
  zoom a possible follow-up, not this round).
- The wheel's clamps ride over: 10 ms minimum span; zooming all the way
  out returns to the full-run overview.
- "Zoom to Fit" IS today's "Reset zoom" renamed — same behavior (the
  full-run overview, the union of the channels' bounds), now grouped
  with the step buttons on the toolbar's LEFT: [Zoom In | Zoom Out |
  Zoom to Fit] · Refresh — and **Snapshot moves to the RIGHT side**
  (right-aligned, `ml-auto`): view/navigation controls on the left, the
  capture/output action on the right. It must survive the narrow-viewport
  reflow (the inspector auto-collapse e2e accounts for the pane legs).
- The buttons ride the ONE shared lens/settle path (broadcast + the
  triggering-set re-query) — no parallel zoom path; that drift class is
  exactly what the item-4 fixes just closed.
- The buttons are natively keyboard-reachable, closing a real gap: zoom
  is pointer-only today (wheel + drag-select), so keyboard and touch
  users have no zoom path.
- Refresh keeps its "explicit override" role; the guide's wording and
  the tests/e2e selectors follow the renames.

Queued with items 6-7 for the dispatch after the item 1/5 rework; one
rebuild carries everything.

### Product direction (Mark, 2026-12-09) — Explore header alignment +
tree header redesign (item 9)

Mark: the plot toolbar, the inspector title, and the tree's header
should all be the SAME height — their borders don't line up across the
three panes today (the tree header's height is driven by the filter
input's box). The redesign he asks for (revised in the same round — the
search-button toggle is withdrawn once he noticed the input's built-in
clear):

- One header height across the three panes — measure the toolbar's and
  match all three, so the borders align horizontally.
- The tree header becomes a titled bar — "Run Data" (Mark's suggestion,
  renameable in one word) — with the Add-run control up there (today's
  "+").
- The channel filter moves BELOW the title, always visible — no toggle.
  The input keeps `type="search"`, whose native clear (×) is the clear
  affordance. The filter keeps its semantics: narrows the tree, never
  fetches, a matched boundary shows its loaded subtree; the focus-restoration
  ref (Explore focuses it after a run removal, CR-5-2) stays wired.
- The inspector title keeps its label, height-aligned.

Queued with items 6-8 for the dispatch after the item 1/5 rework; one
rebuild carries everything.

### Product direction (Mark, 2026-12-09) — QuestaSim/Surfer-style shortcuts
and gestures (item 10)

Mark wants the wave-viewer shortcuts/interactions he knows from
QuestaSim — "but only if they make sense in our context ... don't add
keyboard shortcuts for interactions we don't have." The set was pulled
from the reference he linked (QuestaSim GUI Reference v2024.2: the Zoom
Toolbar table 3-27 — Zoom In `i`/`I`/`+` ×2, Zoom Out `o`/`O`/`-` ×2,
Zoom Full `f`/`F`, Zoom Cursor `c`/`C` ×2 centered on the active cursor;
the Mouse Modes table 3-12 — Edit Mode: "drag the left mouse button to
select a range and drag the middle mouse button to zoom").

**Mapped onto what the app HAS (adopted):**

| Shortcut / gesture | QuestaSim origin | The app interaction it rides |
| --- | --- | --- |
| `f` / `F` | Zoom Full (`f`/`F`) | Zoom to Fit (item 8 — the renamed Reset zoom) |
| `i` / `I` / `+` | Zoom In ×2 (`i`/`I`/`+`) | Zoom In (item 8), window-centred |
| `o` / `O` / `-` | Zoom Out ×2 (`o`/`O`/`-`) | Zoom Out (item 8), window-centred |
| `c` / `C` | Zoom Cursor ×2 (`c`/`C`) | Zoom In centred on the CURSOR time (the dual cursor, item 5); falls back to window-centred when no cursor exists |
| Cmd+drag (Mac) / Ctrl+drag | Edit Mode's middle-drag zoom | Zoom to the dragged range; plain drag stays range-select. The lens/settle path carries it (item 8's shared path — no parallel zoom logic) |
| middle-button drag | the actual Edit Mode mechanism | Same binding as Cmd/Ctrl+drag (QuestaSim-faithful; trackpad users have Cmd+drag) |

**Deliberately NOT adopted (no app interaction — Mark's constraint):**
Ctrl+c/v/x/z/y (no text editing, no undo), Ctrl+f (no find dialog),
Ctrl+w (browser-reserved; the app's add paths are drag/Enter/inspector),
bookmarks, Expanded-Time modes, Two Cursor Mode, Zoom between Cursors
(needs two persistent cursors — the app has one pointer time), Zoom
Other Window, and the persistent mouse-MODES concept (the app uses
modifier gestures, not mode switching).

**Carried at risk (flagged for veto):**
- Firing scope: shortcuts fire when focus is NOT in a text input and no
  modal dialog is open — including tree/inspector focus. All adopted
  shortcuts are non-destructive view ops (Zoom to Fit undoes any of
  them); the tree's own keys (arrows/Enter/Delete/Escape) are untouched.
- The ×2 factor is the reference's own ("Zooms in by a factor of 2x"),
  matching item 8's at-risk choice; clamps ride over (10 ms floor,
  zoom-out-all-the-way = full-run overview).
- PAN is NOT adopted — the app has no pan gesture, so per the constraint
  it gets no shortcut; middle-drag-pan is flagged as a natural companion
  if Mark wants the interaction itself (QuestaSim's Zoom/Pan modes).
- Hotkeys dispatch into item 8's shared zoom actions (one module: the
  toolbar buttons and the keys call the same code).

Queued with items 6-9 for the dispatch after the item 1/5 rework; one
rebuild carries everything.

### Product direction (Mark, 2026-12-09) — shortcuts quick guide (item 11)

A little shortcuts help, "up on the right side next to the docs button"
— the app nav (Nav.tsx: the h-11 bar, Docs right-justified). Design
carried at risk:

- A small "?" icon button (aria-label + title "Keyboard shortcuts")
  immediately before the Docs link; clicking opens a compact POPOVER
  quick guide (anchored, Esc-closable — "little" reads popover, not a
  modal dialog).
- The `?` key opens it too, guarded like item 10's keys (not inside a
  text input, no modal open) — the common web convention, and the tree
  filter keeps typing "?".
- Content, sectioned so it reads on any page: **Explore plot** (the
  item-10 set: `f`/`F` fit, `i`/`I`/`+` in ×2, `o`/`O`/`-` out ×2,
  `c`/`C` cursor-centred in, Cmd/Ctrl+drag + middle-drag zoom a range,
  plain drag range-select, wheel zoom) · **Rows** (drag to create/merge,
  Enter/inspector add, legend-drag reorder, expand for focus mode) ·
  **Tree** (arrows/Home/End, Enter/Space toggle-or-add, Delete/Backspace
  removes a run, Escape clears selection, the filter input).
- The guide documents what EXISTS — it ships in the same dispatch as
  item 10 (no guide ahead of the keys), and its list mirrors the
  adopted set (kept in sync; a pin test can assert every adopted
  shortcut appears).
- Placement is global (next to Docs, per Mark) though the content is
  Explore-weighted; an Explore-only button is a one-line change if he
  prefers.

Queued with items 6-10 for the dispatch after the item 1/5 rework; one
rebuild carries everything.

### Product direction (Mark, 2026-12-09) — the wheel becomes pan (item 12)

Mark: change the scroll wheel from zooming x to scrolling along the
timeline. Accepted after analysis — the costs dissolve (zoom keeps four
other paths; the plot area already preventDefaults the wheel, so stack
scrolling is unchanged; pan rides the escape/settle/broadcast machinery
for free). The design:

- **Wheel = pan**: slide the visible window along time at constant span.
  Wheel-down = later in time (the document-scroll metaphor);
  proportional to the visible span (trackpad inertia smooth, mouse
  notches), clamped at the channels' union bounds. The horizontal wheel
  component (deltaX — trackpad horizontal swipe, tilt wheel) pans on
  the same axis.
- **Ctrl/Cmd+wheel = zoom at cursor** — the Figma/Sheets convention;
  Cmd already means "zoom" in the gesture family (Cmd+drag = zoom a
  range). The existing wheel handler's deadband/triggering/settle logic
  rides over unchanged, now behind the modifier. If Mark drops the
  modifier, cursor-anchored zoom is gone entirely — flagged.
- **Middle-drag = pan** (confirming the prior round's proposal); item
  10's at-risk middle-drag ZOOM binding drops in the same pass —
  Cmd/Ctrl+drag keeps zoom-to-range per Mark's original spec.
- Pan rides the existing lens machinery: constant-span window move;
  panning past the committed range triggers the existing escape
  re-query; the settle debounce reports when quiet; the broadcast keeps
  every row aligned. No new zoom/pan logic beyond the wheel handler's
  axis split.
- **The full gesture map**: pan = wheel, middle-drag · zoom =
  drag-select (range), Cmd/Ctrl+drag (range), toolbar buttons
  (centre), keys i/o/+/-/c/C (centre/cursor), Ctrl/Cmd+wheel (cursor).
- Test translations: the wheel-zoom unit/e2e tests retarget to
  Ctrl/Cmd+wheel; new pan tests (direction, clamps, escape re-query,
  broadcast).

Carried at risk: the direction convention (wheel-down = later in time —
a test-drive detail); whether to keep Ctrl/Cmd+wheel zoom (Mark's call —
the loss it preserves is flagged above); arrow-key pan NOT adopted (not
asked for; wheel + middle-drag cover pan).

Queued with items 6-11 for the dispatch after the item 1/5 rework; one
rebuild carries everything.

### Product direction (Mark, 2026-12-09) — live visual sync during a
gesture (item 13)

Mark: UI interactions (like zooming) should apply to all rows at the
same time, "rather than waiting for the setting time for it to apply to
all them" — today the other rows follow only when the 500 ms settle
debounce fires after the gesture goes quiet; during an active zoom on
one row, that row moves and the rest lag.

Design (carried at risk, flagged for veto):

- The VISUAL half goes LIVE per gesture event: a wheel notch (or a
  drag-select RELEASE) on one row broadcasts its window to the other
  rows immediately (direct setXWindow writes — the established
  no-React-state-per-move idiom), so the whole stack moves together
  DURING the gesture. An interim report from TimeseriesPlot (alongside
  the settle report) carries the window upward per event; rAF-throttle
  if the event rate demands it.
- The RE-QUERY half stays at settle, unchanged: the deadband, the
  triggering set, the busy skip, and the query economy all ride the
  settle debounce exactly as now. Data refinement waiting for the
  gesture to go quiet is the design (D3), and the in-place swap means
  there is no visual gap while it waits.
- The axis strip (StackTimeAxis) reads lensWindow state: whether it
  updates live (rAF-throttled state writes) or catches up at settle is
  the implementer's call — the requirement is the ROWS follow live; the
  strip's liveness is a performance trade-off (the cursor precedent is
  direct writes, no per-move state).
- Item 12's pan is live by construction (it sets the window per event);
  the same interim-report mechanism serves it. Buttons/hotkeys/fit
  already broadcast via the shared action path.
- The settle broadcast remains as a final catch-up (idempotent — the
  same window; covers any event that bypassed the interim report).
- Tests: a unit pin — an interim wheel event broadcasts to the other
  rows before any settle fires; the e2e settle semantics are unchanged
  and the existing zoom tests keep passing.

Queued with items 6-12 for the dispatch after the item 1/5 rework; one
rebuild carries everything.

### Product direction (Mark, 2026-12-09) — the run navigator (item 14)

Mark wants an e-charts dataZoom-slider-style widget at the bottom of the
screen — a strip showing the FULL run's time range with the current view
as a draggable/resizable brush (his screenshot: full-range tick labels
above, the selection strip below with time labels at the brush edges) —
"minus the data overview" (no single-series preview inside the strip:
the stack spans multiple rows, and one preview line would misrepresent
them).

Design (carried at risk, flagged for veto):

- **A new bottom strip below the stack** (e.g. `RunNavigator`): the
  full-run range (the union of the plotted channels' bounds — the same
  range plotRange computes), tick labels from the existing timeAxis
  ladder, and a brush marking the current window
  (`lensWindow ?? queriedRange`). NO series preview — per Mark's note.
- **Brush-edge time labels** (the screenshot's tooltips): the window's
  start/end read at the handles, so absolute times stay readable even
  though the rows carry no x-axis text.
- **Interactions ride the shared zoom/pan action path** (items 8/12/13's
  module — no parallel logic): dragging the brush body pans (constant
  span, clamped at the full-run bounds); dragging a handle resizes
  (zooms); clicking the track outside the brush jumps the window there
  (centred). Every change dispatches into the same broadcast/settle/
  escape machinery, so the rows follow live (item 13) and the re-query
  keeps the deadband discipline.
- **The brush tracks the lens live** during gestures — it is the
  "where am I" indicator; its liveness ties into item 13's strip-liveness
  call (if that lands as live state, the brush is live for free).
- **Placement: RESOLVED — Option A (Mark, 2026-12-09, after seeing both
  drawn in a live mockup):** the navigator sits BELOW the existing
  shared time-axis strip (which keeps the lens tick ladder — the rows
  carry no x-axis text, so the bottom labels are the only axis chrome).
  Cost: ~30px of vertical space the rows give up. (Option B — the
  navigator replacing the lens-tick strip — was the leaner alternative;
  Mark chose A once he saw the ladder's value drawn.)
- **Empty stack: the navigator hides** (no plotted range to navigate).
  Seeded snapshots/deep links work the same (the union of the seeded
  channels).
- Keyboard: the handles are NOT a keyboard path this round — zoom keeps
  its key set (item 10); pan has no keyboard path yet (flagged earlier
  as not adopted). With the navigator existing, arrow-key pan ON THE
  FOCUSED BRUSH becomes eligible under Mark's rule (the interaction
  would exist) — candidate, not adopted unasked.
- Tests: unit (brush position/clamp math, drag→action dispatch, live
  tracking) + e2e (brush-body drag pans the rows; handle drag zooms;
  track click jumps; the brush follows a wheel gesture live).

**Dependency:** the navigator dispatches into items 8/12/13's shared
zoom/pan actions and their liveness — it cannot land before them. Queued
for the dispatch AFTER the 6-13 batch; not part of it.

### Test-drive feedback (Mark, 2026-12-09) — the time axis belongs to the
data region (item 15)

Mark (annotated screenshot): "the time axis and scrolling should only
affect the data, not the channel header and units information aka we
should probably move this area so that it lines up with the beginning
of the plots."

Confirmed in code: StackTimeAxis lays its tick scale across the FULL
stack width, while a row's plot area begins after the legend column
(w-48 = 192px) and the fixed y-axis band (Y_AXIS_WIDTH = 64px) — so the
axis labels don't sit on the data's gridlines (the right edge agrees;
everything left of it drifts up to 256px, labels landing under the
legend chrome). The vertical half of the note is already correct: the
strip renders OUTSIDE the rows' scroll container (fixed at the stack
bottom, it doesn't scroll with the list), and the legend never moves
during pan (it lives outside uPlot).

The actionable fix:

- The axis strip's tick scale insets to the plot area's x-range:
  labels/ticks lay out within [legendWidth + yAxisWidth, stripWidth] so
  every label sits on its gridline. The strip keeps its full-width
  border for visual continuity; the chrome region (under the legend)
  carries no ticks.
- The inset is measured from the rendered rows (robust to a future
  legend-width change) rather than re-deriving the constants — the
  implementer's call.
- The item-14 navigator gets the same treatment: its track spans the
  plot area's x-range, not the stack's full width.
- Focus mode: the expanded row's plot area carries the same inset
  (legend + band are constant), so the alignment holds in both modes.

Queued with item 14 for the dispatch after the 6-13 batch (the batch
owns RowStack/StackTimeAxis right now).

### Test-drive feedback (Mark, 2026-12-09) — the row header × alignment
(item 16, fixed inline)

Mark: "is there a reason that the close button isn't aligned to the
right side of the row header?" — no functional reason: the control
cluster IS right-aligned as boxes (`justify-between`), but the `icon-sm`
buttons center their 12px glyphs in 24px boxes, so the × glyph lands 6px
inside the column's padding edge while the legend value text aligns
flush to it — an optical misalignment, visible at Mark's zoom level.

Fixed inline by the orchestrator (RowPanel sat outside the batch's
working set): `-mr-1.5` on the control span cancels the centering inset,
landing the × glyph's right edge on the value text's right edge; both
controls move together and their spacing is preserved. The why lives at
the span. Rides the next stack rebuild.

### Mark's approvals + clarifications (2026-12-09) — items 17, 18, 19

**Item 17 — per-channel collapse/visibility toggles (APPROVED as
drawn).** "I do really like the ability to toggle them like that, let's
add that too." The live mockup (8-channel row, three collapsed, working
toggles, y-axis refit) is the approved design: each legend entry carries
a collapse/expand toggle; collapsing hides the channel's trace and
refits the row's y-axis to the visible channels; the legend entry becomes
a dimmed pill (value hidden); the header count reads "N of M channels"
with an expand-all control while any are collapsed. The flagged design
questions carry Mark's silence as assent to the recommendations: hidden
traces (not dimmed), collapsed channels STAY in the row's query (expanding
is instant; the row's query shape is unchanged), capture includes
collapsed channels (a snapshot carries the whole row; collapse is view
state), y-refit on collapse/expand. Session-only, per row.

**Item 18 — per-row manual collapse (Mark's actual ask; distinct from
item 17).** "I meant being able to collapse a row (similar to when you
focus a row right now, but do it individually)." The model:

- Each row gains a manual COLLAPSE control (stack mode): the row folds
  to a header strip — the same strip look focus mode uses for the other
  rows — WITHOUT entering focus mode. The remaining rows keep sharing
  the plot area; the collapsed row gives up its share.
- Focus mode stays as designed (expand fills the area, others collapse
  to strips). The two states are independent: a row's manual collapsed
  flag persists through focus cycles (collapse a row, focus another,
  restore the stack — the manually collapsed row comes back as a strip,
  not full height).
- A manually collapsed row's strip carries a RESTORE-to-stack control
  (its strip's focus-expand would be redundant); focusing a collapsed
  row means restoring it first.
- Merge into a collapsed row RESTORES it (recommended): a channel was
  dropped there — the user wants to see it land, not add a hidden
  member. Strips remain drag-reorderable (the strip is the handle).
- State lives in the row model (session-only, like rows); removal kills
  the flag with the row; snapshots capture the flat channel list
  unchanged (collapse is view state — and row-config-in-snapshots is
  the deferred follow-on anyway).

**Item 19 — the focus icon becomes a full-screen style.** "Change the
'focus' icon from a zoom to a 'full screen' style icon." The expand /
restore controls swap the magnifying-glass pair for a full-screen pair
(lucide Maximize / Minimize or the equivalent corner-bracket glyphs —
the implementer's pick); the collapsed strips' expand control follows
the same icon. Rides with item 18 (same buttons, same file).

**Control order + approval (Mark, after seeing the row-collapse
mockup):** "This is perfect, though I wouldn't use the 'x' for both
close and minimize - I might actually recommend you order them the same
as Windows haha. Minimize, Maximize, Close." The mockup is approved as
drawn with one adjustment: the header's control cluster orders
Windows-window-style — **fold (minimize), focus (maximize), close (×)**
— and no glyph does double duty. The × stays close-only; the strip's
restore keeps its own unfold glyph (distinct from close). Concretely:
a normal row's right-aligned cluster reads [fold][focus][×]; a strip's
reads [restore][×]. The icons themselves are the item-19 pair
(corner-bracket maximize / its inverse for focus, converge / diverge
chevrons for fold / restore).

Queued with items 14-15 for the dispatch after the 6-13 batch.

### Test-drive feedback (Mark, 2026-12-09) — the settle debounce is for
wheel gestures only (item 20)

Mark, after test-driving the pan/zoom rework: "could we add it only for
scrolling events, but not when other types of zooming (like button
presses or control-select) those seem like they have a more deliberate
intended action where the user wants the zoom to start."

The principle: the 500ms quiet-debounce exists to coalesce ACCUMULATING
gestures — a wheel burst spans many notches with natural pauses, and a
mid-gesture pause must not fire a query. A single deliberate act (a
button press, a drag-select release) has no such accumulation: the user
expects the zoom to land now.

Current state (verified in code):

- Toolbar buttons + hotkeys (zoomIn/zoomOut/fit, Explore.tsx) ALREADY
  commit synchronously through applyZoomWindow — no debounce on those
  paths; nothing to change, and the spec must not regress them.
- Wheel notches (plain pan, Ctrl/Cmd+wheel zoom): KEEP the debounce.
- Drag-select release (onPointerUp): the window is final at pointer-up —
  settle IMMEDIATELY (fire the report synchronously, clear any pending
  wheel timer) instead of waiting out ZOOM_SETTLE_MS. The visual half
  already rides at once via reportInterim; this moves the re-query/lens
  commit up to match.
- Middle-drag pan release: same principle — onPanUp fires the settle
  immediately. Keep the per-move scheduleSettle as the safety net for
  the release-outside-the-container case (pointerup never lands; the
  buttons-mask check ends and settles the pan).

Guards already in place make the immediate report safe: applyZoomWindow
runs its visual half ahead of the busy gate, the deadband + two-trigger
gates decide whether a query is actually owed, and lensBroadcastGenRef
keeps a newer settle from being clobbered. An immediate report is the
same code path minus the timer.

This also settles the 500ms watch-item: the debounce stays for wheel
(the dominant accumulating gesture) and the deliberate-action lag
disappears, so no retune is expected.

Queued with items 14-19 for the dispatch after the 6-13 batch (the
batch owns TimeseriesPlot.tsx's gesture code right now).

### Rework batch landed (items 6-13, 2026-12-09)

The 6-13 batch completed on `feature/row-plot`, one commit per item:
6 `da322eb` (scrollbar-gutter: stable on the four named scrollers — the
jitter loop is dead by construction), 7 `ccaf851` (added-row lens
inheritance via the per-row open-window hint map; the lens SURVIVES the
add, gen-guarded), 9 `7fb6eca` ("Run Data" tree header; one 24px+py-1.5
header height across toolbar/inspector/tree), 8 `3842211` (toolbar zoom
group left + Refresh, Snapshot right; ONE shared path — `src/lib/zoom.ts`
math + `applyZoomWindow`), 13 `5388a70` (rAF-throttled per-event interim
broadcast; re-query stays at settle), 12 `1528f72` (wheel = pan at
constant span; Ctrl/Cmd+wheel = the unchanged zoom; middle-drag = pan on
raw pixel deltas), 10 `2fdb803` (f/F i/I/+ o/O/- c/C into item 8's shared
actions, with the input/dialog guards), 11 `5ec32dc` ("?" button beside
Docs + the `?` key → non-modal popover mirroring the FINAL gesture map).

Gates at landing, independently re-verified by the orchestrator: 313
unit · app tsc clean · lint 0 errors (2 known ui/ warnings) · e2e 43/43
on the rebuilt stack (the agent's post-rebuild run; the full independent
e2e re-verification rides the items 14-20 pass).

Flags carried forward:

1. **A stray `ZOOM_SETTLE_MS` 500→100 working-tree edit was reverted**
   mid-batch (not the batch agent's). It was the informal exploration of
   what item 20 formalizes; a blanket 100ms is the wrong shape per that
   principle (wheel keeps the 500ms debounce; deliberate actions settle
   immediately), so the revert stands and does not preempt item 20.
2. **Latent pre-existing race in the shared-lens e2e**: a drag's settle
   can fire after the Refresh click but before its commit — a settle
   reading the stale bucket count fires a redundant fan-out. The
   middle-drag journey waits for query quiescence to avoid it; the
   shared-lens journey passes by timing luck and deserves the same wait
   if it ever flakes.
3. Middle-drag e2e nuance: the canvas bbox is wider than uPlot's
   plot-area rect (y-axis gutter), so a 50%-canvas drag pans ~54.6% of
   span — clamped at the run start, escape guaranteed; direction pinned
   end-to-end.
4. Item 12's at-risk decisions survived test-drive: wheel-down = later
   in time; Ctrl/Cmd+wheel zoom kept.
5. Item 13's strip-liveness call (batch agent's, register had left it
   open): rows follow live, the axis strip catches up at settle — lens
   stays React state (per-event writes would re-render the stack per
   wheel event, the churn CR-1-1 closed; the cursor is the direct-write
   precedent).
6. Item 8 behavior change: the seeded coarse-bucket case now re-queries
   finer (the old early-return replaced by the deadband).

Items 14-20 dispatch next, against the batch's shared zoom/pan path.

### README cleanup — queued for the docs pass (Mark, 2026-12-09)

Mark on the README: "make sure the Readme gets updated and cleaned up as
part of the next docs run. I noticed it's looking a little sad." It is —
and it contradicts itself. The punch list for the docs pass:

1. **Stale facts first** (the contradictions):
   - "The Python client library ... is not written yet" (phase-2 prose) vs
     the roadmap's own `[x] Python client v1` — the client shipped; fix the
     prose.
   - "Streams + time domains ... Unscheduled" — the stream-hierarchy slice
     landed (redata_streams, qualified names); the roadmap item is done or
     needs re-scoping to what remains (time domains).
   - "Known direction gaps: annotations ..." — annotations is a scheduled
     slice (REQ-ann.*, scope round answered 2026-12-09); move it to the
     roadmap as scheduled, not a gap.
   - The `/explore` description ("channel tree, plotting, series re-query")
     predates the row stack — describe the current UI once the slice closes.
2. **Roadmap truth-up**: row-plot `[x]` (at CDR pass), timestamp-precision
   `[x]`, plot-resolution `[x]`, stream-hierarchy (as above), annotations
   `[ ]` scheduled. Add the **run browser** as a phase-1 UX candidate
   (Mark's idea, 2026-12-09): combine the runs page and the run-details
   page into a two-column master-detail — left, a tree of systems with
   runs under them (date-ordered) plus filters (date, system,
   properties); right, the run details. The goal: an engineer finds a
   recent flight or HITL run in one glance instead of the
   list→details→back loop. Building blocks already exist (Home fetches
   systemsQuery; filters are URL-driven; RunInfo's content lifts into a
   pane; the row slice's tree-left/inspector-right geometry and
   ChannelTree patterns reuse directly; created_at DESC is indexed).
   Scale question for its direction round: today's ≤500-run cap with
   client-side filtering vs server-side filtering/pagination as
   campaigns grow. **SCHEDULED then REORDERED (Mark, 2026-12-09):
   implementation runs BEFORE annotations.** The direction round
   completed the same day (cards answered, package drafted, PDR passed:
   `design/run-browser/pdr.md` — design frozen). Queue after the
   reorder: row slice close (batch 2 → docs pass → CDR re-presentation)
   → run-browser implementation → annotations implementation;
   annotations' design prep (docs-only: design doc, mockups, PDR form)
   may proceed in parallel with run-browser's implementation so the
   later slot doesn't idle. The README roadmap entry carries the
   scheduled status, the approved mockup, and the SystemGroup model.
   Keep the phase ordering and the REQ-ID citations.

   **Mark's scale framing (chat, 2026-12-09):** "how do you make runs
   discoverable in a company that might have 50+ systems (test racks,
   launch sites, test sites, ground stations, etc) and 1000s of runs."
   Verified state for the direction round: the GraphQL surface is
   `runs(limit, offset)` — NO server-side filtering exists; the 500-cap
   and all filtering are client-side (Home.tsx), and the Python client's
   v1 surface excludes properties. The discovery answer this framing
   implies (orchestrator's analysis, to be pressure-tested in the round):
   (1) server-side faceted run query first — systemId, date range, name
   substring, property match, cursor pagination; Postgres holds 1000s
   (even 100k) of runs trivially, so NO Elasticsearch-class infrastructure
   (metadata is relational and small; the trap is over-engineering);
   (2) the two-pane shell hosts a discovery stack: search-first, facets
   (system tree WITH COUNTS, date quick-ranges, property facets with
   value counts), the tree as lazy-loaded browse fallback, SAVED VIEWS
   (named filter combos → shareable URLs; filters are already URL-driven)
   for recurring discovery, and a recent-runs smart list for the most
   common path; (3) metadata discipline at the source — per-system
   property templates suggested from existing runs, capture at upload
   (the client's dedup contract proves the metadata path), touched-by as
   a facet once auth lands; (4) provenance links — shared property values
   as association ("vehicle=V42 across 3 systems"), snapshot citations
   resolving back to runs. Open data-model question the 50+ systems raise:
   systems need a second grouping axis (kind: rack/site/ground-station,
   or location) — redata_systems has no kind column; HITL and flight
   systems also browse differently (many short runs vs rare campaign
   runs).

   **Shape APPROVED (Mark, 2026-12-09, after the live mockup):** "OH
   This is beautiful - yes, let's do this." The mockup is the
   direction-round starting point: two-pane shell — left: search →
   saved-view chips → date quick-ranges → property facets with
   cross-filtered counts → recent-runs smart list → kind-grouped
   systems tree with per-system lazy loads; right: RunInfo lifted whole
   plus a "Found via" provenance block whose association links APPLY the
   shared-property filter (layer 4 in one click). The search-first
   ordering (recents + facets above the tree; the tree-dominant
   alternative was flagged and passed over) is approved as drawn.
   Remaining for the direction round: the layer-1 query surface
   (server-side systemId/range/name/property filters + cursor
   pagination), the saved-view model (URLs first, server-side later),
   the systems-kind data-model question, narrow-screen behavior, and the
   honest scale story (Postgres holds 1000s of runs trivially — no
   Elasticsearch-class infrastructure).

   **SystemGroup proposal (Mark, 2026-12-09):** the second grouping
   axis as a first-class concept — a SystemGroup is a location, a type
   ("Launch Sites"), etc., and can contain systems and/or other
   SystemGroups (recursive). This replaces the flat "kind column" idea
   with a group tree the run-browser's left pane renders directly (the
   mockup's kind-groups become root-level groups). Orchestrator's design
   read for the direction round: v1 = self-referential
   `redata_system_groups` (parent_id, nullable root; recursive CTE for
   subtree rollups) + `redata_systems.group_id` (nullable; backfill =
   implicit root). **Membership RESOLVED — one-to-many (Mark,
   2026-12-09): a system belongs to exactly one SystemGroup.** His
   rationale: ownership of a system stays clear, which the RBAC slice
   (REQ-auth.rbac's per-system roles) will want — an unambiguous owning
   group also makes group-tier role inheritance possible later (a role
   granted at a group reaches its subtree's systems), where M2M would
   leave role resolution ambiguous. One membership keeps the browse tree
   unambiguous too: each run appears exactly once, under its system's
   group path. Consequences kept: runs stay attached to systems, never
   to groups (single attribution chain; group views = rollups over the
   subtree's systems); group deletion orphans its systems to root and
   promotes subgroups — never cascades to systems/runs; M2M membership
   is rejected for v1, and the cross-cutting-axis escape hatch (a system
   that is both a ground station AND in Europe) stands as system
   properties surfaced as facets.

   **Direction round ANSWERED (Mark, 2026-12-09, all four cards):**
   (1) group-name uniqueness is PER-PARENT; (2) the group tree is
   MIGRATION-SEEDED ONLY — no management UI at all in v1 (the leaner
   option; the orchestrator had leaned toward a minimal create/rename
   dialog — Mark chose none: the real topology is deploy data, seeded
   once, and system-to-group assignment lives with it); (3) flat GraphQL
   groups + systems with parent/group refs, the client assembles the
   tree; (4) YES — the runs query gains a groupId filter (subtree
   rollup) alongside systemId. Non-carded calls stand: offset/limit
   pagination for v1, ILIKE name search, property exact-match
   semantics, client-side cross-filtered facet counts over the bounded
   metadata fetch. Package drafted: REQ-runb.* + US-runb.* +
   `docs/design/run-browser/design.md`; PDR presentation follows.
3. **Resolve the two `TODO` use cases** (HITL, Flight Data Recording):
   draft honest short paragraphs from the campaign context or fold the
   section down — a README with TODO bodies reads abandoned. Mark's call
   on content if the drafts miss.
4. **Structure/craft**: ATX headings (`#`/`##`, consistent capitalization —
   "Example Use Cases" breaks the pattern); single-space prose; the Style
   section gains the repo's real conventions (gitlint fix/feat/chore/build/
   docs titles, `master` + fast-forward-only merges, the comment policy);
   the Development section clarifies docker compose (fast local path,
   `deploy/`) vs skaffold/minikube (the k8s path) instead of leading with
   minikube setup for everyone.
5. **Brand**: the rename already swept the README (99287a6); the rewrite
   keeps "re:Data" and may reference the wave-colon mark once.

Rides the post-batch-2 docs pass (guide + test-plan updates + this), so
the README describes the slice as shipped rather than as-in-flight.

### UI density direction (Mark, 2026-12-09)

Mark, after the run-browser mockup: "I really liked the small size and
font in that mockup tree that you made - could we use more of that
around the UI?" The mockup's compact typography (11-12px rows, mono
run names, 10px uppercase group headers, tight chips, mono counts) is
the target look. Direction recorded:

- The run-browser slice builds at that density natively — the mockup
  is its spec; design.md D4 carries the type scale.
- The EXISTING surfaces (channel tree, row panels/legends, inspector,
  run tables, dialogs) are looser than the mockup — a **UI density
  pass** is the vehicle: audit + tighten sizes/row-heights/paddings
  toward the mockup scale while keeping focus rings, contrast, and tap
  targets intact. Small slice candidate; sequencing is Mark's. It
  touches every frontend surface, so it wants a lane of its own —
  recommendation: its own small slice after annotations (never during
  batch work on the same files).
- Not folded into the row slice: the CDR re-presentation is a verdict,
  not a scope expansion.

### Rework batch 2 landed (items 14-20, 2026-12-09/10)

The second batch completed on `feature/row-plot`, one commit per item in
dispatch order: 15 `d0d5df1` (the axis insets to the data region) ·
14 `14f12a2` (the run navigator, Option A) · 19 `c567938` (the
full-screen focus glyph; the Windows-ordered cluster) · 17 `84b18c0`
(per-channel collapse toggles) · 18 `e01fc54` (per-row manual collapse)
· 20 `3f13b90` (the settle debounce guards wheel gestures only). Three
verification-driven fixes landed on top, gates re-run after each:
`902d656` (the drag-select settle reads the window one frame out —
uPlot commits drag-zoom in a document-level mouseup fired AFTER
pointerup, so a synchronous read sees the pre-drag window and the
deadband rejects it; middle-drag pan keeps the synchronous read — our
own per-move setScale commits it), `0e109b2` (the navigator's width
observer re-attaches on the range transition — a degenerate-range mount
stranded the track), `af9f5b1` (the shared-lens journey quiesces before
marking — the latent race this register flagged materialized exactly as
predicted once item 20's immediate settle changed the timing; the fix
is the predicted query-quiescence wait, verified 3/3).

Gates at landing, independently re-verified by the orchestrator (the
full independent e2e re-verification this register deferred to the
post-14-20 pass): **351 unit · app tsc clean · lint 0 errors (2 known
ui/ warnings) · e2e 44/44** (43 baseline + the navigator journey; the
agent's own runs: 43/44 → 43/44 → 44/44 as the two bugs surfaced and
were fixed). Tests: +38 unit (313 → 351) + 1 e2e journey.

At-risk decisions — dispositions:

1. Item-20's "immediate" settle is one FRAME out for drag-select, not
   synchronous (`902d656`) — ACCEPTED. This register's item-20 plan said
   "fire the settle report synchronously"; the e2e proved the
   synchronous read structurally wrong. Pan remains synchronous. The
   batch's only register contradiction.
2. The shared-lens journey gained a ~600ms quiesce wait (`af9f5b1`) —
   ACCEPTED; its timing contract changed, recorded here.
3. Navigator edge chips are compact `HH:MM:SS.mmm UTC`, not the
   register's "full UTC stamps" — ACCEPTED; a full-date chip (~150px)
   is unusable at window sizes, and the tick ladder carries date
   context.
4. The navigator is aria-hidden per spec (no keyboard path this round)
   — ACCEPTED for this slice; the register already declined brush
   keyboard pan. Noted: the navigator is pointer/touch-only like the
   uPlot canvas itself — an a11y pass over plot-adjacent controls is a
   future candidate, not this slice's gap.
5. Item-18 glyphs are CaretDoubleDown/Up (the register said
   converge/diverge chevrons; the mockup wasn't visible to the
   implementer) — ACCEPTED; the register left icon choice to the
   implementer, and the double-caret reads as fold/restore.
6. Row-header width tension at high channel counts ("N of M" +
   expand-all + the 3-button cluster vs the 176px legend) — the count
   span truncates as a backstop — ACCEPTED; watch in test-drive.
7. One unit flake observed mid-batch (a single failed run, then 3+
   clean full runs; likely the pre-existing hotkey-timing test) —
   NOTED; if it recurs it gets its own fix, not a retry habit.

Items 14-20 complete. Next: the docs pass (guide, test-plan matrix,
README punch list), then the CDR re-presentation.

### CDR re-presentation — verdict PASS (Mark, 2026-12-10)

The re-presentation carried: the five feedback notes' outcomes (1 drag
preview shipped; 2 misalignment root-caused — the unit-label band — plus
item 15's data-region axis inset; 3 row-config-in-snapshots open;
4 deep-zoom follow fixed + item 13's live sync; 5 dual cursor shipped),
the two-batch package (351 unit / tsc / lint / e2e 44/44 independently
re-run), and the open cards. Mark's answers (UI block):

- **TW-G1: visible plot-notice surface** — the cap rejection (and the
  E2E-OBS-2 failed-add/busy class) gets a visible reason on the plot's
  notice surface, reusing the seedError pattern, with the sr-only
  announcements kept (visible + announced). Implementation item,
  dispatched with TW-G2.
- **TW-G2: guard Snapshot** — disabled with a reason when the flat
  plotted set exceeds 20; enabled at exactly 20. Implementation item,
  dispatched with TW-G1.
- **Deferrals accepted as fast-follows:** G4 (drag auto-scroll), CR-1-5
  (transient hairline staleness — watch on the live pass), E2E-OBS-1
  (cross-run legend ambiguity). **Not selected:** G2 (keyboard reorder —
  disposition asked: in-slice, fast-follow after all, or open finding)
  and CR-1-9 (readout memo — resolves on the live pass: measure hover,
  split the memo if hot). **Follow-up card, Mark 2026-12-10:** G2 =
  **open finding, no plan** — the WCAG 2.5.7 keyboard-reorder gap is
  recorded and unscheduled; revisit if accessibility pressure builds.
- **Item 3: own follow-on slice** — row-config-in-snapshots gets its own
  small server slice, independent of annotations. The annotations payload
  revision carries tags only; the annotations design must NOT assume the
  rows field rides it.
- **Verdict: PASS.** Phase 7 verification follows the TW-G1/TW-G2 items
  (rebuild, then the live visual pass on the burst runs: gridlines under
  the size-0 axis, stack-axis alignment post-settle, the CR-1-5/O2 watch
  conditions, CR-1-9's hover measurement) → cdr.md freezes → statuses
  flip.

### TW items landed (f72f7ec, cb84ecd, 2026-12-10)

TW-G1 `f72f7ec`: one plotNotice surface (the seedError Alert pattern) in
the Plot region carries the cap-rejection reason, the failed-add server
reason, and the busy hint — visible AND announced (the sr-only regions
stay); lifecycle matches seedError (the next query-start or removal
clears it; the busy hint also clears when the busy window closes).
TW-G2 `cb84ecd`: `overCaptureCap` (flat channels > 20) disables Snapshot
with the reason in its title; enabled at exactly 20; re-enables on
shrink; `capturePlot`'s guard mirrors it. Tests: +4 unit + the
failed-add journey extended to assert the visible role=alert; the
cap-rejection e2e is not feasible (no 21+ fixture — unit is the gate, as
anticipated). Gates: 355 unit · tsc · lint · e2e 44/44 after the rebuild,
fast gates independently re-verified by the orchestrator.

Register correction (the coder's finding): TW-G1 called the cap rejection
"announce-only," but the FULL-BATCH rejection — the typical overflow add
onto an already-full row — was actually SILENT: the early
`if (next === rows) return;` fired before the announce, so the sr-only
region never fired for it (only the partial rejection, where the target
fills mid-batch, announced). The reordering surfaces both cases; the new
unit test is the first Explore-level cap-rejection pin and covers the
silent case.

At-risk dispositions (orchestrator — all ACCEPTED):

1. The CR-2-2 test edit (`findByRole('alert')` → `waitFor`): accepted —
   the busy notice is now visibly transient during the seed window (the
   intended behavior); the waitFor pins the not-found callout past the
   transient and implicitly pins that the busy hint clears.
2. The busy hint uses the destructive Alert variant (same as seedError):
   accepted — one surface, one pattern; slightly loud for a transient
   hint, noted.
3. The Snapshot reason is title-only: accepted with the coder's caveat —
   some browsers suppress title tooltips on disabled buttons, so the
   disabled state is the visible signal and the title carries the reason
   in the DOM. Adjacent visible text stays an optional one-line
   follow-up (Mark's call if he wants it always visible).

Phase 7 verification: the live visual pass on the burst runs (confirmed
present: rf-1msps-burst, rf-1gsps-burst-ns, pf07-*) → cdr.md freezes →
statuses flip.

### Phase-7 live visual pass (2026-12-10) — closes the CDR evidence

One-off Playwright run against the rebuilt stack on the kept burst runs
(rf-1msps-burst, pf07-dropout-v3); screenshots ephemeral in the session
temp dir, findings frozen into `cdr.md`.

- **G-2 named checks — PASS.** Gridlines under the size-0 axis: the
  dropout gap window (08:19:52.652 → 08:20:18.049 UTC, captured from the
  row's own series request and strictly inside the 08:19:50 → 08:20:21
  null) renders with both gridline families, no trace, and the default
  y-scale. Stack-axis alignment post-settle: axis labels sit on their
  gridlines from the plot area's left edge (item 15's inset) in both
  sessions.
- **CR-1-5 / O2 watch — closed.** Cursor handoff between rows leaves the
  correct roles settled (source row primary, other row secondary); no
  persistent artifact.
- **CR-1-9 watch — closed, deferral resolved.** Zero long tasks during a
  40-step hover sweep over the 1 Msps burst row; hover is not hot, so
  the readout-memo split is NOT needed.
- **Dual cursor confirmed at the legends.** One cursor position reads
  per-row floored µs stamps (02.367483 / 02.367123) — the floor
  semantics visible in the legend values, not only the hairlines.
- **Console: zero errors** across both sessions.
- **Visual finding (not a blocker):** the run navigator's edge chips
  collide/overlap at very small brush widths (the garbled bracket in the
  deep-zoom shots) — fast-follow candidate for chip collision avoidance.
- **Harness note:** the canvas-fraction → time mapping carries a small
  offset (the gap-zoom loop measures and corrects it); e2e drag-zoom
  assertions are relative and unaffected.

### Post-closure follow-up: navigator ends + visual batch (2026-12-10)

Mark's test-drive after the closure: the navigator's end reads as the
last sample's stamp rather than a run end; panning right stops dead at
it; the navigator's range reads as "the loaded window". Traced with a
live repro against the kept stack: all three are the design as coded.
The navigator's track, the zoom clamps and Zoom to Fit all anchor to
`fullRunBounds` — the union of the plotted channels' CATALOG bounds —
and the run model carries no declared time range, so the run's
navigable extent IS its data (rf-1msps-burst: 22:54:02.000000 ->
22:54:02.999999, 1e6 samples per channel). Repro: zoom in + pan right
pins the brush's right edge pixel-exact on the track's right edge,
stamp 02.999 UTC.

Decision (Mark, decision card 2026-12-10): the data-range anchor
STANDS; the ends get labeled so the wall reads as a boundary, not a
truncation. The visual batch lands with it:

1. Navigator ends labeled — the tick ladder gains edge ticks at the
   range's min/max (the ladder currently stops short: last tick :02.8
   against a 02.999999 end).
2. One "Begin:End" window stamp replacing the brush's two in-brush
   stamps — absorbs the edge-chip collision the visual pass recorded
   (the garbled bracket at narrow brush widths). Placement (Mark,
   2026-12-10): STATIC at the track's left edge, not following the
   brush — the follow variant jitters per gesture and the adjacency
   buys nothing; the known trade is the stamp riding on top of the
   brush when the window sits at the run start or full extent, which
   the pill background and pointer-events none absorb.
3. The track gets a highlight color (bg-muted/40 is near-invisible on
   the dark theme) so the bar reads as interactive.
4. Placement (Mark, decision card 2026-12-10): the track+brush sits
   BETWEEN the two tick rows — the shared axis ticks above, the
   navigator's full-run ladder below as the track's ruler. The
   right-offset is read as leaving a gutter between the navigator's
   right edge and the resizer's grab zone.
5. The per-channel visibility toggle swaps the disclosure carets for an
   open/closed eye — collapsing hides the trace, it does not fold a
   list, so the caret misdescribes the control.

One unexplained observation from the repro, deferred: a synthetic wheel
sequence left the window's START 1ms short of the data start (stamp
01.999 against tsMin 02.000) with the brush narrower than its stamps'
window. The wheel pan's clamp is provably edge-safe (from < clampLo
pins both edges; the pinned-edge early return holds), so this is not
the wheel path; not user-reported; investigate with the batch if it
recurs.

### Morning test-drive, round 2 (2026-12-11)

Mark's morning notes, eight items. Six dispatched the moment they
arrived (the round carries them): tree density unified to the run
browser's metrics and tightened slightly; saved-view chips gain a
remove affordance (presets hide, user views delete, both persisted);
the tag-mode toggle moves to the main toolbar beside Refresh as
"Annotate"; the navigator brush pan inverts (the bar follows the
pointer — drag right = later — while the row content pan keeps the
grab-the-paper metaphor); New Run moves to the left group beside
Explore; and the navigator ladder's fused labels at deep zoom (visible
in his screenshot: "13:58:12" touching "13:59:00") get the measured
minimum gap the shared axis already has.

Two more answered on decision cards and queued behind the running
round — same files (RowPanel, RunNavigator), so they wait for it:

1. The Begin:End pill sits STATIC, right-aligned to the track's LEFT
   edge, in the strip's left gutter, overflowing left as needed —
   never on top of the track; the track keeps its alignment with the
   rows' data region in every reading.
2. The fold glyph SWAPS BY STATE: an expanded row shows double-up with
   a "collapse" label; a collapsed strip shows double-down with an
   "expand" label — today the glyph and label stay double-down in both
   states, which reads backwards relative to where the row collapses.

Added after that record, same morning: (a) enum label maps move from
the run property to PER-CHANNEL metadata — the channel-types slice
owns the swap (migration adds a metadata column to the channel table;
discovery reads per-column Parquet schema metadata where the Go
library exposes it, the ingest contract as fallback; the demo attaches
the map per channel and drops the run property; the inspector shows
it) — and (b) a Cmd/Ctrl+drag zoom selection must IGNORE the
annotation overlays: markers, bands, and cluster badges do not capture
the gesture (a click without movement still opens the popover), with a
unit or e2e pin. Generalized the same morning (Mark): annotation
overlays NEVER capture pointer gestures and NEVER hold focus — the
only interaction is a click without movement (the popover); focus
lands inside the popover, never on the overlay, and markers, bands,
and cluster badges stay out of the tab order. The Cmd+drag case is a
special instance of the same rule. All queue with the round-2
follow-up dispatch.

### Round-2 landing (morning 2026-12-11)

| Commit | Item |
|--------|------|
| `f63797b` | tree density unified on the run-browser metrics and tightened: uniform 24px rows, 11px labels, 0 v-padding, 0 gap via TREE_TOKENS.row; caret rows -4px with the >=22px floor respected and the caret kept 24x24 for axe; run leaves normalized 20.5 to 24px |
| `6f2674f` | every saved-view chip gains a removal affordance: presets hide under `redata.hiddenPresets.v1` (one-way in v1, noted in the hidePreset doc), user views delete; no confirm — a view is a recreatable chip; active-chip removal leaves the URL untouched |
| `e3e75a0` | the tag-mode toggle moves to the main toolbar as "Annotate": genuinely global mode, snapshot seeding resets it, disabled with zero rows |
| `0421866` | the navigator brush pan inverts — drag right pans LATER, the bar follows the pointer; row-content pan, resize handles, and track-jump untouched |
| `6b65e84` | New Run moves to the nav's left group after Explore; right-justification survives (ml-auto rides ShortcutGuide) |
| `16060c7` | the navigator ruler's labels thin on measured glyph widths (thinTickLabels + measureLabelPx move RowStack to timeAxis to avoid a circular import); the regression pin builds Mark's fused shape |
| `f43f99b` | the chip removal x gets a 24px hit box — e2e-caught: three axe scans failed on the new 16px hide x; the pre-existing 16px delete x fixed alongside; the active-filter bar's FilterChip x keeps its 16px box, noted in the commit body |

Gates per commit: tsc, vitest 450 to 461, lint at baseline. Final full
e2e after docker rebuild: **66/66** (65 baseline + the preset-hide pin).
Orchestrator independent re-runs at landing: fast gates (461/461, tsc,
lint); full e2e independently re-run at record time: 66/66 passed.

### Round-2 follow-up (morning 2026-12-11)

The four queued items plus one e2e fixup:

| Commit | Item |
|--------|------|
| `21a3d16` | the Begin:End pill moves out of the track into the left gutter: static, right-aligned to the track's left edge, overflowing left as needed, pointer-events-none, strip root drops overflow-hidden; the track keeps its alignment with the rows' data region |
| `cfdfe95` | the fold glyphs swap by state: an expanded row shows double-up with the collapse-to-strip label; a collapsed strip shows double-down with the expand-from-strip label |
| `49d928d` | annotation overlays never capture gestures or focus (Mark's generalized rule): decorations are non-focusable role="img", pointer-events-none at all times — the plot's gestures live on a sibling subtree, so anything clickable on the overlay would kill them; the surviving click resolves at the DOCUMENT level — a 4px movement gate, then target-path (jsdom idiom) or geometry path (hit radius / band span; cluster badges stay list-only); the popover (role="dialog") takes focus on open. Fixed a latent race at the source: uPlot's cursor drag ended at any pointerup, so a plain click settled the lens and the edge-snap close killed the freshly-opened popover — a press that stayed within the threshold is not a drag release and no longer settles |
| `530edab` | e2e fixup: the fold journey tracks the strip's expand label (item 2's rename moved the unit labels but the full suite had not run since) |

The enum-metadata item (`b287ac1`) is recorded in the channel-types
register.

Final gate: full e2e against the docker-rebuilt stack, **68/68** (66
baseline + the enum-label pin + the gesture pin, 0 skipped).
Orchestrator independent re-runs at record time: fast gates 467/467,
tsc, lint at baseline; full e2e independently re-run at record time:
68/68 passed.

Watch item (noted in `49d928d`'s body, left alone): the
snapshot-replay leak pin fails ONLY on the vite dev server —
StrictMode's double effect re-runs the tag feed's revision-refetch
effect (its dep is the refetch identity) and urql executes a paused
refetch; production React does not double-instantiate, so the :8080
gate passes. The latent effect bug predates this slice; a
follow-up candidate.
