-- +goose Up
-- Artifacts (artifacts design D1): raw files kept with a run. The bytes
-- live in the object store (SeaweedFS, the telemetry ingest path); this
-- row is the metadata, written server-side in the same request as the
-- upload so a row never exists without bytes. The storage key is the
-- object-store pointer (bucket + key); the original filename rides the
-- row for the download's content-disposition. sha256 is computed
-- server-side during the upload (D4): a corrupt re-download is
-- detectable, and identical names are distinct rows (no dedup).
-- uploaded_by is the uploader's IdP subject (the delete gate compares
-- it; the UI resolves it to a name through the users query).
--
-- Run delete cascades: an artifact without its run anchors to nothing.

-- +goose StatementBegin
CREATE TABLE redata_artifacts (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id       uuid NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    name         text NOT NULL CHECK (name <> ''),
    size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
    sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    content_type text,
    uploaded_by  text NOT NULL,
    uploaded_at  timestamptz NOT NULL DEFAULT now(),
    storage_key  text NOT NULL CHECK (storage_key <> '')
);
-- +goose StatementEnd

-- The section lists a run's artifacts newest first (the mockup's row
-- order): the index carries that read while the table grows.
-- +goose StatementBegin
CREATE INDEX redata_artifacts_run_uploaded_idx
    ON redata_artifacts (run_id, uploaded_at DESC);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS redata_artifacts;
-- +goose StatementEnd
