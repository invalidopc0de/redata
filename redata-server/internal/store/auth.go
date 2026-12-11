package store

import (
	"context"
	"time"
)

// The identity edge's persistence (auth design): IdP-keyed users,
// server-side sessions (the cookie's opaque id hashed at rest), and the
// role/token/state tables later commits migrate against. This commit uses
// users, sessions, and the admin seeding; tokens and state are schema-only.

// UpsertAuthUser records (or refreshes) the user row for an IdP subject:
// email and name are display data copied at login and refreshed on it.
func (p *Postgres) UpsertAuthUser(ctx context.Context, subject, email, name string) error {
	_, err := p.pool.Exec(ctx,
		`INSERT INTO redata_auth_users (subject, email, name)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (subject) DO UPDATE
		 SET email = EXCLUDED.email, name = EXCLUDED.name`,
		subject, email, name)
	return mapErr(err)
}

// CreateAuthSession records a session; tokenHash is the sha256 of the
// opaque cookie value (the raw value never rides the database).
func (p *Postgres) CreateAuthSession(ctx context.Context, tokenHash, subject string, expiresAt time.Time) error {
	_, err := p.pool.Exec(ctx,
		`INSERT INTO redata_auth_sessions (token_hash, subject, expires_at)
		 VALUES ($1, $2, $3)`,
		tokenHash, subject, expiresAt)
	return mapErr(err)
}

// LookupAuthSession resolves a session cookie's hash to its subject; a
// missing or expired session is ErrNotFound — the wall's only question.
func (p *Postgres) LookupAuthSession(ctx context.Context, tokenHash string) (string, error) {
	var subject string
	err := p.pool.QueryRow(ctx,
		`SELECT subject FROM redata_auth_sessions
		 WHERE token_hash = $1 AND expires_at > now()`,
		tokenHash).Scan(&subject)
	if err != nil {
		return "", mapErr(err)
	}
	return subject, nil
}

// DeleteAuthSession revokes a session (logout).
func (p *Postgres) DeleteAuthSession(ctx context.Context, tokenHash string) error {
	_, err := p.pool.Exec(ctx,
		`DELETE FROM redata_auth_sessions WHERE token_hash = $1`,
		tokenHash)
	return mapErr(err)
}

// CountInstanceAdmins counts the instance-scoped admin roles — the
// first-admin seeding's question.
func (p *Postgres) CountInstanceAdmins(ctx context.Context) (int, error) {
	var n int
	err := p.pool.QueryRow(ctx,
		`SELECT count(*) FROM redata_auth_roles
		 WHERE scope_type = 'instance' AND role = 'admin'`).Scan(&n)
	if err != nil {
		return 0, mapErr(err)
	}
	return n, nil
}

// GrantInstanceAdmin gives the subject the instance-scoped admin role, but
// only while no instance admin exists — the guard makes the seeding
// idempotent (a second admin is never seeded after the first).
func (p *Postgres) GrantInstanceAdmin(ctx context.Context, subject string) error {
	_, err := p.pool.Exec(ctx,
		`INSERT INTO redata_auth_roles (subject, role, scope_type)
		 SELECT $1, 'admin', 'instance'
		 WHERE NOT EXISTS (
		     SELECT 1 FROM redata_auth_roles WHERE scope_type = 'instance'
		 )`,
		subject)
	return mapErr(err)
}
