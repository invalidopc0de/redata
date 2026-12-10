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
