# Plot Snapshots (plot-link) — Code Review Register

> Living during review rounds; freezes once the Phase 5 gate passes. The CDR
> cites this register.

Feature branch: `feature/plot-link` (base `41adf2c`) — reviewed
commit-by-commit in small batches; see Rounds
Reviewer: `coder` subagent (aptnet-ai/qwen4-35b-a3b) — independent, detection-only
Reviewed against: design.md @ 2026-12-06 (Approved; includes
"Implementation deviations"), `docs/requirements.md` (REQ-ts.plot-link,
REQ-ts.explore-deeplink, REQ-db.migration-snapshots, REQ-api.graphql-snapshots),
`docs/user-stories.md` (US-ts.snapshot server behavior; US-ts.snapshot-explore
loud-failure semantics), `docs/test-plan.md` (planned TEST-ts.plot-link)

## Rounds

| Round | Date | Diff | New findings (B/M/m/N) | Open at round end |
| ----- | ---- | ---- | ---------------------- | ----------------- |
| 1 | 2026-12-06 | `41adf2c..3bf1ba7` — backend chunk, 4 commits: `8cdd0a1` feat(store) migration 00003 + frozen-definition store + resolve-by-ids · `e7475ba` feat(graph) GraphQL surface (capture/get/rename + validation) · `1d0405c` chore(scripts) smoke round-trip (unrun by design; CDR runs it) · `3bf1ba7` docs(site) regenerated schema page | 0/0/1/2 | all three dispositioned and fixed same-day in `0c5b4c5`; closure re-verification rides the next round (frontend batch) |
| 2 | planned | frontend chunk batch + closure verification of CR-1-1/2/3 (`0c5b4c5`) | pending | — |

## Findings

| ID | Round | Severity | Location | Finding | Refs | Disposition | Status |
| -- | ----- | -------- | -------- | ------- | ---- | ----------- | ------ |
| CR-1-1 | 1 | minor (gap) | `graph/convert.go` (`maxSnapshotChannels = 100`) vs `internal/series/series.go` (`MaxChannels = 20`) | The snapshot cap exceeded the series replay bound: a 21–100-channel snapshot could be created but never replayed (the open-time re-query is one `series` call, which rejects >20). UI cannot produce one (capture requires a successful series query); reachable only via direct API use. Design-level gap — D10 chose 100 without discussing the open path. | D10, D2, REQ-ts.plot-link; US-ts.snapshot-explore | fixed in `0c5b4c5`: cap aligned to `series.MaxChannels`; design D10 rewritten with the rationale (an unsplottable snapshot is now structurally impossible) | closed |
| CR-1-2 | 1 | nit | `scripts/smoke_timeseries.py` (metadata-equality ts assertions) | String comparison across two converters with different UTC normalization (`RunChannel.tsMin` pre-existing without `.UTC()`; `PlotSnapshotChannel` normalizes) — same instant can render differently on a non-UTC stack → spurious smoke failure. | smoke script; REQ-testing conventions | fixed in `0c5b4c5`: compares parsed instants (`parse_ts` helper) | closed |
| CR-1-3 | 1 | nit | `graph/convert.go` (`clampSnapshotBuckets`) | Clamp rules duplicated from the series package; a future policy change there would silently diverge capture from replay, breaking D10's "open-time re-query is identical to what was captured" guarantee. | D10 | fixed in `0c5b4c5`: `series.ClampBuckets` exported and shared by the query path and capture | closed |

## Notes

- **CDR prerequisite (round-1 gap):** `scripts/smoke_timeseries.py` has never
  run — the deleted-run resistance check is the live proof of the no-FK
  guarantee and D2's loud failure, and the test plan names it as the
  centerpiece. It must run against the live stack before/at CDR (the
  author-time gate was `py_compile` + the env-gated Go integration suite,
  both green; the backend deploy smoke on 2026-12-06 verified create/get/
  rename/unknown-code/unknown-id live via GraphQL probes).
- Frontend-chunk test items (Playwright baseline round-trip, Vitest
  seeding/rename/`?run=`, axe scans, the `reloadAtRange` rollback fix) are
  absent by scope — they belong to round 2's diff.
- Pre-existing issues the round did not count (recorded for whoever touches
  those lines next): `toModelRun`/`toModelRunChannel`/`toModelIngestJob`
  render timestamps without UTC normalization (the new snapshot code is
  strictly more correct); the series service resolves channels one-by-one
  (the capture path's batched query is better); the smoke script's
  hardcoded `localhost:18090` + `/tmp/fixture600.parquet`.

## Gate

- [ ] All blockers fixed (or user-approved deferrals recorded)
- [ ] All majors fixed, or deferred with rationale presented at CDR
- [ ] All minors/nits dispositioned
- Escalated to user: none

**Gate passed:** — CDR may proceed.
