# Timeseries Ingest & Visualization — Critical Design Review

> **Frozen once held** (review records survive as of review day). Living
> design: [`design.md`](design.md); living traceability matrix:
> [`docs/test-plan.md`](../../test-plan.md).

Date: 2026-12-06 (held; approved)
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ `f405795` (decisions D1–D12, deviations 1–13,
streams/time-domains future direction)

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

Presented 2026-12-06 (OpenCode agent → Mark Saunders). Scope: slice 2 —
Parquet telemetry ingest into the Trino+Iceberg+SeaweedFS lakehouse, the
`/explore` UI, and the RunInfo Telemetry section.

1. **Design + deviations.** design.md decisions D1–D12 implemented as designed;
   13 implementation deviations recorded (table above), all live-verified —
   none is a scope change; each is a discovered constraint or a11y/tooling
   finding. The streams/time-domains product direction (REQ-stream.*,
   REQ-ts.plot-axis) is recorded as future direction with its five design seams
   (design.md → "Future direction"); no slice scheduled, this slice's schema
   unchanged by it.
2. **Code review record.** Two rounds, independent reviewer
   (review.md): round 1 whole-slice — 0 blockers / 2 majors / 5 minors / 5 nits,
   11 fixed across four commits; round 2 closure verification — **pass**, all 11
   closed with evidence, one new minor (R2-1, a race the fixes surfaced) fixed
   at the root the same day. Cumulative: 13 findings, 12 fixed, 1 deferred.
3. **Verification.** Frozen addendum below: Go unit + real-Postgres integration
   suites, 46 frontend unit tests, Playwright e2e 17/17 on the dev path
   (vite → proxy) and the production path (Go-served `dist`), axe WCAG 2.x AA
   scans, lint/tsc/prettier gates.
4. **Decision 1 — R-8 deferral (acceptance requested).** Non-null
   `RunChannel.run` / `IngestJob.run` relation fields are never populated
   (querying `.run` errors). Disposition: defer, fixing both alongside the
   slice-1 `RunProperty.run` precedent when the GraphQL schema grows for
   streams/time-domains. No client queries these fields today. Round-2 reviewer
   judged the deferral sound. **Needs Mark's acceptance.**
5. **Decision 2 — no-auth posture (confirmation requested).** The slice ships
   with no authentication/authorization: the API and UI are open on the network.
   This matches the documented dev posture and the agreed sequence (auth slice
   after the auth-aware client v1, before phase-2 objects). The product
   direction is "across the company" (all vehicles/teams), which makes auth
   eventually mandatory — confirming that the open posture is acceptable for
   the dev/preview environments only, and that production deployment waits for
   the auth slice. **Needs Mark's confirmation.**

## Outcome

**Approved** (2026-12-06). The slice meets its design and requirements; review
and verification are complete (register: [`review.md`](review.md); frozen
evidence: addendum below). Two decisions recorded:

1. **R-8 deferral — accepted.** The non-null `RunChannel.run` / `IngestJob.run`
   relation fields stay unpopulated in this slice. Fixing them alone would diverge
   from the slice-1 `RunProperty.run` precedent the disposition wants resolved
   together, and the GraphQL schema grows for streams/time-domains (REQ-stream.*)
   anyway — the fix batches with that schema work. No client queries these fields
   today. Tracked as a deferred finding in `review.md`.
2. **No-auth posture — confirmed dev-only.** The slice ships open (no
   authn/authz); acceptable for dev/preview only. **Standing constraint: no
   production deployment before the auth slice** (REQ-auth.enforcement). The
   product direction is "across the company", so auth is mandatory before any
   production use; REQ-security.no-auth holds only on the trusted internal
   network.

## Actions

- [x] R-8 deferral recorded + accepted — batch the fix with the streams schema
      work (`review.md`).
- [x] Slice-2 requirement statuses in `docs/requirements.md` flipped to
      implemented (the CDR gate the "proposed until CDR/merge" rule held on has
      passed).
- [ ] **Standing constraint:** hold production deployment until the auth slice
      (REQ-auth.enforcement) — recorded in the requirements change log.
- [ ] Merge `feature/timeseries-ingest` → `develop` (fast-forward; `develop` @
      `e541ddc` is an ancestor) at the maintainer's discretion; `master` stays
      behind until a release.

## Verification addendum (frozen at CDR — 2026-12-06)

Per [`docs/test-plan.md`](../../test-plan.md) → "Verification records", no
results log is committed; this section is the slice's frozen verification
record at review day. Final tree: `feature/timeseries-ingest` @ `f2888f1`
(backend base `e541ddc`, frontend base `2a7cd1d`).

**Backend (redata-server/):**

- `go build ./...`, `go vet ./...`, `go test ./...` green (unit).
- Store/pipeline integration suites green against real Postgres 14
  (`redata_test` db via port-forward; the live cluster db was not touched —
  the tests truncate app tables): cumulative channel-stats upsert,
  cross-run chunk conflict (409), job failure paths.
- Live-verification of the ingest pipeline against the compose stack and the
  k8s/skaffold stack (smoke script, timezone-skew fix, upload → Trino/Iceberg →
  query round-trip).

**Frontend (redata-frontend/):**

- 46/46 Vitest unit tests (transforms, ChannelTree, Splitter, ExploreInspector,
  UploadTelemetryDialog, TelemetrySection polling).
- Playwright e2e **17/17 on the dev path** (vite → proxy) and **17/17 on the
  production path** (Go-served `dist`) on the final tree — the production run
  followed a `skaffold run` rebuild/redeploy. Includes the plot failure-recovery
  test (failed add/remove leave no dead ends) and axe WCAG 2.x AA scans on
  `/explore` and RunInfo telemetry.
- Gates: eslint 0 errors (2 known upstream registry warnings), `tsc -b` clean,
  `prettier --check` clean.

**Code review:** two rounds, independent reviewer — round 1 whole-slice
(0 blockers / 2 majors / 5 minors / 5 nits; 11 fixed), round 2 closure
verification (**pass**; R2-1 fixed at the root). Full register and closure
evidence: [`review.md`](review.md).

**Known residual gaps (carried, disclosed):**

- R-1's decimal cast is SQL-shape/unit tested only — no decimal fixture exists
  against live Trino. If decimal channels become common, add a fixture.
- gqlgen Int64 marshaling, Python client (not written — out of scope), and
  worker-pool concurrency windows reasoned about, not exercised.
