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
    `Client.series`'s automatic range."""

    id: str
    run_id: str
    name: str
    unit: str | None
    source_column: str
    row_count: int | None
    ts_min: datetime | None
    ts_max: datetime | None
    created_at: datetime


@dataclass
class IngestJob:
    """One uploaded Parquet file moving through the server's pipeline.

    `deduplicated_rows` is how many rows this job's MERGE load dropped as
    duplicates of already-stored `(stream_id, msg_id)` pairs (design D15);
    None means the job never took the dedup path (its file carried no
    msg_id), 0 means the path ran and discarded nothing."""

    id: str
    run_id: str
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
