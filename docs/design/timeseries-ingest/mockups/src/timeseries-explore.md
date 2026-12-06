# Explore — `/explore` (three panels)

Channel tree · plot · inspector. The inspector is a property sheet for the
current tree selection. **Selecting never plots** — plotting is an explicit
action: drag the grip, the node's `+`, the inspector's button, or Enter on a
focused channel.

[[ :logo: reData | Runs | *Explore* | Search ]]

## Variant A — channel selected, two series plotted

## Layout {.grid-3}

### Channel tree

Filter loaded nodes...

- ▾ **Static Fire #7**
  - ⠿ thrust (lbf) · 600 rows · [+]
  - ⠿ ego · 600 rows · [+]
  - ⠿ **chamber pressure (psi)** · 600 rows · [+]  *(selected)*
- ▸ Hot Fire #12
- ▸ Drop Test #3

### Plot

[Reset zoom] [Reload at this range]

plotted: **thrust (lbf) ×** · **ego ×**

::: card
dygraphs canvas — thrust, ego · 00:00:00 → 00:09:59 UTC · 1200 buckets
drag-select = zoom · this panel is the drop target while dragging
:::

### Inspector

#### chamber pressure (psi)

Source column: chamber pressure (psi)
Rows: 600
Range: 00:00:00 → 00:09:59 UTC
Run: Static Fire #7

[Add to plot]*

## Variant B — run selected

## Layout {.grid-3}

### Channel tree

- ▾ **Static Fire #7**  *(selected)*
  - ⠿ thrust (lbf) · 600 rows · [+]
  - ⠿ ego · 600 rows · [+]
  - ⠿ chamber pressure (psi) · 600 rows · [+]
- ▸ Hot Fire #12

### Plot

plotted: **thrust (lbf) ×** · **ego ×**

::: card
dygraphs canvas — unchanged: selecting a run never touches the plot
:::

### Inspector

#### Static Fire #7

System: Zephyr engine stand
Created 2026-12-01 14:02 · Updated 2026-12-05 09:31

| Property | Value |
| -------- | ----- |
| config | rev-C |
| operator | j.smith |
| stand | Zephyr-1 |

Telemetry: 3 channels · 00:00:00 → 00:09:59 · last ingest COMPLETE

[Open run page →](#)

## States & interaction notes

> **Inspector variants:** A = channel selected — details + Add to plot;
> flips to "Plotted / Remove from plot" when its series is on the chart.
> B = run selected — header, read-only properties, telemetry summary
> (single fetch, not polled), link to the full run page.
>
> **Empty (no selection):** inspector shows "Select a run or channel to
> inspect"; the plot shows "Drag a channel here, or select one and press +".
>
> **Loading:** spinner in the affected panel only; the rest stays usable.
>
> **Error:** alert callout inside the affected panel — a tree failure
> replaces the pane; a failed series query keeps the previous chart and
> explains.
>
> **Inspector collapsed:** its toggle collapses the right panel; below
> ~1100px viewport it auto-collapses so the plot reclaims the width.
>
> **No data in range:** the plot shows "No samples in this range" instead of
> a blank canvas.
>
> **Keyboard:** arrows/Tab move the selection (the inspector follows);
> Enter/Space on a focused channel adds it to the plot; the `+` buttons and
> the inspector's button are Tab-reachable. Adds/removes/errors announce via
> a polite live region.
>
> **Drag:** grip (⠿, role=button, "Drag {name} to plot") → 4px threshold →
> plot panel highlights → release over the panel plots; release elsewhere
> does nothing.
>
> **Design note:** equal wireframe columns; implementation widths are
> tree ~300px · plot fluid · inspector ~300px (collapsible). Both panel
> boundaries are **user-resizable splitters** (mouse drag + keyboard path,
> widths persist across visits — US-ts.browse-channels / US-ts.inspect); splitters are deliberately not
> drawn in this wireframe.
