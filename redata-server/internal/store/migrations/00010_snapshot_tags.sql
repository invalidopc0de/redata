-- +goose Up
-- Snapshot tag embed (REQ-ann.snapshot, annotations design D3): a capture
-- copies the run's tags AS OF CAPTURE TIME into this column, beside the
-- frozen catalog rows. The embedded set is ALL the run's tags, not only
-- those anchored inside the captured range (the orchestrator decision on
-- the PDR's first question): the freeze precedent is catalog labels,
-- which freeze the whole catalog rather than the plotted subset, and a
-- replay that zooms out should still see the run's history.
--
-- The payload is a JSONB array of the tag shapes the GraphQL Annotation
-- type carries (camelCase keys, the same time renderings), so replay seeds
-- the frozen set without a second wire dialect. Old snapshots carry the
-- default '[]': historically accurate (tags did not exist then) and
-- migration-safe with no backfill. Re-capture branches with the tags
-- current at that capture — snapshots are immutable, so a new capture is
-- a new row.

-- +goose StatementBegin
ALTER TABLE redata_plot_snapshots
    ADD COLUMN tags jsonb NOT NULL DEFAULT '[]';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE redata_plot_snapshots DROP COLUMN IF EXISTS tags;
-- +goose StatementEnd
