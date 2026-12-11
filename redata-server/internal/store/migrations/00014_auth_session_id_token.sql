-- +goose Up
-- The session row carries the ID token issued at login (auth design:
-- logout completion). RP-initiated logout needs it: Keycloak's end_session
-- endpoint shows a confirmation screen unless the request carries a valid
-- id_token_hint (verified by signature — its expiry is irrelevant), and
-- the browser's SSO cookie alone is not enough to skip it. The token is
-- not an auth credential — the wall never accepts it — so storing it
-- beside the session hash adds no usable secret to a stolen dump: the
-- worst an attacker could do with it is force a logout the user could
-- perform themselves.
--
-- Nullable: sessions created before this column exist simply have no
-- hint (logout then falls back to client_id alone).

-- +goose StatementBegin
ALTER TABLE redata_auth_sessions ADD COLUMN id_token text;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE redata_auth_sessions DROP COLUMN IF EXISTS id_token;
-- +goose StatementEnd
