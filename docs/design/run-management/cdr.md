# Run Management & Properties (Core Slice) — Critical Design Review

> **Frozen record** (only action closures / the verification addendum may be
> appended). Living design: [`design.md`](design.md); living traceability
> matrix: [`docs/test-plan.md`](../../test-plan.md).

Date: 2026-12-05
Participants: Mark Saunders (approver), OpenCode agent
Design reviewed: design.md @ 2026-12-05 (implemented slice, post-Blueprint
UI switch)

## Requirements since the PDR baseline

| Story / Requirement | Change since PDR | Where recorded |
| ------------------- | ---------------- | -------------- |
| REQ-frontend.wired | UI framework Mantine 7 → Blueprint.js 6 per explicit user requirement ("keyboard optimized, clean but information dense"); stories captured first (deviation 11) | design.md → Implementation deviations |
| REQ-docs.contract | Docusaurus docs site added mid-implementation per user request (deviation 9) | design.md → Implementation deviations |
| (process) | Automated Playwright e2e + axe added beyond the plan's manual smoke (deviation 14); headless-DOM verification (deviation 10, superseded by 14) | design.md → Implementation deviations |
| (implementation) | Deviations 1–8, 12–13: optional default config file, GetRun store bug fix, Docker image fixes, Go 1.23→1.26, urql v5 API, codegen plugin set, tools.go build tag, Vite proxy override, SPA fallback stale-snapshot fix, urql network-only | design.md → Implementation deviations |

## Presented

- What was built and how it maps to each requirement: the frozen
  traceability table below — all rows pass.
- Deviations from the approved design: design.md → "Implementation
  deviations" (1–14); no changes to the approved dataflow, interface
  contracts, or the store's eager-loading/no-N+1 invariant.
- Deliberately left out / deferred: the out-of-scope list (now consolidated
  in `docs/requirements.md`).

## Questions and feedback

| # | Question / feedback | Resolution |
| - | ------------------- | ---------- |
| 1 | Two cosmetic layout issues found during review (table width, Set-button baseline) | Fixed during review; cosmetic, no design change |

## Outcome

**Pass** — user reviewed the implemented slice (Blueprint UI, e2e suite,
deviations 1–14) and passed.

## Actions

| # | Action | Owner | Status | Closed |
| - | ------ | ----- | ------ | ------ |
| — | None | — | — | — |

## Verification addendum (Phase 6)

**Complete — 2026-12-05.** 51 Go tests (unit + 12 integration vs
postgres:14), 24-check API smoke (`scripts/smoke.py`), 6/6 Playwright e2e
(journeys + axe WCAG 2.x AA), strict tsc/vite/eslint clean, docs site
builds, Docker image built and run-verified. Traceability: all rows pass
(table frozen below). Results log: [`docs/test-plan.md`](../../test-plan.md).

## Requirements traceability (CDR, 2026-12-05)

<!-- The matrix as presented at CDR, expressed in the current REQ- ID scheme
(the original per-slice IDs were retired in the 2026-12-05 docs restructure;
they remain recoverable from git history). Living matrix: docs/test-plan.md. -->

| Requirement | Verifying test(s) | Status | Rationale if untested |
| ----------- | ----------------- | ------ | --------------------- |
| REQ-runs.create | `store.TestRunLifecycle`, `TestRunWithSystem`, `TestRunUnknownSystem`; `graph.TestCreateRunHappyPath`, `TestCreateRunUnknownSystem`, `TestCreateRunInvalidSystemID`; handler `TestFullRunLifecycleOverGraphQL`; `scripts/smoke.py` "createRun"; browser DOM (Home renders created run) | pass | |
| REQ-runs.rename | `store.TestRunLifecycle` (update); `graph` resolver tests; smoke "updateRun" | pass | |
| REQ-runs.delete | `store.TestDeleteRunCascadesProperties`, `TestRunLifecycle`; smoke "deleteRun", "properties cascade-deleted with run" | pass | |
| REQ-runs.list | `store.TestListRunsOrderAndPaging`, `TestListRunsPreloadsProperties`; `graph.TestRunsClampLimitAndOffset`, `TestRunsEmptyListIsNotNull`, `TestRunQueryMissingIsNull`; smoke "runs list", "oversized limit clamped" | pass | |
| REQ-props.manage | `store.TestPropertyUpsert`, `TestPropertyUpdateAndDelete`, `TestPropertyUnknownRun`, `TestGetRunPreloadsProperties`; `graph` property tests; handler lifecycle; smoke "upsert"/"updateRunProperty"/"deleteRunProperty"; browser DOM (RunInfo renders properties) | pass | |
| REQ-systems.minimal | `store.TestSystemCreateAndList`, `TestSystemDuplicateName`; `graph.TestCreateSystem*`; smoke "createSystem", "duplicate system", "systems list" | pass | |
| REQ-frontend.wired | `tsc -b` (strict) + `vite build` + `eslint` clean; Playwright e2e: lifecycle journey drives every mutation (create, property upsert/update/delete, rename, delete) through the real UI, search + not-found states, axe WCAG 2.x AA scans; vite dev proxy returns real GraphQL through :5173 | pass | |
| REQ-env.dev | `docker build` succeeds; `docker run` (non-root, env-only config) passes the full `scripts/smoke.py` suite incl. static serving; local `go run` workflow verified; k8s/skaffold: recorded in the review record | pass | |
| REQ-docs.contract | `docs/site`: `yarn build` succeeds (broken links throw); `yarn sync-schema` regenerates the schema page; policy codified in `docs/site/docs/docs-policy.md`; every documented claim maps to a row above | pass | |
| REQ-api.graphql | handler lifecycle + error tests; smoke suite; generated docs page matches `schema.graphqls` (sync script) | pass | |
| REQ-db.schema | integration tests apply migrations on a real postgres:14 and exercise every table/constraint (unique, FK, cascade) | pass | |
| REQ-config.file-env | `config` unit tests (parse, overrides, defaults, validation, DSN escaping, missing-default-file); container run uses env-only config | pass | |
| REQ-api.http | `server` httptest tests (routing, SPA fallback, traversal, no-listing); smoke static checks; browser DOM through the real mux | pass | |
| REQ-security.no-auth | smoke suite runs unauthenticated by design | pass | |
| REQ-repo.conventions | every commit passes gitlint (types/body rules) + pre-commit hooks | pass | |
| REQ-startup.fail-fast | config validation unit tests; store.Open error paths return wrapped errors that `cmd` turns into `log.Fatalf`; missing-DB startup observed failing fast during smoke debugging | pass | DB-down *mid-flight* path verified by inspection only (its error mapping is unit-tested) |
| REQ-testing.no-docker | `go test ./...` run repeatedly with integration tests skipped (no `REDATA_TEST_POSTGRES_URL`) | pass | |
