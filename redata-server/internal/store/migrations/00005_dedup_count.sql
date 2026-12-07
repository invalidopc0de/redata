-- +goose Up
-- Message-dedup observability (python-client slice, design D15): the number
-- of rows a MERGE dedup load discarded (staged rows minus inserted rows).
-- NULL for jobs that never took the dedup path (a file without msg_id —
-- plain INSERT, nothing to dedup); 0 means the path ran and discarded
-- nothing.

-- +goose StatementBegin
ALTER TABLE redata_ts_ingests ADD COLUMN deduplicated_rows bigint;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE redata_ts_ingests DROP COLUMN deduplicated_rows;
-- +goose StatementEnd
