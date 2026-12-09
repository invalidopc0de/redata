# Row plot — Preliminary Design Review

Date: 2026-12-09
Participants: Mark Saunders (approver), main session (author)
Design reviewed: design.md @ 3a07ab0

## Requirements baseline presented

- Stories: US-ts.row-create, US-ts.row-merge, US-ts.row-cursor,
  US-ts.row-expand, US-ts.row-types (`docs/user-stories.md`, "Stories — row
  plot")
- Requirements: REQ-ts.row-create, REQ-ts.row-merge, REQ-ts.row-cursor,
  REQ-ts.row-expand, REQ-ts.row-query, REQ-ts.row-types
  (`docs/requirements.md`)
- Changes requested during this review: none. The direction-round answers
  (row stack replaces the overlay plot; slice 1 numeric-only, session-only;
  expand = focus mode; legend = value at the cursor) were captured before the
  review and are part of the approved baseline.

## Presented

- Approach and key tradeoffs: the Explore center becomes a stack of rows —
  each a channel group on its own auto-scaled axis with a legend showing each
  channel's value at the shared cursor; one shared time lens and cursor across
  the stack; the time axis renders once at the stack bottom; one uPlot per row
  with a stack-owned cursor broadcast; per-row expand = focus mode (expanded
  row fills the plot area, others collapse to strips); a row-kind seam for
  future enum/log/bus rows. No server change. Tradeoffs: group-overlay rows
  over sub-lanes-per-channel; per-row uPlot over multi-axis single instance or
  custom canvas; cursor broadcast over a sync plugin (unverified on the pinned
  1.6.32); session-only over snapshot extension; focus over grow-in-stack.
  Detail in design.md.
- Dataflow diagram: design.md → "Data flow"
- Interface contracts: design.md → "Interface contracts"
- Draft test plan: `docs/test-plan.md` — planned rows for REQ-ts.row-*
  (Vitest row model/sync, Playwright journeys + axe + request-capture, live
  visual pass on the kept burst runs)
- Risks, spikes, and learnings: cursor sync across N uPlot instances (spike
  first, timeboxed; fallback manual `setCursor` broadcast); query fan-out at
  many rows (per-row deadband, skip-while-in-flight); `TimeseriesPlot`
  extraction regression risk (existing suites as the net); focus-mode
  accessibility (announced state, axe in both modes).

## Questions and feedback

| # | Question / feedback | Resolution |
| - | ------------------- | ---------- |
| 1 | Direction-round form (2026-12-09): placement, slice-1 scope, expand semantics, legend values | Answered pre-review: replaces the overlay; numeric-only session-only; focus mode; value at the cursor — folded into the baseline before presentation |
| 2 | PDR verdict | Pass (chat, 2026-12-09: "looks good, pass!") |

## Outcome

Pass
