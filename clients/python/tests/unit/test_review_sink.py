"""Unit tests for the pyreviewer sink adapter (reviews design D1) over
synthetic events — pyreviewer is NOT installed in the test environment, so
these drive the standalone branch of redata.review_sink. The events mirror
pyreviewer's frozen-dataclass shapes (the attributes on_event dispatches
on); the real events carry exactly these attributes, so the same code path
serves both. The client is a real Client over httpx.MockTransport: the
assertions are on the mutations the adapter issued."""
from __future__ import annotations

import enum
import json
from dataclasses import dataclass
from datetime import datetime, timezone

import pytest

from redata import Client, Run
from redata.review_sink import ReDataSink

from test_client import Router, make_client

RUN_ID = "11111111-1111-1111-1111-111111111111"
PRODUCER_ID = "prod-review-1"
REDATA_REVIEW_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"

REVIEW_PAYLOAD = {
    "id": REDATA_REVIEW_ID,
    "runId": RUN_ID,
    "name": "post-flight-v7",
    "status": "RUNNING",
    "verdict": None,
    "startedAt": "2026-12-11T03:00:00Z",
    "finishedAt": None,
    "metadata": "{}",
    "schemaVersion": 1,
}

CHECK_PAYLOAD = {
    "verification": "structural",
    "check": "thrust-in-range",
    "params": "{}",
    "status": "FAIL",
    "severity": "ERROR",
    "message": "thrust out of band",
    "details": None,
    "recordedAt": "2026-12-11T03:05:00.123000Z",
}

FINISHED_PAYLOAD = {
    **REVIEW_PAYLOAD,
    "status": "COMPLETE",
    "verdict": "FAIL",
    "finishedAt": "2026-12-11T04:30:00Z",
}


# -- synthetic pyreviewer-shaped events ---------------------------------------

# Sentinel: the offenses field is only present on a result when a test
# asks for it (a result WITHOUT the field must lack the attribute).
_ABSENT = object()


class FakeStatus(enum.Enum):
    PASS = "pass"
    FAIL = "fail"
    ERROR = "error"
    SKIP = "skip"


class FakeSeverity(enum.Enum):
    ERROR = "error"
    WARNING = "warning"


class FakeVerdict(enum.Enum):
    PASS = "pass"
    FAIL = "fail"
    INCOMPLETE = "incomplete"


@dataclass(frozen=True)
class FakeResult:
    check: str
    params: dict
    verification: str
    status: object
    severity: object
    message: str
    details: dict
    timestamp: datetime


@dataclass(frozen=True)
class FakeResultWithOffenses(FakeResult):
    """A result carrying a first-class offenses field — the shape pyreviewer
    would grow when it promotes the anchors (reviews amendment A2's seam);
    the adapter prefers it over the details key."""

    offenses: list | None = None


@dataclass(frozen=True)
class FakeReviewStarted:
    review_id: str
    started_at: datetime


@dataclass(frozen=True)
class FakeResultRecorded:
    review_id: str
    result: FakeResult


@dataclass(frozen=True)
class FakeReviewFinished:
    review_id: str
    finished_at: datetime
    verdict: object


def _router() -> Router:
    return Router(
        {
            "createReview": lambda body: {"createReview": REVIEW_PAYLOAD},
            "recordCheckResult": lambda body: {"recordCheckResult": CHECK_PAYLOAD},
            "finishReview": lambda body: {"finishReview": FINISHED_PAYLOAD},
        }
    )


def _client(router: Router) -> tuple[Client, Run]:
    c = make_client(router)
    run = Run(
        client=c,
        id=RUN_ID,
        name="pf07-flight-v7",
        created_at=datetime(2026, 12, 11, 2, 0, 0, tzinfo=timezone.utc),
        updated_at=datetime(2026, 12, 11, 2, 0, 0, tzinfo=timezone.utc),
    )
    return c, run


def _result(**overrides) -> FakeResult:
    base = dict(
        check="thrust-in-range",
        params={"lo": 100, "hi": 900},
        verification="structural",
        status=FakeStatus.FAIL,
        severity=FakeSeverity.ERROR,
        message="thrust out of band",
        details={"peak": 950},
        timestamp=datetime(2026, 12, 11, 3, 5, 0, 123000, tzinfo=timezone.utc),
    )
    # The offenses field rides the subclass: a result WITHOUT it must lack
    # the attribute entirely (the adapter's getattr fallback is the point
    # of the first pin), so the field is only present when asked for.
    offenses = overrides.pop("offenses", _ABSENT)
    base.update(overrides)
    if offenses is _ABSENT:
        return FakeResult(**base)
    return FakeResultWithOffenses(**base, offenses=offenses)


def test_lifecycle_streams_the_three_events() -> None:
    router = _router()
    client, run = _client(router)
    sink = ReDataSink(client, run, name="post-flight-v7")

    started_at = datetime(2026, 12, 11, 3, 0, 0, tzinfo=timezone.utc)
    sink.on_event(FakeReviewStarted(review_id=PRODUCER_ID, started_at=started_at))
    sink.on_event(FakeResultRecorded(review_id=PRODUCER_ID, result=_result()))
    finished_at = datetime(2026, 12, 11, 4, 30, 0, tzinfo=timezone.utc)
    sink.on_event(FakeReviewFinished(
        review_id=PRODUCER_ID, finished_at=finished_at, verdict=FakeVerdict.FAIL,
    ))

    # review_started -> createReview: the producer's review_id rides under
    # metadata["producer_id"] (D10); started_at renders RFC3339; the
    # schema version is the server's default with pyreviewer absent.
    create_input = router.bodies[0]["variables"]["input"]
    assert create_input == {
        "runId": RUN_ID,
        "name": "post-flight-v7",
        "metadata": json.dumps({"producer_id": PRODUCER_ID}),
        "startedAt": "2026-12-11T03:00:00Z",
    }

    # result_recorded -> recordCheckResult: the CheckResult's fields map
    # onto the input; the event's own timestamp rides as recorded_at (the
    # natural key's idempotency, D8).
    record_input = router.bodies[1]["variables"]["input"]
    assert record_input == {
        "reviewId": REDATA_REVIEW_ID,
        "verification": "structural",
        "check": "thrust-in-range",
        "status": "FAIL",
        "message": "thrust out of band",
        "params": '{"lo": 100, "hi": 900}',
        "severity": "ERROR",
        "details": '{"peak": 950}',
        "recordedAt": "2026-12-11T03:05:00.123000Z",
    }

    # review_finished -> finishReview.
    assert router.bodies[2]["variables"] == {
        "id": REDATA_REVIEW_ID,
        "verdict": "FAIL",
        "finishedAt": "2026-12-11T04:30:00Z",
    }


def test_offenses_flow_from_the_details_key() -> None:
    # pyreviewer carries no first-class offenses field today, so the
    # documented details key feeds the anchors (reviews amendment A2).
    router = _router()
    client, run = _client(router)
    sink = ReDataSink(client, run, name="post-flight-v7")

    started_at = datetime(2026, 12, 11, 3, 0, 0, tzinfo=timezone.utc)
    sink.on_event(FakeReviewStarted(review_id=PRODUCER_ID, started_at=started_at))
    offenses = [
        {"channel": "eng.thrust", "from": "2026-12-11T03:04:59.904Z", "to": None},
    ]
    sink.on_event(FakeResultRecorded(
        review_id=PRODUCER_ID,
        result=_result(details={"peak": 950, "offenses": offenses}),
    ))
    record_input = router.bodies[1]["variables"]["input"]
    assert record_input["offenses"] == offenses


def test_offenses_prefer_a_first_class_field() -> None:
    # When upstream grows the field, the adapter prefers it over the
    # details key (the additive path pyreviewer's schema_version seams).
    router = _router()
    client, run = _client(router)
    sink = ReDataSink(client, run, name="post-flight-v7")

    started_at = datetime(2026, 12, 11, 3, 0, 0, tzinfo=timezone.utc)
    sink.on_event(FakeReviewStarted(review_id=PRODUCER_ID, started_at=started_at))
    first_class = [{"channel": "eng.thrust", "from": "2026-12-11T03:05:00Z"}]
    result = _result(
        details={"peak": 950, "offenses": [{"channel": "other"}]},
        offenses=first_class,
    )
    sink.on_event(FakeResultRecorded(review_id=PRODUCER_ID, result=result))
    record_input = router.bodies[1]["variables"]["input"]
    assert record_input["offenses"] == first_class


def test_duplicate_start_creates_one_review() -> None:
    # A retried review_started must not mint a second reData review:
    # createReview has no natural key to collide on, so the adapter keeps
    # the lifecycle one-per-producer-review.
    router = _router()
    client, run = _client(router)
    sink = ReDataSink(client, run, name="post-flight-v7")
    started_at = datetime(2026, 12, 11, 3, 0, 0, tzinfo=timezone.utc)
    event = FakeReviewStarted(review_id=PRODUCER_ID, started_at=started_at)

    sink.on_event(event)
    sink.on_event(event)
    creates = [b for b in router.bodies if "createReview" in b["query"]]
    assert len(creates) == 1


def test_result_before_start_raises() -> None:
    router = _router()
    client, run = _client(router)
    sink = ReDataSink(client, run, name="post-flight-v7")
    with pytest.raises(LookupError, match="review_started never reached"):
        sink.on_event(FakeResultRecorded(review_id=PRODUCER_ID, result=_result()))


def test_schema_version_override_and_default() -> None:
    router = _router()
    client, run = _client(router)
    started_at = datetime(2026, 12, 11, 3, 0, 0, tzinfo=timezone.utc)

    # No override and no pyreviewer installed: the schema version is the
    # server's default (the input omits it).
    sink = ReDataSink(client, run, name="r")
    sink.on_event(FakeReviewStarted(review_id=PRODUCER_ID, started_at=started_at))
    assert "schemaVersion" not in router.bodies[0]["variables"]["input"]

    # An explicit override rides the input (D9).
    router2 = _router()
    client2, run2 = _client(router2)
    sink2 = ReDataSink(client2, run2, name="r", schema_version=3)
    sink2.on_event(FakeReviewStarted(
        review_id=PRODUCER_ID, started_at=started_at,
    ))
    assert router2.bodies[0]["variables"]["input"]["schemaVersion"] == 3


def test_metadata_merges_with_producer_id() -> None:
    router = _router()
    client, run = _client(router)
    sink = ReDataSink(client, run, name="r", metadata={"phase": "flight"})
    sink.on_event(FakeReviewStarted(
        review_id=PRODUCER_ID,
        started_at=datetime(2026, 12, 11, 3, 0, 0, tzinfo=timezone.utc),
    ))
    metadata = json.loads(router.bodies[0]["variables"]["input"]["metadata"])
    assert metadata == {"phase": "flight", "producer_id": PRODUCER_ID}


def test_string_enum_forms_map() -> None:
    # The to_dict() form carries lowercase string values ("pass") instead
    # of enum members; both name the same member.
    router = _router()
    client, run = _client(router)
    sink = ReDataSink(client, run, name="r")
    sink.on_event(FakeReviewStarted(
        review_id=PRODUCER_ID,
        started_at=datetime(2026, 12, 11, 3, 0, 0, tzinfo=timezone.utc),
    ))
    sink.on_event(FakeResultRecorded(
        review_id=PRODUCER_ID,
        result=_result(status="fail", severity="warning"),
    ))
    record_input = router.bodies[1]["variables"]["input"]
    assert record_input["status"] == "FAIL"
    assert record_input["severity"] == "WARNING"

    sink.on_event(FakeReviewFinished(
        review_id=PRODUCER_ID,
        finished_at=datetime(2026, 12, 11, 4, 30, 0, tzinfo=timezone.utc),
        verdict="incomplete",
    ))
    assert router.bodies[2]["variables"]["verdict"] == "INCOMPLETE"


def test_unrecognised_event_raises() -> None:
    router = _router()
    client, run = _client(router)
    sink = ReDataSink(client, run, name="r")
    with pytest.raises(TypeError, match="unrecognised review event"):
        sink.on_event(object())


def test_bad_enum_value_raises() -> None:
    router = _router()
    client, run = _client(router)
    sink = ReDataSink(client, run, name="r")
    sink.on_event(FakeReviewStarted(
        review_id=PRODUCER_ID,
        started_at=datetime(2026, 12, 11, 3, 0, 0, tzinfo=timezone.utc),
    ))
    with pytest.raises(TypeError, match="unrecognised review enum value"):
        sink.on_event(FakeResultRecorded(
            review_id=PRODUCER_ID, result=_result(status=42),
        ))
