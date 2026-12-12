-- +goose Up
-- The v5 RBAC model (design.md): domain roles with user and Keycloak-group
-- members, tags that name one owner role and grant roles to tiers, tag
-- applications over runs/systems/groups, and the mirrored Keycloak group
-- names the login claims carry. Additive: the shipped scoped-role table
-- (migration 00013) keeps serving the shipped gates until the enforcement
-- swap lands in the same round.
--
-- Group membership lives in Keycloak — re:Data mirrors only the group
-- NAMES seen in login claims (redata_rbac_group_claims) and stores the
-- role attachments here; there is no Keycloak admin-API sync.
--
-- object_id is polymorphic (a run, system, or group id), so it carries no
-- foreign key — the same idiom migration 00013's role scope uses: the rbac
-- slice validates the object's existence on apply, and a dangling row is
-- inert (resolution starts from a live object).

-- +goose StatementBegin
CREATE TABLE redata_rbac_roles (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       text NOT NULL UNIQUE CHECK (btrim(name) <> ''),
    created_at timestamptz NOT NULL DEFAULT now()
);

-- The mirrored group names: one row per (subject, group) pair seen in a
-- login's claims, replaced on every login (the claim is the source of
-- truth — an absent or emptied claim clears the subject's names).
CREATE TABLE redata_rbac_group_claims (
    subject      text NOT NULL REFERENCES redata_auth_users(subject) ON DELETE CASCADE,
    group_name   text NOT NULL CHECK (btrim(group_name) <> ''),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (subject, group_name)
);

-- Role members: a user (the IdP subject) or a Keycloak group (the mirrored
-- name). A group attachment takes effect the moment a login carries the
-- name — membership itself stays in Keycloak.
CREATE TABLE redata_rbac_role_members (
    role_id     uuid NOT NULL REFERENCES redata_rbac_roles(id) ON DELETE CASCADE,
    member_kind text NOT NULL CHECK (member_kind IN ('user', 'group')),
    member      text NOT NULL CHECK (btrim(member) <> ''),
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (role_id, member_kind, member)
);

-- Each tag names ONE owner role — the role whose members may apply it to
-- runs, systems, and groups (an instance admin may apply any tag).
CREATE TABLE redata_rbac_tags (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name       text NOT NULL UNIQUE CHECK (btrim(name) <> ''),
    owner_role uuid NOT NULL REFERENCES redata_rbac_roles(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Per tag, roles granted to tiers: viewer, reviewer, uploader, editor,
-- admin. The tier bundles and their capabilities are fixed in code
-- (design.md's confirmed mapping); a tag grants roles to tiers, and an
-- object's effective permission is the UNION of every granted tier.
CREATE TABLE redata_rbac_tag_grants (
    tag_id  uuid NOT NULL REFERENCES redata_rbac_tags(id) ON DELETE CASCADE,
    tier    text NOT NULL CHECK (tier IN ('viewer', 'reviewer', 'uploader', 'editor', 'admin')),
    role_id uuid NOT NULL REFERENCES redata_rbac_roles(id) ON DELETE CASCADE,
    PRIMARY KEY (tag_id, tier, role_id)
);

-- Tag applications: which tags sit on which object. Inheritance resolves
-- the chain at read time — a group's tags reach its systems, a system's
-- tags reach its runs.
CREATE TABLE redata_rbac_object_tags (
    tag_id      uuid NOT NULL REFERENCES redata_rbac_tags(id) ON DELETE CASCADE,
    object_type text NOT NULL CHECK (object_type IN ('run', 'system', 'group')),
    object_id   uuid NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tag_id, object_type, object_id)
);

CREATE INDEX redata_rbac_object_tags_object_idx
    ON redata_rbac_object_tags (object_type, object_id);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS redata_rbac_object_tags;
DROP TABLE IF EXISTS redata_rbac_tag_grants;
DROP TABLE IF EXISTS redata_rbac_tags;
DROP TABLE IF EXISTS redata_rbac_role_members;
DROP TABLE IF EXISTS redata_rbac_group_claims;
DROP TABLE IF EXISTS redata_rbac_roles;
-- +goose StatementEnd
