-- +goose Up
-- Authorship for the tag-management amendment (auth design: "Roles"): the
-- design amends REQ-ann.manage's "any user manages any tag" to
-- author-or-admin, so the author lives on the row. Tags created before
-- RBAC carry NULL — no author exists for them, and only admins manage
-- those (the first-admin seeding covers the dev stack). ON DELETE SET
-- NULL: deleting a user must not take their tags with them — the tags are
-- run data; authorship is metadata about who may manage them.
ALTER TABLE redata_annotations
    ADD COLUMN created_by text REFERENCES redata_auth_users(subject) ON DELETE SET NULL;

-- +goose Down
ALTER TABLE redata_annotations DROP COLUMN created_by;
