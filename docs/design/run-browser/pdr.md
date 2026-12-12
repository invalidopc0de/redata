# Run browser — Preliminary Design Review

Date: 2026-12-09
Participants: Mark Saunders (approver), main session (author)
Design reviewed: design.md @ 471ad6a

## Requirements baseline presented

- Stories: US-runb.find, US-runb.tree, US-runb.inspect, US-runb.saved-views
  (`docs/user-stories.md`, "Stories — run browser")
- Requirements: REQ-runb.groups, REQ-runb.discover, REQ-runb.browse,
  REQ-runb.saved-views, REQ-runb.deeplink (`docs/requirements.md`)
- Changes requested during this review: none. The direction-round answers
  (per-parent name uniqueness; migration-seeded tree with no management UI
  in v1; flat GraphQL groups + systems with client assembly; groupId
  subtree-rollup filter on the runs query) and the approved live mockup
  were captured before the review and are part of the approved baseline.
  The non-carded calls (offset/limit pagination v1, ILIKE name search,
  property exact-match semantics, client-side cross-filtered facet counts
  over the bounded metadata fetch with surfaced truncation) were presented
  flagged for veto; none cast.

## Presented

- Approach and key tradeoffs: the two-pane browser replaces the flat runs
  list + details-page navigation — left, the discovery pane (search, saved
  views, date quick-ranges, property facets with cross-filtered counts,
  recent-runs smart list, SystemGroup tree with counts); right, run details
  (RunInfo lifted whole + a "Found via" provenance block whose association
  links apply filters). SystemGroup: recursive groups, one-to-many system
  membership, per-parent name uniqueness (partial index for roots),
  deletion orphans-never-cascades, runs stay on systems. The scale story is
  honest: server-side run filters + recursive-CTE subtree rollups; bounded
  metadata fetch (5000-row cap) with client-side cross-filtered facet
  counts; truncation always surfaced; no Elasticsearch-class
  infrastructure; server-side aggregation deferred with a named trigger.
  Tradeoffs: client-side facets over server aggregation (scale doesn't
  justify it); flat GraphQL over a nested systemTree (additive, consistent
  with the existing surface); migration-seeded tree over admin CRUD (deploy
  data; management is a deferred slice); offset/limit over cursors (1000s
  of rows); localStorage over server persistence for saved views (no
  identity until auth). Detail in design.md.
- Mockup: the approved live two-pane mockup (chat, 2026-12-09) — the shell
  spec including its compact type scale (design.md D4).
- Interface contracts: design.md → D2 (GraphQL shape)
- Draft test plan: not yet in `docs/test-plan.md` — the REQ-runb.*
  traceability rows get drafted at slice start (Vitest for tree assembly /
  facet math / URL state; Playwright journeys for search/facets/selection/
  deep links; axe on the tree semantics).
- Risks, spikes, and learnings: metadata-fetch cap truncation (mitigation:
  surfaced cap + the named aggregation trigger); Postgres NULL-parent
  uniqueness hole (mitigation: partial unique index on root names); the
  group tree is deploy data (mitigation: empty migration + a documented
  seed path); frontend lane overlap with annotations (mitigation: sequence
  after annotations — the browser touches Home/RunInfo, not the row-plot
  files).

## Verdict

**PASSED** — Mark Saunders, 2026-12-09 (chat: "pass!").

Design frozen as presented. Implementation waits for its queue slot after
the annotations slice. The direction-round record and mockup approval live
in `docs/design/row-plot/review.md` ("Shape APPROVED", "Direction round
ANSWERED") and the requirements change log.
