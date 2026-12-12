package store

import (
	"context"
	"errors"
	"testing"
	"time"
)

// The instance-tier rows' persistence tests: the signed-in users list
// and the tag authorship column. Like the rest of the suite they need
// REDATA_TEST_POSTGRES_URL and skip without it.

func TestListAuthUsers(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "b", "b@example.com", "Bee"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	if err := p.UpsertAuthUser(ctx, "a", "a@example.com", "Ay"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	users, err := p.ListAuthUsers(ctx)
	if err != nil {
		t.Fatalf("ListAuthUsers: %v", err)
	}
	if len(users) != 2 || users[0].Subject != "a" || users[1].Subject != "b" {
		t.Errorf("ListAuthUsers = %+v, want [a b] ordered by display name", users)
	}
	isAdmin, err := p.IsInstanceAdmin(ctx, "a")
	if err != nil {
		t.Fatalf("IsInstanceAdmin: %v", err)
	}
	if isAdmin {
		t.Error("IsInstanceAdmin = true for a user with no rows, want false")
	}
}

func TestGetAuthUser(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "s", "s@example.com", "Ess"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	u, err := p.GetAuthUser(ctx, "s")
	if err != nil {
		t.Fatalf("GetAuthUser: %v", err)
	}
	if u.Subject != "s" || u.Email != "s@example.com" || u.Name != "Ess" {
		t.Errorf("GetAuthUser = %+v, want s / s@example.com / Ess", u)
	}

	// A subject with no row reads back not-found — the Me resolver
	// degrades the chip's identity to the subject on this.
	if _, err := p.GetAuthUser(ctx, "nobody"); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetAuthUser(nobody) = %v, want ErrNotFound", err)
	}
}

func TestAnnotationAuthorship(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	// The author column references the user row.
	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	run, err := p.CreateRun(ctx, "authored", nil)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	author := "alice"
	a, err := p.CreateAnnotation(ctx, AnnotationCreate{
		RunID:     run.ID,
		TStart:    time.Now().UTC(),
		Name:      "boot",
		CreatedBy: &author,
	})
	if err != nil {
		t.Fatalf("CreateAnnotation: %v", err)
	}
	got, err := p.GetAnnotation(ctx, a.ID)
	if err != nil {
		t.Fatalf("GetAnnotation: %v", err)
	}
	if got.CreatedBy == nil || *got.CreatedBy != "alice" {
		t.Errorf("CreatedBy = %v, want alice", got.CreatedBy)
	}

	// A tag with no author reads back nil — the pre-RBAC shape, which
	// only admins may manage.
	legacy, err := p.CreateAnnotation(ctx, AnnotationCreate{
		RunID:  run.ID,
		TStart: time.Now().UTC(),
		Name:   "legacy",
	})
	if err != nil {
		t.Fatalf("CreateAnnotation (no author): %v", err)
	}
	if legacy.CreatedBy != nil {
		t.Errorf("legacy CreatedBy = %v, want nil", legacy.CreatedBy)
	}
}
