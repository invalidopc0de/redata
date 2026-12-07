"""reData reference client — sync Python API for the reData telemetry server.

Public surface (design: docs/design/python-client/design.md):

    from redata import Client

    c = Client("http://redata.example:18090")   # or $REDATA_URL
    run = c.run("static-fire-1")
    ...

Everything a caller catches is a `RedataError` subclass (see `errors`)."""
from __future__ import annotations

from .client import Client
from .errors import (
    ApiError,
    JobFailedError,
    JobTimeoutError,
    NotFoundError,
    RedataConnectionError,
    RedataError,
    SchemaMismatch,
    UploadError,
)
from .models import IngestJob, IngestJobStatus, Run, RunChannel, Series
from .session import Session
from .upload import JobHandle

__version__ = "0.1.0"

__all__ = [
    "Client",
    "IngestJob",
    "IngestJobStatus",
    "JobHandle",
    "Run",
    "RunChannel",
    "Series",
    "Session",
    "RedataError",
    "RedataConnectionError",
    "NotFoundError",
    "ApiError",
    "UploadError",
    "JobFailedError",
    "SchemaMismatch",
    "JobTimeoutError",
    "__version__",
]
