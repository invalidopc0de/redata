-- +goose Up
-- The board's column 1 listed only running reviews, so 00016 carried a
-- partial index on started_at WHERE status = 'running' for that read.
-- Amendment A4 lists every review, newest first — the only remaining
-- status-blind read is the run-scoped listing, which the
-- (run_id, started_at) index already serves — and the partial index has
-- no reader left. Dropped so the table stops paying to maintain it.
DROP INDEX IF EXISTS redata_reviews_running_idx;

-- +goose Down
-- +goose StatementBegin
CREATE INDEX redata_reviews_running_idx
    ON redata_reviews (started_at)
    WHERE status = 'running';
-- +goose StatementEnd
