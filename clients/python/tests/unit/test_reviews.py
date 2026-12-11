"""Unit tests for the review lifecycle surface (reviews design D1):
create_review / record_check / finish against httpx.MockTransport — the
plain-method API, with no pyreviewer involved (Mark's constraint)."""
from __future__ import annotations

import json
from datetime import datetime, timezone

import httpx

from redata import (
    ApiError,
    CheckSeverity,
    CheckStatus,
    Client,
    ReviewStatus,
    ReviewVerdict,
    Run,
)

from test_client import Router, make_client

RUN_ID = "11111111-1111-1111-1111-111111111111"
REVIEW_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"

REVIEW_PAYLOAD = {
    "id": REVIEW_ID,
    "runId": RUN_ID,
    "name": "post-flight-v7",
    "status": "RUNNING",
    "verdict": None,
    "startedAt": "2026-12-11T03:00:00.000000Z",
    "finishedAt": None,
    "metadata": '{"producer_id": "prod-1"}',
    "schemaVersion": 1,
}

FINISHED_PAYLOAD = {
    **REVIEW_PAYLOAD,
    "status": "COMPLETE",
    "verdict": "FAIL",
    "finishedAt": "2026-12-11T04:30:00.000000Z",
}

CHECK_PAYLOAD = {
    "verification": "structural",
    "check": "thrust-in-range",
    "params": '{"lo": 100, "hi": 900}',
    "status": "FAIL",
    "severity": "ERROR",
    "message": "thrust out of band",
    "details": '{"peak": 950}',
    "recordedAt": "2026-12-11T03:05:00.123000Z",
}


def _run(client: Client) -> Run:
    return Run(
        client=client,
        id=RUN_ID,
        name="pf07-flight-v7",
        created_at=datetime(2026, 12, 11, 2, 0, 0, tzinfo=timezone.utc),
        updated_at=datetime(2026, 12, 11, 2, 0, 0, tzinfo=timezone.utc),
    )


def _router(**overrides) -> Router:
    """The lifecycle router: createReview answers the standard running
    review unless a test overrides the route."""
    routes: dict[str, object] = {
        "createReview": lambda body: {"createReview": REVIEW_PAYLOAD},
    }
    routes.update(overrides)
    return Router(routes)


def test_create_review_sends_input_and_parses() -> None:
    router = _router()
    c = make_client(router)

    review = c.create_review(_run(c), "post-flight-v7")
    assert review.id == REVIEW_ID
    assert review.run_id == RUN_ID
    assert review.status is ReviewStatus.RUNNING
    assert review.verdict is None
    assert review.finished_at is None
    assert review.started_at == datetime(2026, 12, 11, 3, 0, 0, tzinfo=timezone.utc)
    assert review.metadata == {"producer_id": "prod-1"}
    assert review.schema_version == 1
    # The minimal input: runId + name; every optional field omitted.
    assert router.bodies[0]["variables"] == {
        "input": {"runId": RUN_ID, "name": "post-flight-v7"}
    }


def test_create_review_sends_optionals() -> None:
    router = _router()
    c = make_client(router)

    started = datetime(2026, 12, 11, 3, 0, 0, 123456, tzinfo=timezone.utc)
    c.create_review(
        _run(c),
        "post-flight-v7",
        schema_version=2,
        metadata={"phase": "flight"},
        started_at=started,
    )
    variables = router.bodies[0]["variables"]["input"]
    assert variables["schemaVersion"] == 2
    assert json.loads(variables["metadata"]) == {"phase": "flight"}
    assert variables["startedAt"] == "2026-12-11T03:00:00.123456Z"


def test_record_check_sends_input_and_parses() -> None:
    router = _router(recordCheckResult=lambda body: {"recordCheckResult": CHECK_PAYLOAD})
    c = make_client(router)
    review = c.create_review(_run(c), "post-flight-v7")

    recorded = datetime(2026, 12, 11, 3, 5, 0, 123000, tzinfo=timezone.utc)
    check = c.record_check(
        review,
        "structural",
        "thrust-in-range",
        status=CheckStatus.FAIL,
        message="thrust out of band",
        params={"lo": 100, "hi": 900},
        severity=CheckSeverity.ERROR,
        details={"peak": 950},
        recorded_at=recorded,
    )
    assert check.verification == "structural"
    assert check.check == "thrust-in-range"
    assert check.params == {"lo": 100, "hi": 900}
    assert check.status is CheckStatus.FAIL
    assert check.severity is CheckSeverity.ERROR
    assert check.message == "thrust out of band"
    assert check.details == {"peak": 950}
    assert check.recorded_at == recorded
    assert router.bodies[1]["variables"] == {
        "input": {
            "reviewId": REVIEW_ID,
            "verification": "structural",
            "check": "thrust-in-range",
            "status": "FAIL",
            "message": "thrust out of band",
            "params": '{"lo": 100, "hi": 900}',
            "severity": "ERROR",
            "details": '{"peak": 950}',
            "recordedAt": "2026-12-11T03:05:00.123000Z",
        }
    }


def test_record_check_omits_absent_optionals() -> None:
    router = _router(recordCheckResult=lambda body: {"recordCheckResult": CHECK_PAYLOAD})
    c = make_client(router)
    review = c.create_review(_run(c), "post-flight-v7")

    c.record_check(
        review, "structural", "thrust-in-range",
        status=CheckStatus.PASS, message="thrust held the band",
    )
    variables = router.bodies[1]["variables"]["input"]
    assert set(variables) == {
        "reviewId", "verification", "check", "status", "message",
    }


def test_record_check_sends_and_parses_offenses() -> None:
    # Offense anchors (reviews amendment A2): the input carries the
    # ordered anchor list as-is; the answer's offenses and the record-time
    # cap's overflow count parse back onto the result.
    payload = {
        **CHECK_PAYLOAD,
        "offenses": [
            {
                "channel": "eng.thrust",
                "from": "2026-12-11T03:04:59.904000Z",
                "to": None,
            },
        ],
        "offensesTruncated": 3,
    }
    router = _router(recordCheckResult=lambda body: {"recordCheckResult": payload})
    c = make_client(router)
    review = c.create_review(_run(c), "post-flight-v7")

    offenses = [
        {"channel": "eng.thrust", "from": "2026-12-11T03:04:59.904Z"},
    ]
    check = c.record_check(
        review, "structural", "thrust-in-range",
        status=CheckStatus.FAIL, message="thrust out of band",
        offenses=offenses,
    )
    variables = router.bodies[1]["variables"]["input"]
    assert variables["offenses"] == offenses
    assert check.offenses == payload["offenses"]
    assert check.offenses_truncated == 3


def test_record_check_parses_minimal_payload() -> None:
    # The server always sends params (NOT NULL) but details can be null.
    minimal = {k: v for k, v in CHECK_PAYLOAD.items() if k not in ("params", "details")}
    minimal["params"] = "{}"
    minimal["details"] = None
    router = _router(recordCheckResult=lambda body: {"recordCheckResult": minimal})
    c = make_client(router)
    review = c.create_review(_run(c), "post-flight-v7")

    check = c.record_check(
        review, "structural", "thrust-in-range",
        status=CheckStatus.PASS, message="ok",
    )
    assert check.params == {}
    assert check.details is None


def test_finish_sends_verdict_and_parses() -> None:
    router = _router(finishReview=lambda body: {"finishReview": FINISHED_PAYLOAD})
    c = make_client(router)
    review = c.create_review(_run(c), "post-flight-v7")

    finished_at = datetime(2026, 12, 11, 4, 30, 0, tzinfo=timezone.utc)
    finished = c.finish(review, ReviewVerdict.FAIL, finished_at=finished_at)
    assert finished.status is ReviewStatus.COMPLETE
    assert finished.verdict is ReviewVerdict.FAIL
    assert finished.finished_at == finished_at
    assert router.bodies[1]["variables"] == {
        "id": REVIEW_ID,
        "verdict": "FAIL",
        "finishedAt": "2026-12-11T04:30:00Z",
    }

    # Without finished_at the server stamps its clock.
    c.finish(review, ReviewVerdict.PASS)
    assert router.bodies[2]["variables"] == {"id": REVIEW_ID, "verdict": "PASS"}


def test_review_server_errors_raise_api_error() -> None:
    # An unknown review surfaces as the server's GraphQL error text.
    router = _router(
        recordCheckResult=httpx.Response(
            200, json={"errors": [{"message": "review not found"}]}
        )
    )
    c = make_client(router)
    review = c.create_review(_run(c), "post-flight-v7")
    try:
        c.record_check(
            review, "structural", "thrust-in-range",
            status=CheckStatus.PASS, message="ok",
        )
    except ApiError as exc:
        assert "review not found" in str(exc)
    else:
        raise AssertionError("expected ApiError")
