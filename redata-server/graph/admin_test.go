package graph

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// The v5 RBAC surface's enforcement pins (design.md): the admin surface
// is instance-admin-only, tag application is owner-role-or-instance-
// admin, and the probe runs the resolution seam and prints what it
// returns. fakeRbacStore is the seam's test double: in-memory rows for
// the CRUD pins, a canned resolution for the probe.

type fakeRbacStore struct {
	roles   []store.RbacRole
	tags    []store.RbacTag
	members []store.RbacRoleMember
	grants  []store.RbacTagGrant
	objects map[store.ObjectRef]bool
	applied []store.RbacObjectTag

	holds  map[uuid.UUID]bool
	res    store.Resolution
	resErr error

	mirroredGroups []string
	gotRef         store.ObjectRef
	gotCalls       int
}

func (f *fakeRbacStore) CreateRole(_ context.Context, name string) (store.RbacRole, error) {
	for _, r := range f.roles {
		if r.Name == name {
			return store.RbacRole{}, store.ErrAlreadyExists
		}
	}
	r := store.RbacRole{ID: uuid.New(), Name: name}
	f.roles = append(f.roles, r)
	return r, nil
}

func (f *fakeRbacStore) GetRole(_ context.Context, id uuid.UUID) (store.RbacRole, error) {
	for _, r := range f.roles {
		if r.ID == id {
			return r, nil
		}
	}
	return store.RbacRole{}, store.ErrNotFound
}

func (f *fakeRbacStore) ListRoles(_ context.Context) ([]store.RbacRole, error) {
	return f.roles, nil
}

func (f *fakeRbacStore) AddRoleMember(_ context.Context, roleID uuid.UUID, kind store.MemberKind, member string) error {
	f.members = append(f.members, store.RbacRoleMember{RoleID: roleID, Kind: kind, Member: member})
	return nil
}

func (f *fakeRbacStore) RemoveRoleMember(_ context.Context, roleID uuid.UUID, kind store.MemberKind, member string) error {
	kept := f.members[:0]
	for _, m := range f.members {
		if m.RoleID == roleID && m.Kind == kind && m.Member == member {
			continue
		}
		kept = append(kept, m)
	}
	f.members = kept
	return nil
}

func (f *fakeRbacStore) ListRoleMembers(_ context.Context) ([]store.RbacRoleMember, error) {
	return f.members, nil
}

func (f *fakeRbacStore) CreateTag(_ context.Context, name string, ownerRoleID uuid.UUID) (store.RbacTag, error) {
	for _, t := range f.tags {
		if t.Name == name {
			return store.RbacTag{}, store.ErrAlreadyExists
		}
	}
	owner, _ := f.GetRole(context.Background(), ownerRoleID)
	t := store.RbacTag{ID: uuid.New(), Name: name, OwnerRoleID: ownerRoleID, OwnerRoleName: owner.Name}
	f.tags = append(f.tags, t)
	return t, nil
}

func (f *fakeRbacStore) GetTag(_ context.Context, id uuid.UUID) (store.RbacTag, error) {
	for _, t := range f.tags {
		if t.ID == id {
			return t, nil
		}
	}
	return store.RbacTag{}, store.ErrNotFound
}

func (f *fakeRbacStore) ListTags(_ context.Context) ([]store.RbacTag, error) {
	return f.tags, nil
}

func (f *fakeRbacStore) SetTagOwner(_ context.Context, tagID, ownerRoleID uuid.UUID) error {
	owner, err := f.GetRole(context.Background(), ownerRoleID)
	if err != nil {
		return err
	}
	for i, t := range f.tags {
		if t.ID == tagID {
			f.tags[i].OwnerRoleID = ownerRoleID
			f.tags[i].OwnerRoleName = owner.Name
			return nil
		}
	}
	return store.ErrNotFound
}

func (f *fakeRbacStore) SetTagGrant(_ context.Context, tagID uuid.UUID, tier store.Tier, roleID uuid.UUID, granted bool) error {
	if !granted {
		kept := f.grants[:0]
		for _, g := range f.grants {
			if g.TagID == tagID && g.Tier == tier && g.RoleID == roleID {
				continue
			}
			kept = append(kept, g)
		}
		f.grants = kept
		return nil
	}
	role, err := f.GetRole(context.Background(), roleID)
	if err != nil {
		return err
	}
	f.grants = append(f.grants, store.RbacTagGrant{TagID: tagID, Tier: tier, RoleID: roleID, RoleName: role.Name})
	return nil
}

func (f *fakeRbacStore) ListTagGrants(_ context.Context) ([]store.RbacTagGrant, error) {
	return f.grants, nil
}

func (f *fakeRbacStore) ApplyTagToObject(_ context.Context, tagID uuid.UUID, objType store.ObjectType, objectID uuid.UUID) error {
	ref := store.ObjectRef{Type: objType, ID: objectID}
	if !f.objects[ref] {
		return store.ErrNotFound
	}
	f.applied = append(f.applied, store.RbacObjectTag{TagID: tagID, ObjectType: objType, ObjectID: objectID})
	return nil
}

func (f *fakeRbacStore) RemoveTagFromObject(_ context.Context, tagID uuid.UUID, objType store.ObjectType, objectID uuid.UUID) error {
	kept := f.applied[:0]
	for _, a := range f.applied {
		if a.TagID == tagID && a.ObjectType == objType && a.ObjectID == objectID {
			continue
		}
		kept = append(kept, a)
	}
	f.applied = kept
	return nil
}

func (f *fakeRbacStore) ListObjectTags(_ context.Context, objType store.ObjectType, objectID uuid.UUID) ([]store.RbacObjectTag, error) {
	var out []store.RbacObjectTag
	for _, a := range f.applied {
		if a.ObjectType == objType && a.ObjectID == objectID {
			out = append(out, a)
		}
	}
	return out, nil
}

func (f *fakeRbacStore) ObjectExists(_ context.Context, ref store.ObjectRef) (bool, error) {
	return f.objects[ref], nil
}

func (f *fakeRbacStore) MirrorGroups(context.Context, string, []string) error { return nil }

func (f *fakeRbacStore) ListGroupClaims(context.Context, string) ([]string, error) {
	return nil, nil
}

func (f *fakeRbacStore) ListMirroredGroups(context.Context) ([]string, error) {
	return f.mirroredGroups, nil
}

func (f *fakeRbacStore) HoldsRole(_ context.Context, _ string, roleID uuid.UUID) (bool, error) {
	return f.holds[roleID], nil
}

func (f *fakeRbacStore) ResolveCapabilities(_ context.Context, _ string, ref store.ObjectRef) (store.Resolution, error) {
	f.gotCalls++
	f.gotRef = ref
	return f.res, f.resErr
}

// rbacHarness wires the fakes the v5 surface's pins need: the roles seam
// (instance-admin answers + the signed-in users list) and the rbac seam.
func rbacHarness(t *testing.T) (*Resolver, *fakeRoles, *fakeRbacStore) {
	t.Helper()
	roles := &fakeRoles{}
	rbac := &fakeRbacStore{objects: map[store.ObjectRef]bool{}, holds: map[uuid.UUID]bool{}}
	r := &Resolver{
		SystemStore: &fakeSystems{},
		RunStore:    &fakeRuns{},
		GroupStore:  &fakeGroups{},
		RoleStore:   roles,
		RbacStore:   rbac,
	}
	return r, roles, rbac
}

func TestRbacRoleManagementRequiresInstanceAdmin(t *testing.T) {
	r, roles, rbac := rbacHarness(t)
	alice := subjectCtx("alice")

	if _, err := r.Mutation().CreateRbacRole(alice, "operator"); err == nil ||
		!strings.Contains(err.Error(), "creating a role requires the instance admin role") {
		t.Fatalf("CreateRbacRole as non-admin = %v, want the instance-admin reason", err)
	}
	if _, err := r.Mutation().AddRbacRoleMember(alice, uuid.New().String(), model.MemberKindUser, "alice"); err == nil ||
		!strings.Contains(err.Error(), "managing role members requires the instance admin role") {
		t.Fatalf("AddRbacRoleMember as non-admin = %v, want the instance-admin reason", err)
	}

	roles.isAdmin = true
	if _, err := r.Mutation().CreateRbacRole(alice, "operator"); err != nil {
		t.Fatalf("CreateRbacRole as admin: %v", err)
	}
	if _, err := r.Mutation().CreateRbacRole(alice, "operator"); err == nil ||
		!strings.Contains(err.Error(), `role "operator" already exists`) {
		t.Fatalf("duplicate CreateRbacRole = %v, want the already-exists reason", err)
	}
	if len(rbac.roles) != 1 || rbac.roles[0].Name != "operator" {
		t.Errorf("roles = %v, want the one created", rbac.roles)
	}
}

func TestRbacAddRoleMemberChecksTheRoster(t *testing.T) {
	r, roles, rbac := rbacHarness(t)
	roles.isAdmin = true
	alice := subjectCtx("alice")

	role, err := r.Mutation().CreateRbacRole(alice, "operator")
	if err != nil {
		t.Fatal(err)
	}
	// The user member must have signed in (the loud-reference
	// convention); the roster carries alice only.
	if _, err := r.Mutation().AddRbacRoleMember(alice, role.ID, model.MemberKindUser, "nobody"); err == nil ||
		!strings.Contains(err.Error(), "user not found") {
		t.Fatalf("AddRbacRoleMember(unknown user) = %v, want 'user not found'", err)
	}
	if _, err := r.Mutation().AddRbacRoleMember(alice, role.ID, model.MemberKindUser, "alice"); err != nil {
		t.Fatalf("AddRbacRoleMember(alice): %v", err)
	}
	// A group member is the mirrored name — free-form, effective when a
	// login carries it.
	if _, err := r.Mutation().AddRbacRoleMember(alice, role.ID, model.MemberKindGroup, "test-teams"); err != nil {
		t.Fatalf("AddRbacRoleMember(group): %v", err)
	}
	if len(rbac.members) != 2 {
		t.Errorf("members = %v, want the user and the group", rbac.members)
	}
	// An unknown role is loud.
	if _, err := r.Mutation().AddRbacRoleMember(alice, uuid.New().String(), model.MemberKindUser, "alice"); err == nil ||
		!strings.Contains(err.Error(), "role not found") {
		t.Fatalf("AddRbacRoleMember(unknown role) = %v, want 'role not found'", err)
	}
}

func TestRbacTagApplicationIsOwnerOrInstanceAdmin(t *testing.T) {
	r, roles, rbac := rbacHarness(t)
	ownerRole := store.RbacRole{ID: uuid.New(), Name: "avi-test-engineer"}
	rbac.roles = []store.RbacRole{ownerRole}
	tag := store.RbacTag{ID: uuid.New(), Name: "flight", OwnerRoleID: ownerRole.ID, OwnerRoleName: ownerRole.Name}
	rbac.tags = []store.RbacTag{tag}
	runID := uuid.New()
	rbac.objects[store.ObjectRef{Type: store.ObjectRun, ID: runID}] = true
	bob := subjectCtx("bob")

	// Neither the owner nor an instance admin: refused, and the reason
	// names the owner role.
	if _, err := r.Mutation().ApplyRbacTag(bob, tag.ID.String(), model.TaggableObjectRun, runID.String()); err == nil ||
		!strings.Contains(err.Error(), "applying this tag requires the avi-test-engineer role") {
		t.Fatalf("ApplyRbacTag as non-owner = %v, want the owner-role reason", err)
	}
	if _, err := r.Mutation().RemoveRbacTag(bob, tag.ID.String(), model.TaggableObjectRun, runID.String()); err == nil ||
		!strings.Contains(err.Error(), "removing this tag requires the avi-test-engineer role") {
		t.Fatalf("RemoveRbacTag as non-owner = %v, want the owner-role reason", err)
	}

	// The owner role applies it (directly or via a mirrored group — the
	// HoldsRole seam answers for both).
	rbac.holds[ownerRole.ID] = true
	if ok, err := r.Mutation().ApplyRbacTag(bob, tag.ID.String(), model.TaggableObjectRun, runID.String()); err != nil || !ok {
		t.Fatalf("ApplyRbacTag as owner = (%v, %v), want (true, nil)", ok, err)
	}
	if len(rbac.applied) != 1 {
		t.Errorf("applied = %v, want the one application", rbac.applied)
	}

	// An instance admin applies any tag (the hold is irrelevant).
	rbac.holds = map[uuid.UUID]bool{}
	roles.isAdmin = true
	carol := subjectCtx("carol")
	if ok, err := r.Mutation().ApplyRbacTag(carol, tag.ID.String(), model.TaggableObjectRun, runID.String()); err != nil || !ok {
		t.Fatalf("ApplyRbacTag as instance admin = (%v, %v), want (true, nil)", ok, err)
	}

	// The bootstrap subject is exempt by construction.
	if ok, err := r.Mutation().ApplyRbacTag(subjectCtx(auth.BootstrapSubject), tag.ID.String(),
		model.TaggableObjectRun, runID.String()); err != nil || !ok {
		t.Fatalf("ApplyRbacTag as bootstrap = (%v, %v), want (true, nil)", ok, err)
	}

	// An unknown tag or object is loud.
	if _, err := r.Mutation().ApplyRbacTag(bob, uuid.New().String(), model.TaggableObjectRun, runID.String()); err == nil ||
		!strings.Contains(err.Error(), "tag not found") {
		t.Fatalf("ApplyRbacTag(unknown tag) = %v, want 'tag not found'", err)
	}
	if _, err := r.Mutation().ApplyRbacTag(bob, tag.ID.String(), model.TaggableObjectRun, uuid.New().String()); err == nil ||
		!strings.Contains(err.Error(), "run not found") {
		t.Fatalf("ApplyRbacTag(unknown run) = %v, want 'run not found'", err)
	}
}

func TestCapabilityProbeRunsTheResolution(t *testing.T) {
	r, roles, rbac := rbacHarness(t)
	roles.isAdmin = true
	sysID := uuid.New()
	runID := uuid.New()
	rbac.objects[store.ObjectRef{Type: store.ObjectRun, ID: runID}] = true

	// The canned resolution: a reviewer grant on the object's own tag
	// and an inherited viewer tag — the probe prints exactly what the
	// seam returned.
	rbac.res = store.Resolution{
		Subject: "alice",
		Tags: []store.TagHit{
			{TagID: uuid.New(), Name: "flight"},
			{TagID: uuid.New(), Name: "acceptance", InheritedFrom: &store.ObjectRef{Type: store.ObjectSystem, ID: sysID}},
		},
		Grants: []store.GrantHit{{
			TagName: "flight", Tier: store.TierReviewer,
			RoleID: uuid.New(), RoleName: "copilot-role",
			Direct: true, Groups: []string{"test-teams"},
		}},
		Tiers:        map[store.Tier]bool{store.TierReviewer: true},
		Capabilities: map[store.Capability]bool{store.CapCreateAnnotation: true, store.CapReviewLifecycle: true},
	}
	// The inherited tag's ancestor names through the system store.
	r.SystemStore = &fakeSystems{systems: []store.System{{ID: sysID, Name: "pathfinder"}}}

	probe, err := r.Query().CapabilityProbe(subjectCtx("pilot"), "alice",
		model.TaggableObjectRun, runID.String())
	if err != nil {
		t.Fatalf("CapabilityProbe: %v", err)
	}
	if probe.Subject != "alice" || probe.FullAccess {
		t.Errorf("probe = %+v, want alice without FullAccess", probe)
	}
	if len(probe.Tags) != 2 || probe.Tags[0].Name != "flight" ||
		probe.Tags[1].InheritedFrom == nil || *probe.Tags[1].InheritedFrom != "system: pathfinder" {
		t.Errorf("probe tags = %+v, want flight own + acceptance from system: pathfinder", probe.Tags)
	}
	if len(probe.Tiers) != 5 {
		t.Fatalf("probe tiers = %d, want all five", len(probe.Tiers))
	}
	var reviewerGranted, uploaderGranted bool
	for _, pt := range probe.Tiers {
		switch pt.Tier {
		case model.TierReviewer:
			reviewerGranted = pt.Granted
			if len(pt.Grants) != 1 || pt.Grants[0].RoleName != "copilot-role" ||
				!pt.Grants[0].Direct || len(pt.Grants[0].Groups) != 1 {
				t.Errorf("reviewer grants = %+v, want the one held grant", pt.Grants)
			}
		case model.TierUploader:
			uploaderGranted = pt.Granted
		}
	}
	if !reviewerGranted || uploaderGranted {
		t.Errorf("granted: reviewer=%v uploader=%v, want reviewer only", reviewerGranted, uploaderGranted)
	}
	if len(probe.Capabilities) != 2 || probe.Capabilities[0] != string(store.CapCreateAnnotation) {
		t.Errorf("capabilities = %v, want the union", probe.Capabilities)
	}

	// The loud references: an unknown subject and an unknown object.
	if _, err := r.Query().CapabilityProbe(subjectCtx("pilot"), "nobody",
		model.TaggableObjectRun, runID.String()); err == nil ||
		!strings.Contains(err.Error(), "user not found") {
		t.Fatalf("CapabilityProbe(unknown subject) = %v, want 'user not found'", err)
	}
	if _, err := r.Query().CapabilityProbe(subjectCtx("pilot"), "alice",
		model.TaggableObjectRun, uuid.New().String()); err == nil ||
		!strings.Contains(err.Error(), "run not found") {
		t.Fatalf("CapabilityProbe(unknown object) = %v, want 'run not found'", err)
	}
	// The gate: non-admins cannot probe.
	roles.isAdmin = false
	if _, err := r.Query().CapabilityProbe(subjectCtx("carol"), "alice",
		model.TaggableObjectRun, runID.String()); err == nil ||
		!strings.Contains(err.Error(), "probing capabilities requires the instance admin role") {
		t.Fatalf("CapabilityProbe as non-admin = %v, want the instance-admin reason", err)
	}
}

func TestRbacResolutionErrorSurfaces(t *testing.T) {
	r, roles, rbac := rbacHarness(t)
	roles.isAdmin = true
	runID := uuid.New()
	rbac.objects[store.ObjectRef{Type: store.ObjectRun, ID: runID}] = true
	rbac.resErr = errors.New("boom")

	// The resolution's failure rides the shipped internal-error idiom:
	// the detail goes to the log, the client gets the generic message.
	if _, err := r.Query().CapabilityProbe(subjectCtx("pilot"), "alice",
		model.TaggableObjectRun, runID.String()); err == nil ||
		!strings.Contains(err.Error(), "internal server error") {
		t.Fatalf("CapabilityProbe with a failing seam = %v, want the internal error", err)
	}
}
