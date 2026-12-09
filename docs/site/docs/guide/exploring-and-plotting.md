---
sidebar_position: 5
---

# Exploring & plotting

Explore is where review happens: scope the runs you care about, browse their
channels as a tree, plot series, zoom into a range, and freeze what you see
as a shareable snapshot.

## Scope: the tree lists only your runs

Explore starts **empty** — the tree shows the runs you scoped this session:

- Choose **Add run to explore** (the **+** button) to open the run selector:
  filter by run or system name, tick runs, and **Add N runs** commits the
  batch. Runs already in scope stay visible as "Added".
- Deep-link a single run with `/explore?run=<runId>` — the run lands scoped,
  expanded, and un-plotted. The RunInfo **Explore channels** jump uses it.
- Scope is session state: it lives in the page (plus the `?run=` seed), not
  in a saved profile.

## The channel tree

Each scoped run expands into its **qualified-path hierarchy**:

- **run → stream boundaries → merged path segments → channel leaves.** A
  stream boundary carries a waveform icon and a screen-reader "stream"
  suffix; path segments shared by several channels appear once, merged;
  channel leaves are labelled **name + unit** — never a row count.
- Channels **lazy-load per stream**: expanding a run fetches the stream
  skeleton; a stream's channels arrive when *its* boundary expands, and
  sibling streams stay lazy until touched.
- **Filter runs and channels** narrows the tree; a matched boundary shows its
  whole loaded subtree, and the ancestor path stays for context. The filter
  never fetches — what hasn't loaded stays lazy.
- The tree is **one tab stop** (roving focus): arrows move between rows,
  ArrowRight expands or moves into a row's children, ArrowLeft collapses or
  moves to the parent, Home/End jump to the first/last row, and Enter/Space
  toggles a group or adds a channel to the plot.

## Plot

- A channel's **+** button — or Enter on the row, or dragging the row onto
  the plot — adds its series. Multi-select rows (ctrl/cmd-click to toggle,
  shift-click to extend) and drag them as one batch; the whole row is the
  drag surface.
- Chips above the plot remove channels again (**Remove ⟨name⟩ from plot**).
- Each series draws as a **min/avg/max band**: the shaded envelope is the
  bucket min–max spread and the line rides the bucket average, so a
  high-rate channel shows its true vibration amplitude at every zoom
  instead of flattening to a line. Zooming out widens the band by
  design — it preserves every bucket's extremes (peak-detect behavior),
  which is the correct picture, not a rendering defect. A dot marks a
  bucket whose samples are few enough that the bucket IS a single
  sample — or whose min–max spread has converged to one value, so no
  band frames it — deep zooms show true data points; dense buckets show
  band and centerline only. Missing data reads as a gap: band and line
  break where a bucket holds no samples.
- **Scroll to zoom** or **drag-select a range**: a settled gesture
  re-queries the visible window at the plot's pixel resolution — bucket
  width drops to microseconds, so zooming below a second keeps resolving
  — but never finer than the channel's sample interval: a 1 Hz channel
  stays at one-second resolution at any zoom depth, because finer
  buckets would come back empty. The previous series stays on screen
  until the new one lands, which replaces it in place — the detail fills
  in rather than the chart redrawing. Sub-threshold notches and zoom-ins
  the data cannot resolve don't burn a query. Zooming out past the
  displayed data widens the query automatically, so a deep zoom-in never
  traps you; zooming all the way out returns to the full run.
  **Reload at this range** re-queries the visible window on demand (the
  explicit override); **Reset zoom** returns to the full-run overview —
  the union of the plotted channels' time bounds.
- The **time axis scales with zoom depth**: ticks and labels walk a
  1-2-5 ladder from whole years, through `YYYY-MM` months and `MM-DD`
  days, down to clock-face seconds — and below a millisecond the labels
  carry microsecond fractions (`22:13:15.47916`), so the axis keeps
  reading true at any depth the data reaches. Wheel zoom clamps its
  visible span at 10 ms; **drag-select** goes deeper than that, down to
  the microsecond storage floor.
- Hovering shows the **snapped crosshair** with a full UTC timestamp at
  microsecond precision (six fractional digits, omitted once the depth
  is whole seconds); the readout's value is the bucket average — the
  band's centerline.
- The **inspector** (right pane) shows the selection's facts — a run's
  metadata, or the selected channel's sheet — and can add channels to the
  plot.
- Plot operations run one at a time: during an in-flight add/remove/seed,
  another operation announces "Plot is updating — try again shortly" instead
  of racing it.

## Removing a run — and what it costs

The **×** on a run row (**Remove ⟨name⟩ from explore**) drops the run from
the tree. If any of its channels are plotted, a confirm dialog opens first,
listing exactly what the plot loses — every channel by name and unit:

> **Confirming drops the run AND its plotted channels** in one step; the
> series leave the graph. A run with nothing plotted removes straight away.
> Re-adding the run later restores its tree view instantly (the fetch caches
> stay put); its channels come back only by re-plotting them.

## Snapshots — share exactly what you saw

**Snapshot** (in the plot region) captures the current plot's definition —
channels and labels as captured, the queried range, the bucket count in use
(live plots derive it from the plot's pixel width, and a snapshot replays
that frozen count verbatim), and the zoom window as timestamps — as an
immutable, short-code snapshot stored server-side. The lakehouse is never
touched at capture.

- The capture popover offers **Copy link**: `/explore/snapshot/<code>`.
- The recipient opens the same plot as an **exploration baseline**: they
  explore freely (add, remove, zoom) and nothing writes back. Snapshots are
  never edited; re-capture branches to a new code.
- Capture is **non-mutating and repeatable** — it never redraws your plot,
  and the zoom window rides along, so recipients open at the same times.
- An unknown code shows a not-found notice ("Snapshot not found — exploring
  live data"); a snapshot whose source run was deleted fails loudly, never
  silently.

## Accessibility

The page is keyboard-first (visible focus; Enter/Esc in dialogs and forms)
and passes axe WCAG 2.x AA scans across its main states — idle, tree open,
channel selected, plotted, snapshot mode — as part of the e2e suite.
