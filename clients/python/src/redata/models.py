"""Data models returned by the client (design D8: the GraphQL wire surface
stays hidden — these are the objects callers hold).

Timestamps are parsed to aware UTC datetimes; the server renders RFC3339
with a "Z" suffix, which `datetime.fromisoformat` only accepts after the
Z→+00:00 swap (the same idiom the repo's smoke scripts use)."""
from __future__ import annotations

import enum
from dataclasses import dataclass, field
from datetime import datetime
from typing import TYPE_CHECKING

if TYPE_CHECKING:  # pragma: no cover
    import pandas as pd

    from .client import Client


def parse_time(value: str | None) -> datetime | None:
    """RFC3339 → aware datetime; None stays None (optional fields)."""
    if value is None:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


class IngestJobStatus(enum.Enum):
    """The server's job lifecycle (schema: IngestJobStatus)."""

    RECEIVED = "RECEIVED"
    INGESTING = "INGESTING"
    COMPLETE = "COMPLETE"
    FAILED = "FAILED"

    @property
    def settled(self) -> bool:
        return self in (IngestJobStatus.COMPLETE, IngestJobStatus.FAILED)


@dataclass
class Run:
    """A test/mission run — the unit every ingest and query hangs off.

    `client` is the back-reference `channels()` queries through; it is
    excluded from equality and repr (two Runs of the same id are the same
    run regardless of which client fetched them)."""

    client: "Client" = field(compare=False, repr=False)
    id: str
    name: str
    created_at: datetime
    updated_at: datetime

    def channels(self) -> list[RunChannel]:
        """The run's telemetry channels (design D8: `run.channels()`)."""
        return self.client.run_channels(self)

    def streams(self) -> list[Stream]:
        """The run's streams, implicit `""` stream first (design D8:
        `run.streams()`; schema `runStreams(runId:)`)."""
        return self.client.run_streams(self)

    def properties(self) -> list[RunProperty]:
        """The run's metadata properties, ordered by name (design D8:
        `run.properties()`; schema `runProperties(runId:)`)."""
        return self.client.run_properties(self)


@dataclass
class RunProperty:
    """One run-level metadata property (schema `RunProperty`, stored in
    `redata_run_properties`): a flat string→string key-value namespace per
    run, upserted on `(run_id, name)` — setting the same key twice updates
    the value in place. `id` is the row key the server's update/delete
    mutations take; the caller always already holds the `Run`, so `run_id`
    is not carried. Properties are mutable after the fact — a consumer that
    needs a stable view snapshots them."""

    id: str
    name: str
    value: str


@dataclass
class Stream:
    """A logical data stream of a run (stream-hierarchy design D1/D6): a
    run's disjoint data sources sharing one Iceberg table. `label` is the
    dedup `stream_id` value stamped on the stream's rows — a generic dotted
    path, opaque to the server; `""` is the implicit run-wide stream that
    plain uploads (no `stream_id` column) land in. `channel_count` is how
    many of the run's channels belong to this stream (streams with no
    channels are not listed)."""

    id: str
    label: str
    channel_count: int
    created_at: datetime


@dataclass
class RunChannel:
    """One telemetry channel of a run (the catalog row the series query
    resolves). `ts_min`/`ts_max` bound the ingested data and drive
    `Client.series`'s automatic range.

    A channel belongs to exactly one stream (`stream`, stream-hierarchy
    design D2); its canonical identity is `qualified_name` —
    `<stream label>.<name>` (e.g. `fc1.gps1.altitude`; the bare name for
    the implicit stream), unique per run (design D3). `name` is the
    within-stream name and may itself be dotted (`position.altitude`).

    No `run_id`: the caller always already holds the `Run` a channel
    belongs to, so the client neither requests nor carries it. (The server
    populates the schema's nested `run` field — it used not to, a
    pre-existing server gap (S-1 in the slice's review register) fixed
    server-side in this slice.)

    `value_type` is the channel's Iceberg/Trino column type (the
    channel-types slice): "tinyint"/"smallint"/"integer"/"bigint"/
    "real"/"double"/"boolean"/"decimal(p, s)" — decimals carry the
    space, exactly as the ingest path renders them (the enumeration is
    what the server records today; a future type could join). None
    means "not recorded": channels registered before the server
    recorded types (the catalog holds NULL).

    `metadata` is the channel's declared metadata object (the
    round-2 follow-up): the source system's per-channel declarations the
    ingest contract carries — today the enum label map under
    "enum_map" ({"0": "PAD_HOLD", ...}), which rode the run's properties
    until the map moved to the channel it encodes. An undeclared channel
    carries {} (the catalog column is NOT NULL DEFAULT '{}'); None only
    when a server predates the field."""

    id: str
    name: str
    qualified_name: str
    stream: Stream
    unit: str | None
    source_column: str
    value_type: str | None
    metadata: dict | None
    row_count: int | None
    ts_min: datetime | None
    ts_max: datetime | None
    created_at: datetime


@dataclass
class Series:
    """The wide result of `Client.series()`: every queried channel on one
    shared bucketed time grid (the server buckets all channels of a query
    over the same range, so the timestamps align).

    `timestamps` are epoch seconds (the server's grid); `timestamps_us`
    is the same axis as exact integer epoch microseconds (None when the
    server predates the field); `values` maps channel name to per-bucket
    values (None = a gap in the data)."""

    channels: list[RunChannel]
    timestamps: list[float]
    values: dict[str, list[float | None]]
    timestamps_us: list[int] | None = None

    def to_pandas(self) -> pd.DataFrame:
        """Wide DataFrame: a UTC `ts` column plus one column per channel
        (needs the pandas extra — design D7). Gaps become NaN. Duplicate
        channel names across the queried channels are rejected at query
        time, so the columns are unambiguous."""
        import pandas as pd

        if self.timestamps_us is not None:
            # The exact-integer axis when the server provides it: the
            # float-seconds path would carry sub-µs representation noise.
            ts = pd.to_datetime(self.timestamps_us, unit="us", utc=True)
        else:
            ts = pd.to_datetime(self.timestamps, unit="s", utc=True)
        data: dict[str, object] = {"ts": ts}
        for ch in self.channels:
            data[ch.name] = pd.array(self.values[ch.name], dtype="float64")
        return pd.DataFrame(data)


@dataclass
class IngestJob:
    """One uploaded Parquet file moving through the server's pipeline.

    `deduplicated_rows` is how many rows this job's MERGE load dropped as
    duplicates of already-stored `(stream_id, msg_id)` pairs (design D15);
    None means the job never took the dedup path (its file carried no
    msg_id), 0 means the path ran and discarded nothing."""

    id: str
    filename: str
    size_bytes: int
    status: IngestJobStatus
    error: str | None
    channel_count: int | None
    time_column: str | None
    deduplicated_rows: int | None
    chunk_id: str | None
    session_id: str | None
    created_at: datetime
    updated_at: datetime

    @property
    def settled(self) -> bool:
        return self.status.settled


class ReviewStatus(enum.Enum):
    """The server's review lifecycle (schema: ReviewStatus): running from
    creation until the review is finished."""

    RUNNING = "RUNNING"
    COMPLETE = "COMPLETE"


class ReviewVerdict(enum.Enum):
    """A finished review's overall verdict (schema: ReviewVerdict —
    pyreviewer's Verdict vocabulary)."""

    PASS = "PASS"
    FAIL = "FAIL"
    INCOMPLETE = "INCOMPLETE"


class CheckStatus(enum.Enum):
    """A check result's state (schema: CheckStatus — pyreviewer's Status
    vocabulary)."""

    PASS = "PASS"
    FAIL = "FAIL"
    ERROR = "ERROR"
    SKIP = "SKIP"


class CheckSeverity(enum.Enum):
    """A check's severity (schema: CheckSeverity — pyreviewer's Severity
    vocabulary): ERROR is the default; WARNING is visible but never
    verdict-changing."""

    ERROR = "ERROR"
    WARNING = "WARNING"


@dataclass
class Review:
    """One review session against a run (reviews design D1/D2): the
    lifecycle (``status``), the verdict it ended with (``verdict`` — None
    while running), and the provenance the producer declared (``metadata``
    — parsed from the server's JSON string; the pyreviewer sink adapter
    records its own review_id under ``"producer_id"``) plus the recorded
    schema version (``schema_version``)."""

    id: str
    run_id: str
    name: str
    status: ReviewStatus
    verdict: ReviewVerdict | None
    started_at: datetime
    finished_at: datetime | None
    metadata: dict | None
    schema_version: int


@dataclass
class ReviewCheck:
    """One recorded check result (reviews design D2). Its identity is the
    natural key — review, verification, check, params, recorded_at — so a
    retried recording cannot duplicate it (design D8). ``params``/
    ``details`` are parsed from the server's JSON strings (None when the
    server omitted them). ``offenses`` are the offending anchors the
    check reported (reviews amendment A2): the raw ``{channel, from, to}``
    dicts, None when the server omitted them; ``offenses_truncated`` is
    the record-time cap's overflow count (0 when under the cap)."""

    verification: str
    check: str
    params: dict | None
    status: CheckStatus
    severity: CheckSeverity
    message: str
    details: dict | None
    recorded_at: datetime
    offenses: list[dict] | None = None
    offenses_truncated: int = 0
