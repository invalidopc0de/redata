-- +goose Up
-- The zoom window rides alongside the queried range (design D7's zoom
-- refinement, 2026-12-06): from/to stay the QUERIED range while the visible
-- zoom window is stored here — nullable, because a capture taken unzoomed
-- has no window. Additive, so databases that already applied 00003 (the dev
-- volumes) gain the columns without a replay.

-- +goose StatementBegin
ALTER TABLE redata_plot_snapshots
    ADD COLUMN zoom_from timestamptz,
    ADD COLUMN zoom_to   timestamptz;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE redata_plot_snapshots
    DROP COLUMN IF EXISTS zoom_from,
    DROP COLUMN IF EXISTS zoom_to;
-- +goose StatementEnd
