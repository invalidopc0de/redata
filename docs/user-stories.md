# reData — User Stories

Status: Baseline 2026-12-05 (merged from the slice-1 and timeseries story docs)
Last updated: 2026-12-07

This is the authoritative user-level record of who wants what and why. The
system-level requirement text lives in [`requirements.md`](requirements.md) —
stories cite the `REQ-…` IDs they derive from; design docs, the test plan
(`docs/test-plan.md`), and reviews cite these IDs instead of restating them.

**ID convention:** every story carries a stable `US-<feature>.<concern>` ID —
the same tag scheme as requirements (`REQ-…`) and acceptance tests
(`TEST-…`): meaningful, stable under add/delete/move, collision-free when
independently-numbered sets merge.

## Context

Shared by every story here (captured during requirements gathering):

- **Users / personas:** reData operators — hardware test engineers and review
  teams. First-party, daily power users of a self-hosted service; they know
  the domain (runs, systems, test metadata, telemetry) and want low-friction
  recording and review of test data. A second persona class arrives with the
  timeseries slice: **mechanical/ops staff** who use the Python reference
  client and never see GraphQL.
- **Target device & platform:** desktop web (self-hosted, internal network).
  Tablets tolerated; no mobile-specific layout work — pages wrap and tables
  scroll rather than reflow.
- **Input modality:** mouse + keyboard (explicit requirement: "keyboard
  optimized"). Keyboard parity is a hard constraint: every action reachable
  and operable without a mouse, visible focus everywhere, Enter/Esc work in
  dialogs and forms.
- **Accessibility target:** WCAG 2.2 AA (automated axe scans in the e2e
  suite; manual keyboard checks in the journey test).
- **Constraints:**
  - Clean, information-dense UI (explicit requirement) — compact tables,
    metadata on one line, no decorative space.
  - shadcn/ui (Radix primitives) as the component system — Mira dense
    style, Sky palette, dark theme, square corners, Phosphor icons
    (explicit choice 2026-12-05; replaces Blueprint.js 6, which replaced
    Mantine): keyboard-first, framework dialogs/tables/forms used for
    their intended purpose.
  - dygraphs 2.2.2 for the plot canvas (timeseries slice); plot data arrives
    via the GraphQL `series` query (server-side downsampling).
  - Evergreen browsers (current Chrome/Edge/Firefox/Safari). No offline
    support, no i18n, no auth (deferred-slice decision), trusted network.
  - Single-origin deployment: the Go server serves UI + API (no CORS).

## Flow maps

### Core flows (slice 1)

```
                    ┌────────────────────────────────────────────────────────────┐
                    │ Navbar (every screen): reData→/  ·  Runs→/  ·  Search→/search │
                    └────────────────────────────────────────────────────────────┘

 [entry /] ──▶ HOME (runs table: name · system · created, newest first)
                 states: loading=Spinner · error=Callout(role=alert) ·
                         empty=NonIdealState+"New Run" · success=table
                 │
                 ├─[New Run]──▶ dialog "New Run"
                 │               name (required, focus first) · system (optional select,
                 │               helper: "Immutable after creation.")
                 │               submit empty → native validation focuses field (draft kept)
                 │               success → dialog closes, list refetches, new row appears
                 │               server error → Callout INSIDE dialog, draft preserved
                 │               Cancel / Esc → close, draft kept in state
                 │
                 └─[run name link]──▶ RUN INFO  /run/:id
                                      states: loading=Spinner ·
                                      unknown/deleted id → NonIdealState "Run not found"
                                      + [All runs] · success=dense header+meta+props
                                      empty properties → dim hint line
                 │
                 ├─[Rename]──▶ dialog (prefilled, required) → save → H1 updates
                 │               error → Callout inside dialog
                 ├─[Delete run]──▶ alertdialog "Delete run"
                 │               focus starts on Cancel (safe action); Delete is
                 │               danger-styled; text warns about cascade + irreversibility
                 │               confirm → run deleted, back to Home · Cancel/Esc → stay
                 ├─[Set property]──▶ inline form (visible labels, name required)
                 │               upsert: existing name updates value in place
                 │               error → page Callout (form is inline, never behind overlay)
                 ├─[Edit property]──▶ dialog (value only) → row updates
                 └─[Delete property]──▶ direct row action (aria-labeled, no confirm —
                                        cheap to re-add, values visible before deleting)

 [/search] ──▶ SEARCH
                 states: loading · error=Callout · no matches=NonIdealState ·
                         success=filtered table + "N of M runs" count line
                 filter input: type=search (Esc clears natively), live client-side
                 substring match (server-side search is a later roadmap item)
```

No dead ends: every screen has navbar navigation + (RunInfo) an explicit back
link; browser Back works on every screen (real routes).

### Timeseries delta

```d2
direction: right

nav: "Navbar (every screen)"
home: "Runs /"
search: "Search /search"
runinfo: "Run Info /run/:id"

explore: "Explore /explore" {
  tree: "Channel tree (runs, lazy channels)"
  inspector: "Inspector (collapsible, follows selection)"
  plot: "Plot (dygraphs, chips, toolbar)"

  tree -> inspector: "select / arrow / Tab (inspects, never plots)"
  tree -> plot: "drag grip, + button, or Enter on channel"
  inspector -> plot: "Add to plot"
}

nav -> home
nav -> search
nav -> explore

home -> runinfo: "run name link"
search -> runinfo: "result link"
runinfo -> explore: "Explore these channels"
explore -> runinfo: "Open run page (inspector link)"
```

**Screen anatomy — Explore (three panels):** channel tree (left, ~300px;
runs → channels lazy-loaded) · plot (center; dygraphs canvas, drop target;
series chips; Reset zoom / Reload at this range) · inspector (right,
collapsible; property sheet for the current selection — run or channel).
Both panel boundaries are **user-resizable splitters** (mouse drag plus a
keyboard path; widths persist across visits).

**Three-panel refinement (story review):** the right-hand **inspector** is a
property sheet for the *current tree selection*: select a run and it shows
that run's metadata + telemetry summary; select a channel and it shows the
channel's details. Selection and "add to plot" are deliberately **separate
verbs** — clicking or arrowing to a node inspects it, and only an explicit
action (drag, `+`, the inspector's "Add to plot" button, or Enter on a
focused channel) plots. This prevents accidentally stacking series while a
user is just reading metadata.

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
`design/timeseries-ingest/mockups/src/`, rendered HTML in
`design/timeseries-ingest/mockups/rendered/`. Open
[Explore](design/timeseries-ingest/mockups/rendered/timeseries-explore.html)
or [RunInfo Telemetry](design/timeseries-ingest/mockups/rendered/timeseries-runinfo-telemetry.html)
in a browser. Re-render after editing a source (run from `docs/design/`):
`wiremd timeseries-ingest/mockups/src/<name>.md -o timeseries-ingest/mockups/rendered/<name>.html -s sketch`.

No dead ends: Explore is reachable from the navbar and from RunInfo; the
plot's empty state points at the tree; the inspector's "Open run page" links
to the full RunInfo; RunInfo's Telemetry link lands back on Explore.

## Stories — run management & properties (slice 1: implemented & verified)

### US-runs.browse: See recent runs at a glance

As a test engineer, I want the home page to list recent runs so that I can
jump to the campaign I'm reviewing without remembering URLs.

- **Priority:** 1 (must ship)
- **Screen(s):** Home (`/`).
- **Acceptance criteria:**
  - Given runs exist, when Home loads, then a table shows name, system (or
    "—"), and created time, newest first, each name linking to `/run/:id`.
  - Given no runs exist, then an empty state offers a "New Run" action.
  - Given the API fails, then an alert-role error callout is shown (no blank
    page, no silent failure).
  - The table region is keyboard-scrollable (`role="region"`, `tabIndex=0`)
    and labeled.
- **States:** empty / loading (spinner) / error (callout) / success (table).
- **Entry/exit:** app entry; exits via row links, New Run dialog, navbar.
- **Derived requirements:** REQ-runs.list, REQ-frontend.wired
- **Status:** superseded by US-runb.* (the run browser replaces the home list, 2026-12-10); was implemented & verified — CDR 2026-12-05 (review records under `docs/design/`)

### US-runs.create: Register a new run

As a test engineer, I want to create a run (optionally attached to a system)
so that its data has a home.

- **Priority:** 1 (must ship)
- **Screen(s):** Home → "New Run" dialog.
- **Acceptance criteria:**
  - Given the dialog is open, when I submit a non-empty name, then it closes,
    the list refetches, and the run appears.
  - Given an empty name, when I submit, then native validation blocks the
    submit, shows its bubble, and focuses the field — the draft is preserved.
  - Given a server error, then a callout renders inside the dialog and the
    draft (name/system) is preserved.
  - Keyboard: focus starts on the name field; Enter submits; Esc/Cancel
    closes without creating; the system select shows the helper "Immutable
    after creation." (feedforward for the immutability constraint).
- **States:** loading (button spinner) / error (in-dialog callout) /
  success (close + refresh).
- **Entry/exit:** Home button; exits to updated Home list.
- **Derived requirements:** REQ-runs.create, REQ-systems.minimal, REQ-frontend.wired
- **Status:** implemented & verified — CDR 2026-12-05 (review records under `docs/design/`)

### US-runs.inspect: Inspect a run and its properties

As a test engineer, I want one dense view of a run's metadata and its
key/value properties so that I can review what was recorded for a test.

- **Priority:** 1 (must ship)
- **Screen(s):** Run Info (`/run/:id`, deep-linkable).
- **Acceptance criteria:**
  - Given a valid id, when the page loads, then it shows the run name (H1),
    system (or "No system"), created/updated timestamps, and the properties
    table ordered by name.
  - Given an unknown or deleted id, then a "Run not found" state with an
    "All runs" action is shown (not a blank/error page).
  - Given zero properties, then a dim hint line ("No properties yet.") is
    shown above the Set-property form.
  - The page is reachable by direct URL / hard refresh (SPA fallback) and
    Back returns to the previous screen.
- **States:** loading / not-found / error (callout) / success / empty-props.
- **Entry/exit:** Home links, Search results, deep links; exits via navbar,
  back link, or run mutations.
- **Derived requirements:** REQ-runs.list, REQ-frontend.wired
- **Status:** superseded by US-runb.inspect (the browser's detail pane lifts this view whole, 2026-12-10); was implemented & verified — CDR 2026-12-05 (review records under `docs/design/`)

### US-props.manage: Record and maintain run properties

As a test engineer, I want to set, correct, and remove run key/value
properties so that run metadata stays accurate.

- **Priority:** 1 (must ship)
- **Screen(s):** Run Info — inline Set-property form; Edit-property dialog;
  per-row delete action.
- **Acceptance criteria:**
  - Given a new name, when I submit the form, then a property row appears.
  - Given an existing name, when I submit again, then its value updates
    in place (single row; upsert — the form states this behavior in plain
    language: "Setting an existing name updates its value.").
  - Given the name field is empty, when I submit, then native validation
    blocks and focuses it.
  - Given Edit on a row, then a dialog opens with the current value; saving
    updates only the value; the dialog title names the property.
  - Given Delete on a row, then the row is removed immediately (cheap,
    visible data; no confirm forcing function needed — contrast with run
    deletion).
  - Errors never lose entered input; callouts announce via `role="alert"`.
- **States:** loading (button spinners) / error (callout) / success (table
  refresh).
- **Entry/exit:** Run Info; exits stay on Run Info (refetched in place).
- **Derived requirements:** REQ-props.manage, REQ-frontend.wired
- **Status:** implemented & verified — CDR 2026-12-05 (review records under `docs/design/`)

### US-runs.modify: Rename and delete runs

As a test engineer, I want to correct a run's name and delete mistakes
behind a confirmation so that destructive actions are intentional.

- **Priority:** 1 (must ship)
- **Screen(s):** Run Info — Rename dialog; Delete-run alertdialog.
- **Acceptance criteria:**
  - Given Rename, then a dialog opens with the current name prefilled and
    focused; saving updates the H1 and the list.
  - Given Delete run, then an alertdialog opens whose first-focused control
    is Cancel (the safe action); the Delete button is danger-styled; the body
    states the cascade ("and all of its properties") and irreversibility.
  - Given confirm, then the run is gone and navigation returns to Home; the
    run no longer appears in lists.
  - Given Cancel/Esc, then nothing changes.
  - Given a server error in either dialog, then the error callout renders
    inside that dialog (never hidden behind the overlay) and the dialog
    stays open.
- **States:** loading / in-dialog error / success.
- **Entry/exit:** Run Info actions; delete exits to Home; rename stays.
- **Derived requirements:** REQ-runs.rename, REQ-runs.delete, REQ-frontend.wired
- **Status:** implemented & verified — CDR 2026-12-05 (review records under `docs/design/`)

### US-runs.search: Find runs by name

As a test engineer, I want to filter runs by name so that I can find a
campaign from a partial name.

- **Priority:** 1 (must ship)
- **Screen(s):** Search (`/search`).
- **Acceptance criteria:**
  - Given runs exist, when I type in the filter, then the table narrows to
    case-insensitive name substrings and a count line shows
    "N of M runs" (noting the 500-run server cap when hit).
  - Given no matches, then a "No matching runs" empty state is shown.
  - The filter is a `type="search"` input (Esc clears natively) with an
    accessible name; results are real links to Run Info.
  - Initial `?q=` URL parameter seeds the filter.
- **States:** loading / error / empty / success.
- **Entry/exit:** navbar; exits via result links.
- **Derived requirements:** REQ-runs.list, REQ-frontend.wired
- **Status:** implemented & verified — CDR 2026-12-05 (review records under `docs/design/`)

## Stories — timeseries ingest & visualization (slice 2: implemented & CDR-approved)

Backend (ingest pipeline, upload endpoint, GraphQL surface, Trino/Iceberg/
SeaweedFS path) and the frontend (`/explore`, RunInfo Telemetry) are
implemented and live-verified; the stories below codify the PDR-approved
design, were implemented after the story-approval gate opened 2026-12-05,
and passed the CDR on 2026-12-06. Design proposal + review records live
under `docs/design/` (timeseries-ingest).

### US-ts.browse-channels: Browse a run's telemetry channels

As a test engineer, I want a tree of runs and their telemetry channels so
that I can see what data exists before plotting it.

- **Priority:** 1 (must ship)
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
    inspector (US-ts.inspect) and does **nothing else** — it never plots
    (see US-ts.plot).
  - The tree is keyboard-navigable (arrow keys per the WAI-ARIA tree
    view pattern); each run/channel node is reachable by Tab.
  - The tree/plot boundary is a **user-resizable splitter**: drag with the
    mouse, or keyboard — the separator is focusable (`role="separator"`,
    arrow keys resize, WCAG 2.2 AA "dragging movements" alternative); tree
    width clamps 200–500px and the chosen width persists across visits.
- **States:** loading (spinner) / error (callout) / empty ("No runs yet.") /
  success (tree).
- **Entry/exit:** navbar "Explore", RunInfo link; exits via inspector actions
  (US-ts.inspect), plot actions (US-ts.plot), or navbar.
- **Derived requirements:** REQ-ts.browse-channels, REQ-ts.channel-metadata, REQ-ts.explore-page
- **Status:** implemented & verified — CDR 2026-12-06 (review records under `docs/design/`)

### US-ts.inspect: Inspect the selected run or channel

As a test engineer, I want a right-hand property sheet that follows my tree
selection so that I can read a run's metadata or a channel's details without
navigating away from the plot.

- **Priority:** 1 (must ship)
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
    mouse + keyboard rules and persistence as the tree/plot one,
    US-ts.browse-channels); inspector width clamps 240–600px.
  - The panel's controls (link, Add/Remove button, toggle) are keyboard
    reachable (Tab) when the panel is open.
  - Given the selected node's data fails to load, then an alert-role callout
    renders inside the panel (tree and plot unaffected).
- **States:** empty (no selection) / run / channel / loading / error (callout).
- **Entry/exit:** driven by tree selection (US-ts.browse-channels); exits via
  its link/button or the collapse toggle.
- **Derived requirements:** REQ-ts.explore-page, REQ-ts.channel-metadata
- **Status:** implemented & verified — CDR 2026-12-06 (review records under `docs/design/`)

### US-ts.plot: Plot channels by drag — and by keyboard

As a test engineer, I want to add a channel's series to the plot by an
**explicit** action (drag, Enter on a focused channel, or the inspector
button), with a keyboard-equivalent path, so that plotting is fast with a
mouse, works without one, and never fires by accident while I'm browsing.

- **Priority:** 1 (must ship)
- **Screen(s):** Explore — tree nodes / inspector → plot panel.
- **Acceptance criteria:**
  - Given a channel is **selected** (click/arrow/Tab), then only the
    inspector updates — **no series is plotted by selecting** (the accident
    guard this refinement exists for).
  - Given a **pointer drag** from a channel's grip (role=button, accessible
    name "Drag {name} to plot"), when the pointer moves ≥4px, then the cursor
    is grabbing and the plot panel highlights as a drop target; released over
    the panel, a drop on empty space starts a row and a drop on an existing
    row merges into it (REQ-ts.row-create / REQ-ts.row-merge), and the
    channel's series is fetched (`series` query; range defaults to the
    plotted set's bounds, buckets default 1200 before the first measurement);
    released elsewhere, nothing changes.
  - Given the inspector's **"Add to plot"** button, when activated, then the
    same series is added — in its own row.
  - Given a **keyboard** user with a channel node focused, then Enter/Space
    adds its series — **parity is a hard requirement** (design decision D9).
    Every add path is reachable and operable without a mouse.
  - Given channels from **different runs**, when both are added, then both
    series plot together (the query accepts channel ids across runs).
  - Given an add succeeds or fails, then a polite live region announces it
    ("Added thrust to plot" / the error message); a failed add commits no
    row and leaves the stack unchanged.
  - Given a range with no samples, then the plot shows its no-data state
    rather than a blank canvas with no explanation.
  - Given the window is resized, then the plot reflows to the new viewport
    (canvas and axes redraw at the container's size) at any zoom level —
    round-6 defect fix (Mark, 2026-12-06: "the plot view isn't responsive
    to window resizes").
- **States:** stack empty ("Drag a channel here, or focus one in the tree
  and press Enter — each drop starts a row.") / loading (per-row spinners) /
  error (per-row callout with retry) / success (the row stack).
- **Entry/exit:** tree/inspector actions; exits stay on Explore.
- **Derived requirements:** REQ-ts.plot-query, REQ-ts.explore-page
- **Status:** implemented & verified — CDR 2026-12-06 (review records under `docs/design/`)

### US-ts.series: Manage plotted series and re-query at a zoomed range

As a test engineer, I want to remove series and re-downsample at the range
I'm looking at, so that deep zoom into a huge run stays usable.

- **Priority:** 1 (must ship)
- **Screen(s):** Explore — series chips + plot toolbar.
- **Acceptance criteria:**
  - Given plotted series, then a chip per series (name + unit) sits below
    the toolbar, each with a remove button; removing updates the chart, is
    announced politely, and flips the channel's inspector button back to
    "Add to plot".
  - Given a drag-select or wheel zoom, then the chart zooms client-side and
    the settled gesture re-queries the visible range when the pixels deserve
    a different bucket width (never finer than the sample interval can fill —
    a saturated plot burns no query) or the window escapes the queried range
    (zoom-out past the displayed data always escapes, so a deep zoom-in can
    never trap) — the previous chart stays visible until the new one
    lands and then replaces it IN PLACE (the canvas survives the commit —
    detail fills in rather than the chart redrawing); "Reset zoom"
    returns to the full-run overview (the union of the plotted
    channels' time bounds).
  - Given "Reload at this range", then the `series` query re-runs with
    from/to = the currently visible x-range and the chart redraws at the new
    resolution (server-side re-downsample — this is what makes 100M-sample
    runs navigable; REQ-ts.plot-query); the button stays as the explicit
    override of the automatic settle re-query.
  - Given a zoom re-query fails, then the previous chart stays visible and an
    alert-role callout explains the failure.
- **States:** idle / re-querying (toolbar busy, chart kept) / error (callout,
  chart kept).
- **Entry/exit:** Explore; exits via tree changes or navbar.
- **Derived requirements:** REQ-ts.plot-query, REQ-scale.100m, REQ-ts.explore-page
- **Status:** implemented & verified — CDR 2026-12-06 (review records under `docs/design/`); zoom contract amended by map-zoom A1 (2026-12-09) + field-report round (2026-12-09: zoom-out escape, density floor) + in-place series swap (2026-12-09) + envelope-converged dots (2026-12-09)

### US-ts.upload: Upload a telemetry file to a run

As a test engineer, I want to attach recorded Parquet files to a run from a
button in its header, so that data recorded outside a live session still
lands in the lakehouse.

- **Priority:** 1 (must ship)
- **Screen(s):** Run Info — "Upload telemetry" button in the run header
  (beside Rename / Delete run); the Upload-telemetry dialog; the Telemetry
  section's empty state offers the same dialog.
- **Acceptance criteria:**
  - Given the run header, when "Upload telemetry" is activated, then a
    dialog opens (shadcn Dialog, slice-1 pattern) with a file input
    (accept `.parquet`, required) and an optional time-column override field
    with a helper explaining the auto-detection default; focus starts on the
    file input.
  - Given no file selected, when Upload is submitted, then native validation
    blocks and focuses the input; the dialog stays open.
  - Given a valid file, when Upload is submitted, then the Upload button
    shows a loading state and the controls disable; on 202 the dialog
    closes and the new job appears in the Telemetry jobs list (US-ts.jobs).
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
- **Derived requirements:** REQ-ts.ingest-paths, REQ-api.upload, REQ-ts.idempotent-chunk, REQ-ts.runinfo-telemetry
- **Status:** implemented & verified — CDR 2026-12-06 (TEST-ts.runinfo-telemetry,
  TEST-ts.ingest.paths; review records under `docs/design/`)

### US-ts.jobs: Watch ingest jobs settle

As a test engineer, I want to see each upload move through the pipeline and
fail loudly when it can't, so that I know when a run's data is actually
queryable.

- **Priority:** 1 (must ship)
- **Screen(s):** Run Info — Telemetry section, jobs list.
- **Acceptance criteria:**
  - Given jobs exist, the list shows filename, size, status
    (RECEIVED/INGESTING/COMPLETE/FAILED), and — for failures — the server's
    error text (truncated with a title attr for the full message).
  - While any job is RECEIVED or INGESTING, the list polls
    `ingestJobs(runId)` every 2s; when all jobs are settled, polling stops
    (no idle traffic).
  - Given the run has no jobs, then the Telemetry section shows a dim "No
    telemetry yet." hint with an Upload-telemetry button (US-ts.upload's
    dialog); the jobs/channels tables are hidden.
  - A FAILED job's row states that a re-upload of the same file retries it
    (design decisions D8/D11: failed jobs are revived by chunk-id retry;
    plain file uploads are simply re-uploaded).
- **States:** empty (hint) / polling (status badges) / settled / error text
  per failed job.
- **Entry/exit:** RunInfo; upload (US-ts.upload) feeds it.
- **Derived requirements:** REQ-ts.async-job, REQ-ts.runinfo-telemetry
- **Status:** implemented & verified — CDR 2026-12-06 (review records under `docs/design/`)

### US-ts.channels: Review ingested channels and jump to plotting

As a test engineer, I want the run's ingested-channel table with a one-click
path to plotting them, so that review and exploration connect.

- **Priority:** 1 (must ship)
- **Screen(s):** Run Info — Telemetry section, channels table; Explore.
- **Acceptance criteria:**
  - Given completed ingests, a table lists channels: name, unit, row count,
    and time range (tsMin..tsMax, RFC3339-rendered); it refreshes when a job
    completes (piggybacks the US-ts.jobs polling stop).
  - Given the run has channels, an "Explore these channels" button links to
    `/explore`; given none, the button is absent.
  - The table region is keyboard-scrollable and labeled (slice-1 table
    convention).
- **States:** empty / loading / error (callout) / success.
- **Entry/exit:** RunInfo ↔ Explore.
- **Derived requirements:** REQ-ts.channel-metadata, REQ-ts.runinfo-telemetry
- **Status:** implemented & verified — CDR 2026-12-06 (review records under `docs/design/`)

## Stories — plot snapshots (planned; design in progress)

The plot-link slice (REQ-ts.plot-link, revised in the 2026-12-06 scope round
and PDR round 1): capture the current plot's **definition** (channels + range
+ buckets, with frozen labels) as a server-side snapshot referenced by a
short code; opening the link re-queries the same data and renders the plot as
captured. The URL stays plain while working (snapshot-only model — Mark,
2026-12-06); plot state is never encoded directly into it, and Postgres holds
metadata only (PDR round 1: "enough metadata to requery the same data").

Motivating workflows (Mark, PDR round 1, 2026-12-06):

1. **Design-review deck** — an engineer builds a PowerPoint design review: a
   screenshot pasted onto the slide (a screenshot/export feature is flagged as
   a future candidate, unscheduled) **plus the snapshot URL**, so people
   reviewing the presentation later can find the live plot.
2. **Quick flag** — someone reviewing data finds something strange and takes
   a snapshot to send over a Slack/Teams message **real quick**: one-click
   capture with the link ready to paste. The point of sharing the *link* over
   a screenshot: the receiver gets the data set up exactly like the sender's,
   **and is free to explore from there**.

PDR round 2 (Mark, 2026-12-06) set the receiving end: a snapshot **opens in
the Explore workspace** — "the purpose of the snapshot is to setup the data
the same as the original user, but the receiving user should be free to
explore the data themselves… The snapshots become more of a way to 'reset' or
create a baseline for exploring data." The URL is a shareable **baseline**,
not a read-only artifact.

Design proposal lives under `docs/design/plot-link/`; checks are planned (not
runnable yet) in `docs/test-plan.md`.

### US-ts.snapshot: Capture the plot you are looking at — one click

As a test engineer, I want to capture my current plot with a single click and
get a short link ready to paste, so that I can drop it into a design-review
slide or a Slack message in seconds.

- **Priority:** 1 (must ship)
- **Screen(s):** Explore — plot toolbar ("Snapshot" button).
- **Acceptance criteria:**
  - Given one or more channels are plotted and the plot is **settled** (the
    last operation succeeded — the toolbar's busy/disabled rule), the
    "Snapshot" button is enabled; given nothing is plotted or an operation is
    in flight, it is disabled.
  - Given a click on the enabled button, then the capture runs (button busy;
    one-plot-operation-at-a-time extends to capture) with **no dialog and no
    fields** — the server freezes the plot definition (channels with resolved
    labels, the queried range, bucket count, and — when the user has zoomed —
    the visible zoom window as timestamps) under a short code; the lakehouse
    is not queried at capture time.
  - **Capture changes nothing about the current view**: no navigation, no
    re-query, no redraw, no zoom or reset-zoom change — the user stays
    exactly where they are (Mark, 2026-12-06: "it should not modify the
    user's current view"), and may capture again as often as they like —
    each click mints a new snapshot and copies its link ("create and copy
    the snapshot as many times as they'd like from the current page").
  - Given the user has zoomed into a window (dygraphs drag-zoom), then the
    snapshot stores the queried range AND the zoom window's timestamps — the
    user's zoom and Reset-zoom behavior stay untouched, and a recipient's
    graph opens zoomed to the same times (Mark, 2026-12-06: "store the zoom
    timestamps so that the same graph is zoomed into the same times when the
    user shares the snapshot"). Given no zoom, the zoom fields are absent.
  - Given capture succeeds, then the snapshot URL is copied to the clipboard
    (best-effort), a polite live-region announcement fires ("Snapshot
    created — link copied"), and a small **popover** appears near the
    button confirming it with a **Copy link** row as the clipboard-refused
    fallback (click-away/Escape dismiss). No navigation and no view change:
    the address bar keeps showing the user's current page and the plot is
    untouched.
  - Given a server error (unknown channel id, over the channel cap, backend
    failure), an alert-role callout renders on the plot pane with the
    announcement; nothing is stored; the plot and URL are unchanged; the same
    click retries.
  - Given the session was opened from a snapshot baseline
    (US-ts.snapshot-explore), capture creates a **new** snapshot of the
    current state under a new code — the baseline itself is never modified.
  - A snapshot is **fully immutable** — channels, range, buckets, and zoom
    window can never be modified, and there is no name to edit (naming
    removed by direction, 2026-12-06: "once a user start editing it, it's
    not even the same snapshot anyway").
  - Keyboard parity is a hard constraint (inherited): the button is
    Tab-reachable and Enter/Space operable (WCAG 2.2 AA).
- **States:** idle / capturing (busy, disabled) / error (plot-pane callout) /
  success (copied + announced + popover; the view is unchanged).
- **Entry/exit:** Explore toolbar; the user stays on the current page
  (recipients reach the snapshot via US-ts.snapshot-explore).
- **Derived requirements:** REQ-ts.plot-link, REQ-api.graphql-snapshots,
  REQ-db.migration-snapshots
- **Status:** implemented & verified — CDR 2026-12-06 (six review rounds;
  round-5 zoom redesign + round-6 naming removal directed by Mark during
  playtesting; review records under `docs/design/plot-link/`)

### US-ts.snapshot-explore: Open a shared snapshot as an exploration baseline

As a reviewer — or the engineer who captured it — I want opening a snapshot
link to set up Explore with the same data as the original user, so that I can
explore from a known baseline instead of rebuilding the plot (the whole point
of sharing the link over a screenshot).

- **Priority:** 1 (must ship)
- **Screen(s):** Explore (`/explore/snapshot/:code`) — the ordinary
  three-panel workspace in snapshot-seed mode.
- **Acceptance criteria:**
  - Given a valid code, when Explore mounts it fetches the frozen definition
    and seeds the plot — channels with **labels as captured** (renames after
    capture do not leak in), the queried range, the captured buckets — through
    the normal load-and-commit path, and — when the snapshot captured one —
    applies the frozen zoom window as the **initial viewport**: the recipient's
    graph opens zoomed to the same times the sender was looking at, and Reset
    zoom returns to the queried range (parity with the capturing user). Then
    it renders like **any self-built session** — chips, canvas series,
    caption — with **no snapshot-specific chrome**: the recipient view is
    indistinguishable from one they built themselves (Mark, 2026-12-06:
    "it's actually fine if it's indistinguishible from the one they built
    themselves… It's more like a 'hey look at this!'"); the URL in the
    address bar is the only provenance.
  - The seeded session is **fully live**: the recipient adds/removes
    channels, zooms, and re-queries freely — all local; no edit ever writes
    back to the snapshot.
  - Given the data changed since capture (re-ingest, appends), the plot
    reflects the lakehouse at open time — the snapshot cites the query, it is
    not an archive (PDR round 1's accepted trade).
  - Given a captured channel's run has been deleted, the plot pane shows the
    server's message as a loud callout and the workspace remains normally
    usable — the baseline never loads as if it had.
  - Given an unknown or malformed code, a "Snapshot not found — exploring
    live data" callout is shown and the session is a normal Explore — never
    a dead end.
  - Given Capture from this (possibly modified) session, then a **new**
    snapshot is created under a new code (US-ts.snapshot) — the baseline is
    untouched; the new link is copied to the clipboard (the user stays on
    the current page — capture is non-mutating).
  - Refreshing the URL re-seeds from the code (the URL is the durable
    artifact); the `?run=` hint applies to the bare `/explore` route only.
  - Screen readers: callouts use the alert/alertdialog roles as
    established; the capture popover is keyboard-dismissable; axe scans
    cover snapshot mode + the not-found notice.
- **States:** seeding (loading) / baseline live / not-found notice /
  series-error callout (the workspace stays usable in the last two).
- **Entry/exit:** shared links (slides, Slack/Teams, browser); exits via
  tree/inspector/toolbar/navbar as Explore does.
- **Derived requirements:** REQ-ts.plot-link
- **Status:** implemented & verified — CDR 2026-12-06 (renamed from
  US-ts.snapshot-view in round 2, D4 revision; recipient view chrome-free
  per round-6 direction; review records under `docs/design/plot-link/`)

### US-ts.runinfo-explore: Jump from a run to its channels in Explore

As a test engineer, I want RunInfo's "Explore these channels" link to open
Explore with that run expanded, so that the path from run review to plotting
is one click with the run's context intact.

- **Priority:** 1 (must ship)
- **Screen(s):** Run Info — Telemetry section link; Explore — tree.
- **Acceptance criteria:**
  - Given the run has channels, the link opens `/explore?run=<runId>`; Explore
    auto-expands that run in the tree (channels lazy-load as usual,
    US-ts.browse-channels) and **nothing is auto-plotted** — plotting stays a
    deliberate action (US-ts.plot's select-vs-add separation).
  - Given the run id is unknown or deleted, Explore loads normally and ignores
    the parameter (no error state for the tree).
  - The parameter is an entry hint only: it does not live-sync with tree state
    (the snapshot-only URL model — plot state never rides in the address bar)
    and survives a refresh.
- **States:** default / auto-expanded run.
- **Entry/exit:** RunInfo Telemetry → Explore; exits as Explore does.
- **Derived requirements:** REQ-ts.explore-deeplink
- **Status:** implemented & verified — CDR 2026-12-06 (review records under
  `docs/design/plot-link/`)

## Stories — Python client & message dedup (approved — PDR 2026-12-07; implementation starting)

These stories cover the Python reference client (`redata`, `clients/python`) —
the phase-2 foundation that is both the **recorder** (live telemetry push from
stands/rigs over flaky connectivity) and the **analysis driver / phase-3 tool**
(a GraphQL-hiding query API for the mechanical/ops persona in Context). v1 is
**sync-only**; the scope round (Mark, 2026-12-07) settled the wait-for-job
helper, DataFrame ingest, and the assumptions recorded against
`REQ-ts.python-client` (in-memory buffer + blocking backpressure, no disk
spool; sessions bind to an existing run; single time axis; plot-snapshot
helpers out of v1; batch push included). PDR round 1 (Mark, 2026-12-07)
added **message-level dedup**: redundant uploaders (umbilical vs RF) receive
at different rates and chunk differently, so the dedup unit is the source's
*message*, not the chunk — US-ts.redundant-upload is the server-side
guarantee, and the client stories carry `msg_id` through.

### US-ts.redundant-upload: Record the same telemetry through multiple paths without duplicates

As a test operator running redundant recorders (e.g. the same IMU data
stream delivered over an umbilical path and an RF path), I want reData to
store each source message exactly once — identified by the per-stream message
id my recorder assigns, scoped by logical-stream label so distinct streams'
independent counters (a flight computer's IMU data vs its GPS stream) never
suppress each other — so that redundant uploaders never duplicate a run's
data, even when they receive at different rates and their uploads chunk
differently.

- **Priority:** 1 (must ship)
- **Interface:** server ingest pipeline + the upload contract (any uploader may
  carry the reserved `msg_id` column in its Parquet); the Python client
  surfaces it (US-ts.client-push).
- **Acceptance criteria:**
  - Given two uploads to the same run containing overlapping
    `(stream_id, msg_id)` pairs with different chunk boundaries (e.g. the
    same logical stream over umbilical and RF, sharing one stream label),
    when both jobs settle, then each pair appears exactly once in the run's
    data (first writer wins within a stream) and each job reports how many
    rows it deduplicated.
  - Given the same `msg_id` under different `stream_id`s (a flight
    computer's IMU data stream and its GPS stream each counting from 1),
    then both messages ingest — uniqueness is per logical stream, not
    run-wide.
  - Given rows without a `msg_id` (NULL), then they are always ingested and
    never deduplicated.
  - Given a single upload carrying the same non-NULL `(stream_id, msg_id)`
    pair twice, then the job fails with a verbatim error naming the duplicate
    keys (a source-contract violation — fail loud, never guess).
  - Given a file carrying `msg_id` without `stream_id`, or rows with non-NULL
    `msg_id` and NULL `stream_id`, then the job fails with a verbatim error
    naming the contract violation (the single implicit stream uses `''`).
  - Given two uploads to the same run ingesting concurrently, then jobs are
    serialized per run: no duplicates and no conflict-failed jobs in normal
    operation (cross-run parallelism unchanged).
  - Given a run table created before this feature, then a `msg_id`-carrying
    upload adopts the column automatically (no manual migration).
  - Given an upload without any `msg_id` column, then the ingest path is
    unchanged legacy behavior (plain append).
- **States:** (job-level) ingesting / settled with a dedup count / failed
  (verbatim error).
- **Derived requirements:** REQ-ts.message-dedup, REQ-ts.idempotent-chunk
  (composition: chunk_id = job-level retry, msg_id = row-level redundancy)
- **Status:** approved (PDR 2026-12-07; implementation starting on `feature/python-client`)

### US-stream.hierarchy: Browse a vehicle's telemetry by stream

As a test engineer reviewing a flight or test-vehicle campaign's data, I want
reData to model a run the way the vehicle produced it — a set of **logical data
streams** (a flight computer's IMU data, its GPS, motor control, health), each
stream carrying its own channels — and to browse them as a **run → stream →
channel** hierarchy, so I can view the vehicle's telemetry the way it was
recorded and drill from the whole vehicle down to one stream's channels.

- **Priority:** 2 (should ship)
- **Interface:** server ingest pipeline + GraphQL (stream as a first-class
  entity); the Explore channel tree; any uploader — the stream label is already
  carried as the reserved `stream_id` column (US-ts.redundant-upload).
- **Acceptance criteria:**
  - Given a run ingesting several **disjoint** streams (e.g. 50 streams × 20
    channels = 1000 channels), when all jobs settle, then every stream's
    channels are present in the one run's data and each channel belongs to
    exactly one stream.
  - Given a stream's upload carrying channels the run's table does not yet
    have, when the job settles, then those channels are **added** to the run's
    table (additive evolution) without disturbing other streams' channels, and
    each stream's channels carry correct row counts.
  - Given the Explore page for a multi-stream run, when the channel tree is
    expanded, then it shows the **full qualified-path hierarchy** — run → path
    segments (each stream's label and each channel's name split on `.`, shared
    prefixes merged, the declared stream boundary marked) → channel —
    lazy-loaded, keeping the keyboard/ARIA tree model; selecting a stream's
    channels still plots them.
  - Given two channels that would form the same **fully qualified name** (e.g.
    `fc1` + `gps1.altitude` vs `fc1.gps1` + `altitude`), when ingested, then the
    run rejects the duplicate — the fully qualified name (`<stream>.<channel>`)
    is the unique channel identity.
  - Given a plain upload (no stream label), when the job settles, then its
    channels land in the run's **implicit** stream (the run-wide `''` stream).
  - Given a single upload carrying two distinct stream labels, when the job is
    processed, then it fails with a verbatim error (one chunk is one stream's
    aligned group) — fail loud, never guess.
  - Given a channel whose type drifts between uploads of the same stream, when
    the job is processed, then it fails with the server's verbatim
    `SchemaMismatch` (evolution is additive, never a retype).
  - Given channels ingested before this feature, then they belong to the run's
    implicit stream (no re-hiving).
- **States:** (tree) run / qualified-path levels / channel; (job) unchanged.
- **Derived requirements:** REQ-stream.model (realized by this slice),
  REQ-stream.time-domains (compat constraint honored — multiple timestamps stay
  unblocked, not implemented here)
- **Status:** implemented & verified — CDR 2026-12-08 (review records under `docs/design/stream-hierarchy/`)

### US-ts.client-push: Push live telemetry from a test stand

As a test-stand engineer, I want to push live telemetry samples to a run from
my DAQ code — buffered, flushed, and retried automatically — so that data
lands in the lakehouse exactly once across intermittent stand/launch-site
connectivity, without me managing chunk ids, Parquet, or GraphQL.

- **Priority:** 1 (must ship)
- **Interface:** `redata` (sync). `client.session(run, stream=...)` returns a
  `Session` (the `stream` label, default `''`, stamps `stream_id`; one session
  = one logical stream — e.g. `fc1.imu_data`, not a transport path); `with
  session:` buffers `session.push(timestamp, {channel: value}, msg_id=None)`
  (plus a batch form) and flushes the remainder on close. The server holds no
  session state — `session_id` groups one source's flushes.
- **Acceptance criteria:**
  - Given an open session on a run, when `push(t, values)` is called, then the
    sample is buffered client-side (no per-sample network call).
  - Given the buffer crosses a flush threshold (≥ `flush_rows` rows, default
    1,000,000, or ≥ `flush_interval` seconds, default 30) or the session
    closes, then a snappy Parquet chunk is uploaded carrying a **fixed
    client-minted `chunk_id`** cut with the chunk (REQ-ts.idempotent-chunk).
  - Given a transient network failure, when the chunk is retried, then the same
    `chunk_id` is reused and the server returns the existing job (200) without
    duplicating data; retries use exponential backoff with jitter.
  - Given the endpoint is unreachable past the bounded buffer
    (`max_buffer_rows`), when `push` is called, then it **blocks with a
    warning** rather than dropping samples — HITL correctness over liveness;
    data never evaporates silently.
  - Given the run's Iceberg schema is fixed by its first chunk, when a later
    push uses a different channel set or an incompatible type, then the ingest
    job fails with the server's verbatim error and the client raises
    `SchemaMismatch`.
  - Given a source-provided message id, when `push` is called with
    `msg_id=…`, then the id is stringified client-side, rides as the reserved
    `msg_id` Parquet column stamped with the session's `stream` label as
    `stream_id`, and the server dedups by `(stream_id, msg_id)` across
    redundant uploaders (US-ts.redundant-upload).
  - The v1 surface is **sync** (httpx sync client); there is no async API.
- **States:** buffering / flushing / blocked (backpressure warning) / retrying
  / closed (remainder flushed).
- **Derived requirements:** REQ-ts.python-client, REQ-ts.message-dedup,
  REQ-ts.idempotent-chunk,
  REQ-ts.ingest-paths (client-library path)
- **Status:** approved (PDR 2026-12-07; implementation starting on `feature/python-client`)

### US-ts.client-upload: Upload a recorded file or DataFrame to a run

As a test engineer, I want to upload a recorded Parquet file or a pandas
DataFrame to a run from a script — and know when it is queryable — so that
previously recorded data lands without the browser UI and I can analyze it
immediately.

- **Priority:** 1 (must ship)
- **Interface:** `redata` (sync). `client.upload_file(run, path)` and
  `client.upload_dataframe(run, df)` both return an ingest-job handle with
  `wait(timeout)` and status.
- **Acceptance criteria:**
  - Given a wide Parquet path, when `upload_file(run, path)` is called, then
    the file is POSTed to the run's REST upload endpoint (REQ-api.upload) and
    a job handle is returned.
  - Given a wide DataFrame (timestamp column + numeric columns), when
    `upload_dataframe(run, df)` is called, then the client converts it through
    the same Parquet writer and uploads it (pandas via the optional extra).
  - Given a job handle, when `wait(timeout)` is called, then the client polls
    `ingestJob(id)` until the job is COMPLETE or FAILED (or the timeout
    elapses) and returns the settled job.
  - Given a FAILED job, then `wait()` surfaces the server's verbatim error (so
    the caller knows why — e.g. a schema mismatch).
  - Given a 4xx (not Parquet, oversize, unknown run) or a network/5xx failure,
    then the client raises with the server's reason (or a generic failure),
    matching the REST contract's 400/404/413/502 semantics.
- **States:** uploading / waiting (polling) / settled (COMPLETE) / failed
  (error surfaced).
- **Derived requirements:** REQ-ts.python-client, REQ-api.upload,
  REQ-ts.async-job
- **Status:** approved (PDR 2026-12-07; implementation starting on `feature/python-client`)

### US-ts.client-query: Query runs, channels, and series without GraphQL

As a mechanical/ops analyst, I want to query runs, a run's channels, and
downsampled series from Python — with sane defaults and optional pandas output
— so that I can review and analyze test data in notebooks and scripts without
ever writing a GraphQL query.

- **Priority:** 1 (must ship)
- **Interface:** `redata` (sync). `client.runs()`, `client.create_run(name)`,
  `client.run(name_or_id)`, `run.channels()`,
  `client.series(channel(s), from_, to, buckets)`.
- **Acceptance criteria:**
  - Given a client, when `runs()` is called, then the run list is returned —
    GraphQL is fully hidden behind the call.
  - Given a run, when `run.channels()` is called, then its ingested channels
    (name, unit, row count, time range) are returned.
  - Given channel id(s), when `series(...)` is called without an explicit
    range, then the client applies sane defaults (auto range from the
    channel's ts_min/ts_max; buckets clamped per the server rule, default
    1200).
  - Given a `series` result, then each channel maps to a `Series` with
    `.timestamps` and `.values` (the dense grid; `None` for empty buckets).
  - Given the pandas extra installed, when `.to_pandas()` is called on a
    series result, then a wide `DataFrame(ts, <channel>…)` is returned.
  - Given an unknown run or channel, then the client raises a clear error
    rather than returning a silent empty.
- **States:** querying / result / error (a call is synchronous; no persistent
  session state).
- **Derived requirements:** REQ-ts.python-client, REQ-ts.plot-query,
  REQ-ts.channel-metadata, REQ-ts.browse-channels
- **Status:** approved (PDR 2026-12-07; implementation starting on `feature/python-client`)

## Verification mapping

**Slice 1 (in place):** every acceptance criterion above maps to the
Playwright suite in `redata-frontend/e2e/` (journey test drives
US-runs.create → US-runs.inspect → US-props.manage → US-runs.modify through
the UI with accessible queries, entering via US-runs.browse; search +
not-found tests drive US-runs.search and the US-runs.inspect error path; axe
scans cover the WCAG target; console-error watchers cover silent failures).
Run with `bun run test:e2e` against a running instance (see
`docs/site/docs/development.md`).

**Timeseries (implemented — contract built and green):** Playwright
suite in `redata-frontend/e2e/` (slice-1 harness), driven by committed
fixture Parquets (`e2e/fixtures/`, generators in `generators/`), plus a
Vitest + Testing Library unit layer (`bun run test:unit`) that catches
logic/markup-class defects earlier — a complement to, not a replacement for,
the browser contract:

- `timeseries.spec.ts`:
  - **US-ts.inspect** is the primary automated surface: select a run →
    assert header/properties/telemetry-summary render; select a channel →
    assert its details + "Add to plot"; assert selecting a node does **not**
    add a chip (the accident guard); toggle collapse.
  - **US-ts.plot keyboard path** is the primary automated plot route: focus a
    channel node, press Enter, assert a series chip + canvas series appear;
    assert the node's `+` and the inspector button produce the same result;
    cross-run add asserted via two runs' channels.
  - **US-ts.series**: chip remove; the zoom re-query asserted via request
    capture of the re-queried from/to (the spec parses the GraphQL POST
    bodies of every `series` query) — the settle auto re-query (the deeper
    path on a fast channel), the saturation suppression on a 1 Hz fixture,
    the zoom-out escape path, the explicit
    "Reload at this range" override, and the full-run "Reset zoom" each
    pinned.
  - **US-ts.upload / US-ts.jobs / US-ts.channels** (RunInfo): open the
    upload dialog from the header button → upload fixture → job completes →
    channel table; jobs poll-then-stop; "Explore these channels" navigates.
  - **US-ts.browse-channels / US-ts.inspect splitters:** keyboard resize
    (arrow keys on the focused separator) changes the panel width and
    persists across reload; mouse-drag resize exercised best-effort.
  - axe WCAG 2.2 AA scans of `/explore` (idle, tree-open, run-selected,
    channel-selected, plotted, inspector-collapsed) and RunInfo Telemetry.
- Pointer-drag path: automated in `timeseries.spec.ts` through Playwright's
  real mouse pipeline (drag grip → ≥4px → plot panel; asserts the drop-target
  highlight and the chip on drop). The keyboard path remains the hard
  contract (design decision D9 chose pointer events over HTML5 DnD); the
  drop-elsewhere negative case is not asserted — the select-never-plots
  accident guard covers the accidental-add class.
- Python client integration tests cover the non-UI ingest/query paths end
  to end (US-ts.client-push / US-ts.client-upload / US-ts.client-query;
  client not yet written — REQ-ts.python-client).

Backend paths are verified by `scripts/smoke_timeseries.py`
(stdlib-only live e2e against the compose stack — upload → job COMPLETE →
channels → exact bucket averages → gap nulls → chunk-id dedup → error
paths) and the Go suites; checks and procedures live in `docs/test-plan.md`.
Outcomes are frozen in the slice CDR, not recorded here.

**Plot-link (implemented):** US-ts.snapshot / US-ts.snapshot-explore /
US-ts.runinfo-explore checks are in `docs/test-plan.md` (Go
store/resolver/handler tests, smoke round-trip incl. the deleted-source loud
failure, e2e baseline round-trip + freedom/branch checks + axe); frozen
evidence in `docs/design/plot-link/cdr.md` (2026-12-06).

**Python client (planned):** US-ts.client-push / US-ts.client-upload /
US-ts.client-query checks are *planned* in `docs/test-plan.md` (pytest: unit
with mocked HTTP + integration against the live stack, env-gated) — session
flush thresholds, fixed-`chunk_id` retry dedup, blocking backpressure,
`SchemaMismatch`, `upload_file`/`upload_dataframe` → job settle, `wait()`,
and the query API + pandas extra; US-ts.redundant-upload adds the
server-side dedup checks (overlapping differently-chunked uploads → each
message once with counts reported; concurrent same-run uploads serialized;
intra-chunk duplicates fail the job loudly; NULL rows always ingested;
legacy no-msg_id path unchanged); none can run until the slice is implemented.

## Process notes

- The slice-1 stories codified the PDR-approved REQ-frontend.wired behavior
  plus the two explicit UI requirements added at CDR time (component
  system, keyboard-optimized dense UI). Per the ui-design skill's
  integration clause, their approval was carried by the CDR gate; the
  slice is implemented, CDR-passed (2026-12-05), and verified. The
  component system moved again on 2026-12-05 — Blueprint.js → shadcn/ui
  (Mira/Sky/dark/square, Phosphor icons) per user decision ("cleaner",
  timed before the /explore build); recorded as deviation 15 in
  `design/run-management/design.md`. The e2e contract is unchanged and
  green on the new stack (dev + production paths).
- The timeseries stories codify the PDR-approved design decisions D7/D9 and
  REQ-ts.browse-channels / REQ-ts.plot-query behavior, refined during story
  review into the three-panel selection-driven inspector
  (US-ts.browse-channels / US-ts.inspect / US-ts.plot) with the select-vs-add
  separation. Per the ui-design skill, these stories required **explicit
  approval before implementation** — the gate was opened 2026-12-05 ("go
  ahead with the implementation"). The slice is implemented and verified
  (Vitest unit layer + Playwright e2e, dev and production paths); the CDR
  passed 2026-12-06 (approved; verification addendum frozen in the slice
  record).

## Stories — plot resolution (slice: plot-resolution — implemented)

### US-ts.plot-resolution: See high-rate telemetry faithfully at any zoom and window size

As a test engineer reviewing high-rate telemetry (vibration, acoustic, strain),
I want the plot to downsample to the resolution its pixels can actually show —
and to show the true amplitude envelope of fast signals instead of an averaged
flat line — so that what I see never misrepresents the stored data, at any
zoom level or window size.

- **Priority:** 1 (must ship)
- **Interface:** the `series` GraphQL query (bucket semantics + additive
  envelope fields); the Explore plot (dygraphs); snapshot capture/replay
  (stored bucket count unchanged).
- **Acceptance criteria:**
  - Given a plotted high-rate channel (e.g. 5000 Hz vibration) over a window
    whose buckets span many samples, when the query returns, then every bucket
    carries the min, avg, and max of the samples it covers, and the plot draws
    the min–max span as an envelope — a fast oscillating channel shows its true
    amplitude band, never a flat line.
  - Given a bucket whose min and max CONVERGED — a single distinct value, no
    spread to envelope — then it draws a data point even when the grid step is
    coarser than the channel's average sample interval: the regime where
    individual points are visible and no bounds frame them must never lose
    its dots (irregularly sampled and ms-fused data converges long before the
    average-interval gate fires).
  - Given any live plot query, when it runs, then the bucket count is derived
    from the plot's rendered pixel width (one bucket per pixel column — two
    drawn points per column, the min/max envelope), not a fixed constant, and
    bucket width never goes below the stored time precision (1 ms).
  - Given plotted channels with a known sample interval, when a live query
    runs, then the bucket count is additionally capped at the sample density
    — floor(span ÷ finest sample interval, min 1) — so no bucket is ever
    requested finer than the samples can fill: traces never fragment into
    disconnected dots at deep zoom, and a saturated plot burns no queries on
    zoom-ins that cannot add resolution (the settle deadband compares the
    floored width).
  - Given a sub-second window re-queried at its pixel resolution — the
    settled zoom's automatic re-query, or "Reload at this range" — then the
    plot resolves data below the old 1-second floor, down to the 1 ms storage
    precision.
  - Given a snapshot capture, then it stores the bucket count in effect at
    capture unchanged (immutability preserved); opening a snapshot replays that
    stored count, while live (non-seed) queries on the recipient's window
    derive their own pixel-based counts.
  - Given a client that does not know the envelope fields (the Python client's
    `series`), then it keeps working unchanged — `values` remains the per-
    bucket average; the envelope is additive wire data.
  - Given an empty bucket (no samples in the range), then min/avg/max are all
    null for that bucket (existing gap semantics unchanged).
- **States:** unchanged from US-ts.series (idle / re-querying / error).
- **Entry/exit:** Explore; exits via tree changes or navbar.
- **Derived requirements:** REQ-ts.plot-resolution
- **Status:** implemented (CDR passed 2026-12-09; verified on `feature/plot-resolution`, merged to `develop`; map-zoom amendment A1, 2026-12-09 — settled zooms auto re-query; field-report round, 2026-12-09 — density floor + full-run lens ceiling)

## Stories — row plot (slice: row-plot — approved)

The main plot becomes a **row stack**, in the spirit of Surfer's lanes or the
QuestaSim Wave window (from memory, unverified): drag a channel from the tree
and it lands in its own **row** (lane); drag onto an existing row to add it to
that row's group; every row shares one time cursor and one zoom lens, so
signals compare at the same instant. A per-row **expand** control focuses one
row at full plot height — today's-view detail — with the other rows collapsing
to header strips. The row model carries a kind discriminator so enum (text),
log, and digital-bus rows — and eventually FPGA simulation data — can join
later without rework. Slice 1 is numeric rows only, session-only (no snapshot
or schema change); the row stack replaces the overlaid multi-channel plot
(Mark, direction round 2026-12-09).

Flow map (screens and states; the data flow lives in
`docs/design/row-plot/design.md`):

```d2
direction: right

explore: Explore page {
  tree: Channel tree {
    drag: drag channel row
    keys: Enter on focused channel
  }
  stack: Row stack {
    empty: empty state (drop hint)
    row: row (numeric lane) {
      loading: per-row loading (traces stay)
      error: per-row error (retry)
      loaded: loaded (traces + legend)
    }
    focus: focus mode (one row full height, others collapsed strips)
  }
  inspector: Inspector
}

explore.tree.drag -> explore.stack.row: create row / merge into row
explore.tree.keys -> explore.stack.row: create row
explore.stack.row.loaded -> explore.stack.focus: expand control
explore.stack.focus -> explore.stack.row.loaded: expand control (restore)
explore.stack.row.loaded -> explore.stack.row.loaded: hover = shared cursor + legend values; settled zoom/pan = shared lens re-query
```

### US-ts.row-create: Every channel lands in its own lane

As a test engineer reviewing telemetry, I want dragging a channel from the
tree onto the plot area to create a **row** (lane) containing it — with the
same keyboard path as today's add actions — so that each signal gets its own
time-aligned lane, the way a waveform viewer lays them out, instead of being
squeezed onto one shared y-axis.

- **Priority:** 1 (must ship)
- **Interface:** the Explore plot area (row stack); the channel tree's drag
  and keyboard add actions; the `series` GraphQL query unchanged.
- **Acceptance criteria:**
  - Given an empty plot area, when a channel row is dragged and dropped onto
    it, then a new row appears containing that channel, drawn as a trace on a
    y-axis auto-fit to the row's channels, with a legend naming the channel
    and its unit.
  - Given a channel row focused in the tree, pressing Enter creates the
    same row — no pointer required. The tree's trailing ✓/＋ widget is
    removed with this slice (design amendment A2): the add paths are the
    drag, Enter, and the inspector's Add button.
  - Given a channel already plotted, dragging it onto empty plot space moves
    it into a new row: a channel lives in exactly one row.
  - Given a row, its controls remove the row (and its channels) from the plot
    with no dead ends (parity with today's chip removal, including the
    confirm pattern where a loss is involved).
  - Given a channel drag in flight over the plot area, the stack previews the
    drop target: the row under the pointer keeps its highlight, and a drop
    onto empty space shows a placeholder footprint where the new row will
    land (CDR feedback, 2026-12-09).
  - Given a snapshot replay or RunInfo deep link, the captured channels seed
    preserving the snapshot's captured row grouping; a payload carrying no
    grouping (captured before row layouts persisted) seeds them as a single
    row. The payload's rows field is a server-side addition scheduled as a
    follow-on slice (CDR feedback, 2026-12-09).
  - Given the stack, its state set is complete: stack-level empty (drop
    hint), per-row loading (previous traces stay until new ones land),
    per-row error with a retry that never kills the rest of the stack.
- **States:** stack empty; row loading / error / loaded.
- **Entry/exit:** Explore; exits via tree changes, navbar, or snapshot /
  RunInfo deep links.
- **Derived requirements:** REQ-ts.row-create, REQ-ts.row-query
- **Status:** implemented (CDR passed 2026-12-10; review records under `docs/design/row-plot/`)

### US-ts.row-merge: Related signals share a lane

As a test engineer, I want to drag a channel onto an existing row to add it
to that row's group, so that related signals compare on one auto-scaled axis
while the rest of the stack stays out of the way.

- **Priority:** 1 (must ship)
- **Interface:** the row stack's drop surfaces; the `series` query unchanged.
- **Acceptance criteria:**
  - Given an existing row, when a channel is dropped onto it (legend column
    or plot area — the whole row is the drop surface, matching today's row
    drag semantics), then the channel joins that row's traces and legend and
    the row's y-scale refits to include it.
  - Given a row already holding the series query's channel cap (20), a
    further add is rejected with a visible reason naming the cap — a row never
    silently loses a channel.
- **States:** unchanged from US-ts.row-create.
- **Entry/exit:** within Explore.
- **Derived requirements:** REQ-ts.row-merge
- **Status:** implemented (CDR passed 2026-12-10; review records under `docs/design/row-plot/`)

### US-ts.row-cursor: One instant across every lane

As a test engineer, I want one shared zoom lens across all rows, and a
cursor that reads the hovered row at the pointer's exact time while every
other row shows a second, distinctly colored cursor snapped down to its own
data, so that I can see what every channel was doing at a given instant and
the whole stack re-queries to the visible range together.

- **Priority:** 1 (must ship)
- **Interface:** the row stack; the `series` query (one per row, shared
  range); the legend values read from the returned buckets.
- **Acceptance criteria:**
  - Given any row, when the pointer hovers, then that row's crosshair tracks
    the pointer's own time, every other row draws a second cursor in a
    distinct color snapped down in time to its latest data point at or before
    the pointer time, and each row's legend shows its channels' value at
    that row's cursor time (null where the bucket is empty).
  - Given any row, when a zoom or pan gesture settles, then every row
    re-queries at the shared visible window under the existing settle /
    deadband rules — a row that cannot resolve a finer window burns no query
    — and the previous traces stay on screen until the new ones land (in-place
    swap, per row).
  - Given the stack, the time axis renders once at the bottom of the stack
    for the shared lens; each row keeps its own auto-scaled y-axis.
- **States:** per-row loading during a shared re-query.
- **Entry/exit:** within Explore.
- **Derived requirements:** REQ-ts.row-cursor, REQ-ts.row-query
- **Status:** implemented (CDR passed 2026-12-10; review records under `docs/design/row-plot/`)

### US-ts.row-expand: Focus one group at full height

As a test engineer, I want a button on a row that expands it to the full plot
area — the other rows collapsing to thin header strips — and the same button
restores the stack, so that I can examine one group at today's level of
detail and return to the comparison view.

- **Priority:** 1 (must ship)
- **Interface:** the row stack; focus mode is a layout state, not a new view.
- **Acceptance criteria:**
  - Given a stack of at least two rows, when the expand control on row R is
    activated, then R fills the plot area and every other row collapses to a
    header strip (name, channel count, its own expand control); the control's
    state is announced to assistive tech (expanded/collapsed).
  - Given the expanded row, activating its control again — or any collapsed
    strip's control — restores the stack.
  - Given focus mode, cursor and zoom semantics are unchanged: the shared
    cursor still spans the stack's lens; collapsed strips draw no traces.
- **States:** stack vs focus; otherwise unchanged.
- **Entry/exit:** within Explore.
- **Derived requirements:** REQ-ts.row-expand
- **Status:** implemented (CDR passed 2026-12-10; review records under `docs/design/row-plot/`)

### US-ts.row-arrange: The stack lays out and orders itself

As a test engineer, I want rows to keep a readable minimum height — the
stack scrolling as a list when it outgrows the plot area — and to reorder
rows by dragging them, so that a long stack stays legible and the lanes sit
in the order that matches my analysis.

- **Priority:** 2 (should ship)
- **Interface:** the row stack's layout; the legend column as the reorder
  drag surface.
- **Acceptance criteria:**
  - Given the stack, each row holds at least its kind's minimum height
    (numeric: 180 px) and rows share the available height when the stack is
    short; a stack taller than the plot area scrolls as a list — no row is
    ever crushed below its minimum.
  - Given a stack of at least two rows, when a row's legend column is
    dragged onto another row and released, then the dragged row takes the
    target's slot — an upper-half drop inserts above the target, a
    lower-half drop below — with an insertion line marking the drop during
    the drag.
  - Given a plain press (under the 4 px drag threshold) or a press on a
    row's buttons, no reorder happens — the row's controls keep their
    native clicks.
  - Given focus mode, reordering is disabled (the expanded row fills the
    area; the strips are labels).
- **States:** stack filling vs scrolling; reorder drag in flight.
- **Entry/exit:** within Explore.
- **Derived requirements:** REQ-ts.row-arrange
- **Status:** implemented (CDR passed 2026-12-10; review records under `docs/design/row-plot/`)

### US-ts.row-types: The stack grows new row kinds

As a maintainer — and as an engineer who will eventually plot FPGA simulation
data — I want the row model to carry a row-kind discriminator with numeric as
the only implemented kind, so that enum (text), log, and digital-bus row
types can be added later without reworking the stack or existing rows.

- **Priority:** 2 (should ship)
- **Interface:** the client row model and the stack's row renderer dispatch.
- **Acceptance criteria:**
  - Given the row model, each row carries a `kind`; the stack renders rows
    through a kind-dispatched renderer; slice 1 ships `numeric` only.
  - Given a future kind, the numeric path and existing rows are untouched
    (design-level contract, verified by inspection at review).
- **States:** n/a.
- **Entry/exit:** n/a.
- **Derived requirements:** REQ-ts.row-types
- **Status:** implemented (CDR passed 2026-12-10; review records under `docs/design/row-plot/`)

### US-ts.row-view: Fold rows and channels to compare what matters

As an engineer comparing many channels, I want to fold individual channels
and whole rows out of the view without losing them, so that the signals I'm
comparing fill the space and the ones I'm not stay one click away.

- **Priority:** 2 (should ship)
- **Screen(s):** Explore row stack (legends + row controls).
- **Acceptance criteria:**
  - Given a row with several channels, when a legend entry's toggle folds a
    channel, then its trace leaves the plot, the row's y-axis refits to the
    visible channels, the entry dims with its value hidden, and the header
    counts "N of M channels" with an expand-all control.
  - Given a folded channel, when the row is queried or captured, then the
    channel stays in the query and in the capture — folding is view state.
  - Given a row, when its fold control is pressed, then just that row
    collapses to a header strip; the other rows absorb its share; the strip
    restores, stays drag-reorderable, and a channel dropped onto it restores
    the row.
  - Given a manually folded row, when another row is focused and focus is
    exited, then the folded row returns as a strip — the fold survives focus
    cycles independently.
  - The row's controls order fold, focus, close; the focus glyph is
    full-screen-style; the × closes and nothing else.
- **States:** expanded / folded (per channel and per row) / focus mode.
- **Entry/exit:** row legends and controls; no dedicated surface.
- **Derived requirements:** REQ-ts.row-view
- **Status:** implemented (CDR passed 2026-12-10; review records under `docs/design/row-plot/`)

## Stories — annotations (slice: annotations — proposed)

Tags anchored at specific points in a run's timeline — each with a name and
user-configurable key/value metadata (Mark, chat 2026-12-09: "essentially
tags at specific data point in a run, with a name and some user-configurable
key/value metadata associated with them"). Annotations are the data-review
workflow's marking object: phase 1 engineers flag events by hand while
reviewing; phase 2 analysis jobs record their results back as annotations
(three-phase model, `~/mark-kb` data-review-phases note). This slice starts
what the plot-link scope round deferred. Stated assumptions the scope round
confirms or corrects: tags are server-persisted and shared (not session-only,
unlike row layouts); the anchor is a point at the run's storage time
precision (spans and channel association stay possible as additive schema
evolution); metadata is free-form ordered string key/value; creation happens
from the plot at an anchor time; tags render as markers plus a browsable
list; any user manages any tag (no auth model); the Python client's tag
methods are a fast-follow behind the GraphQL contract; snapshots do not embed
tags.

Flow map (screens and states; the data flow lives in
`docs/design/annotations/design.md` once the scope round closes):

```d2
direction: right

engineer: Test engineer {
  explore: Explore (row stack)
  tags: Tag list
}
server: reData server {
  gql: GraphQL surface
  pg: Postgres (annotations table)
}
pipeline: Analysis pipeline (phase 2 seam) {
  client: Python client (fast-follow)
}

engineer.explore -> server.gql: place tag at an anchor time (name + metadata)
engineer.tags -> server.gql: edit / delete
server.gql -> server.pg: persist run-scoped tags
engineer.explore: markers at anchor times; jump-to from the list
pipeline.client -> server.gql: create / read tags
```

### US-ann.place: Tag the moment that mattered

As a test engineer reviewing a run, I want to place a named tag at a point in
the run's timeline — with whatever key/value notes I need — so that the
events I care about stay marked where I'll look for them, and the marking
survives my session.

- **Priority:** 1 (must ship)
- **Interface:** the plot (placement gesture at an anchor time + a composer
  for name and metadata); the `annotations` GraphQL surface.
- **Acceptance criteria:**
  - Given a run with data, when I mark a point in its timeline, then a tag
    exists anchored to that run at that time, carrying the name I gave and
    the key/value metadata I configured — the keys are mine to choose.
  - Given a tag, its anchor is the run's data time (storage precision), not
    a screen position or a session: it persists and is visible to anyone who
    opens the run.
  - Given an invalid placement (empty name, unknown run), the tag is
    rejected with a visible reason and nothing persists.
- **States:** composing (name + metadata) / placed / rejected.
- **Entry/exit:** from Explore's plot; exits stay in place (the tag appears).
- **Derived requirements:** REQ-ann.model, REQ-ann.create
- **Status:** proposed (scope round pending)

### US-ann.view: See the flags when I look at the data

As a test engineer, I want tags visible at their anchor times on the plot and
browsable as a list, so that I can scan a run for flagged moments, read what
they say, and jump to any of them.

- **Priority:** 1 (must ship)
- **Interface:** the plot (markers at anchor times); the tag list; the
  `annotations` GraphQL surface.
- **Acceptance criteria:**
  - Given a run with tags, when its data is plotted, then each tag appears
    as a marker at its anchor time, carrying its name.
  - Given the tag list for a run, I see each tag's name and metadata and can
    select one to bring its anchor into view (the plot moves to its time).
  - Given a run without tags, the list is quiet and the plot unmarked — no
    empty-state dead ends.
- **States:** no tags / tags present.
- **Entry/exit:** Explore (markers), the list surface (browse); exits stay.
- **Derived requirements:** REQ-ann.view
- **Status:** proposed (scope round pending)

### US-ann.manage: Keep the flags honest

As a test engineer, I want to edit a tag's name and metadata or delete a tag,
so that annotations stay true as my understanding of the run evolves.

- **Priority:** 1 (must ship)
- **Interface:** the tag list / composer; the `annotations` GraphQL surface.
- **Acceptance criteria:**
  - Given a tag, I can change its name and its key/value metadata; the
    change is visible to every viewer of the run.
  - Given a tag, I can delete it — confirmed, because the deletion is
    permanent (the codebase's confirm pattern for losses) — and it leaves the
    plot and the list.
  - Given no auth model (REQ-security.no-auth), any user manages any tag;
    there is no ownership or permission layer to design around.
- **States:** editing / deleted.
- **Entry/exit:** the list surface; exits stay.
- **Derived requirements:** REQ-ann.manage
- **Status:** proposed (scope round pending)

### US-ann.record: Results recorded as annotations (the phase-2 seam)

As an analysis-pipeline engineer, I want to create and read tags through the
same public API the UI uses, so that automated review results get recorded
along with the run without a private path.

- **Priority:** 2 (should ship) — the GraphQL contract is slice 1; the
  Python client's tag methods are a fast-follow.
- **Interface:** the `annotations` GraphQL surface; the Python client
  (fast-follow).
- **Acceptance criteria:**
  - Given the GraphQL surface, tags are created, read, updated, and deleted
    through public operations — the UI rides the same contract, no private
    write path exists.
  - Given the Python client (fast-follow), an analysis job records its
    results as tags on the run it analysed.
- **States:** n/a.
- **Entry/exit:** n/a.
- **Derived requirements:** REQ-ann.api
- **Status:** proposed (scope round pending)

## Stories — run browser (slice: run-browser — proposed; design in `docs/design/run-browser/`)

### US-runb.find: Find a recent run fast

As an engineer, I want to narrow 1000s of runs across 50+ systems by
search, date, system group, and properties so that I find the flight or
HITL run I need in one glance instead of the list → details → back loop.

- **Priority:** 1 (must ship)
- **Screen(s):** the run browser's discovery pane (left, `/`).
- **Acceptance criteria:**
  - Given runs exist, when the engineer types in search, then the tree,
    counts, and detail update live; search matches run names, system
    names, and property values (try "V42").
  - Given date quick-ranges (all / 7d / 30d), when one is picked, then
    only runs created in that window show.
  - Property facets are DEFERRED (amendment A3, 2026-12-10): the
    cross-filtered facet wall is removed from the pane; property
    filtering stays reachable through search and through saved-view
    chips in the active-filter bar. The facet journey (click a value,
    every other count cross-filters) returns with the re-add slice.
  - Given the fetch cap truncates the filtered set, then the pane says
    so ("showing first N — narrow to see more"), never silently.
  - Given no runs match, then an empty state offers Clear filters.
- **States:** empty / loading / truncated / filtered-to-nothing / success.
- **Entry/exit:** app entry; exits via tree selection, saved views, the
  detail pane's Explore jump.
- **Derived requirements:** REQ-runb.discover, REQ-runb.browse
- **Status:** approved (PDR passed 2026-12-09)

### US-runb.tree: Browse by system group

As an engineer, I want the systems organized in a group tree (locations,
types) with runs under them by date, so that I can browse the world's
structure instead of remembering run names.

- **Priority:** 1 (must ship)
- **Screen(s):** the discovery pane's tree section.
- **Acceptance criteria:**
  - Given the seeded group tree, when the browser loads, then groups
    render with subtree run counts; groups and systems expand/collapse;
    a system's runs group by day (Today / Yesterday / date).
  - Given a system expands, then its runs lazy-load (the query fetches
    per expansion at scale — no full-tree dump).
  - Given a system expands, then its runs render nested one tier
    deeper: visible per-tier indent, no expand caret on run leaves,
    and aria-level tracking the true tier (amendment A4's hierarchy
    fix — the tree must never render as one flat list).
  - Given a run is clicked, then it selects (accent highlight) and the
    detail pane fills; the selection syncs to the URL.
  - Given the recent-runs smart list (top 5 by created, respecting
    active filters), when a recent is clicked, then it selects like a
    tree run.
- **States:** collapsed / expanded / loading (per system) / empty group.
- **Entry/exit:** discovery pane; exits via selection or filters.
- **Derived requirements:** REQ-runb.groups, REQ-runb.browse, REQ-runb.deeplink
- **Status:** approved (PDR passed 2026-12-09)

### US-runb.inspect: Inspect a run in place

As an engineer, I want the run's details beside the tree — properties,
telemetry summary, the Explore jump, and how the run connects to others —
so that I never leave the browse flow to answer "what is this run?"

- **Priority:** 1 (must ship)
- **Screen(s):** the browser's detail pane (right).
- **Acceptance criteria:**
  - Given a selected run, then the pane shows its system/group crumb,
    name, created time, the properties table, the telemetry
    summary (streams, channels, size, jobs), and the Explore-channels
    jump + run deep link — RunInfo's content lifted whole.
  - The "Found via" provenance block is REMOVED (amendment A4,
    2026-12-10 — Mark: not needed): the shared-property association
    and the review-document citation count go with it; property
    discovery stays in search and saved views.
  - Given no run is selected, then the pane invites selection.
- **States:** placeholder / loading / success / run-deleted (loud).
- **Entry/exit:** detail pane; exits via Explore jump or deep link.
- **Derived requirements:** REQ-runb.browse, REQ-runb.discover
- **Status:** approved (PDR passed 2026-12-09)

### US-runb.saved-views: Save and share discovery views

As an engineer, I want to name the filter combinations I use repeatedly
("HITL — this month", "Vehicle V42") and share them, so that recurring
discovery is one click.

- **Priority:** 2 (should ship)
- **Screen(s):** the discovery pane's saved-view chips.
- **Acceptance criteria:**
  - Given active filters, when the engineer saves the view with a name,
    then it persists (localStorage v1) and appears as a chip.
  - Given a saved-view chip, when clicked, then the filter combo
    applies; clicking the active chip clears it.
  - Given a view's URL, when opened, then the filters reconstruct from
    the URL (views are shareable; URL state is the source of truth).
  - Given preset views (code-defined), then they render alongside saved
    ones.
- **States:** none saved / saved / applied / modified-since-saved.
- **Entry/exit:** discovery pane.
- **Derived requirements:** REQ-runb.saved-views
- **Status:** approved (PDR passed 2026-12-09)

## Stories — auth + per-user state

### US-auth.login

As an engineer I want to sign in with the org identity provider so the
run data is only reachable by people who are entitled to see it.

- **Flow:** the wall redirects to the login page; login hands off to
  Keycloak (authorization code + PKCE); the callback establishes a
  server session and returns to the page that was asked for.
- **ACs:**
  - Given no session, when any app route is requested, then the UI
    redirects to login and the API answers 401.
  - Given a successful login, when the callback lands, then the
    original route resumes (the wall remembers the target).
  - Given a logout, when confirmed, then the session row is revoked
    and the next request hits the wall.
- **Derived requirements:** REQ-auth.identity, REQ-auth.wall,
  REQ-auth.session
- **Status:** proposed (PDR held)

### US-auth.token

As an automation author (e2e suite, python client, recorder script) I
want a long-lived per-user token so scripts authenticate without a
browser.

- **ACs:**
  - Given a signed-in user, when a token is issued from the account
    menu, then it is shown once and stored hashed server-side.
  - Given a bearer token, when a GraphQL request carries it, then the
    request is authorized as that user with full user access (no
    scopes in v1).
  - Given a revoked token, when it is presented, then the request 401s.
  - Given the python client with a token, when a call 401s, then the
    client raises an auth error naming the cause.
- **Derived requirements:** REQ-auth.api-tokens
- **Status:** proposed (PDR held)

### US-auth.roles

As an admin I want roles per system or group so write access follows
ownership; as an editor I want to write the systems I own without
touching anyone else's runs.

- **ACs:**
  - Given a group-tier role, when a system sits in its subtree, then
    the role inherits to that system.
  - Given a per-system role, when it differs from the inherited one,
    then the per-system role wins for that system.
  - Given an editor on system A, when they write to a run of system B,
    then the write is rejected and the surface says why.
  - Given an admin, when they open the Roles panel, then every group
    and system row offers a role dropdown and group rows show the
    inherited state.
  - Given a non-admin, when they browse, then the Roles panel is
    absent.
- **Derived requirements:** REQ-auth.roles (amends REQ-ann.manage)
- **Status:** proposed (PDR held)

### US-auth.user-state

As a returning user I want my favorites, saved views, and hidden
presets to follow me to any browser, stored server-side.

- **ACs:**
  - Given a signed-in user with favorites, when they open re:Data on
    another machine, then the Favorites section and chips are there.
  - Given the cutover, when an old browser's localStorage holds state,
    then it is ignored (fresh start; no import path).
  - Given two users, when one favorites a system, then the other's
    tree is unchanged.
- **Derived requirements:** REQ-auth.user-state
- **Status:** proposed (PDR held)

## Stories — reviews

### US-review.board

As an engineer mid-program I want a live board of running reviews so I
can see which flights and runs are under review right now without
asking the analysis lead.

- **ACs:**
  - Given running reviews across several runs, when the board opens,
    then column 1 groups them by run and selects the first.
  - Given a selected review, when a check result lands server-side,
    then the board reflects it within the polling interval without a
    manual refresh.
  - Given no running reviews, then column 1 says so and the detail
    columns stay empty rather than erroring.
- **Derived requirements:** REQ-review.board
- **Status:** proposed (at-risk build 2026-12-11 night)

### US-review.detail

As an engineer I want to drill from a review to its verifications and
then to each check's message so I can see WHY a review failed without
reading logs.

- **ACs:**
  - Given a selected review, when a verification is picked in column 2,
    then column 3 lists its checks with status and, expanded, the
    message and details.
  - Given a verification with a failed check, then its column-2 icon
    carries the fail aggregate and the row is distinguishable from a
    warning or error aggregate.
  - Given a deep link to a finished review, then the board opens with
    that review selected under its run's group.
- **Derived requirements:** REQ-review.board, REQ-review.model
- **Status:** proposed (at-risk build 2026-12-11 night)

### US-review.run-section

As an engineer inspecting a run I want its reviews listed on the Run
info page, grouped by status, linking to the board.

- **ACs:**
  - Given a run with reviews, when its Run info opens, then the
    Reviews section lists them grouped running / complete-pass /
    complete-fail / complete-incomplete with counts.
  - Given a review row, when clicked, then the board opens with it
    selected.
- **Derived requirements:** REQ-review.run-section, REQ-review.status
- **Status:** proposed (at-risk build 2026-12-11 night)

### US-review.report

As an analysis author I want the redata library to record my review's
checks and verdict so runs carry review status without my service
learning GraphQL.

- **ACs:**
  - Given the client with a token, when a review is created, checks
    recorded, and finished, then the server holds the review with
    pyreviewer's statuses, severities, and verdict verbatim.
  - Given a retry of the same record call, when it repeats, then no
    duplicate check row appears (natural-key idempotency).
  - Given pyreviewer installed, when its sink adapter is attached,
    then its streamed events land as the same rows without pyreviewer
    knowing reData exists beyond the protocol.
- **Derived requirements:** REQ-review.report, REQ-review.model
- **Status:** proposed (at-risk build 2026-12-11 night)

## Stories — artifacts

### US-artifact.upload

As an engineer I want to attach report files, videos, and test data to
a run so the evidence lives with the data it describes.

- **ACs:**
  - Given a signed-in user with editor-or-admin on the run's system,
    when a file is uploaded (button or drag-drop), then it appears in
    the run's Artifacts section with its name, size, stamp, and uploader.
  - Given an over-cap file, when the upload is attempted, then it is
    refused before buffering with the server's reason in the row's error
    state.
  - Given a viewer-tier user, when they attempt an upload, then the
    write is rejected and the surface says why.
- **Derived requirements:** REQ-artifact.manage, REQ-artifact.gating
- **Status:** proposed (design drafted 2026-12-12)

### US-artifact.browse

As any engineer I want to download a run's artifacts so I can read the
report or replay the video away from the UI.

- **ACs:**
  - Given a signed-in user, when a download is clicked, then the bytes
    stream with the original filename and the downloaded bytes hash to
    the stored sha256.
  - Given the section with no files, then the empty state names what
    artifacts are for.
- **Derived requirements:** REQ-artifact.manage, REQ-artifact.integrity
- **Status:** proposed (design drafted 2026-12-12)

### US-artifact.manage

As the uploader or an admin I want to delete an artifact I attached by
mistake.

- **ACs:**
  - Given a file's uploader (or an admin), when they delete it, then
    the row and the stored object are gone and the list reflects it.
  - Given any other user, when they attempt deletion, then it is
    rejected and the surface says why.
- **Derived requirements:** REQ-artifact.manage
- **Status:** proposed (design drafted 2026-12-12)

## Stories — RBAC redesign

### US-rbac.manage

As an instance admin I want to manage roles and tag grants on one page
so access follows how the org is actually shaped.

- **ACs:**
  - Given a domain role, when a user or Keycloak group is added, then
    its members gain the role's attachments to tags, today.
  - Given a tag, when an owner-permission user applies it to a run or
    system from that object's page, then the object inherits the tag's
    tier grants down the hierarchy.
  - Given a non-admin, when /admin is requested, then the wall rejects
    it and the nav tab is absent.
- **Derived requirements:** REQ-rbac.model, REQ-rbac.tiers
- **Status:** proposed (PDR held 2026-12-12)

### US-rbac.probe

As an admin I want to ask "what can this person do on this object?" and
get the answer with its grants, so access questions stop being
archaeology.

- **ACs:**
  - Given a user and an object, when resolved, then the probe lists the
    effective capabilities and the grants behind them (direct and via
    group), including what is NOT granted.
  - Given a union case (reviewer and uploader on one tag), when
    resolved, then both bundles appear unioned, never nested.
- **Derived requirements:** REQ-rbac.probe
- **Status:** proposed (PDR held 2026-12-12)

## Stories — row types

### US-ts.row-kinds

As an engineer I want channels plotted in the shape they actually have
so a boolean reads as a waveform and an enum reads as its states,
without me configuring anything.

- **ACs:**
  - Given a boolean channel, when added by hint, then the row renders
    binary waveform lanes with 1/0 rails.
  - Given an enum-coded channel, when added by hint, then the row
    renders value lanes labeled from the channel's enum map.
  - Given an analog channel, when added by hint, then the row renders
    as it does today.
- **Derived requirements:** REQ-ts.row-kinds
- **Status:** proposed (PDR held 2026-12-12)

### US-ts.row-type-force

As an engineer I want to override the hinted row type per row, visibly,
so a counter can read as discrete lanes when that is the useful shape.

- **ACs:**
  - Given a row, when a kind is forced from the header menu, then the
    row re-renders and carries a forced badge naming the conflict, with
    a clear-override entry in the menu.
  - Given a non-boolean channel forced binary, then the cast is
    announced in the header, never silent.
  - Given a numeric discrete row, when the base changes, then the lane
    labels re-render in hex, dec, or bin.
- **Derived requirements:** REQ-ts.row-type-force
- **Status:** proposed (PDR held 2026-12-12)

### US-ts.tree-add-as

As an engineer I want to add a channel to the plot in a chosen kind
straight from the tree, so the first look at a channel is in the right
shape.

- **ACs:**
  - Given a channel in the tree, when right-clicked (or Shift+F10),
    then the context menu offers Add to plot and Add to plot as → with
    the kinds and the hint shown.
  - Given Add to plot as → discrete on an enum channel, when chosen,
    then the row lands rendered discrete.
  - Given the menu open, when Escape is pressed, then it closes and
    focus returns to the channel row.
- **Derived requirements:** REQ-ts.tree-add-as
- **Status:** proposed (PDR held 2026-12-12)

## Stories — plot templates

### US-plot-tpl.save

As an engineer I want to save the row stack I built as a named template
with its runs parameterized, so the next flight's plot is one popup away.

- **ACs:**
  - Given a built row stack, when Save Template is used and a name and
    slot labels are given, then the template is stored per user with the
    full row configuration (kinds incl. forced, order, heights, focus,
    visibility) and the slot mapping.
  - Given the library, when a template is listed, then its meta shows
    rows, slots, and updated-at.
  - Given a template, when deleted, then it is gone without a confirm
    (recorded judgment call).
- **Derived requirements:** REQ-plot-tpl.model, REQ-plot-tpl.save
- **Status:** proposed (PDR held 2026-12-12)

### US-plot-tpl.apply

As an engineer I want to apply a template against new runs, choosing a
run per slot, so the same configuration opens against this flight.

- **ACs:**
  - Given Apply Template, when a template is picked, then one run picker
    appears per slot.
  - Given rows already plotted, when Apply is clicked, then the override
    warning shows first and the apply proceeds only after it.
  - Given a channel path absent from its slot's run, when applied, then
    the row is dropped and the announcement lists the misses loudly.
- **Derived requirements:** REQ-plot-tpl.apply
- **Status:** proposed (PDR held 2026-12-12)
