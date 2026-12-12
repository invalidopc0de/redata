package store

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/google/uuid"
)

// The v5 RBAC model (design.md): domain roles with user and Keycloak-group
// members, tags that name one owner role and grant roles to tiers, tag
// applications over runs/systems/groups, and the mirrored Keycloak group
// names the login claims carry. Enforcement resolves through ONE seam —
// ResolveCapabilities — the way the artifacts slice resolves through
// resolveArtifactRole: the /admin probe runs the same resolution and
// prints its grants, so what an admin sees is what enforcement does.

// Tier is one of the five capability bundles. Tiers are independent
// bundles, not a ladder: a tag grants roles to each tier separately, and
// an object's effective permission is the UNION of every tier the user
// holds on that object's tags (design.md: "Tier semantics").
type Tier string

const (
	TierViewer   Tier = "viewer"
	TierReviewer Tier = "reviewer"
	TierUploader Tier = "uploader"
	TierEditor   Tier = "editor"
	TierAdmin    Tier = "admin"
)

// Tiers is the canonical tier order — the probe prints in it.
var Tiers = []Tier{TierViewer, TierReviewer, TierUploader, TierEditor, TierAdmin}

// Capability is one grantable action. The capability mapping is fixed in
// code (design.md's confirmed table): tiers grant bundles of these, and
// no per-tag capability hook exists yet (held for a later slice).
type Capability string

const (
	// CapCreateAnnotation places annotations on a tagged run.
	CapCreateAnnotation Capability = "create-annotation"
	// CapReviewLifecycle creates, records, and finishes reviews.
	CapReviewLifecycle Capability = "review-lifecycle"
	// CapIngestPush uploads telemetry through the ingest surface.
	CapIngestPush Capability = "ingest-push"
	// CapUploadArtifact uploads artifacts to a tagged run.
	CapUploadArtifact Capability = "upload-artifact"
	// CapCreateRun creates runs on a tagged system (ingest lineage
	// starts at upload).
	CapCreateRun Capability = "create-run"
	// CapRenameRun renames a run.
	CapRenameRun Capability = "rename-run"
	// CapRunProperties creates, updates, and deletes run properties —
	// the run metadata writes.
	CapRunProperties Capability = "run-properties"
	// CapDeleteRun deletes a run.
	CapDeleteRun Capability = "delete-run"
	// CapManageTagGrants manages tag tier grants.
	CapManageTagGrants Capability = "manage-tag-grants"
	// CapDeleteAnnotation deletes annotations anywhere (the admin side
	// of the author-or-admin axis).
	CapDeleteAnnotation Capability = "delete-annotation"
)

// capabilityOrder is the canonical print order for the probe's union.
var capabilityOrder = []Capability{
	CapCreateAnnotation, CapReviewLifecycle,
	CapIngestPush, CapUploadArtifact, CapCreateRun,
	CapRenameRun, CapRunProperties,
	CapDeleteRun, CapManageTagGrants, CapDeleteAnnotation,
}

// tierCapabilities is the confirmed capability mapping (design.md,
// "Tier semantics"). The table reads cumulatively — each tier's bundle is
// the listed additions plus the tier it hangs off: reviewer and uploader
// hang off viewer, editor off uploader, admin off editor. Reviewer is the
// one parallel branch: it hangs off viewer alone, so holding editor does
// not grant annotation or review capabilities. The bundles never leak
// across objects — resolution walks one object's tags, and the union is
// over that object alone (never a ladder across scopes).
func tierCapabilities(t Tier) []Capability {
	switch t {
	case TierReviewer:
		return []Capability{CapCreateAnnotation, CapReviewLifecycle}
	case TierUploader:
		return []Capability{CapIngestPush, CapUploadArtifact, CapCreateRun}
	case TierEditor:
		return []Capability{
			CapIngestPush, CapUploadArtifact, CapCreateRun,
			CapRenameRun, CapRunProperties,
		}
	case TierAdmin:
		return []Capability{
			CapIngestPush, CapUploadArtifact, CapCreateRun,
			CapRenameRun, CapRunProperties,
			CapDeleteRun, CapManageTagGrants, CapDeleteAnnotation,
		}
	default:
		// Viewer (and any unknown tier): reads and artifact downloads —
		// the wall is already the read gate — and no write capability.
		return nil
	}
}

// ObjectType is the kind of object a tag applies to.
type ObjectType string

const (
	ObjectRun    ObjectType = "run"
	ObjectSystem ObjectType = "system"
	ObjectGroup  ObjectType = "group"
)

// ObjectRef identifies the object a resolution runs against.
type ObjectRef struct {
	Type ObjectType
	ID   uuid.UUID
}

func (ref ObjectRef) String() string {
	return fmt.Sprintf("%s %s", ref.Type, ref.ID)
}

// RbacRole is a domain role (avionics-engineer, operator, …): members are
// users or Keycloak groups; group membership lives in Keycloak.
type RbacRole struct {
	ID   uuid.UUID
	Name string
}

// MemberKind is whether a role member is a user (the IdP subject) or a
// Keycloak group (the mirrored name).
type MemberKind string

const (
	MemberUser  MemberKind = "user"
	MemberGroup MemberKind = "group"
)

// RbacRoleMember is one attachment: the role carries the member.
type RbacRoleMember struct {
	RoleID uuid.UUID
	Kind   MemberKind
	Member string
}

// RbacTag is one classification tag: it names the owner role (whose
// members may apply it) and grants roles to tiers.
type RbacTag struct {
	ID            uuid.UUID
	Name          string
	OwnerRoleID   uuid.UUID
	OwnerRoleName string
}

// RbacTagGrant is one (tag, tier) → role grant.
type RbacTagGrant struct {
	TagID    uuid.UUID
	Tier     Tier
	RoleID   uuid.UUID
	RoleName string
}

// RbacObjectTag is one application: the tag sits on the object.
type RbacObjectTag struct {
	TagID      uuid.UUID
	ObjectType ObjectType
	ObjectID   uuid.UUID
}

// TagHit is one effective tag on an object — the object's own, or one
// inherited through the chain (a system's tags reach its runs, a group's
// tags reach its systems). InheritedFrom is nil for the object's own tag
// and names the ancestor the tag reaches through otherwise.
type TagHit struct {
	TagID         uuid.UUID
	Name          string
	InheritedFrom *ObjectRef
}

// GrantHit is one (tag, tier) grant the subject holds: the role carries
// it, and the ways record how the subject holds that role.
type GrantHit struct {
	TagName  string
	Tier     Tier
	RoleID   uuid.UUID
	RoleName string
	Direct   bool
	Groups   []string
}

// Resolution is the union resolution's answer (design.md: "Enforcement").
// The checks ask Has; the probe prints Tags, Grants, and the tier and
// capability maps. FullAccess is the instance-admin posture (the store
// resolves it; the bootstrap subject is exempt one layer up, in the
// callers that know the auth package).
type Resolution struct {
	Subject      string
	FullAccess   bool
	Tags         []TagHit
	Grants       []GrantHit
	Tiers        map[Tier]bool
	Capabilities map[Capability]bool
}

// Has reports whether the union grants the capability.
func (res Resolution) Has(cap Capability) bool {
	if res.FullAccess {
		return true
	}
	return res.Capabilities[cap]
}

// HoldsTier reports whether the subject holds the tier on the object's
// tags (the capture gate asks this of the admin tier).
func (res Resolution) HoldsTier(t Tier) bool {
	if res.FullAccess {
		return true
	}
	return res.Tiers[t]
}

// CapabilityList is the union in the canonical order — the probe's print.
func (res Resolution) CapabilityList() []Capability {
	if res.FullAccess {
		return append([]Capability(nil), capabilityOrder...)
	}
	out := make([]Capability, 0, len(res.Capabilities))
	for _, c := range capabilityOrder {
		if res.Capabilities[c] {
			out = append(out, c)
		}
	}
	return out
}

// RbacStore persists the v5 model and resolves the union. The write side
// is the /admin surface (instance admins) plus tag application (the owner
// role); the read side feeds the probe and the resolution seam.
type RbacStore interface {
	// CreateRole adds a domain role. A duplicate name is
	// ErrAlreadyExists.
	CreateRole(ctx context.Context, name string) (RbacRole, error)
	// GetRole returns one role. ErrNotFound if unknown.
	GetRole(ctx context.Context, id uuid.UUID) (RbacRole, error)
	// ListRoles returns every role ordered by name.
	ListRoles(ctx context.Context) ([]RbacRole, error)
	// AddRoleMember attaches a member to a role. Idempotent: re-adding
	// an existing attachment changes nothing. A user member must be a
	// signed-in user (the resolver checks — the loud-reference
	// convention); a group member is the mirrored name and takes effect
	// the moment a login carries it.
	AddRoleMember(ctx context.Context, roleID uuid.UUID, kind MemberKind, member string) error
	// RemoveRoleMember detaches a member. Idempotent: removing an
	// attachment that is not there is not an error.
	RemoveRoleMember(ctx context.Context, roleID uuid.UUID, kind MemberKind, member string) error
	// ListRoleMembers returns every attachment, ordered by role name.
	ListRoleMembers(ctx context.Context) ([]RbacRoleMember, error)
	// CreateTag adds a tag with its owner role. A duplicate name is
	// ErrAlreadyExists; an unknown owner is ErrNotFound.
	CreateTag(ctx context.Context, name string, ownerRoleID uuid.UUID) (RbacTag, error)
	// GetTag returns one tag with its owner role's name. ErrNotFound if
	// unknown.
	GetTag(ctx context.Context, id uuid.UUID) (RbacTag, error)
	// ListTags returns every tag ordered by name.
	ListTags(ctx context.Context) ([]RbacTag, error)
	// SetTagOwner re-points the tag's owner role. An unknown tag or role
	// is ErrNotFound.
	SetTagOwner(ctx context.Context, tagID, ownerRoleID uuid.UUID) error
	// SetTagGrant grants or revokes one role at one tier of one tag. An
	// unknown tag or role is ErrNotFound.
	SetTagGrant(ctx context.Context, tagID uuid.UUID, tier Tier, roleID uuid.UUID, granted bool) error
	// ListTagGrants returns every grant ordered by tag name, then tier,
	// then role name — the admin page's grant cells.
	ListTagGrants(ctx context.Context) ([]RbacTagGrant, error)
	// ApplyTagToObject sits a tag on an object. An unknown tag is
	// ErrNotFound; an unknown object is ErrNotFound too (the resolver
	// names the object type).
	ApplyTagToObject(ctx context.Context, tagID uuid.UUID, objType ObjectType, objectID uuid.UUID) error
	// RemoveTagFromObject lifts a tag off an object. Idempotent.
	RemoveTagFromObject(ctx context.Context, tagID uuid.UUID, objType ObjectType, objectID uuid.UUID) error
	// ListObjectTags returns the tags sitting on one object.
	ListObjectTags(ctx context.Context, objType ObjectType, objectID uuid.UUID) ([]RbacObjectTag, error)
	// ObjectExists reports whether the object the reference names
	// exists — the loud-reference check the probe and tag application
	// resolve through.
	ObjectExists(ctx context.Context, ref ObjectRef) (bool, error)
	// MirrorGroups replaces the subject's mirrored group names with the
	// names their latest login's claims carried. The claim is the source
	// of truth: an absent or emptied claim clears the subject's names.
	MirrorGroups(ctx context.Context, subject string, names []string) error
	// ListGroupClaims returns the subject's mirrored group names.
	ListGroupClaims(ctx context.Context, subject string) ([]string, error)
	// ListMirroredGroups returns every mirrored Keycloak group name
	// (distinct) — the add-member control's group source.
	ListMirroredGroups(ctx context.Context) ([]string, error)
	// HoldsRole reports whether the subject holds the role — directly
	// (a user member) or through a mirrored Keycloak group carrying it.
	// The tag application's owner check resolves through it.
	HoldsRole(ctx context.Context, subject string, roleID uuid.UUID) (bool, error)
	// ResolveCapabilities is the enforcement seam: the subject's roles
	// (direct attachments + mirrored group claims) meet the object's
	// effective tags' tier grants, and the result is the UNION of every
	// granted tier's capability bundle. An instance admin resolves to
	// FullAccess. An unknown object is ErrNotFound.
	ResolveCapabilities(ctx context.Context, subject string, ref ObjectRef) (Resolution, error)
}

// subjectRole is one role the subject holds, with the ways the probe
// prints recorded.
type subjectRole struct {
	roleID uuid.UUID
	name   string
	direct bool
	groups []string
}

// tagGrantRow is one (tag, tier, role) grant row as the resolution reads
// it.
type tagGrantRow struct {
	tagID  uuid.UUID
	tier   Tier
	roleID uuid.UUID
}

// resolveCapabilities is the union resolution (design.md: "Enforcement"):
// the subject's roles meet the object's effective tags' tier grants, and
// the effective permission is the union of every granted tier's bundle.
// Pure: the store loads the rows and the chain, this decides — the
// resolution pins live in rbac_test.go. Untagged objects resolve to no
// grants at all (the untagged admin-only rule falls out: only the
// FullAccess identities pass a write there).
func resolveCapabilities(
	subject string,
	roles []subjectRole,
	tags []TagHit,
	grants []tagGrantRow,
) Resolution {
	byID := make(map[uuid.UUID]subjectRole, len(roles))
	for _, r := range roles {
		byID[r.roleID] = r
	}
	tagName := make(map[uuid.UUID]string, len(tags))
	for _, t := range tags {
		tagName[t.TagID] = t.Name
	}
	res := Resolution{
		Subject:      subject,
		Tags:         tags,
		Tiers:        map[Tier]bool{},
		Capabilities: map[Capability]bool{},
	}
	for _, g := range grants {
		role, held := byID[g.roleID]
		if !held {
			continue
		}
		res.Tiers[g.tier] = true
		for _, cap := range tierCapabilities(g.tier) {
			res.Capabilities[cap] = true
		}
		res.Grants = append(res.Grants, GrantHit{
			TagName:  tagName[g.tagID],
			Tier:     g.tier,
			RoleID:   g.roleID,
			RoleName: role.name,
			Direct:   role.direct,
			Groups:   role.groups,
		})
	}
	// Deterministic order for the probe and the pins: tier order, then
	// tag, then role.
	tierRank := map[Tier]int{}
	for i, t := range Tiers {
		tierRank[t] = i
	}
	sort.SliceStable(res.Grants, func(i, j int) bool {
		a, b := res.Grants[i], res.Grants[j]
		if tierRank[a.Tier] != tierRank[b.Tier] {
			return tierRank[a.Tier] < tierRank[b.Tier]
		}
		if a.TagName != b.TagName {
			return a.TagName < b.TagName
		}
		return a.RoleName < b.RoleName
	})
	return res
}

// CreateRole adds a domain role.
func (p *Postgres) CreateRole(ctx context.Context, name string) (RbacRole, error) {
	var r RbacRole
	err := p.pool.QueryRow(ctx,
		`INSERT INTO redata_rbac_roles (name) VALUES ($1)
		 RETURNING id, name`, name).Scan(&r.ID, &r.Name)
	return r, mapErr(err)
}

// GetRole returns one role.
func (p *Postgres) GetRole(ctx context.Context, id uuid.UUID) (RbacRole, error) {
	var r RbacRole
	err := p.pool.QueryRow(ctx,
		`SELECT id, name FROM redata_rbac_roles WHERE id = $1`, id).Scan(&r.ID, &r.Name)
	return r, mapErr(err)
}

// ListRoles returns every role ordered by name.
func (p *Postgres) ListRoles(ctx context.Context) ([]RbacRole, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT id, name FROM redata_rbac_roles ORDER BY name`)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []RbacRole
	for rows.Next() {
		var r RbacRole
		if err := rows.Scan(&r.ID, &r.Name); err != nil {
			return nil, mapErr(err)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// AddRoleMember attaches a member to a role.
func (p *Postgres) AddRoleMember(ctx context.Context, roleID uuid.UUID, kind MemberKind, member string) error {
	_, err := p.pool.Exec(ctx,
		`INSERT INTO redata_rbac_role_members (role_id, member_kind, member)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (role_id, member_kind, member) DO NOTHING`,
		roleID, kind, member)
	return mapErr(err)
}

// RemoveRoleMember detaches a member (idempotent).
func (p *Postgres) RemoveRoleMember(ctx context.Context, roleID uuid.UUID, kind MemberKind, member string) error {
	_, err := p.pool.Exec(ctx,
		`DELETE FROM redata_rbac_role_members
		 WHERE role_id = $1 AND member_kind = $2 AND member = $3`,
		roleID, kind, member)
	return mapErr(err)
}

// ListRoleMembers returns every attachment, ordered by role name.
func (p *Postgres) ListRoleMembers(ctx context.Context) ([]RbacRoleMember, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT rm.role_id, rm.member_kind, rm.member
		 FROM redata_rbac_role_members rm
		 JOIN redata_rbac_roles r ON r.id = rm.role_id
		 ORDER BY r.name, rm.member_kind, rm.member`)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []RbacRoleMember
	for rows.Next() {
		var m RbacRoleMember
		if err := rows.Scan(&m.RoleID, &m.Kind, &m.Member); err != nil {
			return nil, mapErr(err)
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// CreateTag adds a tag with its owner role.
func (p *Postgres) CreateTag(ctx context.Context, name string, ownerRoleID uuid.UUID) (RbacTag, error) {
	var t RbacTag
	err := p.pool.QueryRow(ctx,
		`INSERT INTO redata_rbac_tags (name, owner_role)
		 VALUES ($1, $2)
		 RETURNING id, name, owner_role`, name, ownerRoleID).
		Scan(&t.ID, &t.Name, &t.OwnerRoleID)
	if err != nil {
		return RbacTag{}, mapErr(err)
	}
	owner, err := p.GetRole(ctx, ownerRoleID)
	if err != nil {
		return RbacTag{}, err
	}
	t.OwnerRoleName = owner.Name
	return t, nil
}

// GetTag returns one tag with its owner role's name.
func (p *Postgres) GetTag(ctx context.Context, id uuid.UUID) (RbacTag, error) {
	var t RbacTag
	err := p.pool.QueryRow(ctx,
		`SELECT t.id, t.name, t.owner_role, r.name
		 FROM redata_rbac_tags t
		 JOIN redata_rbac_roles r ON r.id = t.owner_role
		 WHERE t.id = $1`, id).Scan(&t.ID, &t.Name, &t.OwnerRoleID, &t.OwnerRoleName)
	return t, mapErr(err)
}

// ListTags returns every tag ordered by name.
func (p *Postgres) ListTags(ctx context.Context) ([]RbacTag, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT t.id, t.name, t.owner_role, r.name
		 FROM redata_rbac_tags t
		 JOIN redata_rbac_roles r ON r.id = t.owner_role
		 ORDER BY t.name`)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []RbacTag
	for rows.Next() {
		var t RbacTag
		if err := rows.Scan(&t.ID, &t.Name, &t.OwnerRoleID, &t.OwnerRoleName); err != nil {
			return nil, mapErr(err)
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// SetTagOwner re-points the tag's owner role.
func (p *Postgres) SetTagOwner(ctx context.Context, tagID, ownerRoleID uuid.UUID) error {
	_, err := p.pool.Exec(ctx,
		`UPDATE redata_rbac_tags SET owner_role = $2 WHERE id = $1`,
		tagID, ownerRoleID)
	return mapErr(err)
}

// SetTagGrant grants or revokes one role at one tier of one tag.
func (p *Postgres) SetTagGrant(ctx context.Context, tagID uuid.UUID, tier Tier, roleID uuid.UUID, granted bool) error {
	var err error
	if granted {
		_, err = p.pool.Exec(ctx,
			`INSERT INTO redata_rbac_tag_grants (tag_id, tier, role_id)
			 VALUES ($1, $2, $3)
			 ON CONFLICT (tag_id, tier, role_id) DO NOTHING`,
			tagID, tier, roleID)
	} else {
		_, err = p.pool.Exec(ctx,
			`DELETE FROM redata_rbac_tag_grants
			 WHERE tag_id = $1 AND tier = $2 AND role_id = $3`,
			tagID, tier, roleID)
	}
	return mapErr(err)
}

// ListTagGrants returns every grant ordered by tag name, then tier, then
// role name.
func (p *Postgres) ListTagGrants(ctx context.Context) ([]RbacTagGrant, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT g.tag_id, g.tier, g.role_id, r.name
		 FROM redata_rbac_tag_grants g
		 JOIN redata_rbac_tags t ON t.id = g.tag_id
		 JOIN redata_rbac_roles r ON r.id = g.role_id
		 ORDER BY t.name, g.tier, r.name`)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []RbacTagGrant
	for rows.Next() {
		var g RbacTagGrant
		if err := rows.Scan(&g.TagID, &g.Tier, &g.RoleID, &g.RoleName); err != nil {
			return nil, mapErr(err)
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// ApplyTagToObject sits a tag on an object (the object's existence is
// validated — the loud-reference convention the old role scopes carried
// in their resolvers).
func (p *Postgres) ApplyTagToObject(ctx context.Context, tagID uuid.UUID, objType ObjectType, objectID uuid.UUID) error {
	ok, err := p.objectExists(ctx, ObjectRef{Type: objType, ID: objectID})
	if err != nil {
		return err
	}
	if !ok {
		return ErrNotFound
	}
	_, err = p.pool.Exec(ctx,
		`INSERT INTO redata_rbac_object_tags (tag_id, object_type, object_id)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (tag_id, object_type, object_id) DO NOTHING`,
		tagID, objType, objectID)
	return mapErr(err)
}

// RemoveTagFromObject lifts a tag off an object (idempotent).
func (p *Postgres) RemoveTagFromObject(ctx context.Context, tagID uuid.UUID, objType ObjectType, objectID uuid.UUID) error {
	_, err := p.pool.Exec(ctx,
		`DELETE FROM redata_rbac_object_tags
		 WHERE tag_id = $1 AND object_type = $2 AND object_id = $3`,
		tagID, objType, objectID)
	return mapErr(err)
}

// ListObjectTags returns the tags sitting on one object.
func (p *Postgres) ListObjectTags(ctx context.Context, objType ObjectType, objectID uuid.UUID) ([]RbacObjectTag, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT tag_id, object_type, object_id FROM redata_rbac_object_tags
		 WHERE object_type = $1 AND object_id = $2
		 ORDER BY tag_id`, objType, objectID)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []RbacObjectTag
	for rows.Next() {
		var t RbacObjectTag
		if err := rows.Scan(&t.TagID, &t.ObjectType, &t.ObjectID); err != nil {
			return nil, mapErr(err)
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// ObjectExists reports whether the object the reference names exists.
func (p *Postgres) ObjectExists(ctx context.Context, ref ObjectRef) (bool, error) {
	return p.objectExists(ctx, ref)
}

func (p *Postgres) objectExists(ctx context.Context, ref ObjectRef) (bool, error) {
	switch ref.Type {
	case ObjectRun:
		_, err := p.GetRun(ctx, ref.ID)
		if err != nil {
			return false, err
		}
		return true, nil
	case ObjectSystem:
		_, err := p.GetSystem(ctx, ref.ID)
		if err != nil {
			return false, err
		}
		return true, nil
	case ObjectGroup:
		_, err := p.groupAncestors(ctx, ref.ID)
		if err != nil {
			return false, err
		}
		return true, nil
	default:
		return false, fmt.Errorf("unknown object type %q", ref.Type)
	}
}

// MirrorGroups replaces the subject's mirrored group names with the names
// their latest login's claims carried. The claim is the source of truth:
// an absent or emptied claim clears the subject's names — membership
// lives in Keycloak, and re:Data mirrors what the logins say.
func (p *Postgres) MirrorGroups(ctx context.Context, subject string, names []string) error {
	clean := make([]string, 0, len(names))
	seen := map[string]bool{}
	for _, n := range names {
		n = strings.TrimSpace(n)
		if n == "" || seen[n] {
			continue
		}
		seen[n] = true
		clean = append(clean, n)
	}
	sort.Strings(clean)

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx,
		`DELETE FROM redata_rbac_group_claims
		 WHERE subject = $1 AND NOT (group_name = ANY($2::text[]))`,
		subject, clean); err != nil {
		return mapErr(err)
	}
	if len(clean) > 0 {
		if _, err := tx.Exec(ctx,
			`INSERT INTO redata_rbac_group_claims (subject, group_name)
			 SELECT $1, unnest($2::text[])
			 ON CONFLICT (subject, group_name) DO UPDATE SET last_seen_at = now()`,
			subject, clean); err != nil {
			return mapErr(err)
		}
	}
	return mapErr(tx.Commit(ctx))
}

// ListGroupClaims returns the subject's mirrored group names.
func (p *Postgres) ListGroupClaims(ctx context.Context, subject string) ([]string, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT group_name FROM redata_rbac_group_claims
		 WHERE subject = $1 ORDER BY group_name`, subject)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, mapErr(err)
		}
		out = append(out, name)
	}
	return out, rows.Err()
}

// ListMirroredGroups returns every mirrored Keycloak group name
// (distinct, ordered) — the add-member control's group source.
func (p *Postgres) ListMirroredGroups(ctx context.Context) ([]string, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT DISTINCT group_name FROM redata_rbac_group_claims ORDER BY group_name`)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, mapErr(err)
		}
		out = append(out, name)
	}
	return out, rows.Err()
}

// HoldsRole reports whether the subject holds the role — directly or
// through a mirrored group carrying it.
func (p *Postgres) HoldsRole(ctx context.Context, subject string, roleID uuid.UUID) (bool, error) {
	names, err := p.ListGroupClaims(ctx, subject)
	if err != nil {
		return false, err
	}
	var ok bool
	err = p.pool.QueryRow(ctx,
		`SELECT EXISTS (
			SELECT 1 FROM redata_rbac_role_members
			WHERE role_id = $1
			  AND ((member_kind = 'user' AND member = $2)
			       OR (member_kind = 'group' AND member = ANY($3::text[]))))`,
		roleID, subject, names).Scan(&ok)
	return ok, mapErr(err)
}

// ResolveCapabilities is the enforcement seam. The instance-admin check
// resolves here (the store owns the instance rows); the bootstrap subject
// is exempt one layer up, in the callers that know the auth package.
func (p *Postgres) ResolveCapabilities(ctx context.Context, subject string, ref ObjectRef) (Resolution, error) {
	isAdmin, err := p.IsInstanceAdmin(ctx, subject)
	if err != nil {
		return Resolution{}, err
	}
	if isAdmin {
		return Resolution{
			Subject:      subject,
			FullAccess:   true,
			Tiers:        map[Tier]bool{},
			Capabilities: map[Capability]bool{},
		}, nil
	}
	chain, err := p.objectChain(ctx, ref)
	if err != nil {
		return Resolution{}, err
	}
	tags, err := p.effectiveTags(ctx, chain)
	if err != nil {
		return Resolution{}, err
	}
	roles, err := p.subjectRoles(ctx, subject)
	if err != nil {
		return Resolution{}, err
	}
	tagIDs := make([]uuid.UUID, 0, len(tags))
	for _, t := range tags {
		tagIDs = append(tagIDs, t.TagID)
	}
	grants, err := p.tagGrantsForTags(ctx, tagIDs)
	if err != nil {
		return Resolution{}, err
	}
	return resolveCapabilities(subject, roles, tags, grants), nil
}

// objectChain resolves the inheritance chain for a reference, nearest
// first: the object itself, then the ancestors its tags inherit through —
// a run's chain passes through its system (a system's tags reach its
// runs), and a system's chain walks its group parents (a group's tags
// reach its systems). An unknown object is ErrNotFound.
func (p *Postgres) objectChain(ctx context.Context, ref ObjectRef) ([]ObjectRef, error) {
	chain := []ObjectRef{ref}
	switch ref.Type {
	case ObjectRun:
		run, err := p.GetRun(ctx, ref.ID)
		if err != nil {
			return nil, err
		}
		if run.System == nil {
			return chain, nil
		}
		systemRef := ObjectRef{Type: ObjectSystem, ID: run.System.ID}
		chain = append(chain, systemRef)
		if run.System.GroupID != nil {
			groups, err := p.groupAncestors(ctx, *run.System.GroupID)
			if err != nil {
				return nil, err
			}
			for _, g := range groups {
				chain = append(chain, ObjectRef{Type: ObjectGroup, ID: g})
			}
		}
	case ObjectSystem:
		sys, err := p.GetSystem(ctx, ref.ID)
		if err != nil {
			return nil, err
		}
		if sys.GroupID != nil {
			groups, err := p.groupAncestors(ctx, *sys.GroupID)
			if err != nil {
				return nil, err
			}
			for _, g := range groups {
				chain = append(chain, ObjectRef{Type: ObjectGroup, ID: g})
			}
		}
	case ObjectGroup:
		groups, err := p.groupAncestors(ctx, ref.ID)
		if err != nil {
			return nil, err
		}
		for _, g := range groups {
			chain = append(chain, ObjectRef{Type: ObjectGroup, ID: g})
		}
	default:
		return nil, fmt.Errorf("unknown object type %q", ref.Type)
	}
	return chain, nil
}

// groupAncestors returns the parent chain above the group (nearest
// first), after checking the group exists. The tree is small deploy
// data, so the flat parent map beats a recursive walk (the reasoning
// groupParentMap carries); a parent cycle stops instead of looping.
func (p *Postgres) groupAncestors(ctx context.Context, id uuid.UUID) ([]uuid.UUID, error) {
	rows, err := p.pool.Query(ctx,
		`SELECT group_id, parent_id FROM redata_system_groups`)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	parentOf := make(map[uuid.UUID]uuid.UUID)
	exists := false
	for rows.Next() {
		var gid uuid.UUID
		var parent *uuid.UUID
		if err := rows.Scan(&gid, &parent); err != nil {
			return nil, mapErr(err)
		}
		if gid == id {
			exists = true
		}
		if parent != nil {
			parentOf[gid] = *parent
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if !exists {
		return nil, ErrNotFound
	}

	var out []uuid.UUID
	seen := map[uuid.UUID]bool{id: true}
	for g := id; ; {
		parent, ok := parentOf[g]
		if !ok || seen[parent] {
			break
		}
		out = append(out, parent)
		seen[parent] = true
		g = parent
	}
	return out, nil
}

// effectiveTags loads the chain's tags, nearest first, deduplicated by
// tag: the closest application wins (the object's own tag shadows an
// inherited one — the union does not double-count, and the probe names
// one source per tag).
func (p *Postgres) effectiveTags(ctx context.Context, chain []ObjectRef) ([]TagHit, error) {
	if len(chain) == 0 {
		return nil, nil
	}
	var conds []string
	args := make([]any, 0, len(chain)*2)
	for i, ref := range chain {
		conds = append(conds,
			fmt.Sprintf("(ot.object_type = $%d AND ot.object_id = $%d)", i*2+1, i*2+2))
		args = append(args, string(ref.Type), ref.ID)
	}
	rows, err := p.pool.Query(ctx,
		fmt.Sprintf(`SELECT ot.tag_id, t.name, ot.object_type, ot.object_id
		 FROM redata_rbac_object_tags ot
		 JOIN redata_rbac_tags t ON t.id = ot.tag_id
		 WHERE %s`, strings.Join(conds, " OR ")), args...)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	type tagRow struct {
		tagID      uuid.UUID
		name       string
		objectType ObjectType
		objectID   uuid.UUID
	}
	var found []tagRow
	for rows.Next() {
		var r tagRow
		if err := rows.Scan(&r.tagID, &r.name, &r.objectType, &r.objectID); err != nil {
			return nil, mapErr(err)
		}
		found = append(found, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Order by chain position (nearest first), dedup by tag.
	pos := make(map[ObjectRef]int, len(chain))
	for i, ref := range chain {
		pos[ref] = i
	}
	toRef := func(r tagRow) ObjectRef {
		return ObjectRef{Type: r.objectType, ID: r.objectID}
	}
	sort.SliceStable(found, func(i, j int) bool {
		return pos[toRef(found[i])] < pos[toRef(found[j])]
	})
	out := make([]TagHit, 0, len(found))
	seen := map[uuid.UUID]bool{}
	for _, r := range found {
		if seen[r.tagID] {
			continue
		}
		seen[r.tagID] = true
		hit := TagHit{TagID: r.tagID, Name: r.name}
		if i := pos[toRef(r)]; i > 0 {
			ref := chain[i]
			hit.InheritedFrom = &ref
		}
		out = append(out, hit)
	}
	return out, nil
}

// subjectRoles returns the roles the subject holds — direct user
// attachments plus the roles carried by the mirrored group names their
// logins carried — with the ways recorded.
func (p *Postgres) subjectRoles(ctx context.Context, subject string) ([]subjectRole, error) {
	names, err := p.ListGroupClaims(ctx, subject)
	if err != nil {
		return nil, err
	}
	rows, err := p.pool.Query(ctx,
		`SELECT rm.role_id, rm.member_kind, rm.member, r.name
		 FROM redata_rbac_role_members rm
		 JOIN redata_rbac_roles r ON r.id = rm.role_id
		 WHERE (rm.member_kind = 'user' AND rm.member = $1)
		    OR (rm.member_kind = 'group' AND rm.member = ANY($2::text[]))`,
		subject, names)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	byRole := map[uuid.UUID]*subjectRole{}
	var order []uuid.UUID
	for rows.Next() {
		var (
			roleID uuid.UUID
			kind   MemberKind
			member string
			name   string
		)
		if err := rows.Scan(&roleID, &kind, &member, &name); err != nil {
			return nil, mapErr(err)
		}
		r := byRole[roleID]
		if r == nil {
			r = &subjectRole{roleID: roleID, name: name}
			byRole[roleID] = r
			order = append(order, roleID)
		}
		if kind == MemberUser {
			r.direct = true
		} else {
			r.groups = append(r.groups, member)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]subjectRole, 0, len(order))
	for _, id := range order {
		out = append(out, *byRole[id])
	}
	return out, nil
}

// tagGrantsForTags loads the (tag, tier, role) rows of the given tags.
func (p *Postgres) tagGrantsForTags(ctx context.Context, tagIDs []uuid.UUID) ([]tagGrantRow, error) {
	if len(tagIDs) == 0 {
		return nil, nil
	}
	rows, err := p.pool.Query(ctx,
		`SELECT tag_id, tier, role_id FROM redata_rbac_tag_grants
		 WHERE tag_id = ANY($1::uuid[])`, tagIDs)
	if err != nil {
		return nil, mapErr(err)
	}
	defer rows.Close()

	var out []tagGrantRow
	for rows.Next() {
		var g tagGrantRow
		if err := rows.Scan(&g.tagID, &g.tier, &g.roleID); err != nil {
			return nil, mapErr(err)
		}
		out = append(out, g)
	}
	return out, rows.Err()
}
