# Row types — design (PDR form, drafted 2026-12-12)

Mark approved mockup v1 the same day and queued it: "this looks great!
can we add that to the queue?" (The approved page was rendered in-session
but never archived to the repo — `mockups/v1.html` is referenced here for
provenance but the file does not exist; the decisions below are the record
of what was approved.) The slice realizes REQ-ts.row-types' reserved
expansion path — the row-kind seam the row slice built — with binary and
discrete first and log deliberately last.

## Decisions (delegated, veto-able)

**D1 — four row kinds, three of them built.** analog (today's
rendering, untouched), binary (waveform lanes: square wave with 1/0
rails), discrete (value lanes labeled from `enum_map` for enums or by
base for numerics), log (menu-present, marked later — text lanes are a
different drawing model, and Mark's "last" is recorded as a real
reason, not a punt).

**D2 — hints read metadata that already exists.** No new channel
metadata for the four common hints: `boolean → binary`; a bigint with
`enum_map → discrete` (enum); everything else `→ analog`. A plain
int64 counter hints analog on purpose — auto-discrete on a wide counter
is a lane explosion — so discrete-numeric is reached by forcing, which
is exactly the freedom Mark asked for.

**D3 — forcing is visible everywhere the row is looked at.** A forced
row carries a second badge chip naming the conflict (`forced: discrete
(hint said binary)`) and the type menu shows the force state with a
clear-override entry. The hint chip is always present on the header so
the row explains itself.

**D4 — a forced type is session-only in v1**, matching the row slice's
precedent (rows are session-only state; snapshots capture the row
list, and the rows field is additive). Persisting a forced type in
saved views or row state is the obvious follow-on if it earns it.

**D5 — binary on a non-boolean channel casts non-zero to 1, loudly.**
A warning chip names the cast (`forced: binary (int64 cast: non-zero → 1)`)
rather than silently losing information or refusing a legitimate
waveform use; the hint never auto-picks it.

**D6 — enum lanes order by code, skipping gaps.** Sparse codes get no
empty lanes; labels come from `enum_map` verbatim. Numeric discrete
lanes order by value.

**D7 — the base selector (hex / dec / bin) applies to numeric discrete
only**; enum rows show labels and no selector.

**D8 — the tree's context menu has a keyboard path.** Right-click plus
Shift+F10 / the menu key; "Add to plot as →" expands the kinds with the
hint shown beside the type it predicts; plain "Add to plot" stays the
one-click add that follows the hint. A right-click-only menu would
contradict the tree's a11y story, which the axe scans enforce.

**D9 — rendering stays uPlot-native where possible.** Binary is a step
series with a padded y-domain and rail labels; discrete is a step
series over lane positions with label gutters — no new drawing stack.
Log, when it arrives, will not be uPlot-native, which is part of why it
is last.

## Open questions for the PDR form (held in pdr.md)

- Auto-discrete for low-cardinality integers (a cardinality census at
  query time) — deferred, not decided.
- Whether the saved-views payload should capture forced types (D4's
  follow-on).
- Log-row shape when it arrives.

## Commit sequence

1. Row-kind model + binary/discrete rendering + hint derivation +
   header badges (the rows render typed before any forcing UI exists).
2. Forcing: header type menu + clear-override + context menu with the
   keyboard path + "Add to plot as →".
3. Base selector, warning chips, e2e pins, axe on every surface.
