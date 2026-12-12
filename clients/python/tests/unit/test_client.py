"""Unit tests for the client core (design D8/D9): runs, resolution, the
auth seam, and the typed-error discipline — all against httpx.MockTransport,
no server needed."""
from __future__ import annotations

import json
from datetime import datetime, timezone

import httpx
import pytest

from redata import (
    ApiError,
    AuthenticationError,
    Client,
    NotFoundError,
    RedataConnectionError,
    RedataError,
    RedataHTTPError,
    Run,
)

RUN_A = {
    "id": "11111111-1111-1111-1111-111111111111",
    "name": "static-fire-1",
    "createdAt": "2026-12-01T00:00:00Z",
    "updatedAt": "2026-12-01T00:00:00Z",
}
RUN_B = {
    "id": "22222222-2222-2222-2222-222222222222",
    "name": "hover-qual-2",
    "createdAt": "2026-12-02T00:00:00Z",
    "updatedAt": "2026-12-02T00:00:00Z",
}


class Router:
    """A MockTransport handler that dispatches on the GraphQL operation.

    Routes map a query-substring to a callable(body) -> data dict (or an
    exception to raise, or a pre-built httpx.Response). Requests are
    recorded for assertions."""

    def __init__(self, routes: dict[str, object]) -> None:
        self.routes = routes
        self.requests: list[httpx.Request] = []
        self.bodies: list[dict] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        body = json.loads(request.content)
        self.bodies.append(body)
        text = request.content.decode()
        for needle, route in self.routes.items():
            if needle in text:
                if isinstance(route, Exception):
                    raise route
                if isinstance(route, httpx.Response):
                    return route
                return httpx.Response(200, json={"data": route(body)})
        raise AssertionError(f"no route for query: {text[:200]}")


def make_client(router: Router, **kwargs) -> Client:
    return Client("http://testserver", transport=httpx.MockTransport(router), **kwargs)


# -- runs --------------------------------------------------------------------


def test_runs_parses_and_pages() -> None:
    # First page comes back full (500) so the client must page; the second
    # page is short and ends the loop.
    full_page = [dict(RUN_A, id=f"{i:032x}") for i in range(500)]
    calls = {"n": 0}

    def runs(body: dict) -> dict:
        calls["n"] += 1
        if calls["n"] == 1:
            assert body["variables"] == {"limit": 500, "offset": 0}
            return {"runs": full_page}
        assert body["variables"] == {"limit": 500, "offset": 500}
        return {"runs": [RUN_B]}

    router = Router({"runs(limit": runs})
    c = make_client(router)
    result = c.runs()

    assert len(result) == 501
    assert result[0].name == "static-fire-1"
    assert result[-1].name == "hover-qual-2"
    assert result[-1].created_at.year == 2026
    assert calls["n"] == 2


def test_create_run_sends_name_and_optional_system() -> None:
    router = Router({"createRun": lambda body: {"createRun": RUN_A}})
    c = make_client(router)

    run = c.create_run("static-fire-1")
    assert run.id == RUN_A["id"]
    assert router.bodies[0]["variables"] == {"input": {"name": "static-fire-1"}}

    c.create_run("with-system", system_id="33333333-3333-3333-3333-333333333333")
    assert router.bodies[1]["variables"] == {
        "input": {
            "name": "with-system",
            "systemId": "33333333-3333-3333-3333-333333333333",
        }
    }


def test_run_resolves_by_id() -> None:
    router = Router({"run(id": lambda body: {"run": RUN_A}})
    c = make_client(router)

    run = c.run(RUN_A["id"])
    assert run.name == "static-fire-1"
    assert router.bodies[0]["variables"] == {"id": RUN_A["id"]}


def test_run_resolves_by_name() -> None:
    # Only runs() is routed: a name lookup must not hit run(id:).
    router = Router({"runs(limit": lambda body: {"runs": [RUN_A, RUN_B]}})
    c = make_client(router)

    run = c.run("hover-qual-2")
    assert run.id == RUN_B["id"]


def test_run_unknown_raises_not_found() -> None:
    # Unknown id: the server answers null.
    router = Router({"run(id": lambda body: {"run": None}})
    c = make_client(router)
    with pytest.raises(NotFoundError, match="not found"):
        c.run("99999999-9999-9999-9999-999999999999")

    # Unknown name: no run matches.
    router2 = Router({"runs(limit": lambda body: {"runs": [RUN_A]}})
    c2 = make_client(router2)
    with pytest.raises(NotFoundError, match="no run named"):
        c2.run("no-such-run")


def test_run_channels_parses() -> None:
    channel = {
        "id": "44444444-4444-4444-4444-444444444444",
        "name": "thrust",
        "qualifiedName": "fc1.imu_data.thrust",
        "stream": {
            "id": "55555555-5555-5555-5555-555555555555",
            "label": "fc1.imu_data",
            "channelCount": 2,
            "createdAt": "2026-12-01T00:00:00Z",
        },
        "unit": "lbf",
        "sourceColumn": "thrust [lbf]",
        "valueType": "double",
        "rowCount": 600,
        "tsMin": "2026-12-01T00:00:00Z",
        "tsMax": "2026-12-01T00:09:59Z",
        "createdAt": "2026-12-01T00:10:00Z",
    }
    router = Router({
        "run(id": lambda body: {"run": RUN_A},
        "runChannels": lambda body: {"runChannels": [channel]},
    })
    c = make_client(router)
    run = c.run(RUN_A["id"])

    channels = run.channels()  # the design's run.channels() sugar
    assert len(channels) == 1
    ch = channels[0]
    assert ch.name == "thrust"
    assert ch.unit == "lbf"
    assert ch.row_count == 600
    assert ch.ts_min is not None and ch.ts_min.tzinfo is not None
    assert ch.ts_max.minute == 9
    # The channel's Iceberg/Trino type (channel-types slice): the bundled
    # query selects it and the parse carries it.
    assert "valueType" in router.bodies[-1]["query"]
    assert ch.value_type == "double"
    # Stream association + the qualified name (stream-hierarchy D3/D6).
    assert ch.stream.id == "55555555-5555-5555-5555-555555555555"
    assert ch.stream.label == "fc1.imu_data"
    assert ch.stream.channel_count == 2
    assert ch.qualified_name == "fc1.imu_data.thrust"
    # bodies[0] is the run(id:) resolution; the channels query is last.
    assert router.bodies[-1]["variables"] == {"runId": RUN_A["id"]}


def test_run_channels_value_type_missing_key_parses_as_none() -> None:
    # The parse tolerates a payload without the valueType key (the
    # parse_series framing): the bundled query selects the field —
    # clients and the server ship together, and a server predating it
    # rejects the selection set at validation rather than degrading —
    # so a missing key is defense, not a path. An unrecorded channel's
    # null parses the same way.
    channel = {
        "id": "44444444-4444-4444-4444-444444444444",
        "name": "thrust",
        "qualifiedName": "thrust",
        "stream": {
            "id": "55555555-5555-5555-5555-555555555555",
            "label": "",
            "channelCount": 1,
            "createdAt": "2026-12-01T00:00:00Z",
        },
        "unit": "lbf",
        "sourceColumn": "thrust [lbf]",
        "rowCount": 600,
        "tsMin": "2026-12-01T00:00:00Z",
        "tsMax": "2026-12-01T00:09:59Z",
        "createdAt": "2026-12-01T00:10:00Z",
    }
    router = Router({
        "run(id": lambda body: {"run": RUN_A},
        "runChannels": lambda body: {"runChannels": [channel]},
    })
    c = make_client(router)
    ch = c.run(RUN_A["id"]).channels()[0]
    assert ch.value_type is None


def test_run_streams_parses() -> None:
    streams = [
        {
            "id": "55555555-5555-5555-5555-555555555555",
            "label": "",
            "channelCount": 1,
            "createdAt": "2026-12-01T00:00:00Z",
        },
        {
            "id": "66666666-6666-6666-6666-666666666666",
            "label": "fc1.imu_data",
            "channelCount": 2,
            "createdAt": "2026-12-01T00:00:01Z",
        },
    ]
    router = Router({
        "run(id": lambda body: {"run": RUN_A},
        "runStreams": lambda body: {"runStreams": streams},
    })
    c = make_client(router)
    run = c.run(RUN_A["id"])

    result = run.streams()  # the design's run.streams() sugar
    assert [s.label for s in result] == ["", "fc1.imu_data"]
    assert result[1].id == "66666666-6666-6666-6666-666666666666"
    assert result[1].channel_count == 2
    assert result[1].created_at.year == 2026
    assert router.bodies[-1]["variables"] == {"runId": RUN_A["id"]}


def test_run_properties_parses() -> None:
    properties = [
        {
            "id": "77777777-7777-7777-7777-777777777777",
            "name": "config.repo.hash",
            "value": "abc123def456",
        },
        {
            "id": "88888888-8888-8888-8888-888888888888",
            "name": "mission",
            "value": "static-fire",
        },
    ]
    router = Router({
        "run(id": lambda body: {"run": RUN_A},
        "runProperties": lambda body: {"runProperties": properties},
    })
    c = make_client(router)
    run = c.run(RUN_A["id"])

    result = run.properties()  # the design's run.properties() sugar
    # Server order (by name) is preserved — the client does not re-sort.
    assert [(p.name, p.value) for p in result] == [
        ("config.repo.hash", "abc123def456"),
        ("mission", "static-fire"),
    ]
    assert result[0].id == "77777777-7777-7777-7777-777777777777"
    assert router.bodies[-1]["variables"] == {"runId": RUN_A["id"]}


def test_run_properties_unknown_run_is_empty_not_error() -> None:
    # The server yields an empty list for an unknown run (not an error);
    # run resolution normally fails earlier — this pins the pass-through.
    router = Router({"runProperties": lambda body: {"runProperties": []}})
    c = make_client(router)
    run = Run(
        client=c,
        id="99999999-9999-9999-9999-999999999999",
        name="ghost",
        created_at=datetime(2026, 12, 1, tzinfo=timezone.utc),
        updated_at=datetime(2026, 12, 1, tzinfo=timezone.utc),
    )
    assert c.run_properties(run) == []


# -- the auth seam (D9) -------------------------------------------------------


def test_auth_provider_attaches_headers_to_every_request() -> None:
    def provider(request: httpx.Request) -> None:
        request.headers["X-Test-Auth"] = "token-123"

    router = Router({"runs(limit": lambda body: {"runs": [RUN_A]}})
    c = make_client(router, auth_provider=provider)

    c.runs()
    c.runs()
    assert len(router.requests) == 2
    for request in router.requests:
        assert request.headers["X-Test-Auth"] == "token-123"


def test_token_attaches_bearer_to_every_request() -> None:
    router = Router({"runs(limit": lambda body: {"runs": [RUN_A]}})
    c = make_client(router, token="tok-123")

    c.runs()
    c.runs()
    assert len(router.requests) == 2
    for request in router.requests:
        assert request.headers["Authorization"] == "Bearer tok-123"


def test_token_falls_back_to_env_and_the_parameter_wins(monkeypatch) -> None:
    monkeypatch.setenv("REDATA_TOKEN", "env-tok")
    router = Router({"runs(limit": lambda body: {"runs": []}})

    c = make_client(router)
    c.runs()
    assert router.requests[-1].headers["Authorization"] == "Bearer env-tok"

    c = make_client(router, token="param-tok")
    c.runs()
    assert router.requests[-1].headers["Authorization"] == "Bearer param-tok"


def test_no_token_attaches_no_authorization_header() -> None:
    router = Router({"runs(limit": lambda body: {"runs": []}})
    c = make_client(router)

    c.runs()
    assert "Authorization" not in router.requests[-1].headers


def test_auth_provider_runs_after_the_token_and_can_override() -> None:
    def provider(request: httpx.Request) -> None:
        request.headers["Authorization"] = "Bearer overridden"

    router = Router({"runs(limit": lambda body: {"runs": []}})
    c = make_client(router, token="tok-123", auth_provider=provider)

    c.runs()
    assert router.requests[-1].headers["Authorization"] == "Bearer overridden"


def test_401_without_a_token_names_the_missing_credential() -> None:
    router = Router({
        "runs(limit": httpx.Response(401, json={"error": "unauthenticated"}),
    })
    c = make_client(router)
    with pytest.raises(AuthenticationError, match=r"\$REDATA_TOKEN"):
        c.runs()


def test_401_with_a_token_names_the_rejection() -> None:
    router = Router({
        "runs(limit": httpx.Response(401, json={"error": "unauthenticated"}),
    })
    c = make_client(router, token="revoked-tok")
    with pytest.raises(AuthenticationError, match="rejected"):
        c.runs()


# -- typed errors -------------------------------------------------------------


def test_graphql_errors_surface_as_api_error() -> None:
    router = Router({
        "runs(limit": httpx.Response(200, json={
            "errors": [{"message": "unknown field"}, {"message": "second"}],
        }),
    })
    c = make_client(router)
    with pytest.raises(ApiError, match="unknown field; second"):
        c.runs()


def test_non_200_is_an_http_error_and_malformed_json_a_connection_error() -> None:
    # A status-bearing answer is RedataHTTPError (design "Error handling"):
    # callers branch on status/body, not on message text.
    router = Router({"runs(limit": httpx.Response(502, text="bad gateway")})
    c = make_client(router)
    with pytest.raises(RedataHTTPError) as excinfo:
        c.runs()
    assert excinfo.value.status == 502
    assert excinfo.value.body == "bad gateway"

    # Unreachable or malformed is still a connection error.
    router2 = Router({"runs(limit": httpx.Response(200, text="<html>not json</html>")})
    c2 = make_client(router2)
    with pytest.raises(RedataConnectionError, match="malformed JSON"):
        c2.runs()


def test_transport_failures_wrap_as_connection_errors() -> None:
    router = Router({"runs(limit": httpx.ConnectError("connection refused")})
    c = make_client(router)
    with pytest.raises(RedataConnectionError, match="cannot reach"):
        c.runs()


# -- construction -------------------------------------------------------------


def test_base_url_from_env_and_fail_loud(monkeypatch) -> None:
    monkeypatch.setenv("REDATA_URL", "http://envserver:18090/")
    c = Client()
    assert c.base_url == "http://envserver:18090"  # trailing slash stripped
    c.close()

    monkeypatch.delenv("REDATA_URL")
    with pytest.raises(RedataError, match="REDATA_URL"):
        Client()


def test_context_manager_closes() -> None:
    router = Router({"runs(limit": lambda body: {"runs": []}})
    with make_client(router) as c:
        assert c.runs() == []
    # After close, further requests fail — the client is spent.
    with pytest.raises(RedataConnectionError):
        c._gql("query { runs { id } }")


def test_run_equality_ignores_client() -> None:
    router = Router({"runs(limit": lambda body: {"runs": [RUN_A]}})
    c1 = make_client(router)
    c2 = make_client(router)
    a = c1.runs()[0]
    b = c2.runs()[0]
    assert a == b  # same run, different clients
    assert isinstance(a, Run)
