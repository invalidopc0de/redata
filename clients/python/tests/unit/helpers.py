"""Shared helpers for the mocked-HTTP unit tests: minimal multipart parsing
so tests can assert on the exact fields and file bytes the client sent."""
from __future__ import annotations

import re

import httpx


def _boundary(request: httpx.Request) -> str:
    match = re.search(r'boundary="?([^";]+)"?', request.headers["content-type"])
    assert match, f"no boundary in content-type: {request.headers.get('content-type')}"
    return match.group(1)


def _parts(request: httpx.Request) -> list[tuple[dict[str, str], bytes]]:
    """Split a multipart body into (attributes, body) parts. Exactly one
    framing CRLF per part is removed; file bytes are preserved verbatim."""
    delimiter = ("--" + _boundary(request)).encode()
    parts: list[tuple[dict[str, str], bytes]] = []
    for segment in request.content.split(delimiter):
        if segment in (b"", b"--", b"--\r\n", b"\r\n"):
            continue
        if segment.startswith(b"--"):
            continue  # closing delimiter
        if segment.startswith(b"\r\n"):
            segment = segment[2:]
        if segment.endswith(b"\r\n"):
            segment = segment[:-2]
        head, _, body = segment.partition(b"\r\n\r\n")
        attrs = dict(re.findall(r'(name|filename)="([^"]*)"', head.decode()))
        parts.append((attrs, body))
    return parts


def field(request: httpx.Request, name: str) -> str:
    """A scalar form field's value."""
    for attrs, body in _parts(request):
        if attrs.get("name") == name and "filename" not in attrs:
            return body.decode()
    raise KeyError(f"no form field {name!r}")


def file_part(request: httpx.Request) -> tuple[str, bytes]:
    """The file part as (filename, bytes)."""
    for attrs, body in _parts(request):
        if "filename" in attrs:
            return attrs["filename"], body
    raise KeyError("no file part")


def has_field(request: httpx.Request, name: str) -> bool:
    return any(
        attrs.get("name") == name and "filename" not in attrs for attrs, _ in _parts(request)
    )
