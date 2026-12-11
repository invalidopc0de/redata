"""Unit tests for the upload path (design D3/D4): multipart fields, the
fixed chunk_id across retries, and the retry policy (5xx/transport retry
with backoff + jitter; 4xx fails loud without retrying)."""
from __future__ import annotations

import httpx
import pytest

from redata import AuthenticationError, Client, RedataHTTPError, UploadError
from redata.upload import upload_parquet

from helpers import field, file_part

JOB_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
CHUNK_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"


class UploadRouter:
    """A MockTransport handler for the upload endpoint: a queue of outcomes
    (one per request); requests are recorded."""

    def __init__(self, outcomes: list[object]) -> None:
        self.outcomes = list(outcomes)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        outcome = self.outcomes.pop(0) if self.outcomes else self.outcomes_default()
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    @staticmethod
    def outcomes_default() -> httpx.Response:
        return httpx.Response(202, json={"id": JOB_ID, "status": "RECEIVED"})


def make_client(router: UploadRouter) -> Client:
    return Client("http://testserver", transport=httpx.MockTransport(router))


def do_upload(client: Client, **kwargs) -> str:
    defaults = dict(
        run_id="cccccccc-cccc-cccc-cccc-cccccccccccc",
        data=b"PAR1-fake-parquet-bytes",
        filename="chunk.parquet",
        chunk_id=CHUNK_ID,
        session_id="dddddddd-dddd-dddd-dddd-dddddddddddd",
        sleep=lambda _: None,  # no real waiting in unit tests
    )
    defaults.update(kwargs)
    return upload_parquet(client, **defaults)  # type: ignore[arg-type]


def test_upload_success_sends_fields_and_file() -> None:
    router = UploadRouter([httpx.Response(202, json={"id": JOB_ID, "status": "RECEIVED"})])
    c = make_client(router)

    job_id = do_upload(c, time_column="timestamp")

    assert job_id == JOB_ID
    request = router.requests[0]
    assert request.url.path == "/api/v1/runs/cccccccc-cccc-cccc-cccc-cccccccccccc/timeseries"
    assert field(request, "chunkId") == CHUNK_ID
    assert field(request, "sessionId") == "dddddddd-dddd-dddd-dddd-dddddddddddd"
    assert field(request, "timeColumn") == "timestamp"
    filename, data = file_part(request)
    assert filename == "chunk.parquet"
    assert data == b"PAR1-fake-parquet-bytes"


def test_upload_200_dedup_is_success() -> None:
    # A retry landing on the server's idempotency answers 200 with the
    # existing job — equally a success (design D3).
    router = UploadRouter([httpx.Response(200, json={"id": JOB_ID, "status": "COMPLETE"})])
    c = make_client(router)
    assert do_upload(c) == JOB_ID


def test_upload_4xx_fails_loud_without_retry() -> None:
    router = UploadRouter([
        httpx.Response(409, json={"error": "chunkId already used by a different run"}),
    ] * 5)
    c = make_client(router)
    # A permanent rejection exits typed with the status and body — callers
    # can branch on them (409 conflict vs 413 too-large vs 400 bad-request)
    # instead of matching on message text.
    with pytest.raises(RedataHTTPError) as excinfo:
        do_upload(c)
    assert excinfo.value.status == 409
    assert "already used by a different run" in excinfo.value.body
    assert len(router.requests) == 1  # no retry on a permanent client error


def test_upload_401_raises_authentication_error() -> None:
    router = UploadRouter([
        httpx.Response(401, json={"error": "unauthenticated"}),
    ] * 5)
    c = Client(
        "http://testserver",
        token="revoked-tok",
        transport=httpx.MockTransport(router),
    )
    # The wall's answer on the REST surface: typed, cause-named, and
    # permanent — retrying a rejected credential will not help.
    with pytest.raises(AuthenticationError, match="rejected"):
        do_upload(c)
    assert len(router.requests) == 1


def test_upload_401_without_a_token_names_the_missing_credential() -> None:
    router = UploadRouter([
        httpx.Response(401, json={"error": "unauthenticated"}),
    ] * 5)
    c = Client("http://testserver", transport=httpx.MockTransport(router))
    with pytest.raises(AuthenticationError, match=r"\$REDATA_TOKEN"):
        do_upload(c)


def test_upload_rejects_zero_attempts() -> None:
    # max_attempts=0 would previously reach an assert (vanishing under
    # `python -O`); the policy is validated up front instead.
    c = make_client(UploadRouter([]))
    with pytest.raises(ValueError, match="max_attempts"):
        do_upload(c, max_attempts=0)


def test_upload_5xx_retries_with_fixed_chunk_id() -> None:
    router = UploadRouter([
        httpx.Response(503, text="unavailable"),
        httpx.Response(503, text="unavailable"),
        httpx.Response(202, json={"id": JOB_ID, "status": "RECEIVED"}),
    ])
    c = make_client(router)
    slept: list[float] = []

    job_id = do_upload(c, sleep=slept.append, max_attempts=5)

    assert job_id == JOB_ID
    assert len(router.requests) == 3
    # Every attempt re-sent the SAME chunk_id (design D3) — the server's
    # idempotency is what makes the retry safe.
    chunk_ids = {field(r, "chunkId") for r in router.requests}
    assert chunk_ids == {CHUNK_ID}
    # Exponential backoff with equal jitter: each delay bounded to
    # [delay/2, delay] for delays 1.0 then 2.0.
    assert len(slept) == 2
    assert all(0.5 * d <= s <= d for d, s in zip([1.0, 2.0], slept))


def test_upload_transport_errors_retry_then_raise() -> None:
    router = UploadRouter([httpx.ConnectError("refused")] * 5)
    c = make_client(router)
    with pytest.raises(UploadError, match="attempt 5/5"):
        do_upload(c, max_attempts=5)
    assert len(router.requests) == 5


def test_upload_backoff_is_capped() -> None:
    router = UploadRouter([httpx.Response(500)] * 3)
    c = make_client(router)
    slept: list[float] = []
    with pytest.raises(UploadError):
        do_upload(c, sleep=slept.append, max_attempts=3, backoff_base=100.0, backoff_cap=2.0)
    # Each delay is bounded by the cap (plus jitter within [cap/2, cap]).
    assert all(1.0 <= s <= 2.0 for s in slept)


def test_upload_unusable_response_raises() -> None:
    router = UploadRouter([httpx.Response(202, text="not json")])
    c = make_client(router)
    with pytest.raises(UploadError, match="unusable"):
        do_upload(c)
