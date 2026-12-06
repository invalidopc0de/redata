# Timeseries Ingest & Visualization — Critical Design Review

> **Frozen once held** (review records survive as of review day). Living
> design: [`design.md`](design.md); living traceability matrix:
> [`docs/test-plan.md`](../../test-plan.md).

Date: (pending — CDR not yet held)
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ (pending)

## Requirements since the PDR baseline

Implementation deviations recorded so far (backend implemented + live-verified
against the compose stack and the k8s/skaffold stack; frontend implemented +
verified — Vitest unit layer and Playwright e2e green on the dev and
production paths):

| Story / Requirement | Change since PDR | Where recorded |
| ------------------- | ---------------- | -------------- |
| REQ-ts.plot-query | Plot bucketing pins UTC (`with_timezone(ts, 'UTC')`) — session-zone skew found in live verification (deviation 1) | design.md → Implementation deviations |
| REQ-api.graphql-timeseries | RFC3339 string timestamps, not a DateTime scalar (deviation 2); `Series.values` nullable elements so gaps serialize as null (deviation 3); `Int64` scalar for sizeBytes/rowCount (deviation 4); resolver helpers in graph/convert.go survive gqlgen regeneration (deviation 6) | design.md → Implementation deviations |
| REQ-engine.trino | `trino.user` config injected as X-Trino-User (deviation 5) | design.md → Implementation deviations |
| REQ-ts.explore-page (frontend) | urql client forces POST so queries stay out of access logs and e2e capture is deterministic (deviation 7); channel tree restructured to row-only treeitems + sibling `role="group"` via `aria-owns` (axe `label-content-name-mismatch` + click-center hit-testing) (deviation 8); accessible-name composition convention — direct text-node separators, `aria-hidden` spinners inside labeled controls (deviation 9); dygraphs v2 findings — no `zoomEnabled` option, two native canvases, DOM axis labels, `labelsUTC` (deviation 12); jsx-a11y added with three documented pattern suppressions (deviation 13) | design.md → Implementation deviations |
| REQ-env.dev (deployment) | SeaweedFS `-volume.max=10` removed — staging + warehouse + `_meta` exhaust it and assignments then fail hard (deviation 10); Dockerfile server stage → `golang:1.27-bookworm`, go.mod requires ≥ 1.27 (deviation 11) | design.md → Implementation deviations |

## Presented

(pending)

## Outcome

(pending)

## Actions

(pending)

## Verification addendum (filled in during Phase 6)

(pending — this section is the slice's frozen verification record at review
day; per [`docs/test-plan.md`](../../test-plan.md) → "Verification records",
no results log is committed. Evidence gathered so far, to be frozen here at
CDR: backend live-verification (smoke_timeseries.py, Go suites,
timezone-skew fix) and frontend verification (43 Vitest unit tests; 16/16
Playwright e2e on the dev and production paths incl. axe WCAG 2.x AA; k8s
stack redeployed via `skaffold run` with the full pipeline live in-cluster))
