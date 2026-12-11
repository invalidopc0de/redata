"""GraphQL wrappers (design D8: the wire surface stays hidden).

Query strings and response parsers live here; the transport lives in
`Client._gql`. Every parse is defensive about the fields the public models
actually use — extra server fields are ignored, and the models' optional
fields stay None when the server omits them."""
from __future__ import annotations

import json
from typing import TYPE_CHECKING

from .models import (
    CheckSeverity,
    CheckStatus,
    IngestJob,
    IngestJobStatus,
    Review,
    ReviewCheck,
    ReviewStatus,
    ReviewVerdict,
    Run,
    RunChannel,
    RunProperty,
    Series,
    Stream,
    parse_time,
)

if TYPE_CHECKING:  # pragma: no cover
    from .client import Client

# The run's identifying fields — everything RUNS_QUERY itself carries.
# `properties` join the client surface via `run_properties()` (schema
# `runProperties(runId:)`); `system` remains outside the v1 surface.
RUNS_QUERY = """
query Runs($limit: Int, $offset: Int) {
  runs(limit: $limit, offset: $offset) {
    id
    name
    createdAt
    updatedAt
  }
}
"""

CREATE_RUN_MUTATION = """
mutation CreateRun($input: NewRun!) {
  createRun(input: $input) {
    id
    name
    createdAt
    updatedAt
  }
}
"""

RUN_QUERY = """
query Run($id: ID!) {
  run(id: $id) {
    id
    name
    createdAt
    updatedAt
  }
}
"""

RUN_CHANNELS_QUERY = """
query RunChannels($runId: ID!) {
  runChannels(runId: $runId) {
    id
    name
    qualifiedName
    stream {
      id
      label
      channelCount
      createdAt
    }
    unit
    sourceColumn
    valueType
    metadata
    rowCount
    tsMin
    tsMax
    createdAt
  }
}
"""

# The run's metadata properties: the server orders them by name; an unknown
# run yields an empty list, not an error (run resolution normally fails
# earlier, so this rarely fires). The nested `run` is not selected — the
# caller always already holds the Run (the S-1 convention).
RUN_PROPERTIES_QUERY = """
query RunProperties($runId: ID!) {
  runProperties(runId: $runId) {
    id
    name
    value
  }
}
"""

# The run's streams (stream-hierarchy design D6): implicit "" first, label
# order; `run` is populated server-side (the S-1 convention) but the caller
# always already holds the Run, so it is not selected.
RUN_STREAMS_QUERY = """
query RunStreams($runId: ID!) {
  runStreams(runId: $runId) {
    id
    label
    channelCount
    createdAt
  }
}
"""

INGEST_JOB_QUERY = """
query IngestJob($id: ID!) {
  ingestJob(id: $id) {
    id
    filename
    sizeBytes
    status
    error
    channelCount
    timeColumn
    deduplicatedRows
    chunkId
    sessionId
    createdAt
    updatedAt
  }
}
"""

# The series query: every channel's bucketed values over one shared grid
# (the server buckets all channels of a query over the same range).
SERIES_QUERY = """
query Series($input: SeriesInput!) {
  series(input: $input) {
    channel {
      id
      name
      qualifiedName
      stream {
        id
        label
        channelCount
        createdAt
      }
      unit
      sourceColumn
      valueType
      metadata
      rowCount
      tsMin
      tsMax
      createdAt
    }
    timestamps
    timestampsUs
    values
  }
}
"""


def parse_run(payload: dict, client: "Client") -> Run:
    return Run(
        client=client,
        id=payload["id"],
        name=payload["name"],
        created_at=parse_time(payload["createdAt"]),
        updated_at=parse_time(payload["updatedAt"]),
    )


def parse_run_channel(payload: dict) -> RunChannel:
    return RunChannel(
        id=payload["id"],
        name=payload["name"],
        qualified_name=payload["qualifiedName"],
        stream=parse_stream(payload["stream"]),
        unit=payload.get("unit"),
        source_column=payload["sourceColumn"],
        # Additive on the wire: the bundled query selects it (clients and
        # the server ship together — a server predating the field rejects
        # the selection set at validation, it does not degrade), and the
        # parse tolerates a payload without the key, leaving it None
        # ("not recorded") — the parse_series framing.
        value_type=payload.get("valueType"),
        # The declared metadata object (the round-2 follow-up): the wire
        # carries it as a JSON string ("{}" when undeclared); parsed
        # tolerantly, like the rest of the payload.
        metadata=parse_metadata(payload.get("metadata")),
        row_count=payload.get("rowCount"),
        ts_min=parse_time(payload.get("tsMin")),
        ts_max=parse_time(payload.get("tsMax")),
        created_at=parse_time(payload["createdAt"]),
    )


def parse_metadata(raw: object) -> dict | None:
    """The channel's declared metadata object; None when absent or not a
    JSON object (a server predating the field, or a malformed payload —
    the parse tolerates, the way the rest of the channel parse does)."""
    if not isinstance(raw, str) or not raw:
        return None
    try:
        parsed = json.loads(raw)
    except ValueError:
        return None
    return parsed if isinstance(parsed, dict) else None


def parse_run_property(payload: dict) -> RunProperty:
    return RunProperty(
        id=payload["id"],
        name=payload["name"],
        value=payload["value"],
    )


def parse_stream(payload: dict) -> Stream:
    return Stream(
        id=payload["id"],
        label=payload["label"],
        channel_count=payload["channelCount"],
        created_at=parse_time(payload["createdAt"]),
    )


def parse_ingest_job(payload: dict) -> IngestJob:
    return IngestJob(
        id=payload["id"],
        filename=payload["filename"],
        size_bytes=payload["sizeBytes"],
        status=IngestJobStatus(payload["status"]),
        error=payload.get("error"),
        channel_count=payload.get("channelCount"),
        time_column=payload.get("timeColumn"),
        deduplicated_rows=payload.get("deduplicatedRows"),
        chunk_id=payload.get("chunkId"),
        session_id=payload.get("sessionId"),
        created_at=parse_time(payload["createdAt"]),
        updated_at=parse_time(payload["updatedAt"]),
    )


def parse_series(payload: list[dict]) -> Series:
    """The server's per-channel series rows → one wide `Series` on the
    shared grid. All channels of a query share the same bucketed
    timestamps; duplicate channel names are rejected (the wide frame's
    columns must be unambiguous). `timestampsUs` — the same axis as exact
    integer epoch-µs — is additive on the wire; the bundled query selects
    it (clients and the server ship together), and parsing tolerates a
    payload without the field, leaving it None."""
    if not payload:
        raise ValueError("the server returned no series rows")
    timestamps: list[float] | None = None
    timestamps_us: list[int] | None = None
    channels: list[RunChannel] = []
    values: dict[str, list[float | None]] = {}
    for row in payload:
        channel = parse_run_channel(row["channel"])
        if channel.name in values:
            raise ValueError(
                f"duplicate channel name {channel.name!r} across the queried "
                "channels — query them separately (the wide frame's columns "
                "must be unambiguous)"
            )
        row_ts = [float(t) for t in row["timestamps"]]
        if timestamps is None:
            timestamps = row_ts
        elif row_ts != timestamps:
            raise ValueError(
                "the server returned misaligned grids across channels — this "
                "is a server fault; report it"
            )
        row_us = row.get("timestampsUs")
        if row_us is not None:
            # Exact integers on the wire (JSON numbers below 2^53 parse
            # exactly); int() also normalizes an exponent-notation float.
            row_us = [int(t) for t in row_us]
            if timestamps_us is None:
                timestamps_us = row_us
            elif row_us != timestamps_us:
                raise ValueError(
                    "the server returned misaligned grids across channels — "
                    "this is a server fault; report it"
                )
        channels.append(channel)
        values[channel.name] = [
            None if v is None else float(v) for v in row["values"]
        ]
    return Series(
        channels=channels,
        timestamps=timestamps or [],
        values=values,
        timestamps_us=timestamps_us,
    )


# --- Reviews (reviews design D1) ---------------------------------------------
#
# The review lifecycle: the wire vocabulary is pyreviewer's —
# createReview <- review_started, recordCheckResult <- result_recorded,
# finishReview <- review_finished. The plain-method surface (Client.
# create_review / record_check / finish) calls these directly, with no
# pyreviewer involved; the optional sink adapter (redata.review_sink)
# streams pyreviewer's events through the same three operations.

CREATE_REVIEW_MUTATION = """
mutation CreateReview($input: CreateReviewInput!) {
  createReview(input: $input) {
    id
    runId
    name
    status
    verdict
    startedAt
    finishedAt
    metadata
    schemaVersion
  }
}
"""

# Idempotent on the natural key (design D8): a retried recording resends
# the same event and cannot duplicate the check row.
RECORD_CHECK_MUTATION = """
mutation RecordCheckResult($input: RecordCheckResultInput!) {
  recordCheckResult(input: $input) {
    verification
    check
    params
    status
    severity
    message
    details
    offenses {
      channel
      from
      to
    }
    offensesTruncated
    recordedAt
  }
}
"""

FINISH_REVIEW_MUTATION = """
mutation FinishReview($id: ID!, $verdict: ReviewVerdict!, $finishedAt: String) {
  finishReview(id: $id, verdict: $verdict, finishedAt: $finishedAt) {
    id
    runId
    name
    status
    verdict
    startedAt
    finishedAt
    metadata
    schemaVersion
  }
}
"""


def parse_review(payload: dict) -> Review:
    return Review(
        id=payload["id"],
        run_id=payload["runId"],
        name=payload["name"],
        status=ReviewStatus(payload["status"]),
        # The verdict is null until the review finishes; the parse tolerates
        # a payload without the key the way the rest of the models do.
        verdict=ReviewVerdict(payload["verdict"]) if payload.get("verdict") else None,
        started_at=parse_time(payload["startedAt"]),
        finished_at=parse_time(payload.get("finishedAt")),
        # metadata/params/details ride as JSON strings (the schema's
        # convention); parsed tolerantly, like the channel metadata.
        metadata=parse_metadata(payload.get("metadata")),
        schema_version=payload["schemaVersion"],
    )


def parse_review_check(payload: dict) -> ReviewCheck:
    return ReviewCheck(
        verification=payload["verification"],
        check=payload["check"],
        params=parse_metadata(payload.get("params")),
        status=CheckStatus(payload["status"]),
        severity=CheckSeverity(payload["severity"]),
        message=payload["message"],
        details=parse_metadata(payload.get("details")),
        offenses=payload.get("offenses"),
        offenses_truncated=payload.get("offensesTruncated", 0),
        recorded_at=parse_time(payload["recordedAt"]),
    )
