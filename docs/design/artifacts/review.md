# Artifacts — review register

## Implementation (2026-12-12): `6fda7a0` (server) + `ef01580` (frontend)

- **Gates:** go build/vet/test (10 packages); tsc; unit **517/517**
  (511 + 6 section tests); lint at the 2-warning baseline; full e2e
  **102/102, 0 skipped** (96 + 6 artifact pins) on the docker-rebuilt
  stack, independently re-run by the orchestrator at landing.
- **Storage:** a bucket of its own — `s3.artifacts_bucket` (env
  `REDATA_S3_ARTIFACTS_BUCKET`, default `redata-artifacts`) — created by
  the same idempotent EnsureBuckets the telemetry path uses; object key
  `artifacts/<uuid>/file` (fixed leaf, mirroring UploadKey's
  `uploads/<id>/data.parquet`); the original filename rides the row and
  the download's content-disposition (ASCII fallback + RFC 5987 UTF-8).
- **Delete rides REST** (`DELETE /api/v1/artifacts/{id}`) — the design
  left the surface open; bytes go first (missing object = success), then
  the row. Uploader-or-admin gate.
- **Cap enforcement (D4/D5):** `REDATA_ARTIFACT_MAX_BYTES`, default
  512 MB, in two halves: a Content-Length check that refuses before the
  body is touched, plus a hashingWriter streaming guard during the
  multipart copy for chunked clients with no Content-Length — both 413
  with the reason verbatim. The same writer hashes sha256 server-side.
  The row is written only after the bytes stage: a row never exists
  without bytes.
- **Progress/cancel transport:** XMLHttpRequest — fetch cannot read
  upload progress in the browser (`xhr.upload.onprogress`); Cancel calls
  `xhr.abort()`, the server's multipart read fails mid-body and no row
  is ever written. Refusals surface in the in-flight row's error state
  (role=alert); the drop zone is a labelled region and the keyboard path
  is the Upload button + file input, so the drop zone is an affordance,
  never the only door. The uploader column resolves the stored subject
  to email via the users query.
- **Gating:** both gates resolve through `resolveArtifactRole` — the
  single named seam over the store's ResolveRole (the resolveScope
  order) — so the RBAC redesign swaps one function (recorded in the
  commit body, as the dispatch asked).
- **Seeds:** `scripts/seed_demo_artifacts.py` uploads
  `flight-report-v6.txt` and `hitl-window.csv` to pf07-flight-v6 through
  the REST endpoint (idempotent by name); both verified on the morning
  stack, the section matching the mockup's anatomy.

### What resisted

- The over-cap e2e pin: Playwright cannot fake a declared
  Content-Length, so it is a raw `node:http` request with a 600 MB
  declared length and an empty body; the streaming half is pinned in a
  Go unit test (ContentLength = -1).
- gqlgen's generated model names (Sha256, Int64 → int) forced a
  converter fix after first generation.
- Go's `http.Part.Header` is a field, not a method.
- The e2e copilot session needed a browser-login → context.request
  helper (no request-side login helper existed).

Orchestrator independent re-runs at record time: fast gates 517/517,
tsc, lint at baseline, go build/vet clean; full e2e independently re-run
at record time: 102/102 passed.
