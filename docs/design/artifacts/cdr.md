# Artifacts — CDR packet

Verdict HELD as of 2026-12-12.

## The commit chain

| commit | scope |
|--------|-------|
| `6fda7a0` | server: migration, object-store path, REST upload/download, GraphQL list, gating, cap + integrity |
| `ef01580` | frontend: the run-details Artifacts section, upload progress + cancel, drag-drop, seeds |

Gates at landing: go 10 packages, tsc, unit 517/517, lint at baseline,
client pytest unchanged at 105/105, full e2e **102/102, 0 skipped**,
independently re-run by the orchestrator. Register: `review.md`.

## For the verdict

1. The slice verdict itself.
2. The delegated decisions stand unless vetoed: the bucket and key
   naming (`redata-artifacts`, `artifacts/<uuid>/file`), the two-halves
   cap enforcement (Content-Length plus a streaming guard, default
   512 MB), XHR as the progress transport (fetch cannot read upload
   progress), REST delete with bytes-first semantics, and the
   `resolveArtifactRole` seam the RBAC slice swaps.
3. On pass, REQ-artifact.* statuses flip as the ledger says.

## Held for later slices

- Content preview and inline video.
- Multipart resumable uploads (gigabyte files).
- Content-addressed dedup.
- Taxonomy or tagging of artifacts.
- Artifact links from review checks (evidence attachments).
