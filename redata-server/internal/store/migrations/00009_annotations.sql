-- +goose Up
-- Annotations (REQ-ann.model, annotations design D1): run-scoped tags — a
-- name, an anchor (start at the storage time precision + optional end: a
-- span when the end is set, a point when it is not), an optional channel
-- association, and ordered free-form key/value metadata. Server-persisted
-- and shared across viewers (no auth model — REQ-security.no-auth).
--
-- The channel link is SET NULL on channel delete: a deleted channel leaves
-- its tags run-level rather than destroying them (a tag about a retired
-- channel is still history). Run delete cascades — a tag without its run
-- anchors to nothing.
--
-- Metadata is a JSONB ARRAY of {k, v} objects: JSONB arrays preserve
-- insertion order, which is the requirement's "ordered"; a JSONB object
-- would not. No uniqueness beyond the id: two tags may share a name or a
-- timestamp (a span and a point at the same instant are different
-- objects). The (run_id, t_start) index serves the list query (ordered by
-- start, then name) and the range rendering.

-- +goose StatementBegin
CREATE TABLE redata_annotations (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id     uuid NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    channel_id uuid REFERENCES redata_ts_channels(channel_id) ON DELETE SET NULL,
    t_start    timestamptz NOT NULL,
    t_end      timestamptz,
    name       text NOT NULL CHECK (name <> ''),
    metadata   jsonb NOT NULL DEFAULT '[]',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX redata_annotations_run_start_idx
    ON redata_annotations (run_id, t_start);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS redata_annotations;
-- +goose StatementEnd
