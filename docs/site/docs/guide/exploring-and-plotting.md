---
sidebar_position: 5
---

# Exploring & plotting

Explore is where review happens: scope the runs you care about, browse their
channels as a tree, plot series, zoom into a range, and freeze what you see
as a shareable snapshot.

## Scope: the tree lists only your runs

Explore starts **empty** — the tree, under its **Run Data** header (the
filter sits directly below the title, always visible), shows the runs you
scoped this session:

- Choose **Add run to explore** (the tree header's control) to open the run
  selector: filter by run or system name, tick runs, and **Add N runs**
  commits the batch. Runs already in scope stay visible as "Added".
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
  moves to the parent, Home/End jump to the first/last row, Enter/Space
  toggles a run, a stream boundary, or a group — or adds a channel to the
  plot — **Delete/Backspace** removes the focused run (the keyboard parity
  for its ×, which is mouse-only in the tab order), and **Escape** clears a
  multi-selection.

## Plot — a stack of rows

The center is a **stack of rows**, in the spirit of a waveform viewer: each
row is a group of channels drawn on its **own auto-scaled axis**, headed by a
legend. There is no overlay of every channel on one axis — group related
channels into rows and compare them side by side. An empty stack reads
"Drag a channel here, or focus one in the tree and press Enter — each drop
starts a row."

### Building and arranging rows

- **Drag a channel** from the tree onto the plot: a drop on empty space
  starts a row; a drop **on an existing row merges into it** (the row rings
  while you hover it). A row holds at most 20 channels (the series query's
  cap); an overflow drop leaves the row untouched. A plotted channel dragged
  from the tree **moves** — a channel lives in exactly one row.
  Multi-select channels (ctrl/cmd-click to toggle, shift-click to extend)
  and drag them as one batch; the whole row is the drag surface.
- **Enter on a focused channel row**, or the inspector's **Add to plot**,
  starts the channel's own row.
- Each legend's **×** removes the row with its channels; a single channel
  leaves through the inspector's **Remove from plot**.
- **Drag a legend to reorder** its row — an insertion line shows where it
  lands. Rows keep a minimum height, and a stack taller than the pane
  **scrolls as a list**.
- **Row controls** sit at the legend's right, ordered like a window's —
  fold, focus, close:
  - **Fold** collapses just that row to a header strip; the other rows keep
    sharing the plot area. The strip carries a restore control, stays
    drag-reorderable, and a channel dropped onto it **restores** the row.
    The manual fold survives focus cycles on its own — collapsing a row,
    focusing another, and exiting focus brings the folded row back as a
    strip.
  - **Focus** (the full-screen glyph) expands that row to full height; the
    others collapse to header strips. The restore glyph on the expanded row
    brings the stack back.
  - **×** removes the row (above).
- **Per-channel toggles**: each legend entry folds individually — the trace
  leaves the plot and the row's y-axis **refits to the visible channels**,
  so collapsing the big signals lets the small ones fill the row. While any
  are folded the header counts "N of M channels" with an expand-all
  control. A folded channel stays in the row's query (expanding is instant)
  and in captures.

### The shared cursor and lens

- **Hover any row**: every row draws the snapped crosshair, and each legend
  shows its channels' values **at that time** — the bucket average, the
  band's centerline — with an em dash until the cursor arrives. The legend's
  footer carries the cursor's timestamp: full UTC at microsecond precision
  (six fractional digits, omitted at whole-second depth).
- **Move the window**: the **wheel pans** along time at a constant span
  (middle-drag pans too); **Ctrl/Cmd+wheel zooms at the cursor**;
  **drag-select** (or Ctrl/Cmd+drag) zooms to a range. The whole stack
  follows **live during the gesture** — the other rows move per event, not
  at the end. The wheel's commit waits for a short quiet pause; a
  drag-select or middle-drag **release settles at once** — a deliberate
  gesture never waits on a debounce.
- A committed window **re-queries at the plot's pixel resolution** — bucket
  width drops to microseconds, so zooming below a second keeps resolving —
  but only the rows that can resolve the finer window re-query: a 1 Hz
  channel stays at one-second resolution at any zoom depth, because finer
  buckets would come back empty, and a row whose density cap is already
  saturated burns no query. The previous series stays on screen until the
  new one lands, which replaces it in place — the detail fills in rather
  than the chart redrawing. Sub-threshold notches don't burn a query
  either. Zooming out past the displayed data widens the query
  automatically, so a deep zoom-in never traps you; zooming all the way out
  returns to the full run. **Refresh** re-queries the visible window on
  demand (the explicit override); **Zoom to Fit** returns to the full-run
  overview — the union of the plotted channels' time bounds.
- **The toolbar** carries the view controls on the left — **Zoom In**,
  **Zoom Out**, **Zoom to Fit**, **Refresh** — with **Snapshot** on the
  right. Keyboard: **f/F** fit, **i/I/+** zoom in ×2, **o/O/-** zoom out
  ×2, **c/C** zoom at the cursor — the same shared actions the gestures
  ride. The **?** button beside Docs (or the **?** key) opens the quick
  guide with the full gesture map.

### What the series look like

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
- The **time axis scales with zoom depth**: ticks and labels walk a
  1-2-5 ladder from whole years, through `YYYY-MM` months and `MM-DD`
  days, down to clock-face seconds — and below a millisecond the labels
  carry microsecond fractions (`22:13:15.47916`), so the axis keeps
  reading true at any depth the data reaches. Ctrl/Cmd+wheel zoom clamps
  its visible span at 10 ms; **drag-select** goes deeper than that, down
  to the microsecond storage floor.
- The axis **belongs to the data region**: rendered once at the bottom of
  the stack, its labels sit under the plot area — not the legend chrome —
  so every label lands on its gridline. Below it, the **run navigator**
  spans the full run: the brush **is** the current window (drag its body
  to pan, its handles to zoom, click the track to jump), with the
  window's edge times as chips. It hides on an empty stack.

### The rest of the pane

- The **inspector** (right pane) shows the selection's facts — a run's
  metadata, or the selected channel's sheet — and can add channels to the
  plot or remove a plotted one.
- Plot operations run one at a time: during an in-flight add/remove/seed,
  another operation announces "Plot is updating — try again shortly" instead
  of racing it.

## Removing a run — and what it costs

The **×** on a run row (**Remove ⟨name⟩ from explore**) — or **Delete /
Backspace** with the run focused — drops the run from the tree. If any of
its channels are plotted, a confirm dialog opens first,
listing exactly what the plot loses — every channel by name and unit:

> **Confirming drops the run AND its plotted channels** in one step; the
> series leave the graph. A run with nothing plotted removes straight away.
> Re-adding the run later restores its tree view instantly (the fetch caches
> stay put); its channels come back only by re-plotting them.

## Snapshots — share exactly what you saw

**Snapshot** (the toolbar's right side) captures the current plot's
definition — channels and labels as captured, the queried range, the
bucket count in use (live plots derive it from the plot's pixel width, and
a snapshot replays that frozen count verbatim), and the zoom window as
timestamps — as an immutable, short-code snapshot stored server-side. The
capture carries every plotted channel in row order — at most 20, the series
query's cap; a taller stack fails the capture. The lakehouse is never
touched at capture.

- The capture popover offers **Copy link**: `/explore/snapshot/<code>`.
- The recipient opens the same plot as an **exploration baseline**: they
  explore freely (add, remove, zoom) and nothing writes back. The captured
  channels arrive as **one row** — the snapshot contract is one flat channel
  list, captured in plot order — and the recipient re-rows it however they
  like. Snapshots are never edited; re-capture branches to a new code.
- Capture is **non-mutating and repeatable** — it never redraws your plot,
  and the zoom window rides along, so recipients open at the same times.
- An unknown code shows a not-found notice ("Snapshot not found — exploring
  live data"); a snapshot whose source run was deleted fails loudly, never
  silently.

## Accessibility

The page is keyboard-first (visible focus; Enter/Esc in dialogs and forms)
and passes axe WCAG 2.x AA scans across its main states — idle, tree open,
channel selected, plotted, snapshot mode — as part of the e2e suite. The
plot canvas and the run navigator are pointer/touch-driven this round; the
tree, rows, controls, and shortcuts above carry the keyboard path.
