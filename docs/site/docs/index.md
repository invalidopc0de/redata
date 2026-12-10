---
sidebar_position: 1
slug: /
---

# re:Data Overview

re:Data is a self-hosted centralized data storage service for hardware test
data. The goal: one place to store and retrieve the artifacts of test
campaigns — runs and their metadata, high-volume timeseries telemetry
(Parquet into a Trino/Iceberg/SeaweedFS lakehouse), and the plots and
snapshots review teams build from them; blobs and automation surfaces follow
the roadmap.

> **These docs are a contract.** Everything here describes a feature that
> exists in this repository and is verified to work, with the verification
> noted. Planned features live in the [README roadmap](https://github.com/invalidopc0de/redata#roadmap)
> and are deliberately *not* documented here. See the
> [docs policy](docs-policy.md) for the full rules — including the standing
> rule that a feature counts as complete only when it is tested **and**
> documented in the [user guide](guide/index.md).

## What works today

| Feature | Status | Verified by |
| --- | --- | --- |
| Run management — UI (Home/RunInfo: create, rename, delete-with-confirmation, properties CRUD) + API; systems with immutable run association | ✅ working | Go unit + integration tests against PostgreSQL 14; Playwright e2e + axe WCAG 2.x AA scans |
| GraphQL HTTP surface (`/query`, `/playground`) | ✅ working | httptest routing tests; live HTTP checks |
| Timeseries ingest — Parquet via browser UI, REST, or the Python client through Trino/Iceberg/SeaweedFS; async jobs; additive channel evolution (a run's table widens as files arrive) | ✅ working | Go pipeline + store integration tests; e2e upload → job → plot journeys; client integration suite against a live stack |
| Streams + qualified channel names — runs → streams → channels; `<stream>.<channel>` unique identity; collision pre-checks fail loud before load | ✅ working | Go store/pipeline/graph tests (incl. the `00006` backfill and additive-evolution cases); client integration (`test_streams.py`); review register rounds 1–5 frozen (`docs/design/stream-hierarchy/`) |
| Message-level dedup — reserved `(stream_id, msg_id)` pairs, MERGE first-writer-wins, per-run serialization, `deduplicatedRows` observability | ✅ working | Client integration suite (redundant uploaders); mechanism spike-verified on the pinned Trino 484 / Iceberg v2 stack |
| Explore — session-scoped channel tree (stream boundaries, merged qualified paths, per-stream lazy load), row-stack plotting (rows with per-row auto-scaled axes, shared cursor + lens, focus + fold controls, per-channel visibility toggles), wheel pan / modifier-wheel + drag zoom + range re-query with live gesture sync, run navigator, run-selector dialog, confirm-removal | ✅ working | Vitest unit layer; Playwright e2e on dev AND production paths; channel-tree suite; axe scans |
| Plot snapshots — immutable short-code capture (definition + range + buckets + zoom window), replay as an exploration baseline, re-capture branches | ✅ working | e2e round trips (capture → replay → branch → deleted-source); axe scans |
| Plot resolution — pixel-density bucket counts (one bucket per pixel column on live queries) with a per-bucket min/avg/max envelope; microsecond bucketing (1 µs floor) resolves sub-second zoom | ✅ working | Go bucket-math + Assemble + resolver tests; Vitest width-derivation + envelope layers; e2e request-capture (derive → freeze → replay); smoke envelope + sub-second-grid cases; live visual pass on the 5 kHz PF07 channel; review rounds 1–3 + CDR frozen (`docs/design/plot-resolution/`) |
| Microsecond timestamps end-to-end — `timestamp(6)` ingest/storage, the exact-integer epoch-µs query axis (`timestampsUs`), 1 µs bucket floor, catalog bounds at stored precision — plus sampled catalog channel statistics (sample rate, delta mean/spread, quantization step) as lazy, cached, additive nullable fields. Post-CDR follow-ons: the time axis scales labels and ticks with zoom depth — years down to microsecond clock-face fractions, nanosecond-tolerant — and the query wire carries µs bounds (six-digit RFC3339 `from`/`to`, snapshot echoes at stored precision, sub-µs lenses widened to the storage floor); the burst stress loader runs at 1 Msps, the precision the lakehouse supports | ✅ working | Go stats package (sampling SQL, cache-key lifecycle, singleflight coalescing) + store integration tests; graph/handler tests (fields over GraphQL, null contract); client pytest (exact-µs conversion, `timestampsUs` parsing, Parquet round-trip); e2e suite 32/32; live synthetic-channel verification (1 kHz grid + known-step comb) and campaign-scale stress benchmark; axis ladder + µs wire unit suites and a drag-zoom probe committed at 69 µs depth with no query errors; 1 Msps burst run 12/12 checks; verification record `docs/design/timestamp-precision/cdr.md` |
| Python client (`redata`) — live-push sessions with blocking backpressure, file/DataFrame upload with `wait()`, GraphQL-hiding query API, stream stamping | ✅ working | 77 unit tests (mocked HTTP); 12 integration tests against a live build; pyflakes clean; campaign-scale benchmark positioned as a release-time check |
| Static frontend serving with SPA fallback | ✅ working | httptest tests; live HTTP checks (index, deep links, assets) |
| Documentation site — the Docusaurus build baked into the server image, served same-origin at `/docs`, linked from the app header | ✅ working | Go docs-mount tests (clean URLs, 404 page, traversal containment); e2e docs spec; production image build |
| Docker image (frontend + server, one container) + Compose dev stack | ✅ building & running | `docker compose up -d --build`; the production-path e2e suite runs against the Go-served bundle |

Verification evidence lives in the repo: `go test ./...` from `redata-server/`
(unit; integration tests activate with `REDATA_TEST_POSTGRES_URL`);
`npx vitest run`, `npx tsc -b --force`, `npx eslint src`, and
`REDATA_E2E_BASE_URL=… bun run test:e2e` (dev and production paths) from
`redata-frontend/`; `pytest` + pyflakes from `clients/python/` (integration
activates with `REDATA_TEST_SERVER_URL`). The authoritative test plan —
traceability matrix — is `docs/test-plan.md`; design proposals, frozen PDR/CDR
records, and code-review registers live under `docs/design/`.

## Not implemented (roadmap)

Blob/raw-file artifacts per run, run review statuses (badges), lifecycle
webhooks, turnkey kubernetes analysis jobs, derived channels, timeseries CSV
upload, server-side search, authentication and access control (SSO, RBAC,
device enrollment, admin dashboard, audit log), and multi-timestamp time
domains (`REQ-stream.time-domains` — a recorded direction the current schema
deliberately does not design out). The GraphQL schema already carries inert
`Blob`/`RunTag` placeholders for the first items; nothing queries them yet.

## Where to go next

- **[User guide](guide/index.md)** — task-oriented: getting started, runs,
  ingest, explore & plot, the Python client
- **[GraphQL API](api/index.md)** — conventions, [queries](api/queries.md),
  [mutations](api/mutations.md), and the [raw schema](api/schema.md)
- **[Architecture](architecture.md)** — how the pieces fit together
- **[Development](development.md)** — running re:Data locally
- **[Docs policy](docs-policy.md)** — the contract rules
