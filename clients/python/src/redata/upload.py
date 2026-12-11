"""REST multipart upload + the job handle (design D3/D6).

The upload posts one Parquet chunk to the server's timeseries endpoint with
the idempotency fields the server's job machinery expects: `chunkId` (fixed
per chunk, reused across retries — a network blip re-sends the same id and
the server returns the existing job instead of ingesting twice), and the
optional `sessionId` grouping tag.

Retries (design D4): transport failures and 5xx answers retry with
exponential backoff + equal jitter; 4xx answers are permanent client errors
and fail loud immediately as a `RedataHTTPError` carrying the status and
body. Retries never mint a new chunk_id — that is the whole point of
D3."""
from __future__ import annotations

import logging
import random
import time
from typing import TYPE_CHECKING, Callable

import httpx

from .errors import (
    JobFailedError,
    JobTimeoutError,
    RedataHTTPError,
    SchemaMismatch,
    UploadError,
)
from .models import IngestJob, IngestJobStatus

if TYPE_CHECKING:  # pragma: no cover
    from .client import Client

log = logging.getLogger(__name__)

# Retry policy defaults (design D4: exponential backoff + jitter).
MAX_ATTEMPTS = 5
BACKOFF_BASE_SECONDS = 1.0
BACKOFF_CAP_SECONDS = 30.0


def upload_parquet(
    client: "Client",
    run_id: str,
    data: bytes,
    filename: str,
    chunk_id: str,
    session_id: str | None = None,
    time_column: str | None = None,
    *,
    max_attempts: int = MAX_ATTEMPTS,
    backoff_base: float = BACKOFF_BASE_SECONDS,
    backoff_cap: float = BACKOFF_CAP_SECONDS,
    sleep: Callable[[float], None] = time.sleep,
) -> str:
    """POST one Parquet chunk; return the ingest job's id.

    202 (new job) and 200 (the chunk_id was already accepted — the retry
    landed on the server's idempotency) are both successes. Raises
    `AuthenticationError` when the server rejects the credentials (401),
    `RedataHTTPError` when the endpoint rejects the upload outright (other
    4xx — permanent; carries `status` and `body`) and `UploadError` when the
    retries are exhausted (5xx/transport); the caller's data stays wherever
    it was — nothing is dropped silently."""
    if max_attempts < 1:
        raise ValueError(f"max_attempts must be >= 1 (got {max_attempts})")
    url = f"/api/v1/runs/{run_id}/timeseries"
    last_error: UploadError | None = None

    for attempt in range(1, max_attempts + 1):
        try:
            resp = client._http.post(
                url,
                files={"file": (filename, data, "application/octet-stream")},
                data=_form_fields(chunk_id, session_id, time_column),
            )
        except (httpx.TransportError, RuntimeError) as exc:
            last_error = UploadError(
                f"upload attempt {attempt}/{max_attempts} failed: {exc}"
            )
        else:
            if resp.status_code in (200, 202):
                try:
                    body = resp.json()
                    return body["id"]
                except (ValueError, KeyError) as exc:
                    raise UploadError(
                        f"server accepted the upload but the response is unusable: {exc}"
                    ) from exc
            if resp.status_code == 401:
                # The wall's answer on the REST surface too: permanent,
                # cause-named (retrying will not help).
                raise client._auth_error()
            if 400 <= resp.status_code < 500:
                # Permanent client error (run unknown, chunk belongs to
                # another run, file too large, bad request): retrying will
                # not help — fail loud with the status and the server's text
                # so callers can branch programmatically.
                raise RedataHTTPError(resp.status_code, resp.text)
            last_error = UploadError(
                f"upload attempt {attempt}/{max_attempts} failed: "
                f"HTTP {resp.status_code}"
            )

        if attempt < max_attempts:
            delay = min(backoff_cap, backoff_base * 2 ** (attempt - 1))
            # Equal jitter: half fixed, half random — retry storms from
            # many uploaders decorrelate without losing the bound.
            sleep(delay / 2 + random.random() * delay / 2)

    if last_error is None:  # pragma: no cover — every loop path returns or
        # raises first; the guard survives `python -O`, where asserts vanish.
        raise UploadError("upload ended without a result")
    raise last_error


def _form_fields(
    chunk_id: str, session_id: str | None, time_column: str | None
) -> dict[str, str]:
    fields = {"chunkId": chunk_id}
    if session_id is not None:
        fields["sessionId"] = session_id
    if time_column is not None:
        fields["timeColumn"] = time_column
    return fields


class JobHandle:
    """A handle on an in-flight ingest job (design D6).

    `wait(timeout)` polls `ingestJob(id)` until the job settles and returns
    the settled `IngestJob` — raising `JobFailedError` (or `SchemaMismatch`,
    a subclass carrying the server's verbatim text, design D5) on a FAILED
    job and `JobTimeoutError` when the wait gives up (the job may still
    complete server-side)."""

    def __init__(self, client: "Client", job_id: str) -> None:
        self._client = client
        self.id = job_id

    def wait(
        self,
        timeout: float | None = None,
        *,
        poll_interval: float = 1.0,
        sleep: Callable[[float], None] = time.sleep,
    ) -> IngestJob:
        """Poll until the job settles; return the settled `IngestJob`.

        `timeout` is seconds (None waits indefinitely); `poll_interval` the
        gap between polls. `sleep` is a test seam. On FAILED, raises
        `SchemaMismatch` when the server's error is a schema mismatch
        (design D5) and `JobFailedError` otherwise — both carry the
        verbatim server text. On timeout, raises `JobTimeoutError`."""
        deadline = None if timeout is None else time.monotonic() + timeout
        while True:
            job = self._client.ingest_job(self.id)
            if job.status is IngestJobStatus.FAILED:
                text = job.error or "the server reported no error text"
                if "schema mismatch" in text:
                    raise SchemaMismatch(text)
                raise JobFailedError(text)
            if job.status.settled:
                return job
            if deadline is not None and time.monotonic() >= deadline:
                raise JobTimeoutError(
                    f"job {self.id} did not settle within {timeout}s "
                    f"(last status {job.status.value}); it may still complete"
                )
            sleep(poll_interval)

    def __repr__(self) -> str:
        return f"JobHandle(id={self.id!r})"
