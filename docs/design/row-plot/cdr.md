# Row plot — Critical Design Review

Date: 2026-12-10 (re-presentation; original CDR feedback 2026-12-09)
Participants: Mark Saunders (approver), main session (author), coder
subagents (rework batches 1-2 + the TW items)
Design reviewed: design.md @ amendments A1-A3; the living record is
`review.md` (findings register, item-by-item records, batch landings,
dispositions)

## Verdict

**PASSED** — Mark Saunders, 2026-12-10 (decision card: "PASS").

The condition that held the original CDR is met and verified. Mark's five
feedback notes, resolved:

1. **Drag preview** — shipped: an in-flow reserved slot at the stack's end
   footprints the landing mid-gesture; the drop appends the row there.
2. **Plot-area misalignment** — root-caused: the conditional y-axis unit
   label's band was the drift; `Y_AXIS_WIDTH = 64` pinned, no label; the
   e2e pins every row's plot area starting at the same x. Item 15 went
   further: the time-axis scale insets to the data region, so every label
   lands on its gridline.
3. **Row configuration in snapshots** — scheduled as its own follow-on
   server slice (Mark's card answer: not the annotations piggyback); the
   annotations payload revision carries tags only.
4. **Deep drag-zoom stops the others following** — fixed (the broadcast was
   gated behind the triggering-set check) and surpassed: item 13's live
   per-event visual sync moves the stack during the gesture.
5. **Dual cursor** — shipped: the hovered row's hairline tracks the raw
   pointer; other rows floor a distinctly colored second cursor in time to
   their own data; the e2e asserts per-role hairline visibility and the
   visual pass confirms the floor semantics at the legend stamps.

The rework itself: items 6-20 across two batches (`da322eb`…`5ec32dc`,
`d0d5df1`…`3f13b90`), the inline header fix (`3758684`), and the three
verification-driven fixes (`902d656`, `0e109b2`, `af9f5b1`), plus the
card-approved TW items (`f72f7ec` visible plot-notice surface, `cb84ecd`
Snapshot guard past the 20-channel cap).

## Verification evidence

- **Gates at freeze:** 355 unit · app tsc clean · lint 0 errors (2 known
  ui/ react-refresh warnings) · e2e 44/44 on the rebuilt stack — the fast
  gates independently re-run by the orchestrator at each landing.
- **Phase-7 live visual pass** (one-off Playwright run against the rebuilt
  stack on the kept burst runs; screenshots ephemeral in the session temp
  dir):
  - G-2 named checks — gridlines under the size-0 axis: the dropout gap
    window (08:19:52.652 → 08:20:18.049 UTC, captured from the row's own
    series request, strictly inside the 08:19:50 → 08:20:21 null) renders
    with both gridline families, no trace, default y-scale. Stack-axis
    alignment post-settle: labels sit on their gridlines from the plot
    area's left edge, in both sessions.
  - CR-1-5 / O2 watch — cursor handoff leaves the correct roles settled;
    no persistent artifact.
  - CR-1-9 watch — zero long tasks during a 40-step hover sweep over the
    1 Msps burst row; the readout-memo split is NOT needed.
  - Dual cursor at the legends — one cursor position reads per-row floored
    µs stamps (02.367483 / 02.367123).
  - Console: zero errors across both sessions.
- **Visual finding (not a blocker, fast-follow candidate):** the run
  navigator's edge chips collide at very small brush widths.

## At-risk dispositions

Carried in `review.md`: batch 1's six flags, batch 2's seven
dispositions, the TW items' three — all accepted or noted as recorded
there; this record does not restate them. The deferred-and-accepted
set (G4 auto-scroll, CR-1-5 watch, E2E-OBS-1), the closed watches
(CR-1-9, CR-1-5/O2), and the open finding (G2 keyboard reorder — no
plan) are all dispositioned in the register.
