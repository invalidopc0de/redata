# Explore — row stack (populated)

[[ :logo: reData | Runs | Explore | Search ]]

## Explore {.grid-3}

### Channel tree

Run `rf-1msps-burst`

- stream `rf`
  - chirp — drag source
  - cw_tone — drag source
  - thrust — drag source

> Drag a channel row onto the plot area to create a row; drop on an existing
> row to merge into it. Enter / + on a focused channel does the same without
> a pointer.

### Row stack

> **Shared across every row:** one time cursor, one zoom lens, time axis
> rendered once at the bottom of the stack.

#### Row 1 — channel legend

- chirp — 400.0 kHz at cursor
- cw_tone — 250.0 kHz at cursor

> Trace area: min/avg/max envelope bands, one trace color per channel,
> auto-scaled y-axis at the left. The whole row is the drop surface.

[Expand]* [Remove]*

#### Row 2 — channel legend

- thrust — 12.4 lbf at cursor

> Trace area: same treatment, its own y-scale.

[Expand]* [Remove]*

> **Empty state:** "Drag channels from the tree to build rows." drop-zone hint.
> **Loading state:** per-row skeleton; previous traces stay until new ones land.
> **Error state:** per-row strip with the server's verbatim error + Retry; the
> other rows are unaffected.
> **Focus mode:** the expanded row fills the plot area, others collapse to
> strips — see the row-expanded mockup.

### Inspector

Selected channel metadata: unit, sample rate, quantization, cursor value.
