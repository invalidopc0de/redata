---
sidebar_position: 2
---

# Queries

All queries below are implemented and verified (see the
[overview](../index.md) status table). Conventions that apply to all of
them — id validation, clamping, null-vs-error semantics — are on the
[conventions page](index.md).

Unless noted, every example is runnable verbatim against a local instance
(`http://localhost:8080/query`) started as described in
[Development](../development.md).

## `systems`

All systems, ordered by name. Used to populate the "system" picker when
creating a run.

```graphql
query {
  systems {
    id
    name
  }
}
```

```json
{
  "data": {
    "systems": [
      {"id": "9f1b...", "name": "Zephyr engine stand"}
    ]
  }
}
```

Returns `[]` when no systems exist. Never errors for absence.

## `run(id)`

One run by id, fully loaded: its system (or `null`) and its properties.

```graphql
query($id: ID!) {
  run(id: $id) {
    id
    name
    system { id name }
    properties { id name value }
    createdAt
    updatedAt
  }
}
```

```json
{
  "data": {
    "run": {
      "id": "cf90b01b-65cd-4fb3-ad0e-a3ac76f7f4f4",
      "name": "hot fire #7",
      "system": {"id": "3c2a...", "name": "Zephyr engine stand"},
      "properties": [{"id": "77d1...", "name": "thrust", "value": "12k lbf"}],
      "createdAt": "2026-12-05T00:12:41Z",
      "updatedAt": "2026-12-05T00:12:41Z"
    }
  }
}
```

- Unknown id → `{"data": {"run": null}}` — **not** an error.
- Malformed id → error `invalid id: must be a UUID`.
- `run.system` is `null` when the run has no system.

## `runs(limit, offset)`

Runs newest first, fully loaded (system + properties included). This is the
backing query for the Home and Search pages.

```graphql
query {
  runs(limit: 50) {
    id
    name
    createdAt
    system { name }
  }
}
```

```json
{
  "data": {
    "runs": [
      {"id": "cf90...", "name": "hot fire #7 (rerun)", "createdAt": "2026-12-05T00:12:41Z", "system": {"name": "Zephyr engine stand"}},
      {"id": "b41e...", "name": "static fire #1", "createdAt": "2026-12-04T23:58:02Z", "system": null}
    ]
  }
}
```

- `limit` defaults to `50`, clamped to `1..500`; `offset` defaults to `0`,
  negatives clamp to `0`. Out-of-range pages return `[]`.
- Ordering is deterministic: `created_at DESC`, then id as tiebreak.
- Properties are loaded for every returned run in one batched query (no
  N+1). Select only what you need — the list endpoint is not meant to carry
  large property sets.

## `runProperties(runId)`

One run's properties, ordered by name.

```graphql
query($runId: ID!) {
  runProperties(runId: $runId) {
    id
    name
    value
  }
}
```

- Unknown `runId` → `[]` — the only run-scoped read that tolerates an
  unknown run; `runStreams`, `runChannels`, and `ingestJobs` error
  `run not found` instead (see [conventions](index.md)). Writes don't
  tolerate absence either — see [mutations](mutations.md).
- Each property carries its parent `run` (`run { id name }` resolves — the
  schema's non-null `RunProperty.run` is populated everywhere a property is
  returned).

## `runStreams(runId)`

The run's data streams — the channel tree's skeleton. A stream is one of the
run's disjoint logical data sources; its `label` is the dedup `stream_id`
value stamped on the run's rows. Plain uploads (no stream label) land in the
implicit `""` stream.

```graphql
query($runId: ID!) {
  runStreams(runId: $runId) {
    id
    label
    channelCount
    createdAt
  }
}
```

```json
{
  "data": {
    "runStreams": [
      {"id": "e17c...", "label": "", "channelCount": 1, "createdAt": "2026-12-05T00:13:18Z"},
      {"id": "b93a...", "label": "fc1", "channelCount": 1, "createdAt": "2026-12-05T00:13:28Z"}
    ]
  }
}
```

- The implicit `""` stream comes first, then streams in label order
  (`ORDER BY label`).
- Streams with no channels are **not listed** — a failed ingest can leave a
  stream row behind, and the tree must not grow empty stream nodes.
- Unknown `runId` → error `run not found` — the run is a loud reference
  here (contrast `runProperties`, which returns `[]`).
- Each stream carries its parent `run` (`run: Run!` is populated, the same
  convention as `runProperties`).

## `runChannels(runId, streamId)`

One run's telemetry channels — the catalog entries the channel tree
lazy-loads and the plot queries resolve ids against. The samples live in
Iceberg; these rows are the catalog. The optional `streamId` narrows the
list to one stream's channels (the tree's per-stream lazy load).

```graphql
query($runId: ID!, $streamId: ID) {
  runChannels(runId: $runId, streamId: $streamId) {
    id
    name
    qualifiedName
    stream { id label }
    unit
    sourceColumn
    rowCount
    tsMin
    tsMax
    sampleRateHz
    deltaMeanNs
    deltaStddevNs
    quantizationStep
  }
}
```

```json
{
  "data": {
    "runChannels": [
      {
        "id": "a3f8...",
        "name": "thrust",
        "qualifiedName": "thrust",
        "stream": {"id": "e17c...", "label": ""},
        "unit": "lbf",
        "sourceColumn": "thrust",
        "rowCount": 4800,
        "tsMin": "2026-12-05T00:13:00.000000Z",
        "tsMax": "2026-12-05T00:13:08.000000Z",
        "sampleRateHz": 600.0,
        "deltaMeanNs": 1666666.7,
        "deltaStddevNs": 21081.9,
        "quantizationStep": null
      },
      {
        "id": "c62d...",
        "name": "vibration",
        "qualifiedName": "fc1.vibration",
        "stream": {"id": "b93a...", "label": "fc1"},
        "unit": null,
        "sourceColumn": "vibration",
        "rowCount": 1000000,
        "tsMin": "2026-12-05T00:13:00.000000Z",
        "tsMax": "2026-12-05T00:13:00.000000Z",
        "sampleRateHz": null,
        "deltaMeanNs": 0.0,
        "deltaStddevNs": 0.0,
        "quantizationStep": null
      }
    ]
  }
}
```

- Ordered by `name` (the within-stream name).
- `name` is the within-stream name and may itself be dotted
  (`position.altitude`); `qualifiedName` is the canonical identity
  `<stream label>.<name>` — the bare name for the implicit `""` stream —
  and is unique per run.
- Unknown `runId` → error `run not found`, **not** an empty list, so the UI
  can tell "no channels" from "wrong id".
- `streamId` is a filter, not a reference: an unknown stream id — or one
  belonging to another run — yields `[]`. A malformed `streamId` →
  `invalid streamId: must be a UUID`.
- Every channel carries its parent `run` and `stream` (both non-null in the
  schema, both populated).
- `unit` is null unless the source column header carried one (the
  `name [unit]` / `name (unit)` convention).
- **Sampled statistics** (`sampleRateHz`, `deltaMeanNs`, `deltaStddevNs`,
  `quantizationStep`) describe the channel's sampled inter-sample
  distribution and value grid — the inputs a plot's gap rule and
  step-rendering mode consume. They are computed **lazily on the first
  read after a data change** from a bounded sample of the channel's rows
  (k evenly-spaced windows across the span), then cached: a repeat read
  is free, and any re-ingest that moves the row count or max timestamp
  invalidates the cache. All four are nullable — `null` means *not
  computed or unsupported*, never a guess:
  - `sampleRateHz` — the inverse of the mean sampled inter-sample
    interval (null for a channel with no time range, a single sample, or a
    zero mean interval — e.g. a burst run stamping a million samples onto
    one timestamp);
  - `deltaMeanNs` / `deltaStddevNs` — the mean and standard deviation
    (ddof=1) of the sampled intervals, in nanoseconds; intervals are
    computed between consecutive samples **within one window**, so a
    window seam never injects a spurious gap — a dropout in the data
    shows up as a single inflated interval among the rest;
  - `quantizationStep` — the uniform grid spacing of a quantized
    channel's values (e.g. `0.001` for a 12-bit converter's LSB); null
    for continuous or noisy values with no detectable comb.
  A server without a timeseries backend computes nothing and reports
  nulls rather than failing the listing.

## `ingestJobs(runId)`

One run's ingest jobs — one row per uploaded file/chunk — newest first. The
backing query for the run's job table.

```graphql
query($runId: ID!) {
  ingestJobs(runId: $runId) {
    id
    filename
    sizeBytes
    status
    error
    channelCount
    timeColumn
    deduplicatedRows
    createdAt
    updatedAt
  }
}
```

```json
{
  "data": {
    "ingestJobs": [
      {
        "id": "f04b...",
        "filename": "hot-fire-chunk-0003.parquet",
        "sizeBytes": 84213,
        "status": "COMPLETE",
        "error": null,
        "channelCount": 1,
        "timeColumn": "ts",
        "deduplicatedRows": 128,
        "createdAt": "2026-12-05T00:13:20Z",
        "updatedAt": "2026-12-05T00:13:28Z"
      },
      {
        "id": "d5c7...",
        "filename": "hot-fire-chunk-0002.parquet",
        "sizeBytes": 81920,
        "status": "COMPLETE",
        "error": null,
        "channelCount": 1,
        "timeColumn": "ts",
        "deduplicatedRows": null,
        "createdAt": "2026-12-05T00:13:10Z",
        "updatedAt": "2026-12-05T00:13:18Z"
      },
      {
        "id": "91ae...",
        "filename": "hot-fire-chunk-0001.parquet",
        "sizeBytes": 79872,
        "status": "FAILED",
        "error": "discovering file schema: column \"label\": unsupported value type BYTE_ARRAY (telemetry channels must be numeric)",
        "channelCount": null,
        "timeColumn": null,
        "deduplicatedRows": null,
        "createdAt": "2026-12-05T00:12:44Z",
        "updatedAt": "2026-12-05T00:12:46Z"
      }
    ]
  }
}
```

- Newest first (`created_at DESC`, job id as tiebreak).
- `status` is the enum `RECEIVED` / `INGESTING` / `COMPLETE` / `FAILED`;
  `error` carries the failure's message verbatim (truncated at 4000
  characters; null unless `FAILED`).
- `deduplicatedRows` counts the rows a dedup load discarded (staged minus
  inserted). **Null** when the job never took the dedup path (its file
  carried no `msg_id`); **0** means the path ran and discarded nothing.
- `channelCount` is populated on completion; `timeColumn` once the worker
  has resolved the file's time column; `chunkId` / `sessionId` carry the
  streaming client's ids when the uploader provided them (null for plain
  file uploads).
- Unknown `runId` → error `run not found`. Jobs cascade-delete with their
  run.

## `ingestJob(id)`

One ingest job by id.

```graphql
query($id: ID!) {
  ingestJob(id: $id) {
    id
    filename
    status
    error
    createdAt
    updatedAt
  }
}
```

- Unknown id → `{"data": {"ingestJob": null}}` — **not** an error (same
  convention as `run(id)`).
- Malformed id → error `invalid id: must be a UUID`.
- The job carries its parent `run` (`run { id name }` resolves).

## `series(input)`

The plot query: every plotted channel's downsampled series over one time
range in a single request — one shared bucket grid for all channels, ids
allowed to span runs. Each bucket carries a **min/avg/max envelope**, so a
high-rate channel plots its true amplitude band instead of a flat average
line. The backing query for the Explore page — one request per plot row —
and for replaying a plot snapshot.

```graphql
query($input: SeriesInput!) {
  series(input: $input) {
    channel { id name unit }
    timestamps
    timestampsUs
    values
    valuesMin
    valuesMax
  }
}
# variables: {"input": {"channelIds": ["<channel-uuid>"], "from": "2026-12-05T00:13:00Z", "to": "2026-12-05T00:13:08Z", "buckets": 4}}
```

```json
{
  "data": {
    "series": [
      {
        "channel": {"id": "a3f8...", "name": "thrust", "unit": "lbf"},
        "timestamps": [1796429580, 1796429582, 1796429584, 1796429586],
        "timestampsUs": [1796429580000000, 1796429582000000, 1796429584000000, 1796429586000000],
        "values": [12.4, null, 12.9, null],
        "valuesMin": [11.8, null, 12.1, null],
        "valuesMax": [13.2, null, 13.7, null]
      }
    ]
  }
}
```

- `timestamps` is the complete bucket axis — Unix epoch seconds, ascending,
  anchored at the first bucket boundary at or before `from`. `timestampsUs`
  is the **same axis as exact integer epoch microseconds** — float64 epoch
  seconds cannot carry a microsecond exactly at these magnitudes (the grid
  is ~238 ns wide; ±0.119 µs of representation noise lands on every
  delta), so consumers that need exact instants read this field; the two
  never disagree (seconds is the integer divided by 10⁶, exact for
  integers below 2⁵³ — year 2255). On the wire the integer axis may render
  in exponent notation (Go's JSON float encoder switches large values to
  e-format, e.g. `1.79642958e+15`): the same JSON number, which a client
  normalizes with an integer conversion. `values`, `valuesMin` and `valuesMax`
  all have the same length as both axes, with `null` where a bucket holds
  no samples (gaps; the plot renders them as envelope gaps). Every channel
  in the query shares the one grid.
- A bucket is `ceil((to − from) / buckets)` **microseconds** wide, floored
  at **1 µs** — the storage-precision floor, so a zoomed window resolves
  below 1 s and down to the microsecond. `values` holds the bucket's
  average; `valuesMin`/`valuesMax` hold its min/max, with
  `min <= avg <= max` wherever any of the three is non-null. `buckets`
  defaults to `1200` and **clamps** to `1..10000` — clamped, never
  rejected. The Explore frontend derives the count from the plot's
  measured pixel width (one bucket per pixel column); a snapshot freezes
  the count in use and replays it verbatim.
- `channelIds`: duplicates are dropped (first occurrence wins) and results
  follow the input order. At most **20** channels — over the cap is an
  error, not a silent truncation: `too many channels: at most 20 per series
  query`. Empty → `channelIds must not be empty`. Unknown id → `channel not
  found: <id>`.
- `from` / `to` are RFC 3339 strings and `from` must be strictly before
  `to` (`from must be before to`); malformed → `invalid from: must be an
  RFC3339 timestamp`. Any number of fractional digits is accepted (parsed
  at microsecond precision); the web UI sends fixed six, so a deep-zoom
  window below the millisecond survives the round trip — a window narrower
  than the microsecond storage floor is widened about its centre before the
  query leaves the browser.
- Request-caused failures pass through with their message; anything else
  (e.g. an unreachable lakehouse) exits as `internal server error`. A server
  without timeseries configuration says so plainly: `series queries are not
  configured on this server: set trino/s3/ingest config`.
- The returned `channel` is fully populated — catalog fields plus its parent
  `run` and `stream`.

## `plotSnapshot(code)`

The frozen plot definition behind a short code — what `createPlotSnapshot`
mints and Explore's snapshot mode seeds from. The view labels its row
legends from the frozen catalog rows; the series **data** is not stored and
is re-queried on open through the `series` query.

```graphql
query($code: String!) {
  plotSnapshot(code: $code) {
    code
    createdAt
    from
    to
    buckets
    zoomFrom
    zoomTo
    channels {
      id
      name
      unit
      sourceColumn
      rowCount
      tsMin
      tsMax
      runId
      runName
    }
  }
}
```

```json
{
  "data": {
    "plotSnapshot": {
      "code": "k7m2xq4wne",
      "createdAt": "2026-12-05T00:20:15Z",
      "from": "2026-12-05T00:13:00.000000Z",
      "to": "2026-12-05T00:13:08.000000Z",
      "buckets": 4,
      "zoomFrom": "2026-12-05T00:13:02.000000Z",
      "zoomTo": "2026-12-05T00:13:06.000000Z",
      "channels": [
        {
          "id": "a3f8...",
          "name": "thrust",
          "unit": "lbf",
          "sourceColumn": "thrust",
          "rowCount": 4800,
          "tsMin": "2026-12-05T00:13:00.000000Z",
          "tsMax": "2026-12-05T00:13:08.000000Z",
          "runId": "cf90b01b-65cd-4fb3-ad0e-a3ac76f7f4f4",
          "runName": "hot fire #7"
        }
      ]
    }
  }
}
```

- Unknown (or malformed) `code` → `{"data": {"plotSnapshot": null}}` —
  **not** an error; Explore keys its not-found state off it.
- `code` is a 10-character, unguessable link code (crypto/rand; the alphabet
  excludes the confusable glyphs `i l o 0 1`). Unguessable ≠ secret: with no
  auth at this stage, a code is a citation address, not an access control.
- `from`/`to` (the queried range) and `zoomFrom`/`zoomTo` (the visible zoom
  window when the capture was zoomed; both null when unzoomed) echo the
  captured boundaries at **stored precision** — fixed six fractional digits,
  normalized to UTC — because they are re-query parameters and deep zoom
  queries sub-millisecond windows: the round trip is lossless. `createdAt`
  stays at the second-precision display convention. The frozen channels'
  `tsMin`/`tsMax` are catalog bounds and render at the same stored precision
  (six fractional digits, like the live `runChannels`).
- `channels` are frozen catalog rows — labels, units, and run identity as
  captured; renames after capture don't leak in. A snapshot has no `name`:
  naming was removed, and snapshots are fully immutable (no mutation touches
  one).
- The definition outlives nothing about its data: if a plotted channel's run
  is deleted, the snapshot still resolves, but the open-time `series`
  re-query fails loudly, naming the missing channels. Deliberate for a
  review citation — a silently different plot would be worse.

## Schema placeholders

The schema also defines `RunTag`, `Blob`, and the `BlobParent` union for
upcoming roadmap items (run tags, blob storage). They are inert: no query or
mutation returns them yet, and they have no resolvers. They are listed here
for schema-reading completeness, not as usable features.
