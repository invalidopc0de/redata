package store

import (
	"context"
)

// The instance-tier rows of the shipped scoped-role table (migration
// 00013) — what survives of the old matrix: the first-admin seeding's
// rows and the signed-in users list. The group- and system-scoped rows
// were dropped with a loud warning list (migration 00022); enforcement
// resolves through the v5 model's RbacStore seam now.

// ListAuthUsers returns the signed-in users ordered by display name.
func (p *Postgres) ListAuthUsers(ctx context.Context) ([]AuthUser, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT subject, email, name FROM redata_auth_users ORDER BY name, email`)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []AuthUser
	for rows.Next() {
		var u AuthUser
		if err := rows.Scan(&u.Subject, &u.Email, &u.Name); err != nil {
			return nil, mapErr(err)
		}
		out = append(out, u)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return out, nil
}

// GetAuthUser returns the user row for one IdP subject — the display
// identity's source (the account chip's name and email); ErrNotFound if
// the subject has no row.
func (p *Postgres) GetAuthUser(ctx context.Context, subject string) (AuthUser, error) {
	var u AuthUser
	err := p.pool.QueryRow(ctx,
		`SELECT subject, email, name FROM redata_auth_users WHERE subject = $1`,
		subject).Scan(&u.Subject, &u.Email, &u.Name)
	if err != nil {
		return AuthUser{}, mapErr(err)
	}
	return u, nil
}

// IsInstanceAdmin reports whether the subject holds the instance-tier
// admin role — the role-management gate (the matrix's admin) and the v5
// model's FullAccess posture.
func (p *Postgres) IsInstanceAdmin(ctx context.Context, subject string) (bool, error) {
	var ok bool
	err := p.pool.QueryRow(ctx,
		`SELECT EXISTS (
			SELECT 1 FROM redata_auth_roles
			WHERE subject = $1 AND scope_type = 'instance' AND role = 'admin')`,
		subject).Scan(&ok)
	if err != nil {
		return false, mapErr(err)
	}
	return ok, nil
}
