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
	if err := p.CreateAuthSession(ctx, "hash-1", "subject-1", expires); err != nil {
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
	if err := p.CreateAuthSession(ctx, "hash-expired", "subject-1",
		time.Now().Add(-time.Minute)); err != nil {
		t.Fatalf("CreateAuthSession (expired): %v", err)
	}
	if _, err := p.LookupAuthSession(ctx, "hash-expired"); !errors.Is(err, ErrNotFound) {
		t.Errorf("LookupAuthSession(expired) = %v, want ErrNotFound", err)
	}

	// Logout revokes: the hash resolves to nothing afterwards.
	if err := p.DeleteAuthSession(ctx, "hash-1"); err != nil {
		t.Fatalf("DeleteAuthSession: %v", err)
	}
	if _, err := p.LookupAuthSession(ctx, "hash-1"); !errors.Is(err, ErrNotFound) {
		t.Errorf("LookupAuthSession(deleted) = %v, want ErrNotFound", err)
	}
}

func TestAuthSessionUserCascade(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "subject-1", "one@example.com", "One"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	if err := p.CreateAuthSession(ctx, "hash-1", "subject-1",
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
