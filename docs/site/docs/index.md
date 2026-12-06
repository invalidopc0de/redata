---
sidebar_position: 1
slug: /
---

# reData Overview

reData is a self-hosted centralized data storage service for hardware test
data. The goal: one place to store and retrieve the artifacts of test
campaigns — runs and their metadata first, with blobs and timeseries to
follow — so review teams can find, inspect, and correlate what happened
during a test.

> **These docs are a contract.** Everything here describes a feature that
> exists in this repository and is verified to work, with the verification
> noted. Planned features live in the [README roadmap](https://github.com/invalidopc0de/redata#roadmap)
> and are deliberately *not* documented here. See the
> [docs policy](docs-policy.md) for the full rules.

## What works today

| Feature | Status | Verified by |
| --- | --- | --- |
| Run management API (create, rename, delete, get, list) | ✅ working | Go unit + integration tests against PostgreSQL 14; end-to-end HTTP smoke suite against a running server |
| Run key/value properties API (upsert, update, delete, list) | ✅ working | Same as above, plus upsert and cascade-delete integration tests |
| Systems API (create, list; optional run association) | ✅ working | Same as above |
| GraphQL HTTP surface (`/query`, `/playground`) | ✅ working | httptest routing tests; live HTTP checks |
| Static frontend serving with SPA fallback | ✅ working | httptest tests; live HTTP checks (index, deep links, assets) |
| Web UI (Home, Search, RunInfo) | ✅ working | Production build (strict `tsc`, Vite) and ESLint clean; Playwright e2e suite (full user journeys + axe WCAG 2.x AA scans) against a running server |
| Docker image (frontend + server, one container) | ✅ building & running | `docker build` + `docker run` with env-var config, exercised by the HTTP smoke suite |

Verification evidence lives in the repo: `go test ./...` (unit; integration
tests activate with `REDATA_TEST_POSTGRES_URL`), `yarn lint` / `yarn build` /
`yarn test:e2e` in `redata-frontend/`, and the test strategy in
[docs/design/run-management-design.md](https://github.com/invalidopc0de/redata/blob/feature/runs-and-properties/docs/design/run-management-design.md).

## Not implemented (roadmap)

Blob upload/download, timeseries (CSV/Parquet) upload and plotting, run
badges, authentication, server-side search, and system management beyond
create/list. The GraphQL schema already carries inert `Blob`/`RunTag`
placeholders for these; nothing queries them yet.

## Where to go next

- **[GraphQL API](api/index.md)** — conventions, [queries](api/queries.md),
  [mutations](api/mutations.md), and the [raw schema](api/schema.md)
- **[Architecture](architecture.md)** — how the pieces fit together
- **[Development](development.md)** — running reData locally
- **[Docs policy](docs-policy.md)** — the contract rules
