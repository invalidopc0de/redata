---
sidebar_position: 4
---

# Ingesting timeseries

Parquet telemetry lands in the lakehouse through one asynchronous job
pipeline, reachable from three paths: the browser UI, the REST endpoint, or
the Python client. All three stage the chunk on S3, answer immediately with
a job, and let a worker load it — the paths differ only in how the file gets
there.

## The model: runs → streams → channels

- **One run holds one Iceberg table that widens as files arrive.** Each
  upload adds its channels without disturbing the others — *additive
  evolution*.
- A **stream** is a group of channels sharing one sample timestamp — one
  recorder packet's worth of aligned data. A file's stream comes from its
  reserved `stream_id` column; a file without the column lands in the run's
  **implicit** (run-wide) stream.
- A channel's identity is its **fully qualified name** —
  `<stream>.<channel>` (the bare name for the implicit stream) — unique per
  run. Two streams may carry the same bare channel name; they never collide,
  and the tree shows each under its own stream.
- The reserved columns travel as a **pair**: a file carrying `stream_id`
  must also carry `msg_id` (the message-dedup key is `(stream_id, msg_id)`).
  `msg_id` is the source's own per-stream message id — typically a counter.
  Rows carrying one are deduplicated first-writer-wins; rows without one
  always ingest.

**One upload is one stream.** A file whose rows carry two distinct non-null
`stream_id` values fails the job with a verbatim error — split it into one
file per stream. (Nulls don't count: a file mixing nulls with one label
takes that label; all-null rows are a plain file.)

## Browser upload

1. On the run's RunInfo page, choose **Upload telemetry** — in the
   **Telemetry** section while it's empty, in the run page's header once
   jobs exist.
2. Pick the file and choose **Upload**.
3. The job moves through the section's columns — **Queued** (received),
   **In progress** (loading), **Ingested** (complete). Each column collapses;
   its count stays in the header.

A **failed** job shows the server's verbatim error in a destructive strip
with a retry note. Fix the file and upload again: the new upload runs as a
**new** job and the failed entry stays in the history. (Reviving a failed
job by re-sending its `chunkId` is the Python client's retry mechanism; the
browser dialog doesn't send a chunk id.)

## REST upload

```sh
curl -X POST http://localhost:8080/api/v1/runs/<runId>/timeseries \
  -F "file=@recorded.parquet;type=application/vnd.apache.parquet"
```

The endpoint answers `202` immediately with the new job's id and status in
the response body. Poll status through GraphQL:

```graphql
query { ingestJobs(runId: "<runId>") { id status error deduplicatedRows } }
```

`status` runs `RECEIVED` → `INGESTING` → `COMPLETE` (reporting
`deduplicatedRows` — how many rows this job dropped as duplicates) or
`FAILED` (with the server's verbatim `error`). An optional `chunkId` form
field makes the upload idempotent: re-sending a known `chunkId` short-circuits
to the existing job instead of ingesting twice — the retry mechanism the
Python client's sessions use.

## Python client

Live-push sessions (buffered, with per-stream `msg_id`s) and
file/DataFrame upload with a `wait()` helper — see
[The Python client](python-client.md).

## What the pipeline guarantees

- **Per-run serialization.** One job processes at a time per run, so
  concurrent redundant uploaders cannot race Iceberg commit conflicts.
- **Fail-loud, before the load.** A channel whose qualified name — or whose
  sanitized Iceberg column — already belongs to a *different* channel fails
  the job before any rows load: the lake never holds one column claiming two
  channels. Intra-chunk duplicate `(stream_id, msg_id)` pairs and contract
  violations fail the same way, naming the offenders.
- **Dedup at load.** MERGE on `(stream_id, msg_id)`, first-writer-wins
  within a stream; NULL `msg_id` always ingests.
- **A recognizable time column is required.** Schema discovery fails the job
  verbatim when no UTC time column can be resolved.
- **Evolution is additive, never a retype.** A channel whose type drifts
  between uploads fails the job with a `schema mismatch` error; the run's
  existing channels are untouched. (The Python client surfaces that error
  as its `SchemaMismatch` exception.)

## Uploading data from before this feature

Channels ingested before the stream model existed belong to the run's
implicit stream — migration `00006` backfilled them; nothing was re-hived.
Plain uploads (no reserved columns) keep landing there, so old and new data
coexist in one run.
