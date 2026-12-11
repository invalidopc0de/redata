package store

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The role store's persistence tests (auth design: "Roles"): the
// resolution order against real group trees, the batch role states, the
// instance-scope upsert's conflict target, and the tag authorship column.
// Like the rest of the suite they need REDATA_TEST_POSTGRES_URL and skip
// without it.

func seedRoleTree(t *testing.T, p *Postgres) (rootID, childID, sysID uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	if err := p.pool.QueryRow(ctx,
		`INSERT INTO redata_system_groups (name) VALUES ('root') RETURNING group_id`).Scan(&rootID); err != nil {
		t.Fatalf("seeding root group: %v", err)
	}
	if err := p.pool.QueryRow(ctx,
		`INSERT INTO redata_system_groups (parent_id, name) VALUES ($1, 'child') RETURNING group_id`, rootID).Scan(&childID); err != nil {
		t.Fatalf("seeding child group: %v", err)
	}
	if err := p.pool.QueryRow(ctx,
		`INSERT INTO redata_systems (name, group_id) VALUES ('sys', $1) RETURNING system_id`, childID).Scan(&sysID); err != nil {
		t.Fatalf("seeding system: %v", err)
	}
	return rootID, childID, sysID
}

func TestRoleSetClearAndList(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	sysID := uuid.New()
	grpID := uuid.New()

	// The instance upsert: setting twice keeps one row — PG 14's UNIQUE
	// treats NULL scope_ids as distinct, so the partial unique index is
	// the conflict target the triple alone does not cover.
	if err := p.SetRole(ctx, "alice", RoleScopeInstance, nil, RoleEditor); err != nil {
		t.Fatalf("SetRole(instance): %v", err)
	}
	if err := p.SetRole(ctx, "alice", RoleScopeInstance, nil, RoleAdmin); err != nil {
		t.Fatalf("SetRole(instance) again: %v", err)
	}
	var rows int
	if err := p.pool.QueryRow(ctx,
		`SELECT count(*) FROM redata_auth_roles WHERE subject = 'alice'`).Scan(&rows); err != nil {
		t.Fatalf("counting role rows: %v", err)
	}
	if rows != 1 {
		t.Errorf("instance rows = %d, want 1", rows)
	}

	// The scoped rows upsert in place.
	if err := p.SetRole(ctx, "alice", RoleScopeSystem, &sysID, RoleViewer); err != nil {
		t.Fatalf("SetRole(system): %v", err)
	}
	if err := p.SetRole(ctx, "alice", RoleScopeGroup, &grpID, RoleEditor); err != nil {
		t.Fatalf("SetRole(group): %v", err)
	}
	roles, err := p.ListSubjectRoles(ctx, "alice")
	if err != nil {
		t.Fatalf("ListSubjectRoles: %v", err)
	}
	if len(roles) != 3 {
		t.Fatalf("ListSubjectRoles = %d rows, want 3", len(roles))
	}

	// Clearing removes the row; clearing again is not an error.
	if err := p.ClearRole(ctx, "alice", RoleScopeSystem, &sysID); err != nil {
		t.Fatalf("ClearRole: %v", err)
	}
	if err := p.ClearRole(ctx, "alice", RoleScopeSystem, &sysID); err != nil {
		t.Fatalf("ClearRole (idempotent): %v", err)
	}
	isAdmin, err := p.IsInstanceAdmin(ctx, "alice")
	if err != nil {
		t.Fatalf("IsInstanceAdmin: %v", err)
	}
	if !isAdmin {
		t.Error("IsInstanceAdmin = false, want true (the upsert left admin)")
	}
}

func TestResolveRoleOrder(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()
	rootID, childID, sysID := seedRoleTree(t, p)

	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}

	// No rows at all: none.
	role, err := p.ResolveRole(ctx, "alice", &sysID, &childID)
	if err != nil {
		t.Fatalf("ResolveRole: %v", err)
	}
	if role != RoleNone {
		t.Errorf("no rows = %q, want none", role)
	}

	// The instance row is the fallback.
	if err := p.SetRole(ctx, "alice", RoleScopeInstance, nil, RoleAdmin); err != nil {
		t.Fatalf("SetRole(instance): %v", err)
	}
	if role, _ = p.ResolveRole(ctx, "alice", &sysID, &childID); role != RoleAdmin {
		t.Errorf("instance fallback = %q, want admin", role)
	}

	// The nearest ancestor group beats the instance.
	if err := p.SetRole(ctx, "alice", RoleScopeGroup, &childID, RoleEditor); err != nil {
		t.Fatalf("SetRole(group): %v", err)
	}
	if role, _ = p.ResolveRole(ctx, "alice", &sysID, &childID); role != RoleEditor {
		t.Errorf("nearest ancestor = %q, want editor", role)
	}

	// The walk climbs: a row only on the root still reaches the system.
	if err := p.ClearRole(ctx, "alice", RoleScopeGroup, &childID); err != nil {
		t.Fatalf("ClearRole: %v", err)
	}
	if err := p.SetRole(ctx, "alice", RoleScopeGroup, &rootID, RoleViewer); err != nil {
		t.Fatalf("SetRole(root): %v", err)
	}
	if role, _ = p.ResolveRole(ctx, "alice", &sysID, &childID); role != RoleViewer {
		t.Errorf("climbed ancestor = %q, want viewer", role)
	}

	// The system's own row overrides everything.
	if err := p.SetRole(ctx, "alice", RoleScopeSystem, &sysID, RoleAdmin); err != nil {
		t.Fatalf("SetRole(system): %v", err)
	}
	if role, _ = p.ResolveRole(ctx, "alice", &sysID, &childID); role != RoleAdmin {
		t.Errorf("system override = %q, want admin", role)
	}

	// A nil system resolves the instance tier alone.
	if role, _ = p.ResolveRole(ctx, "alice", nil, nil); role != RoleAdmin {
		t.Errorf("nil system = %q, want the instance admin", role)
	}
	if err := p.ClearRole(ctx, "alice", RoleScopeInstance, nil); err != nil {
		t.Fatalf("ClearRole(instance): %v", err)
	}
	if role, _ = p.ResolveRole(ctx, "alice", nil, nil); role != RoleNone {
		t.Errorf("nil system without an instance row = %q, want none", role)
	}
}

func TestRoleStates(t *testing.T) {
	p := openTestStore(t)
	cleanAuthTables(t, p)
	ctx := context.Background()
	rootID, childID, sysID := seedRoleTree(t, p)

	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	if err := p.SetRole(ctx, "alice", RoleScopeGroup, &rootID, RoleEditor); err != nil {
		t.Fatalf("SetRole(root): %v", err)
	}

	states, err := p.RoleStates(ctx, "alice")
	if err != nil {
		t.Fatalf("RoleStates: %v", err)
	}
	// The instance row, both groups, and the system.
	if len(states) != 4 {
		t.Fatalf("RoleStates = %d rows, want 4", len(states))
	}

	type stateKey struct {
		scopeType RoleScopeType
		id        uuid.UUID
	}
	byKey := make(map[stateKey]RoleState)
	for _, s := range states {
		var id uuid.UUID
		if s.ScopeID != nil {
			id = *s.ScopeID
		}
		byKey[stateKey{s.ScopeType, id}] = s
	}

	inst := byKey[stateKey{RoleScopeInstance, uuid.Nil}]
	if inst.Role != RoleNone || inst.Effective != RoleNone {
		t.Errorf("instance state = %+v, want unset", inst)
	}
	root := byKey[stateKey{RoleScopeGroup, rootID}]
	if root.Role != RoleEditor || root.Effective != RoleEditor || root.FromType != "" {
		t.Errorf("root state = %+v, want editor set here", root)
	}
	child := byKey[stateKey{RoleScopeGroup, childID}]
	if child.Role != RoleNone || child.Effective != RoleEditor ||
		child.FromType != RoleScopeGroup || child.FromID == nil || *child.FromID != rootID {
		t.Errorf("child state = %+v, want inherited editor from root", child)
	}
	sys := byKey[stateKey{RoleScopeSystem, sysID}]
	if sys.Role != RoleNone || sys.Effective != RoleEditor ||
		sys.FromType != RoleScopeGroup || sys.FromID == nil || *sys.FromID != rootID {
		t.Errorf("system state = %+v, want inherited editor from root", sys)
	}
}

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
