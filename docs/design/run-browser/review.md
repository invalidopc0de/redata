# Run browser — review register

Slice: two-pane run browser (search-first discovery, seeded group tree,
saved views, deep links). Design frozen at `design.md` (PDR passed);
amendments A1 (shared tree scaffold, in-slice) and A2 (implementation-
filled gaps) recorded there. Requirements: REQ-runb.*; stories
US-runb.find/tree/inspect/saved-views.

## Slice landing (2026-12-10)

Four commits on `feature/row-plot`, gates per commit (unit, app tsc,
lint), full e2e after the last:

| # | Commit | Scope | Gates |
|---|--------|-------|-------|
| 1 | `4c36b6a` | server: SystemGroup + faceted runs query | Go unit + 11 integration pass; FE baseline untouched |
| 2 | `4bc2ec2` | browser: two-pane browser replaces flat list | unit 377, tsc clean, lint 0 err |
| 3 | `763b3d4` | browser: cross-filtered facets + saved views | unit 397, tsc clean, lint 0 err |
| 4 | `23c8081` | browser: drill-in scope, journeys, a11y | unit 403, tsc clean, lint 0 err |

Final e2e (docker rebuild, :8080): **55/55** — baseline 44 plus 11 new
`run-browser.spec.ts` journeys; `run-management` (4) and `accessibility`
(2) translated in place from the old surfaces. Tests added: Go resolver
+6, Go integration +11, FE unit +62 (browserState, runMatch, treeModel,
facets, savedViews) after deleting 14 old-surface tests — net 355→403.

Orchestrator's independent gate re-run is pending the tree going quiet
(commit 5, below, is in flight).

## At-risk dispositions (orchestrator, 2026-12-10; Mark's review welcome)

1. **`snapshotCitations(runId): Int!` is not in frozen D2.**
   US-runb.inspect requires the citation count and D2 names no surface
   for it. Added additively (+ `CountCitingRun`, a JSONB scan); no
   existing caller affected. ACCEPTED; recorded as design amendment A2.
2. **Tree drill-in scope.** D4 lists `group`/`system` URL params but
   never says what sets them or whether clicking a group/system filters
   vs expands. Implementation reads row-click as set-scope-and-expand
   (file-browser "navigate into") via a pure `scopeForest` pruning to
   the selected branch. ACCEPTED; recorded as A2.
3. **Server `name`/`propertyKey`/`propertyValue` filters are API-only.**
   Search must match system names and property VALUES (server ILIKE
   covers run names only) and property selections OR within a key
   (server does a single exact pair), so the browser applies q + props
   client-side per D3's bounded-fetch facet model. The server filters
   are implemented and Go-tested (D2 requires them) but the browser
   uses the systemId/groupId/from/to subset. ACCEPTED.
4. **"New Run" dialog kept** (header button). The design is silent on
   creation; removing it would drop the UI's only create path and the
   lifecycle e2e. ACCEPTED.
5. **System-less runs surface only in Recent** — no system node to hang
   under, invisible in the tree while filtering. Edge case; real runs
   have systems. ACCEPTED as a known limitation.
6. **Recent stays user-controlled under filter/scope** so a run is never
   rendered twice (Recent mirror + system branch). ACCEPTED.
7. **timeseries "RunInfo telemetry" naming is stale** — those tests now
   run against the browser's detail pane via the `/run/:id` redirect and
   pass legitimately (the lifted TelemetrySection keeps its
   roles/labels). Cosmetic; left functionally untouched. ACCEPTED.

## Coverage note

The group tree ships EMPTY by design (D5: migration-seeded, deploy data,
no v1 mutation surface). US-runb.tree's "groups render with subtree
counts" AC is therefore covered by Go integration (subtree rollups) and
treeModel unit tests (client assembly) but NOT by e2e — there are no
groups in the deploy DB to drive. By design, not a conflict; an e2e
journey for groups becomes possible once a management surface or seeded
deploy data exists.

## Post-landing feedback (live test-drive, 2026-12-10)

Mark, on the running build, two cuts (design amendment A3):

1. The property facet wall removed for now — demo property values are
   free-text notes and the discovered-key chips truncate into noise;
   cross-filtered facets pay off only with short-enum values. Search
   keeps property-value matching; saved-view presets may still carry
   property pairs (the active-filter bar shows them as removable
   chips); date ranges, recents, tree unchanged. Re-add candidate when
   deploy data shows the value shape.
2. The visible "Runs" page heading removed — it duplicates the nav tab
   and diverges from Explore's sr-only h1.

Both land in the pre-review follow-up round (with the row-plot
navigator visual batch), after commit 5, so the code-review gate and
CDR see the shipped shape. The facet e2e journeys in
run-browser.spec.ts translate in the same round.

## Open

- **Commit 5 — shared tree scaffold (amendment A1)** dispatched
  2026-12-10: one scaffold (roles/aria, keyboard model, lazy-expand
  contract, row shell) shared by ChannelTree and RunTree, behavior-
  preserving for the channel tree. Not part of the four-commit landing.
- Orchestrator's independent gate re-run at commit-5 landing.
- Then, per workflow: independent code review, then CDR.
