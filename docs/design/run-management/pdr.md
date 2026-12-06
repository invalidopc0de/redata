# Run Management & Properties (Core Slice) — Preliminary Design Review

> **Frozen record** (review records survive as of review day; only action
> closures may be appended). Living design: [`design.md`](design.md); current
> IDs: [`docs/requirements.md`](../../requirements.md).

Date: 2026-12-04
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ 2026-12-04 (branch `feature/runs-and-properties`)

## Requirements baseline presented

- Stories: the six slice-1 frontend stories as captured then (now US-runs.* /
  US-props.manage in [`docs/user-stories.md`](../../user-stories.md))
- Requirements: the slice-1 baseline — 9 functional, 4 interface, 4
  non-functional (current IDs in [`docs/requirements.md`](../../requirements.md))
- Changes requested during this review: none

## Presented

- Approach and key tradeoffs: repair the Go-server switch (stale Rust
  Dockerfile, broken skaffold loop) and deliver roadmap items 1–2 end to
  end — run management + run key/value properties — across schema, Postgres
  (goose), gqlgen resolvers, and frontend; minimal system support so
  `Run.system` works. Decisions D1–D7: see design.md → "Options considered".
- Dataflow diagram: design.md → "Data flow"
- Interface contracts: design.md → "Interface contracts"
- Draft test plan: design.md → "Test strategy" (later consolidated into
  [`docs/test-plan.md`](../../test-plan.md))
- Risks, spikes, and learnings: design.md → "Spikes and unknowns"

## Questions and feedback

| # | Question / feedback | Resolution |
| - | ------------------- | ---------- |
| — | None recorded | — |

## Outcome

**Pass** — user approved as designed; D1–D7 all accepted; no follow-up
actions.
