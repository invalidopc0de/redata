-- +goose Up
-- Channel stats (timestamp-precision slice, design D7-D9): the sampled
-- distribution and rate estimates a plot's gap rule and rate display
-- consume, computed lazily on first read and cached here. The cache key is
-- (stats_row_count, stats_ts_max) — the channel's row count and max
-- timestamp at compute time; a read whose current row_count/ts_max differ
-- re-triggers the computation. All estimate columns are nullable: null
-- means "not computed" or "unsupported" (a single-sample channel has no
-- deltas; a continuous channel has no quantization step), never a guess.

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD COLUMN sample_rate_hz double precision;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD COLUMN delta_mean_ns double precision;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD COLUMN delta_stddev_ns double precision;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD COLUMN quantization_step double precision;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD COLUMN stats_row_count bigint;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD COLUMN stats_ts_max timestamptz;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels ADD COLUMN stats_computed_at timestamptz;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS stats_computed_at;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS stats_ts_max;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS stats_row_count;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS quantization_step;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS delta_stddev_ns;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS delta_mean_ns;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS sample_rate_hz;
-- +goose StatementEnd
