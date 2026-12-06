# Timeseries Ingest & Visualization — Critical Design Review

> **Frozen once held** (review records survive as of review day). IDs here
> use the current REQ- scheme; the PDR record's pre-restructure FR-/IR- IDs
> map via [`docs/requirements.md`](../../requirements.md) appendix. Living
> design: [`design.md`](design.md); living traceability matrix:
> [`docs/test-plan.md`](../../test-plan.md).

Date: (pending — CDR not yet held)
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ (pending)

## Requirements since the PDR baseline

Implementation deviations recorded so far (backend implemented + live-
verified against the compose stack; frontend pending story approval):

| Story / Requirement | Change since PDR | Where recorded |
| ------------------- | ---------------- | -------------- |
| REQ-ts.plot-query | Plot bucketing pins UTC (`with_timezone(ts, 'UTC')`) — session-zone skew found in live verification (deviation 1) | design.md → Implementation deviations |
| REQ-api.graphql-timeseries | RFC3339 string timestamps, not a DateTime scalar (deviation 2); `Series.values` nullable elements so gaps serialize as null (deviation 3); `Int64` scalar for sizeBytes/rowCount (deviation 4); resolver helpers in graph/convert.go survive gqlgen regeneration (deviation 6) | design.md → Implementation deviations |
| REQ-engine.trino | `trino.user` config injected as X-Trino-User (deviation 5) | design.md → Implementation deviations |

## Presented

(pending)

## Outcome

(pending)

## Actions

(pending)

## Verification addendum (filled in during Phase 6)

(pending — backend live-verification evidence is recorded in
[`docs/test-plan.md`](../../test-plan.md): compose-stack e2e via
`scripts/smoke_timeseries.py`, Go suites, and the timezone-skew fix
verification)
