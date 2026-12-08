"""Integration tests for the stream hierarchy through the client's public API
(design: docs/design/stream-hierarchy/design.md → D3/D6/D8 → "Test strategy"
→ Client integration). Skipped cleanly unless REDATA_TEST_SERVER_URL is set.

Each test drives a live server end to end on its own fresh run (the
integration conftest's `run` fixture): upload with and without stream
labels, wait for the jobs, then verify the streams listing and the channels'
stream association + qualified names — exact, bucketing-free assertions. No
dependency on any pre-existing bench run."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from redata import Client, IngestJobStatus, Run
from redata.parquet import build_chunk

BASE = datetime(2026, 1, 1, tzinfo=timezone.utc)
WAIT_TIMEOUT = 90.0
POLL = 0.5


def ts(i: int) -> datetime:
    return BASE + timedelta(seconds=i)


def chunk(channels: list[str], n: int, stream_id: str | None = None,
          msg_ids: list[str] | None = None) -> bytes:
    """A wide chunk: timestamp + the given channels (values 0..n-1 each),
    with the reserved msg_id/stream_id columns when a stream label rides
    along (both-or-neither, design D11-python-server)."""
    columns = {name: [float(i) for i in range(n)] for name in channels}
    return build_chunk(
        [ts(i) for i in range(n)],
        channels,
        columns,
        msg_ids=msg_ids,
        stream_id=stream_id,
    )


def settle(handle, timeout: float = WAIT_TIMEOUT):
    return handle.wait(timeout=timeout, poll_interval=POLL)


def upload(client: Client, run: Run, data: bytes, tmp_path, name: str):
    path = tmp_path / name
    path.write_bytes(data)
    return client.upload_file(run, path)


# -- streams listing + channel stream association --------------------------------


def test_run_streams_lists_implicit_and_labeled_streams(client: Client, run: Run,
                                                         tmp_path) -> None:
    # A plain upload (no stream_id column) lands in the implicit "" stream;
    # a labeled upload resolves its own stream (design D2).
    plain = settle(upload(client, run, chunk(["thrust"], 3), tmp_path, "plain.parquet"))
    assert plain.status is IngestJobStatus.COMPLETE

    labeled = settle(upload(
        client, run,
        chunk(["thrust"], 3, stream_id="fc1.imu_data", msg_ids=["1", "2", "3"]),
        tmp_path, "imu.parquet",
    ))
    assert labeled.status is IngestJobStatus.COMPLETE

    streams = run.streams()
    assert [s.label for s in streams] == ["", "fc1.imu_data"]  # implicit first
    assert streams[0].channel_count == 1
    assert streams[1].channel_count == 1
    assert streams[1].created_at.year == 2026

    channels = run.channels()
    by_qualified = {ch.qualified_name: ch for ch in channels}
    assert set(by_qualified) == {"thrust", "fc1.imu_data.thrust"}
    # The qualified name is <stream label>.<within-stream name>; the
    # implicit stream contributes no prefix (design D3).
    assert by_qualified["thrust"].name == "thrust"
    assert by_qualified["thrust"].stream.label == ""
    assert by_qualified["thrust"].stream.id == streams[0].id
    assert by_qualified["fc1.imu_data.thrust"].name == "thrust"
    assert by_qualified["fc1.imu_data.thrust"].stream.label == "fc1.imu_data"
    assert by_qualified["fc1.imu_data.thrust"].stream.id == streams[1].id


# -- the same bare name under two streams: distinct qualified identities ----------


def test_same_bare_name_across_streams_stays_distinct(client: Client, run: Run,
                                                      tmp_path) -> None:
    # The D3 probe's shape: two streams each carry a "thrust" channel —
    # distinct channels (distinct qualified names), not a collision.
    settle(upload(client, run,
                  chunk(["thrust"], 2, stream_id="fc1.imu_data", msg_ids=["1", "2"]),
                  tmp_path, "imu.parquet"))
    settle(upload(client, run,
                  chunk(["thrust"], 2, stream_id="fc1.gps_data", msg_ids=["1", "2"]),
                  tmp_path, "gps.parquet"))

    channels = run.channels()
    assert [ch.name for ch in channels] == ["thrust", "thrust"]  # bare names coincide
    assert {ch.qualified_name for ch in channels} == {
        "fc1.imu_data.thrust", "fc1.gps_data.thrust",
    }
    streams = {s.label: s for s in run.streams()}
    assert set(streams) == {"fc1.imu_data", "fc1.gps_data"}
    for ch in channels:
        assert ch.stream.id == streams[ch.stream.label].id
        assert streams[ch.stream.label].channel_count == 1


# -- dotted channel names within a stream (design D3: names may nest) --------------


def test_dotted_channel_name_qualifies_under_its_stream(client: Client, run: Run) -> None:
    # A session's stream label qualifies the channel's (itself dotted) name
    # server-side: fc1.gps1 + position.altitude → fc1.gps1.position.altitude.
    with client.session(run, stream="fc1.gps1") as s:
        s.push(ts(0), {"position.altitude": 1000.0}, msg_id=1)
        s.push(ts(1), {"position.altitude": 1050.0}, msg_id=2)
        handle = s.flush()
    job = settle(handle)
    assert job.status is IngestJobStatus.COMPLETE

    channels = run.channels()
    assert len(channels) == 1
    ch = channels[0]
    assert ch.name == "position.altitude"
    assert ch.qualified_name == "fc1.gps1.position.altitude"
    assert ch.stream.label == "fc1.gps1"

    # Queryable through the unchanged series path.
    series = client.series(ch)
    assert len(series.timestamps) >= 1


# -- series on a stream's channels resolves its stream association -----------------


def test_series_channels_carry_stream_and_qualified_name(client: Client, run: Run,
                                                         tmp_path) -> None:
    settle(upload(client, run,
                  chunk(["thrust"], 5, stream_id="fc1.imu_data",
                        msg_ids=["1", "2", "3", "4", "5"]),
                  tmp_path, "imu.parquet"))

    channels = run.channels()
    series = client.series(channels[0])
    ch = series.channels[0]
    assert ch.qualified_name == "fc1.imu_data.thrust"
    assert ch.stream.label == "fc1.imu_data"
    assert len(series.timestamps) >= 1
