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
| 1 | 2026-12-06 | `41adf2c..3bf1ba7` — backend chunk, 4 commits: `8cdd0a1` feat(store) migration 00003 + frozen-definition store + resolve-by-ids · `e7475ba` feat(graph) GraphQL surface (capture/get/rename + validation) · `1d0405c` chore(scripts) smoke round-trip (unrun by design; CDR runs it) · `3bf1ba7` docs(site) regenerated schema page | pending | — |

## Findings

| ID | Round | Severity | Location | Finding | Refs | Disposition | Status |
| -- | ----- | -------- | -------- | ------- | ---- | ----------- | ------ |

_(round 1 pending)_

## Gate

- [ ] All blockers fixed (or user-approved deferrals recorded)
- [ ] All majors fixed, or deferred with rationale presented at CDR
- [ ] All minors/nits dispositioned
- Escalated to user: none

**Gate passed:** — CDR may proceed.
