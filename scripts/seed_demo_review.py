#!/usr/bin/env python3
"""Demo-review seeder for the reData reviews slice.

Seeds ONE realistic review on the loaded demo run (pf07-flight-v6 by
default) exercising every aggregate path (reviews design D3/D12): an
error-severity fail, a warning-severity fail, an error status, and a
pass — each in its own verification, so the board's column 2 renders the
fail / warning / error / pass aggregate icons and column 3 the checks
behind them. The review stays RUNNING: the board's column 1 shows it the
moment the page opens (and keeps polling while it runs), which is the
morning test-drive's visible artifact.

The server sits behind the login wall: export REDATA_TOKEN with an
issued API token (or the dev stack's REDATA_BOOTSTRAP_TOKEN value) —
every request carries it as a bearer credential.

Usage: python3 scripts/seed_demo_review.py [base_url]   (default
http://localhost:8080)

Idempotent: a review with the seed's name already on the run is left
alone (re-running does not stack duplicates).
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request

BASE = (
    sys.argv[1]
    if len(sys.argv) > 1
    else os.environ.get("REDATA_URL", "http://localhost:8080")
).rstrip("/")

TOKEN = os.environ.get("REDATA_TOKEN", "")
AUTH_HEADERS = {"Authorization": f"Bearer {TOKEN}"} if TOKEN else {}

RUN_NAME = "pf07-flight-v6"
REVIEW_NAME = "post-flight-v6"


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


def main() -> None:
    runs = gql(
        "query { runs(limit: 500) { id name } }",
    )["runs"]
    run = next((r for r in runs if r["name"] == RUN_NAME), None)
    if run is None:
        raise SystemExit(
            f"run {RUN_NAME!r} not found — load the demo run first "
            "(scripts/rocket_telemetry_demo.py)"
        )

    existing = gql(
        "query($runId: ID!) { reviews(runId: $runId) { id name status } }",
        {"runId": run["id"]},
    )["reviews"]
    for review in existing:
        if review["name"] == REVIEW_NAME:
            print(
                f"review {REVIEW_NAME!r} already exists on {RUN_NAME} "
                f"({review['id']}, {review['status']}) — leaving it alone"
            )
            return

    review_id = gql(
        "mutation($input: CreateReviewInput!) { "
        "createReview(input: $input) { id } }",
        {"input": {"runId": run["id"], "name": REVIEW_NAME}},
    )["createReview"]["id"]

    # One verification per aggregate path (D3): the error-severity fail
    # wins its verification's aggregate; the warning-severity fail and the
    # error status aggregate on their own; the pass rounds it out.
    checks = [
        (
            "structural",
            "thrust-in-range",
            "FAIL",
            "ERROR",
            "Peak thrust 950 lbf exceeded the 900 lbf band at T+42 s",
            {"peak_lbf": 950, "band_lbf": [100, 900], "t_plus_s": 42},
        ),
        (
            "propellant",
            "ullage-margin",
            "FAIL",
            "WARNING",
            "Ullage margin 3.1% below the 5% floor at MECO",
            {"margin_pct": 3.1, "floor_pct": 5.0, "phase": "MECO"},
        ),
        (
            "thermal",
            "skin-temp-sensor",
            "ERROR",
            "ERROR",
            "Channel ego.temp not found in the run catalog",
            {"channel": "ego.temp", "reason": "not_registered"},
        ),
        (
            "recovery",
            "chute-deploy",
            "PASS",
            "ERROR",
            "Drogue and main deployed within the deployment window",
            {"drogue_t_plus_s": 212.4, "main_t_plus_s": 218.9},
        ),
    ]
    for verification, check, status, severity, message, details in checks:
        gql(
            "mutation($input: RecordCheckResultInput!) { "
            "recordCheckResult(input: $input) { recordedAt } }",
            {
                "input": {
                    "reviewId": review_id,
                    "verification": verification,
                    "check": check,
                    "status": status,
                    "severity": severity,
                    "message": message,
                    "details": json.dumps(details),
                }
            },
        )
        print(f"recorded {verification}/{check}: {status}/{severity}")

    print(
        f"\nreview {REVIEW_NAME!r} ({review_id}) is running on {RUN_NAME} — "
        f"open {BASE}/reviews?review={review_id}"
    )


if __name__ == "__main__":
    main()
