-- +goose Up
-- Stream hierarchy (stream-hierarchy slice, design D1/D3/D5): a run's
-- logical data streams, and the channel catalog's stream / qualified-name
-- identity. A stream's label IS the dedup stream_id value; '' is the
-- implicit run-wide stream that plain uploads land in. A channel's identity
-- is its qualified name (<stream label>.<within-stream name>, e.g.
-- fc1.gps1.altitude), unique per run; the Iceberg column is the sanitized
-- qualified name. The per-run channel-name uniqueness is replaced by
-- per-run qualified-name uniqueness so two streams may each carry an
-- "altitude" channel.

-- +goose StatementBegin
CREATE TABLE redata_streams (
    stream_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id     uuid NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    label      varchar(255) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, label)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX redata_streams_run_idx ON redata_streams (run_id);
-- +goose StatementEnd

-- Channel stream + identity columns. Added nullable, backfilled, then
-- tightened to NOT NULL below.
-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD COLUMN stream_id uuid REFERENCES redata_streams(stream_id);
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD COLUMN qualified_name varchar(255);
-- +goose StatementEnd

-- Backfill: every run that has channels gets its implicit stream (''), and
-- its channels land there with qualified_name = name. The implicit stream
-- contributes no prefix, and the old per-run name uniqueness already made
-- the names distinct within each run.
-- +goose StatementBegin
INSERT INTO redata_streams (run_id, label)
SELECT DISTINCT run_id, ''
FROM redata_ts_channels
ON CONFLICT (run_id, label) DO NOTHING;
-- +goose StatementEnd

-- +goose StatementBegin
UPDATE redata_ts_channels c
SET stream_id = s.stream_id,
    qualified_name = c.name
FROM redata_streams s
WHERE s.run_id = c.run_id
  AND s.label = ''
  AND c.stream_id IS NULL;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ALTER COLUMN stream_id SET NOT NULL;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ALTER COLUMN qualified_name SET NOT NULL;
-- +goose StatementEnd

-- Replace per-run name uniqueness with per-run qualified-name uniqueness.
-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP CONSTRAINT redata_ts_channels_run_id_name_key;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD CONSTRAINT redata_ts_channels_run_id_qualified_name_key UNIQUE (run_id, qualified_name);
-- +goose StatementEnd

-- Index for the tree's grouped load (a run's channels by stream).
-- +goose StatementBegin
CREATE INDEX redata_ts_channels_run_stream_idx ON redata_ts_channels (run_id, stream_id);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS redata_ts_channels_run_stream_idx;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP CONSTRAINT IF EXISTS redata_ts_channels_run_id_qualified_name_key;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS stream_id;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS qualified_name;
-- +goose StatementEnd

-- +goose StatementBegin
DROP TABLE IF EXISTS redata_streams;
-- +goose StatementEnd

-- Restore the old per-run name uniqueness. NOTE: this fails when two
-- streams of one run carry the same channel name (legal under the new
-- model) — rolling back to per-run name uniqueness is not always valid
-- once streams exist; that is expected, not a migration bug.
-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD CONSTRAINT redata_ts_channels_run_id_name_key UNIQUE (run_id, name);
-- +goose StatementEnd
