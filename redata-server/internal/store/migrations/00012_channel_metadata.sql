-- +goose Up
-- Per-channel metadata (channel-types round-2 follow-up): the enum label
-- map moves off the run's properties onto the CHANNEL — the code-to-label
-- encoding belongs to the source system, and the source system belongs
-- to the channel, not the run. The run-property mechanism stays for
-- genuinely run-level values (the demo's config_hash remains one).
--
-- The Parquet format carries no per-column schema metadata (a
-- SchemaElement has no key-value field), so the ingest contract declares
-- the map at file level: a reData-namespaced key whose value is a JSON
-- object mapping each channel's source column to its metadata object;
-- discovery distributes it by column (internal/ingest). jsonb NOT NULL
-- DEFAULT '{}' so an undeclared channel reads as an empty object, never
-- null.
--
-- The first (and only) declared key today is "enum_map" — the code-to-
-- label map ({"0": "PAD_HOLD", ...}), the convention the demo run's
-- state word carried as a run property until this move.

-- +goose StatementBegin
ALTER TABLE redata_ts_channels
    ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}';
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS metadata;
-- +goose StatementEnd
