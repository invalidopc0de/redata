-- +goose Up
-- SystemGroups (run-browser D1): recursive grouping nodes over systems —
-- a location, a type ("Launch Sites"), etc. — giving 50+ systems a browse
-- structure. Membership is one-to-many: a system belongs to at most one
-- group (redata_systems.group_id); runs stay attached to systems, never to
-- groups, so group views are rollups over the subtree's systems. The tree
-- ships EMPTY: the real topology is deploy data (a seed migration per
-- deployment or manual SQL), never hardcoded here. A NULL parent is the
-- implicit root; the backfill for existing systems is that same NULL.
--
-- Per-parent name uniqueness: UNIQUE (parent_id, name) does NOT cover
-- roots — Postgres treats NULLs as distinct in unique constraints, so
-- duplicate root names would slip through. The partial unique index on
-- root names closes that hole.

-- +goose StatementBegin
CREATE TABLE redata_system_groups (
    group_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_id  uuid REFERENCES redata_system_groups(group_id),
    name       varchar(255) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (parent_id, name)
);
-- +goose StatementEnd

-- +goose StatementBegin
CREATE UNIQUE INDEX redata_system_groups_root_name_uidx
    ON redata_system_groups (name)
    WHERE parent_id IS NULL;
-- +goose StatementEnd

-- +goose StatementBegin
ALTER TABLE redata_systems
    ADD COLUMN group_id uuid REFERENCES redata_system_groups(group_id)
    ON DELETE SET NULL;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE redata_systems DROP COLUMN IF EXISTS group_id;
-- +goose StatementEnd

-- +goose StatementBegin
DROP TABLE IF EXISTS redata_system_groups;
-- +goose StatementEnd
