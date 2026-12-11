# Plot Templates — design (PDR form, drafted 2026-12-12)

Mark's night direction, verbatim in shape: save the configuration of
rows and reopen it against a new run, with the runs parameterized by
generic names ("old run / new run / first run"), saved to a Template
Library, and applied through a popup that picks a run per slot and
warns before overriding current plots. Name: **Plot Templates** kept —
"presets" is taken by saved views, "layouts" reads as geometry,
"recipes" is obscure; "Row Templates" stays available as an alias.

## Decisions (delegated, veto-able)

**D1 — a template is server-side, per user.** `redata_plot_templates`
(id, user_id, name, slots jsonb, rows jsonb, created_at, updated_at):
the library follows the per-user-state precedent (server-side since the
auth slice), not localStorage. Sharing and export across users are
deferred.

**D2 — parameterization is run slots; channels are resolved by path.**
A template's rows reference channels by stream path + qualified name
(`veh.state.mode`) — stable across runs of the same source — and each
row carries a slot index. The slots carry the generic labels ("old
run", "new run"). At apply time each slot's run is chosen and every
channel path resolves inside it; a channel that does not exist in its
run is DROPPED with a loud summary announcement listing the misses,
never an error row and never a silent skip.

**D3 — save captures the whole row configuration as it stands:**
row kinds (including forced types, from the row-types slice), order,
heights, focus state, and per-row visibility, plus the slot mapping.
The run dimension is the slot index, so a two-run stack saves as two
slots.

**D4 — the apply flow is Mark's flow.** "Apply Template" opens a popup
listing the library; picking a template reveals one run picker per
slot; "Apply" with rows already plotted shows the override warning
first, then applies. "Save Template" opens the name + slot-label form.
Both buttons sit in the toolbar beside Snapshot, as he pictured.

**D5 — dialogs are keyboard-correct and axe-clean**, consistent with
every other dialog in the app; the library list is a focusable list
with counts (rows, slots, updated-at).

**D6 — delete needs no confirm in v1**, matching the saved-views
precedent, recorded despite templates being dearer to recreate — the
library shows enough meta (rows, slots, date) to judge the loss before
clicking. Flagged for veto.

**D7 — three artifacts, three vocabularies, no overlap.** Templates are
reusable, parameterized row configuration (cross-run); snapshots are
session captures (rows + tags + zoom, one moment); saved views are
run-browser filter states. A template-from-snapshot inverse direction
is deferred, noted so nobody conflates them.

## Open questions for the PDR form (held in pdr.md)

- Channel-path stability when streams or systems are renamed (the path
  is the join key; a rename breaks old templates — resolve by id with
  path fallback, or loud-miss as designed?).
- Cross-user sharing / export of templates.
- Slot-count bounds (a template with 20 slots is a different animal).
- Whether apply should also restore zoom/window when slots carry run
  times (snapshots own zoom today; templates owning a window would
  blur the line).

## Commit sequence

1. Migration + GraphQL (list/save/update/delete templates, per-user).
2. Save dialog + capture (row kinds incl. forced, order, heights,
   focus, visibility, slot mapping).
3. Apply dialog (library, slot pickers, override warning, loud-miss
   resolution) + toolbar buttons + e2e + axe.
