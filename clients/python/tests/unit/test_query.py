"""Unit tests for the query surface (design D6/D8): series() range
resolution + bucket clamping + wide parsing, ingest_job(), JobHandle.wait()
settlement (COMPLETE / FAILED / SchemaMismatch / timeout), and
Series.to_pandas()."""
from __future__ import annotations

import json
import time
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from redata import (
    Client,
    IngestJobStatus,
    JobFailedError,
    JobHandle,
    JobTimeoutError,
    NotFoundError,
    RunChannel,
    SchemaMismatch,
    Stream,
)

T_MIN = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)
T_MAX = datetime(2026, 12, 1, 0, 9, 59, tzinfo=timezone.utc)


def stream(label: str = "") -> Stream:
    return Stream(
        id="stream-1",
        label=label,
        channel_count=1,
        created_at=T_MIN,
    )


class GqlRouter:
    """A MockTransport handler dispatching on the GraphQL operation: a queue
    of outcomes per operation (empty queue -> a default). Requests and their
    parsed bodies are recorded."""

    def __init__(self) -> None:
        self.queues: dict[str, list[object]] = {}
        self.defaults: dict[str, object] = {}
        self.bodies: list[dict] = []

    def route(self, needle: str, *outcomes: object, default: object = None) -> None:
        self.queues[needle] = list(outcomes)
        if default is not None:
            self.defaults[needle] = default

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.bodies.append(body)
        text = request.content.decode()
        for needle, queue in self.queues.items():
            if needle in text:
                outcome = queue.pop(0) if queue else self.defaults.get(needle)
                if isinstance(outcome, Exception):
                    raise outcome
                return httpx.Response(200, json={"data": outcome(body) if callable(outcome) else outcome})
        raise AssertionError(f"no route for query: {text[:200]}")


def make_client(router: GqlRouter) -> Client:
    return Client("http://testserver", transport=httpx.MockTransport(router))


def channel(name: str = "thrust", ts_min=T_MIN, ts_max=T_MAX, cid: str | None = None) -> RunChannel:
    s = stream()
    return RunChannel(
        id=cid or f"chan-{name}",
        name=name,
        # The implicit stream ("") contributes no prefix (design D3).
        qualified_name=f"{s.label}.{name}" if s.label else name,
        stream=s,
        unit="lbf",
        source_column=f"{name} [lbf]",
        value_type="double",
        metadata=None,
        row_count=600,
        ts_min=ts_min,
        ts_max=ts_max,
        created_at=T_MIN,
    )


def channel_payload(name: str = "thrust") -> dict:
    return {
        "id": f"chan-{name}",
        "name": name,
        "qualifiedName": name,  # implicit stream: the qualified name is bare
        "stream": {
            "id": "stream-1",
            "label": "",
            "channelCount": 1,
            "createdAt": "2026-12-01T00:00:00Z",
        },
        "unit": "lbf",
        "sourceColumn": f"{name} [lbf]",
        "valueType": "double",
        "rowCount": 600,
        "tsMin": "2026-12-01T00:00:00Z",
        "tsMax": "2026-12-01T00:09:59Z",
        "createdAt": "2026-12-01T00:10:00Z",
    }


def job_payload(status: str, **over) -> dict:
    base = {
        "id": "job-1",
        "filename": "chunk.parquet",
        "sizeBytes": 100,
        "status": status,
        "error": None,
        "channelCount": 2,
        "timeColumn": "timestamp",
        "deduplicatedRows": None,
        "chunkId": None,
        "sessionId": None,
        "createdAt": "2026-12-01T00:00:00Z",
        "updatedAt": "2026-12-01T00:00:01Z",
    }
    base.update(over)
    return base


# -- series(): range resolution & clamping -------------------------------------


def test_series_auto_range_from_channel_extent() -> None:
    router = GqlRouter()
    router.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"), "timestamps": [1.0, 2.0], "values": [10.0, None]},
    ]})
    c = make_client(router)

    c.series(channel("thrust"))

    variables = router.bodies[0]["variables"]["input"]
    assert variables["channelIds"] == ["chan-thrust"]
    # Auto range = the channel's own ts_min..ts_max, rendered RFC3339 UTC.
    assert variables["from"] == "2026-12-01T00:00:00Z"
    assert variables["to"] == "2026-12-01T00:09:59Z"
    assert variables["buckets"] == 1200  # default


def test_series_relative_since_anchors_to_now() -> None:
    router = GqlRouter()
    router.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"), "timestamps": [1.0], "values": [10.0]},
    ]})
    c = make_client(router)
    now = datetime.now(timezone.utc)
    # A channel with recent data, so a "-1h" window is a valid (non-empty)
    # range: from ≈ now-1h, to falls back to the channel's ts_max.
    recent = channel("thrust", ts_min=now - timedelta(hours=3), ts_max=now)
    before = datetime.now(timezone.utc)

    c.series(recent, since="-1h")

    variables = router.bodies[0]["variables"]["input"]
    start = datetime.fromisoformat(variables["from"].replace("Z", "+00:00"))
    # from ≈ now - 1h (a hair after `before`, since the client resolves it).
    assert timedelta(minutes=59) < before - start <= timedelta(hours=1, minutes=1)
    # to falls back to the channel's ts_max (rendered RFC3339 UTC).
    assert variables["to"] == now.isoformat().replace("+00:00", "Z")


def test_series_absolute_bounds_and_bucket_clamp() -> None:
    router = GqlRouter()
    router.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"), "timestamps": [1.0], "values": [10.0]},
    ]})
    c = make_client(router)

    c.series(
        channel("thrust"),
        since="2026-06-01T00:00:00Z",
        until="2026-06-02T00:00:00Z",
        buckets=99999,
    )
    variables = router.bodies[0]["variables"]["input"]
    assert variables["from"] == "2026-06-01T00:00:00Z"
    assert variables["to"] == "2026-06-02T00:00:00Z"
    assert variables["buckets"] == 10000  # clamped to the server's upper bound

    c.series(channel("thrust"), buckets=0)
    assert router.bodies[1]["variables"]["input"]["buckets"] == 1  # clamped low


def test_series_rejects_empty_and_bad_expressions() -> None:
    c = make_client(GqlRouter())
    with pytest.raises(ValueError, match="at least one channel"):
        c.series([])
    with pytest.raises(ValueError, match="unrecognised time expression"):
        c.series(channel("thrust"), since="last tuesday")


def test_series_multi_channel_shared_grid() -> None:
    router = GqlRouter()
    router.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"), "timestamps": [1.0, 2.0], "values": [10.0, 11.0]},
        {"channel": channel_payload("ego"), "timestamps": [1.0, 2.0], "values": [None, 21.0]},
    ]})
    c = make_client(router)

    series = c.series([channel("thrust"), channel("ego")])

    assert router.bodies[0]["variables"]["input"]["channelIds"] == ["chan-thrust", "chan-ego"]
    assert [ch.name for ch in series.channels] == ["thrust", "ego"]
    # The parsed channels carry their stream association + qualified name.
    assert series.channels[0].qualified_name == "thrust"  # implicit stream: bare
    assert series.channels[0].stream.label == ""
    assert series.timestamps == [1.0, 2.0]
    assert series.values["thrust"] == [10.0, 11.0]
    assert series.values["ego"] == [None, 21.0]
    # No timestampsUs on the wire (server predates the additive field):
    # the client degrades — the µs axis stays None, nothing else changes.
    assert series.timestamps_us is None


def test_series_ignores_extra_server_fields() -> None:
    # plot-resolution: the server grows valuesMin/valuesMax on Series. The
    # client parses the fields it knows and ignores the rest — the
    # documented contract in query.py ("extra server fields are ignored"),
    # so a newer server against an older client keeps working.
    router = GqlRouter()
    router.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"), "timestamps": [1.0, 2.0],
         "values": [10.0, None],
         "valuesMin": [9.0, None], "valuesMax": [11.0, None]},
    ]})
    c = make_client(router)

    series = c.series([channel("thrust")])

    assert series.timestamps == [1.0, 2.0]
    assert series.values["thrust"] == [10.0, None]


def test_series_rejects_duplicate_names_and_misaligned_grids() -> None:
    router = GqlRouter()
    router.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"), "timestamps": [1.0], "values": [1.0]},
        {"channel": channel_payload("thrust"), "timestamps": [1.0], "values": [2.0]},
    ]})
    # parse keys by name; the two rows share the name "thrust".
    c = make_client(router)
    with pytest.raises(ValueError, match="duplicate channel name"):
        c.series([channel("thrust"), channel("thrust", cid="chan-thrust-2")])

    router2 = GqlRouter()
    router2.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"), "timestamps": [1.0], "values": [1.0]},
        {"channel": channel_payload("ego"), "timestamps": [9.9], "values": [2.0]},
    ]})
    c2 = make_client(router2)
    with pytest.raises(ValueError, match="misaligned grids"):
        c2.series([channel("thrust"), channel("ego")])

    router3 = GqlRouter()
    router3.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"), "timestamps": [1.0],
         "timestampsUs": [1], "values": [1.0]},
        {"channel": channel_payload("ego"), "timestamps": [1.0],
         "timestampsUs": [2], "values": [2.0]},
    ]})
    c3 = make_client(router3)
    with pytest.raises(ValueError, match="misaligned grids"):
        c3.series([channel("thrust"), channel("ego")])


def test_series_parses_timestamps_us() -> None:
    # The additive µs axis: exact integers on the wire, the same bucket
    # grid as `timestamps` (the seconds field is the µs integer / 10^6,
    # so the two never disagree).
    router = GqlRouter()
    router.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"),
         "timestamps": [1764547200.0, 1764547200.000001],
         "timestampsUs": [1764547200000000, 1764547200000001],
         "values": [10.0, 11.0]},
    ]})
    c = make_client(router)

    series = c.series([channel("thrust")])

    # The selection set asks for the additive field.
    assert "timestampsUs" in router.bodies[0]["query"]
    assert series.timestamps_us == [1764547200000000, 1764547200000001]
    assert all(isinstance(t, int) for t in series.timestamps_us)
    assert series.timestamps == [t / 1_000_000 for t in series.timestamps_us]


# -- Series.to_pandas -----------------------------------------------------------


def test_series_to_pandas() -> None:
    router = GqlRouter()
    router.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"), "timestamps": [0.0, 1.0], "values": [10.0, None]},
        {"channel": channel_payload("ego"), "timestamps": [0.0, 1.0], "values": [20.0, 21.0]},
    ]})
    c = make_client(router)
    series = c.series([channel("thrust"), channel("ego")])

    df = series.to_pandas()
    assert list(df.columns) == ["ts", "thrust", "ego"]
    assert str(df["ts"].dt.tz) == "UTC"
    assert df["thrust"].isna().tolist() == [False, True]  # gap -> NaN
    assert df["ego"].tolist() == [20.0, 21.0]
    assert len(df) == 2


def test_series_to_pandas_prefers_the_us_axis() -> None:
    # With the exact-µs axis on the wire, the ts column is built from it
    # (unit="us"): the .000001 sample lands on the exact microsecond,
    # free of the float-seconds path's representation noise.
    router = GqlRouter()
    us0 = 1764547200000000  # 2025-12-01T00:00:00Z
    router.route("series(input", default=lambda body: {"series": [
        {"channel": channel_payload("thrust"),
         "timestamps": [us0 / 1e6, (us0 + 1) / 1e6],
         "timestampsUs": [us0, us0 + 1],
         "values": [10.0, None]},
    ]})
    c = make_client(router)
    series = c.series([channel("thrust")])

    df = series.to_pandas()
    assert str(df["ts"].dt.tz) == "UTC"
    assert df["ts"].iloc[1].microsecond == 1
    assert df["thrust"].isna().tolist() == [False, True]  # gap -> NaN


# -- ingest_job ------------------------------------------------------------------


def test_ingest_job_parses_and_unknown_raises() -> None:
    router = GqlRouter()
    router.route("ingestJob(id", default=lambda body: {"ingestJob": job_payload(
        "COMPLETE", deduplicatedRows=3,
    )})
    c = make_client(router)

    job = c.ingest_job("job-1")
    assert job.status is IngestJobStatus.COMPLETE
    assert job.deduplicated_rows == 3
    assert job.settled

    router.route("ingestJob(id", default=lambda body: {"ingestJob": None})
    with pytest.raises(NotFoundError, match="not found"):
        c.ingest_job("nope")


# -- JobHandle.wait ---------------------------------------------------------------


def test_wait_polls_until_complete() -> None:
    router = GqlRouter()
    router.route("ingestJob(id",
        {"ingestJob": job_payload("RECEIVED")},
        {"ingestJob": job_payload("INGESTING")},
        {"ingestJob": job_payload("COMPLETE", deduplicatedRows=2)},
    )
    c = make_client(router)
    handle = JobHandle(c, "job-1")

    job = handle.wait(timeout=5, poll_interval=0.01, sleep=lambda _: None)
    assert job.status is IngestJobStatus.COMPLETE
    assert job.deduplicated_rows == 2


def test_wait_failed_raises_job_failed() -> None:
    router = GqlRouter()
    router.route("ingestJob(id", default=lambda body: {
        "ingestJob": job_payload("FAILED", error="parquet: column 'label' is not numeric"),
    })
    c = make_client(router)
    with pytest.raises(JobFailedError, match="not numeric"):
        JobHandle(c, "job-1").wait(timeout=5, poll_interval=0.01, sleep=lambda _: None)


def test_wait_schema_mismatch_raises_typed() -> None:
    router = GqlRouter()
    router.route("ingestJob(id", default=lambda body: {
        "ingestJob": job_payload("FAILED", error="schema mismatch: run table X is missing column \"ego\""),
    })
    c = make_client(router)
    with pytest.raises(SchemaMismatch, match="schema mismatch"):
        JobHandle(c, "job-1").wait(timeout=5, poll_interval=0.01, sleep=lambda _: None)
    # SchemaMismatch is a JobFailedError — callers catching the family still catch it.
    assert issubclass(SchemaMismatch, JobFailedError)


def test_wait_timeout_raises() -> None:
    router = GqlRouter()
    router.route("ingestJob(id", default=lambda body: {"ingestJob": job_payload("INGESTING")})
    c = make_client(router)
    with pytest.raises(JobTimeoutError, match="did not settle"):
        JobHandle(c, "job-1").wait(timeout=0.05, poll_interval=0.01, sleep=time.sleep)
