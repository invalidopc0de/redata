package store

import (
	"testing"

	"github.com/google/uuid"
)

// The resolution-order pins (auth design: "Roles"): the system's own row
// wins, else the nearest ancestor group with a row, else the instance row,
// else none. resolveScope is pure — these run without a database; the
// store-level wiring (the loads behind the maps) is pinned by the
// integration suite.

func TestResolveScopeOrder(t *testing.T) {
	sys := uuid.New()
	group := uuid.New()
	parent := uuid.New()
	root := uuid.New()
	unrelated := uuid.New()

	// A two-level tree: root -> parent -> group, the system under group.
	parentOf := map[uuid.UUID]uuid.UUID{
		group:  parent,
		parent: root,
	}

	cases := []struct {
		name       string
		rows       map[roleKey]Role
		systemID   *uuid.UUID
		systemGrp  *uuid.UUID
		wantRole   Role
		wantFrom   RoleScopeType
		wantFromID *uuid.UUID
	}{
		{
			name: "system row overrides the inherited group role",
			rows: map[roleKey]Role{
				newRoleKey(RoleScopeSystem, &sys):  RoleEditor,
				newRoleKey(RoleScopeGroup, &group): RoleAdmin,
			},
			systemID:  &sys,
			systemGrp: &group,
			wantRole:  RoleEditor,
		},
		{
			name: "nearest ancestor group wins over a farther one",
			rows: map[roleKey]Role{
				newRoleKey(RoleScopeGroup, &group): RoleEditor,
				newRoleKey(RoleScopeGroup, &root):  RoleAdmin,
			},
			systemID:   &sys,
			systemGrp:  &group,
			wantRole:   RoleEditor,
			wantFrom:   RoleScopeGroup,
			wantFromID: &group,
		},
		{
			name: "the walk climbs to the nearest ancestor with a role",
			rows: map[roleKey]Role{
				newRoleKey(RoleScopeGroup, &root): RoleEditor,
			},
			systemID:   &sys,
			systemGrp:  &group,
			wantRole:   RoleEditor,
			wantFrom:   RoleScopeGroup,
			wantFromID: &root,
		},
		{
			name: "instance role is the fallback",
			rows: map[roleKey]Role{
				newRoleKey(RoleScopeInstance, nil): RoleAdmin,
			},
			systemID:  &sys,
			systemGrp: &group,
			wantRole:  RoleAdmin,
			wantFrom:  RoleScopeInstance,
		},
		{
			name:      "no rows at all resolves to none",
			rows:      map[roleKey]Role{},
			systemID:  &sys,
			systemGrp: &group,
			wantRole:  RoleNone,
		},
		{
			name: "an ungrouped system skips the walk",
			rows: map[roleKey]Role{
				newRoleKey(RoleScopeInstance, nil): RoleEditor,
			},
			systemID:  &sys,
			systemGrp: nil,
			wantRole:  RoleEditor,
			wantFrom:  RoleScopeInstance,
		},
		{
			name: "a nil system resolves against the instance tier alone",
			rows: map[roleKey]Role{
				newRoleKey(RoleScopeInstance, nil): RoleEditor,
				newRoleKey(RoleScopeGroup, &group): RoleAdmin,
			},
			systemID:  nil,
			systemGrp: nil,
			wantRole:  RoleEditor,
			wantFrom:  RoleScopeInstance,
		},
		{
			name: "an unrelated group row does not leak in",
			rows: map[roleKey]Role{
				newRoleKey(RoleScopeGroup, &unrelated): RoleAdmin,
			},
			systemID:  &sys,
			systemGrp: &group,
			wantRole:  RoleNone,
		},
		{
			name: "the walk stops at a root with no row",
			rows: map[roleKey]Role{
				newRoleKey(RoleScopeGroup, &parent): RoleViewer,
			},
			systemID:   &sys,
			systemGrp:  &group,
			wantRole:   RoleViewer,
			wantFrom:   RoleScopeGroup,
			wantFromID: &parent,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			role, fromType, fromID := resolveScope(tc.rows, tc.systemID, tc.systemGrp, parentOf)
			if role != tc.wantRole {
				t.Errorf("role = %q, want %q", role, tc.wantRole)
			}
			if fromType != tc.wantFrom {
				t.Errorf("fromType = %q, want %q", fromType, tc.wantFrom)
			}
			if tc.wantFromID == nil {
				if fromID != nil {
					t.Errorf("fromID = %v, want nil", fromID)
				}
			} else if fromID == nil || *fromID != *tc.wantFromID {
				t.Errorf("fromID = %v, want %v", fromID, tc.wantFromID)
			}
		})
	}
}

func TestResolveScopeWithInstanceFallback(t *testing.T) {
	// A scoped row beats the instance row — the fallback is the last stop,
	// not a default applied alongside.
	sys := uuid.New()
	group := uuid.New()
	rows := map[roleKey]Role{
		newRoleKey(RoleScopeGroup, &group): RoleViewer,
		newRoleKey(RoleScopeInstance, nil): RoleAdmin,
	}
	role, fromType, fromID := resolveScope(rows, &sys, &group, nil)
	if role != RoleViewer || fromType != RoleScopeGroup || fromID == nil || *fromID != group {
		t.Errorf("resolveScope = (%q, %q, %v), want (viewer, group, %v)", role, fromType, fromID, group)
	}
}

func TestRoleRank(t *testing.T) {
	if !(RoleNone.Rank() < RoleViewer.Rank() &&
		RoleViewer.Rank() < RoleEditor.Rank() &&
		RoleEditor.Rank() < RoleAdmin.Rank()) {
		t.Errorf("role ranks do not order none < viewer < editor < admin")
	}
}
