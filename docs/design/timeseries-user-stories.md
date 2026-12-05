# reData Timeseries UI — User Stories & Flow

Status: In Review (approval required before `/explore` and the RunInfo
Telemetry section are implemented — ui-design workflow, same gate as slice 1)
Date: 2026-12-05
Design source: `docs/design/timeseries-design.md` (PDR-passed; D7 route,
D9 drag+keyboard, Frontend section), refined during story review into a
**three-panel Explore layout with a selection-driven inspector**. Slice-1
stories live in `frontend-user-stories.md`; numbering continues from there.

## Context

Unchanged from the slice-1 stories: reData operators (test engineers, review
teams), desktop web on a trusted network, mouse + keyboard with keyboard
parity as a hard requirement, WCAG 2.2 AA (axe in e2e), Blueprint.js 6,
single-origin deployment. New this slice: dygraphs 2.2.2 for the plot canvas;
plot data arrives via the GraphQL `series` query (server-side downsampling).

**Three-panel refinement (this review):** `/explore` is tree · plot ·
inspector. The right-hand **inspector** is a property sheet for the *current
tree selection*: select a run and it shows that run's metadata + telemetry
summary; select a channel and it shows the channel's details. Selection and
"add to plot" are deliberately **separate verbs** — clicking or arrowing to a
node inspects it, and only an explicit action (drag, `+`, the inspector's
"Add to plot" button, or Enter on a focused channel) plots. This prevents
accidentally stacking series while a user is just reading metadata.

## Flow map (delta on the slice-1 map)

```d2
direction: right

nav: "Navbar (every screen)\nreData · Runs · Explore · Search"

home: "Runs /"
search: "Search /search"
runinfo: "Run Info /run/:id\n+ Telemetry section"

explore: "Explore /explore" {
  tree: "channel tree\nruns → channels (lazy)"
  inspector: "inspector (collapsible)\nproperty sheet for selection"
  plot: "plot (dygraphs)\ndrop target · chips · toolbar"

  tree -> inspector: "select / arrow / Tab\n(inspects only — never plots)"
  tree -> plot: "drag grip · + button ·\nEnter on focused channel"
  inspector -> plot: "Add to plot"
}

nav -> home
nav -> search
nav -> explore

home -> runinfo: "run name link"
search -> runinfo: "result link"
runinfo -> explore: "Explore these channels"
explore.inspector -> runinfo: "Open run page →"
```

**Screen anatomy — Explore (three panels):** channel tree (left, ~300px;
runs → channels lazy-loaded) · plot (center; dygraphs canvas, drop target;
series chips; Reset zoom / Reload at this range) · inspector (right,
collapsible; property sheet for the current selection — run or channel).
Both panel boundaries are **user-resizable splitters** (mouse drag plus a
keyboard path; widths persist across visits).

**Two verbs, deliberately separate:**

- *select / inspect*: click, arrow keys, or Tab-focus a node → inspector
  updates; nothing is plotted.
- *add to plot*: drag the channel's grip onto the plot panel, the node's
  `+` button, the inspector's "Add to plot" button, or Enter/Space on a
  focused channel.

**States:** runs loading/error/empty · tree per-run channels
loading/error/empty · inspector empty (no selection) / run / channel /
loading / error · plot empty / loading / error / no-data-in-range. The
inspector collapses via its toggle and auto-collapses below ~1100px so the
plot reclaims width.

**RunInfo delta:** an "Upload telemetry" button in the run header (beside
Rename / Delete run) opens an **upload dialog** (file + optional time-column
override); the Telemetry section below properties shows the jobs list
(polls every 2s while any job is RECEIVED/INGESTING, stops when settled),
the ingested-channels table, and an "Explore these channels" link back to
`/explore`.

**Mockups** (design-review artifacts, wiremd sketch style): source lives in
`mockups/src/`, rendered HTML in `mockups/rendered/`. Open
[Explore](mockups/rendered/timeseries-explore.html) or
[RunInfo Telemetry](mockups/rendered/timeseries-runinfo-telemetry.html) in a
browser. Re-render after editing a source:
`wiremd mockups/src/<name>.md -o mockups/rendered/<name>.html -s sketch`.

No dead ends: Explore is reachable from the navbar and from RunInfo; the
plot's empty state points at the tree; the inspector's "Open run page" links
to the full RunInfo; RunInfo's Telemetry link lands back on Explore.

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
    by case-insensitive substring (client-side over loaded nodes only — the
    placeholder says so).
  - Given the runs query fails, then an alert-role callout replaces the pane
    (no blank tree).
  - **Selecting** a node (click, arrow-key, or Tab focus) updates the
    inspector (US-8) and does **nothing else** — it never plots (see US-9).
  - The tree is keyboard-navigable (arrow keys per Blueprint TreeView
    semantics); each run/channel node is reachable by Tab.
  - The tree/plot boundary is a **user-resizable splitter**: drag with the
    mouse, or keyboard — the separator is focusable (`role="separator"`,
    arrow keys resize, WCAG 2.2 AA "dragging movements" alternative); tree
    width clamps 200–500px and the chosen width persists across visits.
- **States:** loading (spinner) / error (callout) / empty ("No runs yet.") /
  success (tree).
- **Entry/exit:** navbar "Explore", RunInfo link; exits via inspector actions
  (US-8), plot actions (US-9), or navbar.

### US-8: Inspect the selected run or channel

As a test engineer, I want a right-hand property sheet that follows my tree
selection so that I can read a run's metadata or a channel's details without
navigating away from the plot.

- **Screen(s):** Explore — right inspector panel (collapsible).
- **Acceptance criteria:**
  - Given **no selection**, then the inspector shows a placeholder ("Select a
    run or channel to inspect").
  - Given a **run** node selected, then the panel shows: run name, system
    (or "No system"), created/updated timestamps, a **read-only** properties
    list (name → value), a telemetry summary line (channel count, overall
    time range = min tsMin..max tsMax, and the **latest** ingest status from
    a single `ingestJobs` fetch — *not* polled), and an "Open run page →"
    link to `/run/:id`.
  - Given a **channel** node selected, then the panel shows: channel name +
    unit, its source column (the original Parquet header), row count, time
    range (tsMin..tsMax), the parent run (linked to `/run/:id`), and an
    **"Add to plot"** button.
  - Given the selected channel's series is **already plotted**, then the
    inspector button reads "Plotted" and offers "Remove from plot" instead.
  - Given the inspector is **collapsed** (via its toggle, or automatically
    below ~1100px viewport), then the plot takes the full width and the
    toggle re-opens the panel; selection still updates it while open.
  - The plot/inspector boundary is a **user-resizable splitter** (same
    mouse + keyboard rules and persistence as the tree/plot one, US-7);
    inspector width clamps 240–600px.
  - The panel's controls (link, Add/Remove button, toggle) are keyboard
    reachable (Tab) when the panel is open.
  - Given the selected node's data fails to load, then an alert-role callout
    renders inside the panel (tree and plot unaffected).
- **States:** empty (no selection) / run / channel / loading / error (callout).
- **Entry/exit:** driven by tree selection (US-7); exits via its link/button
  or the collapse toggle.

### US-9: Plot channels by drag — and by keyboard

As a test engineer, I want to add a channel's series to the plot by an
**explicit** action (drag, `+`, the inspector button, or Enter), with a
keyboard-equivalent path, so that plotting is fast with a mouse, works
without one, and never fires by accident while I'm browsing.

- **Screen(s):** Explore — tree nodes / inspector → plot panel.
- **Acceptance criteria:**
  - Given a channel is **selected** (click/arrow/Tab), then only the
    inspector updates — **no series is plotted by selecting** (the accident
    guard this refinement exists for).
  - Given a **pointer drag** from a channel's grip (role=button, accessible
    name "Drag {name} to plot"), when the pointer moves ≥4px, then the cursor
    is grabbing and the plot panel highlights as a drop target; released over
    the panel, the channel's series is fetched (`series` query; range defaults
    to the channel's tsMin..tsMax, buckets default 1200) and plotted;
    released elsewhere, nothing changes.
  - Given the channel node's **`+`** button, or the inspector's **"Add to
    plot"** button, when activated, then the same series is added.
  - Given a **keyboard** user with a channel node focused, then Enter/Space
    adds its series (the keyboard shortcut for `+`) — **parity is a hard
    requirement** (design D9). Every add path is reachable and operable
    without a mouse.
  - Given channels from **different runs**, when both are added, then both
    series plot together (the query accepts channel ids across runs).
  - Given an add succeeds or fails, then a polite live region announces it
    ("Added thrust to plot" / the error message); a failed `series` query
    renders an alert-role callout and plots nothing.
  - Given a range with no samples, then the plot shows its no-data state
    rather than a blank canvas with no explanation.
- **States:** plot empty ("Drag a channel here, or select one and press +") /
  loading (spinner over panel) / error (callout) / success (canvas).
- **Entry/exit:** tree/inspector actions; exits stay on Explore.

### US-10: Manage plotted series and re-query at a zoomed range

As a test engineer, I want to remove series and re-downsample at the range
I'm looking at, so that deep zoom into a huge run stays usable.

- **Screen(s):** Explore — series chips + plot toolbar.
- **Acceptance criteria:**
  - Given plotted series, then a chip per series (name + unit) sits below
    the toolbar, each with a remove button; removing updates the chart, is
    announced politely, and flips the channel's inspector button back to
    "Add to plot".
  - Given dygraphs drag-select zoom, then the chart zooms client-side;
    "Reset zoom" returns to the full queried range.
  - Given "Reload at this range", then the `series` query re-runs with
    from/to = the currently visible x-range and the chart redraws at the new
    resolution (server-side re-downsample — this is what makes 100M-sample
    runs navigable; design FR-6).
  - Given a zoom re-query fails, then the previous chart stays visible and an
    alert-role callout explains the failure.
- **States:** idle / re-querying (toolbar busy, chart kept) / error (callout,
  chart kept).
- **Entry/exit:** Explore; exits via tree changes or navbar.

### US-11: Upload a telemetry file to a run

As a test engineer, I want to attach recorded Parquet files to a run from a
button in its header, so that data recorded outside a live session still
lands in the lakehouse.

- **Screen(s):** Run Info — "Upload telemetry" button in the run header
  (beside Rename / Delete run); the Upload-telemetry dialog; the Telemetry
  section's empty state offers the same dialog.
- **Acceptance criteria:**
  - Given the run header, when "Upload telemetry" is activated, then a
    dialog opens (Blueprint Dialog, slice-1 pattern) with a file input
    (accept `.parquet`, required) and an optional time-column override field
    with a helper explaining the auto-detection default; focus starts on the
    file input.
  - Given no file selected, when Upload is submitted, then native validation
    blocks and focuses the input; the dialog stays open.
  - Given a valid file, when Upload is submitted, then the Upload button
    shows a loading state and the controls disable; on 202 the dialog
    closes and the new job appears in the Telemetry jobs list (US-12).
  - Given a 4xx (not Parquet, oversize, unknown run) or a network/5xx
    failure, then an alert-role callout renders INSIDE the dialog with the
    server's reason (or a generic failure message), the dialog stays open,
    and the selected file is preserved for retry.
  - Given Cancel or Esc while not uploading, then the dialog closes and
    nothing is sent.
  - Given the Telemetry section is empty, then its "No telemetry yet." hint
    includes an Upload-telemetry button that opens the same dialog.
- **States:** dialog idle / uploading (spinner, controls disabled) /
  in-dialog error (callout) / success (close + job appears).
- **Entry/exit:** RunInfo header or the Telemetry empty state; exits stay
  on RunInfo.

### US-12: Watch ingest jobs settle

As a test engineer, I want to see each upload move through the pipeline and
fail loudly when it can't, so that I know when a run's data is actually
queryable.

- **Screen(s):** Run Info — Telemetry section, jobs list.
- **Acceptance criteria:**
  - Given jobs exist, the list shows filename, size, status
    (RECEIVED/INGESTING/COMPLETE/FAILED), and — for failures — the server's
    error text (truncated with a title attr for the full message).
  - While any job is RECEIVED or INGESTING, the list polls
    `ingestJobs(runId)` every 2s; when all jobs are settled, polling stops
    (no idle traffic).
  - Given the run has no jobs, then the Telemetry section shows a dim "No
    telemetry yet." hint with an Upload-telemetry button (US-11's dialog);
    the jobs/channels tables are hidden.
  - A FAILED job's row states that a re-upload of the same file retries it
    (design D8/D11: failed jobs are revived by chunk-id retry; plain file
    uploads are simply re-uploaded).
- **States:** empty (hint) / polling (status badges) / settled / error text
  per failed job.
- **Entry/exit:** RunInfo; upload (US-11) feeds it.

### US-13: Review ingested channels and jump to plotting

As a test engineer, I want the run's ingested-channel table with a one-click
path to plotting them, so that review and exploration connect.

- **Screen(s):** Run Info — Telemetry section, channels table; Explore.
- **Acceptance criteria:**
  - Given completed ingests, a table lists channels: name, unit, row count,
    and time range (tsMin..tsMax, RFC3339-rendered); it refreshes when a job
    completes (piggybacks the US-12 polling stop).
  - Given the run has channels, an "Explore these channels" button links to
    `/explore`; given none, the button is absent.
  - The table region is keyboard-scrollable and labeled (slice-1 table
    convention).
- **States:** empty / loading / error (callout) / success.
- **Entry/exit:** RunInfo ↔ Explore.

## Verification mapping

Playwright suite in `redata-frontend/e2e/` (slice-1 harness), driven by a
committed small fixture Parquet:

- `timeseries.spec.ts`:
  - **US-8 inspector** is the primary automated surface: select a run →
    assert header/properties/telemetry-summary render; select a channel →
    assert its details + "Add to plot"; assert selecting a node does **not**
    add a chip (the accident guard); toggle collapse.
  - **US-9 keyboard path** is the primary automated plot route: focus a
    channel node, press Enter, assert a series chip + canvas series appear;
    assert the node's `+` and the inspector button produce the same result;
    cross-run add asserted via two runs' channels.
  - **US-10** chip remove; "Reload at this range" asserted via a network
    stub capturing the re-queried from/to.
  - **US-11/12/13** RunInfo: open the upload dialog from the header button →
    upload fixture → job completes → channel table; jobs poll-then-stop;
    "Explore these channels" navigates.
  - **US-7/US-8 splitters:** keyboard resize (arrow keys on the focused
    separator) changes the panel width and persists across reload;
    mouse-drag resize exercised best-effort.
  - axe WCAG 2.2 AA scans of `/explore` (idle, tree-open, run-selected,
    channel-selected, plotted, inspector-collapsed) and RunInfo Telemetry.
- Pointer-drag path: exercised manually and documented in the slice's CDR;
  best-effort automation via dispatched pointer events (design D9 chose
  pointer events over HTML5 DnD; timing-sensitive, so the keyboard path is
  the contract).
- Python client integration tests (separate) cover the non-UI ingest/query
  paths end to end.

## Process note

Codifies the PDR-approved D7/D9/FR-5/FR-6 frontend behavior, refined during
story review into the three-panel selection-driven inspector (US-7/8/9) with
the select-vs-add separation. Per the ui-design skill, these stories require
explicit approval before the `/explore` page and RunInfo Telemetry section
are implemented; the e2e suite above is the contract that gets revised first
if stories change.
