"""Error hierarchy for the reData client.

Failures that cross the wire — transport problems, non-2xx answers, GraphQL
errors, upload rejections, job outcomes — raise `RedataError` subclasses, so
callers can catch the family instead of guessing at httpx/JSON internals
(design D8: unknown runs and channels raise typed errors, never silent
empties). Input validation stays Pythonic: bad arguments raise `ValueError`,
and using a closed session raises `RuntimeError`."""
from __future__ import annotations


class RedataError(Exception):
    """Base class for every reData client error."""


class RedataConnectionError(RedataError):
    """The server could not be reached, or answered with something that is
    not a usable GraphQL response (transport failures, malformed JSON). A
    non-2xx answer is a `RedataHTTPError` instead — it carries the status.
    Upload retries surface this once their backoff is exhausted (wrapped in
    `UploadError` there)."""


class RedataHTTPError(RedataError):
    """The server answered with a non-2xx HTTP status (design "Error
    handling": maps REST 400/404/413/502 and GraphQL error semantics).
    `status` and `body` ride along so callers can branch programmatically —
    409 chunk-conflict vs 413 too-large vs 400 bad-request — instead of
    matching on message text."""

    def __init__(self, status: int, body: str) -> None:
        super().__init__(f"HTTP {status}: {body[:200]}")
        self.status = status
        self.body = body


class AuthenticationError(RedataError):
    """The server rejected the request's credentials (HTTP 401 — the
    wall's answer for a missing session and a missing or revoked API
    token alike). The message names the cause: no token was configured
    (pass `token=...` or set `$REDATA_TOKEN`), or the token presented was
    rejected (invalid, revoked, or expired)."""


class NotFoundError(RedataError):
    """A referenced run or channel does not exist (design D8)."""


class ApiError(RedataError):
    """The server rejected the request at the GraphQL level (an `errors`
    array) — validation failures, unknown ids, server-side faults."""


class UploadError(RedataError):
    """A Parquet chunk could not be uploaded: retries with exponential
    backoff were exhausted (5xx/transport), or a session's buffer could not
    be drained. A direct 4xx rejection from the endpoint is a
    `RedataHTTPError` carrying the status. Design D4 — the data stays
    buffered; nothing is dropped silently."""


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
