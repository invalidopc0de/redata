-- +goose Up
-- Timeseries metadata: telemetry channels (the tree/browse catalog) and
-- ingest jobs (one uploaded Parquet file through the pipeline). The sample
-- data itself lives in Iceberg on S3 (Trino-managed; see deploy/trino) —
-- only metadata is stored here. Column types follow the slice-1 convention
-- (varchar(255) for names, text for free-form values).

-- +goose StatementBegin
CREATE TABLE redata_ts_channels (
    channel_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id         uuid NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    name           varchar(255) NOT NULL,
    unit           varchar(255),
    source_column  varchar(255) NOT NULL,
    iceberg_column varchar(255) NOT NULL,
    row_count      bigint,
    ts_min         timestamptz,
    ts_max         timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, name)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX redata_ts_channels_run_idx ON redata_ts_channels (run_id);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE redata_ts_ingests (
    ingest_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id         uuid NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    filename       varchar(255) NOT NULL,
    size_bytes     bigint NOT NULL,
    status         varchar(16) NOT NULL,
    error          text,
    channel_count  integer,
    time_column    varchar(255),
    chunk_id       uuid UNIQUE,
    session_id     uuid,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX redata_ts_ingests_run_idx ON redata_ts_ingests (run_id, created_at DESC);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS redata_ts_ingests;
-- +goose StatementEnd

-- +goose StatementBegin
DROP TABLE IF EXISTS redata_ts_channels;
-- +goose StatementEnd
