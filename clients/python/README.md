# reData Python client

Sync Python reference client for the [reData](../../README.md) telemetry
server: live-push sessions, recorded-file and DataFrame upload with
message-level dedup, and a query API that hides the GraphQL surface.

The client implements the approved design in
[`docs/design/python-client/design.md`](../../docs/design/python-client/design.md)
(client decisions D1–D10; the server-side dedup it talks to is D11–D16).

## Install

From a checkout (the package lives in `clients/python`):

```sh
pip install "redata @ git+https://github.com/invalidopc0de/redata#subdirectory=clients/python"
```

Core dependencies are `httpx` and `pyarrow`. **pandas is an optional extra**
(design D7) — only `upload_dataframe` and `Series.to_pandas()` need it:

```sh
pip install "redata[pandas] @ git+https://github.com/invalidopc0de/redata#subdirectory=clients/python"
```

For development (pytest + pandas):

```sh
pip install "redata[dev] @ git+https://github.com/invalidopc0de/redata#subdirectory=clients/python"
```

Requires Python 3.11+.

## Quickstart

```python
from redata import Client

c = Client("http://redata.example:18090")   # or base_url=None → $REDATA_URL

# --- runs ---
run = c.run("static-fire-1")                # by name or id
channels = run.channels()

# --- live push (one session = one logical stream) ---
with c.session(run, stream="fc1.imu_data") as s:
    while rig.running:
        pkt = rig.read()
        # msg_id is the source's own per-stream message id (e.g. a counter);
        # it is stringified client-side. Omit it and rows ingest without
        # dedup (unchanged legacy behaviour).
        s.push(pkt.t, {"thrust": pkt.thrust, "ego": pkt.ego}, msg_id=pkt.seq)
    # __exit__ → close() flushes the remainder

# --- recorded file / DataFrame ---
job = c.upload_file(run, "recorded-2026-12-07.parquet")
settled = job.wait(timeout=60)              # polls until the job settles
print(settled.deduplicated_rows)            # rows this job dropped as dups

# --- query ---
series = c.series(channels)                 # auto range from ts_min/ts_max
df = series.to_pandas()                     # needs the pandas extra
```

### Redundant uploaders (message-level dedup)

One logical stream — say a flight computer's IMU data — can arrive over two
delivery paths (umbilical and RF). Each path runs its own `Client`/`Session`
against the same run **with the same stream label** (`fc1.imu_data`; transport
is not part of stream identity), pushing the same source messages with their
own per-stream `msg_id`s. The server stores each `(stream_id, msg_id)` pair
**once** (first-writer wins), and each job reports how much it deduplicated
via `IngestJob.deduplicated_rows`. A different stream of the same device (the
GPS data stream) runs as a **separate session with its own label**
(`fc1.gps_data`) — its independent counter never suppresses the IMU data.

Stream labels are namespaced per system by convention (`<device>.<stream>`,
e.g. `fc1.imu_data`, `fc2.imu_data`); `""` is the single implicit run-wide
stream. The convention is guidance — labels are opaque to the server.

## API reference

### `Client(base_url=None, *, auth_provider=None, timeout=30.0)`

One sync client for a server. `base_url` falls back to `$REDATA_URL`;
constructing with neither raises. `auth_provider` is an optional
`request → None` callable invoked before every request to attach credentials
(design D9 — the seam exists so the auth slice can land server-side without a
client change; the server is open in v1). Use as a context manager, or call
`close()`.

| Method | Returns | Notes |
| --- | --- | --- |
| `runs()` | `list[Run]` | All runs, newest first; pages through the server's per-page cap. |
| `create_run(name, *, system_id=None)` | `Run` | |
| `run(name_or_id)` | `Run` | By UUID or exact name; unknown → `NotFoundError`. |
| `run_channels(run)` | `list[RunChannel]` | Also `run.channels()`. |
| `run_streams(run)` | `list[Stream]` | The run's streams, implicit `""` first. Also `run.streams()`. |
| `run_properties(run)` | `list[RunProperty]` | The run's metadata properties, ordered by name. Also `run.properties()`. |
| `ingest_job(job_id)` | `IngestJob` | Unknown → `NotFoundError`. |
| `session(run, *, stream="")` | `Session` | Context manager; one session = one logical stream. |
| `upload_file(run, path, *, time_column=None)` | `JobHandle` | Recorded Parquet; `msg_id`/`stream_id` columns pass through. |
| `upload_dataframe(run, df, *, stream_id=None)` | `JobHandle` | pandas DataFrame (needs the extra); `stream_id` stamps rows lacking the column. |
| `series(channels, *, buckets=1200, since=None, until=None)` | `Series` | Auto range from `ts_min`/`ts_max`; `since`/`until` take `"-1h"`-style offsets or RFC3339; `buckets` clamped to 1..10000. A single-sample channel (`ts_min == ts_max`) needs explicit bounds — the auto range would be empty. |

### `Session`

`push(t, values, msg_id=None)` buffers one sample (`t` a datetime — naive is
UTC; `values` maps channel names to numbers — Python or numpy scalars; at
least one channel is required; `msg_id` is stringified, int accepted —
Python or numpy integers — float/bool rejected). `push_many(rows)` takes
`(t, values)` or `(t, values, msg_id)` rows. The channel set is fixed by the
first push (one session = one stream).

Flush policy (design D2): a flush serializes the buffer into one snappy
Parquet chunk and uploads it when the row threshold (default 1,000,000) or the
elapsed interval (default 30s, checked at push time) is reached, on `flush()`,
and always on `close()`. Each chunk carries a fixed `chunk_id` (design D3) —
retries re-send the same id, so the server's job idempotency makes a network
blip safe. Past the buffer cap (default 2,000,000 rows), `push()` **blocks
with a warning rather than dropping samples** (design D4). `flush()` returns
the `JobHandle` for what it delivered; `close()` raises `UploadError` rather
than lose data silently — and the session stays open when it does, so a
later `close()`/`flush()` retries the drain under the same fixed `chunk_id`.

### `JobHandle`

`wait(timeout=None, *, poll_interval=1.0)` polls until the job settles and
returns the settled `IngestJob`. Raises `JobFailedError` on a FAILED job
(`SchemaMismatch` — a subclass carrying the server's verbatim text — for a
schema mismatch, design D5) and `JobTimeoutError` on timeout (the job may
still complete server-side).

### Models

- **`Run`** — `id`, `name`, `created_at`, `updated_at`, `channels()`,
  `streams()`.
- **`Stream`** — `id`, `label` (the dedup `stream_id` value; `""` is the
  implicit run-wide stream), `channel_count`, `created_at` (stream-hierarchy
  design D1/D6).
- **`RunChannel`** — `id`, `name` (within-stream; may be dotted),
  `qualified_name` (`<stream label>.<name>` — the canonical identity, unique
  per run, design D3), `stream` (the channel's `Stream`), `unit`,
  `source_column`, `row_count`, `ts_min`, `ts_max`, `created_at`.
- **`IngestJob`** — `id`, `filename`, `size_bytes`, `status`
  (`IngestJobStatus`), `error`, `channel_count`, `time_column`,
  `deduplicated_rows` (design D15 — `None` if the job never took the dedup
  path, `0` if it ran and discarded nothing), `chunk_id`, `session_id`,
  `created_at`, `updated_at`, `settled`.
- **`Series`** — the wide query result: `channels`, shared `timestamps`
  (epoch seconds), `timestamps_us` (the same axis as exact integer epoch
  microseconds; `None` when the server predates the field), `values` (per
  channel name; `None` = a gap), and `to_pandas()` → a DataFrame with a
  UTC `ts` column (built from the µs axis when the server provides it)
  plus one column per channel (gaps as NaN).

### Errors

Failures that cross the wire are `RedataError` subclasses — catch the family,
not httpx internals: `RedataConnectionError` (unreachable, malformed JSON),
`RedataHTTPError` (a non-2xx answer — carries `status` and `body` for
programmatic branching), `NotFoundError`, `ApiError` (a GraphQL `errors`
array), `UploadError`, `JobFailedError`, `SchemaMismatch` (a
`JobFailedError`), `JobTimeoutError`. Input validation stays Pythonic: bad
arguments raise `ValueError`, and using a closed session raises
`RuntimeError`.

## Testing

```sh
cd clients/python
pip install -e ".[dev]"
pytest                          # unit suite — mocked HTTP (httpx.MockTransport), no server
```

The integration suite runs against a **live** server and skips cleanly unless
pointed at one:

```sh
REDATA_TEST_SERVER_URL=http://localhost:18090 pytest tests/integration
```

Each integration test creates its own run and deletes it afterwards.

The benchmark stress test (`benchmarks/stress_test.py`) loads a
campaign-scale fleet through the public API and verifies it end to end —
50 streams × 20 channels (1000 distinct channels in **one** run: the
run's table widens additively as each stream's data arrives,
stream-hierarchy design D4), 100 Hz × 10 s each, every row carrying a
per-stream `msg_id` counter, plus a redundant re-upload that must dedup
completely:

```sh
.venv/bin/python benchmarks/stress_test.py --url http://localhost:18090
```

The **ingest speed benchmark** (`benchmarks/ingest_speed.py`) is the
measurement companion: it pushes a live-shaped load (N sessions, chunks
flowing during the run) and reports the throughput numbers — payload MB/s
(source data), wire MB/s (snappy Parquet staged server-side), end-to-end
MB/s, per-job server latency, time-to-queryable, and buffer-cap
backpressure events. `--mode paced` reproduces a real-time stream (the
numbers say whether the pipeline keeps up and how far behind real time
stored data falls); `--mode burst` removes the pacing and measures the
sustained ceiling:

```sh
.venv/bin/python benchmarks/ingest_speed.py --url http://localhost:18090            # live, real time
.venv/bin/python benchmarks/ingest_speed.py --url http://localhost:18090 --mode burst  # ceiling
```

It is a measuring stick, not a release gate — stress_test.py owns
correctness; ingest_speed.py owns the numbers.
