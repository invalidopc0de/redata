# Plot Snapshots (plot-link) — Preliminary Design Review

> **Frozen record** (review records survive as of review day; only action
> closures may be appended). Living design: [`design.md`](design.md); current
> IDs: [`docs/requirements.md`](../../requirements.md).

Date: 2026-12-06
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ 2026-12-06 — round-2 revision, commit `dc118a6`
(round-1 draft `125b25c`; scope-round baseline `5c42a40`)

## Requirements baseline presented

- Stories: US-ts.snapshot, US-ts.snapshot-explore (renamed from
  US-ts.snapshot-view in round 2), US-ts.runinfo-explore (from
  [`docs/user-stories.md`](../../user-stories.md))
- Requirements: REQ-ts.plot-link, REQ-ts.explore-deeplink,
  REQ-db.migration-snapshots, REQ-api.graphql-snapshots (from
  [`docs/requirements.md`](../../requirements.md))
- Changes requested during this review: the baseline had already been refined
  in a pre-PDR scope round (server-side snapshots instead of direct URL
  encoding; RunInfo deep-link in scope; annotations deferred); two design
  feedback rounds during the review (table below) were applied to the
  stories, requirements, test plan, and design before the passed
  presentation.

## Presented

- Approach and key tradeoffs: immutable server-side snapshots of the plot
  *definition* (frozen channel catalog rows + queried range + bucket count)
  behind random short codes; Postgres stays metadata-only — the series is
  re-queried on open through the existing `series` query; one-click capture
  with clipboard auto-copy; the snapshot URL opens the Explore workspace
  seeded as an exploration baseline (the recipient explores freely, nothing
  writes back, re-capture branches to a new code); the name is the single
  mutable field, plot content immutable. Decisions D1–D10: see design.md →
  "Options considered".
- Dataflow diagram: design.md → "Data flow" (capture + replay; d2-validated)
- Interface contracts: design.md → "Interface contracts"
- Draft test plan: [`docs/test-plan.md`](../../test-plan.md) — planned
  TEST-ts.plot-link checks (Go store/resolver/handler incl. immutability +
  rename; smoke round-trip with the deleted-source loud-failure proof; e2e
  baseline round-trip with request-capture + freedom/branch checks; axe)
- Risks, spikes, and learnings: design.md → "Spikes and unknowns" (no spike
  needed; payload-size and code-collision analyses recorded)

## Questions and feedback

| # | Question / feedback | Resolution |
| - | ------------------- | ---------- |
| 1 | Scope round (pre-PDR, four questions): URL behavior / channel resolution / RunInfo scope / annotations | Snapshot-only URL model (address bar plain until capture); resolve-by-id lands as a store-level function (a public query is unneeded once the snapshot carries the resolved rows); RunInfo deep-link IN scope (`?run=` entry hint); annotations deferred — recorded in the requirements change log + design D1/D6 |
| 2 | Round 1: freezing series payloads would make "the data get out of hand" — store "just enough metadata to requery the same data"; default to one-click capture, name later? | D2 → level B (frozen metadata + re-query on open; a deleted source fails loudly, never a silent partial plot; re-ingested data shifts the plot — accepted trades); D3 → capture never touches the lakehouse; D7 → one-click + clipboard auto-copy, rename later, with a precise immutability boundary (plot content immutable; the name the single mutable field) |
| 3 | Round 2: the snapshot "opens in the Explore window" — setup the data like the original user, receiver free to explore; snapshots as a "reset"/baseline for exploring | D4 → Explore-as-baseline (seeded workspace; free local exploration; never writes back; re-capture branches to a new code; unknown code / deleted source degrade to a usable Explore with a loud callout); US-ts.snapshot-view renamed US-ts.snapshot-explore; prior-art alignment (Grafana's interactive snapshots) recorded |

## Outcome

**Pass** — the round-2 revision (commit `dc118a6`) was re-presented and the
user approved ("approved! pass", 2026-12-06). Implementation proceeds on
`feature/plot-link` with per-commit code review (Phase 5); no "pass with
actions" follow-ups were attached.
