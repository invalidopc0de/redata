---
sidebar_position: 6
---

# The Python client

The `redata` package (`clients/python`) is the sync reference client: it
hides GraphQL entirely behind a typed API, and it's the foundation for
automated review — checks and analysis pipelines drive ingest and queries
from code. The repo's client README
(`clients/python/README.md`) is the full API reference; this page covers the
tasks.

Requires Python 3.11+. Core dependencies are `httpx` and `pyarrow`; **pandas
is an optional extra** (only `upload_dataframe` and `Series.to_pandas()`
need it).

## Install

```sh
pip install "redata @ git+https://github.com/invalidopc0de/redata#subdirectory=clients/python"
# with the pandas extra:
pip install "redata[pandas] @ git+https://github.com/invalidopc0de/redata#subdirectory=clients/python"
```

## Find your run

```python
from redata import Client

c = Client("http://localhost:8080")   # or base_url=None → $REDATA_URL
run = c.run("static-fire-1")          # by name or id; unknown → NotFoundError
channels = run.channels()
streams = run.streams()               # the run's logical streams, implicit "" first
```

## Push live telemetry

One session = one logical stream. `session(run, stream=...)` stamps the
stream label — the `stream_id` value, by convention namespaced
`<device>.<stream>` like `fc1.imu_data` — on every flush:

```python
with c.session(run, stream="fc1.imu_data") as s:
    while rig.running:
        pkt = rig.read()
        # msg_id is the source's own per-stream message id (e.g. a counter);
        # ints (incl. numpy) are accepted and stringified client-side —
        # floats and bools are rejected. Omit it and rows ingest without dedup.
        s.push(pkt.t, {"thrust": pkt.thrust, "ego": pkt.ego}, msg_id=pkt.seq)
    # leaving the block flushes the remainder
```

- **Buffering is client-side** (row-count/interval flush thresholds) — the
  network never sees per-sample calls, and flushes retry with a fixed
  `chunkId`, so a retry re-sends the same chunk rather than duplicating it.
- **Redundant delivery paths of one stream share the label.** Umbilical and
  RF each run their own client/session against the same run with the same
  stream label, pushing the same source messages; the server stores each
  `(stream_id, msg_id)` pair once (first-writer wins) and each job reports
  `deduplicated_rows`. A *different* stream of the same device (`fc1.gps_data`)
  is a separate session with its own label — its independent counter never
  suppresses the IMU data.
- Flushes apply **blocking backpressure** when the server can't keep up —
  the stand's clock never outruns the lakehouse silently.

## Upload recorded files and DataFrames

```python
job = c.upload_file(run, "recorded-2026-12-07.parquet")
settled = job.wait(timeout=60)        # polls until COMPLETE / FAILED
print(settled.deduplicated_rows)
```

`wait()` raises `JobTimeoutError` on timeout and surfaces the server's
`SchemaMismatch` verbatim; `upload_dataframe(run, df, stream_id=...)` (pandas
extra) stamps a stream label onto rows lacking the column and flows through
the same job path. `upload_file` passes `msg_id`/`stream_id` columns through
unchanged.

## Query

```python
runs = c.runs()                       # newest first
series = c.series(channels)            # auto range from the channels' ts_min/ts_max
df = series.to_pandas()                # needs the pandas extra
```

`series(channels, buckets=1200, since=..., until=...)` — `since`/`until`
take `"-1h"`-style offsets or RFC3339; `buckets` clamps to 1..10000. A
single-sample channel needs explicit bounds (the auto range would be empty).
Queries return typed models — no GraphQL anywhere in the call path. The
server also computes a per-bucket min/max envelope for the plot; `Series`
exposes only the per-bucket average (`values`) and ignores the envelope
fields, by design. `Series.timestamps` is the bucket axis in epoch seconds;
`Series.timestamps_us` carries the same axis as exact integer epoch
microseconds (float64 seconds carry ~238 ns of representation noise at
these magnitudes), and `to_pandas()` builds its UTC `ts` column from the
exact axis when the server provides it. Uploads write microsecond
timestamps (`timestamp("us")` Parquet); a datetime with any microsecond
component lands in the lakehouse unchanged.

## Errors

The client raises a typed taxonomy rather than raw HTTP: `NotFoundError`
(unknown run/job), `ApiError` (GraphQL-level errors, verbatim server
messages), `UploadError`, `JobTimeoutError`, and `SchemaMismatch` —
plus `RedataHTTPError(status, body)` for transport-level failures. Catch
specifically; the server's messages are designed to be shown to humans.

## Auth seam

`Client(base_url, auth_provider=...)` takes an optional
`request → None` callable invoked before every request to attach credentials.
The seam exists so the auth slice can land server-side without a client
change — the server is open in v1 (dev-only posture: no production deployment
before the auth slice).
