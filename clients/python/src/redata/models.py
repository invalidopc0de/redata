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


@dataclass
class RunChannel:
    """One telemetry channel of a run (the catalog row the series query
    resolves). `ts_min`/`ts_max` bound the ingested data and drive
    `Client.series`'s automatic range.

    No `run_id`: the caller always already holds the `Run` a channel
    belongs to, so the client neither requests nor carries it. (The server
    populates the schema's nested `run` field — it used not to, a
    pre-existing server gap (S-1 in the slice's review register) fixed
    server-side in this slice.)"""

    id: str
    name: str
    unit: str | None
    source_column: str
    row_count: int | None
    ts_min: datetime | None
    ts_max: datetime | None
    created_at: datetime


@dataclass
class Series:
    """The wide result of `Client.series()`: every queried channel on one
    shared bucketed time grid (the server buckets all channels of a query
    over the same range, so the timestamps align).

    `timestamps` are epoch seconds (the server's grid); `values` maps
    channel name to per-bucket values (None = a gap in the data)."""

    channels: list[RunChannel]
    timestamps: list[float]
    values: dict[str, list[float | None]]

    def to_pandas(self) -> pd.DataFrame:
        """Wide DataFrame: a UTC `ts` column plus one column per channel
        (needs the pandas extra — design D7). Gaps become NaN. Duplicate
        channel names across the queried channels are rejected at query
        time, so the columns are unambiguous."""
        import pandas as pd

        data: dict[str, object] = {
            "ts": pd.to_datetime(self.timestamps, unit="s", utc=True)
        }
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
