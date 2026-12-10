# Annotations — review register

## Slice landing (overnight 2026-12-10/11)

Commits `0e8506c` (server annotations), `8f8224a` (snapshot tag embed),
`78429dc` (annotations UI). Design: `design.md`, including the delegated
PDR decisions recorded there (embedded set = ALL the run's tags at
capture; tag-mode placement gesture; insertion-order metadata;
last-write-wins concurrent edits; cluster badge for dense anchors) —
Mark's morning review can veto any of them.

Gates at landing: Go unit + integration green, gofmt; unit 421/421 at
the UI commit; app tsc clean; lint at the 2-warning baseline;
annotations e2e 4/4 plus the row-stack allowlist journey; the round's
final full e2e 60/60 after docker rebuild, independently re-run by the
orchestrator at landing. Tests added: Go unit+integration (graph wire,
resolvers, store integration, snapshot embed/replay), FE unit +21
(placement form, visibility rules, list/select), e2e +4 (point place,
span place, list + bring-into-view, channel-link visibility, snapshot
freeze).

Spec errors found and resolved in code (recorded here so the design doc
is not silently contradicted):

1. D2's `[KeyValue!]` in input positions is spec-invalid GraphQL — the
   implementation splits output `type KeyValue` from input
   `input KeyValueInput`.
2. The inspector Tags section's "selected row" does not exist — keyed on
   the tree-selection's run instead (interpretation recorded).
3. Replay made read-only for tags — a replayed tag would violate
   REQ-ann.snapshot's freeze (judgment call).
4. The proposal's migration number was stale — 00009/00010 belong to
   this slice; the channel-types slice landed as 00011.

## Open

- Code review gate (workflow Phase 5): dispatched, pinned to the three
  commits.
- CDR: held for Mark.
- Python client tag methods: fast-follow slice — this slice delivers the
  contract only (REQ-ann.api).
