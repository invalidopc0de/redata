package store

import (
	"context"
	"time"

	"github.com/google/uuid"
)

// The identity edge's persistence (auth design): IdP-keyed users,
// server-side sessions (the cookie's opaque id hashed at rest), API tokens
// (the plaintext hashed at rest, shown once at issue), and the role/state
// tables later commits migrate against. This commit uses users, sessions,
// tokens, and the admin seeding; state is schema-only.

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
// opaque cookie value (the raw value never rides the database), and
// idToken is the ID token issued at login — stored for the RP-initiated
// logout's hint (migration 00014), never as a credential.
func (p *Postgres) CreateAuthSession(ctx context.Context, tokenHash, subject, idToken string, expiresAt time.Time) error {
	_, err := p.pool.Exec(ctx,
		`INSERT INTO redata_auth_sessions (token_hash, subject, id_token, expires_at)
		 VALUES ($1, $2, $3, $4)`,
		tokenHash, subject, idToken, expiresAt)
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

// DeleteAuthSession revokes a session (logout) and returns the ID token
// stored with it — the RP-initiated logout's hint. A missing session is
// ErrNotFound; a session from before the hint column exists yields "".
func (p *Postgres) DeleteAuthSession(ctx context.Context, tokenHash string) (string, error) {
	var idToken string
	err := p.pool.QueryRow(ctx,
		`DELETE FROM redata_auth_sessions WHERE token_hash = $1
		 RETURNING COALESCE(id_token, '')`,
		tokenHash).Scan(&idToken)
	if err != nil {
		return "", mapErr(err)
	}
	return idToken, nil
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

// AuthToken is one API token row (auth design: "API tokens"). The plaintext
// never rides the database — only its sha256, and only at issue is the
// plaintext ever seen.
type AuthToken struct {
	ID        uuid.UUID
	Name      string
	CreatedAt time.Time
}

// IssueApiToken records a new token for the subject; tokenHash is the
// sha256 of the plaintext the caller generated (the plaintext itself is
// returned to the caller once, never stored).
func (p *Postgres) IssueApiToken(ctx context.Context, subject, name, tokenHash string) (AuthToken, error) {
	var tok AuthToken
	err := p.pool.QueryRow(ctx,
		`INSERT INTO redata_auth_tokens (subject, token_hash, name)
		 VALUES ($1, $2, $3)
		 RETURNING id, name, created_at`,
		subject, tokenHash, name).Scan(&tok.ID, &tok.Name, &tok.CreatedAt)
	if err != nil {
		return AuthToken{}, mapErr(err)
	}
	return tok, nil
}

// ListApiTokens returns the subject's unrevoked tokens, newest first.
func (p *Postgres) ListApiTokens(ctx context.Context, subject string) ([]AuthToken, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT id, name, created_at FROM redata_auth_tokens
		 WHERE subject = $1 AND revoked_at IS NULL
		 ORDER BY created_at DESC`,
		subject)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()
	var tokens []AuthToken
	for rows.Next() {
		var tok AuthToken
		if err := rows.Scan(&tok.ID, &tok.Name, &tok.CreatedAt); err != nil {
			return nil, mapErr(err)
		}
		tokens = append(tokens, tok)
	}
	return tokens, rows.Err()
}

// RevokeApiToken marks one of the subject's tokens revoked; it reports
// whether a row changed (an unknown, foreign, or already-revoked id does
// not). Tokens are per-user in v1 — a subject revokes its own, never
// another's.
func (p *Postgres) RevokeApiToken(ctx context.Context, subject string, id uuid.UUID) (bool, error) {
	tag, err := p.pool.Exec(ctx,
		`UPDATE redata_auth_tokens SET revoked_at = now()
		 WHERE id = $1 AND subject = $2 AND revoked_at IS NULL`,
		id, subject)
	if err != nil {
		return false, mapErr(err)
	}
	return tag.RowsAffected() == 1, nil
}

// LookupApiTokenByHash resolves a bearer token's hash to its subject; a
// missing or revoked token is ErrNotFound — the wall's question for the
// bearer path.
func (p *Postgres) LookupApiTokenByHash(ctx context.Context, tokenHash string) (string, error) {
	var subject string
	err := p.pool.QueryRow(ctx,
		`SELECT subject FROM redata_auth_tokens
		 WHERE token_hash = $1 AND revoked_at IS NULL`,
		tokenHash).Scan(&subject)
	if err != nil {
		return "", mapErr(err)
	}
	return subject, nil
}

// DeleteAuthSessionsBySubject revokes every session of a subject — the
// back-channel logout's question when the IdP ends a session (the session
// rows carry no IdP session id, so the subject is the mapping; revocation
// is idempotent, a replayed logout token changes nothing further).
func (p *Postgres) DeleteAuthSessionsBySubject(ctx context.Context, subject string) error {
	_, err := p.pool.Exec(ctx,
		`DELETE FROM redata_auth_sessions WHERE subject = $1`, subject)
	return mapErr(err)
}
