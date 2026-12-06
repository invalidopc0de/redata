# Run Management & Properties (Core Slice) — Preliminary Design Review

> **Frozen record** (review records survive as of review day; only action
> closures may be appended). IDs below use the pre-restructure FR-/IR-/NFR-
> scheme as presented; they map to the current REQ- IDs in
> [`docs/requirements.md`](../../requirements.md) (appendix). Living design:
> [`design.md`](design.md).

Date: 2026-12-04
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ 2026-12-04 (branch `feature/runs-and-properties`)

## Requirements baseline presented

- Stories: US-1…US-6 (frontend-user-stories.md as it stood then; now
  [`docs/user-stories.md`](../../user-stories.md) — US-runs.* /
  US-props.manage, migration map in its appendix)
- Requirements: FR-1…FR-9, IR-1…IR-4, NFR-1…NFR-4 (now REQ- IDs — mapping
  in `docs/requirements.md`)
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
