-- +goose Up
-- Channel value types (channel-types proposal, Option 2): the catalog
-- records the Iceberg/Trino column type each channel was registered with
-- — the fact Iceberg already holds and registration used to discard
-- (ChannelSpec.SQLType computed for the DDL, then dropped). Nullable:
-- NULL means "not recorded" (legacy channels registered before this
-- column), and readers fall back to float formatting — the graceful
-- degradation the proposal names. The coarse display kind (int / float /
-- decimal / bool / enum) is derived read-side; the catalog stays honest
-- about what Iceberg holds.
--
-- No run table is touched: the storage is already typed per channel; this
-- column only stops the information loss at catalog registration.

-- +goose StatementBegin
ALTER TABLE redata_ts_channels
    ADD COLUMN value_type varchar(32);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE redata_ts_channels DROP COLUMN IF EXISTS value_type;
-- +goose StatementEnd
