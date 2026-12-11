package store

import (
	"context"
	"errors"
	"testing"
	"time"
)

// The identity edge's persistence tests (auth design: "Identity",
// "Sessions and the wall", "Roles"). Like the rest of the suite they need
// REDATA_TEST_POSTGRES_URL and skip without it. The auth tables are not in
// openTestStore's truncate list (no other test writes them), so each test
// starts from a cleaned-up slate of its own.

func cleanAuthTables(t *testing.T, p *Postgres) {
	t.Helper()
	if _, err := p.pool.Exec(context.Background(),
		`TRUNCATE redata_auth_state, redata_auth_roles, redata_auth_tokens, redata_auth_sessions, redata_auth_users CASCADE`); err != nil {
		t.Fatalf("truncating auth tables: %v", err)
	}
}

func TestAuthUserUpsert(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "subject-1", "one@example.com", "One"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	// Re-login refreshes the display data — one row per subject, never
	// two.
	if err := p.UpsertAuthUser(ctx, "subject-1", "new@example.com", "Renamed"); err != nil {
		t.Fatalf("UpsertAuthUser (refresh): %v", err)
	}

	var email, name string
	var rows int
	err := p.pool.QueryRow(ctx,
		`SELECT email, name FROM redata_auth_users WHERE subject = $1`, "subject-1").
		Scan(&email, &name)
	if err != nil {
		t.Fatalf("reading user: %v", err)
	}
	if email != "new@example.com" || name != "Renamed" {
		t.Errorf("user display data = %q, %q, want the refresh", email, name)
	}
	if err := p.pool.QueryRow(ctx, `SELECT count(*) FROM redata_auth_users`).Scan(&rows); err != nil {
		t.Fatalf("counting users: %v", err)
	}
	if rows != 1 {
		t.Errorf("user count = %d, want 1", rows)
	}
}

func TestAuthSessionLifecycle(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "subject-1", "one@example.com", "One"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}

	expires := time.Now().Add(time.Hour)
	if err := p.CreateAuthSession(ctx, "hash-1", "subject-1", "the-id-token", expires); err != nil {
		t.Fatalf("CreateAuthSession: %v", err)
	}

	subject, err := p.LookupAuthSession(ctx, "hash-1")
	if err != nil {
		t.Fatalf("LookupAuthSession: %v", err)
	}
	if subject != "subject-1" {
		t.Errorf("LookupAuthSession subject = %q, want subject-1", subject)
	}

	// An unknown hash is not found — the wall's anonymous answer.
	if _, err := p.LookupAuthSession(ctx, "hash-unknown"); !errors.Is(err, ErrNotFound) {
		t.Errorf("LookupAuthSession(unknown) = %v, want ErrNotFound", err)
	}

	// An expired session is not found (the row may outlive its
	// usefulness; the query's expires filter is the contract).
	if err := p.CreateAuthSession(ctx, "hash-expired", "subject-1", "",
		time.Now().Add(-time.Minute)); err != nil {
		t.Fatalf("CreateAuthSession (expired): %v", err)
	}
	if _, err := p.LookupAuthSession(ctx, "hash-expired"); !errors.Is(err, ErrNotFound) {
		t.Errorf("LookupAuthSession(expired) = %v, want ErrNotFound", err)
	}

	// Logout revokes: the hash resolves to nothing afterwards, and the
	// stored ID token comes back as the RP-initiated logout's hint.
	hint, err := p.DeleteAuthSession(ctx, "hash-1")
	if err != nil {
		t.Fatalf("DeleteAuthSession: %v", err)
	}
	if hint != "the-id-token" {
		t.Errorf("DeleteAuthSession hint = %q, want the-id-token", hint)
	}
	if _, err := p.LookupAuthSession(ctx, "hash-1"); !errors.Is(err, ErrNotFound) {
		t.Errorf("LookupAuthSession(deleted) = %v, want ErrNotFound", err)
	}
	// A second logout of a gone session is not found (the handler treats
	// any error as "no hint" — double logout stays a no-op).
	if _, err := p.DeleteAuthSession(ctx, "hash-1"); !errors.Is(err, ErrNotFound) {
		t.Errorf("DeleteAuthSession(gone) = %v, want ErrNotFound", err)
	}
}

func TestAuthSessionUserCascade(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "subject-1", "one@example.com", "One"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	if err := p.CreateAuthSession(ctx, "hash-1", "subject-1", "",
		time.Now().Add(time.Hour)); err != nil {
		t.Fatalf("CreateAuthSession: %v", err)
	}

	// Deleting the user takes the sessions with it (ON DELETE CASCADE —
	// a revoked identity must not leave live sessions behind).
	if _, err := p.pool.Exec(ctx, `DELETE FROM redata_auth_users WHERE subject = $1`, "subject-1"); err != nil {
		t.Fatalf("deleting user: %v", err)
	}
	var sessions int
	if err := p.pool.QueryRow(ctx, `SELECT count(*) FROM redata_auth_sessions`).Scan(&sessions); err != nil {
		t.Fatalf("counting sessions: %v", err)
	}
	if sessions != 0 {
		t.Errorf("session count after user delete = %d, want 0 (cascade)", sessions)
	}
}

func TestAuthAdminSeedingGuard(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	n, err := p.CountInstanceAdmins(ctx)
	if err != nil {
		t.Fatalf("CountInstanceAdmins: %v", err)
	}
	if n != 0 {
		t.Fatalf("instance admins = %d, want 0 on a clean slate", n)
	}

	if err := p.UpsertAuthUser(ctx, "subject-1", "one@example.com", "One"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	if err := p.GrantInstanceAdmin(ctx, "subject-1"); err != nil {
		t.Fatalf("GrantInstanceAdmin: %v", err)
	}
	n, err = p.CountInstanceAdmins(ctx)
	if err != nil {
		t.Fatalf("CountInstanceAdmins: %v", err)
	}
	if n != 1 {
		t.Errorf("instance admins = %d, want 1", n)
	}

	// The guard makes the seeding idempotent: a second grant (another
	// user's first login) leaves exactly one instance admin.
	if err := p.UpsertAuthUser(ctx, "subject-2", "two@example.com", "Two"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	if err := p.GrantInstanceAdmin(ctx, "subject-2"); err != nil {
		t.Fatalf("GrantInstanceAdmin (second): %v", err)
	}
	var roles int
	if err := p.pool.QueryRow(ctx,
		`SELECT count(*) FROM redata_auth_roles WHERE scope_type = 'instance'`).Scan(&roles); err != nil {
		t.Fatalf("counting instance roles: %v", err)
	}
	if roles != 1 {
		t.Errorf("instance roles after two grants = %d, want 1 (the SQL guard)", roles)
	}
}

func TestAuthRoleScopeConstraints(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "subject-1", "one@example.com", "One"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}

	// The scope CHECKs reject what the matrix does not define.
	badScopes := []struct {
		role, scopeType string
		scopeID         any
	}{
		{"superuser", "instance", nil},
		{"admin", "cluster", nil},
		{"admin", "group", nil}, // a group scope without a group id
	}
	for _, c := range badScopes {
		if _, err := p.pool.Exec(ctx,
			`INSERT INTO redata_auth_roles (subject, role, scope_type, scope_id) VALUES ($1, $2, $3, $4)`,
			"subject-1", c.role, c.scopeType, c.scopeID); err == nil {
			t.Errorf("role (%q, %q, %v) was accepted, want a constraint failure",
				c.role, c.scopeType, c.scopeID)
		}
	}

	// The instance-scope partial index rejects a second instance role
	// even if a grant slipped past the SQL guard.
	if _, err := p.pool.Exec(ctx,
		`INSERT INTO redata_auth_roles (subject, role, scope_type) VALUES ($1, 'admin', 'instance')`,
		"subject-1"); err != nil {
		t.Fatalf("first instance role: %v", err)
	}
	if _, err := p.pool.Exec(ctx,
		`INSERT INTO redata_auth_roles (subject, role, scope_type) VALUES ($1, 'admin', 'instance')`,
		"subject-1"); err == nil {
		t.Error("a second instance role was accepted, want the partial index to reject it")
	}
}

func TestAuthTokenLifecycle(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "subject-1", "one@example.com", "One"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	if err := p.UpsertAuthUser(ctx, "subject-2", "two@example.com", "Two"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}

	// Issue: the row carries metadata only — the plaintext's hash is the
	// database's entire knowledge of the token.
	tok, err := p.IssueApiToken(ctx, "subject-1", "ci deploy", "hash-of-plaintext")
	if err != nil {
		t.Fatalf("IssueApiToken: %v", err)
	}
	if tok.Name != "ci deploy" || tok.CreatedAt.IsZero() {
		t.Errorf("issued token = %+v, want the name and a created_at", tok)
	}

	// The bearer path resolves the hash to its subject.
	subject, err := p.LookupApiTokenByHash(ctx, "hash-of-plaintext")
	if err != nil {
		t.Fatalf("LookupApiTokenByHash: %v", err)
	}
	if subject != "subject-1" {
		t.Errorf("LookupApiTokenByHash subject = %q, want subject-1", subject)
	}
	if _, err := p.LookupApiTokenByHash(ctx, "hash-of-unknown"); !errors.Is(err, ErrNotFound) {
		t.Errorf("LookupApiTokenByHash(unknown) = %v, want ErrNotFound", err)
	}

	// The list shows the subject's unrevoked tokens.
	tokens, err := p.ListApiTokens(ctx, "subject-1")
	if err != nil {
		t.Fatalf("ListApiTokens: %v", err)
	}
	if len(tokens) != 1 || tokens[0].ID != tok.ID {
		t.Errorf("ListApiTokens = %+v, want the one issued token", tokens)
	}

	// A foreign subject cannot revoke it (tokens are per-user in v1).
	if revoked, err := p.RevokeApiToken(ctx, "subject-2", tok.ID); err != nil || revoked {
		t.Errorf("foreign revoke = %v, %v, want false, nil", revoked, err)
	}

	// The owner revokes: the row changes, the bearer path goes dark, the
	// list empties, and a second revoke changes nothing.
	revoked, err := p.RevokeApiToken(ctx, "subject-1", tok.ID)
	if err != nil || !revoked {
		t.Fatalf("revoke = %v, %v, want true, nil", revoked, err)
	}
	if _, err := p.LookupApiTokenByHash(ctx, "hash-of-plaintext"); !errors.Is(err, ErrNotFound) {
		t.Errorf("revoked token lookup = %v, want ErrNotFound", err)
	}
	tokens, err = p.ListApiTokens(ctx, "subject-1")
	if err != nil {
		t.Fatalf("ListApiTokens after revoke: %v", err)
	}
	if len(tokens) != 0 {
		t.Errorf("list after revoke = %+v, want empty", tokens)
	}
	if revoked, err := p.RevokeApiToken(ctx, "subject-1", tok.ID); err != nil || revoked {
		t.Errorf("second revoke = %v, %v, want false, nil", revoked, err)
	}
}

func TestDeleteAuthSessionsBySubject(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "subject-1", "one@example.com", "One"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	if err := p.UpsertAuthUser(ctx, "subject-2", "two@example.com", "Two"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	expires := time.Now().Add(time.Hour)
	if err := p.CreateAuthSession(ctx, "hash-1", "subject-1", "", expires); err != nil {
		t.Fatalf("CreateAuthSession: %v", err)
	}
	if err := p.CreateAuthSession(ctx, "hash-2", "subject-2", "", expires); err != nil {
		t.Fatalf("CreateAuthSession: %v", err)
	}

	// The back-channel logout's question: one subject's sessions die, the
	// other subject's survive.
	if err := p.DeleteAuthSessionsBySubject(ctx, "subject-1"); err != nil {
		t.Fatalf("DeleteAuthSessionsBySubject: %v", err)
	}
	if _, err := p.LookupAuthSession(ctx, "hash-1"); !errors.Is(err, ErrNotFound) {
		t.Errorf("subject-1 session after back-channel logout = %v, want ErrNotFound", err)
	}
	if _, err := p.LookupAuthSession(ctx, "hash-2"); err != nil {
		t.Errorf("subject-2 session = %v, want it untouched", err)
	}
}
