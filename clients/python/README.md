# reData Python client

Sync Python reference client for the [reData](../../README.md) telemetry
server: live-push sessions, recorded-file and DataFrame upload with
message-level dedup, and a query API that hides the GraphQL surface.

> **Status:** under construction — this README is the API reference once the
> slice lands. Install (from a checkout): `pip install "redata[dev] @
> git+<repo>#subdirectory=clients/python"` — the pandas extra is only needed
> for `upload_dataframe` and `Series.to_pandas()`.

## Quickstart

```python
from redata import Client

c = Client("http://redata.example:18090")   # or base_url=None → $REDATA_URL

# --- runs ---
run = c.run("static-fire-1")                # by name or id
channels = run.channels()

# --- live push (one session = one logical stream) ---
with c.session(run, stream="fc1.imu_data") as s:
    s.push(t, {"thrust": 1000.0, "ego": 250.0}, msg_id=42)

# --- recorded file / DataFrame ---
job = c.upload_file(run, "recorded.parquet")
settled = job.wait(timeout=60)
print(settled.deduplicated_rows)            # rows dropped as duplicates

# --- query ---
series = c.series(channels)                 # auto range from ts_min/ts_max
df = series.to_pandas()                     # needs the pandas extra
```

## Design

The client implements the approved design in
[`docs/design/python-client/design.md`](../../docs/design/python-client/design.md)
(decisions D1–D10 client-side, D11–D16 server-side). Key behaviours:

- **Sync-only** (D1): one `httpx.Client`, plain in-memory session buffers.
- **Fixed `chunk_id` per chunk** (D3): retries re-send the same id, so the
  server's job idempotency makes a network blip safe; `msg_id` (server
  dedup, D12-server) makes *redundant uploaders* safe. The two compose.
- **Blocking backpressure, never silent loss** (D4): a bounded buffer; past
  the cap, `push()` blocks with a warning instead of dropping samples.
- **Server errors ride verbatim** (D5/D6): `SchemaMismatch` and
  `JobFailedError` carry the server's text; `wait()` raises
  `JobTimeoutError` on timeout.
