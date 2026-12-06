-- +goose Up
-- Plot snapshots: the frozen plot *definition* behind shareable citations
-- (plot-link slice). Metadata only: the series data is re-queried from the
-- lakehouse when a snapshot is opened, so Postgres stays the metadata store.
-- Deliberately NO foreign keys to runs/channels: deleting a run must not
-- silently erase the citation (a deleted source fails loudly at open
-- instead). First JSONB column in the schema — justified because nothing
-- queries inside the payload; it is a frozen catalog snapshot.

-- +goose StatementBegin
CREATE TABLE redata_plot_snapshots (
    code        varchar(16) PRIMARY KEY,   -- short link code (design D8)
    name        varchar(255),              -- editable label; the ONLY mutable field (D7)
    created_at  timestamptz NOT NULL DEFAULT now(),
    range_from  timestamptz NOT NULL,
    range_to    timestamptz NOT NULL,
    buckets     integer NOT NULL,
    channels    jsonb NOT NULL             -- frozen [{id,name,unit,sourceColumn,rowCount,tsMin,tsMax,runId,runName}]
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE INDEX redata_plot_snapshots_created_idx ON redata_plot_snapshots (created_at DESC);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS redata_plot_snapshots;
-- +goose StatementEnd
