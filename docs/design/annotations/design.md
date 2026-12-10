# Annotations — design proposal

Date: 2026-12-10 (overnight prep; PDR verdict held for Mark)
Status: proposal — scope answered 2026-12-09 (UI cards); requirements
REQ-ann.model / create / view / manage / snapshot / api all "proposed,
PDR pending". This doc proposes the design those requirements defer to
the proposal: the visibility rule (REQ-ann.view), the snapshot's
embedded tag set (REQ-ann.snapshot), and the placement gesture.

## Context

Tags are persistent run-scoped annotations: a name, an anchor (start
timestamp at storage precision + optional end — a span when the end is
set, a point when not), an optional channel association, and ordered
free-form key/value metadata. Server-persisted and shared across
viewers (no auth model: REQ-security.no-auth). Three-phase model:
phase 1 manual tags; phase 2 records results back as tags — the Python
client's tag methods ride the same GraphQL contract (REQ-ann.api).

The direction round already answered: point + optional span anchors,
optional channel link, ordered string key/value with an open key set,
server-side shared persistence, GraphQL now, and snapshots EMBED the
run's tags at capture (reversing the plot-link baseline's "do not
embed"; the payload revision carries tags only — row grouping is the
row-plot follow-on slice).

## Ground truth (citations)

- `redata-server/internal/store/snapshot.go:79` — the snapshot
  projection: `code, created_at, range_from, range_to, buckets,
  zoom_from, zoom_to, channels`; `channels` is the JSONB payload. Tags
  land as one more column beside it, additive.
- `redata-frontend/src/pages/Explore.tsx` `seedFound` — replay seeds
  rows/range/buckets from the payload; the frozen-tag seed rides the
  same commit batch, and a seeded session must never query live tags.
- Row-plot shipped surfaces the rendering rules key on: per-channel
  visibility toggles and row fold/focus (RowPanel / RowStack), the
  shared lens window (applyZoomWindow), and the row's own uPlot x-scale
  (a marker's screen position is a pure function of the lens).
- REQ-ann.create's rejection set (empty name, unparseable time, end
  before start, unknown run/channel) is a validation contract the
  server enforces and the UI surfaces verbatim.

## D1 — Data model

One table, `redata_annotations`, migration-seeded empty:

- `id uuid pk`, `run_id uuid not null fk runs on delete cascade`,
  `channel_id uuid null fk channels on delete set null` (a deleted
  channel leaves its tags run-level rather than destroying them),
  `t_start timestamptz not null` at storage time precision (the µs
  precision the catalog bounds carry — REQ-data.us-precision),
  `t_end timestamptz null` (span when set),
  `name text not null check (name <> '')`,
  `metadata jsonb not null default '[]'` — an ARRAY of `{k, v}`
  objects: JSONB arrays preserve insertion order, which is the
  requirement's "ordered"; a JSONB object would not,
  `created_at / updated_at timestamptz not null default now()`.

Indexes: `(run_id, t_start)` for the list query and range rendering.
No uniqueness beyond the id: two tags may share a name or a timestamp
(a span and a point at the same instant are different objects).

## D2 — GraphQL surface (REQ-ann.api)

- `type KeyValue { key: String!, value: String! }`
- `type Annotation { id, runId, channelId (nullable), start, end
  (nullable), name, metadata: [KeyValue!]!, createdAt, updatedAt }`
  — times as the same RFC3339-with-fraction strings the catalog
  bounds use, so the UI's epoch parser is one function.
- Query `annotations(runId: ID!): [Annotation!]!` ordered by start,
  then name.
- Mutations `createAnnotation(input: AnnotationInput!): Annotation!`,
  `updateAnnotation(id: ID!, name: String, metadata: [KeyValue!]):
  Annotation!`, `deleteAnnotation(id: ID!): Boolean!`.
  `AnnotationInput` carries runId, start, end?, channelId?, name,
  metadata. Rejections per REQ-ann.create surface as GraphQL errors
  with the verbatim reason (empty name, unparseable time, end before
  start, unknown run or channel); the UI shows them in the placement
  form's error line and announces them (the plot-notice idiom).

## D3 — Snapshot embed and replay (REQ-ann.snapshot)

Migration adds `tags jsonb not null default '[]'` to the snapshot
table. Capture copies the run's tags AS OF CAPTURE TIME into the new
column, beside the frozen catalog rows. The embedded set is ALL the
run's tags, not only those anchored inside the captured range: the
freeze precedent is catalog labels, which freeze the whole catalog
rather than the plotted subset, and a replay that zooms out should
still see the run's history. Replay seeds the frozen set from the
payload in the same batch as the channels — a seeded session renders
frozen tags and NEVER queries the live table, so post-capture changes
cannot leak (the freeze semantics REQ-ann.snapshot names). Re-capture
branches with the tags current at that capture. Old snapshots carry
the default `[]`: historically accurate (tags did not exist then) and
migration-safe with no backfill. A run ADDED during a seeded session
has no tag feed — D3's freeze letter holds — and the inspector shows a
run-specific message rather than "No tags yet." (code review round 1,
CR-ann-7; recorded 2026-12-11).

## D4 — The UI: placement, rendering, list

Placement is a MODE, not a modifier: a "Tag" toggle in the row
toolbar. While on, a click on a row's plot area places a POINT tag at
the cursor's time on that row's channel set (the form's channel link
defaults to nothing, with the row's channels offered); a DRAG places a
SPAN from drag-start to drag-end. The form: name (required), the
ordered key/value editor (add / remove / edit rows; order is insertion
order), and the optional channel picker. Off-mode, the plot keeps its
shipped gestures untouched — drag-zoom and cursor keep their keys.
Rationale for mode-over-modifier: every modifier variant collides with
the shipped drag-zoom / middle-drag pan family, and a mode is
announcable (the toggle carries aria-pressed like the toolbar's other
toggles).

Rendering: a point is a tick + small flag at the anchor time; a span
is a translucent band across the row's plot height. Both ride the row's
own uPlot x-scale, so they move with the lens like the traces do
(position computed per render from the lens window; no per-pixel DOM).
Clicking a marker selects the tag: the list scrolls to it and a
popover shows name + metadata with Edit / Delete. The list lives in
the inspector as a "Tags" section for the selected run's run (the run
of the selected row's channels): rows show name, anchor stamp, span
duration when set, and the metadata pairs; selecting a list entry
brings the anchor into view — the shared lens jumps to a window
centred on the anchor at the current span (the navigator's jump
semantics), which is REQ-ann.view's "bring into view".

## D5 — Visibility rules (REQ-ann.view's deferred rule)

- A run-level tag (no channel link) renders on EVERY row of its run.
- A channel-linked tag renders only on rows whose channel set includes
  that channel — a tag about `if_i` is not noise on an `if_q` row.
- The per-channel visibility toggle hides a channel's linked tags on
  that row (the toggle means "this channel is not on screen"; its
  annotations go with it).
- A row folded to a header strip hides its markers (no room in the
  strip; the list remains authoritative). Focus mode shows the
  expanded row's markers at full height.
- Snapshot replay applies the same rules to the frozen set.

## D6 — Management (REQ-ann.manage)

Edit opens the same form prefilled; Delete confirms with the
destructive variant of the confirm idiom and is permanent. Changes are
server-persisted and visible to every viewer; concurrent edits are
last-write-wins with no conflict UI in v1 (a PDR question — the no-auth
model makes silent divergence unlikely enough to defer).

## D7 — Python client (fast-follow)

`create_tag / list_tags / update_tag / delete_tag` behind the same
GraphQL contract — the phase-2 seam, no private path, no new surface.
Not in this slice beyond the contract existing.

## PDR questions (Mark, morning)

1. Embedded set: all run tags at capture (this proposal, catalog-label
   freeze precedent) vs only tags anchored in the captured range?
2. Placement gesture: tag-mode toggle (this proposal) vs modifier-click
   vs right-click — mode keeps the shipped gesture family untouched.
3. Metadata ordering: insertion order with no reorder UI in v1 (this
   proposal) vs a reorder control now?
4. Concurrent edits: last-write-wins, no conflict UI (this proposal) vs
   an optimistic-lock warning?
5. Dense anchors: many tags at one instant — a cluster count badge on
   overlapping markers with the list authoritative (this proposal) vs
   stacking offsets?

## Orchestrator decisions (delegated, overnight 2026-12-10)

Mark's overnight instruction was to attempt this slice; the five PDR
questions above are decided here with reasoning, each veto-able in the
morning — rework on any one is bounded (a UI gesture, an editor
ordering, a warning, marker offsets, or the snapshot set's query).

1. **Embedded set: ALL the run's tags at capture.** The freeze precedent
   is catalog labels, which freeze the whole catalog rather than the
   plotted subset; a replay that zooms out should still see the run's
   history, and a range-filtered set would let the frozen plot lie about
   its own history.
2. **Placement gesture: the tag-mode toggle.** Every modifier variant
   collides with the shipped drag-zoom / middle-drag-pan family; the
   mode is announcable (aria-pressed like the toolbar's other toggles)
   and reversible.
3. **Metadata ordering: insertion order, no reorder control in v1.** A
   reorder control on a free-form key/value list is chrome without a
   demonstrated need; order is preserved and visible in the Tags list.
4. **Concurrent edits: last-write-wins, no conflict UI.** Under
   REQ-security.no-auth silent divergence is rare and a conflict UI
   costs more than the risk; recorded as a known limitation.
5. **Dense anchors: a cluster count badge on overlapping markers, the
   list authoritative.** Stacked offsets imply a precision the anchor
   times may not carry; badge + list keeps truth and tidiness.

Verdict note: the PDR is treated as passed-by-delegation for tonight's
implementation dispatch, on Mark's overnight attempt instruction and the
decisions above; his morning review can veto any of the five, and the
slice's CDR carries the decisions for review.

## PDR checklist

- [ ] Scope: REQ-ann.* as amended — held for Mark (overnight prep, 2026-12-10)
- [ ] Design: this doc — the five PDR questions above are the open set
- [ ] Verdict: HELD for Mark's morning review; tonight's implementation
  dispatches under his overnight attempt instruction, on the
  orchestrator decisions above (each veto-able; the CDR carries them)
