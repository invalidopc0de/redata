package store

import (
	"testing"

	"github.com/google/uuid"
)

// The union resolution's pins (design.md: "Tier semantics", "Enforcement").
// Pure: these decide without a database — the store loads the rows, the
// resolution combines them. The integration pins (the chain walk, the
// dedup, the mirroring) live in rbac_integration_test.go.

func TestTierCapabilitiesIsTheConfirmedMapping(t *testing.T) {
	// The confirmed capability mapping (design.md): the bundles read
	// cumulatively as the table writes them — reviewer and uploader hang
	// off viewer, editor off uploader, admin off editor. Reviewer is the
	// parallel branch: editor does not grant it, and it grants no upload.
	cases := []struct {
		tier Tier
		want []Capability
	}{
		{TierViewer, nil},
		{TierReviewer, []Capability{CapCreateAnnotation, CapReviewLifecycle}},
		{TierUploader, []Capability{CapIngestPush, CapUploadArtifact, CapCreateRun}},
		{TierEditor, []Capability{
			CapIngestPush, CapUploadArtifact, CapCreateRun,
			CapRenameRun, CapRunProperties,
		}},
		{TierAdmin, []Capability{
			CapIngestPush, CapUploadArtifact, CapCreateRun,
			CapRenameRun, CapRunProperties,
			CapDeleteRun, CapManageTagGrants, CapDeleteAnnotation,
		}},
	}
	for _, c := range cases {
		got := tierCapabilities(c.tier)
		if len(got) != len(c.want) {
			t.Errorf("tierCapabilities(%s) = %v, want %v", c.tier, got, c.want)
			continue
		}
		for i := range got {
			if got[i] != c.want[i] {
				t.Errorf("tierCapabilities(%s) = %v, want %v", c.tier, got, c.want)
				break
			}
		}
	}
}

func TestResolutionUnionsEveryGrantedTier(t *testing.T) {
	// The union semantics: a role granted viewer on one tag and reviewer
	// on another holds BOTH — the effective permission is the union of
	// every tier on the object's tags, never the nearest grant alone.
	tagA := uuid.New()
	tagB := uuid.New()
	role := uuid.New()
	roles := []subjectRole{{roleID: role, name: "copilot-role", direct: true}}
	tags := []TagHit{{TagID: tagA, Name: "flight"}, {TagID: tagB, Name: "acceptance"}}
	grants := []tagGrantRow{
		{tagID: tagA, tier: TierViewer, roleID: role},
		{tagID: tagB, tier: TierReviewer, roleID: role},
	}

	res := resolveCapabilities("alice", roles, tags, grants)
	if !res.Tiers[TierViewer] || !res.Tiers[TierReviewer] {
		t.Errorf("tiers = %v, want viewer and reviewer", res.Tiers)
	}
	if !res.Has(CapCreateAnnotation) || !res.Has(CapReviewLifecycle) {
		t.Errorf("capabilities = %v, want the reviewer bundle", res.Capabilities)
	}
	if res.Has(CapCreateRun) || res.Has(CapDeleteRun) {
		t.Errorf("capabilities = %v, want no upload or admin capability", res.Capabilities)
	}
	if len(res.Grants) != 2 {
		t.Errorf("grants = %v, want both", res.Grants)
	}
}

func TestResolutionTiersAreIndependentBranches(t *testing.T) {
	// Reviewer is the parallel branch: the editor bundle carries the
	// upload chain but not annotations or reviews; the uploader bundle
	// carries uploads but not reviews. Nobody gains a branch by accident
	// of holding the other.
	tag := uuid.New()

	editorRole := uuid.New()
	ed := resolveCapabilities("alice",
		[]subjectRole{{roleID: editorRole, name: "r", direct: true}},
		[]TagHit{{TagID: tag, Name: "t"}},
		[]tagGrantRow{{tagID: tag, tier: TierEditor, roleID: editorRole}},
	)
	if !ed.Has(CapCreateRun) || !ed.Has(CapRenameRun) || !ed.Has(CapRunProperties) {
		t.Errorf("editor bundle = %v, want the upload chain plus rename and properties", ed.Capabilities)
	}
	if ed.Has(CapCreateAnnotation) || ed.Has(CapReviewLifecycle) {
		t.Errorf("editor bundle = %v, want no reviewer-branch capability", ed.Capabilities)
	}

	upRole := uuid.New()
	up := resolveCapabilities("alice",
		[]subjectRole{{roleID: upRole, name: "u", direct: true}},
		[]TagHit{{TagID: tag, Name: "t"}},
		[]tagGrantRow{{tagID: tag, tier: TierUploader, roleID: upRole}},
	)
	if !up.Has(CapCreateRun) || !up.Has(CapUploadArtifact) {
		t.Errorf("uploader bundle = %v, want the upload chain", up.Capabilities)
	}
	if up.Has(CapRenameRun) || up.Has(CapCreateAnnotation) {
		t.Errorf("uploader bundle = %v, want no editor or reviewer capability", up.Capabilities)
	}
}

func TestResolutionUntaggedObjectGrantsNothing(t *testing.T) {
	// Untagged objects: no tags, no grants, no capabilities — the
	// untagged admin-only rule falls out (only FullAccess identities
	// pass a write there).
	res := resolveCapabilities("alice",
		[]subjectRole{{roleID: uuid.New(), name: "r", direct: true}},
		nil,
		[]tagGrantRow{{tagID: uuid.New(), tier: TierAdmin, roleID: uuid.New()}},
	)
	if len(res.Tags) != 0 || len(res.Grants) != 0 {
		t.Errorf("resolution = %+v, want no tags and no grants", res)
	}
	for _, cap := range capabilityOrder {
		if res.Has(cap) {
			t.Errorf("Has(%s) = true on an untagged object, want false", cap)
		}
	}
}

func TestResolutionFullAccessHoldsEverything(t *testing.T) {
	res := Resolution{Subject: "admin", FullAccess: true}
	for _, cap := range capabilityOrder {
		if !res.Has(cap) {
			t.Errorf("Has(%s) = false under FullAccess, want true", cap)
		}
	}
	for _, tier := range Tiers {
		if !res.HoldsTier(tier) {
			t.Errorf("HoldsTier(%s) = false under FullAccess, want true", tier)
		}
	}
	if got := res.CapabilityList(); len(got) != len(capabilityOrder) {
		t.Errorf("CapabilityList = %v, want the full order", got)
	}
}

func TestResolutionRecordsHowTheSubjectHoldsTheRole(t *testing.T) {
	// The ways: a direct attachment reads direct; a mirrored group
	// carrying the role reads via the group names.
	tag := uuid.New()
	role := uuid.New()
	roles := []subjectRole{{
		roleID: role,
		name:   "test-teams-role",
		groups: []string{"range-safety", "test-teams"},
	}}
	res := resolveCapabilities("alice", roles,
		[]TagHit{{TagID: tag, Name: "flight"}},
		[]tagGrantRow{{tagID: tag, tier: TierUploader, roleID: role}},
	)
	if len(res.Grants) != 1 {
		t.Fatalf("grants = %v, want one", res.Grants)
	}
	g := res.Grants[0]
	if g.Direct || len(g.Groups) != 2 || g.Groups[0] != "range-safety" {
		t.Errorf("grant ways = %+v, want the two mirrored groups", g)
	}
	if g.RoleName != "test-teams-role" || g.TagName != "flight" || g.Tier != TierUploader {
		t.Errorf("grant = %+v, want the role and tag named", g)
	}
}

func TestResolutionIgnoresGrantsForRolesTheSubjectDoesNotHold(t *testing.T) {
	tag := uuid.New()
	res := resolveCapabilities("alice",
		[]subjectRole{{roleID: uuid.New(), name: "other", direct: true}},
		[]TagHit{{TagID: tag, Name: "flight"}},
		[]tagGrantRow{{tagID: tag, tier: TierAdmin, roleID: uuid.New()}},
	)
	if len(res.Grants) != 0 || len(res.Tiers) != 0 {
		t.Errorf("resolution = %+v, want nothing held", res)
	}
}

func TestResolutionGrantsSortDeterministically(t *testing.T) {
	// The probe and the pins read a stable order: tier order, then tag,
	// then role.
	tagA, tagB := uuid.New(), uuid.New()
	roleA, roleB := uuid.New(), uuid.New()
	roles := []subjectRole{
		{roleID: roleA, name: "b-role", direct: true},
		{roleID: roleB, name: "a-role", direct: true},
	}
	tags := []TagHit{{TagID: tagA, Name: "zeta"}, {TagID: tagB, Name: "alpha"}}
	grants := []tagGrantRow{
		{tagID: tagA, tier: TierAdmin, roleID: roleA},
		{tagID: tagB, tier: TierViewer, roleID: roleB},
		{tagID: tagA, tier: TierViewer, roleID: roleA},
		{tagID: tagB, tier: TierAdmin, roleID: roleB},
	}
	res := resolveCapabilities("alice", roles, tags, grants)
	want := []string{
		"viewer/alpha", "viewer/zeta", "admin/alpha", "admin/zeta",
	}
	if len(res.Grants) != len(want) {
		t.Fatalf("grants = %d, want %d", len(res.Grants), len(want))
	}
	for i, g := range res.Grants {
		if got := string(g.Tier) + "/" + g.TagName; got != want[i] {
			t.Errorf("grant %d = %s, want %s", i, got, want[i])
		}
	}
}
