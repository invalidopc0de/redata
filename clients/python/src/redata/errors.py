"""Error hierarchy for the reData client.

Every failure the client raises is a `RedataError`, so callers can catch the
family instead of guessing at httpx/JSON internals (design D8: unknown runs
and channels raise typed errors, never silent empties)."""
from __future__ import annotations


class RedataError(Exception):
    """Base class for every reData client error."""


class RedataConnectionError(RedataError):
    """The server could not be reached, or answered with something that is
    not a usable GraphQL response (transport failures, non-200, malformed
    JSON). Upload retries surface this once their backoff is exhausted
    (wrapped in `UploadError` there)."""


class NotFoundError(RedataError):
    """A referenced run or channel does not exist (design D8)."""


class ApiError(RedataError):
    """The server rejected the request at the GraphQL level (an `errors`
    array) — validation failures, unknown ids, server-side faults."""


class UploadError(RedataError):
    """A Parquet chunk or file could not be uploaded: the REST endpoint
    answered with a client error, or retries with exponential backoff were
    exhausted (design D4 — the data stays buffered; nothing is dropped
    silently)."""


class JobFailedError(RedataError):
    """An ingest job settled FAILED; the server's verbatim error text rides
    along (design D6)."""


class SchemaMismatch(JobFailedError):
    """The run's schema is fixed by its first upload and this file's channel
    set/types do not match (design D5, server rule D5-schema). The verbatim
    server error is carried."""


class JobTimeoutError(RedataError):
    """`wait()` gave up before the job settled; the job may still complete
    server-side (design D6)."""
