-- +goose Up
-- reData metadata schema, owned by the server (embedded migrations).
-- Trino's Iceberg JDBC-catalog tables live in the k8s initdb ConfigMap;
-- they are infrastructure, not application schema.

-- +goose StatementBegin
CREATE TABLE redata_systems (
    system_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name      varchar(255) NOT NULL UNIQUE
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE redata_runs (
    run_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       varchar(255) NOT NULL,
    system_id  uuid REFERENCES redata_systems(system_id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX redata_runs_created_at_idx ON redata_runs (created_at DESC);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TABLE redata_run_properties (
    property_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id      uuid NOT NULL REFERENCES redata_runs(run_id) ON DELETE CASCADE,
    name        varchar(255) NOT NULL,
    value       text NOT NULL,
    UNIQUE (run_id, name)
);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS redata_run_properties;
-- +goose StatementEnd

-- +goose StatementBegin
DROP TABLE IF EXISTS redata_runs;
-- +goose StatementEnd

-- +goose StatementBegin
DROP TABLE IF EXISTS redata_systems;
-- +goose StatementEnd
