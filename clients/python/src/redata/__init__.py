"""reData reference client — sync Python API for the reData telemetry server.

Public surface (design: docs/design/python-client/design.md):

    from redata import Client

    c = Client("http://redata.example:18090")   # or $REDATA_URL
    run = c.run("static-fire-1")
    ...

The review lifecycle (reviews design D1) rides the same client:
`create_review` / `record_check` / `finish` are plain methods that need
no pyreviewer; `redata.review_sink.ReDataSink` optionally streams
pyreviewer's events through them when the library is installed.

Everything a caller catches off the wire is a `RedataError` subclass (see
`errors`); input validation raises the usual `ValueError`/`RuntimeError`."""
from __future__ import annotations

from .client import Client
from .errors import (
    ApiError,
    AuthenticationError,
    JobFailedError,
    JobTimeoutError,
    NotFoundError,
    RedataConnectionError,
    RedataError,
    RedataHTTPError,
    SchemaMismatch,
    UploadError,
)
from .models import (
    CheckSeverity,
    CheckStatus,
    IngestJob,
    IngestJobStatus,
    Review,
    ReviewCheck,
    ReviewStatus,
    ReviewVerdict,
    Run,
    RunChannel,
    RunProperty,
    Series,
    Stream,
)
from .session import Session
from .upload import JobHandle

__version__ = "0.4.0"

__all__ = [
    "Client",
    "CheckSeverity",
    "CheckStatus",
    "IngestJob",
    "IngestJobStatus",
    "JobHandle",
    "Review",
    "ReviewCheck",
    "ReviewStatus",
    "ReviewVerdict",
    "Run",
    "RunChannel",
    "RunProperty",
    "Series",
    "Session",
    "Stream",
    "RedataError",
    "RedataConnectionError",
    "RedataHTTPError",
    "AuthenticationError",
    "NotFoundError",
    "ApiError",
    "UploadError",
    "JobFailedError",
    "SchemaMismatch",
    "JobTimeoutError",
    "__version__",
]
