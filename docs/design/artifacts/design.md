# Artifacts — design (PDR form, drafted 2026-12-12)

Mark approved mockup v1 (`mockups/v1.html`) and asked for the
implementation; the spec follows his approved rhythm — mockup as the
look, decisions recorded here, verdict held in the slice's PDR when
it earns one.

## What the mockup fixes

An **Artifacts** section in the run details pane after Telemetry:
rows carry name, size, upload stamp, uploader, and a download action;
an in-flight upload shows progress and a cancel; drag-drop sits
beside the Upload button. Raw files only — REQ-artifact.manage's
"to start, just allow raw files" — no taxonomy, no preview in v1.

## Decisions (delegated, veto-able)

**D1 — bytes live in the object store, metadata in Postgres.**
SeaweedFS is already in the stack for telemetry blobs; artifacts take
the same path. `redata_artifacts` (id, run_id, name, size_bytes,
sha256, content_type nullable, uploaded_by, uploaded_at, storage_key)
holds the metadata; the object store holds the bytes. Postgres bytea
is rejected: it turns the metadata store into a blob store and drags
every backup and migration through gigabytes.

**D2 — upload is a REST multipart endpoint, list is GraphQL.**
Binary upload does not belong in the GraphQL body (the timeseries
upload already set the REST precedent); `POST /artifacts/{runId}`
takes one multipart file and writes the metadata row server-side in
the same request, so a row never exists without bytes.
`artifacts(runId:)` is the GraphQL list query. The python client's
artifact methods are a fast-follow behind that contract (the tags
precedent).

**D3 — gating follows the role matrix.** Download: any authenticated
user (reads are open past the wall). Upload: editor-or-admin on the
run's system — an artifact is a write to the run, and the matrix says
writes are system-scoped. Delete: uploader-or-admin, the
author-or-admin idiom the annotations amendment set.

**D4 — cap and integrity.** Per-file cap configurable via env,
default 512 MB (the mockup's 148 MB video passes; a gigabyte wants
multipart, which is v2 territory and recorded as deferred). sha256
computed server-side during the upload and stored; a corrupt re-download
is detectable, and identical names are allowed (no dedup by content —
two uploads of the same file are two rows; recorded).

**D5 — the cap rejection is loud and early.** Over-cap requests are
refused before buffering the body (Content-Length check plus a
streaming guard), with the server's reason surfaced verbatim in the
upload row's error state.

**D6 — no preview in v1.** Raw files only, per the requirement's own
words; an inline player for video is the obvious v2 if it earns its
keep.

**D7 — the section is the mockup's.** Placement after Telemetry, row
shape, progress + cancel, drag-drop affordance, empty state ("No
artifacts yet — upload reports, videos, or test data to keep them with
the run"). The section header carries the file count and total size.

**D8 — behind the wall**, like everything else.

## Deferred / held for later

- Multipart resumable uploads (gigabyte files).
- Content preview and inline video.
- Content-addressed dedup.
- Artifact links from review checks (evidence attachments) — the
  reviews board's details block is the natural anchor when it earns it.
- Taxonomy or tagging of artifacts.

## Commit sequence

1. Migration + object-store path + REST upload/download + GraphQL list
   + gating (D3) + e2e round-trip pins.
2. Frontend Artifacts section (mockup's shape) + upload progress/cancel
   + drag-drop + a11y + e2e pins + axe.
3. Docs, REQ status, PDR packet for the verdict.
