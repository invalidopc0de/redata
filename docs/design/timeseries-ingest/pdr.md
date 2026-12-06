# Timeseries Ingest & Visualization — Preliminary Design Review

> **Frozen record** (review records survive as of review day; only action
> closures may be appended). IDs below use the pre-restructure FR-/IR-
> scheme as presented; they map to the current REQ- IDs in
> [`docs/requirements.md`](../../requirements.md) (appendix). Living design:
> [`design.md`](design.md).

Date: 2026-12-05
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ 2026-12-05 (revised baseline, commit `3324862`
plus delta)

## Requirements baseline presented

- Stories: US-7…US-13 (timeseries-user-stories.md as it stood then; now
  [`docs/user-stories.md`](../../user-stories.md) — US-ts.*, migration map
  in its appendix)
- Requirements: FR-1…FR-12, IR-1…IR-6, NFR-1…NFR-7 (now REQ- IDs — mapping
  in `docs/requirements.md`)
- Changes requested during this review: the first presentation was challenged
  on ingest transport; the revised baseline added the client-side decisions
  below (see Questions and feedback).

## Presented

- Approach and key tradeoffs: Trino + Iceberg + SeaweedFS lakehouse with one
  table per run; three ingest paths (client-library streaming, REST file
  upload, browser upload UI) into one async job pipeline; GraphQL `series`
  query with server-side downsampling; dygraphs Explore page; Python
  reference client hiding GraphQL. Decisions D1–D12: see design.md →
  "Options considered".
- Dataflow diagram: design.md → "Data flow"
- Interface contracts: design.md → "Interface contracts"
- Draft test plan: design.md → "Test strategy" (later consolidated into
  [`docs/test-plan.md`](../../test-plan.md))
- Risks, spikes, and learnings: design.md → "Spikes and unknowns"

## Questions and feedback

| # | Question / feedback | Resolution |
| - | ------------------- | ---------- |
| 1 | Ingest transport: why not gRPC streaming? | Revised after requirements rounds: D10 (client-edge buffered Parquet flushes over plain HTTP), D11 (idempotent client-minted chunk_id), D12 (Python reference client hiding GraphQL) added; FR-1/8/10/11/12, IR-2/3, dataflow, spikes, tests, contracts updated (commit `3324862`); delta re-presented |

## Outcome

**Pass** — delta re-presented; user passed.
