package graph

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/invalidopc0de/redata-server/graph/model"
	"github.com/invalidopc0de/redata-server/internal/auth"
	"github.com/invalidopc0de/redata-server/internal/store"
)

// The v5 RBAC surface (design.md): the /admin page's reads and writes,
// the probe, and the tag-application gate. The resolvers live in
// schema.resolvers.go (gqlgen's file); the helpers and converters live
// here because gqlgen rewrites that one.

// authorizeTagApplication enforces the owner-role rule (design.md: "The
// model"): the tag's owner role may apply or lift it, an instance admin
// may do either with any tag, nobody else. The reason names the owner
// role — the UI surfaces reasons verbatim.
func (r *Resolver) authorizeTagApplication(ctx context.Context, tag store.RbacTag, action string) error {
	subject, ok := auth.SubjectFromContext(ctx)
	if !ok {
		return errors.New("unauthenticated")
	}
	if subject == auth.BootstrapSubject {
		return nil
	}
	isAdmin, err := r.RoleStore.IsInstanceAdmin(ctx, subject)
	if err != nil {
		return internalError("isInstanceAdmin", err)
	}
	if isAdmin {
		return nil
	}
	holds, err := r.RbacStore.HoldsRole(ctx, subject, tag.OwnerRoleID)
	if err != nil {
		return internalError("holdsRole", err)
	}
	if !holds {
		return fmt.Errorf("%s requires the %s role", action, tag.OwnerRoleName)
	}
	return nil
}

// toModelRbacRole converts a store role to the wire shape.
func toModelRbacRole(role store.RbacRole) *model.RbacRole {
	return &model.RbacRole{ID: role.ID.String(), Name: role.Name}
}

// toModelRbacTag converts a store tag to the wire shape.
func toModelRbacTag(tag store.RbacTag) *model.RbacTag {
	return &model.RbacTag{
		ID:    tag.ID.String(),
		Name:  tag.Name,
		Owner: toModelRbacRole(store.RbacRole{ID: tag.OwnerRoleID, Name: tag.OwnerRoleName}),
	}
}

// fromModelTier maps the wire tier to the store's. An unknown tier is a
// client error with the value named.
func fromModelTier(tier model.Tier) (store.Tier, error) {
	switch tier {
	case model.TierViewer:
		return store.TierViewer, nil
	case model.TierReviewer:
		return store.TierReviewer, nil
	case model.TierUploader:
		return store.TierUploader, nil
	case model.TierEditor:
		return store.TierEditor, nil
	case model.TierAdmin:
		return store.TierAdmin, nil
	default:
		return "", fmt.Errorf("unknown tier %q", tier)
	}
}

// fromModelMemberKind maps the wire member kind to the store's.
func fromModelMemberKind(kind model.MemberKind) (store.MemberKind, error) {
	switch kind {
	case model.MemberKindUser:
		return store.MemberUser, nil
	case model.MemberKindGroup:
		return store.MemberGroup, nil
	default:
		return "", fmt.Errorf("unknown member kind %q", kind)
	}
}

// toModelTier maps the store's tier to the wire's.
func toModelTier(tier store.Tier) model.Tier {
	switch tier {
	case store.TierViewer:
		return model.TierViewer
	case store.TierReviewer:
		return model.TierReviewer
	case store.TierUploader:
		return model.TierUploader
	case store.TierEditor:
		return model.TierEditor
	case store.TierAdmin:
		return model.TierAdmin
	default:
		return ""
	}
}

// toModelMemberKind maps the store's member kind to the wire's.
func toModelMemberKind(kind store.MemberKind) model.MemberKind {
	if kind == store.MemberGroup {
		return model.MemberKindGroup
	}
	return model.MemberKindUser
}

// fromModelTaggable maps the wire object kind to the store's.
func fromModelTaggable(kind model.TaggableObject) (store.ObjectType, error) {
	switch kind {
	case model.TaggableObjectRun:
		return store.ObjectRun, nil
	case model.TaggableObjectSystem:
		return store.ObjectSystem, nil
	case model.TaggableObjectGroup:
		return store.ObjectGroup, nil
	default:
		return "", fmt.Errorf("unknown object type %q", kind)
	}
}

// objectTypeName names the object type for the loud-reference reasons
// ("run not found").
func objectTypeName(t store.ObjectType) string {
	switch t {
	case store.ObjectRun:
		return "run"
	case store.ObjectSystem:
		return "system"
	case store.ObjectGroup:
		return "group"
	default:
		return "object"
	}
}

func (r *mutationResolver) resolveTagApplication(
	ctx context.Context,
	tagID string,
	objectType model.TaggableObject,
	objectID string,
	action string,
) (store.RbacTag, store.ObjectType, uuid.UUID, error) {
	id, err := parseID(tagID, "tagId")
	if err != nil {
		return store.RbacTag{}, "", uuid.UUID{}, err
	}
	objType, err := fromModelTaggable(objectType)
	if err != nil {
		return store.RbacTag{}, "", uuid.UUID{}, err
	}
	targetID, err := parseID(objectID, "objectId")
	if err != nil {
		return store.RbacTag{}, "", uuid.UUID{}, err
	}
	tag, err := r.RbacStore.GetTag(ctx, id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.RbacTag{}, "", uuid.UUID{}, errors.New("tag not found")
		}
		return store.RbacTag{}, "", uuid.UUID{}, internalError("getTag", err)
	}
	if err := r.authorizeTagApplication(ctx, tag, action); err != nil {
		return store.RbacTag{}, "", uuid.UUID{}, err
	}
	exists, err := r.RbacStore.ObjectExists(ctx, store.ObjectRef{Type: objType, ID: targetID})
	if err != nil {
		return store.RbacTag{}, "", uuid.UUID{}, internalError("objectExists", err)
	}
	if !exists {
		return store.RbacTag{}, "", uuid.UUID{}, fmt.Errorf("%s not found", objectTypeName(objType))
	}
	return tag, objType, targetID, nil
}
func (r *queryResolver) probeModel(ctx context.Context, subject string, res store.Resolution) (*model.CapabilityProbe, error) {
	out := &model.CapabilityProbe{
		Subject:      subject,
		FullAccess:   res.FullAccess,
		Tags:         []*model.ProbeTag{},
		Tiers:        []*model.ProbeTier{},
		Capabilities: []string{},
	}
	for _, t := range res.Tags {
		tag := &model.ProbeTag{Name: t.Name}
		if t.InheritedFrom != nil {
			label, err := r.ancestorLabel(ctx, *t.InheritedFrom)
			if err != nil {
				return nil, err
			}
			tag.InheritedFrom = &label
		}
		out.Tags = append(out.Tags, tag)
	}
	for _, tier := range store.Tiers {
		pt := &model.ProbeTier{
			Tier:    toModelTier(tier),
			Granted: res.HoldsTier(tier),
			Grants:  []*model.ProbeGrant{},
		}
		for _, g := range res.Grants {
			if g.Tier != tier {
				continue
			}
			pt.Grants = append(pt.Grants, &model.ProbeGrant{
				TagName:  g.TagName,
				RoleName: g.RoleName,
				Direct:   g.Direct,
				Groups:   g.Groups,
			})
		}
		out.Tiers = append(out.Tiers, pt)
	}
	for _, c := range res.CapabilityList() {
		out.Capabilities = append(out.Capabilities, string(c))
	}
	return out, nil
}
func (r *queryResolver) ancestorLabel(ctx context.Context, ref store.ObjectRef) (string, error) {
	switch ref.Type {
	case store.ObjectRun:
		if run, err := r.RunStore.GetRun(ctx, ref.ID); err == nil {
			return "run: " + run.Name, nil
		}
	case store.ObjectSystem:
		if sys, err := r.SystemStore.GetSystem(ctx, ref.ID); err == nil {
			return "system: " + sys.Name, nil
		}
	case store.ObjectGroup:
		groups, err := r.GroupStore.ListGroups(ctx)
		if err != nil {
			return "", internalError("listGroups", err)
		}
		for _, g := range groups {
			if g.ID == ref.ID {
				return "group: " + g.Name, nil
			}
		}
	}
	return string(ref.Type) + ": " + ref.ID.String(), nil
}
