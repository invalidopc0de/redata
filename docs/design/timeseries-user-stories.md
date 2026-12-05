# reData Timeseries UI — User Stories & Flow

Status: In Review (approval required before `/explore` and the RunInfo
Telemetry section are implemented — ui-design workflow, same gate as slice 1)
Date: 2026-12-05
Design source: `docs/design/timeseries-design.md` (PDR-passed; D7 route,
D9 drag+keyboard, Frontend section). Slice-1 stories live in
`frontend-user-stories.md`; numbering continues from there.

## Context

Unchanged from the slice-1 stories: reData operators (test engineers, review
teams), desktop web on a trusted network, mouse + keyboard with keyboard
parity as a hard requirement, WCAG 2.2 AA (axe in e2e), Blueprint.js 6,
single-origin deployment. New this slice: dygraphs 2.2.2 for the plot canvas;
plot data arrives via the GraphQL `series` query (server-side downsampling).

## Flow map (delta on the slice-1 map)

```
 Navbar: reData→/  ·  Runs→/  ·  Explore→/explore  ·  Search→/search
                                  (replaces the Explorer stub route)

 [Explore] ──▶ EXPLORE  /explore  (two-pane)
               ┌─────────────────────────────┬──────────────────────────────┐
               │ channel tree (left, ~300px) │ plot panel (right)           │
               │  search/filter input        │  toolbar: [Reset zoom]       │
               │  run node (lazy: channels   │           [Reload at range]  │
               │    fetched on expand)       │  series chips (remove ×)     │
               │   └ channel node:           │  ┌────────────────────────┐  │
               │     name [unit] · rows      │  │ dygraphs canvas        │  │
               │     grip (drag) / + (add)   │  │ (drop target while     │  │
               │                             │  │  dragging: highlighted)│  │
               └─────────────────────────────┴──└────────────────────────┘  │
                                                                    aria-live region

   states: runs loading/error/empty · tree per-run channels
           loading/error/empty · plot empty ("drag or press + on a channel") /
           loading / error / no-data-in-range · series query error=Callout

   drag:  pointerdown on grip → capture → 4px threshold → cursor grabbing,
          plot panel data-dropping highlight → pointerup over panel → add
   keyboard: channel node focusable; Enter/Space or its "+" button adds;
          chips carry remove buttons; every add/remove announced politely

 [RunInfo /run/:id] ──▶ + TELEMETRY section (below properties)
               upload: file input (.parquet) + optional time-column override
                       → POST upload → 202 → jobs list
               jobs:   poll ingestJobs(runId) every 2s while any job is
                       RECEIVED/INGESTING; stop when all settled
               channels: table name · unit · rows · time range
                       + [Explore these channels] link → /explore
               empty:  "No telemetry yet." hint above the upload control
```

No dead ends: Explore is reachable from the navbar and from RunInfo; the
plot's empty state points at the tree; RunInfo's Telemetry link lands on
Explore with the run's channels one expand away.

## Stories

### US-7: Browse a run's telemetry channels

As a test engineer, I want a tree of runs and their telemetry channels so
that I can see what data exists before plotting it.

- **Screen(s):** Explore (`/explore`) — left tree pane.
- **Acceptance criteria:**
  - Given runs exist, when Explore loads, then run nodes are listed (name);
    channels are **not** fetched until a run node is expanded (lazy, via
    `runChannels`).
  - Given a run is expanded, then its channels show name, unit (when
    present), and row count; a run with zero channels shows a dim "no
    channels" leaf, not an error.
  - Given the search input, when typed, then loaded run/channel nodes filter
    by case-insensitive substring (client-side over loaded nodes only —
    the input's placeholder says so).
  - Given the runs query fails, then an alert-role callout replaces the pane
    (no blank tree).
  - The tree is keyboard-navigable (arrow keys between nodes per Blueprint
    TreeView semantics) and each run/channel node is reachable by Tab.
- **States:** loading (spinner) / error (callout) / empty ("No runs yet.") /
  success (tree).
- **Entry/exit:** navbar "Explore", RunInfo link; exits via plot actions
  (US-8) or navbar.

### US-8: Plot channels by drag — and by keyboard

As a test engineer, I want to add a channel's series to the plot by dragging
it there (with a keyboard equivalent), so that plotting is fast with a mouse
and never blocked for keyboard users.

- **Screen(s):** Explore — channel nodes → plot panel.
- **Acceptance criteria:**
  - Given a pointer drag from a channel's grip (role=button, accessible name
    "Drag {name} to plot"), when the pointer moves ≥4px, then the cursor is
    grabbing and the plot panel highlights as a drop target; when released
    over the panel, then the channel's series is fetched (`series` query,
    range defaulting to the channel's tsMin..tsMax, buckets default 1200)
    and plotted; when released elsewhere, then nothing changes.
  - Given a keyboard user, when a channel node is focused and Enter/Space is
    pressed (or its "Add to plot" button activated), then the same series is
    added — **parity is a hard requirement** (design D9).
  - Given channels from **different runs**, when both are added, then both
    series plot together (the query accepts channel ids across runs).
  - Given an add succeeds or fails, then a polite live region announces it
    ("Added thrust to plot" / the error message); a failed `series` query
    renders an alert-role callout and plots nothing.
  - Given a range with no samples, then the plot shows its no-data state
    rather than a blank canvas with no explanation.
- **States:** plot empty ("Drag a channel here or press + on one") / loading
  (spinner over panel) / error (callout) / success (canvas).
- **Entry/exit:** tree nodes; exits stay on Explore.

### US-9: Manage plotted series and re-query at a zoomed range

As a test engineer, I want to remove series and re-downsample at the range
I'm looking at, so that deep zoom into a huge run stays usable.

- **Screen(s):** Explore — series chips + plot toolbar.
- **Acceptance criteria:**
  - Given plotted series, then a chip per series (name + unit) sits below
    the toolbar, each with a remove button; removing updates the chart and
    is announced politely.
  - Given dygraphs drag-select zoom, then the chart zooms client-side;
    "Reset zoom" returns to the full queried range.
  - Given "Reload at this range", then the `series` query re-runs with
    from/to = the currently visible x-range and the chart redraws at the
    new resolution (server-side re-downsample — this is what makes 100M-
    sample runs navigable; design FR-6).
  - Given a zoom re-query fails, then the previous chart stays visible and
    an alert-role callout explains the failure.
- **States:** idle / re-querying (toolbar busy, chart kept) / error (callout,
  chart kept).
- **Entry/exit:** Explore; exits via tree changes or navbar.

### US-10: Upload a telemetry file to a run

As a test engineer, I want to attach recorded Parquet files to a run from
its page, so that data recorded outside a live session still lands in the
lakehouse.

- **Screen(s):** Run Info — Telemetry section, upload control.
- **Acceptance criteria:**
  - Given the section, it offers a file input (accept `.parquet`) and an
    optional time-column override text field with a helper explaining the
    auto-detection default; submitting without a file is blocked by native
    validation.
  - Given a valid file, when submitted, then the upload POSTs multipart and
    a 202 moves the file into the jobs list (US-11); the input clears for
    the next file.
  - Given a 4xx (not Parquet, oversize, unknown run), then an alert-role
    callout states the server's reason and nothing enters the jobs list.
  - Given a network/5xx failure, then the callout says the upload failed
    and the selected file stays selected for retry (input preserved).
- **States:** idle / uploading (button spinner, control disabled) / error
  (callout) / success (job appears).
- **Entry/exit:** RunInfo; exits stay on RunInfo.

### US-11: Watch ingest jobs settle

As a test engineer, I want to see each upload move through the pipeline and
fail loudly when it can't, so that I know when a run's data is actually
queryable.

- **Screen(s):** Run Info — Telemetry section, jobs list.
- **Acceptance criteria:**
  - Given jobs exist, the list shows filename, size, status
    (RECEIVED/INGESTING/COMPLETE/FAILED), and — for failures — the server's
    error text (truncated with title attr for the full message).
  - While any job is RECEIVED or INGESTING, the list polls
    `ingestJobs(runId)` every 2s; when all jobs are settled, polling stops
    (no idle traffic).
  - Given the run has no jobs, then a dim "No telemetry yet." hint shows
    above the upload control.
  - A FAILED job's row states that a re-upload of the same file retries it
    (design D8/D11: failed jobs are revived by chunk-id retry; plain file
    uploads are simply re-uploaded).
- **States:** empty (hint) / polling (status badges) / settled / error text
  per failed job.
- **Entry/exit:** RunInfo; upload (US-10) feeds it.

### US-12: Review ingested channels and jump to plotting

As a test engineer, I want the run's ingested-channel table with a one-click
path to plotting them, so that review and exploration connect.

- **Screen(s):** Run Info — Telemetry section, channels table; Explore.
- **Acceptance criteria:**
  - Given completed ingests, a table lists channels: name, unit, row count,
    and time range (tsMin..tsMax, RFC3339-rendered); it refreshes when a job
    completes (piggybacks the US-11 polling stop).
  - Given the run has channels, an "Explore these channels" button links to
    `/explore`; given none, the button is absent.
  - The table region is keyboard-scrollable and labeled (slice-1 table
    convention).
- **States:** empty / loading / error (callout) / success.
- **Entry/exit:** RunInfo ↔ Explore.

## Verification mapping

Playwright suite in `redata-frontend/e2e/` (slice-1 harness), driven by a
committed small fixture Parquet:

- `timeseries.spec.ts`: US-10 upload via RunInfo → US-11 job completes →
  US-12 channel table; US-7 tree expand shows channels; **US-8 keyboard path
  is the primary automated route** (focus node, press Enter, assert series
  chip + canvas); chip remove (US-9); "Reload at this range" asserted via a
  network stub capturing the re-queried from/to; axe WCAG 2.2 AA scans of
  `/explore` (idle, tree-open, plotted states) and RunInfo Telemetry.
- Pointer-drag path: exercised manually and documented in the slice's CDR;
  best-effort automation via dispatched pointer events (HTML5 DnD is not
  used — design D9 chose pointer events, which Playwright can drive, but
  timing-sensitive; the keyboard path is the contract).
- Python client integration tests (separate) cover the non-UI ingest/query
  paths end to end.

## Process note

Codifies the PDR-approved D7/D9/FR-5/FR-6 frontend behavior. Per the
ui-design skill, these stories require explicit approval before the
`/explore` page and RunInfo Telemetry section are implemented; the e2e
suite above is the contract that gets revised first if stories change.
