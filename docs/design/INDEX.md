# reData — Design Index

| Feature | Folder | Status | Summary | Stories / requirements | Updated |
| ------- | ------ | ------ | ------- | ---------------------- | ------- |
| run-management | `run-management/` | implemented | Run management (create/rename/delete/list) + run key/value properties + minimal systems, wired end to end: schema → Postgres (goose) → gqlgen resolvers → shadcn/ui UI (Mira/Sky, dark) | US-runs.*, US-props.manage; REQ-runs.*, REQ-props.manage, REQ-systems.minimal, REQ-frontend.wired | 2026-12-05 |
| timeseries-ingest | `timeseries-ingest/` | implemented | Timeseries lakehouse: Parquet ingest (client-library streaming / REST upload / browser UI) through Trino + Iceberg + SeaweedFS via async jobs; GraphQL series queries with server-side downsampling; dygraphs Explore page; Python reference client hiding GraphQL | US-ts.*; REQ-ts.*, REQ-api.upload, REQ-engine.trino, REQ-storage.s3, REQ-data.parquet | 2026-12-06 |
| plot-link | `plot-link/` | implemented | Plot snapshots — capture the current `/explore` plot's definition (channels + labels as captured, queried range, buckets, and the zoom window as timestamps) as a short-code snapshot in Postgres (metadata only); opening it seeds Explore with that plot as an **exploration baseline** (recipient explores freely; edits never write back; a deleted source fails loudly, never silently); one-click **non-mutating, repeatable** capture (clipboard + popover confirm), recipients open zoomed to the same times, snapshots **fully immutable** (naming removed), re-capture branches to a new code; RunInfo deep-link opens Explore with the run expanded | US-ts.snapshot, US-ts.snapshot-explore, US-ts.runinfo-explore; REQ-ts.plot-link, REQ-ts.explore-deeplink, REQ-db.migration-snapshots, REQ-api.graphql-snapshots | 2026-12-06 |
| python-client | `python-client/` | implemented | Python reference client (`clients/python`, package `redata`) + server-side message-level dedup: live-push sessions (buffer → Parquet flush → idempotent `chunk_id` upload, blocking backpressure, optional source `msg_id`), recorded-file + pandas DataFrame upload with a `wait()` job helper, GraphQL-hiding query API (runs/channels/series, optional pandas output); sync-only v1, auth-aware hook; server half: reserved `msg_id` column, MERGE dedup (spike-verified Trino 484 / Iceberg v2), intra-chunk pre-check, per-run serialization, dedup-count observability | US-ts.client-push, US-ts.client-upload, US-ts.client-query, US-ts.redundant-upload; REQ-ts.python-client, REQ-ts.message-dedup, REQ-ts.idempotent-chunk, REQ-api.upload | 2026-12-07 |
| stream-hierarchy | `stream-hierarchy/` | implemented | The flight/test-vehicle shape: **one run, many disjoint logical streams** (each its own channels), browsed as a **run → full qualified-path → channel** tree. A channel's identity is its **fully qualified name** (`<stream>.<channel>`, e.g. `fc1.gps1.altitude`) — a generic dotted path, unique per run; streams and channels nest. Two halves: **additive channel evolution** (generalizes D16's ALTER — a run's table grows as each stream's file arrives; today `checkSchemaMatch` demands an identical channel set per run) + **stream as a first-class entity** whose `label` *is* the dedup `stream_id` (one concept for hierarchy + dedup). Honors the REQ-stream.time-domains compat constraint; subsumes the client `session_id` proto-stream. Server-first, one slice. | US-stream.hierarchy; REQ-stream.model, REQ-stream.time-domains (compat), REQ-ts.message-dedup (built upon), REQ-ts.table-per-run (interacts) | 2026-12-08 |

Status vocabulary: `proposed` (design written, PDR pending) → `approved`
(PDR passed) → `implemented` (CDR passed) → `superseded` (point to its
replacement).

Authoritative project docs live one level up:
[`../requirements.md`](../requirements.md) (requirement text, REQ- IDs),
[`../user-stories.md`](../user-stories.md) (US- IDs + acceptance criteria),
[`../test-plan.md`](../test-plan.md) (TEST- IDs, traceability matrix; no
results are committed — slice evidence freezes in `cdr.md`, the release report
is regenerated). Each feature folder holds the living `design.md` plus frozen
`pdr.md` / `cdr.md` review records (historical snapshots as of their review dates). For timeseries-ingest the folder also holds
`mockups/` (wiremd design-review artifacts: source + rendered HTML).

Last reviewed: 2026-12-07
