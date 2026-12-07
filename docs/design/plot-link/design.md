# Plot Snapshots (plot-link) — Design Proposal

Status: Approved (PDR 2026-12-06 — rounds 1–2 feedback incorporated; implementation in progress on `feature/plot-link`)
Author: mark + Claude
Date: 2026-12-06
Design folder: `docs/design/plot-link/` — this document and the frozen `pdr.md` / `cdr.md` review records.

## Problem

Exploratory review (phase 1 of the three-phase model) ends with engineers
distilling findings into review documents **with links to reData plots**
(README, requirements vision). Today those links cannot exist: `/explore`
keeps the plot entirely in React state (`plotChannels` + `queriedRange`), so
a reload, a pasted URL, or a colleague's browser shows an empty workspace —
the review doc can only cite a screenshot, not a link, and nobody can "find
that plot again" from a document written months ago.

The motivating workflows (Mark, PDR round 1, 2026-12-06):

1. **Design review deck.** An engineer builds a PowerPoint design review:
   a screenshot pasted onto the slide (a screenshot/export feature is worth
   having in the future — flagged, unscheduled), **plus the snapshot URL on
   the slide** so people reviewing the presentation later can find the live
   plot.
2. **Quick flag.** Someone reviewing data finds something strange and wants
   to take a snapshot and send it over a Slack/Teams message **real quick**
   to a co-worker — zero-friction capture, link ready to paste. The point of
   sharing the *link* over a screenshot: the receiver gets the data set up
   exactly like the sender's, **and is free to explore from there** (Mark,
   PDR round 2).

The scope round (Mark, 2026-12-06) fixed the shape of the fix:

- Snapshots are shared in design reviews and official documentation and must
  not drift silently: the plot content (channels, range, resolution) is
  fixed at capture — "there should be no way to change the plot after it's
  been snapshot."
- Plot state is **not** encoded directly into the URL ("this will cause the
  URLs to become large"). The information is **stored in Postgres** behind a
  **short link code**; the link looks the information up.
- The address bar stays plain while working (**snapshot-only**): the URL only
  becomes meaningful when the user captures.
- RunInfo's "Explore these channels" deep-links into this flow too.

PDR round 1 (Mark, 2026-12-06) then set the two decisions that shape this
revision:

- **Postgres holds metadata only** — "the data is going to get out of hand
  if we [freeze series payloads]… the information in the postgres DB just
  [should] contain enough metadata to requery the same data." The snapshot
  stores the frozen plot *definition*; the series data is re-queried from the
  lakehouse when the snapshot is opened.
- **One-click capture** is the default (the Slack/Teams story is the forcing
  function); naming happens **after** capture — the name is the single
  mutable field, plot content stays immutable. *(Superseded 2026-12-06,
  round 6: naming is removed entirely — D7; snapshots are fully immutable.)*
- PDR round 2 (Mark, 2026-12-06) set the receiving end: a snapshot **opens
  in the Explore workspace** — "the purpose of the snapshot is to setup the
  data the same as the original user, but the receiving user should be free
  to explore the data themselves… The snapshots become more of a way to
  'reset' or create a baseline for exploring data." The URL is a shareable
  **baseline**, not a read-only artifact.

Done looks like: an engineer plots channels, clicks **Snapshot** (link lands
in the clipboard), and pastes the URL into a slide or a Slack message; a
reviewer opens it and lands in Explore with the same channels (labels as
captured), range, and resolution set up — then explores freely from that
baseline; and if the source run has since been deleted, the failure is loud
and the session remains normally usable.

## Requirements (see `docs/user-stories.md` and `docs/requirements.md`)

| Story / requirement IDs implemented | Notes |
| ----------------------------------- | ----- |
| US-ts.snapshot, US-ts.snapshot-explore, US-ts.runinfo-explore | stories added 2026-12-06; motivating workflows (design-review deck, quick Slack/Teams share) recorded in the stories section intro; US-ts.snapshot-explore renamed from US-ts.snapshot-view in PDR round 2 (D4 revision — the snapshot opens Explore, there is no separate view) |
| REQ-ts.plot-link (revised: scope round, PDR rounds 1–2, round-5 zoom refinement, round-6 naming removal) | functional; frozen-metadata snapshots; the link seeds an Explore baseline; snapshots fully immutable (naming removed — round 6) |
| REQ-ts.explore-deeplink | functional; RunInfo `?run=` entry hint |
| REQ-db.migration-snapshots, REQ-api.graphql-snapshots | interface requirements (schema + GraphQL delta); REQ-api text revised in PDR round 1 (no series in the payload) |

Out-of-scope items for this feature live in `docs/requirements.md` under
"Out of scope" — notably: reusable layouts/presets (a snapshot *captures* a
plot, it is not a template), snapshot listing/management/deletion UI,
expiration, PNG/SVG export & screenshots (flagged by Mark as a future
candidate for the design-review workflow — unscheduled), annotations (phase
2 — the payload leaves room without a format revision).

## Existing context

- **Explore page** (`redata-frontend/src/pages/Explore.tsx`): plot state is
  `plotChannels: PlotChannel[]` + `queriedRange: Range` + fetched `series`;
  the established rules — query first, commit plot state only on success;
  optimistic remove with rollback; **one plot operation at a time** (busy =
  disabled); polite live-region announcements; error callouts. Capture rides
  these rules, not against them.
- **Series query** (`internal/series/series.go` + the frontend `fetchSeries`
  helper): accepts channel ids across runs, clamps buckets (default 1200,
  range 1..10000), validates inputs (unknown ids → invalid error naming the
  problem), returns a dense grid with nulls for empty buckets. **The seeded
  Explore session re-queries through this exact path** (D4) — the open flow
  reuses the live plot's data machinery wholesale (including its error
  semantics).
- **Channel catalog**: `redata_ts_channels` (uuid PK, FK to runs with
  cascade, unique per run+name) — the resolve-by-ids source for capture.
  Channels are only deleted via run deletion (channel deletion is out of
  scope), so "a snapshot's channels are missing" is always "a run was
  deleted."
- **Deep-link precedents**: `/run/:id` + the "Run not found" state pattern
  (unknown id → NonIdealState + action, never a blank page); Search's `?q=`
  entry-hint parameter. Goose migrations embedded in the binary
  (`00001`, `00002`); Postgres convention: varchar(255) names, timestamptz,
  "only metadata is stored here" — PDR round 1 keeps that convention
  intact: the snapshot row holds catalog metadata and query parameters,
  never sample data.
- **GraphQL conventions**: schema-first gqlgen; input objects for complex
  mutations; unknown-id queries return `null` (UI shows not-found); codegen
  on the frontend (`bun run codegen`), `yarn sync-schema` for the docs site.
- **Known adjacent wart** (fix in this slice): `reloadAtRange` sets
  `queriedRange` *before* the re-query and has no rollback — a failed zoom
  re-query leaves the caption showing the new range over stale data.
  Capture freezes the (channels, range, buckets) triple, and the snapshot
  view re-queries with exactly that triple, so a consistent committed state
  is part of the feature's contract; the range commit moves into the success
  path (same `onCommit`/`onFailure` pattern add/remove already use).

## Prior art

- **Grafana dashboard snapshots** (verified against grafana/grafana source,
  issues #2139/#19831, and Grafana Cloud docs, 2026-12-06): a snapshot is
  "a dashboard json model with the metric data contained within it" stored
  server-side, addressed by a short key at `/dashboard/snapshot/<key>`;
  optional name at publish; optional expiration; unknown/expired keys 404.
  - **Adopt:** server-side snapshot storage; short key; name; not-found
    handling.
  - **Adapt — interactive receive:** a Grafana snapshot opens a full
    dashboard view the recipient can interact with, not a dead page. PDR
    round 2 aligns reData with that model: the snapshot URL seeds the Explore
    workspace and the recipient explores freely from the baseline (D4).
  - **Adapt — data handling:** Grafana freezes the series data into the
    stored payload. PDR round 1 deliberately diverges: reData stores the
    plot *definition* (metadata + range + buckets) and re-queries the data on
    open — Postgres stays the metadata store, and a snapshot is a pointer
    that reproduces the *query*, not an archival copy. Accepted consequences
    (Mark's explicit trade): a snapshot whose run was deleted fails loudly;
    data appended/re-ingested since capture shifts the plot (the lakehouse
    at open time wins).
  - **Reject — expiration:** review documents cite snapshots for years; v1
    snapshots never expire.
  - **Reject — client-supplied payload data:** Grafana's snapshot API stores
    whatever the browser posts ("Creating snapshot with data is not possible
    via api as the snapshot creation logic is done in the browser" —
    grafana maintainers; the API "just saves the result", a documented
    usability failure). reData's server resolves the ids and freezes the
    catalog metadata itself at capture — authoritative, small input.
- **In-repo:** the run-not-found pattern, `?q=` entry hints, `fetchSeries`
  + its error semantics, the commit-on-success plot rules, and the dialog /
  busy-disabled patterns are all reused rather than reinvented. Nothing in
  the codebase anticipates snapshots (the inert `RunTag`/`Blob` schema
  placeholders are unrelated and stay untouched).

## Options considered / design decisions

### D1: Sharing mechanism — server-side snapshot (chosen; directed)

Direct URL encoding (the original REQ text) was rejected in the scope round:
URLs grow with every channel (36-char UUIDs each), and a live-encoding URL
keeps "reproducing" whatever the data says *now* — the citation drifts. A
server-side snapshot inverts it: the URL is a short, stable *reference*; the
plot definition is frozen at capture. Directed by Mark 2026-12-06.

### D2: Payload fidelity — frozen metadata + re-query on open (chosen; PDR round 1)

The fidelity spectrum, with PDR round 1's verdict recorded:

| Level | Stored | Survives rename | Survives run deletion | Survives later re-ingest | Verdict |
| ----- | ------ | --------------- | --------------------- | ------------------------ | ------- |
| A — pointer | channel ids + range only | ✗ | ✗ | ✗ | rejected — labels drift on rename; nothing frozen but the ids |
| B — frozen metadata | resolved channel rows (labels, units, run identity) + range + buckets; **series re-queried on open** | ✓ | ✗ (fails loudly, naming the missing channels) | ✗ (plot reflects current data) | **chosen** — "enough metadata to requery the same data"; Postgres stays metadata-only |
| C — frozen payload | B + the downsampled series | ✓ | ✓ | ✓ | rejected in PDR round 1 — "the data is going to get out of hand"; keeping sample data out of Postgres outweighs bit-perfect replay |

Level B is what makes the snapshot a *citation of the query* rather than an
archive: the stored row is small (catalog rows for the plotted channels),
capture never touches the lakehouse, and the open path is the existing
`series` query with the captured parameters. The honest consequences,
accepted by Mark: data shown is the lakehouse's at open time; a deleted run
breaks the snapshot (loudly, by design — a silently different plot would be
worse for a review citation). The frozen channel rows keep what B *can*
keep stable: which channels, their labels/units, their run, and the exact
range + bucket resolution.

Note on the scope round's Q2 answer (resolve-by-id): the lookup exists as a
**store-level function** capture uses internally (`GetTsChannelsByIDs`-
shaped); a public `channels(ids:)` GraphQL query is still not needed — the
snapshot payload carries the resolved rows, and the view's data comes from
the existing `series` query. (A public resolve-by-id query would only become
relevant for partial rendering of deleted-run snapshots — a possible later
refinement, not v1.)

### D3: Capture authority — server resolves + freezes metadata (chosen; simplified by D2=B)

The mutation input is small: `channelIds` (plot order) + `from`/`to` +
optional `buckets`. The server validates (caps, range), resolves the ids to
frozen catalog rows (join runs for names; unknown ids → error naming them,
mirroring the series query's rejection), and stores the definition under a
fresh short code. **No series query at capture** (D2=B): capture is fast and
works even if the lakehouse is down. The client never sends data or labels —
the freeze is server-authoritative.

### D4: The snapshot opens Explore as an exploration baseline (chosen; PDR round 2)

PDR round 2 (Mark): "it's okay if this opens in the Explore window — the
purpose of the snapshot is to setup the data the same as the original user,
but the receiving user should be free to explore the data themselves (and
that's frequently the whole reason for sharing the line over a screenshot).
The snapshots become more of a way to 'reset' or create a baseline for
exploring data."

So the snapshot URL renders the **Explore workspace seeded from the frozen
definition**: on mount, Explore fetches `plotSnapshot(code)`, seeds
`plotChannels`/`queriedRange`/buckets from it, and runs the normal
load-and-commit path — the recipient lands on the original user's plot
(labels as captured) with the full workspace live: tree, inspector, add /
remove, zoom, re-query all work. The session is independent — edits are
local and **never write back** to the snapshot. The seeded session carries
**no snapshot-specific chrome** — it is indistinguishable from one the
recipient built themselves (Mark, 2026-12-06, round 6: "it's actually fine
if it's indistinguishible from the one they built themselves… It's more
like a 'hey look at this!'"); the URL in the address bar is the only
provenance. Capturing from a baseline session creates a **new** snapshot
under a new code — branching from a baseline, never editing it.

This also resolves the round-1 draft's objection to workspace seeding: the
address bar names the *baseline you started from*, and diverging from it is
the feature, not a staleness bug. The prior-art check supports the model —
Grafana snapshots open a full interactive dashboard view, not a dead page.
Rejected alternative: the pure artifact view (round-1 draft: banner + frozen
plot + Open in Explore) — rejected because it walls off the data the share
exists to hand over; the receiver's freedom to explore *is* the point of
sharing a link over a screenshot.

### D5: Route — `/explore/snapshot/:code` (unchanged; renders Explore seeded)

Self-describing in shared documents (the URL itself says what it is), groups
the feature under its workspace, and matches the existing flat resource
routes (`/run/:runId`). The route renders the Explore page in snapshot-seed
mode (D4) — no separate view component. Alternatives: top-level
`/snapshot/:code` (shorter, more ambiguous) and `/explore?code=` (weaker as
a durable citation shape). Code charset is URL-safe by construction (D8).
The `?run=` hint (D6) applies to the bare `/explore` route only; a snapshot
code already carries its run context.

### D6: RunInfo deep-link — `/explore?run=<runId>` auto-expand (unchanged; no objection raised)

The link carries **one run uuid** as an entry hint: Explore auto-expands that
run in the tree (channels lazy-load as usual); **nothing is auto-plotted** —
a run can hold hundreds of channels, and plotting stays the deliberate
select-vs-add action (US-ts.plot). Refresh-safe, shareable, and consistent
with the snapshot-only model (the hint is entry state, not live-synced plot
state). Flagged for confirmation in PDR round 1: this puts a single run id in
the URL — an entry hint, not "plot state encoded in the URL". Rejected
alternatives: pre-plot all of a run's channels (unusable plots, violates the
deliberate-plot philosophy); `location.state`-only handoff (not refresh-
safe, not shareable).

### D7: Capture UX — one-click + copy + popover confirm; no naming (chosen; PDR round 1; round-5 zoom refinement; round-6 naming removed)

PDR round 1: "the default should be one click capture, maybe with the option
to add a name later." The quick-Slack story is the forcing function: no
dialog, no fields.

- **Capture is one click, non-mutating, repeatable**: the toolbar's Snapshot
  button (enabled when the plot is settled and non-empty — the toolbar's
  busy/disabled rules extend to capture) fires the mutation directly; the
  button shows busy during it (one-plot-operation-at-a-time). The mutation
  carries the plot's **definition**: the plotted channel ids (plot order),
  the **queried range** (`from`/`to`), `queriedBuckets`, and — when the user
  has zoomed — the **visible zoom window** as `zoomFrom`/`zoomTo` timestamps
  (`getZoomedXRange()` gated on `isZoomed('x')` — the round-3 reviewer
  verified that primitive against dygraphs source). On success: the **link
  is copied to the clipboard** (the click gesture satisfies the browser
  requirement; a non-secure-origin fallback leaves the popover's Copy-link
  row), a polite announcement fires ("Snapshot created — link copied"), and
  a small **popover** anchored near the button confirms it (round 6 —
  replacing the provenance strip, which is removed) — **and the plot view
  is untouched**: no navigation, no re-query, no redraw, no zoom or
  reset-zoom change. The user stays on the current
  page and can create and copy snapshots as many times as they like (Mark,
  2026-12-06, playing with the demo: "the current user doesn't need to
  navigate to the snapshot - they should be able to create and copy the
  snapshot as many times as they'd like from the current page"). On failure:
  an alert callout on the plot pane + announcement; nothing is stored; retry
  is the same click.
  This supersedes the round-2 navigate-on-success behavior (the address bar
  no longer becomes the snapshot link — the link arrives via the clipboard)
  and retires round-4's CR-3-3 push guard (the push goes away with the
  navigation). The demo-playtest note that drives it: "The UI redraws the
  graph when taking a snapshot. It shouldn't do this, since a snapshot is
  just capturing metadata about the current view. it should not modify the
  user's current view."
- **The zoom window rides alongside the queried range, not instead of it**:
  `from`/`to` stay the queried range — "the query range should be the same
  after a snapshot for the current user and even for the snapshot" (Mark,
  2026-12-06) — while the visible window is stored as nullable
  `zoomFrom`/`zoomTo` so "the same graph is zoomed into the same times when
  the user shares the snapshot." The recipient's seeded session (D4) opens
  with the frozen zoom as its initial viewport, and **Reset zoom returns to
  the queried range for both users** — zoom parity, not range replacement.
  Unzoomed → the fields are absent → the recipient sees the plain queried
  range. This supersedes the round-3 "freeze the visible window as
  from/to" refinement (`5c95e17`), which conflated the two ranges.
- **Capture works in snapshot mode**: from a baseline session (possibly
  modified), the same button captures the *current* state as a **new**
  snapshot under a new code — branching from a baseline, never editing it.
- **Naming is removed entirely (round 6).** Mark, 2026-12-06: "maybe we
  just remove the naming functionality all together? because once a user
  start editing it, it's not even the same snapshot anyway." A snapshot has
  **no mutable fields**: `renamePlotSnapshot`, the `name` field on
  `PlotSnapshot`, and the strip's rename UI are deleted (the 00003 `name`
  **column** stays — 00003 is already applied on dev DBs; it is unused).
  The capture success confirmation becomes the small **popover** near the
  Snapshot button (D4/D7): "✓ Snapshot created — link copied" + a Copy-link
  row (the clipboard-refused fallback), dismissed by click-away/Escape —
  replacing the provenance strip, which is removed with it.
- **The immutability boundary, stated precisely**: a snapshot is **fully
  immutable** — no mutation exists that touches it in any way. This keeps
  "no way to change the plot after it's been snapshot" true without
  exceptions.
- Alternative considered and dropped in round 6: naming after capture (the
  strip's rename). The quick-share story never needed it, and a label one
  could edit made the shared artifact feel less like *the snapshot* Mark
  was sharing.

### D8: Short code — random, unambiguous, collision-retried (unchanged; no objection raised)

10 characters from an unambiguous lowercase-alphanumeric alphabet — 36
characters minus the confusables `i l o 0 1` = **31** (the round-1 draft said
"32-char"; the exclusion list arithmetically yields 31 — recorded under
"Implementation deviations"), `varchar(16)` primary key, generated with
crypto/rand; on PK collision, regenerate and retry (bounded, ~5 attempts).
~2^49 space — collisions are a non-event at review-document scale.
**Unguessable ≠ secret:** with no auth at this stage (REQ-security.no-auth
holds), a code is a citation address, not an access control; the auth slice
revisits if snapshots ever need confidentiality.

### D9: Retention — none in v1 (unchanged; no objection raised)

No expiration (review documents; prior art rejects it for this use), no
delete mutation, no management UI — write-once plot content, read-by-code,
no mutable fields at all (D7, round 6). The table has **no FK to runs/channels**: deleting a run
never cascades to snapshots (a deleted source fails loudly at open — D2 —
rather than silently erasing the citation). Operator-level SQL remains the
management path until a management slice exists.

### D10: Caps — 20 channels per snapshot (aligned to the series query); shared clamp (round-1 review CR-1-1/CR-1-3)

Capture is a new *durable* surface on an open server, so it gets an explicit
bound: **≤ `series.MaxChannels` (20) channel ids** per snapshot, `from` <
`to` required, non-empty ids. The round-1 review (CR-1-1) aligned this from
the draft's 100: a 21–100-channel snapshot could be created but **never
replayed** — the open-time re-query is one `series` call, which rejects
>20 channels — and the UI cannot produce one anyway, because capture
requires a successful series query, which already caps at 20. Capture and
replay now share a single bound; an unsplottable snapshot is structurally
impossible rather than gracefully failing. Buckets reuse the series
service's clamp — now the shared, exported `series.ClampBuckets` (CR-1-3) —
and are stored clamped, so the open-time re-query is identical to what was
captured. The round-1 points-budget concern is moot: with D2=B nothing
data-shaped is stored (a snapshot row is catalog metadata — a few KB at
most).

## Proposed design

### Postgres schema (migrations `00003_plot_snapshots.sql` + `00004_plot_snapshot_zoom.sql`)

```sql
-- +goose Up
-- Plot snapshots: the frozen plot *definition* behind shareable citations.
-- Metadata only (PDR round 1): the series data is re-queried from the
-- lakehouse when a snapshot is opened, so Postgres stays the metadata
-- store. Deliberately NO foreign keys to runs/channels: deleting a run
-- must not silently erase the citation (a deleted source fails loudly at
-- open instead). First JSONB column in the schema — justified because
-- nothing queries inside the payload; it is a frozen catalog snapshot.
CREATE TABLE redata_plot_snapshots (
    code        varchar(16) PRIMARY KEY,   -- short link code (D8)
    name        varchar(255),              -- RETIRED (round 6): naming removed; unused, kept because 00003 is already applied
    created_at  timestamptz NOT NULL DEFAULT now(),
    range_from  timestamptz NOT NULL,
    range_to    timestamptz NOT NULL,
    buckets     integer NOT NULL,
    channels    jsonb NOT NULL             -- frozen [{id,name,unit,sourceColumn,rowCount,tsMin,tsMax,runId,runName}]
);
CREATE INDEX redata_plot_snapshots_created_idx ON redata_plot_snapshots (created_at DESC);
-- +goose Down
DROP TABLE IF EXISTS redata_plot_snapshots;
```

```sql
-- +goose Up (00004_plot_snapshot_zoom.sql)
-- The zoom window rides alongside the queried range (D7 zoom refinement,
-- 2026-12-06): nullable = the capture was taken unzoomed. Additive, so
-- databases that already applied 00003 (the dev volumes) gain the columns
-- without a replay.
ALTER TABLE redata_plot_snapshots
    ADD COLUMN zoom_from timestamptz,
    ADD COLUMN zoom_to   timestamptz;
-- +goose Down
ALTER TABLE redata_plot_snapshots
    DROP COLUMN IF EXISTS zoom_from,
    DROP COLUMN IF EXISTS zoom_to;
```

### GraphQL surface (REQ-api.graphql-snapshots detail)

```graphql
input PlotSnapshotInput {
  channelIds: [ID!]!   # the plotted channels, in plot order; ≤ 20 (series.MaxChannels)
  from: String!        # RFC3339 UTC — the QUERIED range (identical for the
  to: String!          # capturing user and the snapshot — D7 zoom refinement)
  buckets: Int         # optional; default 1200; clamped 1..10000 (series rules)
  zoomFrom: String     # optional RFC3339 UTC — the visible zoom window when the
  zoomTo: String       # user was zoomed; both-or-neither; absent when unzoomed
  # No `name`: capture is one click (D7); naming removed entirely (round 6).
}

# Frozen catalog rows — labels/units/run identity as captured. The view
# labels chips from these (renames after capture don't leak in); the series
# DATA is not stored and is re-queried on open via the existing `series`
# query, so no frozen series wire type is needed.
type PlotSnapshotChannel {
  id: ID!
  name: String!
  unit: String
  sourceColumn: String!
  rowCount: Int64
  tsMin: String
  tsMax: String
  runId: ID!
  runName: String!
}

type PlotSnapshot {
  code: String!
  createdAt: String!
  from: String!
  to: String!
  buckets: Int!
  zoomFrom: String
  zoomTo: String
  channels: [PlotSnapshotChannel!]!
}

type Mutation {
  # Captures the plot definition: resolves ids, freezes the catalog rows,
  # stores under a fresh short code. Never touches the lakehouse. This is
  # the ONLY snapshot mutation — snapshots are fully immutable (D7, round
  # 6; renamePlotSnapshot was removed).
  createPlotSnapshot(input: PlotSnapshotInput!): PlotSnapshot!
}

type Query {
  # The frozen definition by short code; null when unknown (run-not-found
  # convention → the view's not-found state).
  plotSnapshot(code: String!): PlotSnapshot
}
```

Error semantics: `createPlotSnapshot` returns a GraphQL error for unknown
channel ids (naming them, mirroring the series query), empty/oversized id
lists, or `from >= to` — nothing is stored on error. `plotSnapshot` returns
`null` for an unknown code (not an error). The open-time *data* failure
(a frozen channel's run was deleted → the `series` query rejects the unknown
id) surfaces through the existing series error path, naming the problem —
the view renders it as a loud, attributed callout (D2).

### Server flow (capture)

1. Resolver validates the input (≤ `series.MaxChannels` (20) ids, non-empty,
   `from` < `to`; buckets clamped by the series rules).
2. Store: resolve channels by ids — one query joining `redata_ts_channels`
   + `redata_runs` for names; any missing id → invalid error naming it.
3. Store: generate a code (D8) and INSERT the frozen definition; regenerate
   + retry (bounded) on PK collision.
4. Return the `PlotSnapshot`. The new store function (`GetTsChannelsByIDs`-
   shaped) is internal; no public resolve-by-id API is added.

### Server flow (open / replay)

1. `plotSnapshot(code)` → the frozen definition (or `null` → not-found
   notice; the session continues as normal Explore).
2. Explore seeds `plotChannels`/`queriedRange`/buckets from the definition
   and re-queries the data through the **existing** `series` query with the
   captured parameters: `fetchSeries(frozen channels → PlotChannel[],
   {from, to}, buckets)` — the same frontend helper the live plot uses, so
   validation, clamping, dense-grid assembly, and error semantics come along
   unchanged. The frozen rows carry every `PlotChannel` field, so seeding
   needs no extra resolution.
3. Chips/labels render from the **frozen** rows (joined by channel id); the
   canvas renders the re-queried series; the session is then fully live —
   the recipient explores freely (add/remove/zoom/re-query), and none of it
   writes back. If the `series` query fails (e.g. a frozen channel's run was
   deleted — channels die only with their runs), the plot pane shows the
   server's message as a loud callout and the workspace remains normally
   usable: the baseline never renders as if it had loaded when it didn't.

### Frontend

- **Explore toolbar**: "Snapshot" button (Phosphor camera icon), enabled
  when `plotChannels.length > 0 && seriesStatus === 'ok'` (settled rule);
  one click → `createPlotSnapshot(ids in plot order, queriedRange,
  queriedBuckets, zoomFrom/zoomTo when zoomed)` — the zoom window comes from
  `getZoomedXRange()` gated on dygraphs' typed `isZoomed('x')`
  (`xAxisRange()` never returns null, so the visible range alone can't
  detect zoom — CR-3-4), with the same ms→RFC3339 conversion `reloadAtRange`
  uses. On success:
  clipboard copy of the snapshot URL (best-effort), a polite announcement,
  and a small **popover** anchored near the button — "✓ Snapshot created —
  link copied" plus a **Copy link** row as the clipboard-refused fallback
  (non-secure origins); click-away/Escape dismiss — **no navigation, no
  view change** (D7's non-mutating capture; the earlier push to
  `/explore/snapshot/<code>` and its location-key guard are removed —
  CR-3-3 superseded). Repeatable: each click mints a new snapshot (the
  popover re-anchors to the latest). On failure: plot-pane alert callout +
  announcement; nothing stored; the same click retries.
- **Explore in snapshot mode** (route `explore/snapshot/:code` renders the
  Explore page with a code): on mount, one-shot imperative fetch of
  `plotSnapshot(code)`; on success, seed `plotChannels`/`queriedRange` from
  the frozen definition and run the normal load-and-commit path with the
  captured buckets; when the definition carries `zoomFrom`/`zoomTo`, the
  seeded plot's **initial viewport is the frozen zoom window** (applied
  after graph creation — dygraphs recreates the graph on series change,
  which clears `dateWindow_`; subsequent user ops behave as a normal
  session, and Reset zoom returns to the queried range — parity with the
  capturing user). The workspace is the ordinary
  Explore page with **no snapshot-specific chrome** — indistinguishable
  from a self-built session (round 6: "it's actually fine if it's
  indistinguishible from the one they built themselves"); tree, inspector,
  plotting, zoom all live; edits never write back. Unknown code → the
  notice "Snapshot not found — exploring live data" (alert callout; the
  session is a normal Explore, never a dead end). Series failure → the
  existing plot-pane callout with the server's message (D2's loud failure);
  the workspace stays usable.
- **SnapshotStrip removed (round 6)**: the provenance strip (badge ·
  capture date · channel count · Copy link · rename) is deleted along with
  naming — the recipient view is a plain Explore session and the capture
  popover (above) is the only snapshot UI.
- **Plot resize reflow (round-6 defect fix)**: the plot must reflow when
  the window resizes (Mark, 2026-12-06: "the plot view isn't responsive to
  window resizes"). `TimeseriesPlot` already observes its container and
  calls `graph.resize(...)`; the defect is reproduced first (viewport-resize
  check), root-caused, fixed, and pinned by a regression test.
- **Explore `?run=` handling** (bare `/explore` route only): read the search
  param once per mount; when it matches a loaded run, auto-expand it
  (existing lazy-fetch path); unknown id → ignore silently. Nothing is
  plotted from it.
- **Related fix**: `reloadAtRange` moves its `queriedRange` commit into the
  success path (rollback on failure), so the committed
  (channels, range, series) triple is always consistent — capture freezes
  that triple and the seeded session's first query uses exactly it.
- Codegen (`bun run codegen`) picks up the new operations; `yarn sync-schema`
  refreshes the docs-site schema page.

### Error handling summary

| Path | Behavior |
| ---- | -------- |
| Capture: unknown channel id | GraphQL error naming the ids; plot-pane callout + announcement; nothing stored; plot + URL unchanged; same click retries |
| Capture: validation (empty/oversized ids, range, zoom fields half-specified) | same — callout, nothing stored |
| Capture: store failure | GraphQL error; nothing stored; retry available |
| Open: unknown/malformed code | `null` → "Snapshot not found — exploring live data" callout; the session is a normal, fully usable Explore |
| Open: series failure (deleted run / lakehouse down) | existing plot-pane callout with the server's message (names the missing channels where the server does); workspace usable; no silent partial plot |
| `?run=` unknown id | ignored; Explore loads normally |
| Refresh on a snapshot URL | the URL *is* the durable baseline — reload re-seeds from the code (nothing ephemeral to lose) |

## Interface contracts

| Contract | Direction | Definition | Status |
| -------- | --------- | ---------- | ------ |
| REQ-db.migration-snapshots | exposes | migration `00003`: `redata_plot_snapshots` (DDL above; no FKs by design; metadata only) | proposed (PDR round 1 revision) |
| REQ-api.graphql-snapshots | exposes | `createPlotSnapshot(input)` / `plotSnapshot(code)` + `PlotSnapshotInput`, `PlotSnapshot`, `PlotSnapshotChannel` (schema above; `renamePlotSnapshot` removed — round 6) | proposed (PDR round 1 revision) |
| store: resolve channels by ids | internal | `GetTsChannelsByIDs(ids)` → rows + run names; missing ids reported | proposed |
| existing `series` query + `fetchSeries` | depends | the open-time re-query path (parameters, clamps, error semantics) — reused as-is | implemented (slice 2) |
| frontend route `/explore/snapshot/:code` | exposes | Explore in snapshot-seed mode (seeded baseline, no snapshot-specific chrome; degrades to normal Explore on unknown code / series failure) | proposed (PDR round 2 revision) |
| frontend entry hint `/explore?run=:id` | exposes | auto-expand entry hint (D6) | proposed |

## Data flow

Capture (one click; never touches the lakehouse):

![Plot-link capture data flow](dataflow-capture.svg)

<details>
<summary>d2 source — canonical; regenerate the SVG with `d2` (v0.10.1)</summary>

```d2
direction: right

engineer: Test engineer
live: "Live Explore (/explore)"
mutation: "Mutation createPlotSnapshot"
resolve: "Store: resolve channel ids (+ run names)"
table: "redata_plot_snapshots (Postgres — metadata only)"
clipboard: "Clipboard: snapshot URL"
errCap: "Error: unknown id / cap / validation — callout, nothing captured"

engineer -> live: "plots channels; zoom / re-query"
live -> mutation: "Snapshot click — queried range + zoom window when zoomed; enabled when settled + non-empty; busy during"
mutation -> resolve: "validate (non-empty, ≤20 ids, from<to, zoom both-or-neither; clamp buckets)"
resolve -> errCap: "any id missing"
resolve -> mutation: "frozen catalog rows + run names"
mutation -> table: "INSERT frozen definition (code; collision → regenerate, retry)"
table -> live: "PlotSnapshot{code} → copy link + announce — user stays (non-mutating, repeatable capture)"
```

</details>

Open / replay (the recipient gets a baseline, then explores freely):

![Plot-link open / replay data flow](dataflow-replay.svg)

<details>
<summary>d2 source — canonical; regenerate the SVG with `d2` (v0.10.1)</summary>

```d2
direction: right

reviewer: "Recipient (any browser, later)"
route: "/explore/snapshot/:code"
explore: "Explore (snapshot-seed mode)"
query: "Query plotSnapshot(code)"
table: "redata_plot_snapshots"
notice: "Snapshot-not-found callout — session continues as normal Explore"
seriesQ: "Existing series query (fetchSeries, captured params)"
trino: "Trino / Iceberg"
seriesErr: "Loud callout: server message (e.g. deleted run names the missing channels)"
branch: "Free exploration — add/remove/zoom/re-query (local; never writes back) · re-capture → new code"

reviewer -> route: "opens the shared link (slide / Slack)"
route -> explore: "mount"
explore -> query: "plotSnapshot(code)"
query -> table: "lookup by code"
table -> notice: "unknown code → null"
table -> explore: "frozen definition (channels + labels + queried range + buckets + zoom window)"
explore -> seriesQ: "seed → re-query with the captured parameters"
seriesQ -> trino: "bucketed query"
seriesQ -> explore: "series → plot (chips labeled from the frozen rows; initial viewport = frozen zoom window when present)"
seriesQ -> seriesErr: "failure (deleted run / lakehouse down) — workspace stays usable"
explore -> branch: "recipient explores from the baseline — view indistinguishable from a self-built session"
```

</details>

### Flow description

1. **Capture (one click, non-mutating, repeatable):** the engineer's settled
   plot (channels + queried range + buckets + the zoom window when zoomed) →
   mutation → server validates, resolves the ids to
   frozen catalog rows (missing ids abort with nothing stored), and INSERTs
   the definition under a fresh short code — the lakehouse is never touched
   → the link is copied to the clipboard and announced; **the user stays on
   the current page** (no navigation, no re-query, no redraw — D7), and may
   capture again as often as they like, each click minting a new snapshot.
2. **Open / replay:** any browser opens the code → Explore mounts in
   snapshot-seed mode → `plotSnapshot(code)` returns the frozen definition →
   the session seeds and re-queries the `series` query with the captured
   parameters → chips render with the **captured labels** (renames after
   capture don't leak in) over the **current lakehouse data** at the captured
   queried range/resolution, and — when the capture was zoomed — the
   **initial viewport is the frozen zoom window**: the recipient sees "the
   same graph zoomed into the same times," and Reset zoom returns to the
   queried range (parity with the capturing user). The session carries no
   snapshot-specific chrome — it is indistinguishable from a self-built
   one; the URL is the only provenance. The recipient then explores freely
   — add/remove/zoom/re-query, all local, nothing writes back. Unknown codes leave a
   "snapshot not found" callout over a normal Explore session; a deleted
   source run fails loudly through the series error path — the baseline
   never loads as if it had.
3. **Confirm:** a popover near the Snapshot button confirms the capture
   ("link copied" + Copy-link fallback); the page itself is untouched.
   Naming does not exist (round 6) — snapshots are fully immutable.
4. **Branch from a baseline:** capturing from a modified session creates a
   **new** snapshot under a new code (the link arrives via the clipboard;
   the user stays on the current page) — baselines are reset points, never
   edited in place.
5. **Error/edge paths:** every capture failure is a callout with nothing
   stored (retry is safe — a failed capture creates no row); the `?run=`
   hint ignores unknown runs; refreshing a snapshot URL re-seeds from the
   code (the URL is the durable artifact).

## Spikes and unknowns

| Unknown / risk | Spike performed? | Learning | Impact on design |
| -------------- | ---------------- | -------- | ---------------- |
| Payload size in Postgres | no (analysis; moot under D2=B) | a snapshot row is catalog metadata + query parameters — a few KB at most, regardless of channel count | the round-1 concern ("data out of hand") is structurally gone; D10's cap now guards the durable *surface*, not row size |
| Deleted-source behavior at open | no (analysis) | channels die only with their runs (channel deletion is out of scope); the series query rejects unknown ids naming them | D2's loud-failure semantics; e2e asserts the callout, never a silent partial plot |
| Code collisions | no (analysis) | 31^10 ≈ 2^49 space; retry on PK insert | D8; collision-retry test planned |
| First JSONB column in the schema | no | Postgres-native; nothing queries inside the payload; validates on write; holds catalog metadata only (convention intact) | D2 — noted in the migration comment |
| Frozen-label rendering | no | `fetchSeries` returns per-channel series; the view joins by channel id to the frozen rows for labels — no plot-component changes (`TimeseriesPlot` is reused as-is) | replay is render + existing query; e2e asserts request parameters + labels |
| Clipboard on one-click capture | no | the click gesture satisfies the browser's user-activation requirement for async clipboard; non-secure origins (http on a LAN IP) need the fallback | D7 auto-copy with the popover's Copy-link fallback |
| Seeding Explore from frozen rows | no | the frozen rows carry every `PlotChannel` field (id/name/unit/sourceColumn/rowCount/tsMin/tsMax/runId/runName) — seeding reuses the existing load-and-commit path; no extra resolution, no `location.state` handoff needed | D4's seed is a thin wrapper over existing machinery; refresh re-seeds from the code |

No spike is needed: every mechanism (series service + clamps, `fetchSeries`
error semantics, busy/disabled patterns, not-found pattern, goose migrations,
dygraphs rendering) already exists and is tested in slices 1–2.

## Test strategy (see `docs/test-plan.md`)

- **Go unit/integration:** store snapshot lifecycle — create/get, **no
  mutation touches a snapshot at all** (rename removed — round 6), zoom
  round-trip (00004), sub-second timestamp echo, code-collision retry;
  resolver validation (unknown ids named in the error, caps, clamp, range,
  zoom both-or-neither); handler-over-GraphQL create/plotSnapshot;
  migrations 00003 + 00004 apply under the store integration-test
  convention.
- **Live e2e (smoke_timeseries.py extension):** create → `plotSnapshot`
  metadata equality (channels/range/buckets) →
  **delete the run → `plotSnapshot` still returns the definition while the
  series query rejects the missing ids** (the live proof of D2's loud
  failure).
- **Frontend e2e (Playwright):** the baseline round-trip — plot fixture
  channels → one-click Snapshot → assert clipboard content + **the user
  stays** (no navigation, no new series requests — non-mutating; capture
  twice → two codes, view unchanged) → open the snapshot URL in a fresh
  context → **request capture asserts the
  `series` query carries exactly the captured channelIds/from/to/buckets** →
  chips show the frozen labels; the capture popover appears near the button; **zoom
  capture**: zoom into a window first → the mutation's from/to = the queried
  range AND zoomFrom/zoomTo = the visible window; the recipient's seeded
  view opens zoomed to that window; Reset zoom returns to the queried range;
  **freedom check**: from the seeded session add another channel and remove one (the
  session is live; the snapshot row is untouched — verified server-side);
  **branch check**: capture from the modified session → a new code, the
  baseline unchanged; unknown code → normal Explore + callout;
  deleted-source callout (delete the fixture run via the API, open the
  snapshot, assert the loud failure + a usable workspace); **resize
  reflow**: resizing the viewport reflows the plot canvas (round-6 defect
  fix — regression check); `?run=` auto-expand
  (and unknown-id ignore); axe scans (snapshot mode + not-found notice).
- **Vitest:** Explore snapshot-mode seeding effect (frozen rows →
  plotChannels/queriedRange/buckets → load path; **initial-viewport zoom
  applied when the definition carries a zoom window; Reset-zoom parity**),
  one-click capture button
  enablement + busy rule (including capture-in-snapshot-mode → new code;
  **non-mutating capture: no navigation; the mutation carries queriedRange +
  queriedBuckets + zoomFrom/zoomTo when zoomed; half-specified zoom
  rejected**),
  capture popover behavior (confirm + Copy-link fallback; click-away/Escape
  dismiss), `?run=`
  parse/expand-once effect, and the `reloadAtRange` rollback fix.
- **Docs contract:** `yarn sync-schema` after the schema delta; a docs-site
  page only when the feature is implemented and verified (REQ-docs.contract).

Passing means: the traceability rows for REQ-ts.plot-link,
REQ-ts.explore-deeplink, REQ-db.migration-snapshots, and
REQ-api.graphql-snapshots all go green on dev + production paths, with the
round-trip request-parameter assertion and the deleted-source loud failure
as the centerpiece checks.

## Implementation deviations

Recorded per Phase 4 (backend chunk, commits `8cdd0a1`–`e7475ba`):

1. **D8 alphabet is 31 chars, not 32.** The design's own exclusion list
   (`i l o 0 1` from 36 lowercase-alphanumerics) yields 31 characters; the
   round-1 draft's "32-char / ~2^50" was an arithmetic slip. The
   implementation honors the explicit exclusion list (readability is the
   point of the exclusions; the space is ~2^49, still a non-event). D8 and
   the spikes table are corrected to match.
2. **~~`name ≤ 255` validation lives only on `renamePlotSnapshot`.~~**
   Moot — round 6 removed naming entirely (`renamePlotSnapshot` and the
   `name` field are deleted; the unused `name` column stays because 00003
   is already applied).
3. **`GetTsChannelsByIDs` hangs off the existing `TsChannelStore`
   interface.** The design did not name an interface for it; the store's
   naming family, catalog-read character, and the resolver's existing
   injection decide the placement. "Internal" is honored per D2 — no public
   GraphQL surface for resolve-by-ids.

## Requirements traceability (see `docs/test-plan.md`)

The matrix rows for this feature (planned) live in `docs/test-plan.md` —
functional: REQ-ts.plot-link, REQ-ts.explore-deeplink; interface:
REQ-db.migration-snapshots, REQ-api.graphql-snapshots.

## Reviews (see `pdr.md` / `cdr.md` in this folder)

| Review | Record   | Date | Outcome |
| ------ | -------- | ---- | ------- |
| PDR    | `pdr.md` | 2026-12-06 | **Pass** — rounds 1–2 feedback incorporated (D2 → frozen metadata + re-query; D7 → one-click + name later; D4 → the snapshot opens Explore as an exploration baseline) |
| CDR    | `cdr.md` |      |         |
