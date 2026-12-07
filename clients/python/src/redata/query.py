"""GraphQL wrappers (design D8: the wire surface stays hidden).

Query strings and response parsers live here; the transport lives in
`Client._gql`. Every parse is defensive about the fields the public models
actually use — extra server fields are ignored, and the models' optional
fields stay None when the server omits them."""
from __future__ import annotations

from typing import TYPE_CHECKING

from .models import IngestJob, IngestJobStatus, Run, RunChannel, parse_time

if TYPE_CHECKING:  # pragma: no cover
    from .client import Client

# The run's identifying fields — everything the models carry. `system` and
# `properties` exist on the schema but are not part of the v1 client surface.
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
    run { id }
    name
    unit
    sourceColumn
    rowCount
    tsMin
    tsMax
    createdAt
  }
}
"""

INGEST_JOB_QUERY = """
query IngestJob($id: ID!) {
  ingestJob(id: $id) {
    id
    run { id }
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
        run_id=payload["run"]["id"],
        name=payload["name"],
        unit=payload.get("unit"),
        source_column=payload["sourceColumn"],
        row_count=payload.get("rowCount"),
        ts_min=parse_time(payload.get("tsMin")),
        ts_max=parse_time(payload.get("tsMax")),
        created_at=parse_time(payload["createdAt"]),
    )


def parse_ingest_job(payload: dict) -> IngestJob:
    return IngestJob(
        id=payload["id"],
        run_id=payload["run"]["id"],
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
