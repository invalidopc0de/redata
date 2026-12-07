"""Unit tests for live-push sessions (design D2/D3/D4): flush thresholds,
fixed-chunk_id retries, blocking backpressure, msg_id/string stamping, and
the loud-failure paths — plus the Client's upload_file/upload_dataframe
entry points."""
from __future__ import annotations

import io
import time
import types
from datetime import datetime, timezone

import httpx
import pyarrow.parquet as pq
import pytest

from redata import Client, JobHandle, Session, UploadError
from redata.parquet import build_chunk

from helpers import field, file_part

T0 = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)
JOB_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
RUN_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc"


class SessionRouter:
    """A MockTransport handler for the upload endpoint: a queue of outcomes
    (one per request; empty queue -> 202). Requests are recorded."""

    def __init__(self, outcomes: list[object] | None = None) -> None:
        self.outcomes = list(outcomes or [])
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.outcomes:
            outcome = self.outcomes.pop(0)
        else:
            outcome = httpx.Response(202, json={"id": JOB_ID, "status": "RECEIVED"})
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def make_client(router: SessionRouter) -> Client:
    return Client("http://testserver", transport=httpx.MockTransport(router))


def make_session(router: SessionRouter, **kwargs) -> Session:
    run = types.SimpleNamespace(id=RUN_ID)
    defaults = dict(sleep=lambda _: None, backoff_base=0.0, max_attempts=5)
    defaults.update(kwargs)
    return Session(make_client(router), run, **defaults)  # type: ignore[arg-type]


def chunk_of(router: SessionRouter, index: int = 0) -> "pq.ParquetFile":
    _, data = file_part(router.requests[index])
    return pq.ParquetFile(io.BytesIO(data))


def test_flush_threshold_uploads_whole_buffer() -> None:
    router = SessionRouter()
    s = make_session(router, flush_rows=2)

    s.push(T0, {"thrust": 1000.0})
    assert len(router.requests) == 0  # below the threshold
    s.push(T0.replace(second=1), {"thrust": 1050.0})

    assert len(router.requests) == 1  # threshold fired
    assert s.buffered_rows == 0
    table = chunk_of(router).read()
    assert table.column("thrust").to_pylist() == [1000.0, 1050.0]
    assert s.stream == ""  # default: the implicit run-wide stream


def test_flush_interval_fires_on_a_later_push() -> None:
    router = SessionRouter()
    s = make_session(router, flush_rows=100, flush_interval=0.05)

    s.push(T0, {"v": 1.0})
    assert len(router.requests) == 0
    time.sleep(0.06)
    s.push(T0.replace(second=1), {"v": 2.0})  # interval elapsed -> flush

    assert len(router.requests) == 1
    assert chunk_of(router).read().num_rows == 2


def test_retry_reuses_the_fixed_chunk_id() -> None:
    # Design D3: a network blip re-sends the SAME chunk_id; the server's
    # job idempotency makes the retry safe.
    router = SessionRouter([
        httpx.Response(503, text="unavailable"),
        httpx.Response(202, json={"id": JOB_ID, "status": "RECEIVED"}),
    ])
    s = make_session(router, flush_rows=1)
    s.push(T0, {"v": 1.0})

    assert len(router.requests) == 2
    chunk_ids = {field(r, "chunkId") for r in router.requests}
    assert len(chunk_ids) == 1  # fixed across retries
    assert s.buffered_rows == 0


def test_backpressure_blocks_then_drains() -> None:
    # Design D4: past the cap, push blocks (not drops) until the endpoint
    # drains the buffer. The first attempt fails; the retry succeeds — the
    # blocking push returns only once the data is accepted.
    router = SessionRouter([httpx.Response(503, text="unavailable")])
    s = make_session(router, flush_rows=100, flush_interval=3600, max_buffer_rows=2)

    s.push(T0, {"v": 1.0})
    assert len(router.requests) == 0  # under the cap, no threshold flush
    s.push(T0.replace(second=1), {"v": 2.0})  # hits the cap -> blocks

    assert len(router.requests) == 2  # failed attempt + successful retry
    assert s.buffered_rows == 0  # nothing dropped, nothing stuck
    assert chunk_of(router).read().num_rows == 2


def test_close_flushes_the_remainder_once() -> None:
    router = SessionRouter()
    s = make_session(router, flush_rows=100)
    s.push(T0, {"v": 1.0})
    assert len(router.requests) == 0

    s.close()
    assert len(router.requests) == 1
    assert s.buffered_rows == 0
    s.close()  # idempotent
    assert len(router.requests) == 1


def test_close_with_a_dead_endpoint_raises_loud() -> None:
    router = SessionRouter([httpx.Response(500)] * 20)
    s = make_session(router, flush_rows=100)
    s.push(T0, {"v": 1.0})

    with pytest.raises(UploadError, match="1 row\\(s\\) could not be delivered"):
        s.close()


def test_failed_close_stays_open_and_retries() -> None:
    # A failed close() must not strand the data: the session stays open and
    # a later close()/flush() retries the drain under the SAME chunk_id
    # (design D4 — nothing dropped, and nothing made unreachable).
    router = SessionRouter([httpx.Response(500)] * 5)
    s = make_session(router, flush_rows=100)
    s.push(T0, {"v": 1.0})

    with pytest.raises(UploadError, match="could not be delivered"):
        s.close()
    assert s.buffered_rows == 1  # the row is still here
    assert len(router.requests) == 5  # attempts exhausted, then it stopped

    # The endpoint recovers. The session is still open (push works), and
    # the retry close() re-sends the pending chunk under its original
    # chunk_id before flushing the new row as its own chunk.
    router.outcomes.clear()
    stuck_chunk_id = field(router.requests[0], "chunkId")
    s.push(T0.replace(second=1), {"v": 2.0})
    s.close()

    assert s.buffered_rows == 0
    assert len(router.requests) == 7  # chunk A retried once + chunk B
    assert field(router.requests[5], "chunkId") == stuck_chunk_id
    assert field(router.requests[6], "chunkId") != stuck_chunk_id
    assert chunk_of(router, 5).read().column("v").to_pylist() == [1.0]
    assert chunk_of(router, 6).read().column("v").to_pylist() == [2.0]


def test_failed_flush_leaves_rows_retryable() -> None:
    # The flush() analogue of the close() retry: a failed flush keeps the
    # rows pending; a later flush retries them under the same chunk_id.
    router = SessionRouter([httpx.Response(503)] * 5)
    s = make_session(router, flush_rows=100)
    s.push(T0, {"v": 1.0})

    with pytest.raises(UploadError, match="could not be delivered"):
        s.flush()
    assert s.buffered_rows == 1  # rows stay pending, not dropped

    router.outcomes.clear()
    stuck_chunk_id = field(router.requests[0], "chunkId")
    handle = s.flush()

    assert isinstance(handle, JobHandle)
    assert s.buffered_rows == 0
    assert len(router.requests) == 6
    assert field(router.requests[5], "chunkId") == stuck_chunk_id  # same id, now accepted


def test_context_manager_flushes_on_exit() -> None:
    router = SessionRouter()
    run = types.SimpleNamespace(id=RUN_ID)
    with Session(make_client(router), run, flush_rows=100, sleep=lambda _: None) as s:
        s.push(T0, {"v": 1.0})
    assert len(router.requests) == 1
    assert s.buffered_rows == 0


def test_channel_set_is_fixed_by_the_first_push() -> None:
    router = SessionRouter()
    s = make_session(router)
    s.push(T0, {"thrust": 1.0})
    with pytest.raises(ValueError, match="channel set changed"):
        s.push(T0.replace(second=1), {"ego": 2.0})
    # A subset/superset of the same keys is equally wrong; None values are
    # fine (dropouts become parquet nulls).
    s.push(T0.replace(second=1), {"thrust": None})
    assert s.buffered_rows == 2


def test_push_rejects_empty_values() -> None:
    # A timestamp-only chunk is guaranteed to fail the server's discovery
    # ("file has no value channels") — reject it client-side instead of
    # feeding a doomed job (the slice's fail-loud-early stance).
    s = make_session(SessionRouter())
    with pytest.raises(ValueError, match="value channel"):
        s.push(T0, {})
    assert s.buffered_rows == 0


def test_msg_id_stringification_and_stream_stamp() -> None:
    router = SessionRouter()
    s = make_session(router, flush_rows=2, stream="fc1.imu_data")
    s.push(T0, {"v": 1.0}, msg_id=42)  # int -> "42"
    s.push(T0.replace(second=1), {"v": 2.0}, msg_id="7")
    table = chunk_of(router).read()
    assert table.column("msg_id").to_pylist() == ["42", "7"]
    # The session's stream label stamps every row (design D11-server).
    assert table.column("stream_id").to_pylist() == ["fc1.imu_data"] * 2

    # float/bool msg_ids are rejected client-side, before buffering.
    s2 = make_session(SessionRouter(), flush_rows=100)
    with pytest.raises(ValueError, match="float"):
        s2.push(T0, {"v": 1.0}, msg_id=1.5)
    with pytest.raises(ValueError, match="bool"):
        s2.push(T0, {"v": 1.0}, msg_id=True)
    assert s2.buffered_rows == 0


def test_rows_without_msg_ids_carry_no_reserved_columns() -> None:
    router = SessionRouter()
    s = make_session(router, flush_rows=1)
    s.push(T0, {"v": 1.0})  # no msg_id anywhere -> legacy shape
    names = chunk_of(router).read().schema.names
    assert "msg_id" not in names and "stream_id" not in names


def test_push_many_arities() -> None:
    router = SessionRouter()
    s = make_session(router, flush_rows=3)
    s.push_many([
        (T0, {"v": 1.0}),
        (T0.replace(second=1), {"v": 2.0}, 5),
        (T0.replace(second=2), {"v": 3.0}),
    ])
    assert len(router.requests) == 1
    table = chunk_of(router).read()
    assert table.column("msg_id").to_pylist() == [None, "5", None]

    with pytest.raises(ValueError, match="push_many rows"):
        s.push_many([(T0,)])


def test_push_after_close_raises() -> None:
    router = SessionRouter()
    s = make_session(router)
    s.close()
    with pytest.raises(RuntimeError, match="closed"):
        s.push(T0, {"v": 1.0})


def test_session_rejects_bad_flush_and_retry_policy() -> None:
    # The constructor validates the whole policy up front: max_attempts=0
    # used to reach an assert in the upload loop (vanishing under `python -O`).
    with pytest.raises(ValueError, match="max_attempts"):
        make_session(SessionRouter(), max_attempts=0)
    with pytest.raises(ValueError, match="flush_interval"):
        make_session(SessionRouter(), flush_interval=-1.0)
    with pytest.raises(ValueError, match="backoff"):
        make_session(SessionRouter(), backoff_base=-1.0)


def test_flush_returns_handle_only_for_what_it_delivers() -> None:
    router = SessionRouter()
    s = make_session(router, flush_rows=100)
    assert s.flush() is None  # nothing buffered -> no stale handle
    s.push(T0, {"v": 1.0})
    handle = s.flush()
    assert isinstance(handle, JobHandle)
    assert handle.id == JOB_ID
    assert len(router.requests) == 1


def test_session_id_is_sent_as_the_grouping_tag() -> None:
    router = SessionRouter()
    s = make_session(router, flush_rows=1)
    s.push(T0, {"v": 1.0})
    assert field(router.requests[0], "sessionId") == s.session_id


# -- Client entry points ---------------------------------------------------------


def test_upload_file_reads_and_sends(tmp_path) -> None:
    data = build_chunk([T0], ["v"], {"v": [1.0]})
    path = tmp_path / "recorded.parquet"
    path.write_bytes(data)

    router = SessionRouter()
    c = make_client(router)
    run = types.SimpleNamespace(id=RUN_ID)
    handle = c.upload_file(run, path, time_column="timestamp")

    assert isinstance(handle, JobHandle)
    assert handle.id == JOB_ID
    request = router.requests[0]
    filename, sent = file_part(request)
    assert filename == "recorded.parquet"
    assert sent == data
    assert field(request, "timeColumn") == "timestamp"
    assert field(request, "chunkId")  # a fresh chunk_id was minted


def test_upload_dataframe_converts_and_sends() -> None:
    import pandas as pd

    df = pd.DataFrame({
        "timestamp": pd.to_datetime(["2026-12-01T00:00:00Z", "2026-12-01T00:00:01Z"]),
        "thrust": [1000.0, 1050.0],
        "msg_id": [7, 8],
    })
    router = SessionRouter()
    c = make_client(router)
    run = types.SimpleNamespace(id=RUN_ID)
    handle = c.upload_dataframe(run, df, stream_id="fc1.imu_data")

    assert handle.id == JOB_ID
    _, sent = file_part(router.requests[0])
    table = pq.read_table(io.BytesIO(sent))
    assert table.column("thrust").to_pylist() == [1000.0, 1050.0]
    assert table.column("msg_id").to_pylist() == ["7", "8"]
    assert table.column("stream_id").to_pylist() == ["fc1.imu_data"] * 2
