"""The optional pyreviewer sink adapter (reviews design D1).

`ReDataSink` bridges pyreviewer's event stream onto reData's review
lifecycle: review_started → `createReview`, result_recorded →
`recordCheckResult`, review_finished → `finishReview`. This module is the
only place in redata that touches pyreviewer, and the import is guarded:
`import redata` and the client's three plain review methods
(`create_review` / `record_check` / `finish`) work with no pyreviewer
installed — Mark's constraint — and this module falls back to a standalone
class in that case.

pyreviewer's `Sink` is an ABC and its runner validates sinks nominally
(isinstance against the declared ABC), so the adapter subclasses `Sink`
whenever the library is present. Event dispatch is duck-typed — attribute
shape, not class identity — so the test suite drives the same code path
with synthetic events, and pyreviewer's frozen-dataclass events (which
carry exactly these attributes) flow through unchanged.

Producer identity (design D10): the server mints review ids; the adapter
records pyreviewer's own `review_id` under `metadata["producer_id"]` and
maps it to the reData review for the review's remaining events. There is
no external-id column — one identity, one lookup path.
"""
from __future__ import annotations

import threading
from typing import Any

from .client import Client
from .models import CheckSeverity, CheckStatus, Review, ReviewVerdict, Run

try:
    from pyreviewer.model import SCHEMA_VERSION as _PYREVIEWER_SCHEMA_VERSION
    from pyreviewer.model import Sink as _Sink
except ImportError:
    _PYREVIEWER_SCHEMA_VERSION = None
    _Sink = None

# pyreviewer's Sink is an ABC (nominal conformance — the runner validates
# every sink at run start), so the adapter subclasses it when the library
# is installed. Without pyreviewer the class stands alone: nothing in the
# client needs it, and the tests drive on_event with synthetic events.
_bases: tuple[type, ...] = (_Sink,) if _Sink is not None else ()


def _enum_name(value: Any) -> str:
    """The member name of a pyreviewer enum (Status/Severity/Verdict carry
    uppercase names like "PASS"); a plain string — the to_dict() form,
    lowercase values like "pass" — names the same member. Either shape
    resolves the client's enum."""
    name = getattr(value, "name", None)
    if isinstance(name, str) and name:
        return name
    if isinstance(value, str):
        return value.upper()
    raise TypeError(f"unrecognised review enum value {value!r}")


class ReDataSink(*_bases):
    """Stream a pyreviewer run into reData as it happens.

    Construct one per review run and hand it to the runner's `sinks`
    argument::

        sink = ReDataSink(client, run, name="post-flight-v7")
        runner.run(review, sinks=[sink])

    `name` is the reData review's name (pyreviewer's ReviewStarted event
    carries no name — the review template's name is stamped on the RESULT,
    which the lifecycle event does not). `metadata` merges into the
    review's metadata; the adapter adds `producer_id` (design D10).
    `schema_version` overrides what the adapter stamps from pyreviewer's
    SCHEMA_VERSION (design D9).

    A raising method is pyreviewer's problem, not reData's: the runner
    catches sink failures into `ReviewResult.sink_errors` and the review
    continues (its isolation boundary).
    """

    def __init__(
        self,
        client: Client,
        run: Run,
        name: str,
        *,
        metadata: dict | None = None,
        schema_version: int | None = None,
    ) -> None:
        self._client = client
        self._run = run
        self._name = name
        self._metadata = dict(metadata) if metadata else {}
        self._schema_version = schema_version
        # pyreviewer's review_id -> the reData review it maps to. The
        # runner serialises events per review (the review's record lock
        # guards sink notification), but one sink can be attached to
        # reviews running in parallel, so the map is locked.
        self._lock = threading.Lock()
        self._reviews: dict[str, Review] = {}

    def on_event(self, event: Any) -> None:
        """Handle one review event (pyreviewer's Sink protocol).

        Dispatch is by attribute shape: `result` marks a ResultRecorded,
        `verdict` a ReviewFinished, `started_at` a ReviewStarted — the
        three events pyreviewer's model defines, and the shapes the test
        suite's synthetic events carry."""
        if hasattr(event, "result"):
            self._record_result(event)
        elif hasattr(event, "verdict"):
            self._finish(event)
        elif hasattr(event, "started_at"):
            self._start(event)
        else:
            raise TypeError(f"unrecognised review event {event!r}")

    def _start(self, event: Any) -> None:
        with self._lock:
            if event.review_id in self._reviews:
                # A retried review_started: the review already exists.
                # createReview has no natural key to collide on, so the
                # adapter — not the server — keeps the lifecycle
                # one-per-producer-review.
                return
        metadata = dict(self._metadata)
        # D10: the producer's identity lives in metadata — pyreviewer's
        # own review_id, under "producer_id".
        metadata["producer_id"] = event.review_id
        review = self._client.create_review(
            self._run,
            self._name,
            schema_version=(
                self._schema_version
                if self._schema_version is not None
                else _PYREVIEWER_SCHEMA_VERSION
            ),
            metadata=metadata,
            started_at=event.started_at,
        )
        with self._lock:
            self._reviews[event.review_id] = review

    def _record_result(self, event: Any) -> None:
        result = event.result
        review = self._review_for(event.review_id)
        # Offense anchors (reviews amendment A2): pyreviewer carries no
        # first-class field today, so the documented details key feeds
        # them; when upstream grows one, this prefers it — the additive
        # path pyreviewer's schema_version is the seam for.
        offenses = getattr(result, "offenses", None)
        if offenses is None:
            details = result.details or {}
            candidate = details.get("offenses")
            if isinstance(candidate, list):
                offenses = candidate
        # The event's own timestamp rides as recorded_at: the natural key
        # (design D8) makes a retried recording idempotent.
        self._client.record_check(
            review,
            result.verification,
            result.check,
            status=CheckStatus[_enum_name(result.status)],
            message=result.message,
            params=result.params,
            severity=CheckSeverity[_enum_name(result.severity)],
            details=result.details,
            offenses=offenses,
            recorded_at=result.timestamp,
        )

    def _finish(self, event: Any) -> None:
        review = self._review_for(event.review_id)
        self._client.finish(
            review,
            ReviewVerdict[_enum_name(event.verdict)],
            finished_at=event.finished_at,
        )

    def _review_for(self, producer_id: str) -> Review:
        with self._lock:
            review = self._reviews.get(producer_id)
        if review is None:
            raise LookupError(
                f"no reData review for pyreviewer review {producer_id!r} — "
                "its review_started never reached this sink"
            )
        return review
