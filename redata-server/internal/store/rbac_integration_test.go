package store

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
)

// The v5 model's persistence pins (design.md): the CRUD round trips, the
// group-claim mirror's replace semantics, the owner-role check, and the
// union resolution against real rows — the chain walk (a system's tags
// reach its runs, a group's tags reach its systems), the nearest-first
// dedup, and the instance-admin FullAccess. Like the rest of the suite
// they need REDATA_TEST_POSTGRES_URL and skip without it.

func cleanRbacTables(t *testing.T, p *Postgres) {
	t.Helper()
	if _, err := p.pool.Exec(context.Background(),
		`TRUNCATE redata_rbac_object_tags, redata_rbac_tag_grants, redata_rbac_tags,
		  redata_rbac_role_members, redata_rbac_group_claims, redata_rbac_roles CASCADE`); err != nil {
		t.Fatalf("truncating rbac tables: %v", err)
	}
}

// seedRbacModel builds the fixture the resolution pins walk: a root group
// holding a child group, a system in the child, a run on the system, and
// the roles/tags/grants over them.
func seedRbacModel(t *testing.T, p *Postgres) (
	rootID, childID, sysID, runID uuid.UUID,
	writerRole, viewerRole RbacRole,
	writerTag, viewerTag RbacTag,
) {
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
	sys, err := p.CreateSystem(ctx, "pathfinder")
	if err != nil {
		t.Fatalf("CreateSystem: %v", err)
	}
	sysID = sys.ID
	if _, err := p.pool.Exec(ctx,
		`UPDATE redata_systems SET group_id = $1 WHERE system_id = $2`, childID, sysID); err != nil {
		t.Fatalf("grouping system: %v", err)
	}
	run, err := p.CreateRun(ctx, "pf07", &sysID)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	runID = run.ID

	writer, err := p.CreateRole(ctx, "test-writer")
	if err != nil {
		t.Fatalf("CreateRole: %v", err)
	}
	writerRole = writer
	viewer, err := p.CreateRole(ctx, "test-viewer")
	if err != nil {
		t.Fatalf("CreateRole: %v", err)
	}
	viewerRole = viewer
	flight, err := p.CreateTag(ctx, "flight", writerRole.ID)
	if err != nil {
		t.Fatalf("CreateTag: %v", err)
	}
	writerTag = flight
	acceptance, err := p.CreateTag(ctx, "acceptance", viewerRole.ID)
	if err != nil {
		t.Fatalf("CreateTag: %v", err)
	}
	viewerTag = acceptance
	return rootID, childID, sysID, runID, writerRole, viewerRole, writerTag, viewerTag
}

func TestRbacCrudRoundTrips(t *testing.T) {
	p := openTestStore(t)
	cleanRbacTables(t, p)
	cleanAuthTables(t, p)
	ctx := context.Background()

	role, err := p.CreateRole(ctx, "operator")
	if err != nil {
		t.Fatalf("CreateRole: %v", err)
	}
	roles, err := p.ListRoles(ctx)
	if err != nil || len(roles) != 1 || roles[0].Name != "operator" {
		t.Fatalf("ListRoles = %v, %v", roles, err)
	}
	if _, err := p.CreateRole(ctx, "operator"); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("duplicate CreateRole = %v, want ErrAlreadyExists", err)
	}

	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	if err := p.AddRoleMember(ctx, role.ID, MemberUser, "alice"); err != nil {
		t.Fatalf("AddRoleMember: %v", err)
	}
	// Idempotent: re-adding changes nothing.
	if err := p.AddRoleMember(ctx, role.ID, MemberUser, "alice"); err != nil {
		t.Fatalf("AddRoleMember (repeat): %v", err)
	}
	if err := p.AddRoleMember(ctx, role.ID, MemberGroup, "range-safety"); err != nil {
		t.Fatalf("AddRoleMember (group): %v", err)
	}
	members, err := p.ListRoleMembers(ctx)
	if err != nil || len(members) != 2 {
		t.Fatalf("ListRoleMembers = %v, %v", members, err)
	}
	if err := p.RemoveRoleMember(ctx, role.ID, MemberUser, "alice"); err != nil {
		t.Fatalf("RemoveRoleMember: %v", err)
	}
	// Idempotent: removing what is not there is not an error.
	if err := p.RemoveRoleMember(ctx, role.ID, MemberUser, "alice"); err != nil {
		t.Fatalf("RemoveRoleMember (repeat): %v", err)
	}

	tag, err := p.CreateTag(ctx, "flight", role.ID)
	if err != nil {
		t.Fatalf("CreateTag: %v", err)
	}
	if tag.OwnerRoleName != "operator" {
		t.Errorf("tag owner = %q, want operator", tag.OwnerRoleName)
	}
	if _, err := p.CreateTag(ctx, "flight", role.ID); !errors.Is(err, ErrAlreadyExists) {
		t.Fatalf("duplicate CreateTag = %v, want ErrAlreadyExists", err)
	}
	if err := p.SetTagGrant(ctx, tag.ID, TierUploader, role.ID, true); err != nil {
		t.Fatalf("SetTagGrant: %v", err)
	}
	grants, err := p.ListTagGrants(ctx)
	if err != nil || len(grants) != 1 || grants[0].Tier != TierUploader {
		t.Fatalf("ListTagGrants = %v, %v", grants, err)
	}
	if err := p.SetTagGrant(ctx, tag.ID, TierUploader, role.ID, false); err != nil {
		t.Fatalf("SetTagGrant (revoke): %v", err)
	}
	grants, err = p.ListTagGrants(ctx)
	if err != nil || len(grants) != 0 {
		t.Fatalf("ListTagGrants after revoke = %v, %v", grants, err)
	}

	// The owner re-points (the admin page's owner select).
	other, err := p.CreateRole(ctx, "avi-test-engineer")
	if err != nil {
		t.Fatalf("CreateRole: %v", err)
	}
	if err := p.SetTagOwner(ctx, tag.ID, other.ID); err != nil {
		t.Fatalf("SetTagOwner: %v", err)
	}
	tag, err = p.GetTag(ctx, tag.ID)
	if err != nil || tag.OwnerRoleName != "avi-test-engineer" {
		t.Fatalf("GetTag after re-point = %+v, %v", tag, err)
	}
}

func TestRbacMirrorGroupsReplacesOnLogin(t *testing.T) {
	p := openTestStore(t)
	cleanRbacTables(t, p)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	// The claim is the source of truth: the mirror replaces on every
	// login — names arrive, then a changed membership narrows them, then
	// an absent claim (nil) clears them.
	if err := p.MirrorGroups(ctx, "alice", []string{"test-teams", "range-safety"}); err != nil {
		t.Fatalf("MirrorGroups: %v", err)
	}
	names, err := p.ListGroupClaims(ctx, "alice")
	if err != nil || len(names) != 2 || names[0] != "range-safety" || names[1] != "test-teams" {
		t.Fatalf("ListGroupClaims = %v, %v", names, err)
	}
	if err := p.MirrorGroups(ctx, "alice", []string{"test-teams"}); err != nil {
		t.Fatalf("MirrorGroups (narrow): %v", err)
	}
	names, _ = p.ListGroupClaims(ctx, "alice")
	if len(names) != 1 || names[0] != "test-teams" {
		t.Fatalf("ListGroupClaims after narrow = %v, want test-teams only", names)
	}
	if err := p.MirrorGroups(ctx, "alice", nil); err != nil {
		t.Fatalf("MirrorGroups (clear): %v", err)
	}
	names, _ = p.ListGroupClaims(ctx, "alice")
	if len(names) != 0 {
		t.Fatalf("ListGroupClaims after clear = %v, want none", names)
	}
}

func TestRbacHoldsRoleDirectAndViaGroup(t *testing.T) {
	p := openTestStore(t)
	cleanRbacTables(t, p)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	role, err := p.CreateRole(ctx, "test-teams-role")
	if err != nil {
		t.Fatalf("CreateRole: %v", err)
	}
	holds, err := p.HoldsRole(ctx, "alice", role.ID)
	if err != nil || holds {
		t.Fatalf("HoldsRole = %v, %v, want false", holds, err)
	}
	if err := p.AddRoleMember(ctx, role.ID, MemberGroup, "test-teams"); err != nil {
		t.Fatalf("AddRoleMember: %v", err)
	}
	// Not yet: the group name has not been claimed by a login.
	holds, _ = p.HoldsRole(ctx, "alice", role.ID)
	if holds {
		t.Fatal("HoldsRole = true before the claim mirrors, want false")
	}
	if err := p.MirrorGroups(ctx, "alice", []string{"test-teams"}); err != nil {
		t.Fatalf("MirrorGroups: %v", err)
	}
	holds, err = p.HoldsRole(ctx, "alice", role.ID)
	if err != nil || !holds {
		t.Fatalf("HoldsRole = %v, %v, want true via the group", holds, err)
	}
	// The direct attachment holds too.
	if err := p.AddRoleMember(ctx, role.ID, MemberUser, "alice"); err != nil {
		t.Fatalf("AddRoleMember: %v", err)
	}
	holds, _ = p.HoldsRole(ctx, "alice", role.ID)
	if !holds {
		t.Fatal("HoldsRole = false for the direct attachment, want true")
	}
}

func TestRbacResolveCapabilitiesWalksTheChain(t *testing.T) {
	p := openTestStore(t)
	cleanRbacTables(t, p)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	_, _, sysID, runID, writerRole, viewerRole, writerTag, viewerTag := seedRbacModel(t, p)

	// alice holds the writer role directly and the viewer role via the
	// child group's mirrored name.
	if err := p.AddRoleMember(ctx, writerRole.ID, MemberUser, "alice"); err != nil {
		t.Fatalf("AddRoleMember: %v", err)
	}
	if err := p.AddRoleMember(ctx, viewerRole.ID, MemberGroup, "test-teams"); err != nil {
		t.Fatalf("AddRoleMember: %v", err)
	}
	if err := p.MirrorGroups(ctx, "alice", []string{"test-teams"}); err != nil {
		t.Fatalf("MirrorGroups: %v", err)
	}
	// The writer tag sits on the system (uploader + editor tiers); the
	// viewer tag sits on the run itself (viewer tier).
	if err := p.SetTagGrant(ctx, writerTag.ID, TierUploader, writerRole.ID, true); err != nil {
		t.Fatalf("SetTagGrant: %v", err)
	}
	if err := p.SetTagGrant(ctx, writerTag.ID, TierEditor, writerRole.ID, true); err != nil {
		t.Fatalf("SetTagGrant: %v", err)
	}
	if err := p.SetTagGrant(ctx, viewerTag.ID, TierViewer, viewerRole.ID, true); err != nil {
		t.Fatalf("SetTagGrant: %v", err)
	}
	if err := p.ApplyTagToObject(ctx, writerTag.ID, ObjectSystem, sysID); err != nil {
		t.Fatalf("ApplyTagToObject (system): %v", err)
	}
	if err := p.ApplyTagToObject(ctx, viewerTag.ID, ObjectRun, runID); err != nil {
		t.Fatalf("ApplyTagToObject (run): %v", err)
	}

	// The run's resolution: the run's own viewer tag plus the system's
	// writer tag (inherited), unioned — viewer + uploader + editor.
	res, err := p.ResolveCapabilities(ctx, "alice", ObjectRef{Type: ObjectRun, ID: runID})
	if err != nil {
		t.Fatalf("ResolveCapabilities: %v", err)
	}
	if res.Has(CapCreateAnnotation) || res.Has(CapReviewLifecycle) {
		t.Errorf("capabilities = %v, want no reviewer-branch capability", res.Capabilities)
	}
	if !res.Has(CapCreateRun) || !res.Has(CapRenameRun) || !res.Has(CapRunProperties) {
		t.Errorf("capabilities = %v, want the uploader+editor union", res.Capabilities)
	}
	if len(res.Tags) != 2 {
		t.Errorf("tags = %v, want the run's own and the system's", res.Tags)
	}
	// The chain walk: the run's own tag first, the system's tag
	// inherited from the system.
	if len(res.Tags) == 2 && res.Tags[0].Name != "acceptance" {
		t.Errorf("tags[0] = %q, want the run's own acceptance", res.Tags[0].Name)
	}
	if len(res.Tags) == 2 && (res.Tags[1].InheritedFrom == nil || res.Tags[1].InheritedFrom.Type != ObjectSystem) {
		t.Errorf("tags[1] = %+v, want inherited from the system", res.Tags[1])
	}
	// The ways: the writer role is direct, the viewer role via the group.
	if len(res.Grants) != 3 {
		t.Fatalf("grants = %v, want three (viewer, uploader, editor)", res.Grants)
	}

	// The system's own resolution: the writer tag (its own) — the run's
	// viewer tag does not climb.
	sysRes, err := p.ResolveCapabilities(ctx, "alice", ObjectRef{Type: ObjectSystem, ID: sysID})
	if err != nil {
		t.Fatalf("ResolveCapabilities (system): %v", err)
	}
	if !sysRes.Has(CapCreateRun) || !sysRes.Has(CapRenameRun) {
		t.Errorf("system capabilities = %v, want the uploader+editor union", sysRes.Capabilities)
	}
	for _, hit := range sysRes.Tags {
		if hit.Name == "acceptance" {
			t.Error("the run's tag climbed to the system, want the chain one-way")
		}
	}

	// Untagged: a fresh run on an ungrouped system resolves to nothing.
	lone, err := p.CreateSystem(ctx, "lone")
	if err != nil {
		t.Fatalf("CreateSystem: %v", err)
	}
	loneRun, err := p.CreateRun(ctx, "lone run", &lone.ID)
	if err != nil {
		t.Fatalf("CreateRun: %v", err)
	}
	loneRes, err := p.ResolveCapabilities(ctx, "alice", ObjectRef{Type: ObjectRun, ID: loneRun.ID})
	if err != nil {
		t.Fatalf("ResolveCapabilities (untagged): %v", err)
	}
	if len(loneRes.Tags) != 0 || loneRes.Has(CapCreateRun) {
		t.Errorf("untagged resolution = %+v, want nothing", loneRes)
	}

	// The instance admin resolves to FullAccess (the seeded row's shape).
	if _, err := p.pool.Exec(ctx,
		`INSERT INTO redata_auth_roles (subject, role, scope_type)
		 VALUES ('alice', 'admin', 'instance')`); err != nil {
		t.Fatalf("seeding the instance admin: %v", err)
	}
	adminRes, err := p.ResolveCapabilities(ctx, "alice", ObjectRef{Type: ObjectRun, ID: runID})
	if err != nil {
		t.Fatalf("ResolveCapabilities (admin): %v", err)
	}
	if !adminRes.FullAccess || !adminRes.Has(CapDeleteRun) || !adminRes.Has(CapCreateAnnotation) {
		t.Errorf("admin resolution = %+v, want FullAccess", adminRes)
	}

	// An unknown object is ErrNotFound (the loud-reference convention) —
	// probed with a subject that holds nothing, so the walk runs.
	if _, err := p.ResolveCapabilities(ctx, "bob", ObjectRef{Type: ObjectRun, ID: uuid.New()}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("ResolveCapabilities (unknown run) = %v, want ErrNotFound", err)
	}
	// Applying a tag to an unknown object is ErrNotFound too.
	if err := p.ApplyTagToObject(ctx, writerTag.ID, ObjectSystem, uuid.New()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("ApplyTagToObject (unknown system) = %v, want ErrNotFound", err)
	}
}

func TestRbacNearestTagApplicationWins(t *testing.T) {
	p := openTestStore(t)
	cleanRbacTables(t, p)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	_, _, sysID, runID, writerRole, _, writerTag, _ := seedRbacModel(t, p)
	if err := p.AddRoleMember(ctx, writerRole.ID, MemberUser, "alice"); err != nil {
		t.Fatalf("AddRoleMember: %v", err)
	}
	if err := p.SetTagGrant(ctx, writerTag.ID, TierUploader, writerRole.ID, true); err != nil {
		t.Fatalf("SetTagGrant: %v", err)
	}
	// The same tag on both the run and its system: the union does not
	// double-count, and the probe names one source — the nearest.
	if err := p.ApplyTagToObject(ctx, writerTag.ID, ObjectSystem, sysID); err != nil {
		t.Fatalf("ApplyTagToObject (system): %v", err)
	}
	if err := p.ApplyTagToObject(ctx, writerTag.ID, ObjectRun, runID); err != nil {
		t.Fatalf("ApplyTagToObject (run): %v", err)
	}
	res, err := p.ResolveCapabilities(ctx, "alice", ObjectRef{Type: ObjectRun, ID: runID})
	if err != nil {
		t.Fatalf("ResolveCapabilities: %v", err)
	}
	if len(res.Tags) != 1 {
		t.Fatalf("tags = %v, want the one deduplicated", res.Tags)
	}
	if res.Tags[0].InheritedFrom != nil {
		t.Errorf("tag = %+v, want the run's own application to win", res.Tags[0])
	}
	if !res.Has(CapCreateRun) {
		t.Errorf("capabilities = %v, want the uploader tier", res.Capabilities)
	}
}

func TestRbacGroupTagsReachTheSystemsRuns(t *testing.T) {
	p := openTestStore(t)
	cleanRbacTables(t, p)
	cleanAuthTables(t, p)
	ctx := context.Background()

	if err := p.UpsertAuthUser(ctx, "alice", "alice@example.com", "Alice"); err != nil {
		t.Fatalf("UpsertAuthUser: %v", err)
	}
	_, _, sysID, runID, writerRole, _, writerTag, _ := seedRbacModel(t, p)
	if err := p.AddRoleMember(ctx, writerRole.ID, MemberUser, "alice"); err != nil {
		t.Fatalf("AddRoleMember: %v", err)
	}
	if err := p.SetTagGrant(ctx, writerTag.ID, TierUploader, writerRole.ID, true); err != nil {
		t.Fatalf("SetTagGrant: %v", err)
	}
	// The tag sits on the ROOT group: it reaches the child (its parent)
	// and the system's runs through the chain.
	if err := p.ApplyTagToObject(ctx, writerTag.ID, ObjectGroup, p.rootOf(t, sysID)); err != nil {
		t.Fatalf("ApplyTagToObject (group): %v", err)
	}
	runRes, err := p.ResolveCapabilities(ctx, "alice", ObjectRef{Type: ObjectRun, ID: runID})
	if err != nil {
		t.Fatalf("ResolveCapabilities (run): %v", err)
	}
	if !runRes.Has(CapCreateRun) {
		t.Errorf("run capabilities = %v, want the group's tag to reach it", runRes.Capabilities)
	}
	if len(runRes.Tags) != 1 || runRes.Tags[0].InheritedFrom == nil ||
		runRes.Tags[0].InheritedFrom.Type != ObjectGroup {
		t.Errorf("tags = %v, want one inherited from a group", runRes.Tags)
	}
	// The group's own resolution carries it directly.
	groupID := p.rootOf(t, sysID)
	groupRes, err := p.ResolveCapabilities(ctx, "alice", ObjectRef{Type: ObjectGroup, ID: groupID})
	if err != nil {
		t.Fatalf("ResolveCapabilities (group): %v", err)
	}
	if !groupRes.Has(CapCreateRun) || groupRes.Tags[0].InheritedFrom != nil {
		t.Errorf("group resolution = %+v, want the tag as its own", groupRes)
	}
}

// rootOf walks the system's group chain up to the root (the seed's child
// group's parent) — the group-tag pin applies the tag at the root.
func (p *Postgres) rootOf(t *testing.T, sysID uuid.UUID) uuid.UUID {
	t.Helper()
	var groupID *uuid.UUID
	if err := p.pool.QueryRow(context.Background(),
		`SELECT group_id FROM redata_systems WHERE system_id = $1`, sysID).Scan(&groupID); err != nil {
		t.Fatalf("looking up the system's group: %v", err)
	}
	if groupID == nil {
		t.Fatal("the seeded system has no group")
	}
	var parent *uuid.UUID
	if err := p.pool.QueryRow(context.Background(),
		`SELECT parent_id FROM redata_system_groups WHERE group_id = $1`, *groupID).Scan(&parent); err != nil {
		t.Fatalf("looking up the group's parent: %v", err)
	}
	if parent == nil {
		return *groupID
	}
	return *parent
}
