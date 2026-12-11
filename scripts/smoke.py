#!/usr/bin/env python3
"""End-to-end smoke test against a running reData instance.

Exercises the full GraphQL surface (happy paths, property upsert, cascade
deletes, error messages, limit clamping) plus static serving and the SPA
fallback. Standard library only; exits non-zero if any check fails.

Usage: python3 scripts/smoke.py [base_url]   (default http://localhost:8080)

The server sits behind the login wall: export REDATA_TOKEN with an
issued API token (or the dev stack's REDATA_BOOTSTRAP_TOKEN value) —
every request carries it as a bearer credential.
"""
import json
import os
import sys
import urllib.request
import uuid

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:18080"

TOKEN = os.environ.get("REDATA_TOKEN", "")
AUTH_HEADERS = {"Authorization": f"Bearer {TOKEN}"} if TOKEN else {}


def gql(query, variables=None):
    body = json.dumps({"query": query, "variables": variables or {}}).encode()
    headers = dict(AUTH_HEADERS)
    headers["Content-Type"] = "application/json"
    req = urllib.request.Request(
        BASE + "/query", data=body, headers=headers)
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())


failures = []


def check(name, cond, detail=""):
    print(f"{'PASS' if cond else 'FAIL'}: {name}" + ("" if cond else f" — {detail}"))
    if not cond:
        failures.append(name)


def errtext(r):
    return json.dumps(r.get("errors", []))


def get(path):
    req = urllib.request.Request(BASE + path, headers=AUTH_HEADERS)
    with urllib.request.urlopen(req) as r:
        return r.status, r.headers.get("Content-Type", ""), r.read().decode("utf-8", "replace")


# --- static serving -------------------------------------------------------
status, ctype, _ = get("/playground")
check("playground serves HTML", status == 200 and "html" in ctype.lower(), f"{status} {ctype}")

status, ctype, root = get("/")
check("/ serves an HTML entry point", status == 200 and "<html" in root.lower(), f"{status} {ctype}")

status, _, deep = get("/run/smoke-deep-link")
check("deep link falls back to the entry point (SPA)", status == 200 and deep == root, f"{status}")

# --- happy path -----------------------------------------------------------
SYS_NAME = f"Zephyr smoke stand {uuid.uuid4().hex[:8]}"
r = gql("mutation($name: String!) { createSystem(input: {name: $name}) { id name } }",
        {"name": SYS_NAME})
check("createSystem", r.get("data") and r["data"]["createSystem"]["name"] == SYS_NAME, str(r))
sysid = r["data"]["createSystem"]["id"]

r = gql("mutation($input: NewRun!) { createRun(input: $input) { id name system { name } createdAt updatedAt } }",
        {"input": {"name": "hot fire #7", "systemId": sysid}})
run = r["data"]["createRun"]
check("createRun with system", run["name"] == "hot fire #7" and run["system"]["name"] == SYS_NAME, str(r))
check("timestamps RFC3339", "T" in run["createdAt"] and "T" in run["updatedAt"], str(run))
runid = run["id"]

r = gql("mutation($input: NewRunProperty!) { setRunProperty(input: $input) { id name value } }",
        {"input": {"runId": runid, "name": "thrust", "value": "10k"}})
pid1 = r["data"]["setRunProperty"]["id"]
r = gql("mutation($input: NewRunProperty!) { setRunProperty(input: $input) { id name value } }",
        {"input": {"runId": runid, "name": "thrust", "value": "12k lbf"}})
p2 = r["data"]["setRunProperty"]
check("setRunProperty upserts on (run,name)", p2["id"] == pid1 and p2["value"] == "12k lbf", str(r))

r = gql("query($id: ID!) { run(id: $id) { id name system { name } properties { name value } } }", {"id": runid})
run = r["data"]["run"]
check("run detail with system + properties",
      run["properties"] == [{"name": "thrust", "value": "12k lbf"}]
      and run["system"]["name"] == SYS_NAME, str(r))

r = gql("query($limit: Int, $offset: Int) { runs(limit: $limit, offset: $offset) { id name } }", {"limit": 10})
check("runs list", any(x["id"] == runid for x in r["data"]["runs"]), str(r))

r = gql("mutation($input: UpdateRun!) { updateRun(input: $input) { id name } }",
        {"input": {"id": runid, "name": "hot fire #7 (rerun)"}})
check("updateRun", r["data"]["updateRun"]["name"] == "hot fire #7 (rerun)", str(r))

r = gql("query($runId: ID!) { runProperties(runId: $runId) { id name value } }", {"runId": runid})
props = r["data"]["runProperties"]
check("runProperties", len(props) == 1 and props[0]["name"] == "thrust", str(r))

r = gql("mutation($input: UpdateRunProperty!) { updateRunProperty(input: $input) { id value } }",
        {"input": {"id": props[0]["id"], "value": "13k lbf"}})
check("updateRunProperty", r["data"]["updateRunProperty"]["value"] == "13k lbf", str(r))

r = gql("mutation($id: ID!) { deleteRunProperty(id: $id) }", {"id": props[0]["id"]})
check("deleteRunProperty", r["data"]["deleteRunProperty"] is True, str(r))

r = gql("mutation($id: ID!) { deleteRun(id: $id) }", {"id": runid})
check("deleteRun", r["data"]["deleteRun"] is True, str(r))

r = gql("query($id: ID!) { run(id: $id) { id } }", {"id": runid})
check("run(id) null after delete", r["data"]["run"] is None, str(r))

r = gql("query($runId: ID!) { runProperties(runId: $runId) { id } }", {"runId": runid})
check("properties cascade-deleted with run", r["data"]["runProperties"] == [], str(r))

r = gql("{ systems { id name } }")
check("systems list", any(s["name"] == SYS_NAME for s in r["data"]["systems"]), str(r))

# --- error paths ----------------------------------------------------------
r = gql("query($id: ID!) { run(id: $id) { id } }", {"id": "banana"})
check("invalid UUID rejected", "must be a UUID" in errtext(r), str(r))

r = gql("mutation($input: UpdateRun!) { updateRun(input: $input) { id } }",
        {"input": {"id": "00000000-0000-0000-0000-000000000000", "name": "x"}})
check("updateRun missing -> 'run not found'", "run not found" in errtext(r), str(r))

r = gql('mutation { createRun(input: {name: "  "}) { id } }')
check("empty run name rejected", "must not be empty" in errtext(r), str(r))

r = gql("mutation($input: NewRun!) { createRun(input: $input) { id } }",
        {"input": {"name": "orphan", "systemId": "00000000-0000-0000-0000-000000000001"}})
check("unknown system -> 'system not found'", "system not found" in errtext(r), str(r))

r = gql("mutation($input: NewRunProperty!) { setRunProperty(input: $input) { id } }",
        {"input": {"runId": "00000000-0000-0000-0000-000000000002", "name": "k", "value": "v"}})
check("property on unknown run -> 'run not found'", "run not found" in errtext(r), str(r))

r = gql("mutation($name: String!) { createSystem(input: {name: $name}) { id } }",
        {"name": SYS_NAME})
check("duplicate system -> 'already exists'", "already exists" in errtext(r), str(r))

r = gql("query($limit: Int) { runs(limit: $limit) { id } }", {"limit": 10000})
check("oversized limit clamped (no error)", "errors" not in r, str(r))

print()
if failures:
    print(f"{len(failures)} FAILURES: {failures}")
    sys.exit(1)
print("All smoke checks passed.")
