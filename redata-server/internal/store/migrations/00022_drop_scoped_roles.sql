-- +goose Up
-- The scoped-role drop (design.md: "Migration"): the group- and
-- system-scoped role rows have no tag to hang on at migration time. The
-- delegated decision (veto-able): safe drop with a loud warning list —
-- every removed row is printed here as the migration runs, and the
-- untagged admin-only rule covers the gap until the grants are re-made
-- deliberately. The instance-scoped admin rows stay: they are the
-- first-admin seeding's rows, and the v5 model keeps the instance-admin
-- bootstrap as shipped.

-- +goose StatementBegin
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT subject, role, scope_type, scope_id
        FROM redata_auth_roles
        WHERE scope_type IN ('group', 'system')
        ORDER BY scope_type, scope_id, subject
    LOOP
        RAISE WARNING 'rbac migration: dropping scoped role row — role % subject % scope % scope_id %',
            r.role, r.subject, r.scope_type, r.scope_id;
    END LOOP;
    DELETE FROM redata_auth_roles WHERE scope_type IN ('group', 'system');
END $$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
-- The dropped rows are gone; a down migration cannot restore them. The
-- table keeps its shape (the instance rows stay) — this is a no-op.
SELECT 1;
-- +goose StatementEnd
