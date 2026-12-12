-- +goose Up
-- The identity edge's tables (auth design: "Identity", "Sessions and the
-- wall", "Roles", "API tokens", "Per-user state"). Users and sessions are
-- live in this commit; tokens, roles, and state are created here so later
-- commits migrate against a settled schema — roles is populated by the
-- first-admin seeding, while token issuance, RBAC enforcement, and the
-- per-user state bundle belong to subsequent commits.
--
-- Users are keyed by the IdP's subject claim: Keycloak holds identity
-- only, and the authorization tables reference the subject directly (no
-- local surrogate key — the subject IS the stable identity). Email and
-- name are display data copied at login and refreshed on it.
--
-- Sessions are server-side rows (revocable on logout and on role change,
-- which a stateless signed cookie is not): the cookie carries an opaque
-- high-entropy id, the row stores its sha256 — a stolen database dump
-- yields nothing usable.

-- +goose StatementBegin
CREATE TABLE redata_auth_users (
    subject    text PRIMARY KEY,
    email      text NOT NULL DEFAULT '',
    name       text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE redata_auth_sessions (
    token_hash text PRIMARY KEY,
    subject    text NOT NULL REFERENCES redata_auth_users(subject) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);

CREATE INDEX redata_auth_sessions_expires_idx
    ON redata_auth_sessions (expires_at);

CREATE TABLE redata_auth_tokens (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    subject    text NOT NULL REFERENCES redata_auth_users(subject) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    name       text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);

CREATE TABLE redata_auth_roles (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    subject    text NOT NULL REFERENCES redata_auth_users(subject) ON DELETE CASCADE,
    role       text NOT NULL CHECK (role IN ('viewer', 'editor', 'admin')),
    -- scope_type is the role's scope: instance (global — the matrix's
    -- admin), group (inherited down the recursive subtree), or system
    -- (overrides the inherited role for that system). scope_id is the
    -- group/system the role scopes to; an instance role carries none.
    -- The scope is polymorphic (a group id OR a system id), so it gets
    -- no foreign key — the roles slice owns the scope lifecycle.
    scope_type text NOT NULL CHECK (scope_type IN ('instance', 'group', 'system')),
    scope_id   uuid CHECK ((scope_id IS NULL) = (scope_type = 'instance')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (subject, scope_type, scope_id)
);

-- One instance role per user: PG 14's UNIQUE treats NULL scope_ids as
-- distinct, so the instance scope gets its own partial index.
CREATE UNIQUE INDEX redata_auth_roles_instance_uq
    ON redata_auth_roles (subject)
    WHERE scope_type = 'instance';

CREATE TABLE redata_auth_state (
    subject    text PRIMARY KEY REFERENCES redata_auth_users(subject) ON DELETE CASCADE,
    state      jsonb NOT NULL DEFAULT '{}',
    updated_at timestamptz NOT NULL DEFAULT now()
);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS redata_auth_state;
DROP TABLE IF EXISTS redata_auth_roles;
DROP TABLE IF EXISTS redata_auth_tokens;
DROP TABLE IF EXISTS redata_auth_sessions;
DROP TABLE IF EXISTS redata_auth_users;
-- +goose StatementEnd
