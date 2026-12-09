"""Integration tests for message-level dedup through the client's public API
(design: docs/design/python-client/design.md → "Test strategy" → Integration
+ Client integration). Skipped cleanly unless REDATA_TEST_SERVER_URL is set.

These drive a live reData server end to end: push/upload with msg_id, wait
for the job, then verify the dedup outcome through the channel row counts and
the job's deduplicated_rows — exact, bucketing-free assertions. The two
server pre-check failure paths use hand-built Parquet (raw pyarrow) via
upload_file, because the client's DataFrame writer guards those shapes
client-side by design (design D11-server) — the server pre-check is what
these exercise."""
from __future__ import annotations

import io
from datetime import datetime, timedelta, timezone

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from redata import Client, IngestJobStatus, JobFailedError, Run
from redata.parquet import build_chunk, to_epoch_us

BASE = datetime(2026, 1, 1, tzinfo=timezone.utc)
WAIT_TIMEOUT = 90.0
POLL = 0.5


def ts(i: int) -> datetime:
    return BASE + timedelta(seconds=i)


def make_parquet(msg_ids: list[str | None], stream_id: str | None, n: int,
                 values: list[float] | None = None) -> bytes:
    """A wide chunk: timestamp + thrust + (msg_id, stream_id when given).

    Used for the success paths and the hand-built failure paths alike; msg_id
    entries of None become parquet nulls (rows that always ingest)."""
    columns = {"thrust": values if values is not None else [float(i) for i in range(n)]}
    return build_chunk(
        [ts(i) for i in range(n)],
        ["thrust"],
        columns,
        msg_ids=msg_ids if any(m is not None for m in msg_ids) else None,
        stream_id=stream_id,
    )


def raw_parquet(msg_ids: list[str | None], stream_ids: list[str | None],
                n: int) -> bytes:
    """A hand-built chunk with per-row stream_id (including NULLs) — the
    shapes the client's DataFrame writer would never emit, so the server
    pre-checks can be exercised directly."""
    table = pa.table({
        "timestamp": pa.array([to_epoch_us(ts(i)) for i in range(n)], type=pa.timestamp("us")),
        "thrust": pa.array([float(i) for i in range(n)], type=pa.float64()),
        "msg_id": pa.array(msg_ids, type=pa.string()),
        "stream_id": pa.array(stream_ids, type=pa.string()),
    })
    buf = io.BytesIO()
    pq.write_table(table, buf, compression="snappy")
    return buf.getvalue()


def upload(client: Client, run: Run, data: bytes, tmp_path, name: str = "chunk.parquet"):
    path = tmp_path / name
    path.write_bytes(data)
    return client.upload_file(run, path)


def settle(handle, timeout: float = WAIT_TIMEOUT):
    return handle.wait(timeout=timeout, poll_interval=POLL)


def thrust_row_count(client: Client, run: Run) -> int:
    channels = run.channels()
    assert len(channels) == 1, [c.name for c in channels]
    assert channels[0].row_count is not None
    return channels[0].row_count


# -- the client-integration core: push with msg_id → COMPLETE → queryable --------


def test_push_msg_id_completes_and_is_queryable(client: Client, run: Run) -> None:
    with client.session(run, stream="fc1.imu_data") as s:
        s.push(ts(0), {"thrust": 1000.0}, msg_id=1)
        s.push(ts(1), {"thrust": 1050.0}, msg_id=2)
        handle = s.flush()
    assert handle is not None

    job = settle(handle)
    assert job.status is IngestJobStatus.COMPLETE
    assert thrust_row_count(client, run) == 2

    # Queryable: the series API returns the channel over its data extent.
    channels = run.channels()
    series = client.series(channels[0])
    assert series.channels[0].name == "thrust"
    assert len(series.timestamps) >= 1


# -- dedup: redundant upload reports deduplicated_rows ---------------------------


def test_redundant_upload_reports_deduplicated_rows(client: Client, run: Run, tmp_path) -> None:
    data = make_parquet(["1", "2", "3"], "fc1.imu_data", 3)

    first = settle(upload(client, run, data, tmp_path, "a.parquet"))
    assert first.status is IngestJobStatus.COMPLETE
    assert first.deduplicated_rows == 0

    # Same messages again: every pair is already stored → all deduplicated,
    # nothing new lands (first-writer-wins). The dedup count IS the proof
    # that each pair is stored exactly once: a re-upload of N known messages
    # that dedups N added none.
    second = settle(upload(client, run, data, tmp_path, "b.parquet"))
    assert second.status is IngestJobStatus.COMPLETE
    assert second.deduplicated_rows == 3


# -- overlapping differently-chunked uploads: each pair exactly once --------------


def test_overlapping_uploads_store_each_pair_once(client: Client, run: Run, tmp_path) -> None:
    # Chunk A carries messages 1,2,3; chunk B carries 2,3,4 — overlapping,
    # differently chunked (the umbilical-vs-RF shape). Unique pairs {1,2,3,4}.
    a = make_parquet(["1", "2", "3"], "fc1.imu_data", 3, values=[10.0, 20.0, 30.0])
    b = make_parquet(["2", "3", "4"], "fc1.imu_data", 3, values=[200.0, 300.0, 400.0])

    first = settle(upload(client, run, a, tmp_path, "a.parquet"))
    assert first.deduplicated_rows == 0
    second = settle(upload(client, run, b, tmp_path, "b.parquet"))

    # B's messages 2,3 are already stored (from A); only 4 is new. The
    # overlap deduping to exactly 2 proves those pairs are stored once — so
    # the unique pairs {1,2,3,4} are each stored exactly once.
    assert second.deduplicated_rows == 2


# -- per-stream uniqueness: same msg_id under different streams both ingest --------


def test_same_msg_id_different_streams_both_ingest(client: Client, run: Run, tmp_path) -> None:
    a = make_parquet(["1"], "fc1.imu_data", 1, values=[10.0])
    b = make_parquet(["1"], "fc1.gps_data", 1, values=[20.0])

    settle(upload(client, run, a, tmp_path, "a.parquet"))
    second = settle(upload(client, run, b, tmp_path, "b.parquet"))

    # The dedup key is the (stream_id, msg_id) pair: msg_id "1" under two
    # streams is two distinct messages — nothing dedups.
    assert second.deduplicated_rows == 0


# -- NULL-msg rows always ingest --------------------------------------------------


def test_null_msg_rows_always_ingest(client: Client, run: Run, tmp_path) -> None:
    # Two rows with msg_id, two without (null msg_id → never deduped).
    data = make_parquet(["1", "2", None, None], "fc1.imu_data", 4)

    first = settle(upload(client, run, data, tmp_path, "a.parquet"))
    assert first.deduplicated_rows == 0

    second = settle(upload(client, run, data, tmp_path, "b.parquet"))
    # The two msg_id rows dedup; the two null-msg rows insert again (NULL
    # never matches). A dedup count of 2 — not 4 — proves the null-msg rows
    # were not deduped.
    assert second.deduplicated_rows == 2


# -- plain-INSERT regression: no-msg_id uploads unchanged -------------------------


def test_plain_upload_regression(client: Client, run: Run, tmp_path) -> None:
    data = make_parquet([None, None, None], None, 3)  # no msg_id at all

    first = settle(upload(client, run, data, tmp_path, "a.parquet"))
    assert first.status is IngestJobStatus.COMPLETE
    assert first.deduplicated_rows is None  # never took the dedup path
    assert thrust_row_count(client, run) == 3

    second = settle(upload(client, run, data, tmp_path, "b.parquet"))
    # Plain uploads have no dedup: the rows insert again (unchanged legacy
    # behavior — design D12).
    assert second.deduplicated_rows is None
    assert thrust_row_count(client, run) == 6


# -- server pre-check failure paths (hand-built parquet) --------------------------


def test_intra_chunk_duplicate_pairs_fail_loud(client: Client, run: Run, tmp_path) -> None:
    # Two rows sharing one (stream_id, msg_id) pair inside a single chunk:
    # MERGE would insert both, so the server pre-check fails the job loud.
    data = raw_parquet(["1", "1"], ["s", "s"], 2)
    handle = upload(client, run, data, tmp_path, "dup.parquet")

    with pytest.raises(JobFailedError) as excinfo:
        settle(handle)
    assert "duplicate" in str(excinfo.value).lower()


def test_msg_id_without_stream_id_fails_loud(client: Client, run: Run, tmp_path) -> None:
    # A row with msg_id but NULL stream_id has no dedup key (design
    # D11-server); the server pre-check fails the job loud.
    data = raw_parquet(["1", "2"], [None, None], 2)
    handle = upload(client, run, data, tmp_path, "noStream.parquet")

    with pytest.raises(JobFailedError) as excinfo:
        settle(handle)
    assert "stream_id" in str(excinfo.value)
