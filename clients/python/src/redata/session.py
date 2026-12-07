"""Live-push sessions (design D2/D3/D4): buffer, flush policy, blocking
backpressure, and fixed-chunk_id retries.

One `Session` is one logical stream (design D3/D11-server): the channels
are co-timestamped at one rate, and the session's `stream` label is stamped
as `stream_id` on every flush that carries message ids. A second rate or
channel group is a second session with its own label.

Lifecycle: `push`/`push_many` accumulate rows; a flush serializes the whole
buffer into one snappy Parquet chunk (fixed `chunk_id`, design D3) and
uploads it. Flush triggers: the row threshold, the elapsed interval (checked
at push time — an idle session flushes on its next push or on close; there
is no timer thread in v1, design D1), an explicit `flush()`, and `close()`
(always). Upload failures keep the chunk pending and retry it with the same
`chunk_id` — the server's job idempotency makes the retry safe. Past the
buffer cap, `push` blocks with a warning instead of dropping samples (design
D4: operators see failures; data does not evaporate)."""
from __future__ import annotations

import logging
import time
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Any, Iterable, Sequence

from .errors import UploadError
from .parquet import build_chunk, stringify_msg_id
from .upload import (
    BACKOFF_BASE_SECONDS,
    BACKOFF_CAP_SECONDS,
    MAX_ATTEMPTS,
    JobHandle,
    upload_parquet,
)

if TYPE_CHECKING:  # pragma: no cover
    from .client import Client
    from .models import Run

log = logging.getLogger(__name__)

# Flush-policy defaults (design D2).
FLUSH_ROWS = 1_000_000
FLUSH_INTERVAL_SECONDS = 30.0
# The buffer cap (design D4). Two flush thresholds' worth: enough headroom
# for a slow endpoint, bounded memory.
MAX_BUFFER_ROWS = 2_000_000


@dataclass
class _Row:
    t: datetime
    values: dict[str, Any]
    msg_id: str | None


@dataclass
class _Pending:
    """A chunk cut but not yet accepted. The bytes and the chunk_id are
    frozen at cut time: retries re-send exactly these (design D3). The cut
    rows stay in the buffer until the upload is accepted (they are removed
    as a prefix on success)."""

    chunk_id: str
    data: bytes
    row_count: int


class Session:
    """One live-push stream against one run. Use as a context manager —
    `close()` flushes the remainder (and raises `UploadError` if it cannot
    be delivered, never dropping it silently)."""

    def __init__(
        self,
        client: "Client",
        run: "Run",
        stream: str = "",
        *,
        flush_rows: int = FLUSH_ROWS,
        flush_interval: float = FLUSH_INTERVAL_SECONDS,
        max_buffer_rows: int = MAX_BUFFER_ROWS,
        max_attempts: int = MAX_ATTEMPTS,
        backoff_base: float = BACKOFF_BASE_SECONDS,
        backoff_cap: float = BACKOFF_CAP_SECONDS,
        sleep: Any = time.sleep,
    ) -> None:
        if flush_rows < 1:
            raise ValueError("flush_rows must be >= 1")
        if max_buffer_rows < 1:
            raise ValueError("max_buffer_rows must be >= 1")
        if flush_interval < 0:
            raise ValueError("flush_interval must be >= 0")
        if max_attempts < 1:
            raise ValueError("max_attempts must be >= 1")
        if backoff_base < 0 or backoff_cap < 0:
            raise ValueError("backoff_base and backoff_cap must be >= 0")
        self._client = client
        self._run = run
        #: The logical stream's label, stamped as stream_id on every flush
        #: that carries msg_ids ("" = the single implicit run-wide stream).
        self.stream = stream
        self._flush_rows = flush_rows
        self._flush_interval = flush_interval
        self._max_buffer_rows = max_buffer_rows
        self._max_attempts = max_attempts
        self._backoff_base = backoff_base
        self._backoff_cap = backoff_cap
        self._sleep = sleep

        self._session_id = str(uuid.uuid4())
        self._buffer: list[_Row] = []
        self._channels: list[str] | None = None  # fixed by the first push
        self._pending: _Pending | None = None
        self._last_flush = time.monotonic()
        self._warned_full = False
        self._closed = False
        self._last_job: JobHandle | None = None

    @property
    def session_id(self) -> str:
        """The per-session grouping tag the server stores on jobs (a
        proto-stream; design D3)."""
        return self._session_id

    @property
    def buffered_rows(self) -> int:
        """Rows not yet accepted by the server. The pending chunk's rows are
        still buffered until its upload is accepted (they leave as a prefix
        on success), so this is simply the buffer's length."""
        return len(self._buffer)

    # -- pushing -------------------------------------------------------------

    def push(self, t: datetime, values: dict[str, Any], msg_id: Any = None) -> None:
        """Buffer one sample.

        `t` is a datetime (naive = UTC, aware = converted); `values` maps
        channel names to numbers; `msg_id` is the source's own per-stream
        message id — stringified client-side (int accepted, float/bool
        rejected; design D11-server). Omit it and rows ingest without dedup
        (unchanged legacy behavior)."""
        if self._closed:
            raise RuntimeError("session is closed")
        if not values:
            # The server's discovery rejects timestamp-only files ("file has
            # no value channels"); fail here instead of feeding a doomed job.
            raise ValueError(
                "push needs at least one value channel — a timestamp-only "
                "chunk is rejected by the server at discovery"
            )
        names = list(values)
        if self._channels is None:
            self._channels = names
        elif set(names) != set(self._channels):
            raise ValueError(
                f"session channel set changed: {names} vs {self._channels} — "
                "one session is one stream (design D3): a different channel "
                "set is a different session"
            )
        self._buffer.append(_Row(t, dict(values), stringify_msg_id(msg_id)))

        # Flush policy (design D2): the row threshold, or the interval since
        # the last flush (checked at push time — see the module docstring).
        if (
            len(self._buffer) >= self._flush_rows
            or (time.monotonic() - self._last_flush) >= self._flush_interval
        ):
            self._drain()

        # Backpressure (design D4): block rather than drop.
        if self.buffered_rows >= self._max_buffer_rows:
            self._block_until_drained()

    def push_many(self, rows: Iterable[Sequence]) -> None:
        """Push many samples: `(t, values)` or `(t, values, msg_id)` rows."""
        for row in rows:
            if len(row) == 2:
                self.push(row[0], row[1])
            elif len(row) == 3:
                self.push(row[0], row[1], msg_id=row[2])
            else:
                raise ValueError(
                    "push_many rows must be (t, values) or (t, values, msg_id), "
                    f"got {len(row)} items"
                )

    # -- flushing -------------------------------------------------------------

    def flush(self) -> JobHandle | None:
        """Force a flush of everything buffered; return the last job handle
        (None when there was nothing to send).

        Raises `UploadError` when the remainder cannot be delivered after
        the retry policy — the session keeps the rows, but the caller hears
        about it (design D4: no silent loss)."""
        if self._closed:
            raise RuntimeError("session is closed")
        # The handle reflects what THIS flush delivered (a pending chunk
        # from an earlier failure counts); nothing sent -> None, never a
        # stale handle.
        self._last_job = None
        self._drain()
        self._raise_if_stuck("flush")
        return self._last_job

    def close(self) -> None:
        """Flush the remainder and end the session. Idempotent; raises
        `UploadError` when the remainder cannot be delivered. On failure the
        session stays OPEN: a later `close()`/`flush()` retries the drain
        under the same fixed `chunk_id`, so data is never stranded behind a
        closed flag (design D4: nothing is dropped silently — and nothing is
        unreachable, either)."""
        if self._closed:
            return
        self._drain()
        self._raise_if_stuck("close")
        self._closed = True

    def __enter__(self) -> "Session":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # -- internals ------------------------------------------------------------

    def _drain(self) -> None:
        """Move every buffered row to the server: retry the pending chunk,
        then cut + upload the buffer until it is empty or an upload fails.
        Callers check their trigger first (threshold, interval, cap, close);
        failures stay pending and are logged — the buffer, not the caller,
        owns the retry (design D4)."""
        while True:
            if self._pending is not None:
                if not self._upload_pending():
                    return
                continue
            if not self._buffer:
                return
            self._cut()
            if not self._upload_pending():
                return

    def _cut(self) -> None:
        """Serialize the whole buffer into one chunk with a fresh chunk_id.
        The rows stay buffered until the upload is accepted (a retry must
        re-send exactly these rows under exactly this id — design D3)."""
        assert self._channels is not None  # a non-empty buffer implies pushes
        rows = list(self._buffer)
        columns = {name: [row.values.get(name) for row in rows] for name in self._channels}
        timestamps = [row.t for row in rows]
        msg_ids = [row.msg_id for row in rows]
        has_ids = any(mid is not None for mid in msg_ids)
        data = build_chunk(
            timestamps,
            self._channels,
            columns,
            msg_ids=msg_ids if has_ids else None,
            stream_id=self.stream if has_ids else None,
        )
        self._pending = _Pending(
            chunk_id=str(uuid.uuid4()), data=data, row_count=len(rows)
        )

    def _upload_pending(self) -> bool:
        """Try to get the pending chunk accepted. True when it was (the rows
        leave the buffer); False when it stays pending (logged, retried by
        the next drain)."""
        pending = self._pending
        assert pending is not None
        try:
            job_id = upload_parquet(
                self._client,
                self._run.id,
                pending.data,
                filename=f"session-{self._session_id[:8]}-{pending.chunk_id[:8]}.parquet",
                chunk_id=pending.chunk_id,
                session_id=self._session_id,
                max_attempts=self._max_attempts,
                backoff_base=self._backoff_base,
                backoff_cap=self._backoff_cap,
                sleep=self._sleep,
            )
        except UploadError as exc:
            log.warning(
                "redata session %s: chunk %s upload failed: %s — retrying",
                self._session_id, pending.chunk_id, exc,
            )
            return False
        del self._buffer[: pending.row_count]
        self._pending = None
        self._last_flush = time.monotonic()
        self._warned_full = False
        self._last_job = JobHandle(self._client, job_id)
        log.info(
            "redata session %s: chunk %s accepted (job %s, %d rows)",
            self._session_id, pending.chunk_id, job_id, pending.row_count,
        )
        return True

    def _block_until_drained(self) -> None:
        """Design D4's blocking backpressure: past the buffer cap, push
        blocks (with a warning) until the endpoint drains the buffer."""
        if not self._warned_full:
            log.warning(
                "redata session %s: buffer at %d rows (cap %d) — push() "
                "blocking until the server drains it (no samples dropped)",
                self._session_id, self.buffered_rows, self._max_buffer_rows,
            )
            self._warned_full = True
        while self.buffered_rows >= self._max_buffer_rows:
            self._drain()
            if self.buffered_rows >= self._max_buffer_rows:
                self._sleep(self._backoff_base)

    def _raise_if_stuck(self, action: str) -> None:
        stuck = self.buffered_rows
        if stuck:
            raise UploadError(
                f"{action}: {stuck} row(s) could not be delivered after the "
                f"retry policy (session {self._session_id}); the data stays "
                "buffered and the session stays open — a later flush()/close() "
                "retries the drain under the same fixed chunk_id"
            )
