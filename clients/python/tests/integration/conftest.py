"""Integration-test fixtures (design: docs/design/python-client/design.md →
"Test strategy" → Integration). These run against a LIVE reData server and
are skipped cleanly unless `REDATA_TEST_SERVER_URL` points at one:

    REDATA_TEST_SERVER_URL=http://localhost:18090 pytest tests/integration

Each test gets its own run (a unique name) and deletes it afterwards, so the
suite leaves no junk on the server. The run cleanup uses the GraphQL
deleteRun mutation directly — run deletion is not part of the v1 client's
public surface (design D8's API list), so the tests reach past it rather
than widening the client for a test-only need."""
from __future__ import annotations

import os
import uuid

import pytest

from redata import Client, Run

SERVER_URL_ENV = "REDATA_TEST_SERVER_URL"


@pytest.fixture(scope="session")
def server_url() -> str:
    url = os.environ.get(SERVER_URL_ENV)
    if not url:
        pytest.skip(f"{SERVER_URL_ENV} not set; skipping integration tests")
    return url.rstrip("/")


@pytest.fixture
def client(server_url: str) -> Client:
    c = Client(server_url)
    yield c
    c.close()


@pytest.fixture
def run(client: Client) -> Run:
    """A fresh run, deleted after the test (even on failure)."""
    created = client.create_run(f"integration-{uuid.uuid4().hex[:12]}")
    yield created
    # Cleanup: deleteRun via GraphQL directly (not part of the client's
    # public surface). Best-effort — a leaked run is harmless; a leaked
    # failure must not mask the test's own result.
    try:
        client._gql("mutation ($id: ID!) { deleteRun(id: $id) }", {"id": created.id})
    except Exception:  # noqa: BLE001 — cleanup must never mask the test
        pass
