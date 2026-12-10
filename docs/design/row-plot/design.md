# reData — Row plot (row stack) design

Status: **approved** — PDR passed (2026-12-09, verdict: `pdr.md`); Amendments
A1/A2 recorded below (implementation-phase direction). Stories:
`docs/user-stories.md` "Stories — row plot"; requirements: `REQ-ts.row-*` in
`docs/requirements.md`; verification: `docs/test-plan.md`.

## Problem

Today's Explore draws every plotted channel on one overlay chart with a single
auto-fit y-axis. Heterogeneous telemetry — thrust in lbf next to vibration in
g next to temperature in °C — flattens to the dominant scale, and the only way
to read a quiet signal beside a loud one is to remove the loud one. Test
engineers compare signals the way waveform tools do: one lane per signal group,
each auto-scaled, all sharing a time cursor (Surfer's lanes; the QuestaSim Wave
window — from memory, unverified).

Mark's direction (2026-12-09, chat + decision form): the main plot becomes a
**row stack**. Drag a channel from the tree and it creates a row; drag onto an
existing row to add it to that row's group; all rows share one cursor and one
zoom lens. A per-row **expand** control focuses one row at full plot height —
the today's-view look — with the others collapsing to header strips. The legend
shows each channel's value at the shared cursor. The row model carries a kind
discriminator so enum (text), log, and digital-bus rows — and eventually FPGA
simulation data — can join later without rework. Slice 1: numeric rows only,
session-only; the stack **replaces** the overlaid plot.

## Out of scope (this slice)

- Row-layout persistence; snapshots of row layouts. Snapshots keep capturing a
  flat channel list; replay seeds one row (D8).
- Non-numeric row rendering — the kind seam only (D9).
- Row reordering; per-row height resize beyond focus mode.
- FPGA / VCD / FST ingest — a future ingest feature; the kind seam is where
  digital rows would land.
- Server or GraphQL changes — none. The stack is a pure frontend slice.

## Options considered

### Fork A — what a row contains

- **(i) group of channels overlaid on one auto-scaled axis** — chosen. The
  mockup's legend lists several channels per row; the `series` query (cap 20
  channels) stays the row's unit; the envelope-band rendering reuses as-is.
- (ii) one sub-lane per channel inside a row — truer to QuestaSim's wave rows,
  but multiplies queries per channel, fragments the legend, and re-invents the
  stack one level down. Revisit if Mark wants pure waveform semantics.

### Fork B — charting

- **(i) one uPlot instance per row** — chosen. Independent y-scales per row;
  reuses `timeAxis.ts`, the envelope renderer, and the crosshair hooks; a
  stack-level module broadcasts the lens and cursor.
- (ii) one uPlot with N y-axes — auto-scaling and axis placement entangle
  across axes; per-row envelopes get harder; one instance's resize invalidates
  all.
- (iii) custom canvas (Surfer-style) — throws away everything proven: µs axis
  ladder, envelope bands, gap handling, a11y.

### Fork C — cursor synchronization

- **(i) stack-owned cursor time; per-row uPlot hooks write it, every row reads
  it** — chosen. One source of truth; hover on any row moves every crosshair.
- (ii) an official uPlot sync plugin — existence/behavior on the pinned 1.6.32
  unverified; the spike (R1) checks it, but the broadcast module is small and
  keeps the legend values in the same source of truth.

### Fork D — persistence

Session-only (chosen). Snapshot schema/API stay untouched; row layouts are page
state like today's plot chips. Extending snapshots to rows is a later slice
with its own schema decision.

### Fork E — expand semantics

Focus mode (chosen by Mark's answer): expanded row fills the plot area, others
collapse to header strips, one at a time. "Grow in the stack" (row becomes
taller, stack scrolls) was the alternative; focus mode gives the full
today's-view treatment the expand button was asked for.

### Fork F — legend values

Value at the shared cursor (chosen by Mark's answer), read from the buckets
the row's query already returned (the bucket containing the cursor time; null
where empty) — no extra queries. Alternatives: latest sample (cursor-independent,
misleading while zoomed) or metadata only (loses the QuestaSim-style readout).

## Proposed design

### D1 — Row model

`Row { id, kind: 'numeric', channelIds: string[] }`, ordered; the stack is
`Row[]` plus `expandedId: string | null`. A channel lives in exactly one row:
dragging a plotted channel to empty space moves it, dropping on a row merges
it. All client-side state.

### D2 — Row panel

Each row: a legend column (channel name, unit, value at cursor) and a trace
area — one uPlot per row, auto-scaled y-axis at the left, min/avg/max envelope
bands and gap/dot semantics exactly as the current plot, one trace color per
channel. The whole row (legend + trace area) is the drop surface.

### D3 — Shared lens

The stack owns one lens `{from, to}`. Bucket count derives from the row's
rendered pixel width (all rows share the width, so the base count is identical;
per-row density caps may still differ). Per-row settle/deadband rules apply as
today — a row that cannot resolve a finer window burns no query — in-flight
skips stay, and commits swap in place per row. Zoom-out escape and the
full-run lens ceiling carry over unchanged.

### D4 — Shared cursor

One cursor time, owned by the stack. Each row's uPlot cursor hook writes it;
every row's crosshair and every legend value read it. Hovering one row moves
the whole stack's readout.

### D5 — Axes

The time axis (the `timeAxis.ts` ladder, µs-deep) renders **once at the bottom
of the stack** for the shared lens; each row keeps its own auto-scaled y-axis.

### D6 — Expand / focus

Activating a row's expand control fills the plot area with that row; the other
rows collapse to header strips (name, channel count, expand control). One
expanded at a time; the control announces expanded/collapsed state. Cursor and
zoom semantics are unchanged in focus mode.

### D7 — Query fan-out

On settle, each row issues one `series` query at the shared range with its own
channels (K rows → K requests). The existing caps (20 channels, 1..10000
buckets), density floor, and µs bucket floor apply per row. No new server
contract.

### D8 — Snapshot and deep-link seeding

Snapshot capture flattens the rows (in order) into the stored channel list —
the snapshot contract is unchanged. Replay and RunInfo deep links seed a single
row containing all captured channels (overlay), preserving today's replay
semantics until row layouts persist.

### D9 — Kind seam

The stack renders rows through a kind-dispatched renderer; slice 1 ships
`numeric` only. A future kind (enum text lanes, log lines, digital buses)
registers a renderer without touching the numeric path or existing rows.

### D10 — States

Stack-level empty state with a drop hint; per-row loading keeps the previous
traces on screen; per-row error shows a strip with the server's verbatim
message and a retry that never touches the other rows.

## Interface contracts

No GraphQL change. Client modules (new): the row-stack state (model + actions
create/merge/move/remove/expand), `RowStack` / `RowPanel` components, and the
lens+cursor sync module. `TimeseriesPlot` refactors into a per-row chart
component with an axis-visibility prop, reusing `timeAxis.ts`,
`plotQueryRange`, `densityCappedBuckets`, and `parseEpochUs` unchanged.

### Implementation deviations

The behavioral contract shipped as specified; the structural form differs
(review round 2, CR-2-1). There is no standalone row-stack state module and
no lens+cursor sync module: the stack state is parent-owned inside
`Explore` — `rows`, `rowsData`, `lensWindow`, `cursorTime`, `sourceRowId`,
and `expandedId` are React state there — and `rowModel.ts` ships the pure
actions create/merge/move/remove/reorder only (expand is a layout state,
not a model action). The cursor and lens broadcast rides component props
(`onCursor` / `externalCursorTime` / `isCursorSource`) plus the per-row
handle registry (`setXWindow`), not a sync module. `TimeseriesPlot`'s
axis-visibility prop shipped as `showXAxis` (collapsed rows keep their
gridlines via a size-0 x axis). The traceability matrix's "Vitest sync"
check therefore means prop-level and page-level tests, not module tests.

## Data flow

```d2
direction: right

tree: Channel tree (drag + keyboard source)
state: Row stack state (client memory) {
  model: "rows: Row[]; expandedId"
  lens: "shared lens {from, to}"
  cursor: "shared cursor time"
}
q: series query — one per row, shared range
panels: Row panels {
  p1: row 1 — uPlot + legend
  p2: row 2 — uPlot + legend
}
axis: Stack time axis (bottom, shared lens)

tree -> state.model: create / merge / move / remove / expand
state.model -> q: per-row channelIds + lens + bucket count
q -> panels: timestampsUs + values + min/max per row
panels -> state.cursor: cursor hooks on hover
state.cursor -> panels: crosshair + legend values at cursor
state.lens -> axis: ticks + labels (timeAxis.ts)
state.model -> panels: layout (stack vs focus mode)
```

Happy path: drag → model gains/merges a row → that row queries → traces land →
hover writes the cursor → every legend and crosshair updates. Edge paths: a
row's query fails → that row's error strip + retry, other rows untouched (D10);
an empty bucket at the cursor → null legend value; a zoom that escapes the
queried range → the shared lens widens and re-queries (existing A1 rules);
focus mode changes layout only, never the lens or cursor.

## Test strategy

Vitest unit: row model (create/merge/move/remove, one-row-per-channel, cap
rejection), lens + cursor sync, legend value selection from returned buckets.
The refactor keeps the existing `TimeseriesPlot` tests green as the regression
net. Playwright: plot journeys reworked onto the stack (row create/merge/
remove, shared cursor across rows, expand/restore), axe AA on the stack and in
focus mode, request-capture asserting one `series` query per row at the shared
range. Live visual pass on the kept burst runs (`rf-1msps-burst`,
`rf-1gsps-burst-ns`). Matrix rows in `docs/test-plan.md` (planned).

## Risks and open questions

1. **Cursor sync across N uPlot instances** (Fork C) — spike first, timeboxed;
   fallback is a manual `setCursor` broadcast. Risk: hook ordering across
   instances on 1.6.32.
2. **Query fan-out** — K rows multiply settle requests. Mitigations: per-row
   deadband, skip-while-in-flight, identical base bucket count across rows. No
   row cap (user-created); watch request counts in e2e.
3. **Refactor regression** — `TimeseriesPlot` carries the proven plot behavior;
   the existing unit + e2e suites are the safety net for the extraction.
4. **Focus-mode accessibility** — announced expanded state, keyboard-reachable
   controls, axe scans in both modes.

Defaults stated for the PDR (correct in review): row height ~180 px fixed
(amended by A1 below — a per-kind *minimum*, rows sharing the available
height); legend column ~200 px; the stack scrolls vertically; drag
auto-scrolls when dropping near a stack edge.

## Amendments (implementation phase)

Both directed by Mark in chat, 2026-12-09, while implementation was under
way; recorded here and in the requirements changelog.

### A1 — Row arrangement: minimum heights, scroll list, drag reorder

REQ-ts.row-arrange. The stack's layout gains two behaviors:

- **Minimum height by kind.** `ROW_MIN_HEIGHT` maps each row kind to its
  minimum rendered height (numeric: 180 px). In stack mode the rows share
  the available height (flex-grow) but never shrink below their kind's
  minimum, so a stack taller than the plot area scrolls as a list instead
  of crushing the charts. A future log or bus kind declares its own
  minimum — the map is keyed by the kind discriminator, so TypeScript
  forces the declaration when a kind is added.
- **Drag reorder.** A row's legend column is the reorder drag surface (the
  tree's idiom: press anywhere, 4 px threshold, buttons opt out via
  `closest('button')`). Dragging shows an insertion line at the target
  row's top or bottom edge — the drop half decides — and releases call
  `onReorder(dragId, targetId, after)`, which the parent applies through
  the pure `reorderRows` model helper. The chart area stays the zoom/pan
  surface; reordering is disabled in focus mode (the expanded row fills
  the area; the strips are labels).
- **Auto-scroll deferred.** The PDR default ("drag auto-scrolls when
  dropping near a stack edge") is not implemented for either gesture: on a
  scroll-as-list stack, an off-screen row is reached by wheel-scrolling
  first, then dragging. Recorded as a fast-follow candidate (review round 1,
  G4, 2026-12-09) — see `review.md`.

### A2 — Channel tree: the trailing ✓/＋ widget goes

Mark: "remove the little check boxes next to the channel names." With the
row stack, plotted-state visibility moves to the row legends, and the
tree's per-channel trailing widget (✓ when plotted, ＋ when not) is
removed entirely. The add paths become the tree drag, Enter on a focused
channel, and the inspector's Add button; the story texts and empty-state
hint that referenced "press +" are amended. The `plottedChannelIds`
prop and the widget's tests ride the Explore-rewiring commit (the tree's
drag/keyboard paths stay; only the widget leaves).

### A3 — CDR feedback + the rework batches (items 6-20)

The CDR's rework — Mark's five feedback notes, then the test-drive
direction rounds — landed as two batches recorded in `review.md`'s
batch-landing sections (items 6-13: `da322eb`…`5ec32dc`; items 14-20:
`d0d5df1`…`3f13b90` + the three verification-driven fixes). The living
design carries them as register-recorded amendments rather than
re-numbered A-items, except the one that earned a requirement:

- **REQ-ts.row-view** (items 17-19): per-channel visibility toggles +
  per-row manual fold + the Windows-ordered control cluster with
  full-screen focus glyphs — session-only view state; snapshots capture
  the flat channel list unchanged.
- **REQ-ts.row-cursor amended** (items 12-14, 20): the gesture map
  (wheel pans; Ctrl/Cmd+wheel and drag-select zoom; middle-drag pans),
  live per-event visual sync, the wheel-only settle debounce, and the
  run navigator below the axis.
- **REQ-ts.row-create amended** (CDR note 1): the drag preview's
  in-flow reserved slot.
- **REQ-ts.explore-page amended** (items 6-9, 11, 15): toolbar layout +
  shared zoom path, hotkeys, quick guide, gutter stability, added-row
  lens inheritance, and the time axis inset to the data region.

The register holds the full item-by-item record, the at-risk
dispositions, and the defect root-cause analyses.

## Requirements traceability

| Requirement | Stories | Verification (planned) |
| ----------- | ------- | ---------------------- |
| REQ-ts.row-create | US-ts.row-create | Vitest row model; Playwright create/keyboard/seed journeys; axe |
| REQ-ts.row-merge | US-ts.row-merge | Vitest merge + cap; Playwright merge journey |
| REQ-ts.row-cursor | US-ts.row-cursor | Vitest lens/cursor sync (prop-level; two-row broadcast pin); Playwright hover/zoom + request-capture; live visual |
| REQ-ts.row-expand | US-ts.row-expand | Vitest focus state; Playwright expand/restore + axe |
| REQ-ts.row-arrange | US-ts.row-arrange | Vitest `reorderRows` + stack gesture (min-height, insertion line, threshold, button opt-out, focus-mode disable); Playwright reorder journey |
| REQ-ts.row-query | US-ts.row-create, US-ts.row-cursor | Vitest bucket derivation; request-capture (no new operations) |
| REQ-ts.row-types | US-ts.row-types | Inspection at review; Vitest dispatch table |
| REQ-ts.row-view | US-ts.row-view | Vitest fold/visibility model + stack/panel/Explore; browser coverage rides the row journeys + axe |
