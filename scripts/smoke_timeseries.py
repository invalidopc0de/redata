#!/usr/bin/env python3
"""Live e2e for the timeseries GraphQL surface (WP3 smoke).

Against the compose stack on :18090: create run -> upload parquet ->
poll ingestJobs -> runChannels -> series downsample assertions ->
plot snapshot round-trip (capture, metadata equality, rename, and the
deleted-run resistance check).
"""
import json
import time
import urllib.request
import uuid
from datetime import datetime

GRAPHQL = "http://localhost:18090/query"
UPLOAD = "http://localhost:18090/api/v1/runs/{}/timeseries"


class GraphQLError(Exception):
    pass


def gql(query, variables=None):
    body = json.dumps({"query": query, "variables": variables}).encode()
    req = urllib.request.Request(GRAPHQL, data=body,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as resp:
        payload = json.load(resp)
    if payload.get("errors"):
        raise GraphQLError(json.dumps(payload["errors"]))
    return payload["data"]


def parse_ts(s):
    """RFC3339 -> aware datetime, so instants compare across timezone
    renderings (the two converters differ: RunChannel renders without UTC
    normalization — pre-existing; PlotSnapshotChannel normalizes)."""
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def upload(run_id, path, chunk_id):
    boundary = uuid.uuid4().hex
    fields = {"timeColumn": "timestamp", "chunkId": chunk_id}
    parts = []
    for name, value in fields.items():
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode())
    with open(path, "rb") as f:
        data = f.read()
    parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"fixture600.parquet\"\r\nContent-Type: application/octet-stream\r\n\r\n".encode())
    parts.append(data)
    parts.append(f"\r\n--{boundary}--\r\n".encode())
    req = urllib.request.Request(UPLOAD.format(run_id), data=b"".join(parts),
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req) as resp:
        return resp.status, json.load(resp)


def main():
    data = gql('mutation { createRun(input: {name: "wp3-series-e2e"}) { id } }')
    run_id = data["createRun"]["id"]
    print(f"run: {run_id}")

    chunk_id = str(uuid.uuid4())
    status, body = upload(run_id, "/tmp/fixture600.parquet", chunk_id)
    print(f"upload: HTTP {status} {body}")
    assert status == 202, status

    # Poll ingestJobs until settled (the same query RunInfo will poll).
    job_query = """query ($runId: ID!) {
      ingestJobs(runId: $runId) { id filename status error channelCount timeColumn sizeBytes }
    }"""
    for _ in range(60):
        jobs = gql(job_query, {"runId": run_id})["ingestJobs"]
        if jobs and jobs[0]["status"] in ("COMPLETE", "FAILED"):
            break
        time.sleep(2)
    else:
        raise SystemExit(f"job never settled: {jobs}")
    job = jobs[0]
    print(f"job: {job}")
    assert job["status"] == "COMPLETE", job
    assert job["channelCount"] == 2, job
    assert job["timeColumn"] == "timestamp", job

    channels = gql("""query ($runId: ID!) {
      runChannels(runId: $runId) { id name unit sourceColumn rowCount tsMin tsMax }
    }""", {"runId": run_id})["runChannels"]
    print(f"channels: {json.dumps(channels, indent=2)}")
    names = {c["name"] for c in channels}
    assert names == {"thrust", "temp"}, names
    by_name = {c["name"]: c for c in channels}
    assert by_name["thrust"]["rowCount"] == 600
    assert by_name["temp"]["tsMin"] is not None and by_name["temp"]["tsMax"] is not None

    # Downsample check: 600s span, 10 buckets -> 60s width.
    # thrust[i] = i, so bucket k (seconds 60k..60k+59) averages 60k + 29.5.
    # temp[i] = 20 + i%10, every bucket holds each residue 6x -> 24.5.
    series_query = """query ($input: SeriesInput!) {
      series(input: $input) { channel { name unit } timestamps values }
    }"""
    inp = {
        "channelIds": [by_name["thrust"]["id"], by_name["temp"]["id"]],
        "from": "2026-01-01T00:00:00Z",
        "to": "2026-01-01T00:10:00Z",
        "buckets": 10,
    }
    series = gql(series_query, {"input": inp})["series"]
    assert len(series) == 2, series
    for s in series:
        name = s["channel"]["name"]
        stamps, values = s["timestamps"], s["values"]
        assert len(stamps) == 10 and len(values) == 10, (name, len(stamps))
        print(f"{name}: values={values}")
        if name == "thrust":
            expected = [60 * k + 29.5 for k in range(10)]
            assert values == expected, (values, expected)
        else:
            assert all(v == 24.5 for v in values), values

    # Gap check: query a range with no data -> all nulls.
    inp2 = dict(inp, **{"from": "2026-06-01T00:00:00Z", "to": "2026-06-01T00:10:00Z"})
    empty = gql(series_query, {"input": inp2})["series"]
    for s in empty:
        assert all(v is None for v in s["values"]), s["channel"]["name"]
    print("gap check: all nulls, OK")

    # Error path through GraphQL: unknown channel id is rejected.
    try:
        gql(series_query, {"input": dict(inp, channelIds=[str(uuid.uuid4())])})
        raise SystemExit("expected channel-not-found error")
    except GraphQLError as e:
        assert "channel not found" in str(e), e
        print("unknown channel rejected, OK")

    # Plot snapshot round-trip (plot-link slice): capture the definition
    # from the fixture channels, read it back, rename it, then delete the
    # run - the definition must survive (the table has no FK by design)
    # while the series query rejects the now-missing channels.
    snap_create = """mutation ($input: PlotSnapshotInput!) {
      createPlotSnapshot(input: $input) {
        code name buckets
        channels { id name unit sourceColumn rowCount tsMin tsMax runId runName }
      }
    }"""
    snap = gql(snap_create, {"input": inp})["createPlotSnapshot"]
    code = snap["code"]
    print(f"snapshot: {code}")
    assert len(code) == 10, code
    assert not set(code) & set("ilo01"), code  # unambiguous alphabet (D8)
    assert snap["name"] is None, snap

    snap_query = """query ($code: String!) {
      plotSnapshot(code: $code) {
        code name createdAt from to buckets
        channels { id name unit sourceColumn rowCount tsMin tsMax runId runName }
      }
    }"""
    got = gql(snap_query, {"code": code})["plotSnapshot"]
    # Metadata equality: the frozen definition mirrors what was captured.
    # Compare parsed instants, not renderings (the CR-1-2 idiom, now
    # spanning the range too): the echo renders the replay boundaries at
    # millisecond precision (".000" on whole seconds) while the input is
    # whole-second RFC3339.
    assert parse_ts(got["from"]) == parse_ts(inp["from"]), got
    assert parse_ts(got["to"]) == parse_ts(inp["to"]), got
    assert got["buckets"] == inp["buckets"], got
    assert len(got["channels"]) == 2, got["channels"]
    by_id = {c["id"]: c for c in got["channels"]}
    for name in ("thrust", "temp"):
        src = by_name[name]
        frozen = by_id[src["id"]]
        assert frozen["name"] == name, frozen
        assert frozen["unit"] == src["unit"], frozen
        assert frozen["sourceColumn"] == src["sourceColumn"], frozen
        assert frozen["rowCount"] == src["rowCount"], frozen
        # Compare parsed instants, not renderings — the two fields come from
        # different converters and can render the same instant differently on
        # a non-UTC stack (review round 1, CR-1-2).
        assert parse_ts(frozen["tsMin"]) == parse_ts(src["tsMin"]), frozen
        assert parse_ts(frozen["tsMax"]) == parse_ts(src["tsMax"]), frozen
        assert frozen["runId"] == run_id, frozen
        assert frozen["runName"] == "wp3-series-e2e", frozen
    print("snapshot metadata equality, OK")

    # Rename: the label is the single mutable field (D7); a null name
    # clears it; an unknown code is a null result, not an error.
    rename = """mutation ($code: String!, $name: String) {
      renamePlotSnapshot(code: $code, name: $name) { code name }
    }"""
    renamed = gql(rename, {"code": code, "name": "smoke snapshot"})["renamePlotSnapshot"]
    assert renamed["name"] == "smoke snapshot", renamed
    cleared = gql(rename, {"code": code, "name": None})["renamePlotSnapshot"]
    assert cleared["name"] is None, cleared
    assert gql(snap_query, {"code": "nosuchcod"})["plotSnapshot"] is None
    print("snapshot rename + unknown-code null, OK")

    # Deletion resistance (the no-FK guarantee): the run goes away, the
    # citation stays, and the series query fails loudly on the missing ids.
    deleted = gql('mutation ($id: ID!) { deleteRun(id: $id) }', {"id": run_id})
    assert deleted["deleteRun"] is True, deleted
    after = gql(snap_query, {"code": code})["plotSnapshot"]
    assert after is not None and len(after["channels"]) == 2, after
    try:
        gql(series_query, {"input": inp})
        raise SystemExit("expected series rejection after run deletion")
    except GraphQLError as e:
        assert "channel not found" in str(e), e
    print("snapshot survives run deletion; series rejects missing channels, OK")

    print("ALL E2E CHECKS PASSED")


if __name__ == "__main__":
    main()
