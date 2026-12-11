"""The sync reData client (design D1: one HTTP client, no asyncio).

`Client` owns the connection, the auth-provider seam (design D9), and the
top-level operations: runs, live-push sessions, uploads, and queries. It is
a context manager (or holds `close()`): one client per process is the
expected shape, and the underlying httpx client pools connections."""
from __future__ import annotations

import json
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Sequence

import httpx

from . import query
from .errors import (
    ApiError,
    AuthenticationError,
    NotFoundError,
    RedataConnectionError,
    RedataError,
    RedataHTTPError,
)
from .models import (
    CheckSeverity,
    CheckStatus,
    IngestJob,
    Review,
    ReviewCheck,
    ReviewVerdict,
    Run,
    RunChannel,
    RunProperty,
    Series,
    Stream,
    parse_time,
)
from .session import Session
from .upload import JobHandle, upload_parquet

# The server caps a runs page at 500 (graph/convert.go maxRunLimit); the
# client pages through so runs() never truncates silently.
_RUNS_PAGE = 500

# auth_provider(request) — mutate request.headers to attach credentials
# (design D9). The server's bearer token (Client(token=...) or
# $REDATA_TOKEN) rides the same seam: one hook list, token first.
AuthProvider = Callable[[httpx.Request], None]


class Client:
    """Sync client for one reData server.

    Args:
        base_url: the server's base URL (e.g. "http://redata.example:18090").
            When None, `$REDATA_URL` is used; when neither exists,
            construction fails loud.
        token: API token for the server's bearer auth (auth design: "API
            tokens"). When None, `$REDATA_TOKEN` is used. A configured
            token rides every request as `Authorization: Bearer <token>`;
            a 401 raises `AuthenticationError` naming the cause.
        auth_provider: optional callable invoked with every outgoing request
            before it is sent — mutate `request.headers` to attach
            credentials (design D9). Runs after the token hook, so it can
            override it.
        timeout: per-request timeout in seconds (default 30).
        transport: httpx transport override — a test seam (unit tests inject
            `httpx.MockTransport`); production code leaves it None.
    """

    def __init__(
        self,
        base_url: str | None = None,
        *,
        token: str | None = None,
        auth_provider: AuthProvider | None = None,
        timeout: float = 30.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        url = base_url or os.environ.get("REDATA_URL")
        if not url:
            raise RedataError("no server URL: pass base_url or set $REDATA_URL")
        self._base_url = url.rstrip("/")
        self._token = token or os.environ.get("REDATA_TOKEN")
        hooks: dict[str, list] = {}
        providers: list[AuthProvider] = []
        if self._token:
            providers.append(self._attach_bearer)
        if auth_provider is not None:
            providers.append(auth_provider)
        if providers:
            hooks["request"] = providers
        self._http = httpx.Client(
            base_url=self._base_url,
            timeout=timeout,
            transport=transport,
            event_hooks=hooks,
        )

    def _attach_bearer(self, request: httpx.Request) -> None:
        """Attach the configured API token as the bearer credential."""
        request.headers["Authorization"] = f"Bearer {self._token}"

    def _auth_error(self) -> AuthenticationError:
        """The 401's cause, named: no credential was configured, or the
        one presented was rejected."""
        if not self._token:
            return AuthenticationError(
                "server requires authentication: pass token=... or set "
                "$REDATA_TOKEN"
            )
        return AuthenticationError(
            "server rejected the API token (invalid, revoked, or expired)"
        )

    # -- lifecycle ---------------------------------------------------------

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> "Client":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    @property
    def base_url(self) -> str:
        return self._base_url

    # -- GraphQL transport ---------------------------------------------------

    def _gql(self, gql_query: str, variables: dict[str, Any] | None = None) -> dict:
        """POST one GraphQL operation; return `data` or raise a typed error.

        Transport failures and malformed answers become
        `RedataConnectionError`; a non-2xx answer becomes `RedataHTTPError`
        carrying the status and body (design "Error handling"); an `errors`
        array becomes `ApiError` with the server's messages joined (the
        GraphQL convention: 200 + errors).
        """
        try:
            resp = self._http.post(
                "/query", json={"query": gql_query, "variables": variables or {}}
            )
        except (httpx.TransportError, RuntimeError) as exc:
            # RuntimeError covers the spent-client case (httpx raises it for
            # requests after close()); every failure exits typed.
            raise RedataConnectionError(f"cannot reach {self._base_url}: {exc}") from exc
        if resp.status_code == 401:
            # The wall's answer: no session and no usable token. Typed and
            # cause-named — callers fix credentials, not retry logic.
            raise self._auth_error()
        if resp.status_code != 200:
            # A status-bearing answer is an HTTP error, not a connection
            # error: callers branch on `status`/`body`, not on message text.
            raise RedataHTTPError(resp.status_code, resp.text)
        try:
            payload = resp.json()
        except ValueError as exc:
            raise RedataConnectionError("server returned malformed JSON") from exc
        if payload.get("errors"):
            messages = "; ".join(
                err.get("message", str(err)) for err in payload["errors"]
            )
            raise ApiError(messages)
        data = payload.get("data")
        if data is None:
            raise ApiError("server returned no data")
        return data

    # -- runs ----------------------------------------------------------------

    def runs(self) -> list[Run]:
        """All runs, newest first (the server's order). Pages through the
        server's per-page cap so the result never truncates silently."""
        out: list[Run] = []
        offset = 0
        while True:
            data = self._gql(
                query.RUNS_QUERY, {"limit": _RUNS_PAGE, "offset": offset}
            )
            batch = data["runs"]
            out.extend(query.parse_run(item, self) for item in batch)
            if len(batch) < _RUNS_PAGE:
                return out
            offset += _RUNS_PAGE

    def create_run(self, name: str, *, system_id: str | None = None) -> Run:
        """Create a run; `system_id` optionally associates it with a system
        (the namespace stream labels live under — design D11-server)."""
        input_: dict[str, Any] = {"name": name}
        if system_id is not None:
            input_["systemId"] = system_id
        data = self._gql(query.CREATE_RUN_MUTATION, {"input": input_})
        return query.parse_run(data["createRun"], self)

    def run(self, name_or_id: str) -> Run:
        """Resolve a run by id (UUID) or by exact name.

        Unknown references raise `NotFoundError` — never a silent empty
        (design D8)."""
        candidate = name_or_id.strip()
        if _looks_like_uuid(candidate):
            data = self._gql(query.RUN_QUERY, {"id": candidate})
            if data["run"] is None:
                raise NotFoundError(f"run {candidate} not found")
            return query.parse_run(data["run"], self)
        for existing in self.runs():
            if existing.name == candidate:
                return existing
        raise NotFoundError(f"no run named {candidate!r}")

    def run_channels(self, run: Run) -> list[RunChannel]:
        """The run's telemetry channels, ordered by name (the server's
        order)."""
        data = self._gql(query.RUN_CHANNELS_QUERY, {"runId": run.id})
        return [query.parse_run_channel(item) for item in data["runChannels"]]

    def run_streams(self, run: Run) -> list[Stream]:
        """The run's logical streams, implicit `""` stream first (the
        server's order; stream-hierarchy design D6). Streams with no
        channels are not listed. Each channel's `stream` carries the same
        `id` as its entry here."""
        data = self._gql(query.RUN_STREAMS_QUERY, {"runId": run.id})
        return [query.parse_stream(item) for item in data["runStreams"]]

    def run_properties(self, run: Run) -> list[RunProperty]:
        """The run's metadata properties, ordered by name (the server's
        order; schema `runProperties(runId:)`). An unknown run yields the
        server's empty list; run resolution normally fails earlier
        (`run()` raises `NotFoundError`)."""
        data = self._gql(query.RUN_PROPERTIES_QUERY, {"runId": run.id})
        return [query.parse_run_property(item) for item in data["runProperties"]]

    def ingest_job(self, job_id: str) -> IngestJob:
        """Fetch one ingest job by id. An unknown id raises `NotFoundError`
        (design D8: unknown references raise, never a silent null)."""
        data = self._gql(query.INGEST_JOB_QUERY, {"id": job_id})
        if data["ingestJob"] is None:
            raise NotFoundError(f"ingest job {job_id} not found")
        return query.parse_ingest_job(data["ingestJob"])

    # -- reviews ---------------------------------------------------------------

    def create_review(
        self,
        run: Run,
        name: str,
        *,
        schema_version: int | None = None,
        metadata: dict | None = None,
        started_at: datetime | None = None,
    ) -> Review:
        """Start a review against `run` (reviews design D1: this is
        review_started on the wire). The server mints the review id;
        `schema_version` rides per review (design D9 — the server stores
        and reports it, rejecting nothing) and defaults to the server's
        (pyreviewer's SCHEMA_VERSION, 1). `metadata` is the review's
        metadata object; the pyreviewer sink adapter records its own
        review_id under `"producer_id"` (design D10). `started_at`
        defaults to the server's clock."""
        input_: dict[str, Any] = {"runId": run.id, "name": name}
        if schema_version is not None:
            input_["schemaVersion"] = schema_version
        if metadata is not None:
            input_["metadata"] = json.dumps(metadata)
        if started_at is not None:
            input_["startedAt"] = _rfc3339(started_at)
        data = self._gql(query.CREATE_REVIEW_MUTATION, {"input": input_})
        return query.parse_review(data["createReview"])

    def record_check(
        self,
        review: Review,
        verification: str,
        check: str,
        *,
        status: CheckStatus,
        message: str,
        params: dict | None = None,
        severity: CheckSeverity | None = None,
        details: dict | None = None,
        offenses: list[dict[str, Any]] | None = None,
        recorded_at: datetime | None = None,
    ) -> ReviewCheck:
        """Record one check result (reviews design D1: this is
        result_recorded on the wire).

        The recording is idempotent on the natural key — review,
        verification, check, params, recorded_at (design D8): pass the
        event's own `recorded_at` and a retried call cannot duplicate the
        row. Absent, the server stamps its clock, and a retry of that
        shape is not idempotent. `severity` defaults to the server's
        (pyreviewer's default: error).

        `offenses` carries the check's offending anchors (reviews
        amendment A2): an ordered list of ``{channel, from, to}`` dicts,
        ``to`` None for a point anchor — the board chips them and jumps
        to Explore. Author guidance (A2 addendum): cluster violations
        into meaningful ranges before reporting; a per-sample offense
        list is the wrong shape even before the UI sees it. The server
        caps the list at 1000 anchors per check result and records the
        overflow count beside them (surfaced, never silently dropped),
        so an over-long list lands truncated with its count visible."""
        input_: dict[str, Any] = {
            "reviewId": review.id,
            "verification": verification,
            "check": check,
            "status": status.value,
            "message": message,
        }
        if params is not None:
            input_["params"] = json.dumps(params)
        if severity is not None:
            input_["severity"] = severity.value
        if details is not None:
            input_["details"] = json.dumps(details)
        if offenses is not None:
            input_["offenses"] = offenses
        if recorded_at is not None:
            input_["recordedAt"] = _rfc3339(recorded_at)
        data = self._gql(query.RECORD_CHECK_MUTATION, {"input": input_})
        return query.parse_review_check(data["recordCheckResult"])

    def finish(
        self,
        review: Review,
        verdict: ReviewVerdict,
        *,
        finished_at: datetime | None = None,
    ) -> Review:
        """Finish the review with its verdict (reviews design D1: this is
        review_finished on the wire). `finished_at` defaults to the
        server's clock. Finishing an already-complete review overwrites
        the verdict and time — a retried finish resends the same values
        (design D8's rationale applies to the whole lifecycle)."""
        variables: dict[str, Any] = {"id": review.id, "verdict": verdict.value}
        if finished_at is not None:
            variables["finishedAt"] = _rfc3339(finished_at)
        data = self._gql(query.FINISH_REVIEW_MUTATION, variables)
        return query.parse_review(data["finishReview"])

    def series(
        self,
        channels: RunChannel | Sequence[RunChannel],
        *,
        buckets: int = 1200,
        since: str | None = None,
        until: str | None = None,
    ) -> Series:
        """Query the channels' bucketed values (design D8).

        `channels` is one channel or a sequence (all on one shared time
        grid). The range defaults to the channels' own `ts_min`/`ts_max`;
        `since`/`until` override either bound and accept a relative offset
        (`"-1h"`, `"-30m"`, `"-2d"` — s/m/h/d/w) or an absolute RFC3339
        instant. `buckets` (default 1200) is clamped to the server's 1..10000
        rule. The result is a wide `Series` (`.to_pandas()` needs the pandas
        extra).

        Two range/error notes: a channel whose data is a single sample
        (`ts_min == ts_max`) makes the auto range empty — pass explicit
        `since`/`until` bounds for such channels. And an unknown channel id
        surfaces as `ApiError` (the server's GraphQL error text, "channel not
        found"), while unknown run/job references raise `NotFoundError`.
        """
        ch_list = [channels] if isinstance(channels, RunChannel) else list(channels)
        if not ch_list:
            raise ValueError("series needs at least one channel")
        if buckets < 1 or buckets > 10000:
            buckets = max(1, min(10000, buckets))

        start = self._resolve_bound(since, ch_list, side="start")
        end = self._resolve_bound(until, ch_list, side="end")
        if start >= end:
            raise ValueError(
                f"empty series range: {start.isoformat()} is not before "
                f"{end.isoformat()}"
            )

        data = self._gql(
            query.SERIES_QUERY,
            {
                "input": {
                    "channelIds": [ch.id for ch in ch_list],
                    "from": _rfc3339(start),
                    "to": _rfc3339(end),
                    "buckets": buckets,
                }
            },
        )
        return query.parse_series(data["series"])

    @staticmethod
    def _resolve_bound(
        expr: str | None, ch_list: list[RunChannel], *, side: str
    ) -> datetime:
        """Resolve one range bound: an explicit `since`/`until` expression
        wins; otherwise fall back to the channels' data extent (ts_min for
        `start`, ts_max for `end`); otherwise now (for an open-ended query
        against channels with no recorded extent)."""
        if expr is not None:
            return _parse_time_expr(expr)
        now = datetime.now(timezone.utc)
        if side == "start":
            stamps = [ch.ts_min for ch in ch_list if ch.ts_min is not None]
            return min(stamps) if stamps else now
        stamps = [ch.ts_max for ch in ch_list if ch.ts_max is not None]
        return max(stamps) if stamps else now

    # -- live push & upload ----------------------------------------------------

    def session(self, run: Run, *, stream: str = "") -> Session:
        """Open a live-push session (a context manager; `close()` flushes the
        remainder).

        One session = one logical stream (design D3/D11-server): `stream` is
        the label stamped as `stream_id` on every flush that carries message
        ids — the convention is `<device>.<stream>` (e.g. `fc1.imu_data`),
        unique per system; `""` is the single implicit run-wide stream. A
        second rate or channel group is a second session with its own label.
        Redundant delivery paths of the same stream (umbilical and RF) share
        the label and their `msg_id`s dedup server-side."""
        return Session(self, run, stream=stream)

    def upload_file(
        self, run: Run, path: str | Path, *, time_column: str | None = None
    ) -> JobHandle:
        """Upload a recorded Parquet file as one ingest job. The file's
        `msg_id`/`stream_id` columns (exact names, strings) pass through and
        dedup server-side; `time_column` optionally overrides the server's
        time-column discovery."""
        p = Path(path)
        data = p.read_bytes()
        job_id = upload_parquet(
            self,
            run.id,
            data,
            filename=p.name,
            chunk_id=str(uuid.uuid4()),
            time_column=time_column,
        )
        return JobHandle(self, job_id)

    def upload_dataframe(
        self, run: Run, df: Any, *, stream_id: str | None = None
    ) -> JobHandle:
        """Convert a pandas DataFrame to the wide Parquet chunk and upload
        it (design D7 — needs the pandas extra). A `msg_id`/`stream_id`
        column passes through stringified; the `stream_id` parameter stamps
        rows when the DataFrame lacks the column."""
        from .parquet import dataframe_to_chunk

        data = dataframe_to_chunk(df, stream_id=stream_id)
        job_id = upload_parquet(
            self,
            run.id,
            data,
            filename="dataframe.parquet",
            chunk_id=str(uuid.uuid4()),
        )
        return JobHandle(self, job_id)


def _parse_time_expr(expr: str) -> datetime:
    """A relative offset ("-1h", "-30m", "-2d", "-1w", "-45s") or an
    absolute RFC3339 instant → an aware UTC datetime."""
    expr = expr.strip()
    match = re.fullmatch(r"-([0-9]+)([smhdw])", expr)
    if match:
        amount = int(match.group(1))
        unit = {"s": "seconds", "m": "minutes", "h": "hours", "d": "days", "w": "weeks"}[
            match.group(2)
        ]
        return datetime.now(timezone.utc) - timedelta(**{unit: amount})
    try:
        parsed = parse_time(expr)
    except ValueError:
        parsed = None
    if parsed is None:
        raise ValueError(f"unrecognised time expression {expr!r}")
    return parsed


def _rfc3339(t: datetime) -> str:
    """An aware datetime → the RFC3339 UTC string the server's schema wants
    (design D8 renders instants as RFC3339)."""
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    return t.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _looks_like_uuid(value: str) -> bool:
    try:
        uuid.UUID(value)
    except ValueError:
        return False
    return True
