---
sidebar_position: 2
---

# Getting started

From an empty machine to a plotted run in about five minutes.

## 1. Bring up the stack

The Compose stack runs everything re:Data needs — the server, PostgreSQL
(metadata), SeaweedFS (S3: staged chunks + the Iceberg warehouse), and Trino
(the query engine):

```sh
git clone https://github.com/invalidopc0de/redata
cd redata
docker compose up -d --build
```

The server answers at [http://localhost:8080](http://localhost:8080) — the
web UI and the GraphQL endpoint (`/query`, with a playground at
`/playground`) from one origin. These docs ship inside the same image and
are served same-origin at `/docs` — the header's **Docs** link opens them.
The
first `up` pulls images and builds, so give it a minute; the server applies
its migrations at startup and exits non-zero with a clear log line if
configuration is missing (the Compose stack supplies it).

## 2. Create a run

A **run** is the unit everything hangs off: one test, one campaign session,
one flight.

1. On the Home page, choose **New Run**.
2. In the dialog, type the run's name (the field is focused) and choose
   **Create**.

The run appears in the list — choose it to open **RunInfo**, the run's page:
its details, properties, and telemetry sections.

## 3. Upload telemetry

re:Data takes Parquet telemetry files. For a first taste the repo ships a
fixture — `redata-frontend/e2e/fixtures/telemetry-fixture.parquet`: two
channels (`thrust` with unit `lbf`, and `ego`) at 1 Hz for ten minutes.

1. On the run's RunInfo page, choose **Upload telemetry** — in the
   **Telemetry** section while it's empty, in the run page's header once
   jobs exist.
2. Pick the file and choose **Upload**.
3. Watch the job move through the section's columns — **Queued**,
   **In progress**, **Ingested**. Ingest is asynchronous: the server stages
   the chunk on S3 and answers immediately; a worker discovers the file's
   schema and loads it into the run's Iceberg table through Trino. A small
   file settles in seconds.

A failed job keeps its reason: the section shows the server's verbatim error
in the job's strip, with a retry note — nothing is guessed or silently
dropped. Common causes (no time column, a type drift against the run's
existing channels, a file mixing two stream labels) are covered in
[Ingesting timeseries](ingesting-timeseries.md).

## 4. Explore and plot

In the run page's header, choose **Explore channels** — the run lands
scoped and expanded in the [Explore](exploring-and-plotting.md) tree.

1. Drag a channel's row onto the plot — it starts its own row (or focus the
   row and press **Enter**, or use the inspector's **Add to plot**).
2. Wheel-pans along time; Ctrl/Cmd+wheel or drag-select zooms — the stack
   re-queries the visible window on its own; hover for the snapped
   crosshair, with every row's legend showing its values at the cursor.
3. Choose **Snapshot** → **Copy link** to freeze the current plot's
   definition as a shareable short-code URL.

## Where your data lives

The Compose stack keeps the three stores in containers:

| Data | Store |
| ---- | ----- |
| Systems, runs, properties, the channel/job catalog, snapshots | PostgreSQL (`redata-postgres-1`) |
| Uploaded chunks (staging) + the run's Iceberg table | SeaweedFS, S3-compatible (`redata-seaweedfs-1`) |
| Query engine writing/reading the run tables | Trino, pinned to 484 (`redata-trino-1`) |

One Iceberg table holds a run's channels; it **widens additively** as each
upload's channels arrive. See [Architecture](../architecture.md) for the full
picture.

## Next steps

- [Managing runs](managing-runs.md) — properties, systems, rename, delete
- [Ingesting timeseries](ingesting-timeseries.md) — the REST and Python
  client paths, streams, job guarantees
- [The Python client](python-client.md) — push live data from a test stand
- [Development](../development.md) — local dev mode (Vite, `go run`, the
  skaffold k8s environment)
