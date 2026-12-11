#!/usr/bin/env python3
"""Demo-artifacts seeder for the reData artifacts slice.

Seeds TWO small artifacts on the loaded demo run (pf07-flight-v6 by
default) so the run details Artifacts section shows the section
populated on the morning stack: a report-like text file and a csv (the
mockup's row kinds). Upload goes through the REST multipart endpoint —
the same path the frontend uses — so the seeded rows carry a real
server-computed sha256.

The server sits behind the login wall: export REDATA_TOKEN with an
issued API token (or the dev stack's REDATA_BOOTSTRAP_TOKEN value) —
every request carries it as a bearer credential.

Usage: python3 scripts/seed_demo_artifacts.py [base_url]   (default
http://localhost:8080)

Idempotent: an artifact whose name is already on the run is left alone
(re-running does not stack duplicates).
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
import uuid

BASE = (
    sys.argv[1]
    if len(sys.argv) > 1
    else os.environ.get("REDATA_URL", "http://localhost:8080")
).rstrip("/")

TOKEN = os.environ.get("REDATA_TOKEN", "")
AUTH_HEADERS = {"Authorization": f"Bearer {TOKEN}"} if TOKEN else {}

RUN_NAME = "pf07-flight-v6"

REPORT = """Flight report rev 6 — PF07 Pathfinder SLV
===========================================

Flight profile: pad hold, ignition T+45 s, liftoff T+50 s, MECO T+125 s,
apogee ~44 km at T+3 min, drogue shock near 12 km, impact ~T+9.4 min.

Findings: thrust nominal through MECO; the two structural strain limits
were exceeded at the MECO shock (see the post-flight-v6 review); the
fuel tank warmed past its caution band for the burn tail. No other
anomalies of record.
"""

CSV = """t_plus_s,altitude_m,velocity_m_s,thrust_struct_ue
0,0.0,0.0,-12.4
45,0.0,0.0,842.1
50,1.2,2.4,655.0
125,4102.8,312.6,601.9
180,43987.5,41.2,3.8
564,18.4,-92.7,1.1
"""

ARTIFACTS = [
    ("flight-report-v6.txt", "text/plain", REPORT.encode()),
    ("hitl-window.csv", "text/csv", CSV.encode()),
]


def gql(query, variables=None):
    body = json.dumps({"query": query, "variables": variables or {}}).encode()
    headers = dict(AUTH_HEADERS)
    headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + "/query", data=body, headers=headers)
    try:
        with urllib.request.urlopen(req) as r:
            payload = json.loads(r.read())
    except urllib.error.HTTPError as exc:
        # The wall's 401 (no/expired token) and the server's error answers
        # surface as a message, not a traceback.
        raise SystemExit(f"HTTP {exc.code}: {exc.read().decode()[:200]}") from exc
    if payload.get("errors"):
        messages = "; ".join(e.get("message", str(e)) for e in payload["errors"])
        raise SystemExit(f"GraphQL errors: {messages}")
    return payload["data"]


def upload(run_id: str, filename: str, content_type: str, content: bytes) -> None:
    boundary = f"----redataseed{uuid.uuid4().hex}"
    head = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        f"Content-Type: {content_type}\r\n\r\n"
    ).encode()
    body = head + content + f"\r\n--{boundary}--\r\n".encode()
    headers = dict(AUTH_HEADERS)
    headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    req = urllib.request.Request(
        f"{BASE}/api/v1/artifacts/{run_id}", data=body, headers=headers
    )
    try:
        with urllib.request.urlopen(req) as r:
            row = json.loads(r.read())
    except urllib.error.HTTPError as exc:
        raise SystemExit(
            f"HTTP {exc.code} uploading {filename}: {exc.read().decode()[:200]}"
        ) from exc
    print(
        f"uploaded {filename}: {row['sizeBytes']} bytes, sha256 {row['sha256'][:12]}…"
    )


def main() -> None:
    runs = gql("query { runs(limit: 500) { id name } }")["runs"]
    run = next((r for r in runs if r["name"] == RUN_NAME), None)
    if run is None:
        raise SystemExit(
            f"run {RUN_NAME!r} not found — load the demo run first "
            "(scripts/rocket_telemetry_demo.py)"
        )

    existing = gql(
        "query($runId: ID!) { artifacts(runId: $runId) { id name } }",
        {"runId": run["id"]},
    )["artifacts"]
    taken = {a["name"] for a in existing}

    for filename, content_type, content in ARTIFACTS:
        if filename in taken:
            print(f"artifact {filename!r} already on {RUN_NAME} — leaving it alone")
            continue
        upload(run["id"], filename, content_type, content)

    print(
        f"\nopen {BASE}/run/{run['id']} — the Artifacts section shows the seeds"
    )


if __name__ == "__main__":
    main()
