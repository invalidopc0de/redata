# Timeseries Ingest & Visualization — Preliminary Design Review

> **Frozen record** (review records survive as of review day; only action
> closures may be appended). Living design: [`design.md`](design.md); current
> IDs: [`docs/requirements.md`](../../requirements.md).

Date: 2026-12-05
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ 2026-12-05 (revised baseline, commit `3324862`
plus delta)

## Requirements baseline presented

- Stories: the timeseries UI stories as captured then (US-ts.* in
  [`docs/user-stories.md`](../../user-stories.md))
- Requirements: the timeseries baseline — 12 functional, 6 interface, 7
  non-functional (current IDs in [`docs/requirements.md`](../../requirements.md))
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
| 1 | Ingest transport: why not gRPC streaming? | Revised after requirements rounds: D10 (client-edge buffered Parquet flushes over plain HTTP), D11 (idempotent client-minted chunk_id), D12 (Python reference client hiding GraphQL) added; requirements REQ-ts.ingest-paths, REQ-ts.runinfo-telemetry, REQ-docs.contract, REQ-ts.python-client, REQ-ts.idempotent-chunk, REQ-api.upload, REQ-db.migration-ts plus dataflow, spikes, tests, and contracts updated (commit `3324862`); delta re-presented |

## Outcome

**Pass** — delta re-presented; user passed.
